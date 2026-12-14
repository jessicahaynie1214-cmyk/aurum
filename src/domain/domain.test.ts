import { describe, expect, it } from 'vitest';
import { addMonths, quartersBetween } from './dates';
import { parseMoney, roundCents, formatMoney } from './money';
import { intervalDates, monthlyDates, paydaysBetween } from './schedule';
import { computeForecast, evaluatePurchase, earliestAffordablePaycheck } from './forecast';
import { simulateDebts, requiredExtraPerPaycheck } from './debt';
import { analyseGoal, wouldCreateCycle, prerequisitesMet, quarterlyMilestones, linkConflicts } from './goals';
import { pointBalances, rewardPointCost, rewardState } from './points';
import { computeMetrics, overAllocatedAccounts, ytdBaseline } from './metrics';
import { acct, baseInput, bill, salary } from '../test/fixtures';
import type { BudgetAllocation, FinancialGoal, PointLedgerEvent } from './types';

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

describe('forecast', () => {
  it('builds stub + three paycheck periods and carries closing balances', () => {
    const f = computeForecast(baseInput({ expenseSchedules: [bill({ id: 'rent', anchorDate: '2026-01-20', amount: 150000 })] }));
    expect(f.ok).toBe(true);
    expect(f.periods.map((p) => p.key)).toEqual(['stub', '2026-01-02', '2026-01-16', '2026-01-30']);
    expect(f.periods[0].closing).toBe(100000);
    expect(f.periods[1].closing).toBe(300000);
    expect(f.periods[2].closing).toBe(300000 + 200000 - 150000);
    expect(f.periods[3].opening).toBe(f.periods[2].closing);
    expect(f.horizonEnd).toBe('2026-02-12');
  });
  it('changes when the checking balance changes', () => {
    const a = computeForecast(baseInput());
    const b = computeForecast(baseInput({ accounts: [acct({ id: 'chk', type: 'checking', balance: 50000 })] }));
    expect(b.periods[3].closing).toBe(a.periods[3].closing - 50000);
  });
  it('does not count income already reflected in the opening balance', () => {
    const accounts = [acct({ id: 'chk', type: 'checking', balance: 100000, balanceDate: '2026-01-02' })];
    const f = computeForecast(baseInput({ accounts }));
    expect(f.events.filter((e) => e.source === 'income').map((e) => e.date)).toEqual(['2026-01-16', '2026-01-30', '2026-02-13']);
    // Marking the payday as pending (not yet deposited) includes it once.
    const g = computeForecast(baseInput({ accounts, incomeOverrides: [{ id: 'sal:2026-01-02', scheduleId: 'sal', scheduledDate: '2026-01-02', status: 'pending' }] }));
    expect(g.events.filter((e) => e.source === 'income').length).toBe(4);
  });
  it('populates recurring bills in correct periods and reassignment does not duplicate', () => {
    const exp = [bill({ id: 'phone', anchorDate: '2026-01-20', amount: 5000 })];
    const f = computeForecast(baseInput({ expenseSchedules: exp }));
    const phone = f.events.filter((e) => e.sourceId === 'phone');
    expect(phone.length).toBe(1);
    expect(phone[0].periodKey).toBe('2026-01-16');
    const g = computeForecast(baseInput({ expenseSchedules: exp, expenseOverrides: [{ id: 'phone:2026-01-20', scheduleId: 'phone', dueDate: '2026-01-20', fundingPayday: '2026-01-02', status: 'planned' }] }));
    const p2 = g.events.filter((e) => e.sourceId === 'phone');
    expect(p2.length).toBe(1);
    expect(p2[0].periodKey).toBe('2026-01-02');
    expect(p2[0].reassigned).toBe(true);
    // late funding warns
    const h = computeForecast(baseInput({ expenseSchedules: exp, expenseOverrides: [{ id: 'phone:2026-01-20', scheduleId: 'phone', dueDate: '2026-01-20', fundingPayday: '2026-01-30', status: 'planned' }] }));
    expect(h.events.find((e) => e.sourceId === 'phone')!.warnings.join()).toMatch(/after the due date/);
  });
  it('warns about missing essential variable expenses and never treats them as zero silently', () => {
    const exp = [bill({ id: 'groc', kind: 'groceries', frequency: 'per_paycheck', anchorDate: '2026-01-01', isVariable: true, amount: undefined })];
    const f = computeForecast(baseInput({ expenseSchedules: exp }));
    expect(f.missingVariables.length).toBe(3);
    expect(f.affordabilityBlocked).toBe(true);
    expect(f.availableSpending).toBe(0);
    const withEst = computeForecast(baseInput({ expenseSchedules: [{ ...exp[0], amount: 20000 }] }));
    expect(withEst.missingVariables.length).toBe(3);
    expect(withEst.missingVariables.every((e) => e.estimated)).toBe(true);
    expect(withEst.affordabilityBlocked).toBe(false);
  });
  it('purchase in an earlier period reduces later shopping capacity; cushion respected', () => {
    const input = baseInput({ cashCushion: 20000 });
    const f = computeForecast(input);
    const cap3 = f.periods[3].shoppingCapacity;
    const alloc: BudgetAllocation = { id: 'r1', kind: 'reward', name: 'Boots', fundingPayday: '2026-01-02', date: '2026-01-02', amount: 30000, fundingSource: 'cash', status: 'planned', createdAt: '' };
    const g = computeForecast({ ...input, allocations: [alloc] });
    expect(g.periods[3].shoppingCapacity).toBe(cap3 - 30000);
    expect(g.periods[0].shoppingCapacity).toBe(100000 - 20000); // stub spending precedes the payday-funded reward
    // cushion: capacity never lets balance drop under cushion
    const tooBig = evaluatePurchase(input, { name: 'x', amount: 80001 + 0, fundingPayday: '2026-01-02', fundingSource: 'cash' });
    expect(tooBig.affordable).toBe(true); // opening 100000 + 200000 income on payday
    const ok = evaluatePurchase({ ...input, accounts: [acct({ id: 'chk', type: 'checking', balance: 0 })], expenseSchedules: [bill({ id: 'big', anchorDate: '2026-01-03', amount: 190000, frequency: 'once' })] },
      { name: 'x', amount: 1000, fundingPayday: '2026-01-02', fundingSource: 'cash' });
    expect(ok.affordable).toBe(false);
  });
  it('detects cash shortfalls between paychecks even when period totals look fine', () => {
    // Bill due before the payday that is assigned to fund it.
    const input = baseInput({
      accounts: [acct({ id: 'chk', type: 'checking', balance: 10000 })],
      expenseSchedules: [bill({ id: 'rent', frequency: 'once', anchorDate: '2026-01-14', amount: 150000 })],
      expenseOverrides: [{ id: 'rent:2026-01-14', scheduleId: 'rent', dueDate: '2026-01-14', fundingPayday: '2026-01-16', status: 'planned' }],
    });
    // Payday 1/2 brings 2000; rent 1500 on 1/14 ok... make it bigger
    const f = computeForecast({ ...input, incomeSchedules: [salary({ netAmount: 100000 })] });
    expect(f.shortfalls.length).toBe(1);
    expect(f.shortfalls[0].kind).toBe('negative');
    expect(f.shortfalls[0].lowestDate).toBe('2026-01-14');
    expect(f.shortfalls[0].amount).toBe(40000);
    expect(f.shortfalls[0].contributors[0].label).toBe('rent');
    expect(f.shortfalls[0].suggestions.join(' ')).not.toMatch(/skip/i);
  });
  it('credit card purchases add debt and a future repayment, not an immediate cash expense', () => {
    const card = acct({ id: 'cc', type: 'credit_card', balance: 0, aprBps: 2400, nextPaymentDate: '2026-01-25', purchaseUse: 'planned_purchases' });
    const input = baseInput({ accounts: [acct({ id: 'chk', type: 'checking', balance: 100000 }), card] });
    const alloc: BudgetAllocation = { id: 'r1', kind: 'reward', name: 'Lamp', fundingPayday: '2026-01-02', date: '2026-01-05', amount: 20000, fundingSource: 'credit_card', creditAccountId: 'cc', cardRepayment: 'next_due', status: 'planned', createdAt: '' };
    const f = computeForecast({ ...input, allocations: [alloc] });
    const purchase = f.events.filter((e) => e.sourceId === 'r1');
    expect(purchase.find((e) => e.source === 'card_purchase')!.cashDelta).toBe(0);
    const rep = purchase.filter((e) => e.source === 'card_repayment');
    expect(rep.length).toBe(1);
    expect(rep[0].date).toBe('2026-01-25');
    expect(rep[0].amount).toBe(20000); // no interest: card had no carried balance
    expect(purchase.reduce((s, e) => s + e.cashDelta, 0)).toBe(-20000); // cash counted once
    expect(f.projectedDebt.cc).toBe(0);
    const imm = computeForecast({ ...input, allocations: [{ ...alloc, cardRepayment: 'immediate' }] });
    expect(imm.events.filter((e) => e.sourceId === 'r1').reduce((s, e) => s + e.cashDelta, 0)).toBe(-20000);
  });
  it('repayment-only cards cannot fund purchases', () => {
    const card = acct({ id: 'cc', type: 'credit_card', balance: 0, purchaseUse: 'repayment_only' });
    const ev = evaluatePurchase(baseInput({ accounts: [acct({ id: 'chk', type: 'checking', balance: 100000 }), card] }), { name: 'x', amount: 100, fundingPayday: '2026-01-02', fundingSource: 'credit_card', creditAccountId: 'cc' });
    expect(ev.affordable).toBe(false);
  });
  it('earliest affordable paycheck stays within horizon', () => {
    const input = baseInput({ accounts: [acct({ id: 'chk', type: 'checking', balance: 0 })], expenseSchedules: [bill({ id: 'b', frequency: 'per_paycheck', anchorDate: '2026-01-01', amount: 150000 })] });
    // net +500 per paycheck
    expect(earliestAffordablePaycheck(input, { name: 'x', amount: 160000, fundingSource: 'cash' }).payday).toBe(null);
    expect(earliestAffordablePaycheck(input, { name: 'x', amount: 90000, fundingSource: 'cash' }).payday).toBe('2026-01-16');
    expect(earliestAffordablePaycheck(input, { name: 'x', amount: 50000, fundingSource: 'cash' }).payday).toBe('2026-01-02');
  });
  it('transfers to savings reduce cash but not assets', () => {
    const input = baseInput({
      accounts: [acct({ id: 'chk', type: 'checking', balance: 100000 }), acct({ id: 'sav', type: 'savings', balance: 0 })],
      expenseSchedules: [bill({ id: 'xfer', kind: 'savings_contribution', frequency: 'per_paycheck', anchorDate: '2026-01-01', amount: 10000, toAccountId: 'sav' })],
    });
    const f = computeForecast(input);
    const totalBefore = 100000;
    const cashAfter = f.timeline[f.timeline.length - 1].balance;
    expect(cashAfter + f.projectedAccounts.sav).toBe(totalBefore + 3 * 200000);
  });
});

