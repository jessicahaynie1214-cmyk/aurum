import { quartersBetween } from './dates';
import { ceilDiv, roundCents } from './money';
import type { Cents, FinancialAccount, FinancialGoal, GoalDependency, GoalMilestone, ID, ISODate, SavingsFund } from './types';

/**
 * THE DESTINY MAP — goal progress, milestones, contributions and dependencies.
 *
 * Progress measures:
 * - Fund link: the fund's balance.
 * - Account link (savings): the account's UNALLOCATED balance (balance minus its
 *   virtual funds), so the same dollars never satisfy two goals.
 * - Debt payoff: reduction = startingAmount (starting debt) − current debt.
 * - Custom: signed sum of selected balances, either as a balance or as a
 *   reduction from `startingAmount`.
 *
 * `progress` is compared with `targetAmount` (the target balance for savings
 * goals; the reduction wanted for debt goals).
 */

export function unallocatedBalance(account: FinancialAccount, funds: SavingsFund[]): Cents {
  const allocated = funds.filter((f) => f.accountId === account.id && f.active).reduce((s, f) => s + f.balance, 0);
  return account.balance - allocated;
}

export function goalProgress(goal: FinancialGoal, accounts: FinancialAccount[], funds: SavingsFund[]): Cents | null {
  const acct = (id: ID) => accounts.find((a) => a.id === id);
  const fund = (id: ID) => funds.find((f) => f.id === id);
  const l = goal.link;
  switch (l.kind) {
    case 'none':
      return null;
    case 'fund': {
      const f = fund(l.fundId);
      return f ? f.balance : null;
    }
    case 'account': {
      const a = acct(l.accountId);
      if (!a) return null;
      if (goal.type === 'debt_payoff') return Math.max(0, goal.startingAmount - a.balance);
      return a.type === 'savings' || a.type === 'checking' ? unallocatedBalance(a, funds) : a.balance;
    }
    case 'custom': {
      let total = 0;
      for (const s of l.sources) {
        const v = s.kind === 'fund' ? fund(s.id)?.balance : acct(s.id)?.balance;
        if (v === undefined) return null;
        total += s.sign * v;
      }
      return l.mode === 'reduction' ? goal.startingAmount - total : total;
    }
  }
}

export function goalRemaining(goal: FinancialGoal, progress: Cents | null): Cents {
  return Math.max(0, goal.targetAmount - (progress ?? 0));
}

/** Paydays strictly after `after` and on or before the goal deadline. */
export function eligiblePaydays(paydays: ISODate[], after: ISODate, targetDate: ISODate): ISODate[] {
  return paydays.filter((p) => p > after && p <= targetDate);
}

export function wouldCreateCycle(deps: GoalDependency[], goalId: ID, dependsOn: ID): boolean {
  if (goalId === dependsOn) return true;
  const graph = new Map<ID, ID[]>();
  for (const d of deps) graph.set(d.goalId, [...(graph.get(d.goalId) ?? []), d.dependsOnGoalId]);
  graph.set(goalId, [...(graph.get(goalId) ?? []), dependsOn]);
  // Is there a path from dependsOn back to goalId?
  const seen = new Set<ID>();
  const stack = [dependsOn];
  while (stack.length) {
    const n = stack.pop()!;
    if (n === goalId) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(graph.get(n) ?? []));
  }
  return false;
}

export function prerequisitesMet(goal: FinancialGoal, deps: GoalDependency[], goals: FinancialGoal[]): boolean {
  return deps
    .filter((d) => d.goalId === goal.id)
    .every((d) => goals.find((g) => g.id === d.dependsOnGoalId)?.status === 'completed');
}

/**
 * Revision 1.1: goal analysis is observational. There are no funding statuses
 * (on track, behind, at risk, …) and no feasibility warnings. A goal is either
 * Linked (progress read automatically from balances) or Not Linked (progress
 * entered manually). The calculated contribution is a neutral straight line:
 * remaining ÷ upcoming paychecks before the target date.
 */
