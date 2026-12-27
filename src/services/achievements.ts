import { db } from '../db/db';
import { mutate, nowIso, uid, ValidationError } from '../db/repo';
import {
  evaluateInstance, holdsAward, slotInstances, snapshotOf, validateCriterion, type EvalContext, type InstanceEvaluation,
} from '../domain/achievements';
import { todayLocal } from '../domain/dates';
import { MONTH_RE, monthOf, validateHabitCriterion } from '../domain/habits';
import { pointBalances } from '../domain/points';
import { DEFAULT_CYCLE_BONUS, DEFAULT_WEEK_START } from './defaults';
import { scheduleRecovery } from './recovery';
import type * as T from '../domain/types';

/**
 * ACHIEVEMENTS & MONTHLY CYCLES (Revision 1.1, extended by Revision 1.2).
 *
 * Duplicate prevention (unique ledger dedupe keys, locally and on the server):
 * - Individual award: `achievement:<definitionId>:<YYYY-MM>` for a cycle with a
 *   month, so a reset or replacement cycle in the same month can never pay the
 *   same definition twice. (Cycles without a month: `achievement:<instanceId>`.)
 * - Cycle bonus: `cycle-bonus:<YYYY-MM>` (one per month), or `cycle-bonus:<cycleId>`.
 * - Reversals / reinstatements: `reversal:…` / `reinstatement:…`, numbered.
 * Each award is written in ONE transaction that re-reads the instance / cycle
 * and changes its state together with the ledger event. Only one cycle may be
 * active (here and by the server's unique index).
 *
 * Monthly lifecycle: a cycle is assigned a calendar month and can be activated
 * only during that month, by the user. At month end an unfinished cycle closes
 * as incomplete (no bonus, no penalty, earned awards kept), reconciled on the
 * next app use. Points are never reversed without the user's explicit
 * confirmation; reversals are corrections linked to the original award.
 */

const ACH_TABLES = ['achievementDefinitions', 'achievementCycles', 'achievementInstances', 'achievementProgress', 'ledger', 'settings', 'images', 'achievementCategories'] as const;

// ---------------------------------------------------------------------------
// Definitions (the library)
// ---------------------------------------------------------------------------

export function newDefinition(): T.AchievementDefinition {
  return { id: uid(), name: '', criteria: [{ id: uid(), kind: 'manual', label: '' }], logic: 'all', reward: 0, createdAt: nowIso() };
}

export function validateDefinition(d: T.AchievementDefinition, habits: T.Habit[] = []) {
  if (!d.name.trim()) throw new ValidationError('Achievement name is required.');
  if (!d.criteria.length) throw new ValidationError('Add at least one criterion.');
  for (const c of d.criteria) {
    const e = validateCriterion(c) ?? (c.kind === 'habits' ? validateHabitCriterion(c, habits) : null);
    if (e) throw new ValidationError(e);
  }
  if (new Set(d.criteria.map((c) => c.id)).size !== d.criteria.length) throw new ValidationError('Criterion ids must be unique.');
  if (d.logic !== 'all' && d.logic !== 'any') throw new ValidationError('Choose ALL or ANY.');
  if (!Number.isInteger(d.reward) || d.reward < 0) throw new ValidationError('Reward must be a whole number of points (0 for none).');
  if (d.kind && !['recurring', 'special', 'one_time'].includes(d.kind)) throw new ValidationError('Unknown achievement type.');
  if (d.element && !['fire', 'water', 'air', 'earth'].includes(d.element)) throw new ValidationError('Unknown element.');
}

/**
 * Save a definition. Existing instances keep their snapshot unless
 * `applyToUnearned` is set, which refreshes the snapshot of UNEARNED instances in
 * draft and active cycles (their activation baseline and confirmations stay).
 * Earned and historical instances are never changed.
 */
export async function saveDefinition(d: T.AchievementDefinition, applyToUnearned = false) {
  const def = { ...d, name: d.name.trim(), description: d.description?.trim() || undefined };
  if (!def.element) def.categoryId = undefined;
  validateDefinition(def, await db.habits.toArray());
  await mutate([...ACH_TABLES], async (w) => {
    if (def.categoryId) {
      const cat = await db.achievementCategories.get(def.categoryId);
      if (!cat || cat.element !== def.element) throw new ValidationError('That subcategory belongs to another element.');
    }
    await w.put('achievementDefinitions', def);
    if (!applyToUnearned) return;
    const cycles = new Map((await db.achievementCycles.toArray()).map((c) => [c.id, c]));
    for (const inst of await db.achievementInstances.where('definitionId').equals(def.id).toArray()) {
      const st = cycles.get(inst.cycleId)?.status;
      if (inst.status === 'pending' && (st === 'draft' || st === 'active')) await w.put('achievementInstances', { ...inst, snapshot: snapshotOf(def) });
    }
  });
}

