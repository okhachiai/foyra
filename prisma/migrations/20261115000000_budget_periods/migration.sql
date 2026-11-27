-- Budgets par période (ouverture → fermeture) au lieu d'un mois fixe.
-- Aucune donnée supprimée : chaque budget existant devient la période du mois complet qu'il couvrait
-- (du 1er au dernier jour), donc prévu, réel et reste restent identiques. La colonne « month » est conservée (nullable, plus utilisée).

CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "Budget" ADD COLUMN "startsOn" DATE, ADD COLUMN "endsOn" DATE;

UPDATE "Budget"
SET "startsOn" = "month",
    "endsOn" = (("month" + INTERVAL '1 month') - INTERVAL '1 day')::date;

ALTER TABLE "Budget" ALTER COLUMN "startsOn" SET NOT NULL, ALTER COLUMN "endsOn" SET NOT NULL;
ALTER TABLE "Budget" ALTER COLUMN "month" DROP NOT NULL;

DROP INDEX "Budget_householdId_month_key";
CREATE INDEX "Budget_householdId_startsOn_idx" ON "Budget"("householdId", "startsOn");

ALTER TABLE "Budget" ADD CONSTRAINT "Budget_period_order" CHECK ("endsOn" >= "startsOn");
-- Une opération appartient à un seul budget : pas de chevauchement de périodes dans un foyer.
ALTER TABLE "Budget" ADD CONSTRAINT "Budget_no_overlap"
  EXCLUDE USING gist ("householdId" WITH =, daterange("startsOn", "endsOn", '[]') WITH &&);
