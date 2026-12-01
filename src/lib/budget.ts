import type { BudgetStatus, CategoryKind, Prisma } from "@prisma/client";
import { prisma, type Db } from "./db";
import { isCode, LedgerError, NotFoundError, parseDay } from "./ledger";
import { addDays, periodRange, type Period } from "./period";

/** « AAAA-MM » (années 2000–2099) → Date UTC du 1er du mois (colonne @db.Date), ou null si invalide. */
export const parseMonth = (s: string | undefined) => (s && /^20\d{2}-(0[1-9]|1[0-2])$/.test(s) ? parseDay(`${s}-01`) : null);
export const formatMonth = (month: Date) => month.toISOString().slice(0, 7);

// --- Calculs (purs) ---

export type Item = {
  id: string; parentId: string | null; categoryId: string | null; kind: CategoryKind;
  label: string; amount: number; included: boolean; recurring: boolean; sortOrder: number;
  bankAccount?: string | null; // salaire d'un compte (ligne créée par la synchro)
  shared: boolean; reserve: boolean; // ligne commune (sinon personnelle) ; « Réserve imprévus »
  category?: { fixed: boolean; savings?: boolean } | null; // charge fixe, variable ou épargne : lue sur la catégorie d'une ligne principale
};

export type Group = "income" | "fixed" | "savings" | "variable";
/** Groupe d'une ligne principale : l'épargne (catégorie d'épargne, toujours fixe) est sortie des charges fixes ; sans catégorie : variable. */
export const groupOf = (n: Pick<Item, "kind" | "category">): Group =>
  n.kind === "INCOME" ? "income" : n.category?.savings ? "savings" : n.category?.fixed ? "fixed" : "variable";

export type Node = Item & { children: Item[]; total: number };

const byOrder = (a: Item, b: Item) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label, "fr");

/**
 * Arbre d'un budget. Total d'une ligne principale : sans enfants, son propre montant ;
 * avec enfants, la somme de ses enfants inclus (son montant direct n'est jamais ajouté).
 */
export function buildTree(items: Item[]): Node[] {
  return items
    .filter((i) => !i.parentId)
    .sort(byOrder)
    .map((top) => {
      const children = items.filter((i) => i.parentId === top.id).sort(byOrder);
      const total = children.length ? children.reduce((s, c) => s + (c.included ? c.amount : 0), 0) : top.amount;
      return { ...top, children, total };
    });
}

/**
 * Lignes fixes incluses du budget (montant > 0) sans charge récurrente ni crédit de même catégorie : échéances prévues du mois.
 * Une charge sur la catégorie d'une ligne principale couvre toute sa branche (plannedAmount en prend le total).
 */
export function uncoveredFixedLines(tree: Node[], chargeCategoryIds: Set<string>) {
  const covered = (i: Item) => !!i.categoryId && chargeCategoryIds.has(i.categoryId);
  return tree
    .filter((n) => n.included && groupOf(n) === "fixed" && !covered(n))
    .flatMap((n) => (n.children.length ? n.children.filter((c) => c.included && !covered(c)) : [n]))
    .filter((l) => l.amount > 0);
}

/**
 * Totaux prévus : une branche exclue (parent non inclus) ne compte pas, ses enfants non plus.
 * Dépenses réparties en charges fixes / épargne / variables (voir groupOf).
 * Épargne = max(prévu, `saved` déjà versé ce mois) : un versement hors budget n'est plus disponible.
 * Reste = revenus − charges fixes − charges variables − épargne.
 */
export function budgetTotals(items: Item[], saved = 0) {
  const t: Record<Group, number> = { income: 0, fixed: 0, savings: 0, variable: 0 };
  for (const n of buildTree(items)) if (n.included) t[groupOf(n)] += n.total;
  t.savings = Math.max(t.savings, saved);
  return withRemaining(t);
}

/** Dépenses = fixes + variables + épargne ; reste = revenus − dépenses. */
function withRemaining(t: Record<Group, number>) {
  const expense = t.fixed + t.variable + t.savings;
  return { ...t, expense, remaining: t.income - expense };
}

/** Ligne à créer dans un nouveau budget (sans identifiant : chaque mois a ses propres lignes). */
export type Seed = Omit<Item, "id" | "parentId" | "category"> & { children: Omit<Item, "id" | "parentId" | "category">[] };

