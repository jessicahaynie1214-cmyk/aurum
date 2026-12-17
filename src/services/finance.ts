import { db } from '../db/db';
import { mutate, nowIso, uid, ValidationError } from '../db/repo';
import { computeMetrics, overAllocatedAccounts } from '../domain/metrics';
import { goalProgress } from '../domain/goals';
import { addDays, isISODate, quarterEnd, quarterOf } from '../domain/dates';
import { paydaysBetween } from '../domain/schedule';
import { paycheckRows, planFromRow } from '../domain/paychecks';
import { analyseGoals, loadAll, type DataSet } from './data';
import { scheduleRecovery } from './recovery';
import type * as T from '../domain/types';
import { isDebtType } from '../domain/types';

// ---------------------------------------------------------------------------
// Accounts & virtual savings funds
// ---------------------------------------------------------------------------

export function validateAccount(a: T.FinancialAccount) {
  if (!a.name.trim()) throw new ValidationError('Account name is required.');
  if (!Number.isInteger(a.balance)) throw new ValidationError('Balance must be a valid amount.');
  if (!isISODate(a.balanceDate)) throw new ValidationError('Balance effective date is invalid.');
  if (isDebtType(a.type)) {
    if (a.aprBps !== undefined && (a.aprBps < 0 || a.aprBps > 20000)) throw new ValidationError('APR looks invalid.');
    if (a.minimumPayment !== undefined && a.minimumPayment < 0) throw new ValidationError('Minimum payment cannot be negative.');
    if (a.promoExpires && !isISODate(a.promoExpires)) throw new ValidationError('Promotional expiry date is invalid.');
  }
}

/** Strip fields that do not apply to the account type, so irrelevant values are never used. */
export function normaliseAccount(a: T.FinancialAccount): T.FinancialAccount {
  if (isDebtType(a.type)) {
    const out = { ...a };
    delete out.includeInCashPool;
    if (a.type !== 'credit_card') { delete out.creditLimit; delete out.purchaseUse; }
    return out;
  }
  const keep: T.FinancialAccount = {
    id: a.id, name: a.name, type: a.type, balance: a.balance, balanceDate: a.balanceDate, active: a.active,
    notes: a.notes, includeInCashPool: a.includeInCashPool, createdAt: a.createdAt, order: a.order,
  };
  return keep;
}

export async function saveAccount(a: T.FinancialAccount) {
  const rec = normaliseAccount(a);
  validateAccount(rec);
  await mutate(['accounts', 'reviews', 'settings'], async (w) => {
    const prev = await db.accounts.get(rec.id);
    await w.put('accounts', rec);
    if (prev && prev.balance !== rec.balance) await markConfirmedInActiveReview(w, rec.id);
  });
}

async function markConfirmedInActiveReview(w: import('../db/repo').Writer, accountId: string) {
  const s = await db.settings.get('app');
  if (!s?.activeReviewId) return;
  const r = await db.reviews.get(s.activeReviewId);
  if (r && r.status === 'in_progress' && !r.confirmedAccountIds.includes(accountId)) {
    await w.put('reviews', { ...r, confirmedAccountIds: [...r.confirmedAccountIds, accountId] });
  }
}

/**
 * Update a balance. Individual edits never create snapshots; only finalising a
 * review does. Inside an active review the account is marked confirmed.
 */
export async function updateBalance(accountId: string, balance: T.Cents, date: T.ISODate) {
  if (!Number.isInteger(balance)) throw new ValidationError('Invalid amount.');
  await mutate(['accounts', 'reviews', 'settings'], async (w) => {
    const a = await db.accounts.get(accountId);
    if (!a) throw new ValidationError('Account not found.');
    await w.put('accounts', { ...a, balance, balanceDate: date });
    await markConfirmedInActiveReview(w, accountId);
  });
}

