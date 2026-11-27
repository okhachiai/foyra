import Link from "next/link";
import type { Period } from "@/lib/period";
import { periodLabel } from "@/lib/ledger";
import { getI18n } from "@/lib/i18n-server";
import { Icon } from "./icon";

/** Budget picker: ‹ period › as links (?b=<id> on `path`) to the previous / next budget in time, no JavaScript. */
export async function BudgetNav({ path, period, prev, next }: { path: string; period: Period; prev: string | null; next: string | null }) {
  const { t, intl } = await getI18n();
  const arrow = (id: string | null, label: string, icon: "chevronLeft" | "chevron") =>
    id ? (
      <Link href={`${path}?b=${encodeURIComponent(id)}`} aria-label={label}><Icon name={icon} className="size-4" /></Link>
    ) : (
      <span aria-hidden className="grid size-11 place-items-center p-0 text-faint opacity-40"><Icon name={icon} className="size-4" /></span>
    );
  return (
    <nav className="month-nav" aria-label={t("Budget")}>
      {arrow(prev, t("Previous budget"), "chevronLeft")}
      <span aria-current="date">{periodLabel(period, intl)}</span>
      {arrow(next, t("Next budget"), "chevron")}
    </nav>
  );
}
