import { POINT_TARGET_TYPES } from './points';
import { todayLocal } from './dates';
import { evaluateHabitCriterion, monthBounds, type HabitEvidence } from './habits';
import type {
  AchievementCriterion, AchievementCriterionProgress, AchievementCycle, AchievementDefinition, AchievementInstance, AchievementSnapshot,
  FinancialGoal, Habit, HabitLog, ID, ISODate, PointLedgerEvent, PriorCompletionMode, Project, ProjectMilestone,
} from './types';

/**
 * ACHIEVEMENTS (Revision 1.1) — pure evaluation rules.
 *
 * Criteria:
 *  1. projects   — all selected projects completed
 *  2. milestones — all selected milestones completed
 *  3. points     — N points EARNED since the instance was activated. Counts only
 *                  ordinary earning events (routine, milestone, threshold, project
 *                  bonus) recorded after activation, plus corrections of those
 *                  events. Never the spendable balance: spending, reservations,
 *                  releases, refunds, achievement awards and cycle bonuses do not
 *                  change it. Each instance has its own fresh baseline.
 *  4. goals      — all selected Destiny goals achieved
 *  5. manual     — the user confirmed it for THIS instance
 *  6. habits     — (Revision 1.2) habit logs dated in the cycle's calendar month:
 *                  sessions, distinct dates, consecutive days, weekly targets or a
 *                  total amount. Logs dated earlier in the month than activation
 *                  count; other months and future dates never do.
 * Criteria combine with ALL or ANY.
 *
 * Month bound (Revision 1.2): for a cycle with a month, nothing dated after
 * the last day of that month counts (used when a month is closed later).
 *
 * Records already completed when the instance is activated count unless the
 * instance's reuse setting for that criterion is 'require_new', in which case
 * only completions after activation count. Records are never reopened.
 */

export interface EvalContext {
  projects: Project[];
  milestones: ProjectMilestone[];
  goals: FinancialGoal[];
  ledger: PointLedgerEvent[];
  progress: AchievementCriterionProgress[];
  habits?: Habit[];
  habitLogs?: HabitLog[];
  /** Local date "today" (defaults to the system date). */
  today?: ISODate;
  /** 0 = Sunday, 1 = Monday (Revision 1.2 default). */
  weekStartsOn?: number;
}

/** Month bound of an evaluation: the cycle's month, if it has one. */
export interface EvalBounds { month?: string }

export interface CriterionResult {
  criterion: AchievementCriterion;
  met: boolean;
  done: number;
  total: number;
  /** Linked records already complete before activation (for the reuse choice). */
  priorCompleted: number;
  summary: string;
  /** Habit criteria: per-habit evidence. */
  evidence?: HabitEvidence[];
}

export interface InstanceEvaluation {
  met: boolean;
  criteria: CriterionResult[];
}

const after = (completedAt: string | undefined, completedDate: string | undefined, since: string) =>
  completedAt ? completedAt > since : !!completedDate && completedDate > since.slice(0, 10);
/** Local calendar date of an ISO timestamp. */
const localDate = (iso: string) => todayLocal(new Date(iso));
/** Completed on or before the month's last day (no bound when `until` is absent). */
const within = (until: ISODate | undefined, completedAt: string | undefined, completedDate: string | undefined) =>
  !until || (completedDate ?? (completedAt ? localDate(completedAt) : '')) <= until;

function countRecords(
  ids: ID[], since: string, mode: PriorCompletionMode,
  isDone: (id: ID) => { done: boolean; at?: string; date?: string } | undefined,
  until?: ISODate,
) {
  let done = 0;
  let prior = 0;
  for (const id of ids) {
    const r = isDone(id);
    if (!r?.done || !within(until, r.at, r.date)) continue;
    const isNew = after(r.at, r.date, since);
    if (!isNew) prior++;
    if (isNew || mode === 'count_prior') done++;
  }
  return { done, prior };
}

/** Points earned (ordinary earning events only) recorded after `since`. */
export function pointsEarnedSince(ledger: PointLedgerEvent[], since: string, until?: ISODate): number {
  const eligible = new Map<ID, PointLedgerEvent>();
  for (const e of ledger) if (POINT_TARGET_TYPES.has(e.type) && e.createdAt > since && (!until || e.date <= until)) eligible.set(e.id, e);
  let total = 0;
  for (const e of eligible.values()) total += e.points;
  for (const e of ledger) {
    if (e.type === 'correction' && e.correctsEventId && eligible.has(e.correctsEventId) && e.createdAt > since) total += e.points;
  }
  return total;
}

