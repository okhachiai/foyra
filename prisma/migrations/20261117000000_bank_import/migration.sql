-- Import bancaire OFX : clé de dédoublonnage et compte d'origine, règles de catégorisation apprises.
ALTER TABLE "Transaction" ADD COLUMN "importKey" TEXT,
ADD COLUMN "bankAccount" TEXT;
CREATE UNIQUE INDEX "Transaction_householdId_importKey_key" ON "Transaction"("householdId", "importKey");

CREATE TABLE "CategoryRule" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "pattern" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CategoryRule_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CategoryRule_householdId_pattern_key" ON "CategoryRule"("householdId", "pattern");
CREATE INDEX "CategoryRule_categoryId_idx" ON "CategoryRule"("categoryId");
ALTER TABLE "CategoryRule" ADD CONSTRAINT "CategoryRule_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CategoryRule" ADD CONSTRAINT "CategoryRule_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;
