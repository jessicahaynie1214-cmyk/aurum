/// <reference types="node" />
import 'fake-indexeddb/auto';
import { existsSync, readFileSync } from 'node:fs';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { AurumDB, SYNCED_TABLES, V1_STORES, db, useDatabase } from '../db/db';
import { ensureInitialised, loadAll, buildPlan } from './data';
import { exportAll } from './backup';
import { reconcile } from './reconcile';
import { setAutoRecovery } from './recovery';

/**
 * Database version 1 → 2 (Revision 1.1) migration, run exactly as on a device:
 * a genuine version-1 IndexedDB database is written with the v1.0 schema, then
 * opened by the current code (Dexie upgrade + data migration).
 *
 * Always runs on a small synthetic dataset. With AURUM_BACKUP=/path/to/backup.json
 * it also migrates a real v1.0 backup in an isolated in-memory database and
 * prints aggregate counts only.
 */
setAutoRecovery(false);
const V1_TABLES = SYNCED_TABLES.slice(0, 24);

async function writeV1(name: string, tables: Record<string, any[]>, meta: { key: string; value: unknown }[] = []) {
  const v1 = new Dexie(name);
  v1.version(1).stores(V1_STORES);
  await v1.open();
  for (const t of V1_TABLES) if (tables[t]?.length) await v1.table(t).bulkAdd(tables[t]);
  if (meta.length) await v1.table('meta').bulkPut(meta);
  v1.close();
}

async function migrate(name: string, tables: Record<string, any[]>) {
  await writeV1(name, tables, [{ key: 'sync.cursor', value: 4242 }]);
  const before = reconcile({ tables } as any);
  const d = new AurumDB(name);
  useDatabase(d);
  await d.open();
  expect(d.verno).toBe(2);
  await ensureInitialised();
  await ensureInitialised(); // second start: nothing more happens
  const after = await exportAll(db);
  return { before, after, rec: reconcile(after), d };
}

const sortById = (a: any[]) => [...a].sort((x, y) => String(x.id).localeCompare(String(y.id)));

async function checkPreserved(tables: Record<string, any[]>, after: Awaited<ReturnType<typeof exportAll>>, d: AurumDB) {
  // Every v1 record except the settings row is byte-for-byte unchanged.
  for (const t of V1_TABLES) {
    if (t === 'settings') continue;
    expect(sortById((after.tables as any)[t]), `table ${t}`).toEqual(sortById(tables[t] ?? []));
  }
  // Settings: only the two migration markers (and edit time) are added.
  const { subcategoriesSeeded, schemaVersion, updatedAt: _u, ...rest } = after.tables.settings[0] as any;
  const { schemaVersion: _sv, updatedAt: _u0, ...orig } = tables.settings[0];
  expect(rest).toEqual(orig);
  expect(subcategoriesSeeded).toBe(true);
  expect(schemaVersion).toBe(2);
  // Recovery snapshot of the version-1 data, taken before migrating.
  const pre = (await d.backups.toArray()).filter((b) => b.kind === 'pre_migration');
  expect(pre.length).toBe(1);
  const snap = JSON.parse((await d.recoveryData.get(pre[0].id))!.json);
  for (const t of V1_TABLES) expect(sortById(snap.tables[t]), `snapshot ${t}`).toEqual(sortById(tables[t] ?? []));
  // Sync re-reads the shared dataset once.
  expect((await d.meta.get('sync.cursor'))!.value).toBe(0);
}