export interface GoalAnalysis {
  goal: FinancialGoal;
  linked: boolean;
  progress: Cents;
  remaining: Cents;
  percent: number;
  /** Upcoming paydays (on/after today) within the goal window. */
  eligiblePaydays: ISODate[];
  /** Straight-line amount per paycheck; null when there is no target date or no paychecks remain. */
  calculatedPerPaycheck: Cents | null;
  /** Planned per paycheck: the user's own amount if set, else the calculated one. 0 when nothing is planned. */
  contribution: Cents;
  /** Prerequisite goals are complete. */
  active: boolean;
  milestones: GoalMilestone[];
}

export const isLinked = (g: FinancialGoal) => g.link.kind !== 'none';

export function analyseGoal(
  goal: FinancialGoal,
  ctx: {
    today: ISODate;
    accounts: FinancialAccount[];
    funds: SavingsFund[];
    deps: GoalDependency[];
    goals: FinancialGoal[];
    /** Paydays covering at least today..deadline (from the primary schedule). */
    paydays: ISODate[];
  }
): GoalAnalysis {
  const linked = isLinked(goal);
  const progress = linked ? goalProgress(goal, ctx.accounts, ctx.funds) ?? 0 : goal.manualProgress ?? 0;
  const remaining = goalRemaining(goal, progress);
  const percent = goal.targetAmount > 0 ? Math.min(100, Math.max(0, (progress / goal.targetAmount) * 100)) : 0;
  const eligible = ctx.paydays.filter((p) => p >= ctx.today && p > goal.startDate && (!goal.targetDate || p <= goal.targetDate));
  const active = goal.status === 'active' && prerequisitesMet(goal, ctx.deps, ctx.goals);
  const calculated = goal.targetDate && eligible.length ? ceilDiv(remaining, eligible.length) : null;
  const planned = goal.contributionOverride ?? calculated ?? 0;
  const reduction = goal.type === 'debt_payoff' || (goal.link.kind === 'custom' && goal.link.mode === 'reduction');
  const baseline = reduction || !linked ? 0 : goal.startingAmount;
  const totalNeeded = goal.targetAmount - baseline;
  return {
    goal, linked, progress, remaining, percent, eligiblePaydays: eligible, calculatedPerPaycheck: calculated,
    contribution: active && remaining > 0 ? planned : 0, active,
    milestones: goal.targetDate ? quarterlyMilestones(goal, ctx.paydays, baseline, totalNeeded) : [],
  };
}

/** Planned contribution of one goal on one payday (0 when the payday is outside its window). */
export function contributionOn(a: GoalAnalysis, payday: ISODate): Cents {
  return a.contribution > 0 && a.eligiblePaydays.includes(payday) ? a.contribution : 0;
}

/**
 * Cumulative quarter-end targets. Annual goals are divided into quarters in
 * proportion to the paychecks falling in each quarter between the goal's start
 * date and deadline (goals need not begin on 1 January).
 */
export function quarterlyMilestones(goal: FinancialGoal, paydays: ISODate[], baseline: Cents, totalNeeded: Cents): GoalMilestone[] {
  if (!goal.targetDate) return [];
  const target = goal.targetDate;
  const pays = paydays.filter((p) => p > goal.startDate && p <= target);
  const quarters = quartersBetween(goal.startDate, target);
  if (!quarters.length) return [];
  return quarters.map((q, i) => {
    const end = i === quarters.length - 1 ? target : q.end;
    const count = pays.filter((p) => p <= end).length;
    const share = pays.length ? count / pays.length : (i + 1) / quarters.length;
    const planned = i === quarters.length - 1 ? baseline + totalNeeded : baseline + roundCents(totalNeeded * share);
    return { goalId: goal.id, label: q.key, quarterEnd: end, plannedCumulative: planned };
  });
}

/** Validates that no two active goals draw on the same fund or account-unallocated balance. */
export function linkConflicts(goals: FinancialGoal[]): string[] {
  const seen = new Map<string, string>();
  const out: string[] = [];
  for (const g of goals) {
    if (g.status !== 'active') continue;
    let key: string | null = null;
    if (g.link.kind === 'fund') key = `fund:${g.link.fundId}`;
    else if (g.link.kind === 'account' && g.type !== 'debt_payoff') key = `acct:${g.link.accountId}`;
    if (!key) continue;
    if (seen.has(key)) out.push(`"${g.name}" and "${seen.get(key)}" are linked to the same savings; each fund can back only one goal.`);
    else seen.set(key, g.name);
  }
  return out;
}

