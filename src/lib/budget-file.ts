import type { BudgetStatus, CategoryKind, PrepaymentMode } from "@prisma/client";
import { addMonths } from "./amortization";
import { budgetPeriod, checkPeriod, formatMonth, lockBudget, parseMonth } from "./budget";
import { prisma } from "./db";
import { formatDay, LedgerError, NotFoundError, parseDay } from "./ledger";
import { checkPrepayments } from "./loans";
import { MAX_CENTS } from "./money";
import { monthPeriod, periodRange, type Period } from "./period";

// Fichier d'un budget (JSON) : budget, opérations, paiements de charges et remboursements anticipés de sa période,
// avec les catégories, charges / crédits et membres qu'ils utilisent. Les identifiants diffèrent d'une base à l'autre :
// dans le fichier, références par index dans la liste correspondante ; à l'import, rapprochement par nom (e-mail pour les membres).

type Ref = number;
type Kind = CategoryKind;
type FileLine = { kind: Kind; label: string; amount: number; included: boolean; recurring: boolean; shared: boolean; reserve: boolean; sortOrder: number; category: Ref | null };
type Loan = { principal: number; annualRate: number; termMonths: number; payment: number | null; insurance: number };

export type BudgetFile = {
  version: 2; // la version 1 (budget d'un mois, champ `month`) est encore acceptée à l'import
  start: string; // AAAA-MM-JJ, ouverture
  end: string; // AAAA-MM-JJ, fermeture
  members: { email: string; name: string }[];
  categories: { kind: Kind; name: string; parent: Ref | null; fixed: boolean; savings: boolean }[]; // parent toujours avant ses enfants
  charges: { kind: "EXPENSE"; name: string; category: Ref; active: boolean; dueDay: number; startMonth: string; endMonth: string | null; shared: boolean; loan: Loan | null }[];
  budget: { status: BudgetStatus; items: (FileLine & { children: FileLine[] })[] } | null;
  transactions: {
    kind: Kind; amount: number; occurredOn: string; note: string | null; category: Ref | null; shared: boolean; paidBy: Ref; createdBy: Ref;
    payment: Ref | null; // charge réglée
    paymentMonth: string | null; // AAAA-MM : mois d'échéance de cette charge
    prepayment: { charge: Ref; mode: PrepaymentMode } | null; // remboursement anticipé du crédit de cette charge
  }[];
};

/** Liste + index : `ref(id)` ajoute l'objet à la première demande (`make` peut référencer d'autres objets avant lui). */
function indexer<T>(make: (id: string) => T) {
  const list: T[] = [], idx = new Map<string, number>();
  const ref = (id: string) => {
    let i = idx.get(id);
    if (i === undefined) idx.set(id, (i = list.push(make(id)) - 1));
    return i;
  };
  return { list, ref };
}