/** Valeurs recopiées d'une ligne : jamais son identifiant, son parent ni son budget. */
const strip = ({ categoryId, kind, label, amount, included, recurring, sortOrder, shared, reserve }: Item) =>
  ({ categoryId, kind, label, amount, included, recurring, sortOrder, shared, reserve });

/**
 * Reprise du budget précédent : seules les lignes récurrentes, avec leur structure et leurs valeurs.
 * Un parent non récurrent revient s'il a au moins un enfant récurrent (la structure est conservée).
 */
export function carryOver(items: Item[]): Seed[] {
  return buildTree(items).flatMap((n) => {
    const children = n.children.filter((c) => c.recurring).map(strip);
    if (!n.recurring && !children.length) return [];
    return [{ ...strip(n), amount: children.length ? 0 : n.amount, children }];
  });
}

type TemplateCategory = {
  id: string; kind: CategoryKind; name: string; enabled: boolean; recurring: boolean;
  isTemplate: boolean; sortOrder: number; archivedAt: Date | null;
  children: Omit<TemplateCategory, "children">[];
};

/** Budget depuis les modèles : catégories actives marquées « modèle », montants à 0 (saisis dans le budget). */
export function fromTemplates(categories: TemplateCategory[]): Seed[] {
  const seed = (c: Omit<TemplateCategory, "children">) => ({
    categoryId: c.id, kind: c.kind, label: c.name, amount: 0, included: c.enabled, recurring: c.recurring, sortOrder: c.sortOrder, shared: true, reserve: false,
  });
  return categories
    .filter((c) => c.isTemplate && !c.archivedAt)
    .map((c) => {
      const children = c.children.filter((s) => s.isTemplate && !s.archivedAt).map(seed);
      return { ...seed(c), children };
    });
}

export type Envelope = { id: string; label: string; planned: number; actual: number; left: number };
export type Reserve = Envelope & { overrun: number };

/**
 * Enveloppes communes : lignes principales de dépense incluses, communes, variables, hors réserve.
 * Leurs dépassements sont absorbés par la réserve (reste = prévu − réel − dépassements).
 */
export function envelopes(tree: (Node & { actual: number })[]): { lines: Envelope[]; reserve: Reserve | null } {
  const env = (n: Node & { actual: number }) => ({ id: n.id, label: n.label, planned: n.total, actual: n.actual, left: n.total - n.actual });
  const lines = tree.filter((n) => n.kind === "EXPENSE" && n.included && n.shared && !n.category?.fixed && !n.reserve).map(env);
  const overrun = lines.reduce((s, l) => s + Math.max(-l.left, 0), 0);
  const r = tree.find((n) => n.reserve && n.kind === "EXPENSE" && n.included);
  return { lines, reserve: r ? { ...env(r), left: r.total - r.actual - overrun, overrun } : null };
}

// --- Lecture ---

/** Versé dans la période sur les catégories d'épargne (et leurs sous-catégories), opérations communes et personnelles. */
async function savedIn(householdId: string, period: Period, db: Db = prisma) {
  const r = await db.transaction.groupBy({
    by: ["kind"],
    where: { householdId, occurredOn: periodRange(period), category: { OR: [{ savings: true }, { parent: { savings: true } }] } },
    _sum: { amount: true },
  });
  // Net : un retour d'épargne (revenu dans la catégorie d'épargne) vient en déduction.
  return r.reduce((s, x) => s + (x.kind === "INCOME" ? -1 : 1) * (x._sum.amount ?? 0), 0);
}

/**
 * Réel de la période par groupe (voir groupOf) : toutes les opérations du foyer, budgétées ou non ; une sous-catégorie suit son parent,
 * sans catégorie : variable. Reste réel = revenus − charges fixes − charges variables − épargne enregistrées.
 */
export async function actualTotals(householdId: string, period: Period) {
  const [sums, categories] = await Promise.all([
    prisma.transaction.groupBy({ by: ["kind", "categoryId"], where: { householdId, occurredOn: periodRange(period) }, _sum: { amount: true } }),
    prisma.category.findMany({ where: { householdId }, select: { id: true, fixed: true, savings: true, parent: { select: { fixed: true, savings: true } } } }),
  ]);
  const top = new Map(categories.map((c) => [c.id, c.parent ?? c]));
  const t: Record<Group, number> = { income: 0, fixed: 0, savings: 0, variable: 0 };
  for (const s of sums) {
    const cat = s.categoryId ? top.get(s.categoryId) : null, n = s._sum.amount ?? 0;
    if (s.kind === "INCOME" && cat?.savings) t.savings -= n; // retour d'épargne : ni un revenu, ni une dépense, il réduit l'épargne
    else t[groupOf({ kind: s.kind, category: cat })] += n;
  }
  return withRemaining(t);
}

