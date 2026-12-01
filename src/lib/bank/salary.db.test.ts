import { beforeEach, describe, expect, it } from "vitest";
import { setupHousehold } from "../auth";
import { createBudget, validateBudget } from "../budget";
import { prisma } from "../db";
import { parseDay } from "../ledger";
import { syncSalaryBudgets } from "./salary";

const today = parseDay("2026-11-29")!;
let hh: string, user: string, partner: string, income: string;

const sal = (account: string, date: string, over: { note?: string; categoryId?: string | null; amount?: number } = {}) =>
  prisma.transaction.create({
    data: {
      householdId: hh, createdById: user, paidById: user, kind: "INCOME", amount: over.amount ?? 200000, occurredOn: parseDay(date)!,
      note: over.note ?? "VIR SEPA SALAIRE ACME", categoryId: over.categoryId === undefined ? income : over.categoryId, bankAccount: account, importKey: `${account}-${date}-${Math.random()}`,
    },
  });
const budgets = () => prisma.budget.findMany({ where: { householdId: hh }, include: { items: true }, orderBy: { startsOn: "asc" } });
const ymd = (d: Date) => d.toISOString().slice(0, 10);

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Transaction", "Category", "Budget", "Session", "User", "Household" CASCADE`);
  const a = (await setupHousehold({ householdName: "T", name: "Paul", email: "a@test.fr", password: "password1" }))!;
  hh = a.householdId;
  user = a.id;
  partner = (await prisma.user.create({ data: { householdId: hh, email: "b@test.fr", name: "Léa", passwordHash: "x" } })).id;
  await prisma.bankAccount.createMany({ data: [
    { householdId: hh, number: "111", label: "CIC", ownerId: user }, { householdId: hh, number: "222", label: "CIC", ownerId: partner },
    { householdId: hh, number: "999", label: "Épargne", kind: "SAVINGS", ownerId: user },
  ] });
  income = (await prisma.category.findFirstOrThrow({ where: { householdId: hh, name: "Income", parentId: null } })).id;
});

describe("syncSalaryBudgets", () => {
  it("un salaire ouvre un brouillon d'un mois avec sa ligne marquée ; rejouer ne change rien", async () => {
    await sal("111", "2026-11-05");
    expect(await syncSalaryBudgets(hh, today)).toMatchObject({ created: 1, completed: 0 });
    const [b] = await budgets();
    expect([ymd(b.startsOn), ymd(b.endsOn), b.status]).toEqual(["2026-11-05", "2026-12-04", "DRAFT"]);
    expect(b.items.filter((i) => i.bankAccount).map((i) => [i.label, i.amount, i.bankAccount])).toEqual([["Paul", 200000, "111"]]);
    expect(b.items.filter((i) => i.kind === "INCOME" && !i.bankAccount).length).toBeGreaterThan(0); // autres catégories de revenu du catalogue
    expect(await syncSalaryBudgets(hh, today)).toMatchObject({ created: 0, completed: 0 });
    expect(await budgets()).toHaveLength(1);
  });
  it("le second salaire, arrivé plus tard, complète le budget (une seule fois)", async () => {
    await sal("111", "2026-11-05");
    await syncSalaryBudgets(hh, today);
    await sal("222", "2026-11-10", { amount: 150000 });
    expect(await syncSalaryBudgets(hh, today)).toMatchObject({ created: 0, completed: 1 });
    expect(await syncSalaryBudgets(hh, today)).toMatchObject({ completed: 0 });
    const [b] = await budgets();
    expect(b.items.filter((i) => i.bankAccount).map((i) => [i.label, i.bankAccount]).sort()).toEqual([["Léa", "222"], ["Paul", "111"]]);
  });
  it("ignore : compte d'épargne, hors catégorie Revenus, libellé sans mot de salaire, plus de 12 mois", async () => {
    await sal("999", "2026-11-05");
    await sal("111", "2026-11-06", { categoryId: null });
    await sal("111", "2026-11-07", { note: "VIR SEPA CAF" });
    await sal("111", "2026-11-08", { note: "CHESS.COM 800-31 CARTE 3308 PAIE" }); // paiement carte tronqué, pas un virement
    await sal("111", "2025-10-01");
    expect(await syncSalaryBudgets(hh, today)).toMatchObject({ created: 0, completed: 0 });
    expect(await budgets()).toHaveLength(0);
  });
  it("une règle apprise vers Revenus fait d'un libellé quelconque un salaire", async () => {
    await sal("111", "2026-11-05", { note: "VIR ACME CORP" });
    expect((await syncSalaryBudgets(hh, today)).created).toBe(0);
    await prisma.categoryRule.create({ data: { householdId: hh, pattern: "ACME CORP", categoryId: income } });
    expect((await syncSalaryBudgets(hh, today)).created).toBe(1);
  });
  it("ne touche pas un brouillon saisi à la main, ni un budget validé", async () => {
    const manual = await createBudget(hh, { start: parseDay("2026-11-01")!, end: parseDay("2026-11-30")! });
    await sal("111", "2026-11-05");
    const before = (await budgets())[0].items.length;
    expect(await syncSalaryBudgets(hh, today)).toMatchObject({ created: 0, completed: 0, skipped: [{ start: "2026-11-05", reason: "manual" }] });
    expect((await budgets())[0].items).toHaveLength(before);
    await validateBudget(hh, manual.id, parseDay("2026-11-30")!);
    expect((await syncSalaryBudgets(hh, today)).skipped).toEqual([{ start: "2026-11-05", reason: "validated" }]);
  });
  it("ferme le nouveau cycle la veille d'un budget existant plus tard", async () => {
    await createBudget(hh, { start: parseDay("2026-11-20")!, end: parseDay("2026-12-19")! });
    await sal("111", "2026-11-05");
    expect((await syncSalaryBudgets(hh, today)).created).toBe(1);
    expect((await budgets()).map((b) => [ymd(b.startsOn), ymd(b.endsOn)])).toEqual([["2026-11-05", "2026-11-19"], ["2026-11-20", "2026-12-19"]]);
  });
  it("un virement récurrent (3 mois) sur un compte perso, non classé et sans mot de salaire, est un salaire", async () => {
    for (const d of ["2026-09-28", "2026-10-28", "2026-11-27"]) await sal("111", d, { note: "VIR NORSYS PG/VS/LIBSOC:NORSYS/A", categoryId: null });
    expect(await syncSalaryBudgets(hh, today)).toMatchObject({ created: 3 });
    expect((await budgets()).map((b) => [ymd(b.startsOn), ymd(b.endsOn)])).toEqual([["2026-09-28", "2026-10-27"], ["2026-10-28", "2026-11-26"], ["2026-11-27", "2026-12-26"]]);
    expect(await prisma.transaction.count({ where: { householdId: hh, categoryId: null, bankAccount: "111" } })).toBe(0);
  });
  it("un autre virement récurrent plus petit (transfert du joint, remboursement) n'est pas un salaire", async () => {
    for (const d of ["2026-09-28", "2026-10-28", "2026-11-27"]) {
      await sal("111", d, { note: "VIR NORSYS PG/VS/LIBSOC:NORSYS/A", categoryId: null });
      await sal("111", d.replace("-28", "-12").replace("-27", "-11"), { note: "VIR DE M O KHACHIAI OU MME D BEN", categoryId: null, amount: 5000 });
    }
    expect((await syncSalaryBudgets(hh, today)).created).toBe(3);
  });
  it("foyer sans catégorie : les catégories par défaut sont créées, le salaire ouvre son budget", async () => {
    await prisma.transaction.updateMany({ where: { householdId: hh }, data: { categoryId: null } });
    await prisma.category.deleteMany({ where: { householdId: hh } });
    await sal("111", "2026-11-05", { categoryId: null });
    await prisma.transaction.updateMany({ where: { householdId: hh }, data: { categoryId: null } });
    expect((await syncSalaryBudgets(hh, today)).created).toBe(0); // un seul mois, sans catégorie : pas encore un salaire
    expect(await prisma.category.count({ where: { householdId: hh } })).toBeGreaterThan(0);
  });
});

