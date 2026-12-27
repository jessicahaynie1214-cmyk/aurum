import { addDays, daysInMonth, diffDays, maxDate, minDate, weekday } from './dates';
import type { AchievementCriterion, Habit, HabitLog, ID, ISODate } from './types';

/**
 * HABIT TRACKER (Revision 1.2) — pure rules.
 *
 * Habits record activity and supply evidence to achievements. They never award
 * points by themselves and have no streak, penalty or reminder mechanism.
 *
 * - Every log has an explicit local calendar date (YYYY-MM-DD); time zones and
 *   daylight saving cannot move it. Future dates are never credited.
 * - Checkbox habits: at most one log per date (deterministic id), value 1.
 * - Numeric habits: any number of logs (sessions) per date, value > 0 in the
 *   habit's unit. A date counts as *completed* when the day's total reaches the
 *   habit's daily threshold (any positive amount when no threshold is set).
 *   A count of sessions is not the same as a count of completed dates.
 */

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const monthOf = (d: ISODate) => d.slice(0, 7);
export function monthBounds(month: string): { start: ISODate; end: ISODate } {
  const [y, m] = month.split('-').map(Number);
  return { start: `${month}-01`, end: `${month}-${String(daysInMonth(y, m)).padStart(2, '0')}` };
}
export function addMonthsToKey(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
export function monthLabel(month: string, locale = 'en-US'): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** First day of the week containing `d` (0 = Sunday, 1 = Monday …). */
export function weekStart(d: ISODate, startsOn: number): ISODate {
  return addDays(d, -((weekday(d) - startsOn + 7) % 7));
}

export const checkboxLogId = (habitId: ID, date: ISODate) => `${habitId}:${date}`;

export type DayKind = 'planned' | 'flexible' | 'not_applicable';

/** Whether a date is a planned day for the habit (flexible = any day counts toward a weekly/monthly target). */
export function dayKind(h: Habit, d: ISODate): DayKind {
  if (h.startDate && d < h.startDate) return 'not_applicable';
  if (h.endDate && d > h.endDate) return 'not_applicable';
  switch (h.schedule) {
    case 'daily': return 'planned';
    case 'weekdays': return (h.weekdays ?? []).includes(weekday(d)) ? 'planned' : 'not_applicable';
    default: return 'flexible';
  }
}

export interface DayActivity { sessions: number; total: number; completed: boolean }

/** Per-date activity of one habit within [from, to] (future dates excluded by the caller's `to`). */
export function dailyActivity(h: Habit, logs: HabitLog[], from: ISODate, to: ISODate): Map<ISODate, DayActivity> {
  const out = new Map<ISODate, DayActivity>();
  for (const l of logs) {
    if (l.habitId !== h.id || l.date < from || l.date > to || !(l.value > 0)) continue;
    const a = out.get(l.date) ?? { sessions: 0, total: 0, completed: false };
    a.sessions += 1;
    a.total += l.value;
    out.set(l.date, a);
  }
  for (const a of out.values()) {
    a.completed = h.mode === 'checkbox' ? a.sessions > 0 : a.total >= (h.dailyThreshold && h.dailyThreshold > 0 ? h.dailyThreshold : Number.MIN_VALUE);
    if (h.mode === 'checkbox') a.sessions = Math.min(a.sessions, 1); // one completion per date, always
  }
  return out;
}

export interface PeriodProgress {
  sessions: number;
  completedDates: number;
  total: number;
  /** Planned days in the period (daily / selected weekdays), or the weekly/monthly target. */
  goal: number;
  goalUnit: 'days' | 'sessions';
}

/** Progress of a habit over a period (a week or a month), never counting dates after `today`. */
export function periodProgress(h: Habit, logs: HabitLog[], from: ISODate, to: ISODate, today: ISODate, monthTarget = false): PeriodProgress {
  const end = minDate(to, today);
  const act = end >= from ? dailyActivity(h, logs, from, end) : new Map();
  let sessions = 0, completedDates = 0, total = 0;
  for (const a of act.values()) { sessions += a.sessions; total += a.total; if (a.completed) completedDates++; }
  let goal = 0;
  let goalUnit: PeriodProgress['goalUnit'] = 'days';
  if (h.schedule === 'daily' || h.schedule === 'weekdays') {
    for (let d = from; d <= to; d = addDays(d, 1)) if (dayKind(h, d) === 'planned') goal++;
  } else {
    goalUnit = 'sessions';
    const t = h.target ?? 0;
    // A weekly target shown over a month is scaled by the weeks of that month; a
    // monthly target shown over a week is not scaled (it is a month goal).
    goal = h.schedule === 'weekly' && monthTarget ? Math.round((t * (diffDays(from, to) + 1)) / 7) : t;
  }
  return { sessions, completedDates, total, goal, goalUnit };
}

export function formatAmount(value: number, unit?: string): string {
  const v = Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, '');
  return unit ? `${v} ${unit}` : v;
}