const ITEM_ORDER = [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }];

const BUDGET_INCLUDE = { items: { orderBy: ITEM_ORDER, include: { category: { select: { fixed: true, savings: true } } } } } as const;
export const budgetPeriod = (b: { startsOn: Date; endsOn: Date }): Period => ({ start: b.startsOn, end: b.endsOn });

/**
 * Budget chargé (null s'il n'existe pas : jamais créé implicitement), son arbre, ses totaux prévus,
 * et le réel par ligne (opérations du foyer de sa période rattachées à la catégorie d'origine).
 * Dépense : seules les opérations communes ou personnelles selon la ligne principale ; revenu : toutes.
 */
async function actualIn(householdId: string, period: Period, db: Db) {
  const sums = await db.transaction.groupBy({
    by: ["categoryId", "shared", "bankAccount"],
    where: { householdId, occurredOn: periodRange(period) },
    _sum: { amount: true },
  });
  const sum = new Map<string, number>(), byAccount = new Map<string, number>();
  for (const s of sums) {
    const n = s._sum.amount ?? 0;
    sum.set(`${s.categoryId}:${s.shared}`, (sum.get(`${s.categoryId}:${s.shared}`) ?? 0) + n);
    byAccount.set(`${s.categoryId}:${s.bankAccount}`, (byAccount.get(`${s.categoryId}:${s.bankAccount}`) ?? 0) + n);
  }
  const at = (categoryId: string, shared: boolean) => sum.get(`${categoryId}:${shared}`) ?? 0;
  // Ligne de salaire d'un compte (créée par l'import) : seules les rentrées de ce compte ; sinon toute la catégorie.
  return (i: Pick<Item, "categoryId" | "bankAccount">, top: Pick<Item, "kind" | "shared">) =>
    !i.categoryId ? 0 : top.kind === "INCOME" ? (i.bankAccount ? byAccount.get(`${i.categoryId}:${i.bankAccount}`) ?? 0 : at(i.categoryId, true) + at(i.categoryId, false)) : at(i.categoryId, top.shared);
}

/**
 * Réel du budget précédent (celui qui commence avant, le plus récent) pour chaque ligne du budget : id de ligne → montant,
 * mêmes catégories et même caractère commun que la ligne ; null s'il n'y a pas de budget précédent.
 */
export async function previousActuals(householdId: string, budget: { startsOn: Date; tree: Node[] }, db: Db = prisma) {
  const before = await db.budget.findFirst({ where: { householdId, startsOn: { lt: budget.startsOn } }, orderBy: { startsOn: "desc" }, select: { startsOn: true, endsOn: true } });
  if (!before) return null;
  const actual = await actualIn(householdId, budgetPeriod(before), db);
  return new Map<string, number>(budget.tree.flatMap((n) => [
    [n.id, actual(n, n) + n.children.reduce((s, c) => s + actual(c, n), 0)] as const,
    ...n.children.map((c) => [c.id, actual(c, n)] as const),
  ]));
}

async function withActuals(householdId: string, budget: Prisma.BudgetGetPayload<{ include: typeof BUDGET_INCLUDE }> | null, db: Db) {
  if (!budget) return null;
  const period = budgetPeriod(budget);
  const actual = await actualIn(householdId, period, db);
  const tree = buildTree(budget.items).map((n) => ({
    ...n,
    actual: actual(n, n) + n.children.reduce((s, c) => s + actual(c, n), 0),
    children: n.children.map((c) => ({ ...c, actual: actual(c, n) })),
  }));
  return { ...budget, period, tree, totals: budgetTotals(budget.items, await savedIn(householdId, period, db)) };
}

export const getBudgetById = (householdId: string, id: string, db: Db = prisma) =>
  db.budget.findFirst({ where: { id, householdId }, include: BUDGET_INCLUDE }).then((b) => withActuals(householdId, b, db));

/** Budget dont la période contient `date` (au plus un : pas de chevauchement). */
export const getBudgetOn = (householdId: string, date: Date, db: Db = prisma) =>
  db.budget.findFirst({ where: { householdId, startsOn: { lte: date }, endsOn: { gte: date } }, include: BUDGET_INCLUDE }).then((b) => withActuals(householdId, b, db));

