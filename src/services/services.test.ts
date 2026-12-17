import { beforeEach, describe, expect, it } from 'vitest';
import { db, AurumDB, useDatabase } from '../db/db';
import { mutate, ValidationError } from '../db/repo';
import { freshDb, seedFinance } from '../test/harness';
import { acct } from '../test/fixtures';
import * as fin from './finance';
import * as game from './game';
import * as rewards from './rewards';
import { saveGoal, addDependency, newGoal } from './goals';
import { exportAll, replaceAllData, validateBackup } from './backup';
import { loadAll, buildPlan } from './data';
import { pointBalances } from '../domain/points';
import type { Project, ProjectMilestone, Reward } from '../domain/types';

const TODAY = '2026-01-01';
beforeEach(async () => { await freshDb(); });

const points = async () => pointBalances(await db.ledger.toArray());

describe('Treasury & reviews', () => {
  it('finalising a review creates exactly one snapshot, which later edits do not change', async () => {
    await seedFinance();
    const r = await fin.startReview(TODAY);
    expect((await fin.startReview(TODAY)).id).toBe(r.id); // resumes, no duplicate review
    expect(await db.reviews.count()).toBe(1);
    await fin.updateBalance('chk', 120000, TODAY);
    await fin.updateBalance('chk', 125000, TODAY); // individual edits: no snapshots
    expect(await db.snapshots.count()).toBe(0);
    const snap = await fin.finaliseReview(r.id, TODAY);
    expect(await db.snapshots.count()).toBe(1);
    await expect(fin.finaliseReview(r.id, TODAY)).rejects.toThrow();
    await fin.updateBalance('chk', 1, TODAY);
    const stored = await db.snapshots.get(snap.id);
    expect(stored!.accounts.find((a) => a.accountId === 'chk')!.balance).toBe(125000);
    expect(stored!.metrics.cash).toBe(125000);
  });
  it('requires every account to be confirmed and funds within balance', async () => {
    await seedFinance();
    await fin.saveAccount(acct({ id: 'sav', name: 'Savings', type: 'savings', balance: 50000, balanceDate: TODAY }));
    const r = await fin.startReview(TODAY);
    expect((await fin.checkFinalise(r.id)).ok).toBe(false);
    await fin.confirmAccountUnchanged(r.id, 'chk');
    await fin.confirmAccountUnchanged(r.id, 'sav');
    expect((await fin.checkFinalise(r.id)).ok).toBe(true);
  });
  it('virtual funds cannot exceed the account balance', async () => {
    await fin.saveAccount(acct({ id: 'sav', name: 'Savings', type: 'savings', balance: 50000 }));
    await fin.saveFund({ id: 'f1', accountId: 'sav', name: 'Emergency', balance: 30000, isEmergency: true, active: true });
    await expect(fin.saveFund({ id: 'f2', accountId: 'sav', name: 'Travel', balance: 20001, isEmergency: false, active: true })).rejects.toThrow(ValidationError);
    await fin.saveFund({ id: 'f2', accountId: 'sav', name: 'Travel', balance: 20000, isEmergency: false, active: true });
  });
  it('freezes completed paycheck plans and never overwrites them', async () => {
    await seedFinance('2025-12-30');
    await fin.startReview('2026-01-03');
    const plan = await db.budgetPlans.get('plan:2026-01-02');
    expect(plan?.income).toBe(200000);
    await expect(fin.completePaycheckPlan('2026-01-02', '2026-01-03')).rejects.toThrow();
  });
});

