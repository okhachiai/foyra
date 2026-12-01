import { monthPeriod } from "./period";
import { beforeEach, describe, expect, it } from "vitest";
import { setupHousehold } from "./auth";
import {
  actualTotals, addItem, budgetSeeds, budgetTotals, buildTree, envelopes, incomeLines, carryOver, addIncomeLine, closeBudget, createBudget, deleteBudget, fromTemplates, validateBudget, getBudgetById, getBudgetOn, moveItem, neighbours, parseMonth, pickBudget, removeItem, saveItems, setBudgetPeriod, setBudgetStatus, uncoveredFixedLines, type Item,
} from "./budget";
import { updateCategory } from "./categories";
import { prisma } from "./db";
import { createEntry, LedgerError, NotFoundError, parseDay } from "./ledger";
import { savingsCategory } from "./savings";

// --- Calculs purs ---

let n = 0;
const item = (o: Partial<Item>): Item => ({
  id: `i${++n}`, parentId: null, categoryId: null, kind: "EXPENSE", label: `L${n}`, amount: 0, included: true, recurring: true, sortOrder: n, shared: true, reserve: false, ...o,
});

describe("totaux du budget (sans double comptage)", () => {
  const salaire = item({ id: "sal", kind: "INCOME", amount: 250000 });
  const factures = item({ id: "fac", amount: 99999, category: { fixed: true } }); // montant direct parasite : jamais compté
  const elec = item({ parentId: "fac", amount: 8000 });
  const eau = item({ parentId: "fac", amount: 3000 });
  const divers = item({ id: "div", amount: 5000 });

  it("Parent avec enfants = somme des enfants inclus ; sans enfants = son propre montant", () => {
    const [fac] = buildTree([factures, elec, eau]);
    expect(fac.total).toBe(11000);
    expect(budgetTotals([salaire, factures, elec, eau, divers])).toEqual({ income: 250000, expense: 16000, fixed: 11000, savings: 0, variable: 5000, remaining: 234000 });
  });

  it("Exclure une sous-ligne la retire du total de son parent", () => {
    expect(budgetTotals([factures, elec, { ...eau, included: false }, divers]).expense).toBe(13000);
  });

  it("Exclure une ligne principale exclut toute sa branche", () => {
    expect(budgetTotals([salaire, { ...factures, included: false }, elec, eau, divers])).toEqual({ income: 250000, expense: 5000, fixed: 0, savings: 0, variable: 5000, remaining: 245000 });
    expect(budgetTotals([{ ...salaire, included: false }]).income).toBe(0);
  });

  it("Savings sortie des charges fixes : reste = revenus − fixes − variables − épargne", () => {
    const t = budgetTotals([
      item({ kind: "INCOME", amount: 300000 }),
      item({ amount: 100000, category: { fixed: true } }),
      item({ amount: 50000, category: { fixed: true, savings: true } }),
      item({ amount: 80000 }),
    ]);
    expect(t).toEqual({ income: 300000, fixed: 100000, savings: 50000, variable: 80000, expense: 230000, remaining: 70000 });
  });

  it("Savings = max(prévu, versé)", () => {
    const items = [item({ kind: "INCOME", amount: 300000 }), item({ amount: 50000, category: { fixed: true, savings: true } })];
    expect(budgetTotals(items, 150000)).toMatchObject({ savings: 150000, remaining: 150000 });
    expect(budgetTotals(items, 20000)).toMatchObject({ savings: 50000, remaining: 250000 });
    expect(budgetTotals([item({ kind: "INCOME", amount: 300000 })], 150000)).toMatchObject({ savings: 150000, remaining: 150000 });
  });

  it("Reste négatif possible", () => {
    expect(budgetTotals([item({ kind: "INCOME", amount: 100 }), item({ amount: 250 })]).remaining).toBe(-150);
  });
});

describe("enveloppes (pures)", () => {
  const env = (items: Item[], actual: Record<string, number>) => envelopes(buildTree(items).map((t) => ({ ...t, actual: actual[t.id] ?? 0 })));

  it("enveloppes : dépassement absorbé par la réserve", () => {
    const { lines, reserve } = env([
      item({ id: "c", label: "Courses", amount: 30000 }),
      item({ id: "s", label: "Sorties", amount: 0 }),
      item({ id: "r", label: "Réserve imprévus", amount: 8856, reserve: true }),
    ], { c: 25000, s: 5000 });
    expect(lines).toEqual([
      { id: "c", label: "Courses", planned: 30000, actual: 25000, left: 5000 },
      { id: "s", label: "Sorties", planned: 0, actual: 5000, left: -5000 },
    ]);
    expect(reserve).toEqual({ id: "r", label: "Réserve imprévus", planned: 8856, actual: 0, left: 3856, overrun: 5000 });
  });

  it("enveloppes : lignes perso, fixes et exclues ignorées", () => {
    const { lines, reserve } = env([
      item({ id: "c", amount: 1000 }),
      item({ id: "p", amount: 1000, shared: false }),
      item({ id: "f", amount: 1000, category: { fixed: true } }),
      item({ id: "x", amount: 1000, included: false }),
      item({ id: "i", amount: 1000, kind: "INCOME", reserve: true }),
      item({ id: "xr", amount: 1000, included: false, reserve: true }),
    ], { p: 9000, f: 9000, x: 9000, i: 9000 });
    expect(lines.map((l) => l.id)).toEqual(["c"]);
    expect(reserve).toBeNull(); // réserve sur un revenu ou une ligne exclue : ignorée
  });
});