/** Budgets du foyer, du plus récent au plus ancien (en-têtes seulement). */
export const listBudgets = (householdId: string, db: Db = prisma) =>
  db.budget.findMany({ where: { householdId }, orderBy: { startsOn: "desc" } });

/**
 * Budget à afficher : celui demandé (`id`), sinon celui qui contient `today`, sinon le plus récent déjà commencé,
 * sinon le plus proche à venir ; null s'il n'existe aucun budget.
 */
export async function pickBudget(householdId: string, today: Date, id?: string, db: Db = prisma) {
  if (id) {
    const b = await getBudgetById(householdId, id, db);
    if (b) return b;
  }
  const current = await getBudgetOn(householdId, today, db);
  if (current) return current;
  const near = (await db.budget.findFirst({ where: { householdId, endsOn: { lt: today } }, orderBy: { startsOn: "desc" }, select: { id: true } }))
    ?? (await db.budget.findFirst({ where: { householdId }, orderBy: { startsOn: "asc" }, select: { id: true } }));
  return near ? getBudgetById(householdId, near.id, db) : null;
}

/** Budgets voisins (précédent / suivant dans le temps) pour la navigation. */
export async function neighbours(householdId: string, budget: { startsOn: Date }, db: Db = prisma) {
  const [prev, next] = await Promise.all([
    db.budget.findFirst({ where: { householdId, startsOn: { lt: budget.startsOn } }, orderBy: { startsOn: "desc" }, select: { id: true } }),
    db.budget.findFirst({ where: { householdId, startsOn: { gt: budget.startsOn } }, orderBy: { startsOn: "asc" }, select: { id: true } }),
  ]);
  return { prev: prev?.id ?? null, next: next?.id ?? null };
}

// --- Écriture ---

/** Crée les lignes d'un budget (parents puis enfants : nouveaux identifiants). */
async function insertSeeds(tx: Db, householdId: string, budgetId: string, seeds: Seed[]) {
  for (const { children, ...top } of seeds) {
    const parent = await tx.budgetItem.create({ data: { ...top, householdId, budgetId } });
    if (children.length) {
      await tx.budgetItem.createMany({ data: children.map((c) => ({ ...c, kind: parent.kind, householdId, budgetId, parentId: parent.id })) });
    }
  }
}

type SeedLine = Omit<Item, "id" | "parentId" | "category">;

/** Catégories actives (modèles) absentes du budget de départ : elles y sont ajoutées, sous leur parent s'il y est déjà. */
function withMissingTemplates(base: Seed[], templates: Seed[], known: (string | null)[]): Seed[] {
  const out = base.map((b) => ({ ...b, children: [...b.children] }));
  const has = new Set([...known, ...out.flatMap((b) => [b.categoryId, ...b.children.map((c) => c.categoryId)])]); // known : lignes du budget précédent, même non récurrentes (retirées exprès)
  for (const t of templates) {
    const at = out.find((b) => b.categoryId === t.categoryId);
    if (at) at.children.push(...t.children.filter((c) => !has.has(c.categoryId)));
    else out.push({ ...t, children: t.children.filter((c) => !has.has(c.categoryId)) });
  }
  return out;
}

/** Revenus à plat : une ligne par catégorie de revenu (sous-lignes à la place de leur parent), sans sous-catégories. */
function flatIncome(seeds: Seed[]): Seed[] {
  const lines: SeedLine[] = seeds.filter((s) => s.kind === "INCOME").flatMap(({ children, ...top }) => (children.length ? children : [top]));
  return [...lines.map((l, sortOrder) => ({ ...l, sortOrder, children: [] })), ...seeds.filter((s) => s.kind !== "INCOME")];
}

/**
 * Lignes de départ d'un nouveau budget ouvert le `start` selon le réglage du foyer : reprise du dernier budget antérieur, sinon modèles.
 * Dans les deux cas, toute catégorie du catalogue (modèle actif) figure dans le budget ; les revenus sont à plat.
 */
