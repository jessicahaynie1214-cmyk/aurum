import { addMonths, diffDays } from './dates';
import { roundCents } from './money';
import type { Cents, FinancialAccount, ID, ISODate, InterestMethod } from './types';
import { isDebtType } from './types';

/**
 * Debt repayment projections (ESTIMATES).
 *
 * Monthly simulation. Each month: interest accrues by the account's interest
 * method at the rate applicable that month (promotional until expiry), then
 * every debt receives its required payment, then any extra money is applied
 * to debts in strategy order. Freed-up required payments from debts paid off
 * "roll over" into the extra pool when `rollover` is on.
 *
 * Limitations (surfaced in `notes`):
 * - Minimum payments are the user-entered amounts; percentage-of-balance
 *   minimums are not modelled.
 * - Deferred-interest promotions need the promo start date or accrued
 *   interest to estimate the retroactive charge; otherwise it is flagged.
 */

export type Strategy = 'avalanche' | 'snowball' | 'custom' | 'minimum';

export interface DebtSimOptions {
  startDate: ISODate;
  strategy: Strategy;
  extraMonthly: Cents;
  rollover?: boolean;
  maxMonths?: number;
  /** Per-account overrides of the monthly required payment (what-if). */
  paymentOverrides?: Record<ID, Cents>;
  /** One-time extra payments applied in the first month. */
  oneTimeExtra?: Record<ID, Cents>;
}

export interface DebtResult {
  accountId: ID;
  name: string;
  startBalance: Cents;
  payoffDate: ISODate | null;
  months: number | null;
  totalInterest: Cents;
  totalPaid: Cents;
  neverPaysOff: boolean;
  notes: string[];
}

export interface DebtSimResult {
  strategy: Strategy;
  debts: DebtResult[];
  schedule: { date: ISODate; totalBalance: Cents; interest: Cents; paid: Cents }[];
  debtFreeDate: ISODate | null;
  totalInterest: Cents;
  notes: string[];
}

export function monthlyRequiredPayment(a: FinancialAccount): Cents {
  const m = a.minimumPayment ?? 0;
  switch (a.paymentFrequency ?? 'monthly') {
    case 'weekly': return roundCents((m * 52) / 12);
    case 'biweekly': return roundCents((m * 26) / 12);
    default: return m;
  }
}

export function applicableAprBps(a: FinancialAccount, date: ISODate): number {
  if (a.promoAprBps !== undefined && a.promoExpires && date < a.promoExpires && a.promoType !== 'deferred') return a.promoAprBps;
  if (a.promoType === 'deferred' && a.promoExpires && date < a.promoExpires) return a.promoAprBps ?? 0;
  return a.aprBps ?? 0;
}

export function monthInterest(balance: Cents, aprBps: number, method: InterestMethod, days: number): Cents {
  if (balance <= 0 || aprBps <= 0) return 0;
  const apr = aprBps / 10000;
  switch (method) {
    case 'none': return 0;
    case 'monthly': return roundCents((balance * apr) / 12);
    case 'simple_daily': return roundCents(balance * (apr / 365) * days);
    case 'daily_compound': return roundCents(balance * (Math.pow(1 + apr / 365, days) - 1));
  }
}

function defaultMethod(a: FinancialAccount): InterestMethod {
  if (a.interestMethod) return a.interestMethod;
  if (a.type === 'bnpl') return 'none';
  if (a.type === 'credit_card') return 'daily_compound';
  return 'simple_daily';
}

interface State {
  a: FinancialAccount;
  bal: Cents;
  req: Cents;
  instalmentsLeft: number | null;
  deferredAccrued: Cents;
  deferredKnown: boolean;
  deferredDone: boolean;
  res: DebtResult;
}