/** Tout le budget du foyer (sa période), prêt à sérialiser. */
export async function exportBudget(householdId: string, budgetId: string): Promise<BudgetFile> {
  const budget = await prisma.budget.findFirst({ where: { id: budgetId, householdId }, include: { items: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] } } });
  if (!budget) throw new NotFoundError();
  const period = budgetPeriod(budget);
  const [transactions, categories, users] = await Promise.all([
    prisma.transaction.findMany({
      where: { householdId, occurredOn: periodRange(period) },
      include: { fixedPayment: true, prepayment: { include: { loan: true } } },
      orderBy: [{ occurredOn: "asc" }, { createdAt: "asc" }],
    }),
    prisma.category.findMany({ where: { householdId } }),
    prisma.user.findMany({ where: { householdId } }),
  ]);
  // Charges de la période (actives ou non) et celles réglées ou remboursées par une opération de la période.
  const first = addMonths(period.start, 0), last = addMonths(period.end, 0);
  const linked = transactions.flatMap((t) => [t.fixedPayment?.fixedChargeId, t.prepayment?.loan.fixedChargeId].filter((id): id is string => !!id));
  const chargeRows = await prisma.fixedCharge.findMany({
    where: { householdId, OR: [{ startMonth: { lte: last }, OR: [{ endMonth: null }, { endMonth: { gte: first } }] }, { id: { in: linked } }] },
    include: { loan: true },
    orderBy: [{ dueDay: "asc" }, { name: "asc" }],
  });

  const catById = new Map(categories.map((c) => [c.id, c]));
  const cats = indexer((id): BudgetFile["categories"][number] => {
    const c = catById.get(id)!;
    return { kind: c.kind, name: c.name, parent: c.parentId ? cats.ref(c.parentId) : null, fixed: c.fixed, savings: c.savings };
  });
  const cat = (id: string | null) => (id ? cats.ref(id) : null);
  const userById = new Map(users.map((u) => [u.id, u]));
  const members = indexer((id) => ({ email: userById.get(id)!.email, name: userById.get(id)!.name }));
  const chargeById = new Map(chargeRows.map((c) => [c.id, c]));
  const charges = indexer((id) => {
    const { name, categoryId, active, dueDay, startMonth, endMonth, shared, loan: l } = chargeById.get(id)!;
    const loan = l && { principal: l.principal, annualRate: l.annualRate, termMonths: l.termMonths, payment: l.payment, insurance: l.insurance };
    return { kind: "EXPENSE" as const, name, category: cats.ref(categoryId), active, dueDay, startMonth: formatMonth(startMonth), endMonth: endMonth && formatMonth(endMonth), shared, loan };
  });
  chargeRows.forEach((c) => charges.ref(c.id));

  const line = (i: (typeof budget)["items"][number]): FileLine =>
    ({ kind: i.kind, label: i.label, amount: i.amount, included: i.included, recurring: i.recurring, shared: i.shared, reserve: i.reserve, sortOrder: i.sortOrder, category: cat(i.categoryId) });
  const items = budget.items;
  const fileBudget = {
    status: budget.status,
    items: items.filter((i) => !i.parentId).map((top) => ({ ...line(top), children: items.filter((c) => c.parentId === top.id).map(line) })),
  };
  const fileTransactions = transactions.map((t) => ({
    kind: t.kind, amount: t.amount, occurredOn: formatDay(t.occurredOn), note: t.note, category: cat(t.categoryId), shared: t.shared,
    paidBy: members.ref(t.paidById), createdBy: members.ref(t.createdById),
    payment: t.fixedPayment ? charges.ref(t.fixedPayment.fixedChargeId) : null,
    paymentMonth: t.fixedPayment ? formatMonth(t.fixedPayment.month) : null,
    prepayment: t.prepayment ? { charge: charges.ref(t.prepayment.loan.fixedChargeId), mode: t.prepayment.mode } : null,
  }));
  return { version: 2, start: formatDay(period.start), end: formatDay(period.end), members: members.list, categories: cats.list, charges: charges.list, budget: fileBudget, transactions: fileTransactions };
}

// --- Lecture du fichier (envoyé par l'utilisateur : tout est vérifié avant d'écrire) ---

const fail = (what: string): never => {
  throw new LedgerError(`Invalid file: ${what}.`);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v: unknown, what: string) => (Array.isArray(v) ? v : fail(what));
// Borne haute : colonnes Int PostgreSQL.
const int = (v: unknown, what: string, min = 0, max = MAX_CENTS) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : fail(what));
const bool = (v: unknown, what: string) => (typeof v === "boolean" ? v : fail(what));
const text = (v: unknown, what: string) => (typeof v === "string" && v.trim() && v.length <= 200 ? v : fail(what));
const oneOf = <T extends string>(v: unknown, values: readonly T[], what: string) => (values.includes(v as T) ? (v as T) : fail(what));
const ref = (v: unknown, len: number, what: string) => int(v, what, 0, len - 1);
const refOrNull = (v: unknown, len: number, what: string) => (v === null ? null : ref(v, len, what));
const KINDS = ["INCOME", "EXPENSE"] as const;

