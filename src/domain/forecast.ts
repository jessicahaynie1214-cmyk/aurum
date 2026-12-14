import { addDays, maxDate } from './dates';
import { roundCents } from './money';
import {
  debtPaymentDates,
  expenseDates,
  nextDebtPaymentAfter,
  paydaysBetween,
  resolveIncome,
} from './schedule';
import type {
  BudgetAllocation,
  Cents,
  ExpenseOccurrence,
  ExpenseSchedule,
  FinancialAccount,
  ID,
  ISODate,
  IncomeOccurrence,
  IncomeSchedule,
  SavingsFund,
} from './types';
import { isDebtType } from './types';

/**
 * THE ORACLE — rolling paycheck forecast.
 *
 * Opening position: the latest confirmed balances of the cash-pool accounts
 * (checking accounts by default). `asOf` is the balance effective date.
 *
 * Reflection rule (prevents double counting): an income or expense whose cash
 * movement date is on or before `asOf` is assumed to be ALREADY REFLECTED in the
 * opening balance and is ignored — unless the user marked that occurrence
 * 'pending' (not yet cleared), in which case it is applied on `asOf`.
 *
 * Periods: a "stub" period from asOf up to the first payday after asOf, then
 * the next three paycheck periods. Horizon ends the day before the fourth payday.
 *
 * Two views are computed and both constrain shopping capacity:
 *  - Budget basis: each item is charged to the paycheck that funds it.
 *  - Dated basis: actual dated cash movements, end-of-day, income before
 *    outflows on the same day, to catch shortfalls between paychecks.
 */

export type FlowGroup = 'income' | 'fixed' | 'variable' | 'debt' | 'savings' | 'goal' | 'other' | 'reward' | 'card_repayment';

export const GROUP_LABELS: Record<FlowGroup, string> = {
  income: 'Income',
  fixed: 'Fixed expenses',
  variable: 'Variable expenses',
  debt: 'Debt payments',
  savings: 'Savings allocations',
  goal: 'Goal contributions',
  other: 'Other committed',
  reward: 'Reward purchases',
  card_repayment: 'Card repayments (rewards)',
};

export interface GoalContributionSpec {
  goalId: ID;
  name: string;
  perPaycheck: Cents;
  startDate: ISODate;
  targetDate: ISODate;
  mandatory: boolean;
  toFundId?: ID;
  toAccountId?: ID;
  debtAccountId?: ID;
}

export interface ForecastInput {
  today: ISODate;
  accounts: FinancialAccount[];
  funds: SavingsFund[];
  incomeSchedules: IncomeSchedule[];
  incomeOverrides: IncomeOccurrence[];
  expenseSchedules: ExpenseSchedule[];
  expenseOverrides: ExpenseOccurrence[];
  allocations: BudgetAllocation[];
  goalContributions: GoalContributionSpec[];
  cashCushion: Cents;
  paychecks?: number;
}

export interface ForecastEvent {
  id: string;
  source: 'income' | 'expense' | 'debt_min' | 'goal' | 'allocation' | 'card_purchase' | 'card_repayment';
  sourceId: string;
  occurrenceId?: string;
  label: string;
  group: FlowGroup;
  date: ISODate;
  dueDate?: ISODate;
  periodKey: string;
  defaultPeriodKey: string;
  cashDelta: Cents;
  amount: Cents;
  essential: boolean;
  optional: boolean;
  estimated: boolean;
  missing: boolean;
  missingNoEstimate: boolean;
  isTransfer: boolean;
  toFundId?: ID;
  toAccountId?: ID;
  debtAccountId?: ID;
  debtDelta: Cents;
  pending: boolean;
  reassigned: boolean;
  warnings: string[];
}

export interface PeriodSummary {
  key: string;
  index: number;
  payday: ISODate | null;
  start: ISODate;
  end: ISODate;
  label: string;
  opening: Cents;
  income: Cents;
  byGroup: Record<FlowGroup, Cents>;
  outflows: Cents;
  closing: Cents;
  events: ForecastEvent[];
  lowestDated: { date: ISODate; balance: Cents };
  shoppingCapacity: Cents;
  datedCapacity: Cents;
  budgetCapacity: Cents;
}