describe("échéances prévues au budget", () => {
  it("lignes fixes incluses > 0 sans charge de même catégorie ; une charge sur le parent couvre la branche", () => {
    const tree = buildTree([
      item({ id: "loyer", categoryId: "cLoyer", amount: 100000, category: { fixed: true } }),
      item({ id: "fac", categoryId: "cFac", category: { fixed: true } }),
      item({ id: "elec", parentId: "fac", categoryId: "cElec", amount: 8000 }),
      item({ id: "eau", parentId: "fac", categoryId: "cEau", amount: 3000 }),
      item({ id: "gaz", parentId: "fac", categoryId: "cGaz", amount: 2000, included: false }),
      item({ id: "zero", categoryId: "cZero", amount: 0, category: { fixed: true } }),
      item({ id: "abo", categoryId: "cAbo", category: { fixed: true } }),
      item({ id: "net", parentId: "abo", categoryId: "cNet", amount: 4000 }),
      item({ id: "var", categoryId: "cVar", amount: 5000 }),
      item({ id: "ep", categoryId: "cEp", amount: 5000, category: { fixed: true, savings: true } }),
    ]);
    expect(uncoveredFixedLines(tree, new Set(["cEau", "cAbo"])).map((l) => l.id)).toEqual(["loyer", "elec"]);
  });
});

describe("reprise et modèles (purs)", () => {
  it("reprise : shared et reserve recopiés", () => {
    const [perso, res] = carryOver([item({ label: "Perso", shared: false }), item({ label: "Réserve", reserve: true })]);
    expect(perso).toMatchObject({ shared: false, reserve: false });
    expect(res).toMatchObject({ shared: true, reserve: true });
  });

  it("Reprise : seules les lignes récurrentes, structure et valeurs conservées, sans identifiant", () => {
    const loyer = item({ id: "loy", label: "Rent", amount: 95000 });
    const fac = item({ id: "f", label: "Bills", recurring: false, amount: 0 });
    const elec = item({ parentId: "f", label: "Electricity", amount: 8000 });
    const cadeau = item({ parentId: "f", label: "Cadeau", recurring: false, amount: 3000 });
    const vacances = item({ label: "Vacances", recurring: false, amount: 50000 });
    const seeds = carryOver([loyer, fac, elec, cadeau, vacances]);
    expect(seeds.map((s) => s.label)).toEqual(["Rent", "Bills"]); // parent ramené par son enfant récurrent
    expect(seeds[0]).toMatchObject({ amount: 95000, children: [] });
    expect(seeds[1].children).toEqual([expect.objectContaining({ label: "Electricity", amount: 8000 })]);
    expect(JSON.stringify(seeds)).not.toMatch(/"id"|"parentId"/);
  });

  it("Modèles : catégories actives marquées modèle ; montants à 0", () => {
    const c = (o: object) => ({ id: "x", kind: "EXPENSE" as const, name: "X", enabled: true, recurring: true, isTemplate: true, sortOrder: 0, archivedAt: null, ...o });
    const seeds = fromTemplates([
      { ...c({ id: "a", name: "Housing" }), children: [c({ id: "a1", name: "Rent" }), c({ id: "a2", name: "Old", archivedAt: new Date() })] },
      { ...c({ id: "b", name: "Hors modèle", isTemplate: false }), children: [] },
      { ...c({ id: "d", name: "Divers", enabled: false }), children: [] },
    ]);
    expect(seeds.map((s) => [s.label, s.amount, s.included, s.children.map((k) => k.label)])).toEqual([
      ["Housing", 0, true, ["Rent"]],
      ["Divers", 0, false, []],
    ]);
  });
});

// --- Base de données ---

