import { quartersBetween } from './dates';
import { ceilDiv, roundCents } from './money';
import { requiredExtraPerPaycheck } from './debt';
import type { GoalContributionSpec } from './forecast';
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

export type FundingStatus = 'completed' | 'cancelled' | 'waiting' | 'on_track' | 'behind' | 'underfunded' | 'overdue' | 'no_paychecks' | 'unlinked' | 'at_risk' | 'unreachable';

export interface GoalAnalysis {
  goal: FinancialGoal;
  progress: Cents | null;
  remaining: Cents;
  percent: number;
  eligiblePaychecks: number;
  requiredPerPaycheck: Cents | null;
  contribution: Cents;
  overrideBelowRequired: boolean;
  plannedToDate: Cents;
  behind: boolean;
  active: boolean;
  status: FundingStatus;
  milestones: GoalMilestone[];
  notes: string[];
}

export function analyseGoal(
  goal: FinancialGoal,
  ctx: {
    today: ISODate;
    accounts: FinancialAccount[];
    funds: SavingsFund[];
    deps: GoalDependency[];
    goals: FinancialGoal[];
    /** Paydays covering at least start..deadline (from the primary schedule). */
    paydays: ISODate[];
    atRisk?: ID[];
  }
): GoalAnalysis {
  const notes: string[] = [];
  const progress = goalProgress(goal, ctx.accounts, ctx.funds);
  const remaining = goalRemaining(goal, progress);
  const percent = goal.targetAmount > 0 && progress !== null ? Math.min(100, Math.max(0, (progress / goal.targetAmount) * 100)) : 0;
  const future = eligiblePaydays(ctx.paydays, ctx.today, goal.targetDate);
  const active = goal.status === 'active' && prerequisitesMet(goal, ctx.deps, ctx.goals);

  let required: Cents | null = null;
  if (goal.type === 'debt_payoff' && goal.link.kind === 'account') {
    const acct = ctx.accounts.find((a) => a.id === (goal.link as { accountId: ID }).accountId);
    if (acct) {
      const targetDebt = goal.startingAmount - goal.targetAmount;
      required = requiredExtraPerPaycheck(acct, ctx.today, goal.targetDate, Math.max(0, targetDebt));
      notes.push('Debt contribution is an EXTRA payment above required payments, accounting for estimated interest.');
      if (required === null) notes.push('Target cannot be reached by the deadline within modelled limits.');
    }
  } else if (future.length) {
    required = ceilDiv(remaining, future.length);
  } else if (remaining > 0) required = null;

  const contribution = goal.contributionOverride ?? required ?? 0;
  const overrideBelowRequired = goal.contributionOverride !== undefined && required !== null && goal.contributionOverride < required;

  // Planned (original) trajectory: linear by paycheck count from start to deadline.
  const allPaydays = ctx.paydays.filter((p) => p > goal.startDate && p <= goal.targetDate);
  const elapsed = allPaydays.filter((p) => p <= ctx.today).length;
  const totalNeeded = goal.type === 'debt_payoff' || (goal.link.kind === 'custom' && goal.link.mode === 'reduction')
    ? goal.targetAmount
    : goal.targetAmount - goal.startingAmount;
  const baseline = goal.type === 'debt_payoff' || (goal.link.kind === 'custom' && goal.link.mode === 'reduction') ? 0 : goal.startingAmount;
  const plannedToDate = allPaydays.length ? baseline + roundCents((totalNeeded * elapsed) / allPaydays.length) : baseline;
  const behind = progress !== null && progress < plannedToDate && remaining > 0;

  const milestones = quarterlyMilestones(goal, ctx.paydays, baseline, totalNeeded);

  let status: FundingStatus;
  if (goal.status === 'completed') status = 'completed';
  else if (goal.status === 'cancelled') status = 'cancelled';
  else if (goal.link.kind === 'none') status = 'unlinked';
  else if (!active) status = 'waiting';
  else if (remaining <= 0) status = 'on_track';
  else if (goal.targetDate < ctx.today) status = 'overdue';
  else if (goal.type === 'debt_payoff' && required === null) status = 'unreachable';
  else if (!future.length) status = 'no_paychecks';
  else if (ctx.atRisk?.includes(goal.id)) status = 'at_risk';
  else if (overrideBelowRequired) status = 'underfunded';
  else if (behind) status = 'behind';
  else status = 'on_track';

  return {
    goal, progress, remaining, percent, eligiblePaychecks: future.length, requiredPerPaycheck: required,
    contribution: active && remaining > 0 ? contribution : 0, overrideBelowRequired, plannedToDate, behind, active,
    status, milestones, notes,
  };
}

/**
 * Cumulative quarter-end targets. Annual goals are divided into quarters in
 * proportion to the paychecks falling in each quarter between the goal's start
 * date and deadline (goals need not begin on 1 January).
 */
export function quarterlyMilestones(goal: FinancialGoal, paydays: ISODate[], baseline: Cents, totalNeeded: Cents): GoalMilestone[] {
  const pays = paydays.filter((p) => p > goal.startDate && p <= goal.targetDate);
  const quarters = quartersBetween(goal.startDate, goal.targetDate);
  if (!quarters.length) return [];
  return quarters.map((q, i) => {
    const end = i === quarters.length - 1 ? goal.targetDate : q.end;
    const count = pays.filter((p) => p <= end).length;
    const share = pays.length ? count / pays.length : (i + 1) / quarters.length;
    const planned = i === quarters.length - 1 ? baseline + totalNeeded : baseline + roundCents(totalNeeded * share);
    return { goalId: goal.id, label: q.key, quarterEnd: end, plannedCumulative: planned };
  });
}

/** Contribution specs fed into the paycheck forecast. */
export function contributionSpecs(analyses: GoalAnalysis[], accounts: FinancialAccount[]): GoalContributionSpec[] {
  const out: GoalContributionSpec[] = [];
  for (const a of analyses) {
    if (!a.active || a.contribution <= 0) continue;
    const g = a.goal;
    const spec: GoalContributionSpec = {
      goalId: g.id, name: g.name, perPaycheck: a.contribution, startDate: g.startDate, targetDate: g.targetDate, mandatory: g.mandatory,
    };
    if (g.link.kind === 'fund') spec.toFundId = g.link.fundId;
    else if (g.link.kind === 'account') {
      const acct = accounts.find((x) => x.id === (g.link as { accountId: ID }).accountId);
      if (acct && g.type === 'debt_payoff') spec.debtAccountId = acct.id;
      else spec.toAccountId = (g.link as { accountId: ID }).accountId;
    } else continue; // custom goals contribute only via explicit schedules
    out.push(spec);
  }
  // Funding priority: mandatory first, then numbered rank.
  return out.sort((x, y) => {
    const gx = analyses.find((a) => a.goal.id === x.goalId)!.goal;
    const gy = analyses.find((a) => a.goal.id === y.goalId)!.goal;
    return Number(gy.mandatory) - Number(gx.mandatory) || gx.priority - gy.priority;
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

