import { describe, expect, it } from 'vitest';
import { db, type AurumDB, useDatabase } from '../db/db';
import { freshDb, seedFinance } from '../test/harness';
import { MemoryRemote } from './remote';
import { SyncEngine } from './engine';
import * as fin from '../services/finance';
import * as game from '../services/game';
import * as rewards from '../services/rewards';
import { pointBalances } from '../domain/points';
import { canonical } from './remote';
import { SYNCED_TABLES, tableOf } from '../db/db';

const TODAY = '2026-01-01';

/** A simulated device: its own IndexedDB database and sync engine, sharing one server. */
class Device {
  engine: SyncEngine;
  constructor(public name: string, public database: AurumDB, remote: MemoryRemote) { this.engine = new SyncEngine(remote); }
  use() { useDatabase(this.database); return this; }
  async run<T>(fn: () => Promise<T>): Promise<T> { this.use(); return fn(); }
  sync() { return this.run(() => this.engine.sync()); }
  points() { return this.run(async () => pointBalances(await db.ledger.toArray())); }
  async dump() {
    return this.run(async () => {
      const out: Record<string, any[]> = {};
      for (const t of SYNCED_TABLES) out[t] = (await tableOf(t).toArray()).sort((a: any, b: any) => a.id.localeCompare(b.id));
      return canonical(out);
    });
  }
}

async function twoDevices() {
  const server = new MemoryRemote();
  const ipad = new Device('ipad', await freshDb(), server);
  await ipad.run(async () => {
    await seedFinance();
    await game.addRoutinePoints({ date: TODAY, points: 100 });
    await rewards.saveReward({ id: 'r1', name: 'Candle', price: 8000, repeatable: false, retired: false, createdAt: '' });
    await rewards.saveReward({ id: 'r2', name: 'Pen', price: 7000, repeatable: false, retired: false, createdAt: '' });
    expect(await ipad.engine.connect()).toBe('uploaded');
  });
  const phone = new Device('phone', await freshDb(), server);
  await phone.run(async () => { expect(await phone.engine.connect()).toBe('downloaded'); });
  return { server, ipad, phone };
}