export interface Shortfall {
  kind: 'negative' | 'cushion';
  startDate: ISODate;
  lowestDate: ISODate;
  lowestBalance: Cents;
  amount: Cents;
  contributors: { label: string; amount: Cents; date: ISODate }[];
  suggestions: string[];
}

export interface ForecastResult {
  ok: boolean;
  blockers: string[];
  warnings: string[];
  today: ISODate;
  asOf: ISODate;
  stale: boolean;
  horizonEnd: ISODate;
  openingCash: Cents;
  cushion: Cents;
  cashAccountIds: ID[];
  periods: PeriodSummary[];
  events: ForecastEvent[];
  timeline: { date: ISODate; balance: Cents }[];
  shortfalls: Shortfall[];
  budgetShortfalls: { periodKey: string; label: string; closing: Cents }[];
  missingVariables: ForecastEvent[];
  affordabilityBlocked: boolean;
  availableSpending: Cents;
  laterObligations: { label: string; date: ISODate; amount: Cents }[];
  projectedDebt: Record<ID, Cents>;
  projectedFunds: Record<ID, Cents>;
  projectedAccounts: Record<ID, Cents>;
  goalsAtRisk: ID[];
}

const emptyGroups = (): Record<FlowGroup, Cents> => ({
  income: 0, fixed: 0, variable: 0, debt: 0, savings: 0, goal: 0, other: 0, reward: 0, card_repayment: 0,
});

export function cashPoolAccounts(accounts: FinancialAccount[]): FinancialAccount[] {
  return accounts.filter(
    (a) => a.active && (a.type === 'checking' ? a.includeInCashPool !== false : a.type === 'savings' && a.includeInCashPool === true)
  );
}

function expenseGroup(s: ExpenseSchedule): FlowGroup {
  if (s.kind === 'debt_extra' || s.debtAccountId) return 'debt';
  if (s.kind === 'savings_contribution' || s.toAccountId || s.toFundId) return 'savings';
  if (s.isVariable || s.kind === 'groceries' || s.kind === 'household' || s.kind === 'variable_bill') return 'variable';
  if (s.kind === 'one_time' || s.kind === 'irregular') return 'other';
  return 'fixed';
}

