import { annualFactor } from './schedule';
import { monthlyRequiredPayment } from './debt';
import { roundCents } from './money';
import { unallocatedBalance } from './goals';
import type {
  BalanceSnapshot, Cents, ExpenseSchedule, FinancialAccount, ISODate, IncomeSchedule, SavingsFund, SnapshotMetrics,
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

export function monthlyEquivalent(s: ExpenseSchedule): Cents {
  return roundCents(((s.amount ?? 0) * annualFactor(s.frequency)) / 12);
}

export function essentialMonthlyExpenses(schedules: ExpenseSchedule[], accounts: FinancialAccount[], includeDebtMinimums: boolean): { amount: Cents; missing: string[] } {
  const missing: string[] = [];
  let amount = 0;
  for (const s of schedules) {
    if (!s.active || !s.essential || s.frequency === 'once') continue;
    if (s.toAccountId || s.toFundId) continue; // transfers are not expenses
    if (s.amount === undefined) { missing.push(s.name); continue; }
    amount += monthlyEquivalent(s);
  }
  if (includeDebtMinimums) amount += requiredMonthlyDebtPayments(accounts);
  return { amount, missing };
}

export function requiredMonthlyDebtPayments(accounts: FinancialAccount[]): Cents {
  return accounts.filter((a) => a.active && isDebtType(a.type) && a.balance > 0).reduce((s, a) => s + monthlyRequiredPayment(a), 0);
}

export function monthlyIncome(schedules: IncomeSchedule[], which: 'net' | 'gross'): { amount: Cents; missingGross: boolean } {
  let amount = 0;
  let missingGross = false;
  for (const s of schedules) {
    if (!s.active || s.frequency === 'once') continue;
    const v = which === 'net' ? s.netAmount : s.grossAmount;
    if (v === undefined) { if (which === 'gross') missingGross = true; continue; }
    amount += s.frequency === 'biweekly' ? roundCents((v * 26) / 12) : v;
  }
  return { amount, missingGross };
}

export function debtToIncome(accounts: FinancialAccount[], income: IncomeSchedule[]): number | null {
  const g = monthlyIncome(income, 'gross');
  if (g.amount <= 0) return null;
  return requiredMonthlyDebtPayments(accounts) / g.amount;
}

/** Planned (not transaction-based) monthly cash flow: net income − budgeted expenses − required debt payments. */
export function plannedMonthlyCashFlow(income: IncomeSchedule[], schedules: ExpenseSchedule[], accounts: FinancialAccount[]): Cents | null {
  const inc = monthlyIncome(income, 'net').amount;
  if (inc === 0 && !income.length) return null;
  const exp = schedules
    .filter((s) => s.active && s.frequency !== 'once' && !s.toAccountId && !s.toFundId)
    .reduce((t, s) => t + monthlyEquivalent(s), 0);
  return inc - exp - requiredMonthlyDebtPayments(accounts);
}

export function computeMetrics(p: {
  accounts: FinancialAccount[];
  funds: SavingsFund[];
  income: IncomeSchedule[];
  expenses: ExpenseSchedule[];
  includeDebtMinimumsInEssential: boolean;
  availableSpending: Cents | null;
}): SnapshotMetrics {
  const cash = cashTotal(p.accounts);
  const savings = savingsTotal(p.accounts);
  const totalDebt = debtTotal(p.accounts);
  const credit = creditBalancesOwedToUser(p.accounts);
  const ef = emergencyFundBalance(p.funds);
  const ess = essentialMonthlyExpenses(p.expenses, p.accounts, p.includeDebtMinimumsInEssential);
  return {
    cash, savings,
    totalAssets: cash + savings + credit,
    totalDebt,
    netWorth: cash + savings + credit - totalDebt,
    availableSpending: p.availableSpending,
    emergencyFund: ef,
    emergencyCoverageMonths: ess.amount > 0 ? ef / ess.amount : null,
    debtToIncome: debtToIncome(p.accounts, p.income),
    plannedMonthlyCashFlow: plannedMonthlyCashFlow(p.income, p.expenses, p.accounts),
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
