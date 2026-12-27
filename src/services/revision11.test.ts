import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/db';
import { mutate, nowIso } from '../db/repo';
import { freshDb, seedFinance } from '../test/harness';
import * as game from './game';
import * as rewards from './rewards';
import * as ach from './achievements';
import * as settings from './settings';
import { migrateRevision11, loadAll } from './data';
import { exportAll, replaceAllData, validateBackup } from './backup';
import { DEFAULT_SUBCATEGORIES, ELEMENTS, defaultSubcategoryId } from './defaults';
import { pointBalances } from '../domain/points';
import { slotInstances } from '../domain/achievements';
import type { AchievementDefinition, Project, Reward } from '../domain/types';
import { todayLocal as _today } from '../domain/dates';
/** Cycles are assigned to the current month so they can be activated (Revision 1.2). */
const MONTH = _today().slice(0, 7);

const TODAY = '2026-01-01';
const tick = () => new Promise((r) => setTimeout(r, 3));
const points = async () => pointBalances(await db.ledger.toArray());
beforeEach(async () => { await freshDb(); });

const TOTAL_DEFAULTS = ELEMENTS.reduce((s, el) => s + DEFAULT_SUBCATEGORIES[el].length, 0);

describe('Revision 1.1 migration', () => {
  it('seeds the exact default subcategories once and is idempotent', async () => {
    expect(TOTAL_DEFAULTS).toBe(34);
    expect(await db.subcategories.count()).toBe(34);
    const fire = (await db.subcategories.where('element').equals('fire').sortBy('order')).map((s) => s.name);
    expect(fire).toEqual(['Beauty', 'Skincare', 'Bodycare', 'Haircare', 'Wardrobe', 'Accessories', 'Fitness', 'Health & Wellness', 'Spa & Treatments']);
    expect(await migrateRevision11()).toEqual({ subcategoriesAdded: 0, definitionsAdded: 0 });
    expect(await db.subcategories.count()).toBe(34);
  });
  it('does not re-add a default the user deleted', async () => {
    await settings.deleteSubcategory(defaultSubcategoryId('air', 'Gaming'));
    await migrateRevision11();
    expect(await db.subcategories.count()).toBe(33);
  });
  it('reuses an existing same-name subcategory and copies legacy achievements without awards or cycles', async () => {
    // Simulate a v1.0 dataset: no seeding flag yet, a user-made "beauty", and an old achievement.
    await mutate(['settings', 'subcategories', 'achievements'], async (w) => {
      for (const s of await db.subcategories.toArray()) await w.delete('subcategories', s.id);
      await w.put('subcategories', { id: 'mine', element: 'fire', name: 'beauty', order: 0 });
      await w.put('settings', { ...(await db.settings.get('app'))!, subcategoriesSeeded: false, schemaVersion: 1 });
      await w.add('achievements', { id: 'old1', name: 'First marathon', icon: '♛', date: '2025-10-01', createdAt: '2025-10-01T00:00:00Z' });
    });
    const ledgerBefore = await db.ledger.count();
    const r = await migrateRevision11();
    expect(r).toEqual({ subcategoriesAdded: 33, definitionsAdded: 1 });
    expect((await db.subcategories.where('element').equals('fire').toArray()).filter((s) => s.name.toLowerCase() === 'beauty').length).toBe(1);
    const def = (await db.achievementDefinitions.get('def-legacy-old1'))!;
    expect(def).toMatchObject({ name: 'First marathon', icon: '♛', reward: 0, legacyDate: '2025-10-01' });
    expect(await db.achievements.get('old1')).toBeTruthy(); // original kept
    expect(await db.achievementCycles.count()).toBe(0);
    expect(await db.ledger.count()).toBe(ledgerBefore);
    expect(await migrateRevision11()).toEqual({ subcategoriesAdded: 0, definitionsAdded: 0 });
  });
});

