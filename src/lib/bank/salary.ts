import { addIncomeLine, createBudget, type IncomeLine } from "../budget";
import { prisma } from "../db";
import { formatDay, LedgerError, parseDay } from "../ledger";
import { findCategory } from "./import";
import { keyHasPattern, merchantKey, stripAccents } from "./normalize";

export type Salary = { account: string; date: string; amount: number; label: string }; // date YYYY-MM-DD
export type Cycle = { start: string; end: string; salaries: Salary[] };

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dayBefore = (s: string) => iso(new Date(day(s).getTime() - 86_400_000));
/** Même jour du mois suivant, moins un jour (le 31 janvier → 27 février : jour ramené au dernier du mois). */
function cycleEnd(start: string): string {
  const d = day(start), last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 0)).getUTCDate();
  return dayBefore(iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, Math.min(d.getUTCDate(), last)))));
}

/**
 * Salaires → cycles. Le premier ouvre un cycle d'un mois ; un salaire d'un autre compte qui tombe dedans s'y ajoute ;
 * un salaire d'un compte déjà présent (ou après la fin) ouvre le cycle suivant, et le précédent finit la veille.
 */
export function planCycles(salaries: Salary[]): Cycle[] {
  const cycles: Cycle[] = [];
  for (const s of [...salaries].sort((a, b) => a.date.localeCompare(b.date) || a.account.localeCompare(b.account))) {
    const cur = cycles.at(-1);
    if (cur && s.date <= cur.end && !cur.salaries.some((x) => x.account === s.account)) cur.salaries.push(s);
    else {
      if (cur) cur.end = [cur.end, dayBefore(s.date)].sort()[0];
      cycles.push({ start: s.date, end: cycleEnd(s.date), salaries: [s] });
    }
  }
  return cycles;
}

// --- Synchronisation avec les budgets ---

export type SalarySync = { created: number; completed: number; skipped: { start: string; reason: "validated" | "manual" | "overlap" }[] };

const SALARY_WORDS = /\b(SALAIRE|PAIE|NET A PAYER)\b/;
const MONTHS_BACK = 12;

/**
 * Budgets brouillon des cycles de salaire, d'après les opérations en base (idempotent : rejouable après chaque import
 * ou classement). Salaire = rentrée d'un compte courant classée « Revenus », au libellé de salaire ou à marchand appris.
 * Jamais touchés : budget validé, brouillon sans ligne créée ici (saisi à la main).
 */
export async function syncSalaryBudgets(householdId: string, today: Date): Promise<SalarySync> {
  const out: SalarySync = { created: 0, completed: 0, skipped: [] };
  const [cats, accounts, rules] = await Promise.all([
    prisma.category.findMany({ where: { householdId, archivedAt: null }, select: { id: true, name: true, kind: true, parentId: true } }),
    prisma.bankAccount.findMany({ where: { householdId, kind: "CURRENT" }, include: { owner: { select: { name: true } } } }),
    prisma.categoryRule.findMany({ where: { householdId }, select: { pattern: true, categoryId: true } }),
  ]);
  const incomeId = findCategory(cats, "Revenus", "INCOME");
  if (!incomeId || !accounts.length) return out;
  const incomeIds = new Set([incomeId, ...cats.filter((c) => c.parentId === incomeId).map((c) => c.id)]);
  const learned = rules.filter((r) => incomeIds.has(r.categoryId)).map((r) => r.pattern);
  const names = new Map(accounts.map((a) => [a.number, a.owner?.name ?? a.label]));
  const since = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - MONTHS_BACK, today.getUTCDate()));
  const txs = await prisma.transaction.findMany({
    where: { householdId, kind: "INCOME", bankAccount: { in: [...names.keys()] }, categoryId: { in: [...incomeIds] }, occurredOn: { gte: since } },
    select: { occurredOn: true, amount: true, note: true, bankAccount: true },
  });
  const salaries: Salary[] = txs
    .filter((t) => t.note && (SALARY_WORDS.test(stripAccents(t.note).toUpperCase()) || learned.some((p) => keyHasPattern(merchantKey(t.note!), p))))
    .map((t) => ({ account: t.bankAccount!, date: formatDay(t.occurredOn), amount: t.amount, label: names.get(t.bankAccount!)! }));

  const budgets = await prisma.budget.findMany({ where: { householdId }, include: { items: { select: { bankAccount: true } } }, orderBy: { startsOn: "asc" } });
  for (const cycle of planCycles(salaries)) {
    const start = parseDay(cycle.start)!;
    const host = budgets.find((b) => b.startsOn <= start && b.endsOn >= start);
    if (host) {
      if (host.status !== "DRAFT") out.skipped.push({ start: cycle.start, reason: "validated" });
      else if (!host.items.some((i) => i.bankAccount)) out.skipped.push({ start: cycle.start, reason: "manual" });
      else {
        const have = new Set(host.items.map((i) => i.bankAccount));
        const add = cycle.salaries.filter((s) => !have.has(s.account) && s.date >= formatDay(host.startsOn) && s.date <= formatDay(host.endsOn));
        for (const s of add) await addIncomeLine(householdId, host.id, { label: s.label, amount: s.amount, categoryId: incomeId, bankAccount: s.account });
        for (const s of add) host.items.push({ bankAccount: s.account });
        if (add.length) out.completed++;
      }
      continue;
    }
    const next = budgets.find((b) => b.startsOn > start);
    const end = parseDay(next && formatDay(new Date(next.startsOn.getTime() - 86_400_000)) < cycle.end ? formatDay(new Date(next.startsOn.getTime() - 86_400_000)) : cycle.end)!;
    const incomes: IncomeLine[] = cycle.salaries.map((s) => ({ label: s.label, amount: s.amount, categoryId: incomeId, bankAccount: s.account }));
    try {
      const b = await createBudget(householdId, { start, end }, incomes);
      budgets.push({ ...b, items: incomes.map((i) => ({ bankAccount: i.bankAccount! })) });
      budgets.sort((x, y) => x.startsOn.getTime() - y.startsOn.getTime());
      out.created++;
    } catch (e) {
      if (!(e instanceof LedgerError)) throw e;
      out.skipped.push({ start: cycle.start, reason: "overlap" });
    }
  }
  return out;
}
