import { db } from '../db/db';
import { mutate, nowIso, uid, ValidationError } from '../db/repo';
import { isISODate } from '../domain/dates';
import { linkConflicts, wouldCreateCycle } from '../domain/goals';
import type * as T from '../domain/types';

export async function saveGoal(g: T.FinancialGoal) {
  if (!g.name.trim()) throw new ValidationError('Goal name is required.');
  if (!isISODate(g.startDate)) throw new ValidationError('Choose a valid start date.');
  if (g.targetDate !== undefined && !isISODate(g.targetDate)) throw new ValidationError('Choose a valid target date, or leave it empty.');
  if (g.targetDate && g.targetDate < g.startDate) throw new ValidationError('Target date must be after the start date.');
  if (g.manualProgress !== undefined && (!Number.isInteger(g.manualProgress) || g.manualProgress < 0)) throw new ValidationError('Progress must be zero or more.');
  if (!Number.isInteger(g.targetAmount) || g.targetAmount <= 0) throw new ValidationError('Target amount must be positive.');
  if (g.contributionOverride !== undefined && g.contributionOverride < 0) throw new ValidationError('Contribution cannot be negative.');
  await mutate(['goals'], async (w) => {
    const all = (await db.goals.toArray()).filter((x) => x.id !== g.id);
    const conflicts = linkConflicts([...all, g]);
    if (conflicts.length) throw new ValidationError(conflicts[0]);
    await w.put('goals', g);
  });
}

export async function setGoalStatus(id: string, status: T.FinancialGoal['status'], date?: T.ISODate) {
  // Completing a financial goal NEVER awards points: only goals are touched here.
  await mutate(['goals'], async (w) => {
    const g = await db.goals.get(id);
    if (!g) return;
    await w.put('goals', {
      ...g, status,
      completedDate: status === 'completed' ? date ?? g.completedDate : undefined,
      completedAt: status === 'completed' ? (g.status === 'completed' ? g.completedAt : nowIso()) : undefined,
    });
  });
}

/** Manual progress for a goal that is Not Linked. */
export async function setManualProgress(id: string, amount: T.Cents) {
  if (!Number.isInteger(amount) || amount < 0) throw new ValidationError('Progress must be zero or more.');
  await mutate(['goals'], async (w) => {
    const g = await db.goals.get(id);
    if (!g) throw new ValidationError('Goal not found.');
    if (g.link.kind !== 'none') throw new ValidationError('Linked goals update automatically from balances.');
    await w.put('goals', { ...g, manualProgress: amount });
  });
}

export async function deleteGoal(id: string) {
  await mutate(['goals', 'goalDependencies'], async (w) => {
    await w.delete('goals', id);
    for (const d of await db.goalDependencies.toArray()) if (d.goalId === id || d.dependsOnGoalId === id) await w.delete('goalDependencies', d.id);
  });
}

export async function addDependency(goalId: string, dependsOnGoalId: string) {
  await mutate(['goalDependencies'], async (w) => {
    const deps = await db.goalDependencies.toArray();
    if (deps.some((d) => d.goalId === goalId && d.dependsOnGoalId === dependsOnGoalId)) return;
    if (wouldCreateCycle(deps, goalId, dependsOnGoalId)) throw new ValidationError('That dependency would create a circular chain of goals.');
    await w.put('goalDependencies', { id: uid(), goalId, dependsOnGoalId });
  });
}

export async function removeDependency(id: string) {
  await mutate(['goalDependencies'], (w) => w.delete('goalDependencies', id));
}

export const newGoal = (today: T.ISODate): T.FinancialGoal => ({
  id: uid(), name: '', type: 'savings', targetAmount: 0, startingAmount: 0, startDate: today, targetDate: `${today.slice(0, 4)}-12-31`,
  period: 'annual', priority: 1, mandatory: false, link: { kind: 'none' }, status: 'active', createdAt: nowIso(),
});
