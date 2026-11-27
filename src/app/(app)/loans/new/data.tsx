import { requireUser } from "@/lib/auth";
import { listCategories } from "@/lib/categories";
import { todayIn } from "@/lib/ledger";
import { getI18n } from "@/lib/i18n-server";
import { LoanForm } from "../loan-form";

/** New loan, shared by the full page and the modal. */
export async function loadNewLoan() {
  const user = await requireUser();
  const { t } = await getI18n();
  return {
    t,
    title: t("New loan"),
    subtitle: t("The amortization schedule and payments are computed from these terms."),
    form: <LoanForm categories={await listCategories(user.householdId)} firstDue={todayIn(user.household.timezone)} />,
  };
}
