import { db } from '../db/db';
import { mutate, nowIso, uid, ValidationError } from '../db/repo';
import {
  evaluateInstance, slotInstances, snapshotOf, validateCriterion, type EvalContext, type InstanceEvaluation,
} from '../domain/achievements';
import { todayLocal } from '../domain/dates';
import { DEFAULT_CYCLE_BONUS } from './defaults';
import { scheduleRecovery } from './recovery';
import type * as T from '../domain/types';

/**
 * ACHIEVEMENTS & CYCLES (Revision 1.1).
 *
 * Duplicate prevention:
 * - An individual award is a ledger event with dedupeKey `achievement:<instanceId>`;
 *   a cycle bonus uses `cycle-bonus:<cycleId>`. Both keys are unique locally and
 *   on the sync server, so refreshes, reopening and two devices can never award twice.
 * - Each award is written in ONE transaction that re-reads the instance / cycle
 *   and changes its state together with the ledger event.
 * - Only one cycle may be active (checked here and by the server's unique index).
 * Definitions are templates; instances hold an immutable snapshot, so editing a
 * definition never changes history.
 */

const ACH_TABLES = ['achievementDefinitions', 'achievementCycles', 'achievementInstances', 'achievementProgress', 'ledger', 'settings', 'images'] as const;

// ---------------------------------------------------------------------------
// Definitions (the library)
// ---------------------------------------------------------------------------

export function newDefinition(): T.AchievementDefinition {
  return { id: uid(), name: '', criteria: [{ id: uid(), kind: 'manual', label: '' }], logic: 'all', reward: 0, createdAt: nowIso() };
}

export function validateDefinition(d: T.AchievementDefinition) {
  if (!d.name.trim()) throw new ValidationError('Achievement name is required.');
  if (!d.criteria.length) throw new ValidationError('Add at least one criterion.');
  for (const c of d.criteria) { const e = validateCriterion(c); if (e) throw new ValidationError(e); }
  if (new Set(d.criteria.map((c) => c.id)).size !== d.criteria.length) throw new ValidationError('Criterion ids must be unique.');
  if (d.logic !== 'all' && d.logic !== 'any') throw new ValidationError('Choose ALL or ANY.');
  if (!Number.isInteger(d.reward) || d.reward < 0) throw new ValidationError('Reward must be a whole number of points (0 for none).');
}

/**
 * Save a definition. Existing instances keep their snapshot unless
 * `applyToUnearned` is set, which refreshes the snapshot of UNEARNED instances in
 * draft and active cycles (their activation baseline and confirmations stay).
 * Earned and historical instances are never changed.
 */
export async function saveDefinition(d: T.AchievementDefinition, applyToUnearned = false) {
  const def = { ...d, name: d.name.trim(), description: d.description?.trim() || undefined };
  validateDefinition(def);
  await mutate([...ACH_TABLES], async (w) => {
    await w.put('achievementDefinitions', def);
    if (!applyToUnearned) return;
    const cycles = new Map((await db.achievementCycles.toArray()).map((c) => [c.id, c]));
    for (const inst of await db.achievementInstances.where('definitionId').equals(def.id).toArray()) {
      const st = cycles.get(inst.cycleId)?.status;
      if (inst.status === 'pending' && (st === 'draft' || st === 'active')) await w.put('achievementInstances', { ...inst, snapshot: snapshotOf(def) });
    }
  });
}

export async function duplicateDefinition(id: string): Promise<T.AchievementDefinition> {
  const d = await db.achievementDefinitions.get(id);
  if (!d) throw new ValidationError('Achievement not found.');
  const copy: T.AchievementDefinition = {
    ...structuredClone(d), id: uid(), name: `${d.name} (copy)`, createdAt: nowIso(),
    legacyAchievementId: undefined, legacyDate: undefined, legacyProjectId: undefined, archived: false,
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

export async function restoreDefinition(id: string) {
  await mutate(['achievementDefinitions'], async (w) => {
    const d = await db.achievementDefinitions.get(id);
    if (d) await w.put('achievementDefinitions', { ...d, archived: false });
  });
}

export async function storeBadge(dataUrl: string, mime: string): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) throw new ValidationError('Badges must be PNG, JPEG or WebP images.');
  const id = uid();
  await mutate(['images'], (w) => w.put('images', { id, dataUrl, mime, createdAt: nowIso() }));
  return id;
}

// ---------------------------------------------------------------------------
// Cycles
// ---------------------------------------------------------------------------