/** Library-only fields (favorite, archive) change without touching instances or history. */
async function patchDefinition(id: string, patch: Partial<T.AchievementDefinition>) {
  await mutate(['achievementDefinitions'], async (w) => {
    const d = await db.achievementDefinitions.get(id);
    if (!d) throw new ValidationError('Achievement not found.');
    await w.put('achievementDefinitions', { ...d, ...patch });
  });
}
export const setFavorite = (id: string, favorite: boolean) => patchDefinition(id, { favorite: favorite || undefined });
export const setArchived = (id: string, archived: boolean) => patchDefinition(id, { archived });

export async function duplicateDefinition(id: string): Promise<T.AchievementDefinition> {
  const d = await db.achievementDefinitions.get(id);
  if (!d) throw new ValidationError('Achievement not found.');
  const copy: T.AchievementDefinition = {
    ...structuredClone(d), id: uid(), name: `${d.name} (copy)`, createdAt: nowIso(),
    legacyAchievementId: undefined, legacyDate: undefined, legacyProjectId: undefined, archived: false, lastUsedAt: undefined, favorite: undefined,
  };
  await mutate(['achievementDefinitions'], (w) => w.put('achievementDefinitions', copy));
  return copy;
}

/** Definitions used by any instance are archived (kept for history); unused ones are deleted. */
export async function removeDefinition(id: string): Promise<'archived' | 'deleted'> {
  const used = await db.achievementInstances.where('definitionId').equals(id).count();
  await mutate(['achievementDefinitions'], async (w) => {
    const d = await db.achievementDefinitions.get(id);
    if (!d) return;
    if (used) await w.put('achievementDefinitions', { ...d, archived: true });
    else await w.delete('achievementDefinitions', id);
  });
  return used ? 'archived' : 'deleted';
}

export const restoreDefinition = (id: string) => setArchived(id, false);

export async function storeBadge(dataUrl: string, mime: string): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) throw new ValidationError('Badges must be PNG, JPEG or WebP images.');
  const id = uid();
  await mutate(['images'], (w) => w.put('images', { id, dataUrl, mime, createdAt: nowIso() }));
  return id;
}

// Achievement subcategories (separate from Bazaar subcategories) -------------

export async function saveAchievementCategory(c: T.AchievementCategory) {
  const name = c.name.trim();
  if (!name) throw new ValidationError('Subcategory name is required.');
  await mutate(['achievementCategories', 'achievementDefinitions'], async (w) => {
    const all = await db.achievementCategories.toArray();
    if (all.some((x) => x.id !== c.id && x.element === c.element && x.name.trim().toLowerCase() === name.toLowerCase())) throw new ValidationError(`"${name}" already exists in this collection.`);
    const prev = all.find((x) => x.id === c.id);
    await w.put('achievementCategories', { ...c, name });
    if (prev && prev.element !== c.element) {
      for (const d of await db.achievementDefinitions.toArray()) if (d.categoryId === c.id) await w.put('achievementDefinitions', { ...d, element: c.element });
    }
  });
}

/** Removing a subcategory keeps its achievements (they stay in the element, without a subcategory). */
export async function deleteAchievementCategory(id: string) {
  await mutate(['achievementCategories', 'achievementDefinitions'], async (w) => {
    for (const d of await db.achievementDefinitions.toArray()) if (d.categoryId === id) await w.put('achievementDefinitions', { ...d, categoryId: undefined });
    if (await db.achievementCategories.get(id)) await w.delete('achievementCategories', id);
  });
}

// Eligibility ------------------------------------------------------------------

export type Eligibility = 'ok' | 'archived' | 'one_time_earned' | 'in_cycle';

/** Whether a definition can be placed in a cycle. */
export function eligibility(d: T.AchievementDefinition, instances: T.AchievementInstance[], cycleId?: string): Eligibility {
  if (d.archived) return 'archived';
  if (d.kind === 'one_time' && instances.some((i) => i.definitionId === d.id && holdsAward(i))) return 'one_time_earned';
  if (cycleId && instances.some((i) => i.cycleId === cycleId && i.definitionId === d.id && i.status !== 'replaced')) return 'in_cycle';
  return 'ok';
}

export const ELIGIBILITY_LABEL: Record<Eligibility, string> = {
  ok: 'Available', archived: 'Archived', one_time_earned: 'One-time, already earned', in_cycle: 'Already in this cycle',
};

/** Valid earned records of a definition (earned and not reversed), newest first. */
export function earnedRecords(definitionId: string, instances: T.AchievementInstance[]) {
  return instances.filter((i) => i.definitionId === definitionId && holdsAward(i)).sort((a, b) => (b.earnedAt ?? '').localeCompare(a.earnedAt ?? ''));
}

// ---------------------------------------------------------------------------
// Cycles
// ---------------------------------------------------------------------------

