import { db } from '../db/db';
import { mutate, nowIso, uid, ValidationError, type Writer } from '../db/repo';
import { isISODate } from '../domain/dates';
import { DEFAULT_THRESHOLDS, splitPoints } from '../domain/points';
import { scheduleRecovery } from './recovery';
import type * as T from '../domain/types';

/**
 * THE GRIMOIRE services. One-time awards carry a unique `dedupeKey`
 * (`milestone:<id>`, `threshold:<id>`, `bonus:<projectId>`), enforced by a unique
 * index locally and on the sync server, so they can be awarded exactly once —
 * even if a milestone is reopened, or two devices complete it while offline.
 */

const isPosInt = (n: number) => Number.isInteger(n) && n > 0;

export async function addRoutinePoints(p: { date: T.ISODate; endDate?: T.ISODate; points: number; note?: string }) {
  if (!isPosInt(p.points)) throw new ValidationError('Enter a positive whole number of points.');
  if (!isISODate(p.date) || (p.endDate && !isISODate(p.endDate))) throw new ValidationError('Choose valid dates.');
  if (p.endDate && p.endDate < p.date) throw new ValidationError('End date must be on or after the start date.');
  return mutate(['routineEntries', 'ledger'], async (w) => {
    const entry: T.RoutinePointEntry = { id: uid(), date: p.date, endDate: p.endDate || undefined, points: p.points, note: p.note?.trim() || undefined, createdAt: nowIso() };
    await w.add('routineEntries', entry);
    await w.add('ledger', {
      id: uid(), date: p.endDate || p.date, createdAt: nowIso(), type: 'routine_award', points: p.points,
      routineEntryId: entry.id, dedupeKey: `routine:${entry.id}`, note: p.note?.trim() || undefined,
    } satisfies T.PointLedgerEvent);
    return entry;
  });
}

