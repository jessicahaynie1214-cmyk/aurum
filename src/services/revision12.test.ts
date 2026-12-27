import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/db';
import { freshDb } from '../test/harness';
import * as ach from './achievements';
import * as hs from './habits';
import * as game from './game';
import { exportAll, replaceAllData, validateBackup } from './backup';
import { reconcile } from './reconcile';
import { migrateRevision12 } from './data';
import { pointBalances } from '../domain/points';
import { evaluateHabitCriterion, periodProgress, validateHabitCriterion, weekStart } from '../domain/habits';
import { slotInstances } from '../domain/achievements';
import { sortActiveProjects } from '../ui/modules/Grimoire';
import { parseHash } from '../ui/App';
import type { AchievementCriterion, AchievementDefinition, Habit, HabitLog, Project } from '../domain/types';

/**
 * Revision 1.2 acceptance tests (§10), on isolated fixtures only.
 * Dates: the cycle month is January 2027; "today" is passed explicitly.
 */
const JAN = '2027-01';
const D = (day: number) => `2027-01-${String(day).padStart(2, '0')}`;
const points = async () => pointBalances(await db.ledger.toArray());
beforeEach(async () => { await freshDb(); });

const habit = (p: Partial<Habit> = {}): Habit => ({ ...hs.newHabit(), name: 'Walk', ...p });
async function makeHabit(p: Partial<Habit> = {}) { const h = habit(p); await hs.saveHabit(h); return h; }

async function define(name: string, p: Partial<AchievementDefinition> = {}): Promise<AchievementDefinition> {
  const d: AchievementDefinition = { ...ach.newDefinition(), name, reward: 10, criteria: [{ id: 'c1', kind: 'manual', label: 'Do it' }], ...p };
  await ach.saveDefinition(d);
  return d;
}
async function fillers(n: number) { const out: AchievementDefinition[] = []; for (let i = 0; i < n; i++) out.push(await define(`F${i}`)); return out; }
async function janCycle(first: AchievementDefinition[], today = D(15), bonus?: number) {
  const rest = await fillers(10 - first.length);
  const c = await ach.createDraftCycle([...first, ...rest].map((d) => d.id), undefined, JAN);
  if (bonus !== undefined) await ach.updateDraft(c.id, { bonus });
  await ach.activateCycle(c.id, today);
  const slots = () => db.achievementInstances.where('cycleId').equals(c.id).toArray().then((x) => slotInstances(c.id, x).map((s) => s!));
  return { cycle: c, slots, rest };
}
const confirmAll = async (cycleId: string, from = 0, today = D(15)) => {
  for (const i of slotInstances(cycleId, await db.achievementInstances.where('cycleId').equals(cycleId).toArray()).slice(from)) {
    if (i && i.status === 'pending' && i.snapshot.criteria[0].kind === 'manual') await ach.confirmManual(i.id, 'c1', true);
  }
  return ach.evaluateAchievements(today);
};

// ---------------------------------------------------------------------------
// 1. Migration / restore (synthetic; the real-backup run is in migration.test.ts)
// ---------------------------------------------------------------------------

describe('1. migration and restore', () => {
  it('the settings migration is idempotent and restore re-run adds no data or awards', async () => {
    expect(await migrateRevision12()).toBe(false); // already applied on a fresh database
    const h = await makeHabit();
    await hs.toggleCheck(h.id, D(2), true, D(15));
    const d = await define('Walk twice', { criteria: [{ id: 'h', kind: 'habits', habitIds: [h.id], measure: 'sessions', target: 1 }] });
    const { cycle } = await janCycle([d]);
    await ach.evaluateAchievements(D(15));
    const before = reconcile(await exportAll());
    const file = JSON.parse(JSON.stringify(await exportAll()));
    expect(validateBackup(file).ok).toBe(true);
    expect(file.tables.habits.length).toBe(1);
    expect(file.tables.habitLogs.length).toBe(1);
    for (let k = 0; k < 2; k++) {
      await replaceAllData(file);
      await ach.evaluateAchievements(D(15));
      const after = reconcile(await exportAll());
      expect(after.counts).toEqual(before.counts);
      expect(after.points).toEqual(before.points);
      expect(after.awardEvents).toBe(before.awardEvents);
      expect(after.brokenLinks).toEqual([]);
    }
    expect((await db.achievementCycles.get(cycle.id))!.status).toBe('active');
  });
  it('backup validation refuses duplicate checkbox entries and invalid months', async () => {
    const file = JSON.parse(JSON.stringify(await exportAll()));
    file.tables.habitLogs = [{ id: 'h:2027-01-01', habitId: 'h', date: '2027-01-01', value: 1, createdAt: '' }, { id: 'h:2027-01-01', habitId: 'h', date: '2027-01-01', value: 1, createdAt: '' }];
    expect(validateBackup(file).ok).toBe(false);
    file.tables.habitLogs = [];
    file.tables.achievementCycles = [{ id: 'c', sequence: 1, status: 'draft', bonus: 0, createdAt: '', month: '2027-13' }];
    expect(validateBackup(file).errors.join()).toMatch(/invalid month/);
  });
});

