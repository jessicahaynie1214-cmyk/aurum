import { POINT_TARGET_TYPES } from './points';
import type {
  AchievementCriterion, AchievementCriterionProgress, AchievementCycle, AchievementDefinition, AchievementInstance, AchievementSnapshot,
  FinancialGoal, ID, PointLedgerEvent, PriorCompletionMode, Project, ProjectMilestone,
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
 * Criteria combine with ALL or ANY.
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
}

export interface CriterionResult {
  criterion: AchievementCriterion;
  met: boolean;
  done: number;
  total: number;
  /** Linked records already complete before activation (for the reuse choice). */
  priorCompleted: number;
  summary: string;
}

export interface InstanceEvaluation {
  met: boolean;
  criteria: CriterionResult[];
}

const after = (completedAt: string | undefined, completedDate: string | undefined, since: string) =>
  completedAt ? completedAt > since : !!completedDate && completedDate > since.slice(0, 10);

function countRecords(
  ids: ID[], since: string, mode: PriorCompletionMode,
  isDone: (id: ID) => { done: boolean; at?: string; date?: string } | undefined,
) {
  let done = 0;
  let prior = 0;
  for (const id of ids) {
    const r = isDone(id);
    if (!r?.done) continue;
    const isNew = after(r.at, r.date, since);
    if (!isNew) prior++;
    if (isNew || mode === 'count_prior') done++;
  }
  return { done, prior };
}

/** Points earned (ordinary earning events only) recorded after `since`. */
export function pointsEarnedSince(ledger: PointLedgerEvent[], since: string): number {
  const eligible = new Map<ID, PointLedgerEvent>();
  for (const e of ledger) if (POINT_TARGET_TYPES.has(e.type) && e.createdAt > since) eligible.set(e.id, e);
  let total = 0;
  for (const e of eligible.values()) total += e.points;
  for (const e of ledger) {
    if (e.type === 'correction' && e.correctsEventId && eligible.has(e.correctsEventId) && e.createdAt > since) total += e.points;
  }
  return total;
}

export function evaluateCriterion(
  c: AchievementCriterion, instanceId: ID, since: string, mode: PriorCompletionMode, ctx: EvalContext,
): CriterionResult {
  switch (c.kind) {
    case 'projects': {
      const ids = c.projectIds ?? [];
      const { done, prior } = countRecords(ids, since, mode, (id) => {
        const p = ctx.projects.find((x) => x.id === id);
        return p && { done: p.status === 'completed', at: p.completedAt, date: p.completedDate };
      });
      return { criterion: c, met: ids.length > 0 && done === ids.length, done, total: ids.length, priorCompleted: prior, summary: `${done} of ${ids.length} projects completed` };
    }
    case 'milestones': {
      const ids = c.milestoneIds ?? [];
      const { done, prior } = countRecords(ids, since, mode, (id) => {
        const m = ctx.milestones.find((x) => x.id === id);
        return m && { done: m.completed, at: m.completedAt, date: m.completedDate };
      });
      return { criterion: c, met: ids.length > 0 && done === ids.length, done, total: ids.length, priorCompleted: prior, summary: `${done} of ${ids.length} milestones completed` };
    }
    case 'goals': {
      const ids = c.goalIds ?? [];
      const { done, prior } = countRecords(ids, since, mode, (id) => {
        const g = ctx.goals.find((x) => x.id === id);
        return g && { done: g.status === 'completed', at: g.completedAt, date: g.completedDate };
      });
      return { criterion: c, met: ids.length > 0 && done === ids.length, done, total: ids.length, priorCompleted: prior, summary: `${done} of ${ids.length} goals achieved` };
    }
    case 'points': {
      const target = c.points ?? 0;
      const earned = Math.max(0, pointsEarnedSince(ctx.ledger, since));
      return { criterion: c, met: target > 0 && earned >= target, done: Math.min(earned, target), total: target, priorCompleted: 0, summary: `${Math.min(earned, target)} of ${target} points earned` };
    }
    case 'manual': {
      const ok = ctx.progress.some((p) => p.instanceId === instanceId && p.criterionId === c.id);
      return { criterion: c, met: ok, done: ok ? 1 : 0, total: 1, priorCompleted: 0, summary: ok ? 'Confirmed' : 'Not yet confirmed' };
    }
  }
}

/**
 * Evaluate an instance. `asOf` replaces the activation time for a preview of a
 * draft (what would qualify immediately if activated now).
 */
export function evaluateInstance(inst: AchievementInstance, ctx: EvalContext, asOf?: string): InstanceEvaluation {
  const since = inst.activatedAt ?? asOf ?? new Date().toISOString();
  const criteria = inst.snapshot.criteria.map((c) => evaluateCriterion(c, inst.id, since, inst.reuse?.[c.id] ?? 'count_prior', ctx));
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

export const earnedCount = (slots: (AchievementInstance | undefined)[]) => slots.filter((i) => i?.status === 'earned').length;

export function cycleLabel(c: AchievementCycle): string {
  return c.name?.trim() ? c.name : `Cycle ${c.sequence}`;
}

export function validateCriterion(c: AchievementCriterion): string | null {
  switch (c.kind) {
    case 'projects': return c.projectIds?.length ? null : 'Choose at least one project.';
    case 'milestones': return c.milestoneIds?.length ? null : 'Choose at least one milestone.';
    case 'goals': return c.goalIds?.length ? null : 'Choose at least one goal.';
    case 'points': return Number.isInteger(c.points) && (c.points ?? 0) > 0 ? null : 'Enter a whole number of points greater than zero.';
    case 'manual': return c.label?.trim() ? null : 'Describe what you will confirm.';
  }
}

export const CRITERION_LABEL: Record<AchievementCriterion['kind'], string> = {
  projects: 'Complete projects', milestones: 'Complete milestones', points: 'Earn points', goals: 'Achieve Destiny goals', manual: 'Confirm it myself',
};