export async function addCorrection(points: number, note: string, date: T.ISODate, correctsEventId?: string) {
  if (!Number.isInteger(points) || points === 0) throw new ValidationError('Enter a non-zero whole number (negative to deduct).');
  if (!note.trim()) throw new ValidationError('Explain the correction so the adjustment history is clear.');
  await mutate(['ledger'], (w) =>
    w.add('ledger', { id: uid(), date, createdAt: nowIso(), type: 'correction', points, note: note.trim(), correctsEventId } satisfies T.PointLedgerEvent)
  );
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export function newProject(): T.Project {
  return {
    id: uid(), name: '', method: 'milestone', suggestedPoints: 0, pointValue: 0, completionBonus: 0, progressPercent: 0,
    status: 'not_started', createdAt: nowIso(),
  };
}

export async function saveProject(p: T.Project, milestones: T.ProjectMilestone[]) {
  if (!p.name.trim()) throw new ValidationError('Project name is required.');
  if (!Number.isInteger(p.completionBonus) || p.completionBonus < 0) throw new ValidationError('Completion bonus must be zero or more.');
  for (const m of milestones) {
    if (!Number.isInteger(m.points) || m.points < 0) throw new ValidationError('Milestone points must be whole numbers.');
    if (m.kind === 'threshold' && (!m.thresholdPercent || m.thresholdPercent <= 0 || m.thresholdPercent > 100)) throw new ValidationError('Thresholds must be between 1% and 100%.');
  }
  const pcts = milestones.filter((m) => m.kind === 'threshold').map((m) => m.thresholdPercent);
  if (new Set(pcts).size !== pcts.length) throw new ValidationError('Each percentage threshold must be unique.');
  await mutate(['projects', 'projectMilestones', 'ledger'], async (w) => {
    const prev = await db.projects.get(p.id);
    if (prev?.status === 'completed' && p.status !== 'completed') {
      // Reopening keeps the awarded bonus on record; it cannot be earned again.
    }
    await w.put('projects', {
      ...p,
      completedAt: p.status === 'completed' ? (prev?.status === 'completed' ? prev.completedAt ?? p.completedAt : nowIso()) : p.completedAt,
    });
    const existing = await db.projectMilestones.where('projectId').equals(p.id).toArray();
    const keep = new Set(milestones.map((m) => m.id));
    for (const e of existing) {
      if (keep.has(e.id)) continue;
      const awarded = await db.ledger.where('dedupeKey').anyOf(`milestone:${e.id}`, `threshold:${e.id}`).count();
      if (awarded) throw new ValidationError(`"${e.name}" has already awarded points and cannot be removed. Use a point correction instead if needed.`);
      await w.delete('projectMilestones', e.id);
    }
    for (const m of milestones) {
      const before = existing.find((e) => e.id === m.id);
      const completedAt = m.completed ? (before?.completed ? before.completedAt ?? m.completedAt : m.completedAt ?? nowIso()) : undefined;
      await w.put('projectMilestones', { ...m, projectId: p.id, completedAt });
    }
    if (p.method === 'percentage') await awardThresholds(w, p);
    if (p.status === 'completed') await awardBonus(w, p, p.completedDate ?? new Date().toISOString().slice(0, 10));
  });
}

export function defaultThresholds(projectId: string, total: number): T.ProjectMilestone[] {
  const pts = splitPoints(total, DEFAULT_THRESHOLDS.length);
  return DEFAULT_THRESHOLDS.map((pct, i) => ({
    id: uid(), projectId, name: `${pct}% complete`, kind: 'threshold', thresholdPercent: pct, points: pts[i], order: i, completed: false,
  }));
}

async function awardOnce(w: Writer, e: Omit<T.PointLedgerEvent, 'id' | 'createdAt'>): Promise<boolean> {
  if (e.points <= 0) return false;
  if (await db.ledger.where('dedupeKey').equals(e.dedupeKey!).count()) return false;
  await w.add('ledger', { ...e, id: uid(), createdAt: nowIso() });
  return true;
}

async function awardBonus(w: Writer, p: T.Project, date: T.ISODate) {
  return awardOnce(w, { date, type: 'project_bonus', points: p.completionBonus, projectId: p.id, dedupeKey: `bonus:${p.id}`, note: `Completed: ${p.name}` });
}

async function awardThresholds(w: Writer, p: T.Project) {
  const today = new Date().toISOString().slice(0, 10);
  const ms = await db.projectMilestones.where('projectId').equals(p.id).toArray();
  for (const m of ms.filter((x) => x.kind === 'threshold')) {
    const reached = p.progressPercent >= (m.thresholdPercent ?? 101);
    if (reached && !m.completed) {
      await w.put('projectMilestones', { ...m, completed: true, completedDate: today, completedAt: nowIso() });
      await awardOnce(w, { date: today, type: 'threshold_award', points: m.points, projectId: p.id, milestoneId: m.id, dedupeKey: `threshold:${m.id}`, note: `${p.name}: ${m.thresholdPercent}%` });
    } else if (!reached && m.completed) {
      // Progress moved back: the threshold reopens, but its award is never repeated.
      await w.put('projectMilestones', { ...m, completed: false, completedDate: undefined, completedAt: undefined });
    }
  }
}

export async function setProjectProgress(projectId: string, percent: number) {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new ValidationError('Progress must be 0–100%.');
  await mutate(['projects', 'projectMilestones', 'ledger'], async (w) => {
    const p = await db.projects.get(projectId);
    if (!p) throw new ValidationError('Project not found.');
    const next = { ...p, progressPercent: Math.round(percent), status: p.status === 'not_started' && percent > 0 ? 'active' as const : p.status };
    await w.put('projects', next);
    await awardThresholds(w, next);
  });
}

export async function setMilestoneCompleted(milestoneId: string, completed: boolean, date: T.ISODate) {
  return mutate(['projects', 'projectMilestones', 'ledger'], async (w) => {
    const m = await db.projectMilestones.get(milestoneId);
    if (!m) throw new ValidationError('Milestone not found.');
    const p = await db.projects.get(m.projectId);
    await w.put('projectMilestones', {
      ...m, completed, completedDate: completed ? date : undefined,
      completedAt: completed ? (m.completed ? m.completedAt : nowIso()) : undefined,
    });
    let awarded = false;
    if (completed) {
      awarded = await awardOnce(w, { date, type: 'milestone_award', points: m.points, projectId: m.projectId, milestoneId: m.id, dedupeKey: `milestone:${m.id}`, note: `${p?.name ?? 'Project'}: ${m.name}` });
      if (p && p.status === 'not_started') await w.put('projects', { ...p, status: 'active' });
    }
    return { awarded };
  });
}

export async function setProjectStatus(projectId: string, status: T.ProjectStatus, date: T.ISODate) {
  const r = await mutate(['projects', 'ledger', 'achievements'], async (w) => {
    const p = await db.projects.get(projectId);
    if (!p) throw new ValidationError('Project not found.');
    const next = {
      ...p, status, completedDate: status === 'completed' ? date : p.completedDate,
      completedAt: status === 'completed' ? (p.status === 'completed' ? p.completedAt : nowIso()) : p.completedAt,
    };
    await w.put('projects', next);
    const bonus = status === 'completed' ? await awardBonus(w, next, date) : false;
    return { bonus };
  });
  if (status === 'completed') scheduleRecovery('Project completed');
  return r;
}

export async function deleteProject(projectId: string) {
  const awarded = await db.ledger.where('projectId').equals(projectId).count();
  if (awarded) throw new ValidationError('This project has earned points, so it is kept for the ledger. Put it on hold instead.');
  await mutate(['projects', 'projectMilestones'], async (w) => {
    for (const m of await db.projectMilestones.where('projectId').equals(projectId).toArray()) await w.delete('projectMilestones', m.id);
    await w.delete('projects', projectId);
  });
}

// ---------------------------------------------------------------------------
// Achievements (never award points automatically)
// ---------------------------------------------------------------------------

export async function saveAchievement(a: T.Achievement) {
  if (!a.name.trim()) throw new ValidationError('Achievement name is required.');
  await mutate(['achievements'], (w) => w.put('achievements', a));
}
export async function deleteAchievement(id: string) {
  await mutate(['achievements'], (w) => w.delete('achievements', id));
}