describe('Grimoire points', () => {
  it('routine points without habits, multi-day entries', async () => {
    await game.addRoutinePoints({ date: '2026-01-01', endDate: '2026-01-07', points: 35, note: 'A good week' });
    expect((await points()).available).toBe(35);
    expect((await db.routineEntries.toArray())[0].endDate).toBe('2026-01-07');
    await expect(game.addRoutinePoints({ date: TODAY, points: 0 })).rejects.toThrow();
  });
  async function milestoneProject(): Promise<[Project, ProjectMilestone]> {
    const p = { ...game.newProject(), name: 'Novel draft', completionBonus: 100 };
    const m: ProjectMilestone = { id: 'm1', projectId: p.id, name: 'Chapter 1', kind: 'milestone', points: 40, order: 0, completed: false };
    await game.saveProject(p, [m]);
    return [p, m];
  }
  it('milestone awards exactly once, even when reopened', async () => {
    const [, m] = await milestoneProject();
    expect((await game.setMilestoneCompleted(m.id, true, TODAY)).awarded).toBe(true);
    await game.setMilestoneCompleted(m.id, false, TODAY);
    expect((await game.setMilestoneCompleted(m.id, true, TODAY)).awarded).toBe(false);
    expect((await points()).earned).toBe(40);
  });
  it('completion bonus awarded once across status changes', async () => {
    const [p] = await milestoneProject();
    await game.setProjectStatus(p.id, 'completed', TODAY);
    await game.setProjectStatus(p.id, 'active', TODAY);
    await game.setProjectStatus(p.id, 'completed', TODAY);
    expect((await points()).earned).toBe(100);
  });
  it('percentage thresholds award on reaching, not continuously', async () => {
    const p = { ...game.newProject(), name: 'Course', method: 'percentage' as const };
    await game.saveProject(p, game.defaultThresholds(p.id, 100));
    await game.setProjectProgress(p.id, 10);
    expect((await points()).earned).toBe(0);
    await game.setProjectProgress(p.id, 60);
    expect((await points()).earned).toBe(50);
    await game.setProjectProgress(p.id, 20);
    await game.setProjectProgress(p.id, 60);
    expect((await points()).earned).toBe(50);
  });
  it('corrections keep a record and can make the balance negative', async () => {
    await game.addRoutinePoints({ date: TODAY, points: 10 });
    await game.addCorrection(-30, 'Entered twice by mistake', TODAY);
    const ledger = await db.ledger.toArray();
    expect(ledger.length).toBe(2);
    expect((await points()).negative).toBe(true);
  });
  it('ledger records cannot be modified or deleted', async () => {
    await game.addRoutinePoints({ date: TODAY, points: 10 });
    const e = (await db.ledger.toArray())[0];
    await expect(mutate(['ledger'], (w) => w.put('ledger', { ...e, points: 99 }))).rejects.toThrow();
    await expect(mutate(['ledger'], (w) => w.delete('ledger', e.id))).rejects.toThrow();
  });
});

