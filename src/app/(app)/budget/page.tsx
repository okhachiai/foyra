import Link from "next/link";
import type { ReactNode } from "react";
import type { CategoryKind } from "@prisma/client";
import { requireUser } from "@/lib/auth";
import { budgetPeriod, budgetSeeds, getBudgetById, groupOf, incomeLines, itemSignature, listBudgets, neighbours, pickBudget, previousActuals, type Group } from "@/lib/budget";
import { containsDate, monthPeriod, periodState } from "@/lib/period";
import { spendingPlanOf } from "@/lib/dashboard";
import { CopyBudgetPrompt } from "@/app/copy-budget";
import { configuredProviders } from "@/lib/llm";
import { prisma } from "@/lib/db";
import { dateFmt, formatDay, parseDay, periodLabel, todayIn } from "@/lib/ledger";
import { getI18n } from "@/lib/i18n-server";
import { centsToInput, formatCents, formatWhole } from "@/lib/money";
import { Badge } from "@/components/ui/badge";
import { Card, SectionHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { BudgetNav } from "@/components/ui/budget-nav";
import { PageHeader } from "@/components/ui/page-header";
import { ProgressBar } from "@/components/ui/progress";
import { Stat } from "@/components/ui/stat";
import { budgetAction, createBudgetAction, deleteBudgetAction, importBudgetAction, planAction, updateBudgetPeriodAction } from "@/app/actions";
import { ActionForm, Field } from "@/app/form";
import { FormModal } from "@/components/ui/form-modal";
import { Fold, SubFold } from "./fold";

/** A draft has no closing date yet (set at validation): only its opening day is shown. */
const fromLabel = (d: Date, intl: string) => dateFmt({ day: "numeric", month: "short", year: "numeric" }, intl).format(d);


/** Planned lines split by their category type (see groupOf); a line without a category is variable. English source labels. */
const SECTIONS: [Group, string][] = [
  ["income", "Income"],
  ["fixed", "Fixed charges"],
  ["savings", "Savings"],
  ["variable", "Variable expenses"],
];

/**
 * Columns of a budget line. Mobile: checkbox, label, planned; actual, gap and actions go below.
 * sm+: checkbox, label, planned, actual, gap, carry-over, actions — fixed widths, aligned despite sub-line indentation.
 */
const COLS = "grid-cols-[1.5rem_minmax(0,1fr)_6rem] items-center gap-x-2 sm:gap-x-3 lg:grid-cols-[1.5rem_minmax(0,1fr)_7.5rem_7rem_6.5rem_6.5rem_2rem_7.25rem]";

/** One-line form: ActionForm's borderless <fieldset> carries the layout. */
const ROW = "max-sm:[&_fieldset]:flex-col max-sm:[&_fieldset]:items-stretch max-sm:[&_fieldset_.field]:w-full [&_fieldset]:m-0 [&_fieldset]:flex [&_fieldset]:min-w-0 [&_fieldset]:flex-wrap [&_fieldset]:items-end [&_fieldset]:gap-3 [&_fieldset]:border-0 [&_fieldset]:p-0";

type Budget = NonNullable<Awaited<ReturnType<typeof getBudgetById>>>;
const STATE_BADGE = { upcoming: ["info", "Upcoming"], open: ["success", "Open"], closed: ["muted", "Closed"] } as const;
type Line = Budget["tree"][number]["children"][number];

export default async function BudgetPage({ searchParams }: { searchParams: Promise<{ b?: string; new?: string }> }) {
  const user = await requireUser();
  const { b, new: opening } = await searchParams;
  const { t, intl } = await getI18n();
  const today = todayIn(user.household.timezone);
  const todayDate = parseDay(today)!;
  const budget = await pickBudget(user.householdId, todayDate, b);
  const all = await listBudgets(user.householdId);
  const nav = budget && (await neighbours(user.householdId, budget));
  const money = (cents: number) => formatCents(cents, user.household.currency, intl);
  const period = budget?.period;
  const state = period && periodState(period, todayDate);
  // Suggested date for entering actuals: today if it falls in the budget's period, else its closing date (past budget) or opening date (future one).
  const entryDay = !period || containsDate(period, todayDate) ? today : formatDay(todayDate > period.end ? period.end : period.start);

  /** Header: title, status and period (subtitle), export, budget picker and budget actions. */
  const header = (subtitle: ReactNode, actions?: ReactNode) => (
    <PageHeader
      eyebrow={`Foyra / ${t("Budget")}`}
      title={t("Budget")}
      subtitle={subtitle}
      actions={
        <>
          {budget && <a href={`/budget/export?b=${encodeURIComponent(budget.id)}`} download className="button ghost" aria-label={t("Export the budget")}><Icon name="download" className="size-4" /><span className="max-sm:sr-only">{t("Export")}</span></a>}
          {budget && period && nav && <BudgetNav path="/budget" period={period} prev={nav.prev} next={nav.next} />}
          {budget && <Link href="/budget?new=1" className="button secondary"><Icon name="plus" className="size-4" />{t("New budget")}</Link>}
          {actions}
        </>
      }
    />
  );

  /** All budgets of the household, most recent first: period, state, link. */
  const list = all.length > 0 && (
    <Card className="mt-6">
      <SectionHeader title={t("All budgets")} subtitle={t("Each budget runs from its opening date to its closing date; a new budget takes over the days of the budget before it.")} />
      <ul className="m-0 grid list-none gap-1 p-0">
        {all.map((x) => {
          const p = budgetPeriod(x), [tone, text] = STATE_BADGE[periodState(p, todayDate)];
          return (
            <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline py-2 first:border-t-0">
              <Link href={`/budget?b=${encodeURIComponent(x.id)}`} aria-current={x.id === budget?.id ? "page" : undefined} className="font-semibold">{x.status === "DRAFT" ? t("From {date}", { date: fromLabel(p.start, intl) }) : periodLabel(p, intl)}</Link>
              <Badge tone={tone} dot>{t(text)}</Badge>
              {x.status === "VALIDATED" && <Badge tone="muted">{t("Validated")}</Badge>}
            </li>
          );
        })}
      </ul>
    </Card>
  );

  /** Import of an exported file (budget, transactions, payments): the file's budget period is replaced as is. ADMIN only (touches the catalogue). */
  const transfer = user.role === "ADMIN" && (
    <ActionForm
      action={importBudgetAction}
      className={`card mt-6 p-4 ${ROW}`}
      confirm={t("Replace the budget and all transactions of the period contained in the file with those from the file?")}
    >
      <span className="text-label font-semibold text-heading">{t("Import an exported budget")}</span>
      <label className="min-w-0 flex-1 basis-56">
        <span className="sr-only">{t("Budget file to import (.json)")}</span>
        <input type="file" name="file" accept=".json,application/json" required className="cursor-pointer py-2 text-sm text-muted file:me-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-raised file:px-3 file:py-1 file:text-sm file:text-heading" />
      </label>
      <button type="submit" className="secondary">{t("Import")}</button>
    </ActionForm>
  );

  /** Form to open a budget: opening date, then the income lines (carried over or from the category templates). */
  const createForm = async () => {
    const incomes = incomeLines(await budgetSeeds(prisma, user.householdId, todayDate));
    return (
    <ActionForm action={createBudgetAction}>
      <fieldset className="grid gap-2 border-0 p-0 [&_.field>label>span]:sr-only">
        <legend className="mb-2 font-medium">{t("Period")}</legend>
        <Field name="startsOn" label={t("Opening date")}>
          <input name="startsOn" type="date" required defaultValue={today} />
        </Field>
        <p className="m-0 text-sm text-muted">{t("The closing date is set when you validate the budget.")}</p>
      </fieldset>
      <fieldset className="grid gap-2 border-0 p-0 [&_.field>label>span]:sr-only">
        <legend className="mb-2 font-medium">{t("Income for this budget")}</legend>
        {[...incomes, ...Array(2).fill({ label: "", amount: 0, categoryId: null })].map((i, k) => (
          <div key={k} className="grid grid-cols-[minmax(0,1fr)_8rem] gap-2">
            <input type="hidden" name="inc:cat" value={i.categoryId ?? ""} />
            <Field name={`inc:label:${k}`} label={t("Income label")}>
              <input name="inc:label" defaultValue={i.label} maxLength={100} placeholder={t("Other income")} autoComplete="off" />
            </Field>
            <Field name={`inc:amount:${k}`} label={`${t("Amount")} · ${i.label || t("other income")}`}>
              <input name="inc:amount" inputMode="decimal" defaultValue={i.amount ? centsToInput(i.amount) : ""} placeholder="0.00" autoComplete="off" className="text-end tabular-nums" />
            </Field>
          </div>
        ))}
      </fieldset>
      <button type="submit">{t("Open the budget")}</button>
    </ActionForm>
    );
  };

  if (!budget) {
    return (
      <>
        {header(<>{t(all.length ? "Open a new budget." : "No budget yet.")}</>, all.length > 0 && <Link href="/budget" className="button ghost">{t("Cancel")}</Link>)}
        <EmptyState
          className="card"
          title={t(all.length ? "New budget" : "Open your first budget")}
          action={await createForm()}
        >
          {t(user.household.budgetSource === "PREVIOUS"
            ? "It will carry over the last budget’s recurring lines (or, failing that, the category templates)."
            : "It will start from the category templates.")}{" "}
          {t("All planned amounts are entered here: they feed the dashboard, recurring charges and the split. The budget is a forecast: it creates no transactions.")}
        </EmptyState>
        {list}
        {transfer}
      </>
    );
  }

  const draft = budget.status === "DRAFT";
  const previous = await previousActuals(user.householdId, budget);
  const { totals } = budget;
  // One source for the cards and the tracking: actual up to today (a past budget stops at its closing date), loan instalments included.
  const plan = await spendingPlanOf(user.householdId, budget, todayDate);
  const { credits, real } = plan;
  // Instalments already in a budget line sit in the fixed charges (shown apart); the others are added on top of the spending.
  const inFixed = Math.min(credits.included, totals.fixed);
  const loans = inFixed + credits.extra;
  const spending = plan.planned;
  const remaining = totals.remaining - credits.extra;
  const overruns = plan.lines.filter((l) => l.left < 0);
  const used = plan.planned ? Math.round((plan.actual / plan.planned) * 100) : null;
  const round = (cents: number) => formatWhole(cents, user.household.currency, intl);
  /** Actual under a card's planned amount: value, bar (expenses turn red past 100 %), share of planned. */
  const actualOf = (label: string, value: number, planned: number, spend = false) => (
    <div className="mt-1 grid gap-1 border-t border-hairline pt-2">
      <span className="flex items-baseline justify-between gap-2 text-label text-muted">{label}<b className="tabular-nums text-heading">{round(value)}</b></span>
      <ProgressBar value={spend ? value : Math.min(value, planned)} max={planned} label={label} className="h-1" />
      <small className="text-label text-faint tabular-nums">{t("{pct}% of planned", { pct: planned > 0 ? Math.round((value / planned) * 100) : 0 })}</small>
    </div>
  );
  /** Card title with its calculation in parentheses beside it. */
  const withFormula = (title: string, formula: string) => <>{title} <span className="font-normal text-faint">({formula})</span></>;
  const signed = (cents: number) => `${cents > 0 ? "+" : ""}${money(cents)}`;

  const currency = new Intl.NumberFormat(intl, { style: "currency", currency: user.household.currency }).formatToParts(0).find((x) => x.type === "currency")?.value;

  /**
   * An editable line: inclusion, label (+ actual/planned bar for expenses), amount (or computed total), actual, gap, carry-over, ↑/↓, removal.
   * Gap: planned − actual for an expense (negative = overspend), actual − planned for income.
   */
  const row = (i: Line, opts: { total?: number; child?: boolean; parentExcluded?: boolean; shared: boolean; first: boolean; last: boolean }) => {
    const p = `${i.id}:`;
    const computed = opts.total !== undefined;
    const flags = draft && !opts.child && i.kind === "EXPENSE";
    const income = i.kind === "INCOME";
    const planned = opts.total ?? i.amount;
    const gap = income ? i.actual - planned : planned - i.actual;
    return (
      <div key={i.id} className={`grid ${COLS} gap-y-1.5 border-t border-hairline py-2 [&_.field>label>span]:sr-only ${opts.child ? "ps-4 lg:ps-8" : ""} ${opts.parentExcluded || !i.included ? "opacity-60" : ""}`}>
        <input type="hidden" name="item" value={i.id} />
        <input type="hidden" name={`sig:${i.id}`} value={itemSignature(flags ? i : { ...i, shared: undefined, reserve: undefined })} />
        <label className="check" title={t("Include in the budget")}>
          <input type="checkbox" name={`${p}included`} defaultChecked={i.included} disabled={!draft} />
          <span className="sr-only">{t("Include")} · {i.label}</span>
        </label>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Field name={`${p}label`} label={t("Label")}>
            <input name={`${p}label`} defaultValue={i.label} maxLength={100} required readOnly={!draft} className={opts.child ? "" : "font-semibold"} />
          </Field>
          {!income && (planned > 0 || i.actual > 0) && <ProgressBar value={i.actual} max={planned} label={`${i.label}: ${t("Share of planned spent")}`} className="h-1" />}
        </div>
        {computed ? (
          <span className="amount px-3 text-end tabular-nums" title={t("Sum of included sub-lines")}>{centsToInput(opts.total!)}</span>
        ) : (
          <Field name={`${p}amount`} label={`${t("Planned amount")} · ${i.label}`}>
            <input name={`${p}amount`} inputMode="decimal" autoComplete="off" defaultValue={centsToInput(i.amount)} readOnly={!draft} className="text-end tabular-nums" />
          </Field>
        )}
        <div className="col-[2/-1] flex flex-wrap items-center gap-x-3 text-label lg:contents">
          {i.categoryId ? (
            <Link
              href={`/transactions/new?${new URLSearchParams({ kind: i.kind, cat: i.categoryId, d: entryDay, ...(opts.shared && { shared: "1" }), back: "budget" })}`}
              title={`${t("Enter a transaction")} · ${i.label}`}
              className="inline-flex items-center justify-end gap-1 text-muted tabular-nums hover:text-heading"
            >
              <span className="lg:hidden">{t("Actual")} </span>{money(i.actual)}<Icon name="plus" className="size-3.5" />
            </Link>
          ) : (
            <span className="text-muted tabular-nums lg:pe-[1.125rem] lg:text-end" title={t("No category: actual not tracked")}><span className="lg:hidden">{t("Actual")} </span>{money(i.actual)}</span>
          )}
          <span className={`tabular-nums lg:text-end ${!income && gap < 0 ? "font-semibold text-neg" : "text-muted"}`} title={t(income ? "Gap: actual − planned" : gap < 0 ? "Overspend: planned − actual" : "Remaining: planned − actual")}>
            <span className="sr-only">{t("Gap")} </span>{signed(gap)}
          </span>
          <span className="text-muted tabular-nums lg:text-end" title={t("Previous budget")}>
            <span className="lg:hidden">{t("Previous")} </span>{previous ? money(previous.get(i.id) ?? 0) : "–"}
          </span>
          <label className="check ms-auto lg:ms-0" title={t("Carry over to next budget")}>
            <input type="checkbox" name={`${p}recurring`} defaultChecked={i.recurring} disabled={!draft} />
            <Icon name="repeat" className="size-3.5 text-muted" />
            <span className="sr-only">{t("Carry over")} · {i.label}</span>
          </label>
          {draft ? (
            <span className="flex justify-end gap-1">
              <button type="submit" name="op" value={`move:up:${i.id}`} disabled={opts.first} className="ghost min-h-9 w-9 px-0 max-sm:hidden" aria-label={t("Move “{label}” up", { label: i.label })}>↑</button>
              <button type="submit" name="op" value={`move:down:${i.id}`} disabled={opts.last} className="ghost min-h-9 w-9 px-0 max-sm:hidden" aria-label={t("Move “{label}” down", { label: i.label })}>↓</button>
              <button
                type="submit" name="op" value={`remove:${i.id}`} className="ghost min-h-9 w-9 px-0 hover:text-neg" aria-label={t("Remove “{label}”", { label: i.label })}
                data-confirm={t(computed ? "Remove “{label}” and its sub-lines?" : "Remove “{label}”?", { label: i.label })}
              >
                ×
              </button>
            </span>
          ) : (
            <span className="hidden lg:block" />
          )}
        </div>
      </div>
    );
  };

  /** "Shared" / "Reserve" checkboxes: top-level expense lines, draft only (shown on the expander row). */
  const flagsOf = (i: Line) =>
    draft && i.kind === "EXPENSE" && (
      <span className="flex gap-x-4">
        <input type="hidden" name={`${i.id}:flags`} value="1" />
        <label className="check min-h-8 font-medium" title={t("Shared expense, split in proportion to income")}>
          <input type="checkbox" name={`${i.id}:shared`} defaultChecked={i.shared} className="size-4!" />
          <span>{t("Shared")}<span className="sr-only"> · {i.label}</span></span>
        </label>
        <label className="check min-h-8 font-medium" title={t("Contingency reserve: absorbs envelope overspends")}>
          <input type="checkbox" name={`${i.id}:reserve`} defaultChecked={i.reserve} className="size-4!" />
          <span>{t("Reserve")}<span className="sr-only"> · {i.label}</span></span>
        </label>
      </span>
    );

  /** Fields to add a line (`target` = type or parent line). */
  const adder = (target: string, text: string) => (
    <div className="grid grid-cols-[minmax(0,1fr)_7rem] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_auto] [&_.field>label>span]:sr-only">
      <Field name={`new:${target}:label`} label={`${t("Label")} · ${text}`}>
        <input name={`new:${target}:label`} maxLength={100} placeholder={text} autoComplete="off" />
      </Field>
      <Field name={`new:${target}:amount`} label={`${t("Amount")} · ${text}`}>
        <input name={`new:${target}:amount`} inputMode="decimal" placeholder="0.00" autoComplete="off" className="text-end" />
      </Field>
      <button type="submit" name="op" value={`add:${target}`} className="secondary col-span-2 sm:col-span-1"><Icon name="plus" className="size-4" />{t("Add")}</button>
    </div>
  );

  /** Column header (sm+ only: on mobile each value carries its label). */
  const columns = (
    <div aria-hidden className={`hidden ${COLS} pb-1 text-micro font-semibold uppercase tracking-wide text-faint lg:grid`}>
      <span />
      <span>{t("Label")}</span>
      <span className="pe-3 text-end">{t("Planned")} ({currency})</span>
      <span className="pe-[1.125rem] text-end">{t("Actual")}</span>
      <span className="text-end">{t("Gap")}</span>
      <span className="text-end" title={t("Previous budget")}>{t("Previous")}</span>
      <span title={t("Carried over to next month")}>↻</span>
      <span />
    </div>
  );

  /** Form section: a group's planned lines (see SECTIONS), collapsible subcategories. */
  const section = ([group, title]: [Group, string]) => {
    const kind: CategoryKind = group === "income" ? "INCOME" : "EXPENSE";
    const nodes = budget.tree.filter((n) => groupOf(n) === group);
    const total = totals[group];
    const actual = nodes.reduce((s, n) => s + (n.included ? n.actual : 0), 0);
    return (
      <Fold
        key={title}
        id={group}
        title={t(title)}
        aside={
          <span className="self-center text-label text-muted tabular-nums">
            {t("Actual")} <b className="text-heading">{money(actual)}</b> / <b className="text-heading">{money(total)}</b>
          </span>
        }
      >
        {nodes.length === 0 ? (
          <p className="m-0 text-sm text-muted">
            {/* Only savings can have a total without lines: it also counts the month's deposits. */}
            {total > 0 ? t("No planned line, {amount} already paid in this month.", { amount: money(total) }) : t("No lines.")}
          </p>
        ) : (
          <div>
            {columns}
            {nodes.map((n, k) => (
              <div key={n.id}>
                {row(n, { total: n.children.length ? n.total : undefined, shared: n.shared, first: k === 0, last: k === nodes.length - 1 })}
                {(n.children.length > 0 || (draft && n.kind !== "INCOME")) && (
                  <SubFold
                    id={n.categoryId ?? n.label}
                    summary={
                      n.children.length ? (
                        <>{n.children.length}<span className="max-sm:hidden"> {t(n.children.length > 1 ? "subcategories" : "subcategory")}</span><span className="sm:hidden"> {t("subcat.")}</span></>
                      ) : (
                        <><span className="max-sm:hidden">{t("Add a subcategory")}</span><span className="sm:hidden">+ {t("subcat.")}</span></>
                      )
                    }
                    aside={flagsOf(n)}
                  >
                    {n.children.map((c, j) => row(c, { child: true, parentExcluded: !n.included, shared: n.shared, first: j === 0, last: j === n.children.length - 1 }))}
                    {draft && <div className="py-2 ps-4 sm:ps-8">{adder(n.id, t("New subcategory of “{label}”", { label: n.label }))}</div>}
                  </SubFold>
                )}
              </div>
            ))}
          </div>
        )}
        {/* A new line has no category: it joins the variable expenses. */}
        {draft && (group === "income" || group === "variable") && <div className="border-t border-hairline pt-3">{adder(kind, t(kind === "INCOME" ? "New income line" : "New expense line"))}</div>}
      </Fold>
    );
  };

  return (
    <>
      {header(
        <span className="inline-flex flex-wrap items-center gap-2">
          <Badge dot tone={draft ? "warning" : "success"}>{t(draft ? "Draft" : "Validated")}</Badge>
          <Badge dot tone={STATE_BADGE[state!][0]}>{t(STATE_BADGE[state!][1])}</Badge>
          {draft ? t("From {date}", { date: fromLabel(budget.period.start, intl) }) : periodLabel(budget.period, intl)} · {t(draft ? "lines editable until validation" : "read-only lines")}
        </span>,
        <ActionForm action={budgetAction} className="inline">
            <input type="hidden" name="budgetId" value={budget.id} />
            {draft ? (
              <button type="submit" name="op" value="status:VALIDATED">{t("Validate the budget")}</button>
            ) : (
              <button type="submit" name="op" value="status:DRAFT" className="secondary border-warn/40 text-warn">{t("Back to draft")}</button>
            )}
        </ActionForm>,
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t("Planned income")} value={round(totals.income)}>{actualOf(t("Actual income"), real.income, totals.income)}</Stat>
        <Stat label={withFormula(t("Planned spending"), [t("Fixed {fixed} · var. {variable}", { fixed: round(totals.fixed - loans), variable: round(totals.variable) }), loans > 0 && t("loans {loans}", { loans: round(loans) })].filter(Boolean).join(" - "))} value={round(spending)}>{actualOf(t("Actual spending"), real.fixed + real.variable, spending, true)}</Stat>
        <Stat label={t("Planned savings")} value={round(totals.savings)}>{actualOf(t("Actual savings"), real.savings, totals.savings)}</Stat>
        <Stat label={withFormula(t("Planned remainder"), t("Income − spending − savings"))} value={round(remaining)} tone={remaining < 0 ? "neg" : undefined}>{actualOf(t("Actual remainder"), real.remaining, remaining)}</Stat>
      </div>

      <Card className="mt-4">
        <SectionHeader
          title={t("Spending tracking")}
          subtitle={t("Actual / planned, fixed and variable expenses included")}
          action={used !== null && <Badge tone={used > 100 ? "danger" : used > 90 ? "warning" : "success"}>{t("{pct}% used", { pct: used })}</Badge>}
        />
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-label text-muted">
          <span><b className="text-section text-heading tabular-nums">{money(plan.actual)}</b> {t("spent of {amount}", { amount: money(plan.planned) })}</span>
          <b className={`tabular-nums ${plan.left < 0 ? "text-neg" : "text-heading"}`}>{plan.left < 0 ? t("Over by {amount}", { amount: money(-plan.left) }) : t("{amount} left", { amount: money(plan.left) })}</b>
        </div>
        <ProgressBar value={plan.actual} max={plan.planned} label={t("Actual vs planned spending")} />
        {overruns.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-label font-semibold text-neg">{t(overruns.length > 1 ? "{n} overspends" : "{n} overspend", { n: overruns.length })}</span>
            {overruns.map((l) => <Badge key={l.id} tone="danger">{l.label} · +{money(-l.left)}</Badge>)}
          </div>
        )}
      </Card>

      {draft && configuredProviders(user.household).length > 0 && (
        <ActionForm action={planAction} className={`card mt-4 p-4 ${ROW} [&_fieldset]:justify-between`} pendingNotice={t("The AI is preparing the allocation… this can take a few minutes with a local model.")}>
          <input type="hidden" name="budgetId" value={budget.id} />
          <p className="m-0 min-w-0 flex-1 basis-64 text-sm text-muted">
            {t("Income, fixed charges and savings entered? The AI allocates the remaining {amount} across variable expenses.", { amount: money(Math.max(totals.income - totals.fixed - totals.savings, 0)) })}
          </p>
          <small className="text-muted">{t("Save budget changes before requesting an allocation.")}</small>
          <button type="submit" className="secondary"><Icon name="reports" className="size-4" />{t("Suggest the allocation")}</button>
        </ActionForm>
      )}

      <CopyBudgetPrompt budgetId={budget.id} />

      {/* Fresh key on each server render: after a successful save, fields restart from the stored values. */}
      <ActionForm action={budgetAction} key={crypto.randomUUID()} className="mt-4 [&>fieldset]:m-0 [&>fieldset]:flex [&>fieldset]:min-w-0 [&>fieldset]:flex-col [&>fieldset]:gap-4 [&>fieldset]:border-0 [&>fieldset]:p-0">
        {/* Default button (Enter key): save. */}
        {draft && <button type="submit" name="op" value="save" hidden tabIndex={-1} aria-hidden />}
        <input type="hidden" name="budgetId" value={budget.id} />
        {SECTIONS.map(section)}
        {draft && <button type="submit" name="op" value="save" className="self-start">{t("Save the budget")}</button>}
      </ActionForm>
      <Card className="mt-6">
        <SectionHeader title={t("Budget settings")} subtitle={t("The closing date is set when you validate the budget.")} />
        <div className="grid gap-4 sm:grid-cols-2 sm:items-end">
          {draft ? (
            <ActionForm key={`${budget.id}${formatDay(budget.period.start)}`} action={updateBudgetPeriodAction} className={ROW}>
              <input type="hidden" name="budgetId" value={budget.id} />
              <input type="hidden" name="endsOn" value={formatDay(budget.period.end)} />
              <Field name="startsOn" label={t("Opening date")}>
                <input name="startsOn" type="date" required defaultValue={formatDay(budget.period.start)} />
              </Field>
              <button type="submit" className="secondary">{t("Change the opening date")}</button>
            </ActionForm>
          ) : (
            <p className="m-0 text-sm text-muted">{t("Back to draft to change the opening date.")}</p>
          )}
          <ActionForm action={deleteBudgetAction} confirm={t("Delete this budget and its planned lines? Transactions are kept. This cannot be undone.")} className="sm:justify-self-end">
            <input type="hidden" name="budgetId" value={budget.id} />
            <button type="submit" className="secondary border-neg/40 text-neg">{t("Delete the budget")}</button>
          </ActionForm>
        </div>
      </Card>
      {list}
      {transfer}
      {opening && (
        <FormModal
          key={crypto.randomUUID()}
          title={t("New budget")}
          subtitle={t(user.household.budgetSource === "PREVIOUS" ? "It will carry over the last budget’s recurring lines (or, failing that, the category templates)." : "It will start from the category templates.")}
          closeHref={b ? `/budget?b=${encodeURIComponent(b)}` : "/budget"}
        >
          {await createForm()}
        </FormModal>
      )}
    </>
  );
}