export function computeForecast(input: ForecastInput): ForecastResult {
  const nPay = input.paychecks ?? 3;
  const blockers: string[] = [];
  const warnings: string[] = [];
  const cashAccts = cashPoolAccounts(input.accounts);
  const incomeOv = new Map(input.incomeOverrides.map((o) => [o.id, o]));
  const expOv = new Map(input.expenseOverrides.map((o) => [o.id, o]));
  const cushion = Math.max(0, input.cashCushion);

  if (cashAccts.length === 0) blockers.push('Add at least one active checking account to establish the opening cash position.');
  const asOf = cashAccts.length ? cashAccts.map((a) => a.balanceDate).reduce((a, b) => (a < b ? a : b)) : input.today;
  const latest = cashAccts.length ? maxDate(...cashAccts.map((a) => a.balanceDate)) : asOf;
  if (latest !== asOf) {
    warnings.push('Cash accounts have different balance dates. The forecast starts from the earliest; update all balances together in a financial review.');
  }
  const openingCash = cashAccts.reduce((s, a) => s + a.balance, 0);
  const stale = asOf < addDays(input.today, -7);

  // ---- Paydays & periods -------------------------------------------------
  const paydays = paydaysBetween(input.incomeSchedules, incomeOv, addDays(asOf, 1), addDays(asOf, 200)).slice(0, nPay + 1);
  if (!input.incomeSchedules.some((s) => s.isPrimary && s.active)) {
    blockers.push('Define a primary biweekly salary (anchor payday and net amount) to generate paycheck periods.');
  }
  const periodPaydays = paydays.slice(0, nPay);
  const horizonEnd = paydays.length > nPay ? addDays(paydays[nPay], -1) : addDays(paydays[paydays.length - 1] ?? asOf, 13);
  if (periodPaydays.some((p) => p < input.today)) {
    warnings.push('Some forecast paydays are already in the past because balances are out of date. Begin a financial review to refresh them.');
  }

  const periodKeys = ['stub', ...periodPaydays];
  const periodStart = (k: string) => (k === 'stub' ? asOf : k);
  const periodFor = (date: ISODate): string => {
    let key = 'stub';
    for (const p of periodPaydays) if (date >= p) key = p;
    return key;
  };

  const events: ForecastEvent[] = [];
  const laterObligations: ForecastResult['laterObligations'] = [];
  /** Returns the movement date, or null when already reflected. */
  const movement = (date: ISODate, status: string | undefined): { date: ISODate; pending: boolean } | null => {
    if (status === 'skipped') return null;
    if (date <= asOf) return status === 'pending' ? { date: asOf, pending: true } : null;
    if (date > horizonEnd) return null;
    return { date, pending: false };
  };
  const resolvePeriod = (override: ISODate | undefined, dueDate: ISODate, ev: { warnings: string[] }) => {
    const def = periodFor(dueDate <= asOf ? asOf : dueDate);
    if (!override) return { key: def, def, reassigned: false };
    if (override === 'stub' || periodPaydays.includes(override)) {
      if (override !== 'stub' && override > dueDate) {
        ev.warnings.push('Funded by a paycheck that arrives after the due date — cash must be available before then.');
      }
      return { key: override, def, reassigned: override !== def };
    }
    ev.warnings.push('Assigned paycheck is outside the forecast; using the default paycheck.');
    return { key: def, def, reassigned: false };
  };

  // ---- Income ------------------------------------------------------------
  for (const inc of resolveIncome(input.incomeSchedules, incomeOv, addDays(asOf, -62), horizonEnd)) {
    const mv = movement(inc.date, inc.status);
    if (!mv) continue;
    const key = periodFor(mv.date);
    events.push(base({
      id: `inc:${inc.id}`, source: 'income', sourceId: inc.scheduleId, occurrenceId: inc.id, label: inc.name, group: 'income',
      date: mv.date, dueDate: inc.date, periodKey: key, defaultPeriodKey: key, cashDelta: inc.amount, amount: inc.amount,
      pending: mv.pending, estimated: false,
    }));
  }

  // ---- Expense schedules -------------------------------------------------
  const scanFrom = addDays(asOf, -62);
  const allPaydaysForScan = paydaysBetween(input.incomeSchedules, incomeOv, scanFrom, horizonEnd);
  for (const s of input.expenseSchedules) {
    if (!s.active) continue;
    for (const due of expenseDates(s.frequency, s.anchorDate, scanFrom, addDays(horizonEnd, 62), allPaydaysForScan, s.endDate)) {
      const occId = `${s.id}:${due}`;
      const o = expOv.get(occId);
      const payDate = o?.paymentDate ?? due;
      const mv = movement(payDate, o?.status);
      if (!mv) continue;
      let amount = o?.amount;
      let missing = false;
      let missingNoEstimate = false;
      let estimated = false;
      if (amount === undefined) {
        if (s.isVariable) {
          missing = true;
          if (s.amount !== undefined) { amount = s.amount; estimated = true; }
          else { amount = 0; missingNoEstimate = true; }
        } else amount = s.amount ?? 0;
        if (!s.isVariable && s.amount === undefined) { missing = true; missingNoEstimate = true; }
      }
      const ev = base({
        id: `exp:${occId}`, source: 'expense', sourceId: s.id, occurrenceId: occId, label: s.name, group: expenseGroup(s),
        date: mv.date, dueDate: due, periodKey: '', defaultPeriodKey: '', cashDelta: -amount, amount,
        pending: mv.pending, estimated, essential: s.essential, optional: !s.essential,
      });
      ev.missing = missing;
      ev.missingNoEstimate = missingNoEstimate && s.essential;
      if (missingNoEstimate && !s.essential) ev.warnings.push('Amount not entered.');
      if (s.toAccountId || s.toFundId) { ev.isTransfer = true; ev.toAccountId = s.toAccountId; ev.toFundId = s.toFundId; }
      if (s.debtAccountId) { ev.debtAccountId = s.debtAccountId; ev.debtDelta = -amount; }
      const r = resolvePeriod(o?.fundingPayday, mv.date, ev);
      ev.periodKey = r.key; ev.defaultPeriodKey = r.def; ev.reassigned = r.reassigned;
      events.push(ev);
    }
  }

  // ---- Required debt payments -------------------------------------------
  for (const a of input.accounts) {
    if (!a.active || !isDebtType(a.type) || !a.minimumPayment || a.balance <= 0) continue;
    let remaining = a.balance;
    for (const due of debtPaymentDates(a, scanFrom, addDays(horizonEnd, 31))) {
      const occId = `debt:${a.id}:${due}`;
      const o = expOv.get(occId);
      const payDate = o?.paymentDate ?? due;
      const mv = movement(payDate, o?.status);
      if (o?.status === 'skipped' && due > asOf) warnings.push(`A required payment for ${a.name} on ${due} is marked skipped.`);
      if (!mv) continue;
      if (remaining <= 0) break;
      const amount = Math.min(o?.amount ?? a.minimumPayment, remaining);
      remaining -= amount;
      const ev = base({
        id: `debt:${occId}`, source: 'debt_min', sourceId: a.id, occurrenceId: occId, label: `${a.name} — required payment`, group: 'debt',
        date: mv.date, dueDate: due, periodKey: '', defaultPeriodKey: '', cashDelta: -amount, amount, pending: mv.pending,
        essential: true, optional: false, estimated: false,
      });
      ev.debtAccountId = a.id; ev.debtDelta = -amount;
      const r = resolvePeriod(o?.fundingPayday, mv.date, ev);
      ev.periodKey = r.key; ev.defaultPeriodKey = r.def; ev.reassigned = r.reassigned;
      events.push(ev);
    }
  }

  // ---- Goal contributions -----------------------------------------------
  for (const g of input.goalContributions) {
    if (g.perPaycheck <= 0) continue;
    for (const p of periodPaydays) {
      if (p > g.targetDate || p < g.startDate) continue;
      const ev = base({
        id: `goal:${g.goalId}:${p}`, source: 'goal', sourceId: g.goalId, label: `Goal: ${g.name}`, group: 'goal',
        date: p, periodKey: p, defaultPeriodKey: p, cashDelta: -g.perPaycheck, amount: g.perPaycheck,
        essential: g.mandatory, optional: !g.mandatory, estimated: false, pending: false,
      });
      if (g.debtAccountId) { ev.debtAccountId = g.debtAccountId; ev.debtDelta = -g.perPaycheck; }
      else { ev.isTransfer = true; ev.toFundId = g.toFundId; ev.toAccountId = g.toAccountId; }
      events.push(ev);
    }
  }

  // ---- Budget allocations (rewards, leftover allocations) ---------------
  const acctById = new Map(input.accounts.map((a) => [a.id, a]));
  for (const al of input.allocations) {
    if (al.status === 'cancelled') continue;
    // Planned items are always outstanding; completed items are reflected once dated on/before asOf.
    const effDate = al.status === 'completed' ? al.completedDate ?? al.date : al.date;
    const reflectedPurchase = al.status === 'completed' && effDate <= asOf;
    const purchaseDate = effDate <= asOf ? asOf : effDate;
    const isReward = al.kind === 'reward';
    const group: FlowGroup = isReward ? 'reward' : al.kind === 'savings_transfer' ? 'savings' : al.kind === 'debt_payment' ? 'debt' : 'other';
    const periodEv = { warnings: [] as string[] };
    const fundingKey = al.fundingPayday && (periodPaydays.includes(al.fundingPayday) || al.fundingPayday === 'stub')
      ? al.fundingPayday : periodFor(purchaseDate);

    if (al.fundingSource === 'credit_card') {
      const card = al.creditAccountId ? acctById.get(al.creditAccountId) : undefined;
      if (!card) { warnings.push(`${al.name}: linked credit card not found.`); continue; }
      if (!reflectedPurchase && purchaseDate <= horizonEnd) {
        const ev = base({
          id: `cardp:${al.id}`, source: 'card_purchase', sourceId: al.id, label: `${al.name} (on ${card.name})`, group,
          date: purchaseDate, periodKey: fundingKey, defaultPeriodKey: fundingKey, cashDelta: 0, amount: al.amount,
          optional: isReward, essential: false, estimated: false, pending: false,
        });
        ev.debtAccountId = card.id; ev.debtDelta = al.amount;
        events.push(ev);
      }
      for (const rp of cardRepayments(al, card, purchaseDate, horizonEnd)) {
        if (rp.date <= asOf) continue;
        if (rp.beyond) {
          laterObligations.push({ label: `${al.name} — card repayment`, date: rp.date, amount: rp.amount });
          continue;
        }
        const ev = base({
          id: `cardr:${al.id}:${rp.n}`, source: 'card_repayment', sourceId: al.id, label: `${al.name} — ${card.name} repayment${rp.interest ? ' (incl. est. interest)' : ''}`,
          group: 'card_repayment', date: rp.date, periodKey: periodFor(rp.date), defaultPeriodKey: periodFor(rp.date),
          cashDelta: -rp.amount, amount: rp.amount, optional: false, essential: true, estimated: rp.interest > 0, pending: false,
        });
        ev.debtAccountId = card.id; ev.debtDelta = -(rp.amount - rp.interest);
        if (rp.note) ev.warnings.push(rp.note);
        events.push(ev);
      }
      continue;
    }
    if (reflectedPurchase || purchaseDate > horizonEnd) continue;
    const ev = base({
      id: `alloc:${al.id}`, source: 'allocation', sourceId: al.id, label: al.name, group, date: purchaseDate,
      periodKey: fundingKey, defaultPeriodKey: fundingKey, cashDelta: -al.amount, amount: al.amount,
      optional: isReward || al.kind === 'other', essential: false, estimated: false, pending: purchaseDate === asOf && al.date < asOf,
    });
    if (al.kind === 'savings_transfer') { ev.isTransfer = true; ev.toFundId = al.toFundId; ev.toAccountId = al.toAccountId; }
    if (al.kind === 'debt_payment' && al.debtAccountId) { ev.debtAccountId = al.debtAccountId; ev.debtDelta = -al.amount; }
    ev.warnings.push(...periodEv.warnings);
    events.push(ev);
  }

  // ---- Dated timeline ----------------------------------------------------
  events.sort(compareEvents);
  const timeline: { date: ISODate; balance: Cents }[] = [{ date: asOf, balance: openingCash }];
  let bal = openingCash;
  for (let i = 0; i < events.length; i++) {
    bal += events[i].cashDelta;
    const next = events[i + 1];
    if (!next || next.date !== events[i].date) timeline.push({ date: events[i].date, balance: bal });
  }

  // ---- Period summaries (budget basis) ----------------------------------
  const periods: PeriodSummary[] = [];
  let carry = openingCash;
  periodKeys.forEach((key, index) => {
    const start = periodStart(key);
    const nextKey = periodKeys[index + 1];
    const end = nextKey ? addDays(nextKey, -1) : horizonEnd;
    const evs = events.filter((e) => e.periodKey === key);
    const byGroup = emptyGroups();
    let income = 0;
    let outflows = 0;
    for (const e of evs) {
      if (e.cashDelta > 0) { income += e.cashDelta; byGroup.income += e.cashDelta; }
      else if (e.cashDelta < 0) { outflows += -e.cashDelta; byGroup[e.group] += -e.cashDelta; }
    }
    const opening = carry;
    const closing = opening + income - outflows;
    carry = closing;
    const lowest = lowestBetween(timeline, start, end);
    periods.push({
      key, index, payday: key === 'stub' ? null : key, start, end,
      label: key === 'stub' ? 'Before next paycheck' : `Paycheck ${index}`,
      opening, income, byGroup, outflows, closing, events: evs, lowestDated: lowest,
      shoppingCapacity: 0, datedCapacity: 0, budgetCapacity: 0,
    });
  });

  // ---- Shopping capacity (cumulative, forward-looking) ------------------
  for (let i = 0; i < periods.length; i++) {
    const p = periods[i];
    const datedMin = timeline.filter((t) => t.date >= p.start).reduce((m, t) => Math.min(m, t.balance), Infinity);
    const datedFloor = timeline.length ? (datedMin === Infinity ? bal : datedMin) : 0;
    // Also respect the balance entering the period (purchases happen within it).
    const entering = balanceAt(timeline, p.start);
    const dated = Math.min(datedFloor, entering) - cushion;
    const budget = Math.min(...periods.slice(i).map((q) => q.closing)) - cushion;
    p.datedCapacity = dated;
    p.budgetCapacity = budget;
    p.shoppingCapacity = Math.max(0, Math.min(dated, budget));
  }

  // ---- Shortfalls --------------------------------------------------------
  const shortfalls = findShortfalls(timeline, events, cushion);
  const budgetShortfalls = periods.filter((p) => p.closing < 0).map((p) => ({ periodKey: p.key, label: p.label, closing: p.closing }));

  const missingVariables = events.filter((e) => e.missing);
  const affordabilityBlocked = events.some((e) => e.missingNoEstimate) || blockers.length > 0;
  if (events.some((e) => e.missingNoEstimate)) {
    warnings.push('Essential expenses are missing amounts and have no estimate. Shopping capacity cannot be confirmed until they are entered.');
  }

  // ---- Projections at horizon end ---------------------------------------
  const projectedDebt: Record<ID, Cents> = {};
  const projectedFunds: Record<ID, Cents> = {};
  const projectedAccounts: Record<ID, Cents> = {};
  for (const a of input.accounts) {
    if (isDebtType(a.type)) projectedDebt[a.id] = a.balance;
    else projectedAccounts[a.id] = a.balance;
  }
  for (const f of input.funds) projectedFunds[f.id] = f.balance;
  const fundAcct = new Map(input.funds.map((f) => [f.id, f.accountId]));
  for (const e of events) {
    if (e.debtAccountId && e.debtDelta) projectedDebt[e.debtAccountId] = (projectedDebt[e.debtAccountId] ?? 0) + e.debtDelta;
    if (e.isTransfer) {
      if (e.toFundId) {
        projectedFunds[e.toFundId] = (projectedFunds[e.toFundId] ?? 0) + e.amount;
        const acc = fundAcct.get(e.toFundId);
        if (acc) projectedAccounts[acc] = (projectedAccounts[acc] ?? 0) + e.amount;
      } else if (e.toAccountId) projectedAccounts[e.toAccountId] = (projectedAccounts[e.toAccountId] ?? 0) + e.amount;
    }
  }
  if (cashAccts.length) projectedAccounts[cashAccts[0].id] = (projectedAccounts[cashAccts[0].id] ?? 0) + (bal - openingCash);

  const goalsAtRisk = shortfalls.length
    ? [...new Set(events.filter((e) => e.source === 'goal' && e.date <= shortfalls[shortfalls.length - 1].lowestDate).map((e) => e.sourceId))]
    : [];

  const availableSpending = affordabilityBlocked ? 0 : periods[0]?.shoppingCapacity ?? 0;

  return {
    ok: blockers.length === 0,
    blockers, warnings, today: input.today, asOf, stale, horizonEnd, openingCash, cushion,
    cashAccountIds: cashAccts.map((a) => a.id), periods, events, timeline, shortfalls, budgetShortfalls,
    missingVariables, affordabilityBlocked, availableSpending, laterObligations,
    projectedDebt, projectedFunds, projectedAccounts, goalsAtRisk,
  };
}