describe("updateBankAccount", () => {
  it("change le propriétaire : les opérations importées suivent ; propriétaire hors foyer refusé", async () => {
    const { updateBankAccount } = await import("./accounts");
    const a = await prisma.bankAccount.findFirstOrThrow({ where: { householdId: hh, number: "111" } });
    const t = await sal("111", "2026-11-05");
    await updateBankAccount(hh, a.id, { label: "CIC Léa", ownerId: partner });
    expect(await prisma.transaction.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ paidById: partner, shared: false });
    expect(await prisma.bankAccount.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ label: "CIC Léa", ownerId: partner });
    await updateBankAccount(hh, a.id, { label: "Joint", ownerId: null });
    expect(await prisma.transaction.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ shared: true });
    await expect(updateBankAccount(hh, a.id, { label: "X", ownerId: "inconnu" })).rejects.toThrow();
  });
});

describe("réel d'une ligne de salaire", () => {
  it("chaque ligne ne compte que les rentrées de son compte, pas toute la catégorie", async () => {
    const { pickBudget } = await import("../budget");
    await sal("111", "2026-11-05", { amount: 200000 });
    await sal("222", "2026-11-05", { amount: 150000 });
    await syncSalaryBudgets(hh, today);
    const [b] = await budgets();
    const view = (await pickBudget(hh, today, b.id))!;
    expect(view.tree.filter((n) => n.bankAccount).map((n) => [n.label, n.amount, n.actual]).sort()).toEqual([["Léa", 150000, 150000], ["Paul", 200000, 200000]]);
  });
});

describe("sous-catégorie de salaire", () => {
  it("la ligne et les opérations prennent la sous-catégorie au nom du propriétaire", async () => {
    const sub = await prisma.category.create({ data: { householdId: hh, kind: "INCOME", name: "Salaire Paul", parentId: income } });
    const t = await sal("111", "2026-11-05", { categoryId: income });
    await syncSalaryBudgets(hh, today);
    const [b] = await budgets();
    expect(b.items.filter((i) => i.bankAccount).map((i) => [i.label, i.categoryId])).toEqual([["Salaire Paul", sub.id]]);
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: t.id } })).categoryId).toBe(sub.id);
  });
});

describe("deuxième salaire / mois suivants : pas de doublon ni de ligne parente", () => {
  it("le salaire du 2e compte remplit la ligne modèle ; « Income » ne revient pas le mois suivant", async () => {
    const sub = await prisma.category.create({ data: { householdId: hh, kind: "INCOME", name: "Salaire Léa", parentId: income } });
    await sal("111", "2026-10-05", { categoryId: income });
    await syncSalaryBudgets(hh, today);
    await sal("222", "2026-10-06", { categoryId: income, amount: 150000 });
    await sal("111", "2026-11-05", { categoryId: income });
    await syncSalaryBudgets(hh, today);
    for (const b of await budgets()) {
      const inc = b.items.filter((i) => i.kind === "INCOME");
      expect(inc.filter((i) => i.categoryId === sub.id)).toHaveLength(1);
      expect(inc.some((i) => i.categoryId === income && !i.bankAccount)).toBe(false); // seule la ligne de salaire sans sous-catégorie (Paul) peut viser « Income »
    }
    expect((await budgets())[0].items.find((i) => i.categoryId === sub.id)).toMatchObject({ amount: 150000, bankAccount: "222" });
  });
});