let hh: string;
let user: string;
const oct = parseMonth("2026-10")!;
const nov = parseMonth("2026-11")!;
const items = (budgetId: string) => prisma.budgetItem.findMany({ where: { budgetId } });
const find = async (budgetId: string, label: string) => (await items(budgetId)).find((i) => i.label === label)!;
const fields = (i: Item, o: Partial<Item> = {}) => ({ label: i.label, amount: i.amount, included: i.included, recurring: i.recurring, ...o });

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Transaction", "Category", "Session", "User", "Household" CASCADE`);
  const admin = (await setupHousehold({ householdName: "Test", name: "Admin", email: "a@test.fr", password: "password1" }))!;
  hh = admin.householdId;
  user = admin.id;
});

describe("budget mensuel", () => {
  it("Reste réel : opérations du mois par groupe (sous-catégorie → parent, sans catégorie → variable), autres mois exclus", async () => {
    const cat = async (name: string) => (await prisma.category.findFirstOrThrow({ where: { householdId: hh, name } })).id;
    const op = (kind: "INCOME" | "EXPENSE", amount: number, categoryId: string | null, d = "2026-11-09") =>
      createEntry(hh, user, { paidById: user, kind, amount, occurredOn: parseDay(d)!, note: null, categoryId });
    await op("INCOME", 300000, await cat("Salary 1"));
    await op("EXPENSE", 90000, await cat("Rent"));
    await op("EXPENSE", 4000, await cat("Market"));
    await op("EXPENSE", 1000, null);
    await op("EXPENSE", 50000, await savingsCategory(hh));
    await op("EXPENSE", 99900, null, "2026-10-31");
    expect(await actualTotals(hh, monthPeriod(nov))).toEqual({ income: 300000, fixed: 90000, variable: 5000, savings: 50000, expense: 145000, remaining: 155000 });
  });

  it("Jamais créé implicitement ; création explicite depuis les modèles (aucun budget antérieur), montants à 0", async () => {
    expect(await getBudgetOn(hh, nov)).toBeNull();
    const b = await createBudget(hh, monthPeriod(nov));
    const got = (await getBudgetOn(hh, nov))!;
    expect(got).toMatchObject({ id: b.id, status: "DRAFT", totals: { income: 0, expense: 0, remaining: 0 } });
    expect(got.tree.find((t) => t.label === "Bills")!.children.map((c) => c.label)).toEqual(["Electricity", "Gas", "Water", "Internet", "Phones"]);
  });

  it("Ligne ajoutée : rattachée à une catégorie (existante de même nom, sinon créée) pour suivre son réel", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    const abos = await addItem(hh, b.id, { kind: "EXPENSE", parentId: null, label: "Subscriptions", amount: 0, included: true, recurring: true });
    const cookido = await addItem(hh, b.id, { kind: "EXPENSE", parentId: abos.id, label: "Cookido", amount: 600, included: true, recurring: true });
    const cat = await prisma.category.findUniqueOrThrow({ where: { id: cookido.categoryId! } });
    expect(cat).toMatchObject({ name: "Cookido", parentId: abos.categoryId, kind: "EXPENSE", isTemplate: false });
    const factures = await find(b.id, "Bills");
    const gaz = await addItem(hh, b.id, { kind: "EXPENSE", parentId: factures.id, label: "gas", amount: 0, included: true, recurring: true });
    expect(gaz.categoryId).toBe((await find(b.id, "Gas")).categoryId);
  });

  it("Income saisis à la création : remplacent les revenus proposés ; catégorie hors foyer ignorée", async () => {
    const proposed = incomeLines(await budgetSeeds(prisma, hh, nov));
    expect(proposed.length).toBeGreaterThan(0);
    const b = await createBudget(hh, monthPeriod(nov), [{ label: "Salaire", amount: 250000, categoryId: proposed[0].categoryId }, { label: "Prime", amount: 30000, categoryId: "étranger" }]);
    const inc = (await items(b.id)).filter((i) => i.kind === "INCOME").sort((x, y) => x.sortOrder - y.sortOrder);
    // Le revenu saisi remplace la ligne de sa catégorie ; les autres catégories de revenu du catalogue restent (à 0).
    expect(inc.slice(0, 2).map((i) => [i.label, i.amount, i.categoryId])).toEqual([["Salaire", 250000, proposed[0].categoryId], ["Prime", 30000, null]]);
    expect(inc.slice(2).map((i) => i.categoryId).sort()).toEqual(proposed.slice(1).map((p) => p.categoryId).sort());
    expect((await getBudgetOn(hh, nov))!.totals.income).toBe(280000);
  });

  it("Périodes : créations simultanées identiques → un seul budget ; un chevauchement raccourcit le voisin ; recouvrement total refusé (application et SQL)", async () => {
    const results = await Promise.allSettled([createBudget(hh, monthPeriod(nov)), createBudget(hh, monthPeriod(nov))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.budget.count()).toBe(1);
    const nov1 = (await prisma.budget.findFirstOrThrow()).id;
    await createBudget(hh, { start: parseDay("2026-11-30")!, end: parseDay("2026-12-15")! }); // chevauche : novembre s'arrête la veille
    expect((await prisma.budget.findUniqueOrThrow({ where: { id: nov1 } })).endsOn).toEqual(parseDay("2026-11-29"));
    await expect(createBudget(hh, { start: parseDay("2026-11-30")!, end: parseDay("2026-12-20")! })).rejects.toMatchObject({ field: "startsOn" }); // recouvre entièrement le budget voisin
    await expect(prisma.budget.create({ data: { householdId: hh, startsOn: parseDay("2026-11-10")!, endsOn: parseDay("2026-11-12")! } })).rejects.toThrow();
    await expect(createBudget(hh, { start: parseDay("2026-12-10")!, end: parseDay("2026-12-01")! })).rejects.toMatchObject({ field: "endsOn" });
    // Jours contigus et trous : permis.
    await createBudget(hh, { start: parseDay("2026-12-16")!, end: parseDay("2026-12-31")! });
    await createBudget(hh, { start: parseDay("2027-01-05")!, end: parseDay("2027-01-31")! });
    expect(await prisma.budget.count()).toBe(4);
  });

  it("Budget par période : le réel suit les dates (bornes incluses), plusieurs mois possibles", async () => {
    const cat = (await prisma.category.findFirstOrThrow({ where: { householdId: hh, name: "Market" } })).id;
    const op = (d: string, amount: number) => createEntry(hh, user, { paidById: user, kind: "EXPENSE", amount, occurredOn: parseDay(d)!, note: null, categoryId: cat, shared: true });
    const b = await createBudget(hh, { start: parseDay("2026-10-25")!, end: parseDay("2026-11-24")! });
    for (const [d, a] of [["2026-10-24", 1], ["2026-10-25", 10], ["2026-11-10", 100], ["2026-11-24", 1000], ["2026-11-25", 10000]] as const) await op(d, a);
    const got = (await getBudgetById(hh, b.id))!;
    expect(got.period).toEqual({ start: parseDay("2026-10-25"), end: parseDay("2026-11-24") });
    expect(got.tree.flatMap((n) => [n, ...n.children]).find((l) => l.label === "Market")!.actual).toBe(1110);
    expect((await actualTotals(hh, got.period)).variable).toBe(1110);
    expect((await getBudgetOn(hh, parseDay("2026-11-24")!))!.id).toBe(b.id);
    expect(await getBudgetOn(hh, parseDay("2026-11-25")!)).toBeNull();
  });

  it("Fermer : la fermeture passe à aujourd'hui (jamais avant l'ouverture, jamais repoussée) ; modifier les dates raccourcit le voisin chevauché", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    await closeBudget(hh, b.id, parseDay("2026-11-12")!);
    expect((await prisma.budget.findUniqueOrThrow({ where: { id: b.id } })).endsOn).toEqual(parseDay("2026-11-12"));
    await closeBudget(hh, b.id, parseDay("2026-11-20")!); // pas repoussée
    expect((await prisma.budget.findUniqueOrThrow({ where: { id: b.id } })).endsOn).toEqual(parseDay("2026-11-12"));
    await closeBudget(hh, b.id, parseDay("2026-10-01")!); // pas avant l'ouverture
    expect((await prisma.budget.findUniqueOrThrow({ where: { id: b.id } })).endsOn).toEqual(parseDay("2026-11-01"));
    const next = await createBudget(hh, { start: parseDay("2026-12-01")!, end: parseDay("2026-12-31")! });
    await expect(setBudgetPeriod(hh, b.id, { start: parseDay("2026-10-01")!, end: parseDay("2027-02-01")! })).rejects.toMatchObject({ field: "startsOn" }); // recouvre tout décembre
    await setBudgetPeriod(hh, b.id, { start: parseDay("2026-11-01")!, end: parseDay("2026-12-05")! });
    expect((await prisma.budget.findUniqueOrThrow({ where: { id: next.id } })).startsOn).toEqual(parseDay("2026-12-06"));
    await setBudgetPeriod(hh, b.id, { start: parseDay("2026-11-01")!, end: parseDay("2026-11-30")! }); // rouvrir
    await setBudgetPeriod(hh, next.id, { start: parseDay("2026-12-01")!, end: parseDay("2027-01-15")! });
    expect((await getBudgetOn(hh, parseDay("2027-01-10")!))!.id).toBe(next.id);
  });

  it("Valider : la fermeture devient aujourd'hui (jamais avant l'ouverture), le budget est validé ; repousser raccourcit le suivant", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    const next = await createBudget(hh, { start: parseDay("2026-12-01")!, end: parseDay("2026-12-31")! });
    await validateBudget(hh, b.id, parseDay("2026-12-10")!);
    const got = await prisma.budget.findUniqueOrThrow({ where: { id: b.id } });
    expect([got.status, got.endsOn]).toEqual(["VALIDATED", parseDay("2026-12-10")]);
    expect((await prisma.budget.findUniqueOrThrow({ where: { id: next.id } })).startsOn).toEqual(parseDay("2026-12-11"));
    await validateBudget(hh, b.id, parseDay("2026-10-01")!);
    expect((await prisma.budget.findUniqueOrThrow({ where: { id: b.id } })).endsOn).toEqual(parseDay("2026-11-01"));
  });

  it("Suppression : le budget et ses lignes partent, les opérations restent", async () => {
    const cat = (await prisma.category.findFirstOrThrow({ where: { householdId: hh, name: "Market" } })).id;
    const b = await createBudget(hh, monthPeriod(nov));
    await createEntry(hh, user, { paidById: user, kind: "EXPENSE", amount: 500, occurredOn: parseDay("2026-11-10")!, note: null, categoryId: cat, shared: true });
    await deleteBudget(hh, b.id);
    expect(await prisma.budget.count()).toBe(0);
    expect(await prisma.budgetItem.count()).toBe(0);
    expect(await prisma.transaction.count({ where: { householdId: hh } })).toBe(1);
  });

  it("pickBudget : demandé, sinon celui d'aujourd'hui, sinon le dernier terminé, sinon le premier à venir ; voisins dans le temps", async () => {
    expect(await pickBudget(hh, parseDay("2026-11-10")!)).toBeNull();
    const o = await createBudget(hh, monthPeriod(oct)), n = await createBudget(hh, monthPeriod(nov));
    expect((await pickBudget(hh, parseDay("2026-11-10")!))!.id).toBe(n.id);
    expect((await pickBudget(hh, parseDay("2026-11-10")!, o.id))!.id).toBe(o.id);
    expect((await pickBudget(hh, parseDay("2026-12-20")!))!.id).toBe(n.id); // dernier terminé
    expect((await pickBudget(hh, parseDay("2026-09-01")!))!.id).toBe(o.id); // premier à venir
    expect(await neighbours(hh, n)).toEqual({ prev: o.id, next: null });
    expect(await neighbours(hh, o)).toEqual({ prev: null, next: n.id });
  });

  it("Reprise du précédent : lignes récurrentes et leurs valeurs, nouveaux identifiants ; non récurrentes absentes", async () => {
    const o = await createBudget(hh, monthPeriod(oct));
    const loyer = await find(o.id, "Rent");
    const marche = await find(o.id, "Market");
    await saveItems(hh, o.id, new Map([[loyer.id, fields(loyer, { amount: 95000 })], [marche.id, fields(marche, { amount: 20000, recurring: false })]]));
    await addItem(hh, o.id, { kind: "EXPENSE", parentId: null, label: "Vacances", amount: 50000, included: true, recurring: false });

    const nv = await createBudget(hh, monthPeriod(nov));
    const next = await items(nv.id);
    expect(next.find((i) => i.label === "Rent")!.amount).toBe(95000);
    expect(next.some((i) => i.label === "Market" || i.label === "Vacances")).toBe(false);
    const before = new Set((await items(o.id)).map((i) => i.id));
    expect(next.some((i) => before.has(i.id))).toBe(false);
    // Structure : Loyer reste sous Logement.
    const logement = next.find((i) => i.label === "Housing")!;
    expect(next.find((i) => i.label === "Rent")!.parentId).toBe(logement.id);
  });

  it("Reprise : une catégorie ajoutée au catalogue depuis le budget précédent apparaît dans le suivant (revenu à plat)", async () => {
    const o = await createBudget(hh, monthPeriod(oct));
    const parent = await prisma.category.findFirstOrThrow({ where: { householdId: hh, name: "Income", parentId: null } });
    const caf = await prisma.category.create({ data: { householdId: hh, kind: "INCOME", name: "CAF", parentId: parent.id, isTemplate: true } });
    const gym = await prisma.category.create({ data: { householdId: hh, kind: "EXPENSE", name: "Sport", isTemplate: true } });
    const next = await items((await createBudget(hh, monthPeriod(nov))).id);
    expect(next.find((i) => i.categoryId === caf.id)).toMatchObject({ label: "CAF", parentId: null });
    expect(next.some((i) => i.categoryId === gym.id)).toBe(true);
    expect((await items(o.id)).some((i) => i.categoryId === caf.id)).toBe(false);
  });

  it("Historique indépendant : modifier novembre ou le catalogue ne change pas octobre", async () => {
    const o = await createBudget(hh, monthPeriod(oct));
    const octLoyer = await find(o.id, "Rent");
    await saveItems(hh, o.id, new Map([[octLoyer.id, fields(octLoyer, { amount: 90000 })]]));
    const nv = await createBudget(hh, monthPeriod(nov));
    const novLoyer = await find(nv.id, "Rent");
    await saveItems(hh, nv.id, new Map([[novLoyer.id, fields(novLoyer, { amount: 99000, label: "Rent révisé" })]]));
    await updateCategory(hh, octLoyer.categoryId!, { name: "Rent renommé", enabled: false, recurring: false, isTemplate: true, sortOrder: 1 });
    expect(await prisma.budgetItem.findUniqueOrThrow({ where: { id: octLoyer.id } })).toMatchObject({ label: "Rent", amount: 90000, included: true });
    expect(await prisma.budgetItem.findUniqueOrThrow({ where: { id: novLoyer.id } })).toMatchObject({ label: "Rent révisé", amount: 99000 });
  });

  it("Réglage « modèles » : ignore le budget précédent, montants à 0 (saisis dans le budget)", async () => {
    const o = await createBudget(hh, monthPeriod(oct));
    const loyer = await find(o.id, "Rent");
    await saveItems(hh, o.id, new Map([[loyer.id, fields(loyer, { amount: 95000 })]]));
    await prisma.household.update({ where: { id: hh }, data: { budgetSource: "TEMPLATES" } });
    expect((await find((await createBudget(hh, monthPeriod(nov))).id, "Rent")).amount).toBe(0);
  });

  it("Sous-ligne : type du parent, montant direct du parent remis à 0 ; pas de 3e niveau (application et SQL)", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    const divers = await find(b.id, "Miscellaneous and unexpected");
    await saveItems(hh, b.id, new Map([[divers.id, fields(divers, { amount: 7000 })]]));
    const sub = await addItem(hh, b.id, { kind: "INCOME", parentId: divers.id, label: "Cadeaux", amount: 2500, included: true, recurring: true });
    expect(sub.kind).toBe("EXPENSE");
    expect((await prisma.budgetItem.findUniqueOrThrow({ where: { id: divers.id } })).amount).toBe(0);
    // Montant d'un parent : ignoré à l'enregistrement (total calculé).
    await saveItems(hh, b.id, new Map([[divers.id, fields(divers, { amount: 4000 })]]));
    expect((await getBudgetOn(hh, nov))!.tree.find((t) => t.id === divers.id)!.total).toBe(2500);
    await expect(addItem(hh, b.id, { kind: "EXPENSE", parentId: sub.id, label: "Trop profond", amount: 0, included: true, recurring: true }))
      .rejects.toMatchObject({ field: "parentId" });
    await expect(prisma.budgetItem.create({ data: { householdId: hh, budgetId: b.id, parentId: sub.id, kind: "EXPENSE", label: "SQL" } })).rejects.toThrow();
    await expect(prisma.budgetItem.create({ data: { householdId: hh, budgetId: b.id, parentId: divers.id, kind: "INCOME", label: "Sens" } })).rejects.toThrow();
    await expect(prisma.budgetItem.updateMany({ where: { id: sub.id }, data: { amount: -1 } })).rejects.toThrow();
  });

  it("Ajout en dernier ; ↑/↓ échange avec la voisine, sans dépasser les bords", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    const divers = await find(b.id, "Miscellaneous and unexpected");
    for (const label of ["A", "B", "C"]) await addItem(hh, b.id, { kind: "EXPENSE", parentId: divers.id, label, amount: 0, included: true, recurring: true });
    const order = async () => (await getBudgetOn(hh, nov))!.tree.find((t) => t.id === divers.id)!.children.map((c) => c.label);
    expect(await order()).toEqual(["A", "B", "C"]);
    const c = await find(b.id, "C");
    await moveItem(hh, b.id, c.id, "up");
    expect(await order()).toEqual(["A", "C", "B"]);
    await moveItem(hh, b.id, c.id, "up");
    await moveItem(hh, b.id, c.id, "up");
    expect(await order()).toEqual(["C", "A", "B"]);
    await moveItem(hh, b.id, c.id, "down");
    expect(await order()).toEqual(["A", "C", "B"]);
  });

  it("↑/↓ d'une ligne principale de dépense reste dans son groupe (charges fixes / variables)", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    const group = async (fixed: boolean) =>
      (await getBudgetOn(hh, nov))!.tree.filter((t) => t.kind === "EXPENSE" && !!t.category?.fixed === fixed).map((t) => t.label);
    const [first, second] = await group(false);
    const ecole = await find(b.id, first);
    await moveItem(hh, b.id, ecole.id, "up"); // déjà en tête des variables : rien ne bouge
    expect((await group(false)).slice(0, 2)).toEqual([first, second]);
    await moveItem(hh, b.id, ecole.id, "down");
    expect((await group(false)).slice(0, 2)).toEqual([second, first]);
    expect(await group(true)).toEqual(["Housing", "Loans", "Insurance", "Bills", "Subscriptions", "Family in Morocco"]);
  });

  it("Retirer une ligne principale retire sa branche", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    const factures = await find(b.id, "Bills");
    await removeItem(hh, b.id, factures.id);
    expect((await items(b.id)).some((i) => i.label === "Electricity")).toBe(false);
  });

  it("Validé : lignes figées ; retour en brouillon : modifiables", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    const loyer = await find(b.id, "Rent");
    await setBudgetStatus(hh, b.id, "VALIDATED");
    await expect(saveItems(hh, b.id, new Map([[loyer.id, fields(loyer, { amount: 1 })]]))).rejects.toBeInstanceOf(LedgerError);
    await expect(removeItem(hh, b.id, loyer.id)).rejects.toBeInstanceOf(LedgerError);
    await setBudgetStatus(hh, b.id, "DRAFT");
    await saveItems(hh, b.id, new Map([[loyer.id, fields(loyer, { amount: 1 })]]));
    expect((await find(b.id, "Rent")).amount).toBe(1);
  });

  it("Le budget ne crée aucune opération ; le réel vient des opérations", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    const marche = await find(b.id, "Market");
    await saveItems(hh, b.id, new Map([[marche.id, fields(marche, { amount: 40000 })]]));
    await setBudgetStatus(hh, b.id, "VALIDATED");
    expect(await prisma.transaction.count()).toBe(0);
    await createEntry(hh, user, { paidById: user, shared: true, kind: "EXPENSE", amount: 1250, occurredOn: parseDay("2026-11-03")!, note: null, categoryId: marche.categoryId });
    const tree = (await getBudgetOn(hh, nov))!.tree;
    const alimentation = tree.find((t) => t.label === "Food")!;
    expect(alimentation.children.find((c) => c.label === "Market")!.actual).toBe(1250);
    expect(alimentation.actual).toBe(1250);
  });

  it("réel : courses perso ne débordent pas l'enveloppe commune ; revenu perso compté sur la ligne de revenu", async () => {
    const incomeCat = (await prisma.category.findFirst({ where: { householdId: hh, kind: "INCOME" } }))!.id;
    const b = await createBudget(hh, monthPeriod(nov), [{ label: "Salaire", amount: 250000, categoryId: incomeCat }]);
    const marche = await find(b.id, "Market");
    const day = parseDay("2026-11-03")!;
    const entry = (shared: boolean, kind: "INCOME" | "EXPENSE", amount: number, categoryId: string | null) =>
      createEntry(hh, user, { paidById: user, shared, kind, amount, occurredOn: day, note: null, categoryId });
    await entry(true, "EXPENSE", 1000, marche.categoryId);
    await entry(false, "EXPENSE", 500, marche.categoryId);
    await entry(false, "INCOME", 200000, incomeCat);
    await entry(true, "INCOME", 3000, incomeCat);
    const tree = (await getBudgetOn(hh, nov))!.tree;
    const alimentation = tree.find((t) => t.label === "Food")!;
    expect(alimentation.children.find((c) => c.label === "Market")!.actual).toBe(1000);
    expect(alimentation.actual).toBe(1000);
    expect(tree.find((t) => t.label === "Salaire")!.actual).toBe(203000);
    // Ligne personnelle : seules les dépenses personnelles.
    await saveItems(hh, b.id, new Map([[alimentation.id, { ...fields(alimentation), shared: false }]]));
    expect((await getBudgetOn(hh, nov))!.tree.find((t) => t.id === alimentation.id)!.actual).toBe(500);
  });

  it("Réserve unique par budget ; sous-lignes alignées sur le parent (commun, jamais réserve)", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    const divers = await find(b.id, "Miscellaneous and unexpected");
    const factures = await find(b.id, "Bills");
    const cadeaux = { kind: "EXPENSE" as const, parentId: divers.id, label: "Cadeaux", amount: 0, included: true, recurring: true, shared: false };
    await expect(addItem(hh, b.id, { ...cadeaux, reserve: true })).rejects.toThrow("The reserve must be a top-level expense line.");
    await expect(addItem(hh, b.id, { ...cadeaux, parentId: null, kind: "INCOME", reserve: true })).rejects.toThrow("The reserve must be a top-level expense line.");
    const sub = await addItem(hh, b.id, cadeaux);
    expect(sub).toMatchObject({ shared: true, reserve: false });
    await expect(saveItems(hh, b.id, new Map([[sub.id, { ...fields(divers), reserve: true }]]))).rejects.toThrow("The reserve must be a top-level expense line.");
    const salaire = await prisma.budgetItem.create({ data: { householdId: hh, budgetId: b.id, kind: "INCOME", label: "Salaire", sortOrder: 99 } });
    await expect(saveItems(hh, b.id, new Map([[salaire.id, { label: "Salaire", amount: 0, included: true, recurring: true, reserve: true }]]))).rejects.toThrow("The reserve must be a top-level expense line.");
    await expect(addItem(hh, b.id, { ...cadeaux, parentId: null, included: false, reserve: true })).rejects.toThrow("The reserve must be a line included in the budget.");
    await saveItems(hh, b.id, new Map([[divers.id, { ...fields(divers), shared: false, reserve: true }], [sub.id, { ...fields(sub), shared: true }]]));
    // Réserve existante exclue (cases non affichées : réserve inchangée) → refusé.
    await expect(saveItems(hh, b.id, new Map([[divers.id, { ...fields(divers), included: false }]]))).rejects.toThrow("The reserve must be a line included in the budget.");
    expect(await prisma.budgetItem.findUniqueOrThrow({ where: { id: divers.id } })).toMatchObject({ shared: false, reserve: true });
    expect(await prisma.budgetItem.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ shared: false, reserve: false });
    await expect(saveItems(hh, b.id, new Map([[factures.id, { ...fields(factures), reserve: true }]]))).rejects.toThrow("Only one reserve per budget.");
    // Déplacer la réserve d'une ligne à l'autre en un seul enregistrement.
    await saveItems(hh, b.id, new Map([[factures.id, { ...fields(factures), reserve: true }], [divers.id, { ...fields(divers), reserve: false }]]));
    expect((await find(b.id, "Bills")).reserve).toBe(true);
  });

  it("Isolation : un autre foyer ne lit ni ne modifie ce budget", async () => {
    const b = await createBudget(hh, monthPeriod(nov));
    const loyer = await find(b.id, "Rent");
    const other = (await setupHousehold({ householdName: "Autre", name: "B", email: "b@test.fr", password: "password1" }, { force: true }))!.householdId;
    expect(await getBudgetOn(other, nov)).toBeNull();
    await expect(saveItems(other, b.id, new Map([[loyer.id, fields(loyer, { amount: 1 })]]))).rejects.toBeInstanceOf(NotFoundError);
    await expect(removeItem(other, b.id, loyer.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(setBudgetStatus(other, b.id, "VALIDATED")).rejects.toBeInstanceOf(NotFoundError);
    await expect(addItem(other, b.id, { kind: "EXPENSE", parentId: null, label: "X", amount: 0, included: true, recurring: true })).rejects.toBeInstanceOf(NotFoundError);
    // Lignes d'un autre budget glissées dans la requête : ignorées.
    const ob = await createBudget(other, monthPeriod(nov));
    await saveItems(other, ob.id, new Map([[loyer.id, fields(loyer, { amount: 1 })]]));
    expect((await find(b.id, "Rent")).amount).toBe(0);
  });
});