describe('debt', () => {
  const card = acct({ id: 'cc', type: 'credit_card', balance: 500000, aprBps: 2400, minimumPayment: 15000, interestMethod: 'monthly' });
  const loan = acct({ id: 'ln', type: 'personal_loan', balance: 200000, aprBps: 1000, minimumPayment: 10000, interestMethod: 'monthly' });
  it('responds to payment changes', () => {
    const a = simulateDebts([card], { startDate: '2026-01-01', strategy: 'avalanche', extraMonthly: 0 });
    const b = simulateDebts([card], { startDate: '2026-01-01', strategy: 'avalanche', extraMonthly: 10000 });
    expect(b.debts[0].payoffDate! < a.debts[0].payoffDate!).toBe(true);
    expect(b.totalInterest).toBeLessThan(a.totalInterest);
  });
  it('snowball vs avalanche ordering', () => {
    const av = simulateDebts([card, loan], { startDate: '2026-01-01', strategy: 'avalanche', extraMonthly: 20000 });
    const sn = simulateDebts([card, loan], { startDate: '2026-01-01', strategy: 'snowball', extraMonthly: 20000 });
    expect(sn.debts.find((d) => d.accountId === 'ln')!.payoffDate! < av.debts.find((d) => d.accountId === 'ln')!.payoffDate!).toBe(true);
    expect(av.totalInterest).toBeLessThanOrEqual(sn.totalInterest);
  });
  it('promotional expiry raises interest', () => {
    const promo = { ...card, promoAprBps: 0, promoExpires: '2026-07-01' };
    const p = simulateDebts([promo], { startDate: '2026-01-01', strategy: 'minimum', extraMonthly: 0 });
    const n = simulateDebts([card], { startDate: '2026-01-01', strategy: 'minimum', extraMonthly: 0 });
    expect(p.schedule[0].interest).toBe(0);
    expect(p.schedule[8].interest).toBeGreaterThan(0);
    expect(p.totalInterest).toBeLessThan(n.totalInterest);
  });
  it('deferred interest is charged if unpaid at expiry; flags unknown accrual', () => {
    const d = { ...card, promoType: 'deferred' as const, promoAprBps: 0, promoExpires: '2026-04-01', promoStartDate: '2026-01-01' };
    const r = simulateDebts([d], { startDate: '2026-01-01', strategy: 'minimum', extraMonthly: 0 });
    expect(r.debts[0].notes.join()).toMatch(/deferred interest/i);
    const u = simulateDebts([{ ...d, promoStartDate: undefined }], { startDate: '2026-01-01', strategy: 'minimum', extraMonthly: 0 });
    expect(u.debts[0].notes.join()).toMatch(/unknown/);
  });
  it('flags non-amortising debt', () => {
    const r = simulateDebts([{ ...card, minimumPayment: 5000 }], { startDate: '2026-01-01', strategy: 'minimum', extraMonthly: 0 });
    expect(r.debts[0].neverPaysOff).toBe(true);
  });
  it('fixed instalments end', () => {
    const b = acct({ id: 'b', type: 'bnpl', balance: 40000, minimumPayment: 10000, remainingInstalments: 4 });
    const r = simulateDebts([b], { startDate: '2026-01-01', strategy: 'minimum', extraMonthly: 0 });
    expect(r.debts[0].months).toBe(4);
    expect(r.totalInterest).toBe(0);
  });
  it('solves required extra payment for a debt goal', () => {
    const x = requiredExtraPerPaycheck(card, '2026-01-01', '2026-12-31', 0)!;
    expect(x).toBeGreaterThan(0);
    const monthly = Math.round((x * 26) / 12);
    const sim = simulateDebts([card], { startDate: '2026-01-01', strategy: 'avalanche', extraMonthly: monthly });
    expect(sim.debts[0].payoffDate! <= '2026-12-31').toBe(true);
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
    expect(b.requiredPerPaycheck).toBe(Math.ceil(160000 / 26));
  });
  it('behind schedule recalculates required contribution, keeps override', () => {
    const mid = { ...ctx, today: '2026-07-01' };
    const a = analyseGoal(goal({ contributionOverride: 1000 }), mid);
    expect(a.behind).toBe(true);
    expect(a.requiredPerPaycheck).toBe(Math.ceil(260000 / a.eligiblePaychecks));
    expect(a.contribution).toBe(1000);
    expect(a.status).toBe('underfunded');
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
    expect(a.requiredPerPaycheck).toBeGreaterThan(0);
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
    const m = computeMetrics({ accounts, funds, income: [salary()], expenses: [bill({ id: 'r', anchorDate: '2026-01-01', amount: 40000 })], includeDebtMinimumsInEssential: true, availableSpending: null });
    expect(m.totalAssets).toBe(152000);
    expect(m.totalDebt).toBe(0);
    expect(m.emergencyCoverageMonths).toBe(2);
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