function checkMonth(month: string | undefined) {
  if (month !== undefined && !MONTH_RE.test(month)) throw new ValidationError('Choose a valid month.');
}

/** Creates a draft cycle, optionally pre-filled by slot. Ineligible or repeated definitions are skipped. */
export async function createDraftCycle(prefill: (string | undefined)[] = [], name?: string, month?: string): Promise<T.AchievementCycle> {
  checkMonth(month);
  return mutate([...ACH_TABLES], async (w) => {
    const cycles = await db.achievementCycles.toArray();
    if (cycles.some((c) => c.status === 'draft')) throw new ValidationError('A draft cycle already exists. Finish or discard it first.');
    const settings = await db.settings.get('app');
    const cycle: T.AchievementCycle = {
      id: uid(), name: name?.trim() || undefined, sequence: cycles.reduce((m, c) => Math.max(m, c.sequence), 0) + 1, status: 'draft',
      bonus: settings?.defaultCycleBonus ?? DEFAULT_CYCLE_BONUS, createdAt: nowIso(), month,
    };
    await w.add('achievementCycles', cycle);
    const instances = await db.achievementInstances.toArray();
    const used = new Set<string>();
    for (let slot = 0; slot < 10; slot++) {
      const defId = prefill[slot];
      if (!defId || used.has(defId)) continue;
      const d = await db.achievementDefinitions.get(defId);
      if (!d || eligibility(d, instances) !== 'ok') continue;
      used.add(defId);
      await w.add('achievementInstances', newInstance(cycle.id, d, slot));
    }
    return cycle;
  });
}

function newInstance(cycleId: string, d: T.AchievementDefinition, slot: number): T.AchievementInstance {
  return { id: uid(), cycleId, definitionId: d.id, slot, status: 'pending', snapshot: snapshotOf(d), createdAt: nowIso() };
}

async function draftCycle(cycleId: string) {
  const c = await db.achievementCycles.get(cycleId);
  if (!c) throw new ValidationError('Cycle not found.');
  if (c.status !== 'draft') throw new ValidationError('Only a draft cycle can be changed this way.');
  return c;
}

export async function updateDraft(cycleId: string, patch: { name?: string; bonus?: number; month?: string }) {
  if (patch.bonus !== undefined && (!Number.isInteger(patch.bonus) || patch.bonus < 0)) throw new ValidationError('Bonus must be a whole number of points, 0 or more.');
  checkMonth(patch.month);
  await mutate(['achievementCycles'], async (w) => {
    const c = await draftCycle(cycleId);
    await w.put('achievementCycles', {
      ...c,
      ...(patch.name !== undefined ? { name: patch.name.trim() || undefined } : {}),
      ...(patch.bonus !== undefined ? { bonus: patch.bonus } : {}),
      ...(patch.month !== undefined ? { month: patch.month } : {}),
    });
  });
}

/** Put a definition in a draft slot (or clear the slot). Draft instances are not history and may be removed. */
export async function setDraftSlot(cycleId: string, slot: number, definitionId: string | null) {
  if (!Number.isInteger(slot) || slot < 0 || slot > 9) throw new ValidationError('Invalid slot.');
  await mutate(['achievementCycles', 'achievementInstances', 'achievementDefinitions'], async (w) => {
    await draftCycle(cycleId);
    const inCycle = await db.achievementInstances.where('cycleId').equals(cycleId).toArray();
    if (definitionId) {
      const d = await db.achievementDefinitions.get(definitionId);
      if (!d) throw new ValidationError('Achievement not found.');
      if (inCycle.some((i) => i.slot !== slot && i.definitionId === definitionId && i.status !== 'replaced')) throw new ValidationError(`"${d.name}" is already in this cycle.`);
      const el = eligibility(d, await db.achievementInstances.toArray());
      if (el === 'archived') throw new ValidationError('That achievement is archived. Unarchive it first.');
      if (el === 'one_time_earned') throw new ValidationError('That one-time achievement has already been earned.');
      for (const i of inCycle) if (i.slot === slot) await w.delete('achievementInstances', i.id);
      await w.add('achievementInstances', newInstance(cycleId, d, slot));
    } else {
      for (const i of inCycle) if (i.slot === slot) await w.delete('achievementInstances', i.id);
    }
  });
}

/** Add a definition to the first empty slot of the draft (creating a draft if needed). */
export async function addToDraft(definitionId: string): Promise<number> {
  let draft = (await db.achievementCycles.toArray()).find((c) => c.status === 'draft');
  if (!draft) draft = await createDraftCycle();
  const slots = slotInstances(draft.id, await db.achievementInstances.where('cycleId').equals(draft.id).toArray());
  const free = slots.findIndex((s) => !s);
  if (free < 0) throw new ValidationError('All ten slots of the draft are filled. Clear one first.');
  await setDraftSlot(draft.id, free, definitionId);
  return free;
}