export async function budgetSeeds(db: Db, householdId: string, start: Date): Promise<Seed[]> {
  const household = await db.household.findUniqueOrThrow({ where: { id: householdId } });
  const templates = fromTemplates(await db.category.findMany({ where: { householdId, parentId: null }, include: { children: true } }));
  if (household.budgetSource === "PREVIOUS") {
    const previous = await db.budget.findFirst({ where: { householdId, startsOn: { lt: start } }, orderBy: { startsOn: "desc" }, include: { items: true } });
    if (previous) return flatIncome(withMissingTemplates(carryOver(previous.items), flatIncome(templates), previous.items.map((i) => i.categoryId))); // revenus à plat des deux côtés : la catégorie parente « Income » ne revient pas
  }
  return flatIncome(templates);
}

/** `bankAccount` : compte dont le salaire a créé la ligne (synchronisation des budgets) ; absent = saisie à la main. */
export type IncomeLine = { label: string; amount: number; categoryId: string | null; bankAccount?: string };

/** Revenus proposés à la création : lignes de revenu des seeds, à plat (sous-lignes à la place de leur parent). */
export const incomeLines = (seeds: Seed[]): IncomeLine[] =>
  seeds.filter((s) => s.kind === "INCOME" && s.included).flatMap((s) => (s.children.length ? s.children.filter((c) => c.included) : [s]))
    .map(({ label, amount, categoryId }) => ({ label, amount, categoryId }));

const OVERLAP = "This period would swallow or split another budget: adjust the dates.";
const PERIOD_ORDER = "The closing date must not be before the opening date.";

/**
 * Période valide (fin ≥ début) dont les jours sont attribués au budget `except` (en création : aucun) : un budget voisin
 * qui la chevauche est raccourci (fermeture avancée la veille, ou ouverture reculée au lendemain), de sorte que les
 * opérations et revenus se répartissent entre les périodes. Un budget entièrement recouvert ou coupé en deux est refusé.
 */
export async function checkPeriod(tx: Db, householdId: string, period: Period, except?: string) {
  if (period.end < period.start) throw new LedgerError(PERIOD_ORDER, "endsOn");
  const others = await tx.budget.findMany({
    where: { householdId, ...(except && { id: { not: except } }), startsOn: { lte: period.end }, endsOn: { gte: period.start } },
    select: { id: true, startsOn: true, endsOn: true },
  });
  for (const o of others) {
    if (o.startsOn < period.start && o.endsOn <= period.end) await tx.budget.update({ where: { id: o.id }, data: { endsOn: addDays(period.start, -1) } });
    else if (o.startsOn >= period.start && o.endsOn > period.end) await tx.budget.update({ where: { id: o.id }, data: { startsOn: addDays(period.end, 1) } });
    else throw new LedgerError(OVERLAP, "startsOn");
  }
}

/** Chevauchement détecté par la contrainte SQL (deux créations simultanées) → même message lisible. */
const overlapError = (e: unknown) => isCode(e, "P2010") || isCode(e, "P2004") || (e instanceof Error && /Budget_no_overlap/.test(e.message));

/**
 * Ouverture explicite d'un budget sur la période donnée, selon le réglage du foyer : reprise des lignes récurrentes
 * du dernier budget antérieur, sinon (ou à défaut de budget antérieur) modèles de catégories.
 * `incomes` : revenus saisis à la création, ils remplacent les lignes de revenu reprises (catégories hors foyer ignorées).
 * Un budget voisin qui chevauche la période est raccourci (voir `checkPeriod`).
 */
export async function createBudget(householdId: string, period: Period, incomes?: IncomeLine[]) {
  try {
    return await prisma.$transaction(async (tx) => {
      // Verrou du foyer : deux ouvertures simultanées sont sérialisées (la contrainte SQL reste le filet).
      await tx.$queryRaw`SELECT "id" FROM "Household" WHERE "id" = ${householdId} FOR UPDATE`;
      // Le budget ouvert à la date d'ouverture (ouvert avant elle, encore en cours) se clôt la veille ; ses opérations suivent leur date.
      await tx.budget.updateMany({ where: { householdId, startsOn: { lt: period.start }, endsOn: { gte: period.start } }, data: { endsOn: addDays(period.start, -1) } });
      await checkPeriod(tx, householdId, period);
      let seeds = await budgetSeeds(tx, householdId, period.start);
      if (incomes) {
        const own = new Set((await tx.category.findMany({ where: { householdId, kind: "INCOME" }, select: { id: true } })).map((c) => c.id));
        const lines = incomes.map((i, sortOrder) => ({
          ...i, categoryId: i.categoryId && own.has(i.categoryId) ? i.categoryId : null,
          kind: "INCOME" as const, included: true, recurring: true, shared: true, reserve: false, sortOrder, children: [],
        }));
        // Les revenus saisis (salaires) remplacent la ligne de même catégorie ; les autres catégories de revenu restent (montant du modèle).
        const taken = new Set(lines.flatMap((l) => (l.categoryId ? [l.categoryId] : [])));
        const rest = seeds.filter((s) => s.kind === "INCOME" && !(s.categoryId && taken.has(s.categoryId))).map((s, k) => ({ ...s, sortOrder: lines.length + k }));
        seeds = [...lines, ...rest, ...seeds.filter((s) => s.kind !== "INCOME")];
      }
      const budget = await tx.budget.create({ data: { householdId, startsOn: period.start, endsOn: period.end } });
      await insertSeeds(tx, householdId, budget.id, seeds);
      return budget;
    });
  } catch (e) {
    if (overlapError(e)) throw new LedgerError(OVERLAP, "startsOn");
    throw e;
  }
}