describe('Bazaar subcategories', () => {
  const reward = (p: Partial<Reward> = {}): Reward => ({ id: 'r1', name: 'Serum', price: 3000, repeatable: false, retired: false, createdAt: '', categoryId: 'cat-fire', ...p });
  it('create, rename, reorder; deleting reassigns or unassigns rewards without deleting them', async () => {
    const order = await settings.newSubcategoryOrder('fire');
    await settings.saveSubcategory({ id: 'nails', element: 'fire', name: 'Nails', order });
    await expect(settings.saveSubcategory({ id: 'dup', element: 'fire', name: 'nails', order: 99 })).rejects.toThrow(/already exists/);
    await settings.saveSubcategory({ id: 'nails', element: 'fire', name: 'Nail art', order });
    const skincare = defaultSubcategoryId('fire', 'Skincare');
    await rewards.saveReward(reward({ subcategoryId: 'nails' }));
    await rewards.saveReward(reward({ id: 'r2', subcategoryId: skincare }));
    await expect(rewards.saveReward(reward({ id: 'r3', subcategoryId: defaultSubcategoryId('earth', 'Career') }))).rejects.toThrow();
    const ids = (await db.subcategories.where('element').equals('fire').sortBy('order')).map((s) => s.id).reverse();
    await settings.reorderSubcategories(ids);
    expect((await db.subcategories.where('element').equals('fire').sortBy('order'))[0].id).toBe(ids[0]);
    await settings.deleteSubcategory('nails', skincare);
    expect((await db.rewards.get('r1'))!.subcategoryId).toBe(skincare);
    await settings.deleteSubcategory(skincare);
    expect(await db.rewards.count()).toBe(2);
    expect((await db.rewards.toArray()).every((r) => r.subcategoryId === undefined)).toBe(true);
  });
  it('points-only allocation: reserve, consume once, restore on cancellation', async () => {
    await seedFinance();
    await rewards.saveReward(reward());
    await game.addRoutinePoints({ date: TODAY, points: 40 });
    const a = await rewards.allocateReward({ rewardId: 'r1', fundingPayday: '2026-01-02' }, TODAY);
    expect(await points()).toMatchObject({ available: 10, reserved: 30 });
    await rewards.cancelAllocation(a.allocation.id, TODAY);
    expect(await points()).toMatchObject({ available: 40, reserved: 0 });
    const b = await rewards.allocateReward({ rewardId: 'r1', fundingPayday: '2026-01-02' }, TODAY);
    await rewards.confirmPurchase(b.allocation.id, TODAY);
    expect(await points()).toMatchObject({ available: 10, reserved: 0, spent: 30 });
  });
});

// ---------------------------------------------------------------------------
// Achievements & cycles
// ---------------------------------------------------------------------------

async function define(name: string, p: Partial<AchievementDefinition> = {}): Promise<AchievementDefinition> {
  const d = { ...ach.newDefinition(), name, reward: 10, ...p };
  d.criteria = p.criteria ?? [{ id: 'c1', kind: 'manual', label: name }];
  await ach.saveDefinition(d);
  return d;
}

/** Ten manual definitions in a draft, activated. Returns the instances by slot. */
async function activeCycle(bonus?: number) {
  const defs: AchievementDefinition[] = [];
  for (let i = 0; i < 10; i++) defs.push(await define(`A${i}`));
  const c = await ach.createDraftCycle(defs.map((d) => d.id), undefined, MONTH);
  if (bonus !== undefined) await ach.updateDraft(c.id, { bonus });
  await ach.activateCycle(c.id);
  const slots = slotInstances(c.id, await db.achievementInstances.where('cycleId').equals(c.id).toArray());
  return { cycle: c, defs, slots: slots.map((s) => s!) };
}

const confirm = async (instId: string) => { await ach.confirmManual(instId, 'c1', true); return ach.evaluateAchievements(); };