export async function setReuseMode(instanceId: string, criterionId: string, mode: T.PriorCompletionMode) {
  await mutate(['achievementCycles', 'achievementInstances'], async (w) => {
    const i = await db.achievementInstances.get(instanceId);
    if (!i) throw new ValidationError('Achievement not found.');
    await draftCycle(i.cycleId);
    await w.put('achievementInstances', { ...i, reuse: { ...(i.reuse ?? {}), [criterionId]: mode } });
  });
}

/**
 * Replace the linked records of one criterion on a DRAFT instance only (the
 * "replace links" reuse choice). The library definition is not changed.
 */
export async function setInstanceLinks(instanceId: string, criterionId: string, ids: string[]) {
  await mutate(['achievementCycles', 'achievementInstances'], async (w) => {
    const i = await db.achievementInstances.get(instanceId);
    if (!i) throw new ValidationError('Achievement not found.');
    await draftCycle(i.cycleId);
    const criteria = i.snapshot.criteria.map((c) => {
      if (c.id !== criterionId) return c;
      const next = c.kind === 'projects' ? { ...c, projectIds: ids } : c.kind === 'milestones' ? { ...c, milestoneIds: ids } : c.kind === 'goals' ? { ...c, goalIds: ids } : c.kind === 'habits' ? { ...c, habitIds: ids } : c;
      const err = validateCriterion(next);
      if (err) throw new ValidationError(err);
      return next;
    });
    const reuse = { ...(i.reuse ?? {}) };
    delete reuse[criterionId];
    await w.put('achievementInstances', { ...i, snapshot: { ...i.snapshot, criteria }, reuse });
  });
}

export async function discardDraft(cycleId: string) {
  await mutate(['achievementCycles', 'achievementInstances'], async (w) => {
    await draftCycle(cycleId);
    for (const i of await db.achievementInstances.where('cycleId').equals(cycleId).toArray()) await w.delete('achievementInstances', i.id);
    await w.delete('achievementCycles', cycleId);
  });
}

export async function achievementEvalContext(today = todayLocal()): Promise<EvalContext> {
  const [projects, milestones, goals, ledger, progress, habits, habitLogs, settings] = await Promise.all([
    db.projects.toArray(), db.projectMilestones.toArray(), db.goals.toArray(), db.ledger.toArray(), db.achievementProgress.toArray(),
    db.habits.toArray(), db.habitLogs.toArray(), db.settings.get('app'),
  ]);
  return { projects, milestones, goals, ledger, progress, habits, habitLogs, today, weekStartsOn: settings?.weekStartsOn ?? DEFAULT_WEEK_START };
}

/** What would qualify immediately if the draft were activated now. */
export async function previewActivation(cycleId: string, today = todayLocal()): Promise<{ instance: T.AchievementInstance; evaluation: InstanceEvaluation }[]> {
  const ctx = await achievementEvalContext(today);
  const cycle = await db.achievementCycles.get(cycleId);
  const now = nowIso();
  const slots = slotInstances(cycleId, await db.achievementInstances.where('cycleId').equals(cycleId).toArray());
  return slots.filter((i): i is T.AchievementInstance => !!i).map((instance) => ({ instance, evaluation: evaluateInstance(instance, ctx, now, { month: cycle?.month }) }));
}

/** Why a draft cannot be activated today (null = it can). */
export function activationBlocker(c: T.AchievementCycle, cycles: T.AchievementCycle[], filled: number, today: string): string | null {
  if (c.status !== 'draft') return 'Only a draft cycle can be activated.';
  if (filled !== 10) return 'Fill all ten slots to activate.';
  if (!c.month) return 'Choose the month this cycle is for.';
  const now = monthOf(today);
  if (c.month > now) return 'This cycle is for a later month. It can be activated from the 1st of that month.';
  if (c.month < now) return 'That month has ended. Choose the current month or a later one.';
  if (cycles.some((x) => x.status === 'active')) return 'Another cycle is active. Complete or reset it first.';
  if (cycles.some((x) => x.id !== c.id && x.month === c.month && x.status === 'completed')) return 'A cycle for this month has already been completed. The next cycle starts next month.';
  return null;
}

