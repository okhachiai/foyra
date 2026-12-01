import { prisma } from "./db";

export const RESET_PARTS = ["imported", "manual", "savings", "budgets", "reports", "charges", "loans", "rules", "accounts"] as const;
export type ResetPart = (typeof RESET_PARTS)[number];

/**
 * Remise à zéro choisie : supprime uniquement les parties cochées du foyer. Toujours gardés : membres, catégories, foyer.
 * Supprimer une opération emporte ses pointages de charge et ses remboursements anticipés ; supprimer un budget, ses lignes et ses rapports.
 * Renvoie le nombre de lignes supprimées par partie.
 */
export async function resetParts(householdId: string, parts: ResetPart[]): Promise<Partial<Record<ResetPart, number>>> {
  const want = new Set(parts);
  const h = { householdId };
  const out: Partial<Record<ResetPart, number>> = {};
  await prisma.$transaction(async (tx) => {
    if (want.has("imported")) out.imported = (await tx.transaction.deleteMany({ where: { ...h, importKey: { not: null } } })).count;
    if (want.has("manual")) out.manual = (await tx.transaction.deleteMany({ where: { ...h, importKey: null } })).count;
    if (want.has("savings")) out.savings = (await tx.transaction.deleteMany({ where: { ...h, category: { OR: [{ savings: true }, { parent: { savings: true } }] } } })).count;
    if (want.has("loans")) { // crédits : remboursements anticipés (leurs opérations), puis les charges qui portent un crédit (crédit et pointages partent avec)
      await tx.transaction.deleteMany({ where: { ...h, prepayment: { isNot: null } } });
      out.loans = (await tx.fixedCharge.deleteMany({ where: { ...h, loan: { isNot: null } } })).count;
    }
    if (want.has("charges")) out.charges = (await tx.fixedCharge.deleteMany({ where: { ...h, loan: null } })).count;
    if (want.has("reports")) out.reports = (await tx.report.deleteMany({ where: h })).count;
    if (want.has("budgets")) out.budgets = (await tx.budget.deleteMany({ where: h })).count;
    if (want.has("rules")) out.rules = (await tx.categoryRule.deleteMany({ where: h })).count;
    if (want.has("accounts")) out.accounts = (await tx.bankAccount.deleteMany({ where: h })).count;
  });
  return out;
}