function base(p: Partial<ForecastEvent> & Pick<ForecastEvent, 'id' | 'source' | 'sourceId' | 'label' | 'group' | 'date' | 'periodKey' | 'defaultPeriodKey' | 'cashDelta' | 'amount'>): ForecastEvent {
  return {
    essential: false, optional: false, estimated: false, missing: false, missingNoEstimate: false, isTransfer: false,
    debtDelta: 0, pending: false, reassigned: false, warnings: [], ...p,
  } as ForecastEvent;
}

function compareEvents(a: ForecastEvent, b: ForecastEvent): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  // Same day: deposits are assumed to clear before outflows.
  const ai = a.cashDelta > 0 ? 0 : 1;
  const bi = b.cashDelta > 0 ? 0 : 1;
  if (ai !== bi) return ai - bi;
  return a.id.localeCompare(b.id);
}

function balanceAt(timeline: { date: ISODate; balance: Cents }[], date: ISODate): Cents {
  let b = timeline[0]?.balance ?? 0;
  for (const t of timeline) { if (t.date <= date) b = t.balance; else break; }
  return b;
}

function lowestBetween(timeline: { date: ISODate; balance: Cents }[], start: ISODate, end: ISODate) {
  let best = { date: start, balance: balanceAt(timeline, start) };
  for (const t of timeline) if (t.date >= start && t.date <= end && t.balance < best.balance) best = { ...t };
  return best;
}