export async function deleteAccount(id: string) {
  const [funds, goals, allocs] = await Promise.all([
    db.funds.where('accountId').equals(id).count(),
    db.goals.toArray(),
    db.allocations.toArray(),
  ]);
  const referenced = funds > 0
    || goals.some((g) => JSON.stringify(g.link).includes(id))
    || allocs.some((a) => a.status === 'planned' && (a.creditAccountId === id || a.debtAccountId === id || a.toAccountId === id));
  await mutate(['accounts'], async (w) => {
    const a = await db.accounts.get(id);
    if (!a) return;
    if (referenced) await w.put('accounts', { ...a, active: false });
    else await w.delete('accounts', id);
  });
  return referenced ? 'deactivated' : 'deleted';
}

export async function saveFund(f: T.SavingsFund) {
  if (!f.name.trim()) throw new ValidationError('Fund name is required.');
  if (!Number.isInteger(f.balance) || f.balance < 0) throw new ValidationError('Fund balance must be zero or more.');
  await mutate(['funds', 'accounts'], async (w) => {
    const acct = await db.accounts.get(f.accountId);
    if (!acct || acct.type !== 'savings') throw new ValidationError('Funds must belong to a savings account.');
    const others = (await db.funds.where('accountId').equals(f.accountId).toArray()).filter((x) => x.id !== f.id && x.active);
    const total = others.reduce((s, x) => s + x.balance, 0) + (f.active ? f.balance : 0);
    if (total > acct.balance) {
      throw new ValidationError(`Funds would total more than the ${acct.name} balance. Unallocated available: ${((acct.balance - (total - f.balance)) / 100).toFixed(2)}.`);
    }
    if (f.isEmergency) {
      // one designated emergency fund
      for (const o of await db.funds.toArray()) if (o.id !== f.id && o.isEmergency) await w.put('funds', { ...o, isEmergency: false });
    }
    await w.put('funds', f);
  });
}

export async function deleteFund(id: string) {
  const goals = await db.goals.toArray();
  if (goals.some((g) => g.status === 'active' && JSON.stringify(g.link).includes(id))) {
    throw new ValidationError('This fund backs an active goal. Re-link or cancel the goal first.');
  }
  await mutate(['funds'], (w) => w.delete('funds', id));
}

// ---------------------------------------------------------------------------
// Income & expense schedules and per-occurrence overrides
// ---------------------------------------------------------------------------

export async function saveIncome(s: T.IncomeSchedule) {
  if (!s.name.trim()) throw new ValidationError('Name is required.');
  if (!isISODate(s.anchorDate)) throw new ValidationError('Choose a valid date.');
  if (!Number.isInteger(s.netAmount) || s.netAmount < 0) throw new ValidationError('Net amount must be zero or more.');
  await mutate(['incomeSchedules'], async (w) => {
    if (s.isPrimary) {
      if (s.frequency !== 'biweekly') throw new ValidationError('The primary salary must be biweekly.');
      for (const o of await db.incomeSchedules.toArray()) if (o.id !== s.id && o.isPrimary) await w.put('incomeSchedules', { ...o, isPrimary: false });
    }
    await w.put('incomeSchedules', s);
  });
}

export async function deleteIncome(id: string) {
  await mutate(['incomeSchedules', 'incomeOccurrences'], async (w) => {
    await w.delete('incomeSchedules', id);
    for (const o of await db.incomeOccurrences.where('scheduleId').equals(id).toArray()) await w.delete('incomeOccurrences', o.id);
  });
}

export async function saveIncomeOverride(o: T.IncomeOccurrence) {
  await mutate(['incomeOccurrences'], (w) => w.put('incomeOccurrences', o));
}
export async function clearIncomeOverride(id: string) {
  await mutate(['incomeOccurrences'], (w) => w.delete('incomeOccurrences', id));
}

// Expense schedules are RETIRED in Revision 1.1: there is no UI to create or
// edit them and they are excluded from every calculation. Stored records are
// preserved (and still backed up and synchronised). These functions remain only
// so existing records can be inspected programmatically.