/** Activate a draft: ten distinct achievements, the current month, no other active cycle. Sets each instance's baseline. */
export async function activateCycle(cycleId: string, today = todayLocal()) {
  await mutate(['achievementCycles', 'achievementInstances', 'achievementDefinitions'], async (w) => {
    const c = await draftCycle(cycleId);
    const all = await db.achievementCycles.toArray();
    const insts = await db.achievementInstances.where('cycleId').equals(cycleId).toArray();
    const slots = slotInstances(cycleId, insts);
    const filled = insts.length === 10 ? slots.filter(Boolean).length : -1;
    const blocker = activationBlocker(c, all, filled, today);
    if (blocker) throw new ValidationError(blocker);
    if (new Set(insts.map((i) => i.definitionId)).size !== insts.length) throw new ValidationError('Each achievement can appear only once in a cycle.');
    const now = nowIso();
    await w.put('achievementCycles', { ...c, status: 'active', activatedAt: now });
    for (const i of insts) {
      await w.put('achievementInstances', { ...i, status: 'pending', activatedAt: now });
      const d = await db.achievementDefinitions.get(i.definitionId);
      if (d) await w.put('achievementDefinitions', { ...d, lastUsedAt: now });
    }
  });
}

/**
 * An active cycle created before Revision 1.2 has no month; the user chooses it.
 * The current month keeps it active; a later month returns it to a draft, which
 * is allowed only while nothing in it has been earned or confirmed.
 */
export async function assignMonthToActive(cycleId: string, month: string, today = todayLocal()) {
  checkMonth(month);
  await mutate(['achievementCycles', 'achievementInstances', 'achievementProgress'], async (w) => {
    const c = await db.achievementCycles.get(cycleId);
    if (!c || c.status !== 'active' || c.month) throw new ValidationError('This cycle already has a month.');
    const now = monthOf(today);
    if (month < now) throw new ValidationError('Choose the current month or a later one.');
    if (month === now) { await w.put('achievementCycles', { ...c, month }); return; }
    const insts = await db.achievementInstances.where('cycleId').equals(cycleId).toArray();
    if (insts.some((i) => i.status === 'earned')) throw new ValidationError('Something in this cycle has been earned, so it cannot return to a draft.');
    if (await db.achievementProgress.where('instanceId').anyOf(insts.map((i) => i.id)).count()) throw new ValidationError('Something in this cycle has been confirmed, so it cannot return to a draft.');
    if ((await db.achievementCycles.toArray()).some((x) => x.status === 'draft')) throw new ValidationError('Another draft exists. Discard it first.');
    await w.put('achievementCycles', { ...c, status: 'draft', month, activatedAt: undefined });
    for (const i of insts) if (i.status === 'pending') await w.put('achievementInstances', { ...i, activatedAt: undefined });
  });
}

/** Replace an UNEARNED instance of the active cycle. The old one is kept (status 'replaced'). */
export async function replaceInstance(instanceId: string, definitionId: string) {
  await mutate(['achievementCycles', 'achievementInstances', 'achievementDefinitions'], async (w) => {
    const old = await db.achievementInstances.get(instanceId);
    if (!old) throw new ValidationError('Achievement not found.');
    const c = await db.achievementCycles.get(old.cycleId);
    if (!c || c.status !== 'active') throw new ValidationError('Only achievements in the active cycle can be replaced.');
    if (old.status !== 'pending') throw new ValidationError('Earned achievements cannot be replaced.');
    const d = await db.achievementDefinitions.get(definitionId);
    if (!d) throw new ValidationError('Achievement not found.');
    const el = eligibility(d, await db.achievementInstances.toArray(), c.id);
    if (el === 'in_cycle') throw new ValidationError(`"${d.name}" is already in this cycle.`);
    if (el === 'archived') throw new ValidationError('That achievement is archived. Unarchive it first.');
    if (el === 'one_time_earned') throw new ValidationError('That one-time achievement has already been earned.');
    const now = nowIso();
    const fresh = { ...newInstance(c.id, d, old.slot), activatedAt: now };
    await w.add('achievementInstances', fresh);
    await w.put('achievementInstances', { ...old, status: 'replaced', replacedAt: now, replacedById: fresh.id });
    await w.put('achievementDefinitions', { ...d, lastUsedAt: now });
  });
}

/** Reset an unfinished active cycle: no bonus; earned points and history stay. */
export async function resetCycle(cycleId: string) {
  await mutate(['achievementCycles', 'achievementInstances'], async (w) => {
    const c = await db.achievementCycles.get(cycleId);
    if (!c || c.status !== 'active') throw new ValidationError('Only the active cycle can be reset.');
    const now = nowIso();
    await w.put('achievementCycles', { ...c, status: 'reset', resetAt: now });
    for (const i of await db.achievementInstances.where('cycleId').equals(cycleId).toArray()) {
      if (i.status === 'pending') await w.put('achievementInstances', { ...i, status: 'void' });
    }
  });
}

export async function markCelebrated(cycleId: string) {
  await mutate(['achievementCycles'], async (w) => {
    const c = await db.achievementCycles.get(cycleId);
    if (c && !c.celebrated) await w.put('achievementCycles', { ...c, celebrated: true });
  });
}

// ---------------------------------------------------------------------------
// Manual confirmation
// ---------------------------------------------------------------------------