// ---------------------------------------------------------------------------
// 2–3. Navigation and old links
// ---------------------------------------------------------------------------

describe('2–3. navigation and old links', () => {
  it('old Destiny and Grimoire links resolve to the Oracle and Quests', () => {
    expect(parseHash('#/destiny')).toEqual({ route: 'oracle', sub: 'weekly' });
    expect(parseHash('#/destiny/quarterly')).toEqual({ route: 'oracle', sub: 'quarterly' });
    expect(parseHash('#/destiny/all')).toEqual({ route: 'oracle', sub: 'all' });
    expect(parseHash('#/grimoire')).toEqual({ route: 'quests', sub: null });
    expect(parseHash('#/grimoire/ledger')).toEqual({ route: 'quests', sub: 'ledger' });
    expect(parseHash('#/oracle/income')).toEqual({ route: 'oracle', sub: 'income' });
    expect(parseHash('#/nowhere')).toEqual({ route: 'treasury', sub: null });
  });
});

// ---------------------------------------------------------------------------
// 4. Habit tracking
// ---------------------------------------------------------------------------

describe('4. habit tracking', () => {
  it('checkbox: one record per date; a repeated tap cannot increase the count; undo works', async () => {
    const h = await makeHabit();
    await hs.toggleCheck(h.id, D(3), true, D(15));
    await hs.toggleCheck(h.id, D(3), true, D(15));
    expect(await db.habitLogs.count()).toBe(1);
    await hs.toggleCheck(h.id, D(3), false, D(15));
    expect(await db.habitLogs.count()).toBe(0);
  });
  it('numeric: several sessions a day; completed dates use the daily amount', async () => {
    const h = await makeHabit({ name: 'Read', mode: 'numeric', unit: 'pages', dailyThreshold: 20 });
    await hs.addSession(h.id, D(4), 10, undefined, D(15));
    await hs.addSession(h.id, D(4), 15, undefined, D(15));
    await hs.addSession(h.id, D(5), 5, undefined, D(15));
    const logs = await db.habitLogs.toArray();
    const p = periodProgress((await db.habits.get(h.id))!, logs, D(1), D(31), D(15));
    expect(p).toMatchObject({ sessions: 3, completedDates: 1, total: 30 });
    await expect(hs.addSession(h.id, D(5), 0, undefined, D(15))).rejects.toThrow(/greater than zero/);
  });
  it('future dates are refused; backdating and editing change progress', async () => {
    const h = await makeHabit({ mode: 'numeric', unit: 'min' });
    await expect(hs.toggleCheck(h.id, D(16), true, D(15))).rejects.toThrow();
    await expect(hs.addSession(h.id, D(16), 5, undefined, D(15))).rejects.toThrow(/future/);
    await hs.addSession(h.id, '2026-12-01', 30, undefined, D(15)); // backdated
    const [l] = await db.habitLogs.toArray();
    await hs.updateSession(l.id, { value: 45, date: D(2) }, D(15));
    expect((await db.habitLogs.get(l.id))!).toMatchObject({ value: 45, date: D(2) });
    await expect(hs.updateSession(l.id, { date: D(20) }, D(15))).rejects.toThrow(/future/);
  });
  it('schedules: daily, selected weekdays, weekly and monthly targets', async () => {
    const wk = habit({ schedule: 'weekdays', weekdays: [1, 3, 5] });
    expect(periodProgress(wk, [], '2027-01-04', '2027-01-10', D(31)).goal).toBe(3); // Mon, Wed, Fri
    expect(periodProgress(habit({ schedule: 'daily' }), [], '2027-01-04', '2027-01-10', D(31)).goal).toBe(7);
    expect(periodProgress(habit({ schedule: 'weekly', target: 3 }), [], '2027-01-04', '2027-01-10', D(31))).toMatchObject({ goal: 3, goalUnit: 'sessions' });
    expect(periodProgress(habit({ schedule: 'monthly', target: 12 }), [], D(1), D(31), D(31)).goal).toBe(12);
    await expect(hs.saveHabit(habit({ schedule: 'weekdays', weekdays: [] }))).rejects.toThrow(/weekday/);
    await expect(hs.saveHabit(habit({ schedule: 'weekly' }))).rejects.toThrow(/target/);
    await expect(hs.saveHabit(habit({ mode: 'numeric' }))).rejects.toThrow(/unit/);
    expect(weekStart('2027-01-07', 1)).toBe('2027-01-04'); // Monday
  });
  it('paused and archived habits keep history; archived habits take no new entries; no points', async () => {
    const h = await makeHabit();
    await hs.toggleCheck(h.id, D(1), true, D(15));
    await hs.setHabitStatus(h.id, 'paused');
    await hs.toggleCheck(h.id, D(2), true, D(15));
    await hs.setHabitStatus(h.id, 'archived');
    await expect(hs.toggleCheck(h.id, D(3), true, D(15))).rejects.toThrow(/archived/);
    expect(await db.habitLogs.count()).toBe(2);
    await expect(hs.deleteHabit(h.id)).rejects.toThrow(/Archive/);
    await expect(hs.saveHabit({ ...(await db.habits.get(h.id))!, mode: 'numeric', unit: 'x' })).rejects.toThrow(/tracking type/);
    expect(await db.ledger.count()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 5. Linked habit criteria
// ---------------------------------------------------------------------------

describe('5. habit criteria', () => {
  const H1: Habit = { ...habit(), id: 'h1' };
  const H2: Habit = { ...habit({ name: 'Stretch' }), id: 'h2' };
  const N1: Habit = { ...habit({ name: 'Run', mode: 'numeric', unit: 'km' }), id: 'n1' };
  const N2: Habit = { ...habit({ name: 'Swim', mode: 'numeric', unit: 'minutes' }), id: 'n2' };
  const log = (habitId: string, date: string, value = 1, id = `${habitId}:${date}:${value}:${Math.random()}`): HabitLog => ({ id, habitId, date, value, createdAt: '' });
  const win = { start: D(1), end: D(31) };
  const run = (c: Partial<AchievementCriterion>, logs: HabitLog[], w = win) => evaluateHabitCriterion({ id: 'c', kind: 'habits', ...c }, [H1, H2, N1, N2], logs, w, 1);

  it('sessions, distinct dates, consecutive days and quantities', () => {
    const logs = [log('n1', D(1), 3), log('n1', D(1), 2), log('n1', D(2), 4), log('n1', D(4), 1)];
    expect(run({ habitIds: ['n1'], measure: 'sessions', target: 4 }, logs).met).toBe(true);
    expect(run({ habitIds: ['n1'], measure: 'dates', target: 3 }, logs)).toMatchObject({ met: true, done: 3 });
    expect(run({ habitIds: ['n1'], measure: 'dates', target: 4 }, logs).met).toBe(false);
    expect(run({ habitIds: ['n1'], measure: 'consecutive', target: 2 }, logs).met).toBe(true);
    expect(run({ habitIds: ['n1'], measure: 'consecutive', target: 3 }, logs).met).toBe(false);
    expect(run({ habitIds: ['n1'], measure: 'quantity', target: 10, unit: 'km' }, logs)).toMatchObject({ met: true, done: 10 });
  });
  it('weekly minimum × N weeks, Monday–Sunday, only days inside the month', () => {
    // Jan 2027: Fri 1 – Sun 3 is a partial week; then Mon 4 – Sun 10 …
    const logs = [log('h1', D(2)), log('h1', D(3)), log('h1', D(4)), log('h1', D(6)), log('h1', D(12)), log('h1', D(13)), log('h1', '2026-12-31')];
    const r = run({ habitIds: ['h1'], measure: 'weekly', perWeek: 2, target: 3 }, logs);
    expect(r).toMatchObject({ met: true, done: 3 });
    expect(run({ habitIds: ['h1'], measure: 'weekly', perWeek: 3, target: 1 }, logs).met).toBe(false); // the Dec 31 log is outside the month
  });
  it('multiple habits: each vs combined; units validated', () => {
    const logs = [log('h1', D(1)), log('h1', D(2)), log('h2', D(1))];
    expect(run({ habitIds: ['h1', 'h2'], measure: 'sessions', target: 2, combine: 'each' }, logs).met).toBe(false);
    expect(run({ habitIds: ['h1', 'h2'], measure: 'sessions', target: 3, combine: 'combined' }, logs).met).toBe(true);
    expect(run({ habitIds: ['h1', 'h2'], measure: 'dates', target: 2, combine: 'combined' }, logs).met).toBe(true); // D1 counted once
    expect(run({ habitIds: ['h1', 'h2'], measure: 'dates', target: 3, combine: 'combined' }, logs).met).toBe(false);
    expect(validateHabitCriterion({ id: 'c', kind: 'habits', habitIds: ['n1', 'n2'], measure: 'quantity', target: 5, combine: 'combined' }, [N1, N2])).toMatch(/different units/);
    expect(validateHabitCriterion({ id: 'c', kind: 'habits', habitIds: ['h1'], measure: 'quantity', target: 5 }, [H1])).toMatch(/numeric/);
    expect(validateHabitCriterion({ id: 'c', kind: 'habits', habitIds: ['h1', 'h2'], measure: 'sessions', target: 5 }, [H1, H2])).toMatch(/each habit/);
  });
  it('logs from the start of the month before activation count; other months and the future do not', async () => {
    const h = await makeHabit();
    await hs.toggleCheck(h.id, '2026-12-31', true, D(15));
    await hs.toggleCheck(h.id, D(1), true, D(15)); // before a mid-month activation
    await hs.toggleCheck(h.id, D(2), true, D(15));
    const d = await define('Twice', { reward: 7, criteria: [{ id: 'h', kind: 'habits', habitIds: [h.id], measure: 'dates', target: 3 }] });
    const { slots } = await janCycle([d], D(15));
    await ach.evaluateAchievements(D(15));
    expect((await slots())[0].status).toBe('pending'); // only 2 dates in January
    await hs.toggleCheck(h.id, D(14), true, D(15));
    await ach.evaluateAchievements(D(15));
    expect((await slots())[0].status).toBe('earned');
    expect((await points()).earned).toBe(7);
  });
  it('ALL / ANY with habit and older criteria; older criteria and reuse settings unchanged', async () => {
    const h = await makeHabit();
    const p: Project = { ...game.newProject(), id: 'p1', name: 'Quilt' };
    await game.saveProject(p, []);
    const any = await define('Either', { logic: 'any', criteria: [{ id: 'h', kind: 'habits', habitIds: [h.id], measure: 'sessions', target: 5 }, { id: 'pc', kind: 'projects', projectIds: ['p1'] }] });
    const all = await define('Both', { logic: 'all', criteria: [{ id: 'h', kind: 'habits', habitIds: [h.id], measure: 'sessions', target: 1 }, { id: 'pc', kind: 'projects', projectIds: ['p1'] }] });
    const { slots } = await janCycle([any, all], D(15));
    await hs.toggleCheck(h.id, D(1), true, D(15));
    await game.setProjectStatus('p1', 'completed', D(15));
    await ach.evaluateAchievements(D(15));
    const s = await slots();
    expect(s[0].status).toBe('earned');
    expect(s[1].status).toBe('earned');
  });
});

// ---------------------------------------------------------------------------
// 6. Awards
// ---------------------------------------------------------------------------

describe('6. awards', () => {
  it('automatic, once; zero-point badges work; nine give no bonus; the tenth gives it once', async () => {
    const zero = await define('Zero', { reward: 0 });
    const { cycle, slots } = await janCycle([zero], D(15), 150);
    await ach.confirmManual((await slots())[0].id, 'c1', true);
    for (let k = 0; k < 3; k++) await ach.evaluateAchievements(D(15));
    expect((await slots())[0].status).toBe('earned');
    expect((await points()).earned).toBe(0);
    await confirmAll(cycle.id, 1);
    expect((await db.achievementCycles.get(cycle.id))!.status).toBe('completed');
    const bonus = (await db.ledger.toArray()).filter((e) => e.type === 'cycle_bonus');
    expect(bonus).toMatchObject([{ points: 150, dedupeKey: `cycle-bonus:${JAN}` }]);
    for (let k = 0; k < 3; k++) await ach.evaluateAchievements(D(16));
    expect((await points()).earned).toBe(90 + 150);
  });
  it('nine earned give no bonus', async () => {
    const { cycle, slots } = await janCycle([]);
    const s = await slots();
    for (let i = 0; i < 9; i++) await ach.confirmManual(s[i].id, 'c1', true);
    await ach.evaluateAchievements(D(15));
    expect((await db.ledger.toArray()).some((e) => e.type === 'cycle_bonus')).toBe(false);
    expect((await db.achievementCycles.get(cycle.id))!.status).toBe('active');
  });
});

// ---------------------------------------------------------------------------
// 7. Cycle lifecycle
// ---------------------------------------------------------------------------

describe('7. monthly cycle lifecycle', () => {
  it('ten slots, a month, activation only during that month, one active, no duplicate definitions', async () => {
    const defs = await fillers(10);
    const c = await ach.createDraftCycle(defs.map((d) => d.id));
    await expect(ach.activateCycle(c.id, D(15))).rejects.toThrow(/month/);
    await ach.updateDraft(c.id, { month: JAN });
    await expect(ach.activateCycle(c.id, '2026-12-27')).rejects.toThrow(/later month/); // future draft not activated early
    await expect(ach.activateCycle(c.id, '2027-02-01')).rejects.toThrow(/ended/);
    await expect(ach.setDraftSlot(c.id, 0, defs[1].id)).rejects.toThrow(/already in this cycle/);
    await ach.setDraftSlot(c.id, 0, null);
    await expect(ach.activateCycle(c.id, D(1))).rejects.toThrow(/ten/);
    await ach.setDraftSlot(c.id, 0, defs[0].id);
    await ach.activateCycle(c.id, D(1));
    const d2 = await ach.createDraftCycle(defs.map((d) => d.id), undefined, '2027-02'); // next month's draft is allowed
    await expect(ach.activateCycle(d2.id, D(20))).rejects.toThrow();
    expect((await db.achievementCycles.toArray()).filter((x) => x.status === 'active').length).toBe(1);
  });
  it('an unfinished month closes as incomplete whenever the app is reopened: no bonus, no penalty, awards kept', async () => {
    const { cycle, slots } = await janCycle([], D(15));
    const s = await slots();
    for (let i = 0; i < 4; i++) await ach.confirmManual(s[i].id, 'c1', true);
    await ach.evaluateAchievements(D(20));
    // Confirmed on the 31st but not evaluated before the month ended …
    await ach.confirmManual(s[4].id, 'c1', true);
    const before = await points();
    const out = await ach.evaluateAchievements('2027-03-09'); // reopened weeks later
    expect(out.closed.map((c) => c.id)).toEqual([cycle.id]);
    const c = (await db.achievementCycles.get(cycle.id))!;
    expect(c.status).toBe('incomplete');
    expect(c.bonusEventId).toBeUndefined();
    const after = await slots();
    expect(after.filter((i) => i.status === 'earned').length).toBe(5); // the in-month confirmation still counts
    expect(after.filter((i) => i.status === 'void').length).toBe(5);
    expect((await points()).earned).toBe(before.earned + 10);
    expect((await db.ledger.toArray()).every((e) => e.points >= 0)).toBe(true); // no penalty
    // Closed cycles are never reopened or awarded from later edits.
    await ach.evaluateAchievements('2027-03-10');
    expect((await db.achievementCycles.get(cycle.id))!.status).toBe('incomplete');
    await expect(ach.confirmManual(after[6].id, 'c1', true)).rejects.toThrow();
  });
  it('activity after the month end never counts for that month', async () => {
    const h = await makeHabit();
    const d = await define('Once', { criteria: [{ id: 'h', kind: 'habits', habitIds: [h.id], measure: 'sessions', target: 1 }] });
    const { slots } = await janCycle([d], D(31));
    await hs.toggleCheck(h.id, '2027-02-01', true, '2027-02-01');
    await ach.evaluateAchievements('2027-02-01');
    expect((await slots())[0].status).toBe('void');
  });
  it('early completion waits for next month; no second bonus or activation in the same month', async () => {
    const defs = await fillers(10);
    const c = await ach.createDraftCycle(defs.map((d) => d.id), undefined, JAN);
    await ach.activateCycle(c.id, D(5));
    await confirmAll(c.id, 0, D(10));
    expect((await db.achievementCycles.get(c.id))!.status).toBe('completed');
    const again = await ach.createDraftCycle(defs.map((d) => d.id), undefined, JAN);
    await expect(ach.activateCycle(again.id, D(12))).rejects.toThrow(/already been completed/);
    await ach.updateDraft(again.id, { month: '2027-02' });
    await ach.activateCycle(again.id, '2027-02-01');
    expect((await db.achievementCycles.get(again.id))!.status).toBe('active');
  });
  it('reset keeps history; a replacement cycle in the same month never pays a definition or the bonus twice', async () => {
    const a = await define('A', { reward: 20 });
    const { cycle, slots, rest } = await janCycle([a], D(5), 100);
    await ach.confirmManual((await slots())[0].id, 'c1', true);
    await ach.evaluateAchievements(D(5));
    expect((await points()).earned).toBe(20);
    await ach.resetCycle(cycle.id);
    expect((await slots())[0].status).toBe('earned'); // history kept
    const c2 = await ach.createDraftCycle([a, ...rest].map((d) => d.id), undefined, JAN);
    await ach.activateCycle(c2.id, D(6));
    await confirmAll(c2.id, 0, D(7));
    const s2 = slotInstances(c2.id, await db.achievementInstances.where('cycleId').equals(c2.id).toArray());
    expect(s2[0]).toMatchObject({ status: 'earned', alreadyPaid: true });
    const ledger = await db.ledger.toArray();
    expect(ledger.filter((e) => e.type === 'achievement_award' && e.note === 'A').length).toBe(1);
    // The first cycle paid A and F0–F8 never; now 9 new + bonus.
    expect((await points()).earned).toBe(20 + 9 * 10 + 100);
    expect(ledger.filter((e) => e.type === 'cycle_bonus').length).toBe(1);
  });
  it('replace only unearned instances, never with an achievement already in the cycle', async () => {
    const { slots, rest } = await janCycle([]);
    const s = await slots();
    await ach.confirmManual(s[0].id, 'c1', true);
    await ach.evaluateAchievements(D(15));
    const extra = await define('Extra');
    await expect(ach.replaceInstance(s[0].id, extra.id)).rejects.toThrow(/Earned/);
    await expect(ach.replaceInstance(s[1].id, rest[2].id)).rejects.toThrow(/already in this cycle/);
    await ach.replaceInstance(s[1].id, extra.id);
    expect((await db.achievementInstances.get(s[1].id))!.status).toBe('replaced');
  });
  it('an active cycle without a month (from before 1.2) can return to a draft for a later month', async () => {
    const defs = await fillers(10);
    const c = await ach.createDraftCycle(defs.map((d) => d.id), undefined, JAN);
    await ach.activateCycle(c.id, D(1));
    await db.achievementCycles.update(c.id, { month: undefined }); // simulate a 1.1 cycle
    await ach.assignMonthToActive(c.id, '2027-02', D(20));
    expect((await db.achievementCycles.get(c.id))!).toMatchObject({ status: 'draft', month: '2027-02' });
    expect(await db.achievementInstances.where('cycleId').equals(c.id).count()).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// 8. Corrections
// ---------------------------------------------------------------------------

describe('8. corrections', () => {
  it('a corrected habit entry is flagged for review; reversal needs explicit action and is linked; no duplicate on requalifying', async () => {
    const h = await makeHabit();
    const d = await define('Twice', { reward: 30, criteria: [{ id: 'h', kind: 'habits', habitIds: [h.id], measure: 'sessions', target: 2 }] });
    const { slots } = await janCycle([d]);
    await hs.toggleCheck(h.id, D(1), true, D(15));
    await hs.toggleCheck(h.id, D(2), true, D(15));
    await ach.evaluateAchievements(D(15));
    const inst = (await slots())[0];
    expect(inst.status).toBe('earned');
    expect((await points()).available).toBe(30);
    // Correct an invalid entry: nothing is debited automatically.
    await hs.toggleCheck(h.id, D(2), false, D(15));
    await ach.evaluateAchievements(D(15));
    expect((await points()).available).toBe(30);
    const ctx = await ach.achievementEvalContext(D(15));
    const all = { achievementInstances: await db.achievementInstances.toArray(), achievementCycles: await db.achievementCycles.toArray() };
    const items = ach.reviewItems(all, ctx);
    expect(items).toMatchObject([{ kind: 'no_longer_qualifies', points: 30 }]);
    // Keep: the item disappears until evidence changes again.
    await ach.keepAward(inst.id, items[0].signature);
    expect(ach.reviewItems({ ...all, achievementInstances: await db.achievementInstances.toArray() }, ctx)).toEqual([]);
    // Reverse (explicit).
    await ach.reverseAward(inst.id, { includeBonus: false }, D(15));
    const ledger = await db.ledger.toArray();
    const award = ledger.find((e) => e.type === 'achievement_award')!;
    const corr = ledger.find((e) => e.type === 'correction')!;
    expect(corr).toMatchObject({ points: -30, correctsEventId: award.id });
    expect((await points()).available).toBe(0);
    // Requalify: shown as "qualifies again", never paid as a new award.
    await hs.toggleCheck(h.id, D(3), true, D(15));
    await ach.evaluateAchievements(D(15));
    expect((await db.ledger.toArray()).filter((e) => e.type === 'achievement_award').length).toBe(1);
    const again = ach.reviewItems({ achievementInstances: await db.achievementInstances.toArray(), achievementCycles: await db.achievementCycles.toArray() }, await ach.achievementEvalContext(D(15)));
    expect(again).toMatchObject([{ kind: 'qualifies_again' }]);
    await ach.reinstateAward(inst.id, D(15));
    expect((await points()).available).toBe(30);
    expect((await db.achievementInstances.get(inst.id))!.awardState).toBe('reinstated');
  });
  it('a reversal that would make available points negative needs a second confirmation; reservations are untouched', async () => {
    const d = await define('Big', { reward: 50 });
    const { slots } = await janCycle([d]);
    await ach.confirmManual((await slots())[0].id, 'c1', true);
    await ach.evaluateAchievements(D(15));
    await game.addCorrection(-40, 'test', D(15));
    expect((await points()).available).toBe(10);
    await expect(ach.reverseAward((await slots())[0].id, { includeBonus: false }, D(15))).rejects.toThrow(/negative/);
    expect((await db.achievementInstances.get((await slots())[0].id))!.awardState).toBe('paid'); // nothing recorded
    await ach.reverseAward((await slots())[0].id, { includeBonus: false, allowNegative: true }, D(15));
    expect((await points()).available).toBe(-40);
    expect((await points()).reserved).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 9. Projects
// ---------------------------------------------------------------------------

describe('9. project order', () => {
  const p = (id: string, deadline: string | undefined, createdAt: string): Project => ({ ...game.newProject(), id, name: id, deadline, createdAt });
  it('overdue first (oldest first), then today and future ascending, undated last, ties by creation', () => {
    const today = '2027-01-15';
    const list = [
      p('undated-b', undefined, '2026-01-02'), p('future', '2027-02-01', '2026-01-01'), p('today', today, '2026-01-01'),
      p('overdue-new', '2027-01-10', '2026-01-01'), p('undated-a', undefined, '2026-01-01'), p('overdue-old', '2026-12-01', '2026-01-05'),
      p('today-later', today, '2026-02-01'),
    ];
    expect(sortActiveProjects(list, today).map((x) => x.id)).toEqual(['overdue-old', 'overdue-new', 'today', 'today-later', 'future', 'undated-a', 'undated-b']);
  });
});

// ---------------------------------------------------------------------------
// 11. Achievement library
// ---------------------------------------------------------------------------

describe('11. achievement library', () => {
  it('recurring badge earned in two months: one definition, two earned records; one-time hidden and not awarded again', async () => {
    const rec = await define('Monthly walk', { kind: 'recurring', element: 'fire', reward: 0 });
    const once = await define('First 5k', { kind: 'one_time', element: 'fire', reward: 25 });
    const { cycle } = await janCycle([rec, once], D(2));
    await confirmAll(cycle.id, 0, D(3));
    expect(ach.earnedRecords(rec.id, await db.achievementInstances.toArray()).length).toBe(1); // zero-point counts
    const defsFeb = await db.achievementDefinitions.toArray();
    const all = await db.achievementInstances.toArray();
    expect(ach.eligibility(defsFeb.find((d) => d.id === once.id)!, all)).toBe('one_time_earned');
    await expect((async () => { const c = await ach.createDraftCycle([], undefined, '2027-02'); await ach.setDraftSlot(c.id, 0, once.id); })()).rejects.toThrow(/one-time/);
    const draft = (await db.achievementCycles.toArray()).find((c) => c.status === 'draft')!;
    await ach.discardDraft(draft.id);
    const feb = await ach.createDraftCycle([rec.id, ...(await fillers(9)).map((d) => d.id)], undefined, '2027-02');
    await ach.activateCycle(feb.id, '2027-02-01');
    await confirmAll(feb.id, 0, '2027-02-02');
    const records = ach.earnedRecords(rec.id, await db.achievementInstances.toArray());
    expect(records.length).toBe(2);
    expect(new Set(records.map((r) => r.cycleId)).size).toBe(2);
    expect((await db.ledger.toArray()).filter((e) => e.note === 'First 5k').length).toBe(1);
  });
  it('subcategories, favorites and archive never change instances, snapshots or points', async () => {
    await ach.saveAchievementCategory({ id: 'cat1', element: 'water', name: 'Home', order: 1 });
    await expect(ach.saveAchievementCategory({ id: 'cat2', element: 'water', name: 'home' } as any)).rejects.toThrow(/already exists/);
    const d = await define('Tidy', { element: 'water', categoryId: 'cat1' });
    await expect(define('Bad', { element: 'fire', categoryId: 'cat1' })).rejects.toThrow(/another element/);
    const { slots } = await janCycle([d]);
    await ach.confirmManual((await slots())[0].id, 'c1', true);
    await ach.evaluateAchievements(D(15));
    const snap = JSON.stringify(await slots());
    const pts = await points();
    await ach.setFavorite(d.id, true);
    await ach.setArchived(d.id, true);
    await ach.setArchived(d.id, false);
    await ach.deleteAchievementCategory('cat1');
    expect((await db.achievementDefinitions.get(d.id))!).toMatchObject({ favorite: true, archived: false, element: 'water' });
    expect((await db.achievementDefinitions.get(d.id))!.categoryId).toBeUndefined();
    expect(JSON.stringify(await slots())).toBe(snap);
    expect(await points()).toEqual(pts);
  });
  it('unclassified definitions stay editable and are never auto-classified', async () => {
    const d = await define('Legacy thing');
    expect((await db.achievementDefinitions.get(d.id))!.element).toBeUndefined();
    await ach.saveDefinition({ ...(await db.achievementDefinitions.get(d.id))!, name: 'Legacy thing (edited)' });
    const after = (await db.achievementDefinitions.get(d.id))!;
    expect(after.name).toBe('Legacy thing (edited)');
    expect(after.element).toBeUndefined();
  });
});