/** Ajoute une ligne de revenu marquée du compte à un budget brouillon (second salaire du cycle) ; refusée si le budget est validé. */
export async function addIncomeLine(householdId: string, budgetId: string, line: IncomeLine & { bankAccount: string }) {
  await prisma.$transaction(async (tx) => {
    await lockBudget(tx, householdId, budgetId);
    const own = line.categoryId ? await tx.category.findFirst({ where: { id: line.categoryId, householdId, kind: "INCOME" }, select: { id: true } }) : null;
    // La ligne de cette catégorie existe déjà sans compte (modèle à 0) : on la remplit au lieu d'en ajouter une seconde.
    const free = own ? await tx.budgetItem.findFirst({ where: { budgetId, kind: "INCOME", categoryId: own.id, bankAccount: null, parentId: null }, orderBy: { sortOrder: "asc" } }) : null;
    if (free) {
      await tx.budgetItem.update({ where: { id: free.id }, data: { label: line.label, amount: line.amount, bankAccount: line.bankAccount, included: true } });
      return;
    }
    const last = await tx.budgetItem.aggregate({ where: { budgetId }, _max: { sortOrder: true } });
    await tx.budgetItem.create({
      data: { householdId, budgetId, kind: "INCOME", label: line.label, amount: line.amount, categoryId: own?.id ?? null, bankAccount: line.bankAccount, included: true, recurring: true, shared: true, sortOrder: (last._max.sortOrder ?? -1) + 1 },
    });
  });
}

/** Change les dates d'ouverture et de fermeture (le réel de la période suit : il est recalculé sur les nouvelles dates). */
export async function setBudgetPeriod(householdId: string, budgetId: string, period: Period) {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Household" WHERE "id" = ${householdId} FOR UPDATE`;
      await lockBudget(tx, householdId, budgetId, false);
      await checkPeriod(tx, householdId, period, budgetId);
      await tx.budget.update({ where: { id: budgetId }, data: { startsOn: period.start, endsOn: period.end } });
    });
  } catch (e) {
    if (overlapError(e)) throw new LedgerError(OVERLAP, "startsOn");
    throw e;
  }
}

/** Ferme le budget aujourd'hui : la fermeture passe à `today` (jamais avant l'ouverture, jamais repoussée). */
export async function closeBudget(householdId: string, budgetId: string, today: Date) {
  await prisma.$transaction(async (tx) => {
    await lockBudget(tx, householdId, budgetId, false);
    const b = await tx.budget.findFirstOrThrow({ where: { id: budgetId, householdId } });
    const end = today < b.startsOn ? b.startsOn : today < b.endsOn ? today : b.endsOn;
    await tx.budget.update({ where: { id: budgetId }, data: { endsOn: end } });
  });
}

/** Supprime le budget et ses lignes ; les opérations (rattachées par date, pas par lien) sont conservées. */
export async function deleteBudget(householdId: string, budgetId: string) {
  await prisma.$transaction(async (tx) => {
    await lockBudget(tx, householdId, budgetId, false);
    await tx.budget.delete({ where: { id: budgetId } });
  });
}

/**
 * Valide le budget : la fermeture devient aujourd'hui (jamais avant l'ouverture). Si elle est repoussée, les budgets
 * suivants qu'elle chevauche sont raccourcis (voir `checkPeriod`).
 */
