import { addIncomeLine, createBudget, type IncomeLine } from "../budget";
import { prisma } from "../db";
import { createDefaultCategories } from "../categories";
import { formatDay, LedgerError, parseDay } from "../ledger";
import { findCategory, transferish, type Cat } from "./import";
import { keyHasPattern, merchantKey, stripAccents } from "./normalize";

export type Salary = { account: string; date: string; amount: number; label: string; categoryId?: string }; // date YYYY-MM-DD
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
const RECURRING_MONTHS = 3; // même virement, même compte perso, dans 3 mois différents = salaire (« VIR NORSYS PG/VS/LIBSOC… » sans mot de salaire)

/**
 * Budgets brouillon des cycles de salaire, d'après les opérations en base (idempotent : rejouable après chaque import
 * ou classement). Salaire = rentrée d'un compte courant classée « Revenus », au libellé de salaire ou à marchand appris,
 * ou virement récurrent (≥ 3 mois) sur un compte personnel, même non classé (le joint reçoit des virements internes : exclu).
 * Jamais touchés : budget validé, brouillon sans ligne créée ici (saisi à la main).
 */
export async function syncSalaryBudgets(householdId: string, today: Date): Promise<SalarySync> {
  const out: SalarySync = { created: 0, completed: 0, skipped: [] };
  const loadCats = () => prisma.category.findMany({ where: { householdId, archivedAt: null }, select: { id: true, name: true, kind: true, parentId: true } });
  let cats = await loadCats();
  if (!cats.length) { await createDefaultCategories(prisma, householdId); cats = await loadCats(); } // foyer sans catégorie : pas de « Revenus » donc aucun budget
  const [accounts, rules] = await Promise.all([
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
    where: { householdId, kind: "INCOME", bankAccount: { in: [...names.keys()] }, OR: [{ categoryId: { in: [...incomeIds] } }, { categoryId: null }], occurredOn: { gte: since } },
    select: { id: true, occurredOn: true, amount: true, note: true, bankAccount: true, categoryId: true },
  });
  const personal = new Set(accounts.filter((a) => a.ownerId).map((a) => a.number));
  // Par compte perso, le virement récurrent qui rapporte le plus = le salaire (les autres, transferts du joint ou remboursements, restent des revenus).
  const groups = new Map<string, { months: Set<string>; sum: number; account: string }>();
  for (const t of txs) if (t.note && personal.has(t.bankAccount!)) {
    const k = `${t.bankAccount}|${merchantKey(t.note)}`, g = groups.get(k) ?? { months: new Set<string>(), sum: 0, account: t.bankAccount! };
    g.months.add(formatDay(t.occurredOn).slice(0, 7)); g.sum += t.amount; groups.set(k, g);
  }
  const best = new Map<string, { key: string; sum: number }>(); // ponytail: une seule source de salaire par compte ; si un compte reçoit deux employeurs, passer par une règle apprise
  for (const [key, g] of groups) if (g.months.size >= RECURRING_MONTHS && g.sum > (best.get(g.account)?.sum ?? 0)) best.set(g.account, { key, sum: g.sum });
  const isSalary = (t: (typeof txs)[number]) => !!t.note && (
    (t.categoryId && ((transferish(t.note) && SALARY_WORDS.test(stripAccents(t.note).toUpperCase())) || learned.some((p) => keyHasPattern(merchantKey(t.note!), p)))) ||
    best.get(t.bankAccount!)?.key === `${t.bankAccount}|${merchantKey(t.note)}`);
  // Sous-catégorie de revenu au nom du propriétaire (« Salaire Oussama ») : la ligne du budget et ses opérations s'y rattachent ; à défaut « Revenus ».
  const plain = (x: string) => stripAccents(x).toLowerCase();
  const subs = cats.filter((c) => c.kind === "INCOME" && c.parentId === incomeId);
  const target = new Map<string, Cat | null>(accounts.map((a): [string, Cat | null] => {
    const first = plain(names.get(a.number)!).split(/\s+/)[0];
    return [a.number, subs.find((c) => first && plain(c.name).includes(first)) ?? null];
  }));
  const found = txs.filter(isSalary);
  const sorted = new Map<string, string[]>();
  for (const t of found) {
    const to: string = target.get(t.bankAccount!)?.id ?? incomeId;
    if (t.categoryId !== to && (!t.categoryId || t.categoryId === incomeId)) sorted.set(to, [...(sorted.get(to) ?? []), t.id]);
  }
  for (const [categoryId, ids] of sorted) await prisma.transaction.updateMany({ where: { id: { in: ids }, householdId }, data: { categoryId } });
  const salaries: Salary[] = found
    .map((t) => ({ account: t.bankAccount!, date: formatDay(t.occurredOn), amount: t.amount, label: target.get(t.bankAccount!)?.name ?? names.get(t.bankAccount!)!, categoryId: target.get(t.bankAccount!)?.id }));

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
        for (const s of add) await addIncomeLine(householdId, host.id, { label: s.label, amount: s.amount, categoryId: s.categoryId ?? incomeId, bankAccount: s.account });
        for (const s of add) host.items.push({ bankAccount: s.account });
        if (add.length) out.completed++;
      }
      continue;
    }
    const next = budgets.find((b) => b.startsOn > start);
    const end = parseDay(next && formatDay(new Date(next.startsOn.getTime() - 86_400_000)) < cycle.end ? formatDay(new Date(next.startsOn.getTime() - 86_400_000)) : cycle.end)!;
    const incomes: IncomeLine[] = cycle.salaries.map((s) => ({ label: s.label, amount: s.amount, categoryId: s.categoryId ?? incomeId, bankAccount: s.account }));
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