export function evaluateCriterion(
  c: AchievementCriterion, instanceId: ID, since: string, mode: PriorCompletionMode, ctx: EvalContext, bounds: EvalBounds = {},
): CriterionResult {
  const until = bounds.month ? monthBounds(bounds.month).end : undefined;
  switch (c.kind) {
    case 'projects': {
      const ids = c.projectIds ?? [];
      const { done, prior } = countRecords(ids, since, mode, (id) => {
        const p = ctx.projects.find((x) => x.id === id);
        return p && { done: p.status === 'completed', at: p.completedAt, date: p.completedDate };
      }, until);
      return { criterion: c, met: ids.length > 0 && done === ids.length, done, total: ids.length, priorCompleted: prior, summary: `${done} of ${ids.length} projects completed` };
    }
    case 'milestones': {
      const ids = c.milestoneIds ?? [];
      const { done, prior } = countRecords(ids, since, mode, (id) => {
        const m = ctx.milestones.find((x) => x.id === id);
        return m && { done: m.completed, at: m.completedAt, date: m.completedDate };
      }, until);
      return { criterion: c, met: ids.length > 0 && done === ids.length, done, total: ids.length, priorCompleted: prior, summary: `${done} of ${ids.length} milestones completed` };
    }
    case 'goals': {
      const ids = c.goalIds ?? [];
      const { done, prior } = countRecords(ids, since, mode, (id) => {
        const g = ctx.goals.find((x) => x.id === id);
        return g && { done: g.status === 'completed', at: g.completedAt, date: g.completedDate };
      }, until);
      return { criterion: c, met: ids.length > 0 && done === ids.length, done, total: ids.length, priorCompleted: prior, summary: `${done} of ${ids.length} goals achieved` };
    }
    case 'points': {
      const target = c.points ?? 0;
      const earned = Math.max(0, pointsEarnedSince(ctx.ledger, since, until));
      return { criterion: c, met: target > 0 && earned >= target, done: Math.min(earned, target), total: target, priorCompleted: 0, summary: `${Math.min(earned, target)} of ${target} points earned` };
    }
    case 'manual': {
      const ok = ctx.progress.some((p) => p.instanceId === instanceId && p.criterionId === c.id && (!until || localDate(p.confirmedAt) <= until));
      return { criterion: c, met: ok, done: ok ? 1 : 0, total: 1, priorCompleted: 0, summary: ok ? 'Confirmed' : 'Not yet confirmed' };
    }
    case 'habits': {
      const today = ctx.today ?? todayLocal();
      // A cycle's month window, cut at today; older cycles without a month count from activation.
      const w = bounds.month ? monthBounds(bounds.month) : { start: localDate(since), end: today };
      const window = { start: w.start, end: w.end < today ? w.end : today };
      const r = evaluateHabitCriterion(c, ctx.habits ?? [], ctx.habitLogs ?? [], window, ctx.weekStartsOn ?? 1);
      return { criterion: c, met: r.met, done: r.done, total: r.total, priorCompleted: 0, summary: r.summary, evidence: r.evidence };
    }
  }
}

/**
 * Evaluate an instance. `asOf` replaces the activation time for a preview of a
 * draft (what would qualify immediately if activated now).
 */
export function evaluateInstance(inst: AchievementInstance, ctx: EvalContext, asOf?: string, bounds: EvalBounds = {}): InstanceEvaluation {
  const since = inst.activatedAt ?? asOf ?? new Date().toISOString();
  const criteria = inst.snapshot.criteria.map((c) => evaluateCriterion(c, inst.id, since, inst.reuse?.[c.id] ?? 'count_prior', ctx, bounds));
  const met = criteria.length > 0 && (inst.snapshot.logic === 'any' ? criteria.some((r) => r.met) : criteria.every((r) => r.met));
  return { met, criteria };
}

/** Overall progress 0–1 for display (ALL: average of criteria; ANY: best criterion). */
export function instanceFraction(ev: InstanceEvaluation, logic: AchievementSnapshot['logic']): number {
  if (!ev.criteria.length) return 0;
  const fr = ev.criteria.map((r) => (r.total ? r.done / r.total : 0));
  return logic === 'any' ? Math.max(...fr) : fr.reduce((a, b) => a + b, 0) / fr.length;
}

export function snapshotOf(d: AchievementDefinition): AchievementSnapshot {
  return {
    name: d.name, description: d.description, imageId: d.imageId, icon: d.icon,
    criteria: structuredClone(d.criteria), logic: d.logic, reward: d.reward,
  };
}

/** The current instance of each slot of a cycle (replaced instances excluded). */
export function slotInstances(cycleId: ID, instances: AchievementInstance[]): (AchievementInstance | undefined)[] {
  const out: (AchievementInstance | undefined)[] = Array.from({ length: 10 }, () => undefined);
  for (const i of instances) if (i.cycleId === cycleId && i.status !== 'replaced' && i.slot >= 0 && i.slot < 10) out[i.slot] = i;
  return out;
}

export const earnedCount = (slots: (AchievementInstance | undefined)[]) => slots.filter((i) => i && i.status === 'earned' && i.awardState !== 'reversed').length;

export function cycleLabel(c: AchievementCycle, locale?: string): string {
  const month = c.month ? monthLabelOf(c.month, locale) : '';
  if (month) return c.name?.trim() ? `${month} — ${c.name.trim()}` : month;
  return c.name?.trim() ? c.name : `Cycle ${c.sequence}`;
}
function monthLabelOf(month: string, locale?: string) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(locale ?? 'en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Earned and not reversed (the badge currently holds). */
export const holdsAward = (i: AchievementInstance) => i.status === 'earned' && i.awardState !== 'reversed';

export function validateCriterion(c: AchievementCriterion): string | null {
  switch (c.kind) {
    case 'projects': return c.projectIds?.length ? null : 'Choose at least one project.';
    case 'milestones': return c.milestoneIds?.length ? null : 'Choose at least one milestone.';
    case 'goals': return c.goalIds?.length ? null : 'Choose at least one goal.';
    case 'points': return Number.isInteger(c.points) && (c.points ?? 0) > 0 ? null : 'Enter a whole number of points greater than zero.';
    case 'manual': return c.label?.trim() ? null : 'Describe what you will confirm.';
    case 'habits': return c.habitIds?.length ? (c.measure ? null : 'Choose what to count.') : 'Choose at least one habit.';
  }
}

export const CRITERION_LABEL: Record<AchievementCriterion['kind'], string> = {
  projects: 'Complete projects', milestones: 'Complete milestones', points: 'Earn points', goals: 'Achieve financial goals', manual: 'Confirm it myself', habits: 'Track habits',
};
