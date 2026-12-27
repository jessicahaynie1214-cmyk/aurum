import { beforeEach, describe, expect, it } from 'vitest';
import { db, AurumDB, useDatabase, DEMO_DB_NAME } from '../db/db';
import { freshDb, seedFinance } from '../test/harness';
import { updateSettings, saveCategory, deleteCategory } from './settings';
import { loadAll, buildPlan, ensureInitialised } from './data';
import { buildWorkbook, buildPdf, assumptions, PDF_TITLES, type PdfKind } from './reports';
import { loadDemoData } from './demo';
import { exportAll, replaceAllData, validateBackup } from './backup';
import { pointBalances } from '../domain/points';
import { uid } from '../db/repo';

const TODAY = '2026-01-01';
beforeEach(async () => { await freshDb(); });

describe('Settings', () => {
  it('validates and stores settings atomically', async () => {
    await expect(updateSettings({ pointsPerDollarMilli: 0 })).rejects.toThrow();
    await expect(updateSettings({ cashCushion: -1 })).rejects.toThrow();
    await expect(updateSettings({ appName: '  ' })).rejects.toThrow();
    await expect(updateSettings({ effortScale: [] })).rejects.toThrow();
    await updateSettings({ pointsPerDollarMilli: 1500, cashCushion: 25000, appName: 'My Ledger' });
    const s = await db.settings.get('app');
    expect(s).toMatchObject({ pointsPerDollarMilli: 1500, cashCushion: 25000, appName: 'My Ledger' });
  });
  it('protects built-in elemental categories', async () => {
    await expect(deleteCategory('cat-fire')).rejects.toThrow();
    const id = uid();
    await saveCategory({ id, name: 'Garden', color: '#00aa00', symbol: '✿', builtIn: false, order: 5 });
    await deleteCategory(id);
    expect(await db.categories.get(id)).toBeUndefined();
  });
  it('starts empty: no financial data is invented on first run', async () => {
    const d = await loadAll();
    expect(d.accounts.length + d.incomeSchedules.length + d.expenseSchedules.length + d.projects.length + d.rewards.length + d.ledger.length).toBe(0);
    expect(d.settings.setupComplete).toBe(false);
  });
});

describe('Reports', () => {
  it('builds an xlsx workbook with all worksheets and assumptions', async () => {
    await seedFinance(TODAY);
    const d = await loadAll();
    const p = buildPlan(d, TODAY);
    const blob = await buildWorkbook(d, p, TODAY);
    expect(blob.size).toBeGreaterThan(5000);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());
    const names = wb.worksheets.map((w) => w.name);
    for (const n of ['Accounts', 'Savings funds', 'Snapshots', 'Paycheck forecast', 'Paycheck summary', 'Completed budgets', 'Goals', 'Projects', 'Points ledger', 'Achievements', 'Cycles', 'Habits', 'Habit entries', 'Rewards', 'Assumptions']) expect(names).toContain(n);
    expect(wb.getWorksheet('Accounts')!.getRow(2).getCell(3).value).toBe(1000);
    expect(assumptions(d, p, TODAY).some(([k]) => k.startsWith('Effective date'))).toBe(true);
  });
  it('builds every PDF report with an effective date', async () => {
    await seedFinance(TODAY);
    const d = await loadAll();
    const p = buildPlan(d, TODAY);
    for (const k of Object.keys(PDF_TITLES) as PdfKind[]) {
      const blob = await buildPdf(k, d, p, TODAY);
      const head = new TextDecoder().decode((await blob.arrayBuffer()).slice(0, 5));
      expect(head).toBe('%PDF-');
      expect(blob.size).toBeGreaterThan(1500);
    }
  });
});

describe('Demo data', () => {
  it('refuses to load into the real database', async () => {
    await expect(loadDemoData(TODAY)).rejects.toThrow(/demonstration database/);
  });
  it('loads a coherent fictional dataset into the separate demo database only', async () => {
    const real = db;
    const demo = new AurumDB(DEMO_DB_NAME);
    useDatabase(demo);
    await demo.open();
    await ensureInitialised();
    await loadDemoData(TODAY);
    const d = await loadAll();
    expect(d.accounts.length).toBeGreaterThan(3);
    expect(d.settings.setupComplete).toBe(true);
    const plan = buildPlan(d, TODAY);
    expect(plan.paychecks.length).toBe(3);
    expect(pointBalances(d.ledger).available).toBeGreaterThan(0);
    // The demo database round-trips through backup validation.
    expect(validateBackup(JSON.parse(JSON.stringify(await exportAll()))).ok).toBe(true);
    useDatabase(real);
    expect(await real.accounts.count()).toBe(0);
    await demo.delete();
  });
});

describe('Restore clears sync bookkeeping', () => {
  it('drops stale outbox/shadow/conflict entries describing replaced data', async () => {
    await seedFinance(TODAY);
    const b = await exportAll();
    await db.outbox.put({ key: 'accounts:x', tbl: 'accounts', id: 'x', group: 'g', seq: 1, createdAt: '' });
    await db.shadow.put({ key: 'accounts:x', tbl: 'accounts', id: 'x', rev: 3, data: {} });
    await replaceAllData(b);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.shadow.count()).toBe(0);
  });
});