export async function saveExpense(s: T.ExpenseSchedule) {
  if (!s.name.trim()) throw new ValidationError('Name is required.');
  if (!isISODate(s.anchorDate)) throw new ValidationError('Choose a valid first due date.');
  if (!s.isVariable && (s.amount === undefined || s.amount < 0)) throw new ValidationError('Fixed expenses need an amount.');
  if (s.toFundId && s.debtAccountId) throw new ValidationError('An expense cannot be both a savings transfer and a debt payment.');
  await mutate(['expenseSchedules'], (w) => w.put('expenseSchedules', s));
}

export async function deleteExpense(id: string) {
  await mutate(['expenseSchedules', 'expenseOccurrences'], async (w) => {
    await w.delete('expenseSchedules', id);
    for (const o of await db.expenseOccurrences.where('scheduleId').equals(id).toArray()) await w.delete('expenseOccurrences', o.id);
  });
}

/** Override one occurrence. The id is deterministic (schedule+due date), so overrides can never duplicate a bill. */
export async function saveExpenseOverride(o: T.ExpenseOccurrence) {
  if (o.amount !== undefined && (!Number.isInteger(o.amount) || o.amount < 0)) throw new ValidationError('Amount must be zero or more.');
  await mutate(['expenseOccurrences'], (w) => w.put('expenseOccurrences', { ...o, id: `${o.scheduleId}:${o.dueDate}` }));
}
export async function clearExpenseOverride(id: string) {
  await mutate(['expenseOccurrences'], (w) => w.delete('expenseOccurrences', id));
}

// ---------------------------------------------------------------------------
// Manual allocations of leftover money (never automatic)
// ---------------------------------------------------------------------------

export async function saveAllocation(a: T.BudgetAllocation) {
  if (a.kind === 'reward') throw new ValidationError('Reward allocations are made in the Bazaar.');
  if (!Number.isInteger(a.amount) || a.amount <= 0) throw new ValidationError('Amount must be positive.');
  await mutate(['allocations'], (w) => w.put('allocations', a));
}
export async function deleteAllocation(id: string) {
  const a = await db.allocations.get(id);
  if (a?.kind === 'reward') throw new ValidationError('Cancel reward allocations from the Bazaar.');
  await mutate(['allocations'], (w) => w.delete('allocations', id));
}

// ---------------------------------------------------------------------------
// Financial reviews, snapshots and completed paycheck plans
// ---------------------------------------------------------------------------

export async function activeReview(): Promise<T.FinancialReview | undefined> {
  const s = await db.settings.get('app');
  return s?.activeReviewId ? db.reviews.get(s.activeReviewId) : undefined;
}

/**
 * Begins (or resumes) a review. Paychecks whose payday has arrived are frozen
 * into completed budget history (Revision 1.1 model) BEFORE balances change.
 * Plans frozen earlier are never overwritten.
 */
export async function startReview(today: T.ISODate): Promise<T.FinancialReview> {
  const existing = await activeReview();
  if (existing && existing.status === 'in_progress') return existing;
  const data = await loadAll();
  const plans = passedPaycheckPlans(data, today);
  return mutate(['reviews', 'settings', 'budgetPlans'], async (w) => {
    for (const p of plans) {
      if (await db.budgetPlans.get(p.id)) continue;
      await w.put('budgetPlans', p);
    }
    const r: T.FinancialReview = {
      id: uid(), status: 'in_progress', startedAt: nowIso(), effectiveDate: today, confirmedAccountIds: [], reviewedFunds: false,
    };
    await w.put('reviews', r);
    const s = (await db.settings.get('app'))!;
    await w.put('settings', { ...s, activeReviewId: r.id });
    return r;
  });
}

/**
 * Paychecks since the last frozen plan (at most the last three) up to today,
 * each computed as it stood on its own payday under the Revision 1.1 model.
 */
