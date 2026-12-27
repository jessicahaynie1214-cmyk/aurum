/// <reference types="node" />
import 'fake-indexeddb/auto';
import { existsSync, readFileSync } from 'node:fs';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { AurumDB, SYNCED_TABLES, V1_STORES, V2_STORES_ADDED, db, useDatabase } from '../db/db';
import { ensureInitialised, loadAll, buildPlan } from './data';
import { exportAll } from './backup';
import { reconcile } from './reconcile';
import { setAutoRecovery } from './recovery';
import { assignMonthToActive, evaluateAchievements } from './achievements';

/**
 * Database migrations, run exactly as on a device: a genuine version-1 or
 * version-2 IndexedDB database is written with that version's schema, then
 * opened by the current code (Dexie upgrade + data migration).
 *
 * Always runs on small synthetic datasets. With AURUM_BACKUP=/path/to/backup.json
 * it also migrates a real backup (v1.0 or v1.1) in an isolated in-memory
 * database and prints aggregate counts only.
 */
setAutoRecovery(false);
const V1_TABLES = SYNCED_TABLES.slice(0, 24);
const V2_TABLES = SYNCED_TABLES.slice(0, 29);

async function writeOld(version: 1 | 2, name: string, tables: Record<string, any[]>, meta: { key: string; value: unknown }[] = []) {
  const old = new Dexie(name);
  old.version(1).stores(V1_STORES);
  if (version === 2) old.version(2).stores(V2_STORES_ADDED);
  await old.open();
  for (const t of version === 1 ? V1_TABLES : V2_TABLES) if (tables[t]?.length) await old.table(t).bulkAdd(tables[t]);
  if (meta.length) await old.table('meta').bulkPut(meta);
  old.close();
}

async function migrate(name: string, tables: Record<string, any[]>, from: 1 | 2 = 1) {
  await writeOld(from, name, tables, [{ key: 'sync.cursor', value: 4242 }]);
  const before = reconcile({ tables } as any);
  const d = new AurumDB(name);
  useDatabase(d);
  await d.open();
  expect(d.verno).toBe(3);
  await ensureInitialised();
  await ensureInitialised(); // second start: nothing more happens
  const after = await exportAll(db);
  return { before, after, rec: reconcile(after), d };
}

const sortById = (a: any[]) => [...a].sort((x, y) => String(x.id).localeCompare(String(y.id)));

async function checkPreserved(tables: Record<string, any[]>, after: Awaited<ReturnType<typeof exportAll>>, d: AurumDB, from: 1 | 2 = 1) {
  const oldTables = from === 1 ? V1_TABLES : V2_TABLES;
  // Every earlier record except the settings row is byte-for-byte unchanged.
  for (const t of oldTables) {
    if (t === 'settings') continue;
    expect(sortById((after.tables as any)[t]), `table ${t}`).toEqual(sortById(tables[t] ?? []));
  }
  // Settings: only the migration markers, week start (Monday, only if never
  // chosen) and the Grimoire→Quests name (only if never renamed) change.
  const { subcategoriesSeeded, schemaVersion, rev12Migrated, weekStartsOn, moduleNames, updatedAt: _u, ...rest } = after.tables.settings[0] as any;
  const { schemaVersion: _sv, updatedAt: _u0, subcategoriesSeeded: _ss, weekStartsOn: wk0, moduleNames: mn0, ...orig } = tables.settings[0];
  expect(rest).toEqual(orig);
  expect(subcategoriesSeeded).toBe(true);
  expect(rev12Migrated).toBe(true);
  expect(schemaVersion).toBe(3);
  expect(weekStartsOn).toBe(wk0 ?? 1);
  expect(moduleNames).toEqual({ ...mn0, grimoire: mn0.grimoire === 'The Grimoire' ? 'Quests' : mn0.grimoire });
  // One recovery snapshot of the original data, taken before migrating.
  const pre = (await d.backups.toArray()).filter((b) => b.kind === 'pre_migration');
  expect(pre.length).toBe(1);
  const snap = JSON.parse((await d.recoveryData.get(pre[0].id))!.json);
  expect(snap.schemaVersion).toBe(from);
  for (const t of oldTables) expect(sortById(snap.tables[t]), `snapshot ${t}`).toEqual(sortById(tables[t] ?? []));
  // Sync re-reads the shared dataset once.
  expect((await d.meta.get('sync.cursor'))!.value).toBe(0);
}