/** JSON exporté → BudgetFile vérifié (types, bornes, références, dates dans la période). Lève une LedgerError au message lisible. */
export function parseBudgetFile(raw: string): BudgetFile {
  let f: unknown;
  try {
    f = JSON.parse(raw);
  } catch {
    fail("unreadable JSON");
  }
  if (!isObj(f) || (f.version !== 1 && f.version !== 2)) fail("unknown version (export again from Foyra)");
  const o = f as Record<string, unknown>;
  // Version 1 : un mois civil complet (champ `month`).
  const v1 = o.version === 1;
  const month = v1 && typeof o.month === "string" ? parseMonth(o.month) : null;
  const period: Period | null = v1
    ? month && monthPeriod(month)
    : typeof o.start === "string" && typeof o.end === "string" && parseDay(o.start) && parseDay(o.end) && parseDay(o.end)! >= parseDay(o.start)! ? { start: parseDay(o.start)!, end: parseDay(o.end)! } : null;
  if (!period) fail(v1 ? "month" : "budget period");
  const { start, end } = period!;
  const members = arr(o.members, "members").map((m, k) => {
    if (!isObj(m)) fail(`member ${k + 1}`);
    const x = m as Record<string, unknown>;
    return { email: text(x.email, `email of member ${k + 1}`), name: text(x.name, `name of member ${k + 1}`) };
  });
  const categories: BudgetFile["categories"] = [];
  arr(o.categories, "categories").forEach((c, k) => {
    if (!isObj(c)) fail(`category ${k + 1}`);
    const what = `category ${k + 1}`;
    const kind = oneOf(c.kind, KINDS, what);
    const parent = refOrNull(c.parent, k, what); // parent déjà lu
    if (parent !== null && categories[parent].kind !== kind) fail(what);
    categories.push({ kind, name: text(c.name, what), parent, fixed: bool(c.fixed, what), savings: bool(c.savings, what) });
  });
  const nc = categories.length;
  const charges = arr(o.charges, "charges").map((c, k) => {
    if (!isObj(c)) fail(`charge ${k + 1}`);
    const what = `charge ${k + 1}`;
    const startMonth = typeof c.startMonth === "string" && parseMonth(c.startMonth) ? c.startMonth : fail(what);
    const endMonth = c.endMonth === null ? null : typeof c.endMonth === "string" && parseMonth(c.endMonth) && c.endMonth >= startMonth ? c.endMonth : fail(what);
    let loan: Loan | null = null;
    if (c.loan !== null) {
      if (!isObj(c.loan)) fail(what);
      const l = c.loan as Record<string, unknown>;
      loan = {
        principal: int(l.principal, what, 1), annualRate: int(l.annualRate, what, 0, 50_000), termMonths: int(l.termMonths, what, 1, 600),
        payment: l.payment === null ? null : int(l.payment, what, 1), insurance: int(l.insurance, what),
      };
    }
    return {
      kind: oneOf(c.kind, ["EXPENSE"] as const, what), name: text(c.name, what), active: bool(c.active, what),
      category: categories[ref(c.category, nc, what)].kind === "EXPENSE" ? (c.category as number) : fail(`${what} (income category)`),
      dueDay: int(c.dueDay, what, 1, 31), startMonth, endMonth, shared: bool(c.shared, what), loan,
    };
  });
  const line = (l: unknown, what: string, kind?: Kind): FileLine => {
    if (!isObj(l)) fail(what);
    const x = l as Record<string, unknown>;
    const k = oneOf(x.kind, KINDS, what);
    if (kind && k !== kind) fail(what);
    return {
      kind: k, label: text(x.label, what), amount: int(x.amount, what), included: bool(x.included, what), recurring: bool(x.recurring, what),
      shared: bool(x.shared, what), reserve: bool(x.reserve, what), sortOrder: int(x.sortOrder, what, -1e9, 1e9), category: refOrNull(x.category, nc, what),
    };
  };
  let budget: BudgetFile["budget"] = null;
  if (o.budget !== null) {
    if (!isObj(o.budget)) fail("budget");
    const b = o.budget as Record<string, unknown>;
    const items = arr(b.items, "budget lines").map((i, k) => {
      const top = line(i, `budget line ${k + 1}`);
      const children = arr((i as Record<string, unknown>).children, `budget line ${k + 1}`).map((c, j) => line(c, `sub-line ${j + 1} of line ${k + 1}`, top.kind));
      if (children.some((c) => c.reserve)) fail(`budget line ${k + 1} (reserve as a sub-line)`);
      return { ...top, children };
    });
    if (items.filter((i) => i.reserve).length > 1) fail("several reserves");
    budget = { status: oneOf(b.status, ["DRAFT", "VALIDATED"] as const, "budget status"), items };
  }
  const paid = new Set<string>();
  const transactions = arr(o.transactions, "transactions").map((t, k) => {
    if (!isObj(t)) fail(`transaction ${k + 1}`);
    const what = `transaction ${k + 1}`;
    const day = typeof t.occurredOn === "string" ? parseDay(t.occurredOn) : null;
    if (!day || day < start || day > end) fail(`${what} (date outside the budget period)`);
    const payment = refOrNull(t.payment, charges.length, what);
    // Version 1 : le paiement porte sur le mois du fichier.
    const paymentMonth = payment === null ? null : typeof t.paymentMonth === "string" && parseMonth(t.paymentMonth) ? t.paymentMonth : v1 ? formatMonth(month!) : fail(`${what} (payment month)`);
    if (payment !== null && (paid.has(`${payment}:${paymentMonth}`) || !paid.add(`${payment}:${paymentMonth}`))) fail(`${what} (charge already paid for this month)`);
    let prepayment: BudgetFile["transactions"][number]["prepayment"] = null;
    if (t.prepayment !== null) {
      if (!isObj(t.prepayment)) fail(what);
      const p = t.prepayment as Record<string, unknown>;
      const charge = ref(p.charge, charges.length, what);
      if (!charges[charge].loan) fail(`${what} (missing loan)`);
      prepayment = { charge, mode: oneOf(p.mode, ["REDUCE_TERM", "REDUCE_PAYMENT"] as const, what) };
    }
    return {
      kind: oneOf(t.kind, KINDS, what), amount: int(t.amount, what, 1), occurredOn: t.occurredOn as string,
      note: t.note === null ? null : typeof t.note === "string" ? t.note.slice(0, 500) : fail(what),
      category: refOrNull(t.category, nc, what), shared: bool(t.shared, what),
      paidBy: ref(t.paidBy, members.length, what), createdBy: ref(t.createdBy, members.length, what), payment, paymentMonth, prepayment,
    };
  });
  return { version: 2, start: formatDay(start), end: formatDay(end), members, categories, charges, budget, transactions };
}

