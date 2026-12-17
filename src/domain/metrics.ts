import { unallocatedBalance } from './goals';
import type {
  BalanceSnapshot, Cents, FinancialAccount, ISODate, SavingsFund, SnapshotMetrics,
} from './types';
import { isDebtType } from './types';

/**
 * Dashboard metric definitions (see README "Financial calculation assumptions").
 */

export function cashTotal(accounts: FinancialAccount[]): Cents {
  return accounts.filter((a) => a.active && a.type === 'checking').reduce((s, a) => s + a.balance, 0);
}

/** Savings = savings ACCOUNT balances. Virtual funds are allocations within them and are never added again. */
export function savingsTotal(accounts: FinancialAccount[]): Cents {
  return accounts.filter((a) => a.active && a.type === 'savings').reduce((s, a) => s + a.balance, 0);
}

/** Total debt: positive balances owed. Credit balances (negative) are owed TO the user and excluded here. */
export function debtTotal(accounts: FinancialAccount[]): Cents {
  return accounts.filter((a) => a.active && isDebtType(a.type) && a.balance > 0).reduce((s, a) => s + a.balance, 0);
}

export function creditBalancesOwedToUser(accounts: FinancialAccount[]): Cents {
  return accounts.filter((a) => a.active && isDebtType(a.type) && a.balance < 0).reduce((s, a) => s - a.balance, 0);
}

export function emergencyFundBalance(funds: SavingsFund[]): Cents {
  return funds.filter((f) => f.active && f.isEmergency).reduce((s, f) => s + f.balance, 0);
}

/**
 * Revision 1.1: only observational metrics computable from tracked balances.
 * Debt-to-income, emergency-fund coverage, planned cash flow and "available
 * spending" need inputs Aurum no longer tracks (expenses, payment obligations),
 * so new snapshots record them as null ("not available"). Older snapshots keep
 * whatever they recorded.
 */
export function computeMetrics(p: { accounts: FinancialAccount[]; funds: SavingsFund[] }): SnapshotMetrics {
  const cash = cashTotal(p.accounts);
  const savings = savingsTotal(p.accounts);
  const totalDebt = debtTotal(p.accounts);
  const credit = creditBalancesOwedToUser(p.accounts);
  return {
    cash, savings,
    totalAssets: cash + savings + credit,
    totalDebt,
    netWorth: cash + savings + credit - totalDebt,
    availableSpending: null,
    emergencyFund: emergencyFundBalance(p.funds),
    emergencyCoverageMonths: null,
    debtToIncome: null,
    plannedMonthlyCashFlow: null,
  };
}

export interface FundValidation { accountId: string; accountName: string; allocated: Cents; balance: Cents; over: Cents }

/** Accounts whose virtual funds exceed the underlying balance. */
export function overAllocatedAccounts(accounts: FinancialAccount[], funds: SavingsFund[]): FundValidation[] {
  return accounts
    .filter((a) => a.active)
    .map((a) => {
      const allocated = a.balance - unallocatedBalance(a, funds);
      return { accountId: a.id, accountName: a.name, allocated, balance: a.balance, over: allocated - a.balance };
    })
    .filter((v) => v.allocated > 0 && v.over > 0);
}

export interface PeriodChange {
  from: BalanceSnapshot;
  to: BalanceSnapshot | null; // null = current live position
  debtReduction: Cents; // positive = debt went down
  savingsGrowth: Cents;
  netWorthChange: Cents;
}

/** Baseline for year-to-date: latest snapshot on/before 1 Jan, else the earliest snapshot in the year (disclosed). */
export function ytdBaseline(snapshots: BalanceSnapshot[], year: number): { snapshot: BalanceSnapshot | null; exact: boolean; disclosure: string } {
  const sorted = [...snapshots].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  const before = sorted.filter((s) => s.effectiveDate <= `${year}-01-01`).pop();
  if (before) return { snapshot: before, exact: true, disclosure: `Compared with the snapshot of ${before.effectiveDate}.` };
  const inYear = sorted.find((s) => s.effectiveDate.startsWith(String(year)));
  if (inYear) return { snapshot: inYear, exact: false, disclosure: `No snapshot exists at the start of ${year}; compared with the earliest available snapshot (${inYear.effectiveDate}).` };
  return { snapshot: null, exact: false, disclosure: `No finalised review exists in ${year}; year-to-date progress is unavailable.` };
}

export function changeBetween(from: BalanceSnapshot, to: { metrics: SnapshotMetrics }): Omit<PeriodChange, 'from' | 'to'> {
  return {
    debtReduction: from.metrics.totalDebt - to.metrics.totalDebt,
    savingsGrowth: to.metrics.savings - from.metrics.savings,
    netWorthChange: to.metrics.netWorth - from.metrics.netWorth,
  };
}

export const snapshotsInRange = (s: BalanceSnapshot[], from: ISODate, to: ISODate) =>
  s.filter((x) => x.effectiveDate >= from && x.effectiveDate <= to).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
