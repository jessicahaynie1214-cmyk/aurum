import { addDays } from './dates';
import { contributionOn, type GoalAnalysis } from './goals';
import { paydaysBetween, resolveIncome } from './schedule';
import type { BudgetAllocation, BudgetPlan, Cents, ID, ISODate, IncomeOccurrence, IncomeSchedule } from './types';

/**
 * THE ORACLE (Revision 1.1) — simplified paycheck allocations.
 *
 * For each upcoming paycheck:
 *   Unallocated Income = scheduled income + additional income
 *                        − goal contributions − budgeted rewards
 *
 * Those are the ONLY deductions. Expenses, bills and ordinary debt payments are
 * not tracked. A Destiny debt-payoff goal's planned contribution counts once, as a
 * goal contribution. Unallocated Income may be negative; it is shown neutrally and
 * is never described as safe or available spending.
 *
 * Period of a paycheck: from its payday up to the day before the next payday.
 * Additional income (bonuses, other income) falls in the period containing its
 * date; additional income dated between today and the first payday is counted
 * with the first paycheck.
 */

export interface PaycheckLine {
  key: string;
  label: string;
  amount: Cents;
  date: ISODate;
  goalId?: ID;
  allocationId?: ID;
  rewardId?: ID;
  scheduleId?: ID;
}

export interface PaycheckRow {
  payday: ISODate;
  /** Last day of the period (day before the following payday). */
  periodEnd: ISODate;
  scheduled: PaycheckLine[];
  scheduledIncome: Cents;
  additional: PaycheckLine[];
  additionalIncome: Cents;
  goals: PaycheckLine[];
  goalTotal: Cents;
  rewards: PaycheckLine[];
  rewardTotal: Cents;
  unallocated: Cents;
}

export interface PaycheckInput {
  today: ISODate;
  incomeSchedules: IncomeSchedule[];
  incomeOverrides: IncomeOccurrence[];
  goals: GoalAnalysis[];
  allocations: BudgetAllocation[];
}

const sum = (xs: PaycheckLine[]) => xs.reduce((s, x) => s + x.amount, 0);

/** The next `n` primary paydays on or after `from`. */
export function upcomingPaydays(schedules: IncomeSchedule[], overrides: IncomeOccurrence[], from: ISODate, n: number): ISODate[] {
  const ov = new Map(overrides.map((o) => [o.id, o]));
  return paydaysBetween(schedules, ov, from, addDays(from, 14 * (n + 2) + 31)).slice(0, n);
}

/** Rows for the given paydays (sorted). `nextAfterLast` closes the final period. */
export function paycheckRows(input: PaycheckInput, paydays: ISODate[], nextAfterLast: ISODate | null, firstPeriodStart?: ISODate): PaycheckRow[] {
  const ov = new Map(input.incomeOverrides.map((o) => [o.id, o]));
  const rows: PaycheckRow[] = [];
  for (let i = 0; i < paydays.length; i++) {
    const payday = paydays[i];
    const next = paydays[i + 1] ?? nextAfterLast;
    const periodEnd = next ? addDays(next, -1) : addDays(payday, 13);
    const start = i === 0 && firstPeriodStart && firstPeriodStart < payday ? firstPeriodStart : payday;
    const income = resolveIncome(input.incomeSchedules, ov, start, periodEnd).filter((r) => r.status !== 'skipped');
    const scheduled = income
      .filter((r) => r.isPrimary && r.date === payday)
      .map((r) => ({ key: r.id, label: r.name, amount: r.amount, date: r.date, scheduleId: r.scheduleId }));
    const additional = income
      .filter((r) => !r.isPrimary)
      .map((r) => ({ key: r.id, label: r.name, amount: r.amount, date: r.date, scheduleId: r.scheduleId }));
    const goals = input.goals
      .map((a) => ({ a, amt: contributionOn(a, payday) }))
      .filter((x) => x.amt > 0)
      .sort((x, y) => x.a.goal.priority - y.a.goal.priority || x.a.goal.name.localeCompare(y.a.goal.name))
      .map(({ a, amt }) => ({ key: `goal:${a.goal.id}:${payday}`, label: a.goal.name, amount: amt, date: payday, goalId: a.goal.id }));
    const rewards = input.allocations
      .filter((al) => al.kind === 'reward' && al.status !== 'cancelled' && al.fundingPayday === payday)
      .sort((x, y) => x.createdAt.localeCompare(y.createdAt))
      .map((al) => ({ key: `alloc:${al.id}`, label: al.name.replace(/^Reward: /, ''), amount: al.amount, date: al.date, allocationId: al.id, rewardId: al.rewardId }));
    const scheduledIncome = sum(scheduled);
    const additionalIncome = sum(additional);
    const goalTotal = sum(goals);
    const rewardTotal = sum(rewards);
    rows.push({
      payday, periodEnd, scheduled, scheduledIncome, additional, additionalIncome, goals, goalTotal, rewards, rewardTotal,
      unallocated: scheduledIncome + additionalIncome - goalTotal - rewardTotal,
    });
  }
  return rows;
}

/** The rolling forecast: the next `count` paychecks (default three). */
export function paycheckPlan(input: PaycheckInput, count = 3): PaycheckRow[] {
  const pays = upcomingPaydays(input.incomeSchedules, input.incomeOverrides, input.today, count + 1);
  const shown = pays.slice(0, count);
  return paycheckRows(input, shown, pays[count] ?? null, input.today);
}

/**
 * Earliest paycheck whose Unallocated Income covers `amount`. This is a
 * "sufficient unallocated income" hint only — not a statement of affordability.
 */
export function earliestSufficientUnallocated(rows: PaycheckRow[], amount: Cents, excludeAllocationId?: ID): ISODate | null {
  for (const r of rows) {
    const back = excludeAllocationId ? r.rewards.filter((x) => x.allocationId === excludeAllocationId).reduce((s, x) => s + x.amount, 0) : 0;
    if (r.unallocated + back >= amount) return r.payday;
  }
  return null;
}

/** Frozen record of a paycheck under the Revision 1.1 model. */
export function planFromRow(r: PaycheckRow, finalisedAt: string): BudgetPlan {
  const lines = [
    ...r.scheduled.map((l) => ({ label: l.label, group: 'scheduled_income', amount: l.amount, date: l.date, estimated: false })),
    ...r.additional.map((l) => ({ label: l.label, group: 'additional_income', amount: l.amount, date: l.date, estimated: false })),
    ...r.goals.map((l) => ({ label: l.label, group: 'goal', amount: -l.amount, date: l.date, estimated: false })),
    ...r.rewards.map((l) => ({ label: l.label, group: 'reward', amount: -l.amount, date: l.date, estimated: false })),
  ];
  return {
    id: `plan:${r.payday}`, payday: r.payday, status: 'completed', finalisedAt, model: 'unallocated',
    openingCash: 0, income: r.scheduledIncome + r.additionalIncome, outflows: r.goalTotal + r.rewardTotal, closingCash: r.unallocated,
    scheduledIncome: r.scheduledIncome, additionalIncome: r.additionalIncome, goalTotal: r.goalTotal, rewardTotal: r.rewardTotal,
    unallocated: r.unallocated, lines,
  };
}