export async function confirmManual(instanceId: string, criterionId: string, confirmed: boolean) {
  await mutate(['achievementInstances', 'achievementCycles', 'achievementProgress'], async (w) => {
    const i = await db.achievementInstances.get(instanceId);
    if (!i) throw new ValidationError('Achievement not found.');
    const c = await db.achievementCycles.get(i.cycleId);
    if (!c || c.status !== 'active' || i.status !== 'pending') throw new ValidationError('Only unearned achievements in the active cycle can be confirmed.');
    if (!i.snapshot.criteria.some((x) => x.id === criterionId && x.kind === 'manual')) throw new ValidationError('Not a manual criterion.');
    const id = `${instanceId}:${criterionId}`;
    if (confirmed) {
      if (!(await db.achievementProgress.get(id))) await w.put('achievementProgress', { id, instanceId, criterionId, confirmedAt: nowIso() });
    } else if (await db.achievementProgress.get(id)) await w.delete('achievementProgress', id);
  });
}

// ---------------------------------------------------------------------------
// Awards (atomic, idempotent)
// ---------------------------------------------------------------------------

export const awardKey = (c: T.AchievementCycle, i: T.AchievementInstance) => (c.month ? `achievement:${i.definitionId}:${c.month}` : `achievement:${i.id}`);
export const bonusKey = (c: T.AchievementCycle) => (c.month ? `cycle-bonus:${c.month}` : `cycle-bonus:${c.id}`);

export interface EvaluationOutcome { earned: T.AchievementInstance[]; completedCycle: T.AchievementCycle | null; closed: T.AchievementCycle[] }

let running: Promise<EvaluationOutcome> | null = null;

/**
 * Close ended months, then evaluate the active cycle and award what is newly
 * earned. Safe to call any number of times: every award re-checks state inside
 * its own transaction, and dedupe keys make a second payment impossible.
 */
export function evaluateAchievements(today = todayLocal()): Promise<EvaluationOutcome> {
  if (running) return running.then(() => evaluateAchievements(today));
  running = doEvaluate(today).finally(() => { running = null; });
  return running;
}

async function evaluateCycle(cycle: T.AchievementCycle, today: string, out: EvaluationOutcome) {
  const ctx = await achievementEvalContext(today);
  const slots = slotInstances(cycle.id, await db.achievementInstances.where('cycleId').equals(cycle.id).toArray());
  for (const inst of slots) {
    if (!inst || inst.status !== 'pending' || !inst.activatedAt) continue;
    if (!evaluateInstance(inst, ctx, undefined, { month: cycle.month }).met) continue;
    const awarded = await awardInstance(inst.id, today);
    if (awarded) out.earned.push(awarded);
  }
  const done = await completeCycleIfDone(cycle.id);
  if (done) out.completedCycle = done;
}

async function doEvaluate(today: string): Promise<EvaluationOutcome> {
  const out: EvaluationOutcome = { earned: [], completedCycle: null, closed: [] };
  // 1. Month end: award what qualified inside the ended month, then close it.
  for (const c of (await db.achievementCycles.toArray()).filter((x) => x.status === 'active' && x.month && x.month < monthOf(today))) {
    await evaluateCycle(c, today, out);
    const closed = await closeIncomplete(c.id, today);
    if (closed) out.closed.push(closed);
  }
  // 2. The active cycle of the current month (or one without a month).
  const cycle = (await db.achievementCycles.toArray()).find((c) => c.status === 'active');
  if (cycle) await evaluateCycle(cycle, today, out);
  if (out.earned.length || out.completedCycle || out.closed.length) scheduleRecovery('Achievement progress');
  return out;
}

async function closeIncomplete(cycleId: string, today: string): Promise<T.AchievementCycle | null> {
  return mutate(['achievementCycles', 'achievementInstances'], async (w) => {
    const c = await db.achievementCycles.get(cycleId);
    if (!c || c.status !== 'active' || !c.month || c.month >= monthOf(today)) return null;
    const closed: T.AchievementCycle = { ...c, status: 'incomplete', closedAt: nowIso() };
    await w.put('achievementCycles', closed);
    for (const i of await db.achievementInstances.where('cycleId').equals(cycleId).toArray()) {
      if (i.status === 'pending') await w.put('achievementInstances', { ...i, status: 'void' });
    }
    return closed;
  });
}

