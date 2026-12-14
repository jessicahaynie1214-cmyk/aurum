import { addDays, addMonths, diffDays, parts } from './dates';
import type { ExpenseFrequency, FinancialAccount, ISODate, IncomeSchedule, IncomeOccurrence } from './types';

/**
 * Recurrence generation. Every generator returns sorted, de-duplicated dates
 * within the inclusive window [from, to].
 */

/** Dates on a fixed day interval through `anchor`, extending both directions when `backward` is true. */
export function intervalDates(anchor: ISODate, stepDays: number, from: ISODate, to: ISODate, backward = false, endDate?: ISODate): ISODate[] {
  if (to < from) return [];
  const out: ISODate[] = [];
  let k = Math.ceil(diffDays(anchor, from) / stepDays);
  if (!backward && k < 0) k = 0;
  for (let i = 0; i < 2000; i++, k++) {
    const d = addDays(anchor, k * stepDays);
    if (d > to || (endDate && d > endDate)) break;
    if (d >= from) out.push(d);
  }
  return out;
}

/** Month-based recurrence anchored to the anchor's day-of-month (clamped to month end, never drifting). */
export function monthlyDates(anchor: ISODate, everyMonths: number, from: ISODate, to: ISODate, endDate?: ISODate): ISODate[] {
  if (to < from) return [];
  const out: ISODate[] = [];
  const dom = parts(anchor).d;
  const a = parts(anchor);
  const f = parts(from);
  let k = Math.floor(((f.y - a.y) * 12 + (f.m - a.m)) / everyMonths) - 1;
  if (k < 0) k = 0;
  for (let i = 0; i < 2000; i++, k++) {
    const d = addMonths(anchor, k * everyMonths, dom);
    if (d > to || (endDate && d > endDate)) break;
    if (d >= from && d >= anchor) out.push(d);
  }
  return out;
}

export function expenseDates(
  frequency: ExpenseFrequency,
  anchor: ISODate,
  from: ISODate,
  to: ISODate,
  paydays: ISODate[],
  endDate?: ISODate
): ISODate[] {
  switch (frequency) {
    case 'once':
      return anchor >= from && anchor <= to ? [anchor] : [];
    case 'weekly':
      return intervalDates(anchor, 7, from, to, false, endDate);
    case 'biweekly':
      return intervalDates(anchor, 14, from, to, false, endDate);
    case 'per_paycheck':
      return paydays.filter((p) => p >= from && p <= to && p >= anchor && (!endDate || p <= endDate));
    case 'monthly':
      return monthlyDates(anchor, 1, from, to, endDate);
    case 'quarterly':
      return monthlyDates(anchor, 3, from, to, endDate);
    case 'semiannual':
      return monthlyDates(anchor, 6, from, to, endDate);
    case 'annual':
      return monthlyDates(anchor, 12, from, to, endDate);
  }
}

/** Occurrences per year, for normalising to monthly equivalents. */
export function annualFactor(f: ExpenseFrequency): number {
  switch (f) {
    case 'once': return 0;
    case 'weekly': return 52;
    case 'biweekly':
    case 'per_paycheck': return 26;
    case 'monthly': return 12;
    case 'quarterly': return 4;
    case 'semiannual': return 2;
    case 'annual': return 1;
  }
}

/** Scheduled (unadjusted) dates of an income schedule in [from, to]. Biweekly pay uses a true 14-day recurrence. */
export function incomeScheduledDates(s: IncomeSchedule, from: ISODate, to: ISODate): ISODate[] {
  if (!s.active) return [];
  switch (s.frequency) {
    case 'biweekly':
      return intervalDates(s.anchorDate, 14, from, to, true, s.endDate);
    case 'monthly':
      return monthlyDates(s.anchorDate, 1, from, to, s.endDate);
    case 'once':
      return s.anchorDate >= from && s.anchorDate <= to ? [s.anchorDate] : [];
  }
}

export interface ResolvedIncome {
  id: string; // occurrence id
  scheduleId: string;
  name: string;
  scheduledDate: ISODate;
  date: ISODate; // actual (adjusted) date
  amount: number;
  gross?: number;
  overridden: boolean;
  status: IncomeOccurrence['status'];
  isPrimary: boolean;
}

