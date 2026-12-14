import { isDemo } from '../db/db';
import { nowIso, uid } from '../db/repo';
import { addDays, addMonths } from '../domain/dates';
import { saveAccount, saveExpense, saveFund, saveIncome, saveChecklistItem } from './finance';
import { saveGoal } from './goals';
import * as game from './game';
import { saveReward } from './rewards';
import { updateSettings } from './settings';
import type * as T from '../domain/types';

/**
 * Fictional demonstration data. Only ever written to the separate demo
 * database ('aurum-demo'); it can never mix with the owner's own data and
 * is never synced.
 */
export async function loadDemoData(today: T.ISODate) {
  if (!isDemo()) throw new Error('Demo data can only be loaded into the demonstration database.');
  const acct = (p: Partial<T.FinancialAccount> & Pick<T.FinancialAccount, 'name' | 'type' | 'balance'>): T.FinancialAccount =>
    ({ id: uid(), balanceDate: today, active: true, createdAt: nowIso(), ...p });
  const checking = acct({ name: 'Demo Checking', type: 'checking', balance: 184_250, includeInCashPool: true });
  const savings = acct({ name: 'Demo Savings', type: 'savings', balance: 520_000, includeInCashPool: false });
  const card = acct({ name: 'Demo Rewards Card', type: 'credit_card', balance: 142_000, aprBps: 2299, minimumPayment: 3500, paymentFrequency: 'monthly', nextPaymentDate: addDays(today, 12), creditLimit: 500_000, purchaseUse: 'planned_purchases', interestMethod: 'daily_compound' });
  const store = acct({ name: 'Demo Store Card (deferred promo)', type: 'credit_card', balance: 60_000, aprBps: 2999, promoAprBps: 0, promoType: 'deferred', promoExpires: addMonths(today, 5), minimumPayment: 2500, paymentFrequency: 'monthly', nextPaymentDate: addDays(today, 20), purchaseUse: 'repayment_only', interestMethod: 'daily_compound' });
  const car = acct({ name: 'Demo Car Loan', type: 'car_loan', balance: 1_120_000, aprBps: 649, minimumPayment: 32_500, paymentFrequency: 'monthly', nextPaymentDate: addDays(today, 8), rateType: 'fixed', remainingInstalments: 38, interestMethod: 'monthly' });
  const bnpl = acct({ name: 'Demo Pay-in-4', type: 'bnpl', balance: 9_000, aprBps: 0, minimumPayment: 3_000, paymentFrequency: 'biweekly', nextPaymentDate: addDays(today, 5), remainingInstalments: 3, interestMethod: 'none' });
  for (const a of [checking, savings, card, store, car, bnpl]) await saveAccount(a);

  const emergency: T.SavingsFund = { id: uid(), accountId: savings.id, name: 'Emergency fund', balance: 400_000, isEmergency: true, active: true };
  const travel: T.SavingsFund = { id: uid(), accountId: savings.id, name: 'Travel', balance: 80_000, isEmergency: false, active: true };
  await saveFund(emergency); await saveFund(travel);

  await saveIncome({ id: uid(), name: 'Demo salary', kind: 'salary', isPrimary: true, frequency: 'biweekly', anchorDate: addDays(today, 3), netAmount: 215_000, grossAmount: 300_000, active: true });
  const exp = (p: Partial<T.ExpenseSchedule> & Pick<T.ExpenseSchedule, 'name' | 'kind' | 'frequency'>): T.ExpenseSchedule =>
    ({ id: uid(), anchorDate: today, isVariable: false, essential: true, active: true, ...p });
  for (const e of [
    exp({ name: 'Rent', kind: 'fixed_bill', frequency: 'monthly', anchorDate: addDays(today, 9), amount: 145_000 }),
    exp({ name: 'Electricity', kind: 'variable_bill', frequency: 'monthly', anchorDate: addDays(today, 15), amount: 9_000, isVariable: true }),
    exp({ name: 'Groceries', kind: 'groceries', frequency: 'per_paycheck', anchorDate: addDays(today, 3), amount: 22_000, isVariable: true }),
    exp({ name: 'Phone', kind: 'fixed_bill', frequency: 'monthly', anchorDate: addDays(today, 18), amount: 6_500 }),
    exp({ name: 'Streaming', kind: 'subscription', frequency: 'monthly', anchorDate: addDays(today, 11), amount: 1_599, essential: false }),
    exp({ name: 'Car insurance', kind: 'irregular', frequency: 'semiannual', anchorDate: addDays(today, 40), amount: 68_000 }),
    exp({ name: 'Emergency fund contribution', kind: 'savings_contribution', frequency: 'per_paycheck', anchorDate: addDays(today, 3), amount: 10_000, essential: false, toAccountId: savings.id, toFundId: emergency.id }),
  ]) await saveExpense(e);

  const year = Number(today.slice(0, 4));
  await saveGoal({ id: uid(), name: 'Grow emergency fund to $6,000', type: 'emergency_fund', targetAmount: 600_000, startingAmount: 400_000, startDate: today, targetDate: `${year}-12-31` > today ? `${year}-12-31` : `${year + 1}-12-31`, period: 'annual', priority: 1, mandatory: true, link: { kind: 'fund', fundId: emergency.id }, status: 'active', createdAt: nowIso() });
  await saveGoal({ id: uid(), name: 'Clear store card before promo ends', type: 'debt_payoff', targetAmount: 60_000, startingAmount: 60_000, startDate: today, targetDate: addDays(store.promoExpires!, -7), period: 'quarterly', priority: 2, mandatory: true, link: { kind: 'account', accountId: store.id }, status: 'active', createdAt: nowIso() });

  let order = 0;
  for (const t of ['Check every account balance', 'Enter variable bills for the next paycheck', 'Move savings transfers', 'Pay card minimums']) await saveChecklistItem({ id: uid(), text: t, order: order++, active: true });

  const p1 = { ...game.newProject(), name: 'Demo: Learn watercolour basics', categoryId: 'cat-air', effortKey: 'moderate', status: 'active' as const };
  await game.saveProject(p1, [
    { id: uid(), projectId: p1.id, name: 'Buy supplies', kind: 'milestone', points: 15, order: 0, completed: false },
    { id: uid(), projectId: p1.id, name: 'Finish 5 practice sheets', kind: 'milestone', points: 30, order: 1, completed: false },
    { id: uid(), projectId: p1.id, name: 'Paint a finished piece', kind: 'milestone', points: 30, order: 2, completed: false },
  ]);
  const p2 = { ...game.newProject(), name: 'Demo: Couch-to-5K', categoryId: 'cat-fire', method: 'percentage' as const, effortKey: 'major', status: 'active' as const, completionBonus: 40 };
  await game.saveProject(p2, game.defaultThresholds(p2.id, 160));
  await game.addRoutinePoints({ date: addDays(today, -6), endDate: addDays(today, -1), points: 40, note: 'Demo: a week of good routines' });
  await game.addRoutinePoints({ date: today, points: 25, note: 'Demo: decluttered the hall closet' });
  await game.setProjectProgress(p2.id, 50);

  for (const r of [
    { name: 'Demo: New paperback', price: 1_899, repeatable: true },
    { name: 'Demo: Spa afternoon', price: 9_500, repeatable: false },
    { name: 'Demo: Noise-cancelling headphones', price: 24_900, repeatable: false },
  ]) await saveReward({ id: uid(), retired: false, createdAt: nowIso(), ...r });

  await updateSettings({ cashCushion: 20_000, setupComplete: true });
}