describe('version 1 → 2 migration', () => {
  it('preserves every record, seeds 34 subcategories once, copies achievements, awards nothing', async () => {
    const tables: Record<string, any[]> = {
      settings: [{ id: 'app', schemaVersion: 1, appName: 'Aurum', currency: 'USD', locale: 'en-US', theme: 'midnight', setupComplete: true, pointsPerDollarMilli: 1000, cashCushion: 0, moduleNames: { treasury: 'T', oracle: 'O', destiny: 'D', grimoire: 'G', bazaar: 'B' }, updatedAt: '2026-01-01T00:00:00Z' }],
      categories: [{ id: 'cat-fire', name: 'Fire', element: 'fire', order: 0 }],
      accounts: [{ id: 'a', name: 'A', type: 'checking', balance: 12345, balanceDate: '2026-01-01', active: true, createdAt: '' }, { id: 'cc', name: 'C', type: 'credit_card', balance: -5000, balanceDate: '2026-01-01', active: true, createdAt: '', minimumPayment: 2500, priority: 1 }],
      goals: [{ id: 'g', name: 'G', type: 'custom', targetAmount: 1000, startingAmount: 0, startDate: '2026-01-01', targetDate: '2026-12-31', period: 'annual', priority: 1, mandatory: true, link: { kind: 'none' }, status: 'active', createdAt: '' }],
      ledger: [{ id: 'l1', date: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', type: 'routine_award', points: 65 }],
      rewards: [{ id: 'r', name: 'R', price: 100, repeatable: false, retired: false, createdAt: '', categoryId: 'cat-fire' }],
      expenseSchedules: [{ id: 'e', name: 'Rent', kind: 'fixed_bill', frequency: 'monthly', anchorDate: '2026-01-01', amount: 1, isVariable: false, essential: true, active: true }],
      achievements: [{ id: 'old', name: 'Old', icon: '✶', date: '2025-05-05', createdAt: '' }],
    };
    const { before, after, rec, d } = await migrate(`mig-${Date.now()}`, tables);
    await checkPreserved(tables, after, d);
    expect(rec.points).toEqual(before.points);
    expect(rec.accountBalances).toEqual(before.accountBalances);
    expect(rec.brokenLinks).toEqual([]);
    expect(after.tables.subcategories.length).toBe(34);
    expect(after.tables.achievementDefinitions.map((x: any) => x.legacyAchievementId)).toEqual(['old']);
    expect(after.tables.achievementCycles.length).toBe(0);
    expect(after.tables.rewards[0].subcategoryId).toBeUndefined(); // never guessed
    // The app opens and plans on migrated data.
    expect(buildPlan(await loadAll(), '2026-01-01').paychecks).toBeDefined();
    d.close();
  });
});

const file = process.env.AURUM_BACKUP;
describe.skipIf(!file || !existsSync(file))('migrate a REAL v1.0 backup (isolated, aggregates only)', () => {
  it('reconciles counts, balances, points and relationships', async () => {
    const raw = JSON.parse(readFileSync(file!, 'utf8'));
    expect(raw.schemaVersion).toBe(1);
    const { before, after, rec, d } = await migrate(`real-${Date.now()}`, raw.tables);
    await checkPreserved(raw.tables, after, d);
    expect(rec.accountBalances).toEqual(before.accountBalances);
    expect(rec.fundBalances).toEqual(before.fundBalances);
    expect(rec.points).toEqual(before.points);
    expect(rec.reservedPointsFromReservations).toBe(before.reservedPointsFromReservations);
    expect(rec.imageBytes).toBe(before.imageBytes);
    expect(rec.brokenLinks).toEqual([]);
    for (const t of V1_TABLES) expect(rec.counts[t], t).toBe(before.counts[t]);
    expect(rec.counts.subcategories).toBe(34);
    expect(rec.counts.achievementDefinitions).toBe(before.counts.achievements);
    expect(rec.counts.achievementCycles).toBe(0);
    expect((after.tables.rewards as any[]).filter((r) => r.subcategoryId).length).toBe(0);
    console.log(JSON.stringify({
      counts: Object.fromEntries(Object.entries(rec.counts).filter(([, n]) => n > 0)),
      points: rec.points, accounts: Object.keys(rec.accountBalances).length, brokenLinks: rec.brokenLinks.length,
      unchangedV1Tables: V1_TABLES.length - 1,
    }));
    d.close();
  });
});