async function awardInstance(instanceId: string, today: string): Promise<T.AchievementInstance | null> {
  return mutate(['achievementInstances', 'achievementCycles', 'ledger', 'projects', 'projectMilestones', 'goals', 'achievementProgress', 'achievementDefinitions', 'habits', 'habitLogs', 'settings'], async (w) => {
    const i = await db.achievementInstances.get(instanceId);
    const c = i ? await db.achievementCycles.get(i.cycleId) : undefined;
    if (!i || !c || c.status !== 'active' || i.status !== 'pending' || !i.activatedAt) return null;
    const [projects, milestones, goals, ledger, progress, habits, habitLogs, settings] = await Promise.all([
      db.projects.toArray(), db.projectMilestones.toArray(), db.goals.toArray(), db.ledger.toArray(), db.achievementProgress.toArray(),
      db.habits.toArray(), db.habitLogs.toArray(), db.settings.get('app'),
    ]);
    const ctx: EvalContext = { projects, milestones, goals, ledger, progress, habits, habitLogs, today, weekStartsOn: settings?.weekStartsOn ?? DEFAULT_WEEK_START };
    if (!evaluateInstance(i, ctx, undefined, { month: c.month }).met) return null;
    const now = nowIso();
    const key = awardKey(c, i);
    const existing = ledger.find((e) => e.dedupeKey === key);
    // A one-time achievement already held elsewhere is never paid again.
    const def = await db.achievementDefinitions.get(i.definitionId);
    const others = await db.achievementInstances.where('definitionId').equals(i.definitionId).toArray();
    const oneTimeHeld = def?.kind === 'one_time' && others.some((x) => x.id !== i.id && holdsAward(x));
    let awardEventId = existing?.id;
    const alreadyPaid = i.snapshot.reward > 0 && (!!existing || oneTimeHeld);
    if (!alreadyPaid && i.snapshot.reward > 0) {
      awardEventId = uid();
      await w.add('ledger', {
        id: awardEventId, date: today, createdAt: now, type: 'achievement_award', points: i.snapshot.reward,
        achievementInstanceId: i.id, cycleId: c.id, dedupeKey: key, note: i.snapshot.name,
      } satisfies T.PointLedgerEvent);
    }
    if (alreadyPaid) awardEventId = existing?.id;
    const earned: T.AchievementInstance = { ...i, status: 'earned', earnedAt: now, awardEventId, alreadyPaid: alreadyPaid || undefined, awardState: 'paid' };
    await w.put('achievementInstances', earned);
    return earned;
  });
}

async function completeCycleIfDone(cycleId: string): Promise<T.AchievementCycle | null> {
  return mutate(['achievementInstances', 'achievementCycles', 'ledger'], async (w) => {
    const c = await db.achievementCycles.get(cycleId);
    if (!c || c.status !== 'active') return null;
    const slots = slotInstances(cycleId, await db.achievementInstances.where('cycleId').equals(cycleId).toArray());
    if (slots.some((s) => !s || !holdsAward(s))) return null;
    const key = bonusKey(c);
    const existing = await db.ledger.where('dedupeKey').equals(key).first();
    let bonusEventId = existing?.id;
    const now = nowIso();
    if (!existing && c.bonus > 0) {
      bonusEventId = uid();
      await w.add('ledger', {
        id: bonusEventId, date: todayLocal(), createdAt: now, type: 'cycle_bonus', points: c.bonus, cycleId: c.id, dedupeKey: key,
        note: c.name?.trim() || (c.month ?? `Cycle ${c.sequence}`),
      } satisfies T.PointLedgerEvent);
    }
    // A bonus paid by another cycle of the same month is not this cycle's bonus.
    const done: T.AchievementCycle = { ...c, status: 'completed', completedAt: now, bonusEventId: existing && existing.cycleId !== c.id ? undefined : bonusEventId };
    await w.put('achievementCycles', done);
    return done;
  });
}

// ---------------------------------------------------------------------------
// Corrections: explicit review, linked reversal / reinstatement
// ---------------------------------------------------------------------------

export interface ReviewItem {
  kind: 'no_longer_qualifies' | 'qualifies_again';
  instance: T.AchievementInstance;
  cycle: T.AchievementCycle;
  /** Points this achievement's reversal or reinstatement would change (0 if it was never paid). */
  points: number;
  /** Cycle bonus that a reversal could also affect (completed cycles only). */
  bonus: number;
  signature: string;
}

const signatureOf = (ev: InstanceEvaluation) => ev.criteria.map((r) => `${r.criterion.id}:${r.done}/${r.total}:${r.met ? 1 : 0}`).join('|');
const paidPoints = (i: T.AchievementInstance) => (i.alreadyPaid || !i.awardEventId ? 0 : i.snapshot.reward);

/**
 * Earned achievements whose evidence no longer qualifies (e.g. a habit log was
 * corrected), and reversed ones that qualify again. Nothing is changed here:
 * the user decides each item.
 */