export async function validateBudget(householdId: string, budgetId: string, today: Date) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Household" WHERE "id" = ${householdId} FOR UPDATE`;
    await lockBudget(tx, householdId, budgetId, false);
    const b = await tx.budget.findFirstOrThrow({ where: { id: budgetId, householdId } });
    const end = today < b.startsOn ? b.startsOn : today;
    await checkPeriod(tx, householdId, { start: b.startsOn, end }, budgetId);
    await tx.budget.update({ where: { id: budgetId }, data: { endsOn: end, status: "VALIDATED" } });
  });
}

const VALIDATED = "This budget is validated: switch it back to draft to edit it.";

/** Verrouille le budget du foyer (FOR UPDATE) ; `draft` : refuse s'il est validé. */
export async function lockBudget(tx: Db, householdId: string, budgetId: string, draft = true) {
  const [b] = await tx.$queryRaw<{ status: BudgetStatus }[]>`
    SELECT "status" FROM "Budget" WHERE "id" = ${budgetId} AND "householdId" = ${householdId} FOR UPDATE`;
  if (!b) throw new NotFoundError();
  if (draft && b.status !== "DRAFT") throw new LedgerError(VALIDATED);
}

export async function setBudgetStatus(householdId: string, budgetId: string, status: BudgetStatus) {
  await prisma.$transaction(async (tx) => {
    await lockBudget(tx, householdId, budgetId, false);
    await tx.budget.update({ where: { id: budgetId }, data: { status } });
  });
}

/** `shared` / `reserve` absents : inchangés (valeurs par défaut à la création). */
export type ItemFields = { label: string; amount: number; included: boolean; recurring: boolean; shared?: boolean; reserve?: boolean };

/** Empreinte des valeurs affichées d'une ligne : identique à la soumission = ligne non modifiée (cases non affichées : undefined). */
export const itemSignature = (f: ItemFields) => JSON.stringify([f.label, f.amount, f.included, f.recurring, f.shared, f.reserve]);

const ONE_RESERVE = "Only one reserve per budget.";
const RESERVE_TOP = "The reserve must be a top-level expense line.";
const RESERVE_INCLUDED = "The reserve must be a line included in the budget.";

/** Une deuxième réserve (index SQL partiel) → message lisible. */
async function oneReserve<T>(write: () => Promise<T>) {
  try {
    return await write();
  } catch (e) {
    if (isCode(e, "P2002")) throw new LedgerError(ONE_RESERVE);
    throw e;
  }
}

/** Catégorie active du foyer de même nom (casse ignorée) sous le même parent, créée hors modèles à défaut : la ligne suit son réel. */
async function categoryFor(tx: Db, householdId: string, kind: CategoryKind, name: string, parentId: string | null) {
  const where = { householdId, kind, parentId, archivedAt: null, name: { equals: name, mode: "insensitive" as const } };
  const found = await tx.category.findFirst({ where, select: { id: true } });
  return (found ?? await tx.category.create({ data: { householdId, kind, name, parentId, isTemplate: false }, select: { id: true } })).id;
}

/**
 * Ajoute une ligne, rattachée à sa catégorie (existante ou créée ; parent sans catégorie rattaché aussi). Sous-ligne : le parent doit être une ligne principale du même budget ; elle prend son type et son
 * caractère commun (une réserve est refusée), et le montant direct du parent repasse à 0 (son total devient la somme de ses enfants).
 * Elle se place en dernier.
 */
export async function addItem(householdId: string, budgetId: string, input: ItemFields & { kind: CategoryKind; parentId: string | null }) {
  return oneReserve(() => prisma.$transaction(async (tx) => {
    await lockBudget(tx, householdId, budgetId);
    let kind = input.kind;
    let categoryId: string;
    if (input.reserve && (input.parentId || kind === "INCOME")) throw new LedgerError(RESERVE_TOP);
    if (input.reserve && !input.included) throw new LedgerError(RESERVE_INCLUDED);
    if (input.parentId) {
      const parent = await tx.budgetItem.findFirst({ where: { id: input.parentId, budgetId, householdId } });
      if (!parent) throw new NotFoundError();
      if (parent.parentId) throw new LedgerError("A subcategory cannot have a subcategory.", "parentId");
      kind = parent.kind;
      input = { ...input, shared: parent.shared };
      const parentCategory = parent.categoryId ?? await categoryFor(tx, householdId, kind, parent.label, null);
      await tx.budgetItem.update({ where: { id: parent.id }, data: { amount: 0, categoryId: parentCategory } });
      categoryId = await categoryFor(tx, householdId, kind, input.label, parentCategory);
    } else {
      categoryId = await categoryFor(tx, householdId, kind, input.label, null);
    }
    const last = await tx.budgetItem.aggregate({ where: { budgetId, parentId: input.parentId, kind }, _max: { sortOrder: true } });
    return tx.budgetItem.create({ data: { ...input, kind, categoryId, householdId, budgetId, sortOrder: (last._max.sortOrder ?? -1) + 1 } });
  }));
}

