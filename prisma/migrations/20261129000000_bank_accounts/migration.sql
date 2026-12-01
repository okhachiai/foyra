-- Comptes bancaires importés (propriétaire = membre, ou joint) et marque des lignes de revenu créées par la synchronisation des salaires.
CREATE TYPE "BankAccountKind" AS ENUM ('CURRENT', 'SAVINGS');

CREATE TABLE "BankAccount" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "kind" "BankAccountKind" NOT NULL DEFAULT 'CURRENT',
    "ownerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BankAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BankAccount_householdId_number_key" ON "BankAccount"("householdId", "number");
CREATE INDEX "BankAccount_ownerId_idx" ON "BankAccount"("ownerId");
ALTER TABLE "BankAccount" ADD CONSTRAINT "BankAccount_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BankAccount" ADD CONSTRAINT "BankAccount_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "BudgetItem" ADD COLUMN "bankAccount" TEXT;