export function passedPaycheckPlans(data: DataSet, today: T.ISODate): T.BudgetPlan[] {
  const lastFrozen = data.budgetPlans.map((p) => p.payday).sort().pop();
  const from = lastFrozen ? addDays(lastFrozen, 1) : addDays(today, -42);
  const ov = new Map(data.incomeOccurrences.map((o) => [o.id, o]));
  const pays = paydaysBetween(data.incomeSchedules, ov, from, addDays(today, 45));
  const passed = pays.filter((p) => p <= today).slice(-3);
  const out: T.BudgetPlan[] = [];
  for (const payday of passed) {
    const next = pays.find((p) => p > payday) ?? null;
    const goals = analyseGoals(data, payday);
    const [row] = paycheckRows({ today: payday, incomeSchedules: data.incomeSchedules, incomeOverrides: data.incomeOccurrences, goals, allocations: data.allocations }, [payday], next);
    out.push(planFromRow(row, nowIso()));
  }
  return out;
}

/** Freeze one paycheck plan into history explicitly. Existing history is never overwritten. */
export async function completePaycheckPlan(payday: T.ISODate, today: T.ISODate) {
  const data = await loadAll();
  const p = passedPaycheckPlans({ ...data, budgetPlans: data.budgetPlans.filter((x) => x.payday < payday) }, today).find((x) => x.payday === payday);
  if (!p) throw new ValidationError('Only a paycheck whose payday has arrived can be completed.');
  await mutate(['budgetPlans'], async (w) => {
    if (await db.budgetPlans.get(`plan:${payday}`)) throw new ValidationError('This paycheck plan is already completed and cannot be overwritten.');
    await w.put('budgetPlans', p);
  });
}

export async function setReviewDate(reviewId: string, date: T.ISODate) {
  if (!isISODate(date)) throw new ValidationError('Invalid date.');
  await mutate(['reviews'], async (w) => {
    const r = await db.reviews.get(reviewId);
    if (!r || r.status !== 'in_progress') throw new ValidationError('Review is not in progress.');
    await w.put('reviews', { ...r, effectiveDate: date });
  });
}

export async function confirmAccountUnchanged(reviewId: string, accountId: string) {
  await mutate(['reviews', 'accounts'], async (w) => {
    const r = await db.reviews.get(reviewId);
    const a = await db.accounts.get(accountId);
    if (!r || !a) return;
    await w.put('accounts', { ...a, balanceDate: r.effectiveDate });
    if (!r.confirmedAccountIds.includes(accountId)) await w.put('reviews', { ...r, confirmedAccountIds: [...r.confirmedAccountIds, accountId] });
  });
}

export async function markFundsReviewed(reviewId: string, value = true) {
  await mutate(['reviews'], async (w) => {
    const r = await db.reviews.get(reviewId);
    if (r) await w.put('reviews', { ...r, reviewedFunds: value });
  });
}

export interface FinaliseCheck { ok: boolean; problems: string[] }

export async function checkFinalise(reviewId: string): Promise<FinaliseCheck> {
  const [r, accounts, funds] = await Promise.all([db.reviews.get(reviewId), db.accounts.toArray(), db.funds.toArray()]);
  const problems: string[] = [];
  if (!r || r.status !== 'in_progress') return { ok: false, problems: ['Review is not in progress.'] };
  const unconfirmed = accounts.filter((a) => a.active && !r.confirmedAccountIds.includes(a.id));
  if (unconfirmed.length) problems.push(`Confirm or update balances for: ${unconfirmed.map((a) => a.name).join(', ')}.`);
  for (const o of overAllocatedAccounts(accounts, funds)) problems.push(`Savings funds in ${o.accountName} exceed its balance by ${(o.over / 100).toFixed(2)}.`);
  return { ok: problems.length === 0, problems };
}

/**
 * Finalise: creates EXACTLY one snapshot (unique per review, enforced by a
 * unique index locally and on the server), records goal completions (no
 * points are ever awarded for financial goals) and clears the active review.
 */
