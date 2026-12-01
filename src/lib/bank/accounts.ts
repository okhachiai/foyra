import { prisma } from "../db";
import { LedgerError, NotFoundError } from "../ledger";

/**
 * Renomme un compte bancaire et change son propriétaire (un membre, ou null = joint). Les opérations importées de ce compte suivent :
 * compte perso → payé par lui, non partagé ; joint → partagé (le payeur ne change pas).
 */
export async function updateBankAccount(householdId: string, id: string, input: { label: string; ownerId: string | null }): Promise<void> {
  const account = await prisma.bankAccount.findFirst({ where: { id, householdId } });
  if (!account) throw new NotFoundError();
  if (input.ownerId && !(await prisma.user.findFirst({ where: { id: input.ownerId, householdId }, select: { id: true } }))) throw new LedgerError("This account owner is not a member of the household.");
  await prisma.$transaction([
    prisma.bankAccount.update({ where: { id }, data: { label: input.label, ownerId: input.ownerId } }),
    prisma.transaction.updateMany({
      where: { householdId, bankAccount: account.number, importKey: { not: null } },
      data: input.ownerId ? { paidById: input.ownerId, shared: false } : { shared: true },
    }),
  ]);
}