export function simulateDebts(accounts: FinancialAccount[], opts: DebtSimOptions): DebtSimResult {
  const maxMonths = opts.maxMonths ?? 600;
  const rollover = opts.rollover ?? opts.strategy !== 'minimum';
  const notes: string[] = [];
  const states: State[] = accounts
    .filter((a) => a.active && isDebtType(a.type) && a.balance > 0)
    .map((a) => {
      const res: DebtResult = {
        accountId: a.id, name: a.name, startBalance: a.balance, payoffDate: null, months: null,
        totalInterest: 0, totalPaid: 0, neverPaysOff: false, notes: [],
      };
      const deferred = a.promoType === 'deferred' && !!a.promoExpires && opts.startDate < a.promoExpires;
      let deferredAccrued = 0;
      let deferredKnown = true;
      if (deferred) {
        if (a.deferredAccruedInterest !== undefined) deferredAccrued = a.deferredAccruedInterest;
        else if (a.promoStartDate) {
          const days = Math.max(0, diffDays(a.promoStartDate, opts.startDate));
          deferredAccrued = roundCents(a.balance * ((a.aprBps ?? 0) / 10000) * (days / 365));
          res.notes.push('Deferred interest accrued so far is estimated from the promotion start date using today\'s balance.');
        } else {
          deferredKnown = false;
          res.notes.push('Deferred-interest promotion: accrued interest is unknown (enter promo start date or accrued interest). The retroactive charge if unpaid at expiry is understated.');
        }
      }
      if (!a.minimumPayment) res.notes.push('No required payment entered; projection relies on extra payments only.');
      if (a.rateType === 'variable') res.notes.push('Variable rate: projection assumes the current rate stays unchanged.');
      const override = opts.paymentOverrides?.[a.id];
      return {
        a, bal: a.balance,
        req: override ?? monthlyRequiredPayment(a),
        instalmentsLeft: a.remainingInstalments ?? null,
        deferredAccrued, deferredKnown, deferredDone: !deferred, res,
      };
    });

  const schedule: DebtSimResult['schedule'] = [];
  let prevDate = opts.startDate;
  let month = 0;
  for (; month < maxMonths && states.some((s) => s.bal > 0); month++) {
    const date = addMonths(opts.startDate, month + 1);
    const days = diffDays(prevDate, date);
    let monthInterestTotal = 0;
    let monthPaid = 0;
    // 1. Interest
    for (const s of states) {
      if (s.bal <= 0) continue;
      const method = defaultMethod(s.a);
      const apr = applicableAprBps(s.a, prevDate);
      const i = monthInterest(s.bal, apr, method, days);
      if (!s.deferredDone) {
        s.deferredAccrued += monthInterest(s.bal, s.a.aprBps ?? 0, method === 'none' ? 'monthly' : method, days);
        if (date >= s.a.promoExpires!) {
          s.deferredDone = true;
          if (s.bal > 0) {
            s.bal += s.deferredAccrued;
            s.res.totalInterest += s.deferredAccrued;
            monthInterestTotal += s.deferredAccrued;
            s.res.notes.push(`Balance remains at promotion expiry: estimated deferred interest of ${(s.deferredAccrued / 100).toFixed(2)} is charged.`);
          }
        }
      }
      s.bal += i;
      s.res.totalInterest += i;
      monthInterestTotal += i;
    }
    // 2. Required payments
    let pool = opts.extraMonthly;
    if (month === 0 && opts.oneTimeExtra) {
      for (const [id, amt] of Object.entries(opts.oneTimeExtra)) {
        const s = states.find((x) => x.a.id === id);
        if (s && s.bal > 0) { const p = Math.min(amt, s.bal); s.bal -= p; s.res.totalPaid += p; monthPaid += p; }
      }
    }
    for (const s of states) {
      if (s.bal <= 0) { if (rollover) pool += s.req; continue; }
      let req = s.req;
      if (s.instalmentsLeft !== null) {
        if (s.instalmentsLeft <= 0) req = s.bal; // final balloon to clear any remainder
        s.instalmentsLeft--;
      }
      const pay = Math.min(req, s.bal);
      s.bal -= pay;
      s.res.totalPaid += pay;
      monthPaid += pay;
      if (rollover && pay < req) pool += req - pay;
    }
    // 3. Extra payments by strategy
    if (opts.strategy !== 'minimum') {
      const order = states.filter((s) => s.bal > 0).sort((x, y) => compare(opts.strategy, x, y, prevDate));
      for (const s of order) {
        if (pool <= 0) break;
        const p = Math.min(pool, s.bal);
        s.bal -= p; s.res.totalPaid += p; monthPaid += p; pool -= p;
      }
    }
    for (const s of states) {
      if (s.bal <= 0 && s.res.payoffDate === null) { s.res.payoffDate = date; s.res.months = month + 1; s.bal = 0; }
    }
    schedule.push({ date, totalBalance: states.reduce((t, s) => t + Math.max(0, s.bal), 0), interest: monthInterestTotal, paid: monthPaid });
    prevDate = date;
    // Detect non-amortising debts early.
    if (month === 24) {
      for (const s of states) {
        if (s.bal > 0 && s.bal >= s.res.startBalance && s.res.payoffDate === null) s.res.neverPaysOff = true;
      }
    }
  }
  for (const s of states) {
    if (s.bal > 0) {
      s.res.neverPaysOff = true;
      s.res.notes.push('Does not pay off within 50 years at this payment — payment may not cover interest.');
    } else s.res.neverPaysOff = false;
    if (!s.deferredKnown) s.res.notes.push('Estimate limited by missing deferred-interest information.');
  }
  const debts = states.map((s) => s.res);
  const totalInterest = debts.reduce((t, d) => t + d.totalInterest, 0);
  const debtFreeDate = debts.length && debts.every((d) => d.payoffDate) ? debts.map((d) => d.payoffDate!).sort().pop()! : debts.length ? null : opts.startDate;
  notes.push('Projections are estimates. Actual interest depends on statement dates, rate changes and card terms.');
  return { strategy: opts.strategy, debts, schedule, debtFreeDate, totalInterest, notes };
}

function compare(strategy: Strategy, x: State, y: State, date: ISODate): number {
  if (strategy === 'snowball') return x.bal - y.bal || x.a.name.localeCompare(y.a.name);
  if (strategy === 'avalanche') return applicableAprBps(y.a, date) - applicableAprBps(x.a, date) || x.bal - y.bal;
  return (x.a.repaymentPriority ?? 999) - (y.a.repaymentPriority ?? 999) || x.a.name.localeCompare(y.a.name);
}

/**
 * Smallest extra payment per paycheck (biweekly) needed for one debt to reach
 * `targetBalance` by `targetDate`, considering interest and required payments.
 * Returns null when unreachable within reasonable bounds.
 */
export function requiredExtraPerPaycheck(account: FinancialAccount, startDate: ISODate, targetDate: ISODate, targetBalance: Cents): Cents | null {
  if (account.balance <= targetBalance) return 0;
  const reached = (extraPerPaycheck: Cents) => {
    const monthly = roundCents((extraPerPaycheck * 26) / 12);
    const sim = simulateDebts([{ ...account, active: true }], { startDate, strategy: 'avalanche', extraMonthly: monthly, rollover: false, maxMonths: 600 });
    // balance at target date
    let bal = account.balance;
    for (const row of sim.schedule) { if (row.date <= targetDate) bal = row.totalBalance; else break; }
    return bal <= targetBalance;
  };
  if (reached(0)) return 0;
  let lo = 0;
  let hi = Math.max(account.balance, 100);
  if (!reached(hi)) return null;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (reached(mid)) hi = mid; else lo = mid;
  }
  return hi;
}