/** Creates a draft cycle (or returns the existing draft), optionally pre-filled with definitions by slot. */
export async function createDraftCycle(prefill: (string | undefined)[] = [], name?: string): Promise<T.AchievementCycle> {
  return mutate([...ACH_TABLES], async (w) => {
    const cycles = await db.achievementCycles.toArray();
    const existing = cycles.find((c) => c.status === 'draft');
    if (existing) throw new ValidationError('A draft cycle already exists. Finish or discard it first.');
    const settings = await db.settings.get('app');
    const cycle: T.AchievementCycle = {
      id: uid(), name: name?.trim() || undefined, sequence: cycles.reduce((m, c) => Math.max(m, c.sequence), 0) + 1, status: 'draft',
      bonus: settings?.defaultCycleBonus ?? DEFAULT_CYCLE_BONUS, createdAt: nowIso(),
    };
    await w.add('achievementCycles', cycle);
    for (let slot = 0; slot < 10; slot++) {
      const defId = prefill[slot];
      if (!defId) continue;
      const d = await db.achievementDefinitions.get(defId);
      if (!d) continue;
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

export async function updateDraft(cycleId: string, patch: { name?: string; bonus?: number }) {
  if (patch.bonus !== undefined && (!Number.isInteger(patch.bonus) || patch.bonus < 0)) throw new ValidationError('Bonus must be a whole number of points, 0 or more.');
  await mutate(['achievementCycles'], async (w) => {
    const c = await draftCycle(cycleId);
    await w.put('achievementCycles', { ...c, ...(patch.name !== undefined ? { name: patch.name.trim() || undefined } : {}), ...(patch.bonus !== undefined ? { bonus: patch.bonus } : {}) });
  });
}

/** Put a definition in a draft slot (or clear the slot). Draft instances are not history and may be removed. */
export async function setDraftSlot(cycleId: string, slot: number, definitionId: string | null) {
  if (!Number.isInteger(slot) || slot < 0 || slot > 9) throw new ValidationError('Invalid slot.');
  await mutate(['achievementCycles', 'achievementInstances', 'achievementDefinitions'], async (w) => {
    await draftCycle(cycleId);
    for (const i of await db.achievementInstances.where('cycleId').equals(cycleId).toArray()) if (i.slot === slot) await w.delete('achievementInstances', i.id);
    if (!definitionId) return;
    const d = await db.achievementDefinitions.get(definitionId);
    if (!d) throw new ValidationError('Achievement not found.');
    await w.add('achievementInstances', newInstance(cycleId, d, slot));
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
      const next = c.kind === 'projects' ? { ...c, projectIds: ids } : c.kind === 'milestones' ? { ...c, milestoneIds: ids } : c.kind === 'goals' ? { ...c, goalIds: ids } : c;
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

async function evalContext(): Promise<EvalContext> {
  const [projects, milestones, goals, ledger, progress] = await Promise.all([
    db.projects.toArray(), db.projectMilestones.toArray(), db.goals.toArray(), db.ledger.toArray(), db.achievementProgress.toArray(),
  ]);
  return { projects, milestones, goals, ledger, progress };
}

/** What would qualify immediately if the draft were activated now. */
export async function previewActivation(cycleId: string): Promise<{ instance: T.AchievementInstance; evaluation: InstanceEvaluation }[]> {
  const ctx = await evalContext();
  const now = nowIso();
  const slots = slotInstances(cycleId, await db.achievementInstances.where('cycleId').equals(cycleId).toArray());
  return slots.filter((i): i is T.AchievementInstance => !!i).map((instance) => ({ instance, evaluation: evaluateInstance(instance, ctx, now) }));
}

/** Activate a draft: exactly ten filled slots, and no other active cycle. Sets every instance's fresh baseline. */
export async function activateCycle(cycleId: string) {
  await mutate(['achievementCycles', 'achievementInstances'], async (w) => {
    const c = await draftCycle(cycleId);
    const all = await db.achievementCycles.toArray();
    if (all.some((x) => x.status === 'active')) throw new ValidationError('Another cycle is already active. Complete or reset it first.');
    const insts = await db.achievementInstances.where('cycleId').equals(cycleId).toArray();
    const slots = slotInstances(cycleId, insts);
    if (slots.some((s) => !s) || insts.length !== 10) throw new ValidationError('Fill all ten slots before activating.');
    const now = nowIso();
    await w.put('achievementCycles', { ...c, status: 'active', activatedAt: now });
    for (const i of insts) await w.put('achievementInstances', { ...i, status: 'pending', activatedAt: now });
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
    const now = nowIso();
    const fresh = { ...newInstance(c.id, d, old.slot), activatedAt: now };
    await w.add('achievementInstances', fresh);
    await w.put('achievementInstances', { ...old, status: 'replaced', replacedAt: now, replacedById: fresh.id });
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

export interface EvaluationOutcome { earned: T.AchievementInstance[]; completedCycle: T.AchievementCycle | null }

let running: Promise<EvaluationOutcome> | null = null;

/**
 * Evaluate the active cycle and award what is newly earned. Safe to call any
 * number of times: every award re-checks state inside its own transaction.
 * Called after the user's own changes (never by a restore or a sync download).
 */
export function evaluateAchievements(): Promise<EvaluationOutcome> {
  if (running) return running.then(() => evaluateAchievements());
  running = doEvaluate().finally(() => { running = null; });
  return running;
}

async function doEvaluate(): Promise<EvaluationOutcome> {
  const out: EvaluationOutcome = { earned: [], completedCycle: null };
  const cycle = (await db.achievementCycles.toArray()).find((c) => c.status === 'active');
  if (!cycle) return out;
  const ctx = await evalContext();
  const slots = slotInstances(cycle.id, await db.achievementInstances.where('cycleId').equals(cycle.id).toArray());
  for (const inst of slots) {
    if (!inst || inst.status !== 'pending' || !inst.activatedAt) continue;
    if (!evaluateInstance(inst, ctx).met) continue;
    const awarded = await awardInstance(inst.id);
    if (awarded) out.earned.push(awarded);
  }
  out.completedCycle = await completeCycleIfDone(cycle.id);
  if (out.earned.length || out.completedCycle) scheduleRecovery('Achievement earned');
  return out;
}

async function awardInstance(instanceId: string): Promise<T.AchievementInstance | null> {
  return mutate(['achievementInstances', 'achievementCycles', 'ledger', 'projects', 'projectMilestones', 'goals', 'achievementProgress'], async (w) => {
    const i = await db.achievementInstances.get(instanceId);
    const c = i ? await db.achievementCycles.get(i.cycleId) : undefined;
    if (!i || !c || c.status !== 'active' || i.status !== 'pending' || !i.activatedAt) return null;
    const [projects, milestones, goals, ledger, progress] = await Promise.all([
      db.projects.toArray(), db.projectMilestones.toArray(), db.goals.toArray(), db.ledger.toArray(), db.achievementProgress.toArray(),
    ]);
    if (!evaluateInstance(i, { projects, milestones, goals, ledger, progress }).met) return null;
    const now = nowIso();
    const key = `achievement:${i.id}`;
    let awardEventId: string | undefined = ledger.find((e) => e.dedupeKey === key)?.id;
    if (!awardEventId && i.snapshot.reward > 0) {
      awardEventId = uid();
      await w.add('ledger', {
        id: awardEventId, date: todayLocal(), createdAt: now, type: 'achievement_award', points: i.snapshot.reward,
        achievementInstanceId: i.id, cycleId: c.id, dedupeKey: key, note: i.snapshot.name,
      } satisfies T.PointLedgerEvent);
    }
    const earned = { ...i, status: 'earned' as const, earnedAt: now, awardEventId };
    await w.put('achievementInstances', earned);
    return earned;
  });
}

async function completeCycleIfDone(cycleId: string): Promise<T.AchievementCycle | null> {
  return mutate(['achievementInstances', 'achievementCycles', 'ledger'], async (w) => {
    const c = await db.achievementCycles.get(cycleId);
    if (!c || c.status !== 'active') return null;
    const slots = slotInstances(cycleId, await db.achievementInstances.where('cycleId').equals(cycleId).toArray());
    if (slots.some((s) => s?.status !== 'earned')) return null;
    const key = `cycle-bonus:${c.id}`;
    let bonusEventId = (await db.ledger.where('dedupeKey').equals(key).first())?.id;
    const now = nowIso();
    if (!bonusEventId && c.bonus > 0) {
      bonusEventId = uid();
      await w.add('ledger', {
        id: bonusEventId, date: todayLocal(), createdAt: now, type: 'cycle_bonus', points: c.bonus, cycleId: c.id, dedupeKey: key,
        note: c.name?.trim() || `Cycle ${c.sequence}`,
      } satisfies T.PointLedgerEvent);
    }
    const done: T.AchievementCycle = { ...c, status: 'completed', completedAt: now, bonusEventId };
    await w.put('achievementCycles', done);
    return done;
  });
}