describe('Achievement cycles', () => {
  it('a draft activates only when all ten slots are filled', async () => {
    const d = await define('Only one');
    const c = await ach.createDraftCycle([d.id], undefined, MONTH);
    expect(c.bonus).toBe(100);
    await expect(ach.activateCycle(c.id)).rejects.toThrow(/ten/);
    await expect(ach.createDraftCycle([], undefined, MONTH)).rejects.toThrow(/draft cycle already exists/);
  });
  it('only one active cycle at a time', async () => {
    await activeCycle();
    const defs = await db.achievementDefinitions.toArray();
    const c2 = await ach.createDraftCycle(defs.map((d) => d.id), undefined, MONTH);
    await expect(ach.activateCycle(c2.id)).rejects.toThrow(/Another cycle is active/);
  });
  it('awards each achievement once; 9 earned gives no bonus; the 10th gives the bonus once', async () => {
    const { cycle, slots } = await activeCycle(150);
    for (let i = 0; i < 9; i++) await confirm(slots[i].id);
    expect((await points()).earned).toBe(90);
    expect((await db.achievementCycles.get(cycle.id))!.status).toBe('active');
    // Repeated evaluation (refresh, reopen) never awards again.
    await ach.evaluateAchievements(); await ach.evaluateAchievements();
    expect((await points()).earned).toBe(90);
    const out = await confirm(slots[9].id);
    expect(out.earned.length).toBe(1);
    expect(out.completedCycle?.id).toBe(cycle.id);
    const ledger = await db.ledger.toArray();
    expect(ledger.filter((e) => e.type === 'achievement_award').length).toBe(10);
    expect(ledger.filter((e) => e.type === 'cycle_bonus')).toMatchObject([{ points: 150, cycleId: cycle.id, dedupeKey: `cycle-bonus:${MONTH}` }]);
    expect((await points()).earned).toBe(250);
    await Promise.all([ach.evaluateAchievements(), ach.evaluateAchievements()]);
    expect((await points()).earned).toBe(250);
    // Completion never starts a new cycle by itself.
    expect((await db.achievementCycles.toArray()).filter((c) => c.status === 'active' || c.status === 'draft').length).toBe(0);
  });
  it('un-confirming after earning does not revoke or duplicate', async () => {
    const { slots } = await activeCycle();
    await confirm(slots[0].id);
    await expect(ach.confirmManual(slots[0].id, 'c1', false)).rejects.toThrow();
    await ach.evaluateAchievements();
    expect((await points()).earned).toBe(10);
  });
  it('the bonus is stored per cycle and changing the default is never retroactive', async () => {
    const { cycle } = await activeCycle();
    await settings.updateSettings({ defaultCycleBonus: 300 });
    expect((await db.achievementCycles.get(cycle.id))!.bonus).toBe(100);
  });
  it('replace only unearned; reset keeps earned points, awards no bonus', async () => {
    const { cycle, slots } = await activeCycle();
    await confirm(slots[0].id);
    const other = await define('Swap in');
    await expect(ach.replaceInstance(slots[0].id, other.id)).rejects.toThrow(/Earned/);
    await ach.replaceInstance(slots[1].id, other.id);
    const now = slotInstances(cycle.id, await db.achievementInstances.where('cycleId').equals(cycle.id).toArray());
    expect(now[1]!.definitionId).toBe(other.id);
    expect((await db.achievementInstances.get(slots[1].id))!.status).toBe('replaced');
    await ach.resetCycle(cycle.id);
    const c = (await db.achievementCycles.get(cycle.id))!;
    expect(c.status).toBe('reset');
    expect((await db.ledger.toArray()).some((e) => e.type === 'cycle_bonus')).toBe(false);
    expect((await points()).earned).toBe(10);
    expect((await db.achievementInstances.get(slots[0].id))!.status).toBe('earned');
    expect((await db.achievementInstances.get(slots[2].id))!.status).toBe('void');
  });
  it('editing a definition never changes earned history; unearned instances change only when asked', async () => {
    const { slots, defs } = await activeCycle();
    await confirm(slots[0].id);
    await ach.saveDefinition({ ...defs[0], name: 'Renamed', reward: 99 });
    expect((await db.achievementInstances.get(slots[0].id))!.snapshot.name).toBe('A0');
    await ach.saveDefinition({ ...defs[1], name: 'Renamed 1' });
    expect((await db.achievementInstances.get(slots[1].id))!.snapshot.name).toBe('A1');
    await ach.saveDefinition({ ...defs[1], name: 'Renamed 1' }, true);
    expect((await db.achievementInstances.get(slots[1].id))!.snapshot.name).toBe('Renamed 1');
    expect((await db.achievementInstances.get(slots[0].id))!.snapshot.name).toBe('A0');
  });
  it('viewing, previewing, duplicating or reusing never awards points', async () => {
    const { cycle, defs } = await activeCycle();
    const before = await db.ledger.count();
    await ach.duplicateDefinition(defs[0].id);
    await ach.previewActivation(cycle.id);
    await loadAll();
    const d = await ach.createDraftCycle(defs.map((x) => x.id), undefined, MONTH);
    expect(await db.achievementInstances.where('cycleId').equals(d.id).count()).toBe(10);
    expect(await db.ledger.count()).toBe(before);
  });
  it('points target: ordinary earning since activation only, fresh baseline on reuse, unaffected by spending', async () => {
    await seedFinance();
    await game.addRoutinePoints({ date: TODAY, points: 500 }); // before activation: never counts
    await rewards.saveReward({ id: 'r1', name: 'Candle', price: 1000, repeatable: true, retired: false, createdAt: '' });
    const pts = await define('Earn 50', { reward: 5, criteria: [{ id: 'p', kind: 'points', points: 50 }] });
    const fillers: AchievementDefinition[] = [];
    for (let i = 0; i < 9; i++) fillers.push(await define(`F${i}`));
    const c = await ach.createDraftCycle([pts.id, ...fillers.map((f) => f.id)], undefined, MONTH);
    await ach.activateCycle(c.id);
    await tick();
    await game.addRoutinePoints({ date: TODAY, points: 30 });
    const a = await rewards.allocateReward({ rewardId: 'r1', fundingPayday: '2026-01-02' }, TODAY);
    await rewards.confirmPurchase(a.allocation.id, TODAY); // spending does not reduce progress
    await ach.evaluateAchievements();
    const slot0 = () => db.achievementInstances.where('cycleId').equals(c.id).filter((i) => i.slot === 0 && i.status !== 'replaced').first();
    expect((await slot0())!.status).toBe('pending');
    await game.addRoutinePoints({ date: TODAY, points: 20 });
    await ach.evaluateAchievements();
    expect((await slot0())!.status).toBe('earned');
    // Reuse in a new cycle: a fresh baseline, earlier points do not count.
    await ach.resetCycle(c.id);
    const c2 = await ach.createDraftCycle([pts.id, ...fillers.map((f) => f.id)], undefined, MONTH);
    await ach.activateCycle(c2.id);
    await ach.evaluateAchievements();
    const fresh = (await db.achievementInstances.where('cycleId').equals(c2.id).toArray()).find((i) => i.slot === 0)!;
    expect(fresh.status).toBe('pending');
  });
  it('project criteria: count earlier completions or require new ones (chosen per criterion)', async () => {
    const p: Project = { ...game.newProject(), id: 'p1', name: 'Quilt' };
    await game.saveProject(p, []);
    await game.setProjectStatus('p1', 'completed', TODAY);
    const d = await define('Finish quilt', { criteria: [{ id: 'pc', kind: 'projects', projectIds: ['p1'] }] });
    const fillers: AchievementDefinition[] = [];
    for (let i = 0; i < 9; i++) fillers.push(await define(`F${i}`));
    const c = await ach.createDraftCycle([d.id, ...fillers.map((f) => f.id)], undefined, MONTH);
    const inst = (await db.achievementInstances.where('cycleId').equals(c.id).toArray()).find((i) => i.slot === 0)!;
    expect((await ach.previewActivation(c.id))[0].evaluation.criteria[0].priorCompleted).toBe(1);
    await ach.setReuseMode(inst.id, 'pc', 'require_new');
    await ach.activateCycle(c.id);
    await ach.evaluateAchievements();
    expect((await db.achievementInstances.get(inst.id))!.status).toBe('pending');
    // Replace links (draft only) is refused once active.
    await expect(ach.setInstanceLinks(inst.id, 'pc', ['p1'])).rejects.toThrow(/draft/);
  });
  it('replacing links on a draft instance changes only that instance', async () => {
    const d = await define('Projects', { criteria: [{ id: 'pc', kind: 'projects', projectIds: ['a'] }] });
    const c = await ach.createDraftCycle([d.id], undefined, MONTH);
    const inst = (await db.achievementInstances.where('cycleId').equals(c.id).first())!;
    await ach.setInstanceLinks(inst.id, 'pc', ['b', 'c']);
    expect((await db.achievementInstances.get(inst.id))!.snapshot.criteria[0].projectIds).toEqual(['b', 'c']);
    expect((await db.achievementDefinitions.get(d.id))!.criteria[0].projectIds).toEqual(['a']);
  });
  it('backup round-trips achievement records; restoring awards nothing', async () => {
    const { slots } = await activeCycle();
    await ach.confirmManual(slots[0].id, 'c1', true); // confirmed but not yet evaluated
    const b = JSON.parse(JSON.stringify(await exportAll()));
    expect(validateBackup(b).ok).toBe(true);
    expect(b.tables.achievementInstances.length).toBe(10);
    expect(b.tables.subcategories.length).toBe(34);
    const before = await db.ledger.count();
    await replaceAllData(b);
    expect(await db.ledger.count()).toBe(before);
    expect(await db.achievementProgress.count()).toBe(1);
    const twoActive = JSON.parse(JSON.stringify(b));
    twoActive.tables.achievementCycles.push({ ...twoActive.tables.achievementCycles[0], id: 'x' });
    expect(validateBackup(twoActive).ok).toBe(false);
  });
  it('an award is atomic with the instance state (no award without earned, none twice)', async () => {
    const { slots } = await activeCycle();
    await confirm(slots[0].id);
    const e = (await db.ledger.toArray()).find((x) => x.type === 'achievement_award')!;
    expect(e.dedupeKey).toBe(`achievement:${slots[0].definitionId}:${MONTH}`);
    expect((await db.achievementInstances.get(slots[0].id))!.awardEventId).toBe(e.id);
    await expect(mutate(['ledger'], (w) => w.add('ledger', { ...e, id: 'dup', createdAt: nowIso() }))).rejects.toThrow(/duplicate/);
  });
});