/**
 * Enregistre les lignes modifiées ; le montant d'une ligne qui a des enfants reste 0 (total calculé). Ids hors budget ignorés.
 * Sous-lignes : caractère commun du parent (le changer sur le parent l'applique à ses enfants). Réserve : ligne principale de dépense incluse seulement.
 * Réserves retirées avant d'être posées : la déplacer d'une ligne à l'autre passe en un seul enregistrement.
 */
export async function saveItems(householdId: string, budgetId: string, items: Map<string, ItemFields>) {
  await oneReserve(() => prisma.$transaction(async (tx) => {
    await lockBudget(tx, householdId, budgetId);
    const all = await tx.budgetItem.findMany({ where: { budgetId, householdId }, select: { id: true, parentId: true, kind: true, included: true, reserve: true } });
    const subs = all.filter((i) => i.parentId);
    const parents = new Set(subs.map((p) => p.parentId));
    const children = new Set(subs.map((c) => c.id));
    if (all.some((i) => items.get(i.id)?.reserve && (i.parentId || i.kind === "INCOME"))) throw new LedgerError(RESERVE_TOP);
    // Réserve après enregistrement (absente = inchangée) sur une ligne exclue : refusée.
    if (all.some((i) => { const f = items.get(i.id); return (f?.reserve ?? i.reserve) && !(f?.included ?? i.included); })) throw new LedgerError(RESERVE_INCLUDED);
    const entries = [...items].sort(([, a], [, b]) => Number(!!a.reserve) - Number(!!b.reserve));
    for (const [id, { shared, reserve, ...data }] of entries) {
      const own = children.has(id) ? data : { ...data, shared, reserve, ...(parents.has(id) && { amount: 0 }) };
      await tx.budgetItem.updateMany({ where: { id, budgetId, householdId }, data: own });
      if (parents.has(id) && shared !== undefined) await tx.budgetItem.updateMany({ where: { parentId: id, budgetId, householdId }, data: { shared } });
    }
  }));
}

/** Retire une ligne ; retirer une ligne principale retire ses sous-lignes (FK en cascade). */
export async function removeItem(householdId: string, budgetId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    await lockBudget(tx, householdId, budgetId);
    const { count } = await tx.budgetItem.deleteMany({ where: { id, budgetId, householdId } });
    if (!count) throw new NotFoundError();
  });
}

const isFixed = async (tx: Db, categoryId: string | null) =>
  !!categoryId && !!(await tx.category.findUnique({ where: { id: categoryId }, select: { fixed: true } }))?.fixed;

/** Monte ou descend une ligne parmi ses sœurs (même parent, même type), puis renumérote les sœurs 0…n-1. */
export async function moveItem(householdId: string, budgetId: string, id: string, dir: "up" | "down") {
  await prisma.$transaction(async (tx) => {
    await lockBudget(tx, householdId, budgetId);
    const item = await tx.budgetItem.findFirst({ where: { id, budgetId, householdId } });
    if (!item) throw new NotFoundError();
    // Lignes principales de dépense : on ne se déplace qu'au sein de son groupe (charges fixes ou variables).
    const fixed = item.parentId || item.kind === "INCOME" ? undefined : await isFixed(tx, item.categoryId);
    const siblings = (await tx.budgetItem.findMany({ where: { budgetId, parentId: item.parentId, kind: item.kind }, include: { category: { select: { fixed: true } } } }))
      .filter((s) => fixed === undefined || !!s.category?.fixed === fixed)
      .sort(byOrder);
    const from = siblings.findIndex((s) => s.id === id);
    const to = from + (dir === "up" ? -1 : 1);
    if (to < 0 || to >= siblings.length) return;
    [siblings[from], siblings[to]] = [siblings[to], siblings[from]];
    for (const [i, s] of siblings.entries()) {
      if (s.sortOrder !== i) await tx.budgetItem.update({ where: { id: s.id }, data: { sortOrder: i } });
    }
  });
}
