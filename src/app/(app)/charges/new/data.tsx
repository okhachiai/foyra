import { requireUser } from "@/lib/auth";
import { listCategories } from "@/lib/categories";
import { todayIn } from "@/lib/ledger";
import { getI18n } from "@/lib/i18n-server";
import { ChargeForm } from "../charge-form";

/** New recurring charge, shared by the full page and the modal. */
export async function loadNewCharge() {
  const user = await requireUser();
  const { t } = await getI18n();
  return {
    t,
    title: t("New recurring charge"),
    subtitle: t("Indicative monthly payment: nothing is paid automatically."),
    form: <ChargeForm categories={await listCategories(user.householdId)} startMonth={todayIn(user.household.timezone).slice(0, 7)} />,
  };
}
