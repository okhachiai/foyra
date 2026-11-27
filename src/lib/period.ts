// Période d'un budget : fonctions pures (aucun accès base). Dates = jours UTC (colonnes @db.Date), bornes incluses.
import { addMonths } from "./amortization";

const DAY = 86_400_000;

export type Period = { start: Date; end: Date };
/** À venir (pas encore ouvert), ouvert (aujourd'hui dans la période), fermé (période écoulée). */
export type PeriodState = "upcoming" | "open" | "closed";

export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);

/** Filtre Prisma des opérations d'une période : début inclus, lendemain de la fin exclu. */
export const periodRange = ({ start, end }: Period) => ({ gte: start, lt: addDays(end, 1) });

/** Mois civil complet contenant `date` (1er → dernier jour). */
export const monthPeriod = (date: Date): Period => ({ start: addMonths(date, 0), end: addDays(addMonths(date, 1), -1) });

export const containsDate = (p: Period, d: Date) => d >= p.start && d <= p.end;
export const overlaps = (a: Period, b: Period) => a.start <= b.end && b.start <= a.end;
/** Nombre de jours de la période (bornes incluses). */
export const periodDays = (p: Period) => Math.round((p.end.getTime() - p.start.getTime()) / DAY) + 1;
/** Jour de la période (1 = ouverture) à la date `today`, borné à [1, periodDays]. */
export const periodDay = (p: Period, today: Date) => Math.min(Math.max(Math.round((today.getTime() - p.start.getTime()) / DAY) + 1, 1), periodDays(p));

export const periodState = (p: Period, today: Date): PeriodState => (today < p.start ? "upcoming" : today > p.end ? "closed" : "open");

/** Mois civils (1er du mois) touchés par la période, dans l'ordre. */
export function periodMonths(p: Period): Date[] {
  const out: Date[] = [];
  for (let m = addMonths(p.start, 0); m <= p.end; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** La période est exactement un mois civil complet. */
export const isCalendarMonth = (p: Period) => p.start.getTime() === monthPeriod(p.start).start.getTime() && p.end.getTime() === monthPeriod(p.start).end.getTime();
