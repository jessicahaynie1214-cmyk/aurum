import type { FinancialAccount, IncomeSchedule, ExpenseSchedule } from '../domain/types';
import type { ForecastInput } from '../domain/forecast';

export const acct = (p: Partial<FinancialAccount> & Pick<FinancialAccount, 'id' | 'type' | 'balance'>): FinancialAccount => ({
  name: p.id, balanceDate: '2026-01-01', active: true, createdAt: '2026-01-01T00:00:00Z', ...p,
});

export const salary = (p: Partial<IncomeSchedule> = {}): IncomeSchedule => ({
  id: 'sal', name: 'Salary', kind: 'salary', isPrimary: true, frequency: 'biweekly', anchorDate: '2026-01-02',
  netAmount: 200000, grossAmount: 280000, active: true, ...p,
});

export const bill = (p: Partial<ExpenseSchedule> & Pick<ExpenseSchedule, 'id' | 'anchorDate'>): ExpenseSchedule => ({
  name: p.id, kind: 'fixed_bill', frequency: 'monthly', amount: 10000, isVariable: false, essential: true, active: true, ...p,
});

export const baseInput = (p: Partial<ForecastInput> = {}): ForecastInput => ({
  today: '2026-01-01',
  accounts: [acct({ id: 'chk', type: 'checking', balance: 100000 })],
  funds: [],
  incomeSchedules: [salary()],
  incomeOverrides: [],
  expenseSchedules: [],
  expenseOverrides: [],
  allocations: [],
  goalContributions: [],
  cashCushion: 0,
  ...p,
});