function findShortfalls(timeline: { date: ISODate; balance: Cents }[], events: ForecastEvent[], cushion: Cents): Shortfall[] {
  const out: Shortfall[] = [];
  let i = 0;
  while (i < timeline.length) {
    if (timeline[i].balance >= cushion) { i++; continue; }
    const startIdx = i;
    let low = timeline[i];
    while (i < timeline.length && timeline[i].balance < cushion) {
      if (timeline[i].balance < low.balance) low = timeline[i];
      i++;
    }
    const startDate = timeline[startIdx].date;
    // Contributors: outflows from the last healthy point up to the lowest point.
    const windowStart = startIdx > 0 ? timeline[startIdx - 1].date : startDate;
    const window = events.filter((e) => e.cashDelta < 0 && e.date >= windowStart && e.date <= low.date);
    const contributors = [...window].sort((a, b) => a.cashDelta - b.cashDelta).slice(0, 5)
      .map((e) => ({ label: e.label, amount: -e.cashDelta, date: e.date }));
    const before = events.filter((e) => e.cashDelta < 0 && e.date <= low.date);
    const suggestions: string[] = [];
    const rewards = before.filter((e) => e.group === 'reward');
    if (rewards.length) suggestions.push(`Postpone or cancel reward purchases: ${rewards.map((e) => e.label).join(', ')}.`);
    const optional = before.filter((e) => e.source === 'expense' && !e.essential);
    if (optional.length) suggestions.push(`Reduce or move optional expenses: ${[...new Set(optional.map((e) => e.label))].slice(0, 4).join(', ')}.`);
    const goals = before.filter((e) => e.source === 'goal' && e.optional);
    if (goals.length) suggestions.push(`Reallocate optional goal contributions: ${[...new Set(goals.map((e) => e.label))].join(', ')}.`);
    const moved = before.filter((e) => e.reassigned);
    if (moved.length) suggestions.push('Review reassigned expenses so each is funded before it is due.');
    if (!suggestions.length) suggestions.push('Consider moving savings into checking or reviewing the timing of upcoming bills.');
    const negative = low.balance < 0;
    out.push({
      kind: negative ? 'negative' : 'cushion',
      startDate, lowestDate: low.date, lowestBalance: low.balance,
      amount: cushion - low.balance,
      contributors, suggestions,
    });
  }
  return out;
}