export async function finaliseReview(reviewId: string, _today?: T.ISODate): Promise<T.BalanceSnapshot> {
  const check = await checkFinalise(reviewId);
  if (!check.ok) throw new ValidationError(check.problems.join(' '));
  const snap = await mutate(['reviews', 'snapshots', 'settings', 'goals', 'accounts', 'funds'], async (w) => {
    const r = await db.reviews.get(reviewId);
    if (!r || r.status !== 'in_progress') throw new ValidationError('Review already finalised.');
    if (await db.snapshots.where('reviewId').equals(reviewId).count()) throw new ValidationError('A snapshot already exists for this review.');
    const accounts = await db.accounts.toArray();
    const funds = await db.funds.toArray();
    const metrics = computeMetrics({ accounts, funds });
    const snapshot: T.BalanceSnapshot = {
      id: uid(), reviewId, effectiveDate: r.effectiveDate, createdAt: nowIso(),
      accounts: accounts.map((a) => ({ accountId: a.id, name: a.name, type: a.type, balance: a.balance, active: a.active })),
      funds: funds.filter((f) => f.active).map((f) => ({ fundId: f.id, name: f.name, accountId: f.accountId, balance: f.balance, isEmergency: f.isEmergency })),
      metrics,
    };
    await w.add('snapshots', snapshot);
    await w.put('reviews', { ...r, status: 'finalised', finalisedAt: nowIso(), snapshotId: snapshot.id });
    const s = (await db.settings.get('app'))!;
    await w.put('settings', { ...s, activeReviewId: undefined });
    for (const g of await db.goals.toArray()) {
      if (g.status !== 'active') continue;
      const p = goalProgress(g, accounts, funds);
      if (p !== null && p >= g.targetAmount) await w.put('goals', { ...g, status: 'completed', completedDate: r.effectiveDate, completedAt: nowIso() });
    }
    return snapshot;
  });
  scheduleRecovery('Financial review finalised', true);
  return snap;
}

export async function abandonReview(reviewId: string) {
  await mutate(['reviews', 'settings'], async (w) => {
    const r = await db.reviews.get(reviewId);
    if (r && r.status === 'in_progress') await w.delete('reviews', reviewId);
    const s = (await db.settings.get('app'))!;
    if (s.activeReviewId === reviewId) await w.put('settings', { ...s, activeReviewId: undefined });
  });
}

// ---------------------------------------------------------------------------
// Reusable checklist — RETIRED in Revision 1.1 (no UI). Records are preserved.
// ---------------------------------------------------------------------------

export async function saveChecklistItem(t: T.ChecklistTemplate) {
  if (!t.text.trim()) throw new ValidationError('Checklist text is required.');
  await mutate(['checklistTemplates'], (w) => w.put('checklistTemplates', t));
}
export async function deleteChecklistItem(id: string) {
  await mutate(['checklistTemplates'], (w) => w.delete('checklistTemplates', id));
}
export async function reorderChecklist(ids: string[]) {
  await mutate(['checklistTemplates'], async (w) => {
    for (let i = 0; i < ids.length; i++) {
      const t = await db.checklistTemplates.get(ids[i]);
      if (t && t.order !== i) await w.put('checklistTemplates', { ...t, order: i });
    }
  });
}
export async function toggleChecklist(cycleId: string, templateId: string, done: boolean) {
  await mutate(['checklistCompletions'], (w) => w.put('checklistCompletions', { id: `${cycleId}:${templateId}`, reviewId: cycleId, templateId, done }));
}

// ---------------------------------------------------------------------------
// Quarter rollover
// ---------------------------------------------------------------------------

export function unfinishedQuarterGoals(goals: T.FinancialGoal[], today: T.ISODate) {
  const { year, q } = quarterOf(today);
  const startOfQuarter = `${year}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`;
  return goals.filter((g) => g.status === 'active' && g.period === 'quarterly' && !!g.targetDate && g.targetDate < startOfQuarter);
}

export async function carryGoalForward(goalId: string, today: T.ISODate) {
  const { year, q } = quarterOf(today);
  await mutate(['goals'], async (w) => {
    const g = await db.goals.get(goalId);
    if (g) await w.put('goals', { ...g, targetDate: quarterEnd(year, q) });
  });
}

export async function acknowledgeQuarter(today: T.ISODate) {
  await mutate(['settings'], async (w) => {
    const s = (await db.settings.get('app'))!;
    await w.put('settings', { ...s, lastQuarterAcknowledged: quarterOf(today).key });
  });
}