describe("lignes de salaire (synchronisation des comptes)", () => {
  it("createBudget garde la marque du compte ; elle n'est pas reprise au budget suivant", async () => {
    const b = await createBudget(hh, monthPeriod(nov), [{ label: "Paul", amount: 200000, categoryId: null, bankAccount: "111" }]);
    expect((await find(b.id, "Paul")).bankAccount).toBe("111");
    const next = await createBudget(hh, monthPeriod(parseMonth("2026-12")!));
    expect((await items(next.id)).some((i) => i.bankAccount)).toBe(false);
  });
  it("addIncomeLine ajoute une ligne de revenu marquée à un brouillon, refuse un budget validé", async () => {
    const b = await createBudget(hh, monthPeriod(nov), [{ label: "Paul", amount: 200000, categoryId: null, bankAccount: "111" }]);
    await addIncomeLine(hh, b.id, { label: "Léa", amount: 150000, categoryId: null, bankAccount: "222" });
    const lea = await find(b.id, "Léa");
    expect(lea).toMatchObject({ kind: "INCOME", amount: 150000, included: true, bankAccount: "222" });
    expect(lea.sortOrder).toBeGreaterThan((await find(b.id, "Paul")).sortOrder);
    await validateBudget(hh, b.id, parseDay("2026-11-30")!);
    await expect(addIncomeLine(hh, b.id, { label: "X", amount: 1, categoryId: null, bankAccount: "333" })).rejects.toThrow(LedgerError);
  });
});