interface Repayment { n: number; date: ISODate; amount: Cents; interest: Cents; beyond: boolean; note?: string }

/**
 * Repayment cash flows for a reward bought on a credit card.
 * - immediate: paid in full from cash on the purchase date (no new debt remains).
 * - next_due: paid in full on the first card payment date after the purchase.
 *   Interest is estimated only when the card already carries a balance (no grace period).
 * - instalments: equal principal over N card payment dates with interest on the remaining principal.
 * Repayments after the horizon are reported separately (not silently dropped).
 */
export function cardRepayments(al: BudgetAllocation, card: FinancialAccount, purchaseDate: ISODate, horizonEnd: ISODate): Repayment[] {
  const mode = al.cardRepayment ?? 'next_due';
  const apr = effectiveApr(card, purchaseDate) / 10000;
  if (mode === 'immediate') return [{ n: 0, date: purchaseDate, amount: al.amount, interest: 0, beyond: purchaseDate > horizonEnd }];
  const dates: ISODate[] = [];
  let cursor = purchaseDate;
  const count = mode === 'instalments' ? Math.max(1, al.instalmentCount ?? 3) : 1;
  let note: string | undefined;
  for (let i = 0; i < count; i++) {
    const d = nextDebtPaymentAfter(card, cursor);
    if (!d) {
      const fallback = addDays(cursor, i === 0 ? 25 : 30);
      dates.push(fallback);
      note = 'Card has no payment date set; repayment date estimated.';
      cursor = fallback;
    } else { dates.push(d); cursor = d; }
  }
  const out: Repayment[] = [];
  let remaining = al.amount;
  let prev = purchaseDate;
  const carriesBalance = card.balance > 0;
  for (let i = 0; i < dates.length; i++) {
    const principal = i === dates.length - 1 ? remaining : Math.ceil(al.amount / count);
    const days = Math.max(0, (Date.parse(dates[i]) - Date.parse(prev)) / 86_400_000);
    const accrues = mode === 'instalments' ? i > 0 || carriesBalance : carriesBalance;
    const interest = accrues ? roundCents(remaining * apr * (days / 365)) : 0;
    out.push({ n: i + 1, date: dates[i], amount: principal + interest, interest, beyond: dates[i] > horizonEnd, note });
    remaining -= principal;
    prev = dates[i];
  }
  return out;
}