describe('cross-device synchronisation', () => {
  it('first device uploads; second downloads one shared dataset and point balance', async () => {
    const { ipad, phone } = await twoDevices();
    expect(await phone.dump()).toBe(await ipad.dump());
    expect((await phone.points()).available).toBe(100);
    expect(await phone.run(() => db.outbox.count())).toBe(0);
  });

  it('offline edits are saved locally, queued, and synchronised on reconnection', async () => {
    const { server, ipad, phone } = await twoDevices();
    server.online = false;
    await phone.run(() => game.addRoutinePoints({ date: TODAY, points: 15, note: 'offline' }));
    await phone.sync();
    expect(phone.engine.state.phase).toBe('offline');
    expect(phone.engine.state.pending).toBe(2); // entry + ledger event
    expect((await phone.points()).available).toBe(115); // usable offline
    server.online = true;
    await phone.sync();
    expect(phone.engine.state.pending).toBe(0);
    expect(phone.engine.state.lastSyncAt).not.toBeNull();
    await ipad.sync();
    expect((await ipad.points()).available).toBe(115);
    expect(await ipad.dump()).toBe(await phone.dump());
  });

  it('conflicting balance edits are never silently overwritten', async () => {
    const { server, ipad, phone } = await twoDevices();
    await ipad.run(() => fin.updateBalance('chk', 111100, TODAY));
    await phone.run(() => fin.updateBalance('chk', 222200, TODAY));
    await ipad.sync();
    await phone.sync();
    // server keeps the first accepted value; phone keeps its own and raises a conflict
    expect([...server.rows.values()].find((r) => r.id === 'chk')!.data.balance).toBe(111100);
    expect(await phone.run(async () => (await db.accounts.get('chk'))!.balance)).toBe(222200);
    expect(phone.engine.state.openConflicts).toBe(1);
    const cf = await phone.run(async () => (await db.conflicts.toArray())[0]);
    expect(cf.fields).toContain('balance');
    // the user chooses the phone's value explicitly
    await phone.run(() => phone.engine.resolveConflict(cf.key, 'local'));
    await ipad.sync();
    expect(await ipad.run(async () => (await db.accounts.get('chk'))!.balance)).toBe(222200);
    expect(phone.engine.state.openConflicts).toBe(0);
    expect(await ipad.dump()).toBe(await phone.dump());
  });

  it('non-overlapping edits to the same record merge automatically', async () => {
    const { ipad, phone } = await twoDevices();
    await ipad.run(async () => { const a = (await db.accounts.get('chk'))!; await fin.saveAccount({ ...a, notes: 'Joint account' }); });
    await phone.run(() => fin.updateBalance('chk', 98765, TODAY));
    await ipad.sync();
    await phone.sync();
    await ipad.sync();
    for (const d of [ipad, phone]) {
      const a = await d.run(async () => (await db.accounts.get('chk'))!);
      expect(a.notes).toBe('Joint account');
      expect(a.balance).toBe(98765);
    }
    expect(phone.engine.state.openConflicts).toBe(0);
  });

  it('the same milestone completed on two devices offline awards points once', async () => {
    const { server, ipad, phone } = await twoDevices();
    const p = { ...game.newProject(), id: 'p1', name: 'Garden' };
    await ipad.run(() => game.saveProject(p, [{ id: 'm1', projectId: 'p1', name: 'Dig beds', kind: 'milestone', points: 30, order: 0, completed: false }]));
    await ipad.sync(); await phone.sync();
    server.online = false;
    await ipad.run(() => game.setMilestoneCompleted('m1', true, TODAY));
    await phone.run(() => game.setMilestoneCompleted('m1', true, TODAY));
    expect((await phone.points()).available).toBe(130);
    server.online = true;
    await ipad.sync();
    await phone.sync();
    expect(phone.engine.state.notices[0].message).toMatch(/duplicate/i);
    await ipad.sync();
    const ledgerOnServer = [...server.rows.values()].filter((r) => r.tbl === 'ledger' && r.data.dedupeKey === 'milestone:m1');
    expect(ledgerOnServer.length).toBe(1);
    expect((await phone.points()).available).toBe(130);
    expect((await ipad.points()).available).toBe(130);
    expect(await ipad.dump()).toBe(await phone.dump());
  });

  it('offline reward allocations stay provisional and cannot overspend shared points', async () => {
    const { server, ipad, phone } = await twoDevices();
    server.online = false;
    const a1 = await ipad.run(() => rewards.allocateReward({ rewardId: 'r1', fundingPayday: '2026-01-02', fundingSource: 'cash' }, TODAY));
    const a2 = await phone.run(() => rewards.allocateReward({ rewardId: 'r2', fundingPayday: '2026-01-02', fundingSource: 'cash' }, TODAY));
    // provisional: purchase cannot be confirmed before server validation
    await expect(ipad.run(() => rewards.confirmPurchase(a1.allocation.id, TODAY))).rejects.toThrow(/provisional/);
    server.online = true;
    await ipad.sync();
    await phone.sync();
    // phone's allocation was rejected (80 + 70 > 100) and rolled back atomically
    expect(phone.engine.state.notices[0].message).toMatch(/insufficient/i);
    expect(await phone.run(() => db.allocations.get(a2.allocation.id))).toBeUndefined();
    expect(await phone.run(() => db.reservations.get(a2.reservation.id))).toBeUndefined();
    expect((await phone.points())).toMatchObject({ available: 20, reserved: 80 });
    expect([...server.rows.values()].filter((r) => r.tbl === 'allocations').length).toBe(1);
    // ipad's allocation is now validated and can be confirmed
    await ipad.run(() => rewards.confirmPurchase(a1.allocation.id, TODAY));
    await ipad.sync(); await phone.sync();
    expect(await phone.points()).toMatchObject({ available: 20, reserved: 0, spent: 80 });
    expect(await ipad.dump()).toBe(await phone.dump());
  });

  it('a financial review finalised on two devices produces one snapshot', async () => {
    const { server, ipad, phone } = await twoDevices();
    const review = await ipad.run(() => fin.startReview(TODAY));
    await ipad.run(() => fin.confirmAccountUnchanged(review.id, 'chk'));
    await ipad.sync(); await phone.sync();
    server.online = false;
    await ipad.run(() => fin.finaliseReview(review.id, TODAY));
    await phone.run(() => fin.finaliseReview(review.id, TODAY));
    server.online = true;
    await ipad.sync(); await phone.sync(); await ipad.sync();
    expect([...server.rows.values()].filter((r) => r.tbl === 'snapshots' && !r.deleted).length).toBe(1);
    expect(await phone.run(() => db.snapshots.count())).toBe(1);
    expect(await ipad.dump()).toBe(await phone.dump());
  });

  it('deletions propagate', async () => {
    const { ipad, phone } = await twoDevices();
    await phone.run(() => rewards.deleteReward('r2'));
    await phone.sync(); await ipad.sync();
    expect(await ipad.run(() => db.rewards.get('r2'))).toBeUndefined();
  });

  it('replacing the cloud from one device is adopted by others with a recovery copy', async () => {
    const { ipad, phone } = await twoDevices();
    await ipad.run(() => game.addRoutinePoints({ date: TODAY, points: 1 }));
    await ipad.run(() => ipad.engine.replaceCloudWithLocal());
    await phone.sync();
    expect(phone.engine.state.notices[0].message).toMatch(/replaced/);
    expect(await phone.run(async () => (await db.backups.toArray()).filter((b) => b.kind === 'pre_sync').length)).toBeGreaterThan(0);
    expect(await ipad.dump()).toBe(await phone.dump());
  });

  it('pending local edits are not overwritten by incoming changes', async () => {
    const { ipad, phone } = await twoDevices();
    await ipad.run(() => fin.updateBalance('chk', 5, TODAY));
    await ipad.sync();
    await phone.run(() => fin.updateBalance('chk', 7, TODAY));
    await phone.run(() => phone.engine.pull());
    expect(await phone.run(async () => (await db.accounts.get('chk'))!.balance)).toBe(7);
  });
});
