import { SYNCED_TABLES } from '../db/db';
import { pointBalances } from '../domain/points';
import type { BackupFile } from './backup';

/**
 * Data reconciliation summary: record counts, balances, points and
 * relationships, computed from a backup (or a live export). Used to verify
 * that a backup restores exactly and that migrations preserve everything.
 */
export interface Reconciliation {
  counts: Record<string, number>;
  accountBalances: Record<string, number>;
  fundBalances: Record<string, number>;
  points: { earned: number; available: number; reserved: number; spent: number };
  activeReservations: number;
  reservedPointsFromReservations: number;
  snapshots: number;
  imageBytes: number;
  brokenLinks: string[];
  /** Id of the active achievement cycle, if any. */
  activeCycle: string | null;
  /** Number of achievement award and cycle bonus events. */
  awardEvents: number;
}

export function reconcile(b: Pick<BackupFile, 'tables'>): Reconciliation {
  const t = b.tables as Record<string, any[]>;
  const rows = (name: string) => t[name] ?? [];
  const counts: Record<string, number> = {};
  for (const name of SYNCED_TABLES) counts[name] = rows(name).length;
  const accountBalances = Object.fromEntries(rows('accounts').map((a) => [a.id, a.balance]));
  const fundBalances = Object.fromEntries(rows('funds').map((f) => [f.id, f.balance]));
  const p = pointBalances(rows('ledger'));
  const active = rows('reservations').filter((r) => r.status === 'active');

  // Relationship checks: every reference points at an existing record.
  const ids = (name: string) => new Set(rows(name).map((r) => r.id));
  const accounts = ids('accounts'), rewards = ids('rewards'), projects = ids('projects'), goals = ids('goals');
  const allocations = ids('allocations'), images = ids('images'), categories = ids('categories'), reviews = ids('reviews');
  const broken: string[] = [];
  const need = (ok: boolean, msg: string) => { if (!ok) broken.push(msg); };
  for (const f of rows('funds')) need(accounts.has(f.accountId), `fund ${f.id} → account ${f.accountId}`);
  for (const r of rows('reservations')) {
    need(rewards.has(r.rewardId), `reservation ${r.id} → reward ${r.rewardId}`);
    need(allocations.has(r.allocationId), `reservation ${r.id} → allocation ${r.allocationId}`);
  }
  for (const m of rows('projectMilestones')) need(projects.has(m.projectId), `milestone ${m.id} → project ${m.projectId}`);
  for (const r of rows('rewards')) {
    if (r.imageId) need(images.has(r.imageId), `reward ${r.id} → image ${r.imageId}`);
    if (r.categoryId) need(categories.has(r.categoryId), `reward ${r.id} → category ${r.categoryId}`);
  }
  for (const s of rows('snapshots')) need(reviews.has(s.reviewId), `snapshot ${s.id} → review ${s.reviewId}`);
  for (const d of rows('goalDependencies')) need(goals.has(d.goalId) && goals.has(d.dependsOnGoalId), `goal dependency ${d.id}`);
  // Revision 1.1 records
  const subs = ids('subcategories'), defs = ids('achievementDefinitions'), cycles = ids('achievementCycles'), insts = ids('achievementInstances');
  for (const r of rows('rewards')) if (r.subcategoryId) need(subs.has(r.subcategoryId), `reward ${r.id} → subcategory ${r.subcategoryId}`);
  for (const i of rows('achievementInstances')) {
    need(cycles.has(i.cycleId), `achievement ${i.id} → cycle ${i.cycleId}`);
    need(defs.has(i.definitionId), `achievement ${i.id} → definition ${i.definitionId}`);
  }
  for (const p2 of rows('achievementProgress')) need(insts.has(p2.instanceId), `achievement progress ${p2.id} → ${p2.instanceId}`);
  for (const e of rows('ledger')) if (e.achievementInstanceId) need(insts.has(e.achievementInstanceId), `ledger ${e.id} → achievement ${e.achievementInstanceId}`);
  const activeCycles = rows('achievementCycles').filter((c) => c.status === 'active').length;
  need(activeCycles <= 1, `${activeCycles} active achievement cycles`);
  // Revision 1.2 records
  const habits = ids('habits'), achCats = ids('achievementCategories');
  for (const l of rows('habitLogs')) need(habits.has(l.habitId), `habit entry ${l.id} → habit ${l.habitId}`);
  for (const d of rows('achievementDefinitions')) {
    if (d.categoryId) need(achCats.has(d.categoryId), `achievement definition ${d.id} → subcategory ${d.categoryId}`);
    if (d.imageId) need(images.has(d.imageId), `achievement definition ${d.id} → badge ${d.imageId}`);
    for (const c of d.criteria ?? []) for (const h of c.habitIds ?? []) need(habits.has(h), `achievement definition ${d.id} → habit ${h}`);
  }
  const ledgerIds = new Set(rows('ledger').map((e) => e.id));
  for (const i of rows('achievementInstances')) {
    if (i.awardEventId) need(ledgerIds.has(i.awardEventId), `achievement ${i.id} → award ${i.awardEventId}`);
    for (const r of [...(i.reversalEventIds ?? []), ...(i.reinstatementEventIds ?? [])]) need(ledgerIds.has(r), `achievement ${i.id} → correction ${r}`);
  }
  for (const c of rows('achievementCycles')) if (c.bonusEventId) need(ledgerIds.has(c.bonusEventId), `cycle ${c.id} → bonus ${c.bonusEventId}`);

  return {
    counts,
    accountBalances,
    fundBalances,
    points: { earned: p.earned, available: p.available, reserved: p.reserved, spent: p.spent },
    activeReservations: active.length,
    reservedPointsFromReservations: active.reduce((s, r) => s + r.points, 0),
    snapshots: rows('snapshots').length,
    imageBytes: rows('images').reduce((s, i) => s + (i.dataUrl?.length ?? 0), 0),
    brokenLinks: broken,
    activeCycle: rows('achievementCycles').find((c) => c.status === 'active')?.id ?? null,
    awardEvents: rows('ledger').filter((e) => e.type === 'achievement_award' || e.type === 'cycle_bonus').length,
  };
}