export function effectiveApr(a: FinancialAccount, date: ISODate): number {
  if (a.promoAprBps !== undefined && a.promoExpires && date < a.promoExpires) return a.promoAprBps;
  return a.aprBps ?? 0;
}

// ---------------------------------------------------------------------------
// Affordability
// ---------------------------------------------------------------------------

export interface PurchaseSpec {
  name: string;
  amount: Cents;
  fundingPayday: ISODate;
  date?: ISODate;
  fundingSource: 'cash' | 'credit_card';
  creditAccountId?: ID;
  cardRepayment?: BudgetAllocation['cardRepayment'];
  instalmentCount?: number;
  excludeAllocationId?: ID;
}

export interface PurchaseEvaluation {
  affordable: boolean;
  reasons: string[];
  after?: ForecastResult;
}

/**
 * A purchase is affordable when, after adding it, the forecast has no dated
 * point below the cushion and no paycheck budget closes below the cushion.
 * Pre-existing shortfalls therefore block new discretionary purchases.
 */
export function evaluatePurchase(input: ForecastInput, spec: PurchaseSpec): PurchaseEvaluation {
  const reasons: string[] = [];
  const baseline = computeForecast(input);
  if (!baseline.ok) return { affordable: false, reasons: baseline.blockers };
  if (baseline.events.some((e) => e.missingNoEstimate)) {
    reasons.push('Essential expenses are missing amounts; enter them before allocating rewards.');
    return { affordable: false, reasons };
  }
  const p = baseline.periods.find((x) => x.key === spec.fundingPayday);
  if (!p) return { affordable: false, reasons: ['That paycheck is not in the current forecast.'] };
  if (spec.fundingSource === 'credit_card') {
    const card = input.accounts.find((a) => a.id === spec.creditAccountId);
    if (!card) return { affordable: false, reasons: ['Select a credit card.'] };
    if (card.purchaseUse !== 'planned_purchases') return { affordable: false, reasons: [`${card.name} is designated repayment-only.`] };
    if (card.creditLimit !== undefined) {
      const projected = (baseline.projectedDebt[card.id] ?? card.balance) + spec.amount;
      if (projected > card.creditLimit) reasons.push(`Would exceed the ${card.name} credit limit.`);
    }
  }
  const alloc: BudgetAllocation = {
    id: '__candidate__', kind: 'reward', name: spec.name, fundingPayday: spec.fundingPayday, date: spec.date ?? spec.fundingPayday,
    amount: spec.amount, fundingSource: spec.fundingSource, creditAccountId: spec.creditAccountId, cardRepayment: spec.cardRepayment,
    instalmentCount: spec.instalmentCount, status: 'planned', createdAt: '',
  };
  const after = computeForecast({
    ...input,
    allocations: [...input.allocations.filter((a) => a.id !== spec.excludeAllocationId), alloc],
  });
  if (after.shortfalls.length) {
    const s = after.shortfalls[0];
    reasons.push(
      s.kind === 'negative'
        ? `Would overdraw cash by ${(-s.lowestBalance / 100).toFixed(2)} on ${s.lowestDate}.`
        : `Would breach the minimum cash cushion on ${s.lowestDate}.`
    );
  }
  const lowBudget = after.periods.find((q) => q.closing < input.cashCushion);
  if (lowBudget) reasons.push(`${lowBudget.label} budget would close below the cushion.`);
  return { affordable: reasons.length === 0, reasons, after };
}

/** Earliest paycheck in the forecast horizon that can fund the purchase, or null. */
export function earliestAffordablePaycheck(input: ForecastInput, spec: Omit<PurchaseSpec, 'fundingPayday'>): { payday: ISODate | null; evaluations: Record<string, PurchaseEvaluation> } {
  const f = computeForecast(input);
  const evaluations: Record<string, PurchaseEvaluation> = {};
  for (const p of f.periods) {
    if (!p.payday) continue;
    const ev = evaluatePurchase(input, { ...spec, fundingPayday: p.payday, date: spec.date && spec.date > p.payday ? spec.date : p.payday });
    evaluations[p.payday] = ev;
    if (ev.affordable) return { payday: p.payday, evaluations };
  }
  return { payday: null, evaluations };
}