// --- Import ---

const ci = (name: string) => ({ equals: name, mode: "insensitive" as const });

/**
 * Rend la période du foyer identique au fichier : budget de cette période exacte (lignes et statut ; supprimé s'il n'y en a pas dans le fichier ;
 * créé si besoin, sans chevaucher un autre budget), opérations de la période, paiements de charges et remboursements anticipés.
 * Le tout en une transaction SQL.
 * Membres retrouvés par e-mail puis par nom (jamais créés). Catégories, charges et crédits retrouvés par nom
 * (créés à défaut) et mis aux valeurs du fichier : groupe fixe / épargne des catégories, réglages des charges, conditions des crédits.
 */
export async function importBudget(householdId: string, file: BudgetFile): Promise<string | null> {
  const period: Period = { start: parseDay(file.start)!, end: parseDay(file.end)! };
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Household" WHERE "id" = ${householdId} FOR UPDATE`;
    const users = await tx.user.findMany({ where: { householdId }, select: { id: true, email: true, name: true } });
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    const members = file.members.map((m) => {
      const u = users.find((u) => same(u.email, m.email)) ?? users.find((u) => same(u.name, m.name));
      return u ? u.id : fail(`member "${m.name}" (${m.email}) not found: create them in Members, then import again`);
    });

    const cats: string[] = [];
    for (const c of file.categories) {
      const parentId = c.parent === null ? null : cats[c.parent];
      const flags = parentId ? {} : { fixed: c.fixed, savings: c.savings }; // les sous-catégories suivent leur parent
      const found = await tx.category.findFirst({ where: { householdId, kind: c.kind, parentId, name: ci(c.name) }, select: { id: true } });
      cats.push(found
        ? (await tx.category.update({ where: { id: found.id }, data: flags, select: { id: true } })).id
        : (await tx.category.create({ data: { householdId, kind: c.kind, name: c.name, parentId, isTemplate: false, ...flags }, select: { id: true } })).id);
    }
    const catId = (r: Ref | null) => (r === null ? null : cats[r]);

    const charges: string[] = [], loans: (string | null)[] = [];
    for (const { kind: _, loan, category, startMonth, endMonth, ...c } of file.charges) {
      const data = { ...c, categoryId: cats[category], startMonth: parseMonth(startMonth)!, endMonth: endMonth ? parseMonth(endMonth) : null };
      const found = await tx.fixedCharge.findFirst({ where: { householdId, name: ci(c.name) }, select: { id: true } });
      const id = found ? (await tx.fixedCharge.update({ where: { id: found.id }, data })).id : (await tx.fixedCharge.create({ data: { ...data, householdId } })).id;
      charges.push(id);
      loans.push(loan ? (await tx.loan.upsert({ where: { fixedChargeId: id }, create: { ...loan, householdId, fixedChargeId: id }, update: loan })).id : null);
    }

    // Opérations de la période : leur suppression emporte paiements de charges et remboursements anticipés liés.
    await tx.transaction.deleteMany({ where: { householdId, occurredOn: periodRange(period) } });

    const sameBudget = { householdId, startsOn: period.start, endsOn: period.end };
    let budgetId: string | null = null;
    if (!file.budget) await tx.budget.deleteMany({ where: sameBudget });
    else {
      let budget = await tx.budget.findFirst({ where: sameBudget });
      if (!budget) {
        await checkPeriod(tx, householdId, period);
        budget = await tx.budget.create({ data: { householdId, startsOn: period.start, endsOn: period.end } });
      }
      budgetId = budget.id;
      await lockBudget(tx, householdId, budget.id, false);
      await tx.budgetItem.deleteMany({ where: { budgetId: budget.id } });
      for (const { children, category, ...top } of file.budget.items) {
        const parent = await tx.budgetItem.create({ data: { ...top, categoryId: catId(category), householdId, budgetId: budget.id } });
        if (children.length) {
          await tx.budgetItem.createMany({
            data: children.map(({ category: c, ...child }) => ({ ...child, categoryId: catId(c), householdId, budgetId: budget.id, parentId: parent.id })),
          });
        }
      }
      await tx.budget.update({ where: { id: budget.id }, data: { status: file.budget.status } });
    }

    for (const t of file.transactions) {
      const { id } = await tx.transaction.create({
        data: {
          householdId, kind: t.kind, amount: t.amount, occurredOn: parseDay(t.occurredOn)!, note: t.note, categoryId: catId(t.category), shared: t.shared,
          paidById: members[t.paidBy], createdById: members[t.createdBy],
        },
      });
      if (t.payment !== null) {
        const month = parseMonth(t.paymentMonth!)!;
        if (await tx.fixedChargePayment.count({ where: { fixedChargeId: charges[t.payment], month } })) fail(`a payment of this charge already exists for ${t.paymentMonth}, outside the imported period`);
        await tx.fixedChargePayment.create({ data: { householdId, fixedChargeId: charges[t.payment], month, transactionId: id } });
      }
      if (t.prepayment) await tx.loanPrepayment.create({ data: { householdId, loanId: loans[t.prepayment.charge]!, transactionId: id, mode: t.prepayment.mode } });
    }
    // Mêmes règles qu'à la saisie (prepay) : chaque anticipé importé s'applique en entier.
    for (const l of new Set(file.transactions.flatMap((t) => (t.prepayment ? [loans[t.prepayment.charge]!] : [])))) await checkPrepayments(tx, householdId, l);
    return budgetId;
  }, { timeout: 30_000 });
}
