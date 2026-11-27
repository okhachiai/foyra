import { requireUser } from "@/lib/auth";
import { listCategories } from "@/lib/categories";
import { payers, todayIn } from "@/lib/ledger";
import { getI18n } from "@/lib/i18n-server";
import { EntryForm } from "../entry-form";

export type NewTransactionQuery = { kind?: string; cat?: string; d?: string; shared?: string; back?: string };

/** New transaction, shared by the full page and the modal; pre-filled from a budget line (`kind`, `cat`, `d`, `shared`); `back=budget|dashboard`: return page. */
export async function loadNewTransaction(q: NewTransactionQuery) {
  const user = await requireUser();
  const { t } = await getI18n();
  const [members, categories] = await Promise.all([payers(user.householdId), listCategories(user.householdId)]);
  // Starting values only: the action re-validates everything (household category, date, direction).
  const v = {
    occurredOn: /^\d{4}-\d{2}-\d{2}$/.test(q.d ?? "") ? q.d! : todayIn(user.household.timezone),
    paidById: user.id,
    kind: q.kind === "INCOME" ? ("INCOME" as const) : ("EXPENSE" as const),
    categoryId: q.cat,
    shared: q.shared === "1",
  };
  const back = q.back === "budget" || q.back === "dashboard" ? q.back : undefined;
  return {
    t,
    title: t("New transaction"),
    subtitle: t("An actual household expense or income."),
    backHref: back === "budget" ? "/budget" : back === "dashboard" ? "/dashboard" : "/transactions",
    form: <EntryForm members={members} categories={categories} v={v} back={back} />,
  };
}