describe('version 1 → 3 migration (directly from v1.0)', () => {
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

/** A version-2 (Revision 1.1) dataset with an active cycle that has no month, as on devices before 1.2. */
function v2Dataset() {
  const act = '2026-12-20T10:00:00.000Z';
  const defs = Array.from({ length: 10 }, (_, i) => ({ id: `d${i}`, name: `A${i}`, criteria: [{ id: 'c1', kind: 'manual', label: 'Do it' }], logic: 'all', reward: 10, imageId: i === 0 ? 'img1' : undefined, createdAt: '' }));
  return {
    settings: [{ id: 'app', schemaVersion: 2, subcategoriesSeeded: true, appName: 'Aurum', currency: 'USD', locale: 'en-US', setupComplete: true, pointsPerDollarMilli: 1000, cashCushion: 0, moduleNames: { treasury: 'The Treasury', oracle: 'The Oracle', destiny: 'The Destiny Map', grimoire: 'The Grimoire', bazaar: 'The Bazaar' }, updatedAt: '2026-12-01T00:00:00Z' }],
    accounts: [{ id: 'a', name: 'A', type: 'checking', balance: 777, balanceDate: '2026-12-01', active: true, createdAt: '' }],
    ledger: [{ id: 'l1', date: '2026-12-01', createdAt: '2026-12-01T00:00:00Z', type: 'routine_award', points: 40 }],
    images: [{ id: 'img1', dataUrl: 'data:image/png;base64,AAAA', mime: 'image/png', createdAt: '' }],
    subcategories: [{ id: 'sub-fire-beauty', element: 'fire', name: 'Beauty', order: 0 }],
    achievementDefinitions: defs,
    achievementCycles: [{ id: 'cyc', name: 'January', sequence: 1, status: 'active', bonus: 100, createdAt: act, activatedAt: act }],
    achievementInstances: defs.map((d, i) => ({ id: `i${i}`, cycleId: 'cyc', definitionId: d.id, slot: i, status: 'pending', activatedAt: act, snapshot: { name: d.name, criteria: d.criteria, logic: 'all', reward: 10 }, createdAt: act })),
  } as Record<string, any[]>;
}

describe('version 2 → 3 migration (Revision 1.1 → 1.2)', () => {
  it('adds habit tables, keeps every record and the active cycle, changes only the agreed settings, awards nothing', async () => {
    const tables = v2Dataset();
    const { before, after, rec, d } = await migrate(`mig2-${Date.now()}`, tables, 2);
    await checkPreserved(tables, after, d, 2);
    expect(after.tables.settings[0].weekStartsOn).toBe(1);
    expect(after.tables.settings[0].moduleNames.grimoire).toBe('Quests');
    expect(rec.points).toEqual(before.points);
    expect(rec.brokenLinks).toEqual([]);
    expect(rec.activeCycle).toBe('cyc');
    expect(after.tables.habits).toEqual([]);
    expect(after.tables.habitLogs).toEqual([]);
    expect(after.tables.achievementCategories).toEqual([]);
    // No month is assigned silently.
    expect(after.tables.achievementCycles[0].month).toBeUndefined();
    // Evaluation on startup awards nothing (nothing was confirmed).
    await evaluateAchievements('2026-12-27');
    expect(await db.ledger.count()).toBe(1);
    expect((await db.achievementCycles.get('cyc'))!.status).toBe('active');
    // The user's choice: the cycle is for January 2027 → it returns to a draft, all ten kept.
    await assignMonthToActive('cyc', '2027-01', '2026-12-27');
    const c = (await db.achievementCycles.get('cyc'))!;
    expect(c).toMatchObject({ status: 'draft', month: '2027-01', name: 'January', bonus: 100 });
    expect(c.activatedAt).toBeUndefined();
    const insts = await db.achievementInstances.where('cycleId').equals('cyc').toArray();
    expect(insts.length).toBe(10);
    expect(insts.every((i) => i.status === 'pending' && !i.activatedAt)).toBe(true);
    expect(await db.ledger.count()).toBe(1);
    d.close();
  });
  it('a renamed Grimoire and a chosen week start are kept', async () => {
    const tables = v2Dataset();
    tables.settings[0] = { ...tables.settings[0], weekStartsOn: 0, moduleNames: { ...tables.settings[0].moduleNames, grimoire: 'My Book' } };
    const { after, d } = await migrate(`mig2b-${Date.now()}`, tables, 2);
    expect(after.tables.settings[0].weekStartsOn).toBe(0);
    expect(after.tables.settings[0].moduleNames.grimoire).toBe('My Book');
    d.close();
  });
});

const file = process.env.AURUM_BACKUP;
describe.skipIf(!file || !existsSync(file))('migrate a REAL backup (isolated, aggregates only)', () => {
  it('reconciles counts, balances, points and relationships', async () => {
    const raw = JSON.parse(readFileSync(file!, 'utf8'));
    const from = raw.schemaVersion as 1 | 2;
    expect([1, 2]).toContain(from);
    const { before, after, rec, d } = await migrate(`real-${Date.now()}`, raw.tables, from);
    await checkPreserved(raw.tables, after, d, from);
    expect(rec.accountBalances).toEqual(before.accountBalances);
    expect(rec.fundBalances).toEqual(before.fundBalances);
    expect(rec.points).toEqual(before.points);
    expect(rec.reservedPointsFromReservations).toBe(before.reservedPointsFromReservations);
    expect(rec.imageBytes).toBe(before.imageBytes);
    expect(rec.brokenLinks).toEqual([]);
    expect(rec.activeCycle).toBe(before.activeCycle);
    expect(rec.awardEvents).toBe(before.awardEvents);
    for (const t of from === 1 ? V1_TABLES : V2_TABLES) expect(rec.counts[t], t).toBe(before.counts[t]);
    if (from === 1) {
      expect(rec.counts.subcategories).toBe(34);
      expect(rec.counts.achievementDefinitions).toBe(before.counts.achievements);
    }
    const ledgerBefore = await db.ledger.count();
    await evaluateAchievements();
    const awardedOnStart = (await db.ledger.count()) - ledgerBefore;
    const summary: Record<string, unknown> = {
      from, counts: Object.fromEntries(Object.entries(rec.counts).filter(([, n]) => n > 0)),
      points: rec.points, accounts: Object.keys(rec.accountBalances).length, brokenLinks: rec.brokenLinks.length,
      awardedOnStart, settings: { weekStartsOn: after.tables.settings[0].weekStartsOn, grimoireIsQuests: after.tables.settings[0].moduleNames.grimoire === 'Quests' },
    };
    // The user's January 2027 cycle returns to a draft (their choice), nothing else changes.
    const active = (await db.achievementCycles.toArray()).find((c) => c.status === 'active');
    if (active && process.env.AURUM_CYCLE_MONTH) {
      const pts = (await loadAll()).ledger.length;
      await assignMonthToActive(active.id, process.env.AURUM_CYCLE_MONTH, '2026-12-27');
      const c = (await db.achievementCycles.get(active.id))!;
      const insts = await db.achievementInstances.where('cycleId').equals(active.id).toArray();
      summary.cycleAfterChoice = { status: c.status, month: c.month, instances: insts.length, pending: insts.filter((i) => i.status === 'pending' && !i.activatedAt).length, ledgerUnchanged: (await db.ledger.count()) === pts, bonusUnchanged: c.bonus === active.bonus };
    }
    console.log(JSON.stringify(summary));
    d.close();
  });
});
