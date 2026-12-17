import { describe, expect, it } from 'vitest';
import { addMonths, quartersBetween } from './dates';
import { parseMoney, roundCents, formatMoney } from './money';
import { intervalDates, monthlyDates, paydaysBetween } from './schedule';
import { paycheckPlan, paycheckRows, earliestSufficientUnallocated, planFromRow } from './paychecks';
import { evaluateInstance, pointsEarnedSince, slotInstances, snapshotOf } from './achievements';
import { analyseGoal, contributionOn, wouldCreateCycle, prerequisitesMet, quarterlyMilestones, linkConflicts } from './goals';
import { pointBalances, rewardPointCost, rewardState } from './points';
import { computeMetrics, overAllocatedAccounts, ytdBaseline } from './metrics';
import { acct, salary } from '../test/fixtures';
import type { AchievementDefinition, AchievementInstance, BudgetAllocation, FinancialGoal, PointLedgerEvent, Project } from './types';

describe('money & dates', () => {
  it('parses and rounds money as integer cents', () => {
    expect(parseMoney('1,234.56')).toBe(123456);
    expect(parseMoney('$12')).toBe(1200);
    expect(parseMoney('(30.00)')).toBe(-3000);
    expect(parseMoney('0.105')).toBe(11);
    expect(parseMoney('abc')).toBeNull();
    expect(roundCents(2.5)).toBe(3);
    expect(roundCents(-2.5)).toBe(-3);
    expect(formatMoney(123456)).toBe('$1,234.56');
  });
  it('clamps months without drifting', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(monthlyDates('2026-01-31', 1, '2026-01-01', '2026-04-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  });
  it('lists quarters', () => {
    expect(quartersBetween('2026-02-10', '2026-08-01').map((q) => q.key)).toEqual(['2026-Q1', '2026-Q2', '2026-Q3']);
  });
});

describe('biweekly pay', () => {
  it('uses a 14-day recurrence and produces three-paycheck months', () => {
    const days = paydaysBetween([salary()], new Map(), '2026-01-01', '2026-12-31');
    expect(days.length).toBe(26);
    for (let i = 1; i < days.length; i++) expect((Date.parse(days[i]) - Date.parse(days[i - 1])) / 864e5).toBe(14);
    const byMonth: Record<string, number> = {};
    days.forEach((d) => (byMonth[d.slice(0, 7)] = (byMonth[d.slice(0, 7)] ?? 0) + 1));
    expect(Object.values(byMonth).filter((n) => n === 3).length).toBe(2); // Jan & Jul 2026
    expect(byMonth['2026-01']).toBe(3);
  });
  it('extends backward from the anchor and honours payday adjustments', () => {
    expect(intervalDates('2026-01-16', 14, '2026-01-01', '2026-01-31', true)).toEqual(['2026-01-02', '2026-01-16', '2026-01-30']);
    const ov = new Map([['sal:2026-01-16', { id: 'sal:2026-01-16', scheduleId: 'sal', scheduledDate: '2026-01-16', actualDate: '2026-01-15', status: 'planned' as const }]]);
    expect(paydaysBetween([salary()], ov, '2026-01-10', '2026-01-20')).toEqual(['2026-01-15']);
  });
});

describe('goals', () => {
  const paydays = paydaysBetween([salary()], new Map(), '2025-12-01', '2027-12-31');
  const fundAcct = acct({ id: 'sav', type: 'savings', balance: 300000 });
  const funds = [{ id: 'ef', accountId: 'sav', name: 'Emergency', balance: 100000, isEmergency: true, active: true }];
  const goal = (p: Partial<FinancialGoal> = {}): FinancialGoal => ({
    id: 'g1', name: 'EF', type: 'emergency_fund', targetAmount: 360000, startingAmount: 0, startDate: '2026-01-01', targetDate: '2026-12-31',
    period: 'annual', priority: 1, mandatory: true, link: { kind: 'fund', fundId: 'ef' }, status: 'active', createdAt: '', ...p,
  });
  const ctx = { today: '2026-01-01', accounts: [fundAcct], funds, deps: [], goals: [] as FinancialGoal[], paydays };
  it('progress updates from linked fund', () => {
    const a = analyseGoal(goal(), ctx);
    expect(a.progress).toBe(100000);
    const b = analyseGoal(goal(), { ...ctx, funds: [{ ...funds[0], balance: 200000 }] });
    expect(b.progress).toBe(200000);
    expect(b.linked).toBe(true);
    expect(b.calculatedPerPaycheck).toBe(Math.ceil(160000 / 26));
  });
  it('recalculates neutrally later in the year and keeps the user override', () => {
    const mid = { ...ctx, today: '2026-07-01' };
    const a = analyseGoal(goal({ contributionOverride: 1000 }), mid);
    expect(a.calculatedPerPaycheck).toBe(Math.ceil(260000 / a.eligiblePaydays.length));
    expect(a.contribution).toBe(1000);
    expect(Object.keys(a)).not.toContain('status');
    expect(contributionOn(a, a.eligiblePaydays[0])).toBe(1000);
    expect(contributionOn(a, '2027-02-05')).toBe(0);
  });
  it('unlinked goals use manual progress; no target date means no calculated amount', () => {
    const a = analyseGoal(goal({ link: { kind: 'none' }, manualProgress: 50000, targetDate: undefined }), ctx);
    expect(a.linked).toBe(false);
    expect(a.progress).toBe(50000);
    expect(a.calculatedPerPaycheck).toBeNull();
    expect(a.contribution).toBe(0);
    expect(a.milestones).toEqual([]);
    expect(analyseGoal(goal({ link: { kind: 'none' }, targetDate: undefined, contributionOverride: 2500 }), ctx).contribution).toBe(2500);
  });
  it('dependencies activate and cycles are rejected', () => {
    const g2 = goal({ id: 'g2' });
    const deps = [{ id: 'd', goalId: 'g2', dependsOnGoalId: 'g1' }];
    expect(prerequisitesMet(g2, deps, [goal()])).toBe(false);
    expect(prerequisitesMet(g2, deps, [goal({ status: 'completed' })])).toBe(true);
    expect(wouldCreateCycle(deps, 'g1', 'g2')).toBe(true);
    expect(wouldCreateCycle(deps, 'g3', 'g1')).toBe(false);
    expect(wouldCreateCycle([], 'g1', 'g1')).toBe(true);
  });
  it('quarterly milestones end at the target', () => {
    const m = quarterlyMilestones(goal({ startDate: '2026-03-15' }), paydays, 0, 360000);
    expect(m.map((x) => x.label)).toEqual(['2026-Q1', '2026-Q2', '2026-Q3', '2026-Q4']);
    expect(m[3].plannedCumulative).toBe(360000);
    expect(m[0].plannedCumulative).toBeLessThan(m[1].plannedCumulative);
  });
  it('prevents two goals on one fund', () => {
    expect(linkConflicts([goal(), goal({ id: 'g2', name: 'Other' })]).length).toBe(1);
  });
  it('debt goal progress from reduction', () => {
    const c = acct({ id: 'cc', type: 'credit_card', balance: 300000, aprBps: 2000, minimumPayment: 10000 });
    const a = analyseGoal(goal({ type: 'debt_payoff', link: { kind: 'account', accountId: 'cc' }, startingAmount: 500000, targetAmount: 500000 }), { ...ctx, accounts: [c] });
    expect(a.progress).toBe(200000);
    expect(a.calculatedPerPaycheck).toBeGreaterThan(0);
  });
});

describe('points', () => {
  const ev = (type: PointLedgerEvent['type'], points: number): PointLedgerEvent => ({ id: Math.random() + '', date: '2026-01-01', createdAt: '', type, points });
  it('reservation, consumption and release do not double count', () => {
    const base = [ev('routine_award', 100), ev('project_bonus', 50)];
    expect(pointBalances(base).available).toBe(150);
    const res = [...base, ev('reward_reservation', 60)];
    expect(pointBalances(res)).toMatchObject({ available: 90, reserved: 60 });
    const consumed = [...res, ev('reward_consumption', 60)];
    expect(pointBalances(consumed)).toMatchObject({ available: 90, reserved: 0, spent: 60 });
    const released = [...res, ev('reservation_release', 60)];
    expect(pointBalances(released)).toMatchObject({ available: 150, reserved: 0, spent: 0 });
    expect(pointBalances([...base, ev('correction', -200)]).negative).toBe(true);
  });
  it('cost follows conversion and rounds up', () => {
    expect(rewardPointCost(4999, 1000)).toBe(50);
    expect(rewardPointCost(5000, 1500)).toBe(75);
    expect(rewardPointCost(101, 1000)).toBe(2);
  });
  it('state is derived', () => {
    const r = { id: 'r', name: 'r', price: 100, repeatable: false, retired: false, createdAt: '' };
    expect(rewardState(r, [], 0, 1)).toBe('locked');
    expect(rewardState(r, [], 1, 1)).toBe('unlocked');
    expect(rewardState(r, [{ id: 'x', rewardId: 'r', allocationId: 'a', points: 1, cashAmount: 1, status: 'active', createdAt: '' }], 0, 1)).toBe('budgeted');
  });
});

describe('metrics', () => {
  it('virtual funds do not inflate assets and over-allocation is detected', () => {
    const accounts = [acct({ id: 'chk', type: 'checking', balance: 50000 }), acct({ id: 'sav', type: 'savings', balance: 100000 }), acct({ id: 'cc', type: 'credit_card', balance: -2000 })];
    const funds = [{ id: 'f', accountId: 'sav', name: 'f', balance: 80000, isEmergency: true, active: true }];
    const m = computeMetrics({ accounts, funds });
    expect(m.totalAssets).toBe(152000);
    expect(m.totalDebt).toBe(0);
    // Retired in Revision 1.1: shown as unavailable, never estimated.
    expect(m.emergencyCoverageMonths).toBeNull();
    expect(m.debtToIncome).toBeNull();
    expect(m.plannedMonthlyCashFlow).toBeNull();
    expect(m.availableSpending).toBeNull();
    expect(overAllocatedAccounts(accounts, [{ ...funds[0], balance: 100001 }]).length).toBe(1);
  });
  it('ytd baseline discloses when no start-of-year snapshot', () => {
    const snap = (d: string) => ({ id: d, reviewId: d, effectiveDate: d, createdAt: '', accounts: [], funds: [], metrics: {} as any });
    expect(ytdBaseline([snap('2025-12-20'), snap('2026-03-01')], 2026).exact).toBe(true);
    const r = ytdBaseline([snap('2026-03-01')], 2026);
    expect(r.exact).toBe(false);
    expect(r.disclosure).toMatch(/earliest/);
  });
});

describe('paycheck allocations (Revision 1.1)', () => {
  const paydays = paydaysBetween([salary()], new Map(), '2025-12-01', '2027-12-31');
  const goal: FinancialGoal = {
    id: 'g', name: 'Trip', type: 'custom', targetAmount: 52000, startingAmount: 0, startDate: '2025-12-31', targetDate: '2026-12-31',
    period: 'annual', priority: 1, mandatory: false, link: { kind: 'none' }, status: 'active', createdAt: '',
  };
  const ga = analyseGoal(goal, { today: '2026-01-01', accounts: [], funds: [], deps: [], goals: [], paydays });
  const alloc = (id: string, payday: string, amount: number, status: BudgetAllocation['status'] = 'planned'): BudgetAllocation => ({
    id, kind: 'reward', name: `Reward: ${id}`, amount, date: payday, fundingPayday: payday, status, rewardId: 'r', createdAt: id,
  } as BudgetAllocation);
  const input = (allocations: BudgetAllocation[] = [], extra: Partial<Parameters<typeof paycheckPlan>[0]> = {}) => ({
    today: '2026-01-01', incomeSchedules: [salary(), salary({ id: 'side', name: 'Side work', isPrimary: false, frequency: 'monthly', anchorDate: '2026-01-10', netAmount: 30000 })],
    incomeOverrides: [], goals: [ga], allocations, ...extra,
  });
  it('shows the next three paychecks with scheduled, additional, goals and rewards', () => {
    const rows = paycheckPlan(input([alloc('a1', '2026-01-02', 15000)]));
    expect(rows.map((r) => r.payday)).toEqual(['2026-01-02', '2026-01-16', '2026-01-30']);
    const r = rows[0];
    expect(r.scheduledIncome).toBe(200000);
    expect(r.additionalIncome).toBe(30000); // side work on the 10th falls in the 2–15 Jan period
    expect(r.goalTotal).toBe(2000);
    expect(r.rewardTotal).toBe(15000);
    expect(r.unallocated).toBe(200000 + 30000 - 2000 - 15000);
    expect(rows[1].additionalIncome).toBe(0);
  });
  it('excludes cancelled allocations and allows a negative result (shown neutrally)', () => {
    const rows = paycheckPlan(input([alloc('big', '2026-01-16', 300000), alloc('gone', '2026-01-16', 5000, 'cancelled')]));
    expect(rows[1].rewardTotal).toBe(300000);
    expect(rows[1].unallocated).toBe(200000 - 2000 - 300000);
    expect(rows[1].unallocated).toBeLessThan(0);
  });
  it('suggests the earliest paycheck with sufficient unallocated income only', () => {
    const rows = paycheckPlan(input([alloc('big', '2026-01-02', 220000)]));
    expect(earliestSufficientUnallocated(rows, 100000)).toBe('2026-01-16');
    expect(earliestSufficientUnallocated(rows, 100000, 'big')).toBe('2026-01-02');
    expect(earliestSufficientUnallocated(rows, 10_000_000)).toBeNull();
  });
  it('a not-received occurrence removes scheduled income; frozen plans keep their values', () => {
    const rows = paycheckRows(input([], { incomeOverrides: [{ id: 'sal:2026-01-02', scheduleId: 'sal', originalDate: '2026-01-02', status: 'skipped' } as any] }), ['2026-01-02'], '2026-01-16');
    expect(rows[0].scheduledIncome).toBe(0);
    const plan = planFromRow(paycheckPlan(input())[0], '2026-01-03T00:00:00Z');
    expect(plan.model).toBe('unallocated');
    expect(plan.unallocated).toBe(plan.scheduledIncome! + plan.additionalIncome! - plan.goalTotal! - plan.rewardTotal!);
  });
});

describe('achievement criteria (Revision 1.1)', () => {
  const T0 = '2026-02-01T00:00:00.000Z';
  const ev = (id: string, type: PointLedgerEvent['type'], points: number, createdAt: string, extra: Partial<PointLedgerEvent> = {}): PointLedgerEvent =>
    ({ id, date: createdAt.slice(0, 10), createdAt, type, points, ...extra });
  it('point targets count ordinary earning only, after activation', () => {
    const ledger = [
      ev('old', 'routine_award', 500, '2026-01-15T00:00:00Z'),
      ev('r1', 'routine_award', 20, '2026-02-02T00:00:00Z'),
      ev('m1', 'milestone_award', 30, '2026-02-03T00:00:00Z'),
      ev('aw', 'achievement_award', 100, '2026-02-03T00:00:00Z'),
      ev('cb', 'cycle_bonus', 100, '2026-02-03T00:00:00Z'),
      ev('res', 'reward_reservation', 40, '2026-02-04T00:00:00Z'),
      ev('rel', 'reservation_release', 40, '2026-02-05T00:00:00Z'),
      ev('spend', 'reward_consumption', 40, '2026-02-05T00:00:00Z'),
      ev('adj', 'correction', 999, '2026-02-05T00:00:00Z'),
      ev('fix', 'correction', -5, '2026-02-06T00:00:00Z', { correctsEventId: 'r1' }),
      ev('fixold', 'correction', -100, '2026-02-06T00:00:00Z', { correctsEventId: 'old' }),
    ];
    expect(pointsEarnedSince(ledger, T0)).toBe(20 + 30 - 5);
  });

  const def = (p: Partial<AchievementDefinition>): AchievementDefinition => ({ id: 'd', name: 'D', criteria: [], logic: 'all', reward: 10, createdAt: '', ...p });
  const inst = (d: AchievementDefinition, p: Partial<AchievementInstance> = {}): AchievementInstance =>
    ({ id: 'i', cycleId: 'c', definitionId: d.id, slot: 0, status: 'pending', snapshot: snapshotOf(d), activatedAt: T0, createdAt: '', ...p });
  const proj = (id: string, done: boolean, completedAt?: string): Project =>
    ({ id, name: id, status: done ? 'completed' : 'active', completedAt, completedDate: completedAt?.slice(0, 10) } as Project);
  const ctx = (over: Partial<Parameters<typeof evaluateInstance>[1]> = {}) => ({ projects: [], milestones: [], goals: [], ledger: [], progress: [], ...over });

  it('all selected projects: prior completions count, or require new ones', () => {
    const d = def({ criteria: [{ id: 'c1', kind: 'projects', projectIds: ['p1', 'p2'] }] });
    const c = ctx({ projects: [proj('p1', true, '2026-01-10T00:00:00Z'), proj('p2', true, '2026-02-10T00:00:00Z')] });
    expect(evaluateInstance(inst(d), c).met).toBe(true);
    const strict = evaluateInstance(inst(d, { reuse: { c1: 'require_new' } }), c);
    expect(strict.met).toBe(false);
    expect(strict.criteria[0].done).toBe(1);
    expect(evaluateInstance(inst(d), ctx({ projects: [proj('p1', true, T0), proj('p2', false)] })).met).toBe(false);
  });
  it('milestones, goals and manual confirmation', () => {
    const d = def({ criteria: [
      { id: 'm', kind: 'milestones', milestoneIds: ['ms'] },
      { id: 'g', kind: 'goals', goalIds: ['g'] },
      { id: 'x', kind: 'manual', label: 'Ran a 10k' },
    ] });
    const base = ctx({ milestones: [{ id: 'ms', completed: true, completedAt: '2026-03-01T00:00:00Z' } as any], goals: [{ id: 'g', status: 'completed', completedAt: '2026-03-01T00:00:00Z' } as any] });
    expect(evaluateInstance(inst(d), base).met).toBe(false);
    const done = { ...base, progress: [{ id: 'i:x', instanceId: 'i', criterionId: 'x', confirmedAt: '' }] };
    expect(evaluateInstance(inst(d), done).met).toBe(true);
    expect(evaluateInstance(inst(def({ ...d, logic: 'any' })), base).met).toBe(true);
  });
  it('points criterion uses a fresh baseline per instance and ignores spending', () => {
    const d = def({ criteria: [{ id: 'p', kind: 'points', points: 50 }] });
    const ledger = [ev('a', 'routine_award', 40, '2026-02-02T00:00:00Z'), ev('b', 'routine_award', 10, '2026-02-03T00:00:00Z'), ev('s', 'reward_consumption', 50, '2026-02-04T00:00:00Z')];
    expect(evaluateInstance(inst(d), ctx({ ledger })).met).toBe(true);
    expect(evaluateInstance(inst(d, { activatedAt: '2026-02-02T12:00:00Z' }), ctx({ ledger })).met).toBe(false);
  });
  it('ten slots, replaced instances hidden', () => {
    const d = def({});
    const slots = slotInstances('c', [inst(d, { id: 'a', slot: 3, status: 'replaced' }), inst(d, { id: 'b', slot: 3 }), inst(d, { id: 'z', cycleId: 'other', slot: 1 })]);
    expect(slots.length).toBe(10);
    expect(slots[3]?.id).toBe('b');
    expect(slots[1]).toBeUndefined();
  });
});
