import { beforeEach, describe, expect, it } from "vitest";
import { setupHousehold } from "./auth";
import { createBudget } from "./budget";
import { prisma } from "./db";
import { parseDay } from "./ledger";
import { resetParts } from "./reset";

let hh: string, user: string;
const tx = (extra: object) => prisma.transaction.create({ data: { householdId: hh, createdById: user, paidById: user, kind: "EXPENSE", amount: 500, occurredOn: parseDay("2026-11-06")!, ...extra } });
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Transaction", "Category", "Budget", "FixedCharge", "Session", "User", "Household" CASCADE`);
  const a = (await setupHousehold({ householdName: "T", name: "Paul", email: "a@test.fr", password: "password1" }))!;
  hh = a.householdId; user = a.id;
});

describe("resetParts", () => {
  it("ne supprime que les parties cochées", async () => {
    const cat = await prisma.category.findFirstOrThrow({ where: { householdId: hh, parentId: null, kind: "EXPENSE", savings: false } });
    await prisma.bankAccount.create({ data: { householdId: hh, number: "111", label: "CIC", ownerId: user } });
    await prisma.categoryRule.create({ data: { householdId: hh, pattern: "ACME", categoryId: cat.id } });
    await tx({ importKey: "k1", bankAccount: "111" });
    await tx({});
    await createBudget(hh, { start: parseDay("2026-11-01")!, end: parseDay("2026-11-30")! });
    expect(await resetParts(hh, ["imported"])).toEqual({ imported: 1 });
    expect(await prisma.transaction.count({ where: { importKey: null } })).toBe(1);
    expect([await prisma.budget.count(), await prisma.bankAccount.count(), await prisma.categoryRule.count()]).toEqual([1, 1, 1]);
    await resetParts(hh, ["manual", "budgets", "rules", "accounts"]);
    expect([await prisma.transaction.count(), await prisma.budget.count(), await prisma.budgetItem.count(), await prisma.bankAccount.count(), await prisma.categoryRule.count()]).toEqual([0, 0, 0, 0, 0]);
    expect([await prisma.user.count(), await prisma.category.count({ where: { householdId: hh } })]).toEqual([1, expect.any(Number)]);
  });
  it("crédits : charge, crédit et pointage partent ; une charge simple reste tant qu'elle n'est pas cochée", async () => {
    const cat = await prisma.category.findFirstOrThrow({ where: { householdId: hh, parentId: null, kind: "EXPENSE" } });
    const base = { householdId: hh, categoryId: cat.id, dueDay: 5, startMonth: parseDay("2026-11-01")! };
    const loanCharge = await prisma.fixedCharge.create({ data: { ...base, name: "Tel" } });
    await prisma.loan.create({ data: { householdId: hh, fixedChargeId: loanCharge.id, principal: 1000, annualRate: 0, termMonths: 2, payment: 500 } });
    await prisma.fixedCharge.create({ data: { ...base, name: "Loyer" } });
    const t = await tx({});
    await prisma.fixedChargePayment.create({ data: { householdId: hh, fixedChargeId: loanCharge.id, month: parseDay("2026-11-01")!, transactionId: t.id } });
    expect(await resetParts(hh, ["loans"])).toEqual({ loans: 1 });
    expect([await prisma.fixedCharge.count(), await prisma.loan.count(), await prisma.fixedChargePayment.count(), await prisma.transaction.count()]).toEqual([1, 0, 0, 1]);
  });
});