export function validateHabit(h: Habit): string | null {
  if (!h.name.trim()) return 'Habit name is required.';
  if (h.mode !== 'checkbox' && h.mode !== 'numeric') return 'Choose checkbox or numeric tracking.';
  if (h.mode === 'numeric' && !h.unit?.trim()) return 'Enter the unit for a numeric habit (e.g. minutes, sessions, pages).';
  if (h.dailyThreshold !== undefined && !(Number.isFinite(h.dailyThreshold) && h.dailyThreshold >= 0)) return 'Daily amount must be zero or more.';
  if (h.schedule === 'weekdays' && !(h.weekdays?.length)) return 'Choose at least one weekday.';
  if (h.schedule === 'weekdays' && h.weekdays!.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return 'Invalid weekday.';
  if ((h.schedule === 'weekly' || h.schedule === 'monthly') && !(Number.isInteger(h.target) && (h.target ?? 0) > 0)) return 'Enter a whole-number target greater than zero.';
  if (h.mode === 'checkbox' && h.schedule === 'weekly' && (h.target ?? 0) > 7) return 'A checkbox habit can be done at most 7 times a week.';
  if (h.mode === 'checkbox' && h.schedule === 'monthly' && (h.target ?? 0) > 31) return 'A checkbox habit can be done at most 31 times a month.';
  if (h.startDate && h.endDate && h.endDate < h.startDate) return 'The end date is before the start date.';
  return null;
}

export function validateLogValue(h: Habit, value: number): string | null {
  if (!Number.isFinite(value)) return 'Enter a number.';
  if (value < 0) return 'Amounts cannot be negative.';
  if (h.mode === 'checkbox' && value !== 0 && value !== 1) return 'A checkbox is either done or not done.';
  if (value > 1_000_000) return 'That amount is too large.';
  return null;
}

// ---------------------------------------------------------------------------
// Habit-linked achievement criteria
// ---------------------------------------------------------------------------

export interface HabitCriterionResult { met: boolean; done: number; total: number; summary: string; evidence: HabitEvidence[] }
export interface HabitEvidence { habitId: ID; name: string; value: number; dates: ISODate[] }

export const HABIT_MEASURE_LABEL: Record<NonNullable<AchievementCriterion['measure']>, string> = {
  sessions: 'Total completed sessions', dates: 'Distinct completed dates', consecutive: 'Consecutive completed days',
  weekly: 'Weekly target', quantity: 'Total amount',
};

function longestRun(dates: ISODate[]): number {
  const s = [...new Set(dates)].sort();
  let best = 0, run = 0, prev: ISODate | null = null;
  for (const d of s) { run = prev && diffDays(prev, d) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  return best;
}

/**
 * Evaluate a habit criterion over [window.start, window.end] (the cycle's
 * calendar month, cut at today). Each log counts at most once per criterion.
 */
export function evaluateHabitCriterion(
  c: AchievementCriterion, habits: Habit[], logs: HabitLog[], window: { start: ISODate; end: ISODate }, weekStartsOn: number,
): HabitCriterionResult {
  const target = c.target ?? 0;
  const measure = c.measure ?? 'sessions';
  const linked = (c.habitIds ?? []).map((id) => habits.find((h) => h.id === id)).filter((h): h is Habit => !!h);
  const empty = { met: false, done: 0, total: target, summary: 'No linked habits', evidence: [] };
  if (!linked.length || target <= 0) return empty;
  const end = window.end;
  const start = window.start;
  const acts = linked.map((h) => ({ h, act: end >= start ? dailyActivity(h, logs, start, end) : new Map<ISODate, DayActivity>() }));

  const valueOf = (list: typeof acts): { value: number; dates: ISODate[] } => {
    const completed = new Set<ISODate>();
    const sessionsByDate = new Map<ISODate, number>();
    let sessions = 0, quantity = 0;
    for (const { act } of list) for (const [d, a] of act) {
      sessions += a.sessions; quantity += a.total;
      sessionsByDate.set(d, (sessionsByDate.get(d) ?? 0) + a.sessions);
      if (a.completed) completed.add(d);
    }
    const dates = [...completed].sort();
    switch (measure) {
      case 'sessions': return { value: sessions, dates: [...sessionsByDate.keys()].sort() };
      case 'dates': return { value: completed.size, dates };
      case 'consecutive': return { value: longestRun(dates), dates };
      case 'quantity': return { value: quantity, dates: [...sessionsByDate.keys()].sort() };
      case 'weekly': {
        const per = c.perWeek ?? 1;
        let weeks = 0;
        for (let w = weekStart(start, weekStartsOn); w <= end; w = addDays(w, 7)) {
          const from = maxDate(w, start), to = minDate(addDays(w, 6), end);
          let n = 0;
          for (const [d, k] of sessionsByDate) if (d >= from && d <= to) n += k;
          if (n >= per) weeks++;
        }
        return { value: weeks, dates };
      }
    }
  };

  const unit = measure === 'quantity' ? c.unit : measure === 'weekly' ? 'weeks' : measure === 'consecutive' ? 'days in a row' : measure === 'dates' ? 'dates' : 'sessions';
  if ((c.combine ?? 'each') === 'combined' || linked.length === 1) {
    const { value, dates } = valueOf(acts);
    const evidence = acts.map(({ h }) => ({ habitId: h.id, name: h.name, ...valueOf([acts.find((a) => a.h === h)!]) }));
    return { met: value >= target, done: Math.min(value, target), total: target, summary: `${formatAmount(Math.min(value, target))} of ${formatAmount(target, unit)}${linked.length > 1 ? ' (combined)' : ''}`, evidence: linked.length > 1 ? evidence : [{ habitId: linked[0].id, name: linked[0].name, value, dates }] };
  }
  const per = acts.map(({ h }, i) => ({ habitId: h.id, name: h.name, ...valueOf([acts[i]]) }));
  const met = per.every((p) => p.value >= target);
  const done = per.reduce((s, p) => s + Math.min(p.value, target), 0);
  return { met, done, total: target * per.length, summary: `${per.filter((p) => p.value >= target).length} of ${per.length} habits reached ${formatAmount(target, unit)}`, evidence: per };
}

export function validateHabitCriterion(c: AchievementCriterion, habits: Habit[]): string | null {
  const ids = c.habitIds ?? [];
  if (!ids.length) return 'Choose at least one habit.';
  if (!c.measure) return 'Choose what to count.';
  if (!(Number.isInteger(c.target) && (c.target ?? 0) > 0) && c.measure !== 'quantity') return 'Enter a whole-number target greater than zero.';
  if (c.measure === 'quantity') {
    if (!(Number.isFinite(c.target) && (c.target ?? 0) > 0)) return 'Enter a target amount greater than zero.';
    const linked = ids.map((id) => habits.find((h) => h.id === id)).filter((h): h is Habit => !!h);
    if (linked.some((h) => h.mode !== 'numeric')) return 'A total amount can only use numeric habits.';
    const units = new Set(linked.map((h) => h.unit?.trim().toLowerCase()));
    if (units.size > 1) return 'The linked habits use different units; choose habits with the same unit, or count sessions or dates instead.';
  }
  if (c.measure === 'weekly' && !(Number.isInteger(c.perWeek) && (c.perWeek ?? 0) > 0)) return 'Enter the minimum sessions per week.';
  if (c.measure === 'consecutive' && (c.target ?? 0) > 31) return 'A month has at most 31 days.';
  if (ids.length > 1 && !c.combine) return 'Choose whether each habit must reach the target or their activity is combined.';
  return null;
}