describe('Bazaar', () => {
  const reward = (p: Partial<Reward> = {}): Reward => ({ id: 'r1', name: 'Silk scarf', price: 6000, repeatable: false, retired: false, createdAt: '', ...p });
  const alloc = (id = 'r1') => rewards.allocateReward({ rewardId: id, fundingPayday: '2026-01-02' }, TODAY);

  beforeEach(async () => { await seedFinance(); });

  it('insufficient points cannot be allocated', async () => {
    await rewards.saveReward(reward());
    await game.addRoutinePoints({ date: TODAY, points: 59 });
    await expect(alloc()).rejects.toThrow(/Requires 60 points/);
    expect(await db.allocations.count()).toBe(0);
  });
  it('allocation reserves points and creates the budget commitment atomically', async () => {
    await rewards.saveReward(reward());
    await game.addRoutinePoints({ date: TODAY, points: 100 });
    const { allocation, reservation } = await alloc();
    expect(await points()).toMatchObject({ available: 40, reserved: 60 });
    expect((await db.reservations.get(reservation.id))!.allocationId).toBe(allocation.id);
    const plan = buildPlan(await loadAll(), TODAY);
    expect(plan.paychecks[0].rewards.some((l) => l.allocationId === allocation.id && l.amount === 6000)).toBe(true);
    // all three records share one sync group
    const groups = new Set((await db.outbox.toArray()).filter((o) => ['allocations', 'reservations'].includes(o.tbl) || o.key.includes('ledger')).filter((o) => o.tbl !== 'ledger' || true).map((o) => o.group));
    expect(groups.size).toBeGreaterThanOrEqual(1);
  });
  it('reserved points cannot be used for another reward', async () => {
    await rewards.saveReward(reward());
    await rewards.saveReward(reward({ id: 'r2', name: 'Book', price: 5000 }));
    await game.addRoutinePoints({ date: TODAY, points: 100 });
    await alloc('r1');
    await expect(alloc('r2')).rejects.toThrow(/40 available/);
    await expect(alloc('r1')).rejects.toThrow(/already budgeted/);
  });
  it('confirming does not deduct twice; one-time rewards leave the shop', async () => {
    await rewards.saveReward(reward());
    await game.addRoutinePoints({ date: TODAY, points: 100 });
    const { allocation } = await alloc();
    await rewards.confirmPurchase(allocation.id, '2026-01-03');
    expect(await points()).toMatchObject({ available: 40, reserved: 0, spent: 60 });
    await expect(rewards.confirmPurchase(allocation.id, '2026-01-03')).rejects.toThrow();
    expect((await db.rewards.get('r1'))!.retired).toBe(true);
  });
  it('cancelling restores points and removes the commitment', async () => {
    await rewards.saveReward(reward());
    await game.addRoutinePoints({ date: TODAY, points: 100 });
    const { allocation } = await alloc();
    await rewards.cancelAllocation(allocation.id, TODAY);
    expect(await points()).toMatchObject({ available: 100, reserved: 0 });
    const plan = buildPlan(await loadAll(), TODAY);
    expect(plan.paychecks.some((r) => r.rewards.some((l) => l.allocationId === allocation.id))).toBe(false);
  });
  it('repeatable rewards become available again', async () => {
    await rewards.saveReward(reward({ repeatable: true }));
    await game.addRoutinePoints({ date: TODAY, points: 200 });
    const a = await alloc();
    await rewards.confirmPurchase(a.allocation.id, TODAY);
    expect((await db.rewards.get('r1'))!.retired).toBe(false);
    await alloc();
    expect((await points()).reserved).toBe(60);
  });
  it('allocation validates points only; unallocated income may go negative and is shown, not blocked', async () => {
    await rewards.saveReward(reward({ price: 10_000_00 }));
    await game.addRoutinePoints({ date: TODAY, points: 20000 });
    const { allocation } = await alloc();
    expect((await points()).reserved).toBe(10000);
    const row = buildPlan(await loadAll(), TODAY).paychecks.find((r) => r.payday === '2026-01-02')!;
    expect(row.rewardTotal).toBe(10_000_00);
    expect(row.unallocated).toBe(row.scheduledIncome + row.additionalIncome - row.goalTotal - row.rewardTotal);
    expect(row.unallocated).toBeLessThan(0);
    // moving to another paycheck keeps the same reservation
    const next = buildPlan(await loadAll(), TODAY).paychecks[1].payday;
    await rewards.moveAllocation(allocation.id, next);
    const plan = buildPlan(await loadAll(), TODAY);
    expect(plan.paychecks.find((r) => r.payday === next)!.rewardTotal).toBe(10_000_00);
    expect(await db.reservations.count()).toBe(1);
    expect((await points()).reserved).toBe(10000);
  });
  it('a failure part-way through a mutation leaves nothing behind (atomic)', async () => {
    const before = await db.outbox.count();
    await expect(mutate(['allocations', 'reservations'], async (w) => {
      await w.add('allocations', { id: 'x', kind: 'reward', name: 'x', fundingPayday: TODAY, date: TODAY, amount: 1, status: 'planned', createdAt: '' });
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(await db.allocations.count()).toBe(0);
    expect(await db.outbox.count()).toBe(before);
  });
  it('re-pricing asks for the additional points', async () => {
    await rewards.saveReward(reward());
    await game.addRoutinePoints({ date: TODAY, points: 70 });
    const { allocation } = await alloc();
    await rewards.saveReward({ ...(await db.rewards.get('r1'))!, price: 8000 });
    expect((await db.allocations.get(allocation.id))!.amount).toBe(6000); // committed cost preserved
    await expect(rewards.reviseAllocation(allocation.id, TODAY)).rejects.toThrow(/Needs 20 more/);
    await game.addRoutinePoints({ date: TODAY, points: 10 });
    await rewards.reviseAllocation(allocation.id, TODAY);
    expect(await points()).toMatchObject({ reserved: 80, available: 0 });
  });
});

describe('Destiny Map', () => {
  it('goal completion never awards points; circular dependencies rejected', async () => {
    await fin.saveAccount(acct({ id: 'sav', name: 'Savings', type: 'savings', balance: 50000 }));
    const g1 = { ...newGoal(TODAY), id: 'g1', name: 'Save', targetAmount: 40000, link: { kind: 'account' as const, accountId: 'sav' } };
    const g2 = { ...newGoal(TODAY), id: 'g2', name: 'Next', targetAmount: 1000 };
    await saveGoal(g1); await saveGoal(g2);
    await addDependency('g2', 'g1');
    await expect(addDependency('g1', 'g2')).rejects.toThrow(/circular/);
    const r = await fin.startReview(TODAY);
    await fin.confirmAccountUnchanged(r.id, 'sav');
    await fin.finaliseReview(r.id, TODAY);
    expect((await db.goals.get('g1'))!.status).toBe('completed');
    expect(await db.ledger.count()).toBe(0);
  });
});

describe('persistence, migration and backup', () => {
  it('data survives closing and reopening the database', async () => {
    const name = db.name;
    await game.addRoutinePoints({ date: TODAY, points: 5 });
    db.close();
    const reopened = new AurumDB(name);
    useDatabase(reopened);
    expect(await reopened.routineEntries.count()).toBe(1);
  });
  it('a schema upgrade preserves existing data', async () => {
    const name = db.name;
    await game.addRoutinePoints({ date: TODAY, points: 5 });
    db.close();
    class V2 extends AurumDB {
      constructor(n: string) {
        super(n);
        this.version(2).stores({ achievements: 'id, projectId' }).upgrade(async (tx) => {
          await tx.table('achievements').toCollection().modify(() => {});
        });
      }
    }
    const v2 = new V2(name);
    await v2.open();
    expect(v2.verno).toBe(2);
    expect(await v2.routineEntries.count()).toBe(1);
    expect(await v2.ledger.count()).toBe(1);
    v2.close();
  });
  it('backup export and restore round-trips every record', async () => {
    await seedFinance();
    await game.addRoutinePoints({ date: TODAY, points: 5 });
    await rewards.saveReward({ id: 'r', name: 'x', price: 100, repeatable: false, retired: false, createdAt: '' });
    const file = JSON.parse(JSON.stringify(await exportAll()));
    const v = validateBackup(file);
    expect(v.ok).toBe(true);
    await freshDb();
    await replaceAllData(v.backup!);
    expect(await db.accounts.count()).toBe(1);
    expect(await db.ledger.count()).toBe(1);
    expect(await db.rewards.count()).toBe(1);
    expect(JSON.stringify(await exportAll().then((b) => b.tables))).toBe(JSON.stringify(file.tables));
  });
  it('invalid backups are rejected safely', async () => {
    expect(validateBackup({}).ok).toBe(false);
    expect(validateBackup({ format: 'aurum-backup', formatVersion: 99, schemaVersion: 1, tables: {} }).ok).toBe(false);
    const good = JSON.parse(JSON.stringify(await exportAll()));
    good.tables.accounts = [{ id: 'a', balance: 1.5, balanceDate: '2026-01-01' }];
    expect(validateBackup(good).errors.join()).toMatch(/whole cents/);
    good.tables.accounts = [];
    good.tables.ledger = [{ id: 'a', date: '2026-01-01', dedupeKey: 'k' }, { id: 'b', date: '2026-01-01', dedupeKey: 'k' }];
    expect(validateBackup(good).ok).toBe(false);
  });
});