/**
 * Income occurrences whose ACTUAL date falls in [from, to]. Scheduled dates are
 * searched with a margin so a manual payday adjustment across the window edge is honoured.
 */
export function resolveIncome(
  schedules: IncomeSchedule[],
  overrides: Map<string, IncomeOccurrence>,
  from: ISODate,
  to: ISODate
): ResolvedIncome[] {
  const out: ResolvedIncome[] = [];
  const margin = 31;
  for (const s of schedules) {
    for (const sd of incomeScheduledDates(s, addDays(from, -margin), addDays(to, margin))) {
      const id = `${s.id}:${sd}`;
      const o = overrides.get(id);
      const date = o?.actualDate ?? sd;
      if (date < from || date > to) continue;
      out.push({
        id,
        scheduleId: s.id,
        name: s.name,
        scheduledDate: sd,
        date,
        amount: o?.amount ?? s.netAmount,
        gross: s.grossAmount,
        overridden: o?.amount !== undefined || o?.actualDate !== undefined,
        status: o?.status ?? 'planned',
        isPrimary: s.isPrimary,
      });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id.localeCompare(b.id)));
}

/** Actual paydays of the primary salary within [from, to], honouring manual payday adjustments. */
export function paydaysBetween(
  schedules: IncomeSchedule[],
  overrides: Map<string, IncomeOccurrence>,
  from: ISODate,
  to: ISODate
): ISODate[] {
  const primary = schedules.filter((s) => s.isPrimary && s.active);
  const dates = resolveIncome(primary, overrides, from, to)
    .filter((r) => r.status !== 'skipped')
    .map((r) => r.date);
  return [...new Set(dates)].sort();
}

/** Payment dates of a debt account's required payment in [from, to]. */
export function debtPaymentDates(a: FinancialAccount, from: ISODate, to: ISODate): ISODate[] {
  if (!a.nextPaymentDate || !a.minimumPayment) return [];
  let dates: ISODate[];
  switch (a.paymentFrequency ?? 'monthly') {
    case 'weekly':
      dates = intervalDates(a.nextPaymentDate, 7, from, to, true);
      break;
    case 'biweekly':
      dates = intervalDates(a.nextPaymentDate, 14, from, to, true);
      break;
    default:
      dates = monthlyDatesBidirectional(a.nextPaymentDate, from, to);
  }
  if (a.remainingInstalments !== undefined && a.remainingInstalments !== null) {
    // Instalments are counted from the next payment date onward.
    const future = dates.filter((d) => d >= a.nextPaymentDate!);
    return future.slice(0, Math.max(0, a.remainingInstalments));
  }
  return dates;
}

function monthlyDatesBidirectional(anchor: ISODate, from: ISODate, to: ISODate): ISODate[] {
  const dom = parts(anchor).d;
  const out: ISODate[] = [];
  const a = parts(anchor);
  const f = parts(from);
  let k = (f.y - a.y) * 12 + (f.m - a.m) - 1;
  for (let i = 0; i < 2000; i++, k++) {
    const d = addMonths(anchor, k, dom);
    if (d > to) break;
    if (d >= from) out.push(d);
  }
  return out;
}

/** First debt payment date strictly after `after`. */
export function nextDebtPaymentAfter(a: FinancialAccount, after: ISODate): ISODate | null {
  const ds = debtPaymentDatesUnlimited(a, addDays(after, 1), addDays(after, 400));
  return ds[0] ?? null;
}

export function debtPaymentDatesUnlimited(a: FinancialAccount, from: ISODate, to: ISODate): ISODate[] {
  if (!a.nextPaymentDate) return [];
  switch (a.paymentFrequency ?? 'monthly') {
    case 'weekly': return intervalDates(a.nextPaymentDate, 7, from, to, true);
    case 'biweekly': return intervalDates(a.nextPaymentDate, 14, from, to, true);
    default: return monthlyDatesBidirectional(a.nextPaymentDate, from, to);
  }
}