export function reviewItems(
  d: { achievementInstances: T.AchievementInstance[]; achievementCycles: T.AchievementCycle[] },
  ctx: EvalContext,
): ReviewItem[] {
  const out: ReviewItem[] = [];
  for (const i of d.achievementInstances) {
    if (i.status !== 'earned' || !i.activatedAt) continue;
    const c = d.achievementCycles.find((x) => x.id === i.cycleId);
    if (!c) continue;
    const ev = evaluateInstance(i, ctx, undefined, { month: c.month });
    const sig = signatureOf(ev);
    if (i.reviewKeptAt === sig) continue;
    const bonusHeld = c.status === 'completed' && c.bonusEventId && !c.bonusReversalEventId ? c.bonus : 0;
    if (i.awardState !== 'reversed' && !ev.met) out.push({ kind: 'no_longer_qualifies', instance: i, cycle: c, points: paidPoints(i), bonus: bonusHeld, signature: sig });
    if (i.awardState === 'reversed' && ev.met) out.push({ kind: 'qualifies_again', instance: i, cycle: c, points: paidPoints(i), bonus: 0, signature: sig });
  }
  return out;
}

async function nextKey(prefix: string) {
  const n = await db.ledger.filter((e) => !!e.dedupeKey?.startsWith(prefix)).count();
  return `${prefix}${n + 1}`;
}

/**
 * Reverse an earned achievement after the user's explicit confirmation: a
 * correction linked to the original award (which stays in the ledger). With
 * `includeBonus`, the cycle bonus is reversed too. Refused if the available
 * balance would become negative unless `allowNegative` is confirmed.
 */
export async function reverseAward(instanceId: string, opts: { includeBonus: boolean; allowNegative?: boolean }, today = todayLocal()) {
  await mutate(['achievementInstances', 'achievementCycles', 'ledger'], async (w) => {
    const i = await db.achievementInstances.get(instanceId);
    if (!i || i.status !== 'earned' || i.awardState === 'reversed') throw new ValidationError('This achievement has no award to reverse.');
    const c = (await db.achievementCycles.get(i.cycleId))!;
    const own = paidPoints(i);
    const bonus = opts.includeBonus && c.status === 'completed' && c.bonusEventId && !c.bonusReversalEventId ? c.bonus : 0;
    const amount = own + bonus;
    if (amount > 0 && pointBalances(await db.ledger.toArray()).available - amount < 0 && !opts.allowNegative) {
      throw new ValidationError(`Reversing ${amount} points would make your available balance negative. Confirm again to record it anyway.`);
    }
    const now = nowIso();
    const reversalIds = [...(i.reversalEventIds ?? [])];
    if (own > 0) {
      const id = uid();
      await w.add('ledger', {
        id, date: today, createdAt: now, type: 'correction', points: -own, correctsEventId: i.awardEventId,
        achievementInstanceId: i.id, cycleId: c.id, dedupeKey: await nextKey(`reversal:${i.id}:`), note: `Award reversed after review: ${i.snapshot.name}`,
      } satisfies T.PointLedgerEvent);
      reversalIds.push(id);
    }
    await w.put('achievementInstances', { ...i, awardState: 'reversed', reversalEventIds: reversalIds, reviewKeptAt: undefined });
    if (bonus > 0) {
      const id = uid();
      await w.add('ledger', {
        id, date: today, createdAt: now, type: 'correction', points: -bonus, correctsEventId: c.bonusEventId, cycleId: c.id,
        dedupeKey: await nextKey(`reversal:cycle:${c.id}:`), note: 'Cycle bonus reversed after review',
      } satisfies T.PointLedgerEvent);
      await w.put('achievementCycles', { ...c, bonusReversalEventId: id });
    }
  });
}

/** Reinstate a reversed award (explicit) as a correction linked to the original award. Never a new award. */
export async function reinstateAward(instanceId: string, today = todayLocal()) {
  await mutate(['achievementInstances', 'ledger'], async (w) => {
    const i = await db.achievementInstances.get(instanceId);
    if (!i || i.status !== 'earned' || i.awardState !== 'reversed') throw new ValidationError('This award is not reversed.');
    const ids = [...(i.reinstatementEventIds ?? [])];
    const own = paidPoints(i);
    if (own > 0) {
      const id = uid();
      await w.add('ledger', {
        id, date: today, createdAt: nowIso(), type: 'correction', points: own, correctsEventId: i.awardEventId,
        achievementInstanceId: i.id, cycleId: i.cycleId, dedupeKey: await nextKey(`reinstatement:${i.id}:`), note: `Award reinstated after review: ${i.snapshot.name}`,
      } satisfies T.PointLedgerEvent);
      ids.push(id);
    }
    await w.put('achievementInstances', { ...i, awardState: 'reinstated', reinstatementEventIds: ids, reviewKeptAt: undefined });
  });
}

/** Keep the award as it is; the item reappears only if the evidence changes again. */
export async function keepAward(instanceId: string, signature: string) {
  await mutate(['achievementInstances'], async (w) => {
    const i = await db.achievementInstances.get(instanceId);
    if (i) await w.put('achievementInstances', { ...i, reviewKeptAt: signature });
  });
}
