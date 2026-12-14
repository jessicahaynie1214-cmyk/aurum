import { useMemo, useState } from 'react';
import { useApp } from '../context';
import {
  Badge, Button, Callout, Card, DateInput, Empty, Field, Modal, MoneyInput, Select, Stat, Tabs, TextArea, TextInput, Toggle,
  attempt, fmtDate, useConfirm,
} from '../components';
import { computeForecast, GROUP_LABELS, type FlowGroup, type ForecastEvent, type ForecastInput, type PeriodSummary } from '../../domain/forecast';
import { simulateDebts } from '../../domain/debt';
import { analyseGoal } from '../../domain/goals';
import { paydaysBetween } from '../../domain/schedule';
import { addDays } from '../../domain/dates';
import { isDebtType, type BudgetAllocation, type ExpenseSchedule, type IncomeSchedule } from '../../domain/types';
import * as fin from '../../services/finance';
import { saveGoal } from '../../services/goals';
import { mutate, nowIso, uid } from '../../db/repo';
import { db } from '../../db/db';
import { EXPENSE_KINDS, FREQUENCIES, expenseKindLabel } from '../util';

type Tab = 'forecast' | 'income' | 'expenses' | 'checklist' | 'whatif' | 'history';

export function Oracle() {
  const { data, sub, go } = useApp();
  const tab = (sub as Tab) ?? 'forecast';
  return (
    <div>
      <div className="page-head">
        <div>
          <h1><span className="sym">☽</span>{data.settings.moduleNames.oracle}</h1>
          <p>Paycheck planner — what each of the next three paychecks must carry, and what is truly free.</p>
        </div>
      </div>
      <Tabs<Tab> value={tab} onChange={(t) => go('oracle', t)} tabs={[
        { value: 'forecast', label: 'Forecast' }, { value: 'income', label: 'Income' }, { value: 'expenses', label: 'Expenses' },
        { value: 'checklist', label: 'Checklist' }, { value: 'whatif', label: 'What-if' }, { value: 'history', label: 'Completed' },
      ]} />
      {tab === 'forecast' && <ForecastView />}
      {tab === 'income' && <IncomeView />}
      {tab === 'expenses' && <ExpensesView />}
      {tab === 'checklist' && <ChecklistView />}
      {tab === 'whatif' && <WhatIf />}
      {tab === 'history' && <BudgetHistory />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Forecast
// ---------------------------------------------------------------------------

export function ForecastView({ compact }: { compact?: boolean }) {
  const { plan, money, data, go } = useApp();
  const f = plan.forecast;
  const [editing, setEditing] = useState<ForecastEvent | null>(null);
  const [allocFor, setAllocFor] = useState<string | null>(null);
  if (!f.ok) {
    return <Card><Callout tone="warn" title="The Oracle needs more information">{f.blockers.map((b) => <p key={b}>{b}</p>)}</Callout>
      <div className="row"><Button onClick={() => go('treasury', 'accounts')}>Add accounts</Button><Button onClick={() => go('oracle', 'income')}>Set up salary</Button></div></Card>;
  }
  return (
    <div className="stack">
      <div className="grid-4">
        <Stat label="Opening cash" value={money(f.openingCash)} hint={`Confirmed ${fmtDate(f.asOf)}`} />
        <Stat label="Minimum cushion" value={money(f.cushion)} />
        <Stat label="Available spending now" value={f.affordabilityBlocked ? '—' : money(f.availableSpending)} tone={f.shortfalls.length ? 'bad' : 'good'} />
        <Stat label="Forecast through" value={fmtDate(f.horizonEnd)} />
      </div>
      {f.warnings.map((w) => <Callout key={w} tone="warn">{w}</Callout>)}
      {f.shortfalls.map((s, i) => (
        <Callout key={i} tone="bad" title={s.kind === 'negative' ? `Cash shortfall of ${money(-s.lowestBalance)} on ${fmtDate(s.lowestDate)}` : `Below your cushion by ${money(s.amount)} on ${fmtDate(s.lowestDate)}`}>
          <p>Starting {fmtDate(s.startDate)}; lowest projected balance {money(s.lowestBalance)}.</p>
          <p className="small"><strong>Main contributors:</strong> {s.contributors.map((c) => `${c.label} (${money(c.amount)}, ${fmtDate(c.date)})`).join('; ')}</p>
          <ul className="small">{s.suggestions.map((x) => <li key={x}>{x}</li>)}</ul>
          <p className="tiny muted">Nothing is changed automatically. Required debt payments are never suggested for skipping.</p>
        </Callout>
      ))}
      {f.budgetShortfalls.map((b) => <Callout key={b.periodKey} tone="bad" title={`${b.label} budget is overdrawn`}>Planned outflows exceed what this paycheck can fund by {money(-b.closing)}.</Callout>)}
      {f.missingVariables.length > 0 && <MissingVariables />}
      <div className={compact ? 'stack' : 'grid-2'}>
        {f.periods.map((p) => <PeriodCard key={p.key} p={p} onEvent={setEditing} onAllocate={() => setAllocFor(p.key)} />)}
      </div>
      {f.laterObligations.length > 0 && (
        <Card title="Obligations after the forecast horizon">
          {f.laterObligations.map((o, i) => <div key={i} className="flow-line"><span>{o.label} · {fmtDate(o.date)}</span><span className="num">{money(o.amount)}</span></div>)}
        </Card>
      )}
      <details className="explain">
        <summary>How this forecast is calculated</summary>
        <p>Opening cash is the confirmed balance of your checking accounts as of {fmtDate(f.asOf)}. Items dated on or before that date are assumed to be already reflected in the balance unless you mark them "not yet cleared".</p>
        <p>Each paycheck: opening cash + income − fixed − variable − debt payments − savings and goal contributions − other commitments − reward purchases = closing cash, carried into the next paycheck.</p>
        <p>Shopping capacity is the smallest of (a) the lowest projected dated balance from that point to the end of the forecast and (b) the lowest paycheck closing balance from that paycheck on, minus your cushion — so spending earlier always reduces later capacity.</p>
        <p>Credit-card purchases add to the card balance and create a dated repayment; available credit is never treated as spending money.</p>
      </details>
      {editing && <OccurrenceEditor ev={editing} onClose={() => setEditing(null)} />}
      {allocFor && <AllocationEditor periodKey={allocFor} allocation={null} onClose={() => setAllocFor(null)} />}
      {data.allocations.length === 0 && null}
    </div>
  );
}

function PeriodCard({ p, onEvent, onAllocate }: { p: PeriodSummary; onEvent: (e: ForecastEvent) => void; onAllocate: () => void }) {
  const { money, today, data } = useApp();
  const [open, setOpen] = useState(false);
  const done = p.payday ? data.budgetPlans.some((b) => b.payday === p.payday) : false;
  const groups = (Object.keys(GROUP_LABELS) as FlowGroup[]).filter((g) => g !== 'income' && p.byGroup[g] > 0);
  return (
    <Card className="period" title={p.payday ? `${p.label} · ${fmtDate(p.payday, 'long')}` : p.label}
      subtitle={`${fmtDate(p.start)} – ${fmtDate(p.end)}`}
      actions={<>{done && <Badge tone="good">Plan completed</Badge>}<Badge tone={p.shoppingCapacity > 0 ? 'accent' : 'warn'}>Can spend {money(p.shoppingCapacity)}</Badge></>}>
      <div className="flow-line"><span>Opening cash</span><span className="num">{money(p.opening)}</span></div>
      <div className="flow-line"><span>+ Income</span><span className="num pos">{money(p.income)}</span></div>
      {groups.map((g) => <div key={g} className="flow-line"><span>− {GROUP_LABELS[g]}</span><span className="num">{money(p.byGroup[g])}</span></div>)}
      <div className="flow-line total"><span>Projected closing cash</span><span className={`num ${p.closing < 0 ? 'neg' : ''}`}>{money(p.closing)}</span></div>
      <div className="flow-line sub"><span>Lowest dated balance</span><span className="num">{money(p.lowestDated.balance)} · {fmtDate(p.lowestDated.date)}</span></div>
      <div className="row">
        <Button small onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} {p.events.length} items</Button>
        {p.payday && <Button small onClick={onAllocate}>Allocate leftover</Button>}
        {p.payday && p.payday <= today && !done && <Button small variant="ghost" onClick={() => attempt(() => fin.completePaycheckPlan(p.payday!, today), 'Paycheck plan saved to history')}>Complete plan</Button>}
      </div>
      {open && (
        <div>
          {p.events.length === 0 && <p className="muted small">Nothing scheduled.</p>}
          {p.events.map((e) => {
            const editable = ['expense', 'debt_min', 'income'].includes(e.source) || (e.source === 'allocation' && !e.label.startsWith('Reward:'));
            return (
              <div key={e.id} className={`event-row ${editable ? 'clickable' : ''}`} onClick={() => editable && onEvent(e)} role={editable ? 'button' : undefined} tabIndex={editable ? 0 : undefined}>
                <span>{e.label}</span>
                <span className={`num ${e.cashDelta > 0 ? 'pos' : ''}`}>{e.cashDelta === 0 ? `${money(e.amount)} on card` : money(e.cashDelta)}</span>
                <div className="event-meta">
                  <span>{fmtDate(e.date)}{e.dueDate && e.dueDate !== e.date ? ` (due ${fmtDate(e.dueDate)})` : ''}</span>
                  {e.essential && e.source !== 'income' && <Badge>Essential</Badge>}
                  {e.missing && <Badge tone={e.missingNoEstimate ? 'bad' : 'warn'}>{e.missingNoEstimate ? 'Amount missing' : 'Estimate — not entered'}</Badge>}
                  {e.reassigned && <Badge tone="info">Reassigned</Badge>}
                  {e.pending && <Badge tone="info">Not yet cleared</Badge>}
                  {e.isTransfer && <Badge>Transfer to savings</Badge>}
                  {e.warnings.map((w) => <Badge key={w} tone="warn">{w}</Badge>)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function MissingVariables() {
  const { plan, money } = useApp();
  const missing = plan.forecast.missingVariables;
  return (
    <Card title="Enter variable expenses" symbol="✎" subtitle="Variable amounts are entered for each paycheck. Unentered essentials are never assumed to be zero.">
      {missing.map((e) => <MissingRow key={e.id} e={e} money={money} />)}
    </Card>
  );
}

function MissingRow({ e, money }: { e: ForecastEvent; money: (c: number) => string }) {
  const [amt, setAmt] = useState<number | undefined>(undefined);
  return (
    <div className="row" style={{ marginBottom: 8 }}>
      <div className="grow" style={{ flex: 1, minWidth: 160 }}>
        <div className="title-line">{e.label}</div>
        <div className="muted small">Due {fmtDate(e.dueDate)} · {e.missingNoEstimate ? 'no estimate' : `estimate ${money(e.amount)}`}</div>
      </div>
      <div style={{ width: 150 }}><MoneyInput value={amt} onChange={setAmt} ariaLabel={`Amount for ${e.label}`} /></div>
      <Button small variant="primary" disabled={amt === undefined} onClick={() => attempt(() => fin.saveExpenseOverride({ id: e.occurrenceId!, scheduleId: e.sourceId, dueDate: e.dueDate!, amount: amt, status: 'planned' }), 'Saved')}>Save</Button>
    </div>
  );
}

function OccurrenceEditor({ ev, onClose }: { ev: ForecastEvent; onClose: () => void }) {
  const { data, plan, money } = useApp();
  const isIncome = ev.source === 'income';
  if (ev.source === 'allocation') {
    const al = data.allocations.find((a) => a.id === ev.sourceId)!;
    return <AllocationEditor periodKey={al.fundingPayday} allocation={al} onClose={onClose} />;
  }
  const scheduleId = ev.source === 'debt_min' ? `debt:${ev.sourceId}` : ev.sourceId;
  const occId = ev.source === 'debt_min' ? `debt:${ev.sourceId}:${ev.dueDate}` : ev.occurrenceId!;
  const existingExp = data.expenseOccurrences.find((o) => o.id === occId);
  const existingInc = data.incomeOccurrences.find((o) => o.id === ev.occurrenceId);
  const [amount, setAmount] = useState<number | undefined>(isIncome ? existingInc?.amount : existingExp?.amount);
  const [funding, setFunding] = useState<string>(existingExp?.fundingPayday ?? '');
  const [payDate, setPayDate] = useState<string>((isIncome ? existingInc?.actualDate : existingExp?.paymentDate) ?? '');
  const [status, setStatus] = useState<'planned' | 'pending' | 'skipped'>((isIncome ? existingInc?.status : existingExp?.status) ?? 'planned');
  const paychecks = plan.forecast.periods.map((p) => ({ value: p.key === 'stub' ? 'stub' : p.key, label: p.payday ? `${p.label} — ${fmtDate(p.payday)}` : 'Before next paycheck (current cash)' }));
  const save = async () => {
    if (isIncome) {
      const scheduled = ev.occurrenceId!.slice(ev.sourceId.length + 1);
      return fin.saveIncomeOverride({ id: ev.occurrenceId!, scheduleId: ev.sourceId, scheduledDate: scheduled, amount, actualDate: payDate || undefined, status });
    }
    return fin.saveExpenseOverride({ id: occId, scheduleId, dueDate: ev.dueDate!, amount, fundingPayday: funding || undefined, paymentDate: payDate || undefined, status });
  };
  const clear = () => (isIncome ? fin.clearIncomeOverride(ev.occurrenceId!) : fin.clearExpenseOverride(occId));
  return (
    <Modal open onClose={onClose} title={ev.label} footer={<>
      {(existingExp || existingInc) && <Button variant="ghost" onClick={async () => { if (await attempt(clear, 'Reset to schedule')) onClose(); }}>Reset to schedule</Button>}
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={async () => { if (await attempt(save, 'Saved')) onClose(); }}>Save</Button>
    </>}>
      <div className="form-grid">
        <Field label={isIncome ? 'Paycheck amount for this date' : 'Amount for this occurrence'} hint={`Scheduled: ${money(ev.amount)}`}>
          <MoneyInput value={amount} onChange={setAmount} placeholder={(ev.amount / 100).toFixed(2)} />
        </Field>
        <Field label={isIncome ? 'Actual deposit date (payday adjustment)' : 'Planned payment date'} hint={isIncome ? undefined : `Due ${fmtDate(ev.dueDate)}`}>
          <DateInput value={payDate} onChange={setPayDate} />
        </Field>
        {!isIncome && (
          <Field label="Funded by paycheck" hint="Which paycheck sets the money aside. The bill is still paid on its payment date.">
            <Select value={funding || ev.defaultPeriodKey} onChange={(v) => setFunding(v === ev.defaultPeriodKey ? '' : v)} options={paychecks} />
          </Field>
        )}
        <Field label="Status">
          <Select value={status} onChange={setStatus} options={[
            { value: 'planned', label: 'Planned' },
            { value: 'pending', label: isIncome ? 'Not yet deposited (count even if dated before balances)' : 'Not yet cleared (count even if dated before balances)' },
            { value: 'skipped', label: isIncome ? 'Will not be received' : 'Skip this occurrence' },
          ]} />
        </Field>
      </div>
      {ev.source === 'debt_min' && status === 'skipped' && <Callout tone="bad" title="Required payment">Skipping a required debt payment can incur fees, interest and credit damage. Only skip if it has been paid another way.</Callout>}
    </Modal>
  );
}

export function AllocationEditor({ periodKey, allocation, onClose }: { periodKey: string; allocation: BudgetAllocation | null; onClose: () => void }) {
  const { data, plan, money } = useApp();
  const period = plan.forecast.periods.find((p) => p.key === periodKey);
  const [a, setA] = useState<BudgetAllocation>(allocation ?? {
    id: uid(), kind: 'savings_transfer', name: '', fundingPayday: periodKey, date: periodKey === 'stub' ? plan.forecast.asOf : periodKey, amount: 0,
    fundingSource: 'cash', status: 'planned', createdAt: nowIso(),
  });
  const set = (p: Partial<BudgetAllocation>) => setA((x) => ({ ...x, ...p }));
  const funds = data.funds.filter((f) => f.active);
  const debts = data.accounts.filter((x) => x.active && isDebtType(x.type));
  return (
    <Modal open onClose={onClose} title={allocation ? 'Edit allocation' : 'Allocate leftover money'} footer={<>
      {allocation && <Button variant="danger" onClick={async () => { if (await attempt(() => fin.deleteAllocation(a.id), 'Allocation removed')) onClose(); }}>Remove</Button>}
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={async () => {
        const name = a.name || (a.kind === 'savings_transfer' ? `Transfer to ${funds.find((f) => f.id === a.toFundId)?.name ?? data.accounts.find((x) => x.id === a.toAccountId)?.name ?? 'savings'}` : a.kind === 'debt_payment' ? `Extra payment: ${debts.find((d) => d.id === a.debtAccountId)?.name ?? ''}` : 'Allocation');
        if (await attempt(() => fin.saveAllocation({ ...a, name }), 'Allocation saved')) onClose();
      }}>Save</Button>
    </>}>
      {period && <p className="muted small">Shopping capacity available from this paycheck: {money(period.shoppingCapacity)}. Allocations are only made when you choose — nothing is swept automatically.</p>}
      <div className="form-grid">
        <Field label="Type"><Select value={a.kind as any} onChange={(v: any) => set({ kind: v })} options={[{ value: 'savings_transfer', label: 'Move to savings' }, { value: 'debt_payment', label: 'Extra debt payment' }, { value: 'other', label: 'Other planned spending' }]} /></Field>
        <Field label="Amount"><MoneyInput value={a.amount} onChange={(c) => set({ amount: c ?? 0 })} /></Field>
        {a.kind === 'savings_transfer' && (
          <Field label="Destination"><Select value={a.toFundId ? `f:${a.toFundId}` : a.toAccountId ? `a:${a.toAccountId}` : ''} onChange={(v) => set(v.startsWith('f:') ? { toFundId: v.slice(2), toAccountId: funds.find((f) => f.id === v.slice(2))?.accountId } : { toAccountId: v.slice(2), toFundId: undefined })}
            options={[{ value: '', label: 'Choose…' }, ...funds.map((f) => ({ value: `f:${f.id}`, label: `Fund: ${f.name}` })), ...data.accounts.filter((x) => x.active && x.type === 'savings').map((x) => ({ value: `a:${x.id}`, label: `Account (unallocated): ${x.name}` }))]} /></Field>
        )}
        {a.kind === 'debt_payment' && (
          <Field label="Debt"><Select value={a.debtAccountId ?? ''} onChange={(v) => set({ debtAccountId: v })} options={[{ value: '', label: 'Choose…' }, ...debts.map((d) => ({ value: d.id, label: d.name }))]} /></Field>
        )}
        {a.kind === 'other' && <Field label="Description"><TextInput value={a.name} onChange={(v) => set({ name: v })} /></Field>}
        <Field label="Date of the transfer / payment"><DateInput value={a.date} onChange={(v) => set({ date: v })} /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Income
// ---------------------------------------------------------------------------

function IncomeView() {
  const { data, money, today } = useApp();
  const [editing, setEditing] = useState<IncomeSchedule | null>(null);
  const primary = data.incomeSchedules.find((s) => s.isPrimary && s.active);
  const ov = new Map(data.incomeOccurrences.map((o) => [o.id, o]));
  const upcoming = primary ? paydaysBetween([primary], ov, today, addDays(today, 120)) : [];
  return (
    <div className="stack">
      <div className="row-between">
        <p className="muted small">Paychecks recur every 14 days from your anchor payday — biweekly, never semimonthly.</p>
        <div className="row">
          <Button onClick={() => setEditing(newIncome(today, false, 'bonus'))}>Add bonus / one-time</Button>
          <Button variant="primary" onClick={() => setEditing(newIncome(today, !primary))}>{primary ? 'Add income' : 'Set up salary'}</Button>
        </div>
      </div>
      <Card title="Income schedules">
        {data.incomeSchedules.length ? <div className="list">{data.incomeSchedules.map((s) => (
          <div key={s.id} className="list-item clickable" role="button" tabIndex={0} onClick={() => setEditing(s)}>
            <div className="grow"><div className="title-line">{s.name} {s.isPrimary && <Badge tone="accent">Primary salary</Badge>} {!s.active && <Badge>Inactive</Badge>}</div>
              <div className="muted small">{s.frequency === 'biweekly' ? `Every 14 days from ${fmtDate(s.anchorDate)}` : s.frequency === 'monthly' ? `Monthly from ${fmtDate(s.anchorDate)}` : `Once on ${fmtDate(s.anchorDate)}`}{s.grossAmount !== undefined && ` · gross ${money(s.grossAmount)}`}</div></div>
            <div className="num">{money(s.netAmount)}</div>
          </div>
        ))}</div> : <Empty>No income yet.</Empty>}
      </Card>
      {upcoming.length > 0 && (
        <Card title="Upcoming paydays">
          <div className="chips">{upcoming.map((d) => <span key={d} className="badge badge-accent">{fmtDate(d, 'long')}</span>)}</div>
          <p className="muted small" style={{ marginTop: 8 }}>To change one paycheck's amount or date, tap it in the Forecast.</p>
        </Card>
      )}
      {editing && <IncomeEditor schedule={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

export function newIncome(today: string, primary: boolean, kind: IncomeSchedule['kind'] = 'salary'): IncomeSchedule {
  return { id: uid(), name: primary ? 'Salary' : kind === 'bonus' ? 'Bonus' : '', kind, isPrimary: primary, frequency: kind === 'bonus' ? 'once' : 'biweekly', anchorDate: today, netAmount: 0, active: true };
}

export function IncomeEditor({ schedule, onClose }: { schedule: IncomeSchedule; onClose: () => void }) {
  const { data } = useApp();
  const [s, setS] = useState(schedule);
  const exists = data.incomeSchedules.some((x) => x.id === schedule.id);
  const set = (p: Partial<IncomeSchedule>) => setS((x) => ({ ...x, ...p }));
  return (
    <Modal open onClose={onClose} title={exists ? `Edit ${schedule.name}` : 'New income'} footer={<>
      {exists && <Button variant="danger" onClick={async () => { if (await attempt(() => fin.deleteIncome(s.id), 'Removed')) onClose(); }}>Remove</Button>}
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={async () => { if (await attempt(() => fin.saveIncome(s), 'Income saved')) onClose(); }}>Save</Button>
    </>}>
      <div className="form-grid">
        <Field label="Name"><TextInput value={s.name} onChange={(v) => set({ name: v })} /></Field>
        <Field label="Kind"><Select value={s.kind} onChange={(v) => set({ kind: v, frequency: v === 'bonus' ? 'once' : s.frequency })} options={[{ value: 'salary', label: 'Salary' }, { value: 'bonus', label: 'Bonus' }, { value: 'other', label: 'Other income' }]} /></Field>
        <Field label="Frequency"><Select value={s.frequency} onChange={(v) => set({ frequency: v, isPrimary: v === 'biweekly' ? s.isPrimary : false })} options={[{ value: 'biweekly', label: 'Every two weeks (biweekly)' }, { value: 'monthly', label: 'Monthly' }, { value: 'once', label: 'Once' }]} /></Field>
        <Field label={s.frequency === 'once' ? 'Date' : 'Anchor date (any actual payday)'}><DateInput value={s.anchorDate} onChange={(v) => set({ anchorDate: v })} /></Field>
        <Field label="Net amount (take-home)"><MoneyInput value={s.netAmount} onChange={(c) => set({ netAmount: c ?? 0 })} /></Field>
        <Field label="Gross amount (optional)" hint="Only used for the debt-to-income ratio."><MoneyInput value={s.grossAmount} onChange={(c) => set({ grossAmount: c })} /></Field>
        {s.frequency !== 'once' && <Field label="End date (optional)"><DateInput value={s.endDate} onChange={(v) => set({ endDate: v || undefined })} /></Field>}
        {s.frequency === 'biweekly' && <div className="full"><Toggle checked={s.isPrimary} onChange={(v) => set({ isPrimary: v })} label="Primary salary — defines paycheck periods" /></div>}
        <div className="full"><Toggle checked={s.active} onChange={(v) => set({ active: v })} label="Active" /></div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

function ExpensesView() {
  const { data, money, today } = useApp();
  const [editing, setEditing] = useState<ExpenseSchedule | null>(null);
  const [q, setQ] = useState('');
  const list = data.expenseSchedules.filter((s) => s.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="stack">
      <div className="row-between">
        <div style={{ flex: 1, maxWidth: 360 }}><TextInput value={q} onChange={setQ} placeholder="Search expenses" aria-label="Search expenses" /></div>
        <Button variant="primary" onClick={() => setEditing(newExpense(today))}>Add expense</Button>
      </div>
      <p className="muted small">Required debt payments come from each debt account automatically — don't add them here.</p>
      <Card>
        {list.length ? <div className="list">{list.map((s) => (
          <div key={s.id} className="list-item clickable" role="button" tabIndex={0} onClick={() => setEditing(s)}>
            <div className="grow"><div className="title-line">{s.name} {s.essential && <Badge>Essential</Badge>} {s.isVariable && <Badge tone="info">Variable</Badge>} {!s.active && <Badge>Inactive</Badge>}</div>
              <div className="muted small">{expenseKindLabel(s.kind)} · {FREQUENCIES.find((f) => f.value === s.frequency)?.label} from {fmtDate(s.anchorDate)}</div></div>
            <div className="num">{s.amount === undefined ? <span className="muted">Enter each time</span> : money(s.amount)}</div>
          </div>
        ))}</div> : <Empty>No expenses yet.</Empty>}
      </Card>
      {editing && <ExpenseEditor schedule={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

export function newExpense(today: string): ExpenseSchedule {
  return { id: uid(), name: '', kind: 'fixed_bill', frequency: 'monthly', anchorDate: today, isVariable: false, essential: true, active: true };
}

export function ExpenseEditor({ schedule, onClose }: { schedule: ExpenseSchedule; onClose: () => void }) {
  const { data } = useApp();
  const [s, setS] = useState(schedule);
  const exists = data.expenseSchedules.some((x) => x.id === schedule.id);
  const set = (p: Partial<ExpenseSchedule>) => setS((x) => ({ ...x, ...p }));
  const goalFund = s.toFundId && data.goals.find((g) => g.status === 'active' && g.link.kind === 'fund' && g.link.fundId === s.toFundId);
  return (
    <Modal open onClose={onClose} wide title={exists ? `Edit ${schedule.name}` : 'New expense'} footer={<>
      {exists && <Button variant="danger" onClick={async () => { if (await attempt(() => fin.deleteExpense(s.id), 'Removed')) onClose(); }}>Remove</Button>}
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={async () => { if (await attempt(() => fin.saveExpense(s), 'Expense saved')) onClose(); }}>Save</Button>
    </>}>
      <div className="form-grid">
        <Field label="Name"><TextInput value={s.name} onChange={(v) => set({ name: v })} /></Field>
        <Field label="Type"><Select value={s.kind} onChange={(v) => set({
          kind: v, isVariable: ['variable_bill', 'groceries', 'household'].includes(v) ? true : v === 'fixed_bill' ? false : s.isVariable,
          frequency: v === 'annual_bill' ? 'annual' : v === 'quarterly_bill' ? 'quarterly' : v === 'one_time' ? 'once' : v === 'groceries' ? 'per_paycheck' : s.frequency,
        })} options={EXPENSE_KINDS} /></Field>
        <Field label="Frequency"><Select value={s.frequency} onChange={(v) => set({ frequency: v })} options={FREQUENCIES} /></Field>
        <Field label={s.frequency === 'once' ? 'Due date' : 'First due date'}><DateInput value={s.anchorDate} onChange={(v) => set({ anchorDate: v })} /></Field>
        <div className="full"><Toggle checked={s.isVariable} onChange={(v) => set({ isVariable: v })} label="Variable amount — enter it for each paycheck" /></div>
        <Field label={s.isVariable ? 'Planning estimate (optional)' : 'Amount'} hint={s.isVariable ? 'Used (and flagged) until you enter the real amount.' : undefined}>
          <MoneyInput value={s.amount} onChange={(c) => set({ amount: c })} required={!s.isVariable} />
        </Field>
        {s.frequency !== 'once' && <Field label="End date (optional)"><DateInput value={s.endDate} onChange={(v) => set({ endDate: v || undefined })} /></Field>}
        {s.kind === 'savings_contribution' && (
          <Field label="Transfer to"><Select value={s.toFundId ? `f:${s.toFundId}` : s.toAccountId ? `a:${s.toAccountId}` : ''} onChange={(v) => set(v.startsWith('f:') ? { toFundId: v.slice(2), toAccountId: data.funds.find((f) => f.id === v.slice(2))?.accountId } : { toAccountId: v.slice(2) || undefined, toFundId: undefined })}
            options={[{ value: '', label: 'Choose…' }, ...data.funds.filter((f) => f.active).map((f) => ({ value: `f:${f.id}`, label: `Fund: ${f.name}` })), ...data.accounts.filter((a) => a.active && a.type === 'savings').map((a) => ({ value: `a:${a.id}`, label: `Account: ${a.name}` }))]} /></Field>
        )}
        {s.kind === 'debt_extra' && (
          <Field label="Debt account"><Select value={s.debtAccountId ?? ''} onChange={(v) => set({ debtAccountId: v || undefined })} options={[{ value: '', label: 'Choose…' }, ...data.accounts.filter((a) => a.active && isDebtType(a.type)).map((a) => ({ value: a.id, label: a.name }))]} /></Field>
        )}
        <div className="full"><Toggle checked={s.essential} onChange={(v) => set({ essential: v })} label="Essential (counts toward emergency coverage; never suggested for reduction)" /></div>
        <div className="full"><Toggle checked={s.active} onChange={(v) => set({ active: v })} label="Active" /></div>
        <Field label="Notes"><TextArea value={s.notes} onChange={(v) => set({ notes: v })} /></Field>
      </div>
      {goalFund && <Callout tone="warn">This fund backs the goal "{goalFund.name}", which already schedules its own contributions. Make sure this transfer isn't counted twice.</Callout>}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Checklist
// ---------------------------------------------------------------------------

export function ChecklistView() {
  const { data, plan, money } = useApp();
  const cycle = data.settings.activeReviewId ?? 'open';
  const done = new Set(data.checklistCompletions.filter((c) => c.reviewId === cycle && c.done).map((c) => c.templateId));
  const [text, setText] = useState('');
  const [edit, setEdit] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const items = data.checklistTemplates.filter((t) => t.active);
  const move = (i: number, d: number) => {
    const ids = items.map((t) => t.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    attempt(() => fin.reorderChecklist(ids));
  };
  const auto = useMemo(() => autoTasks(plan, money), [plan, money]);
  return (
    <div className="grid-2">
      <Card title="My budgeting checklist" symbol="☑" subtitle={data.settings.activeReviewId ? 'Ticks reset when the next financial review begins.' : 'Ticks reset at the start of each financial review.'}>
        {items.map((t, i) => (
          <div key={t.id} className={`checklist-item ${done.has(t.id) ? 'done' : ''}`}>
            <input type="checkbox" aria-label={t.text} checked={done.has(t.id)} onChange={(e) => attempt(() => fin.toggleChecklist(cycle, t.id, e.target.checked))} />
            {edit === t.id ? (
              <>
                <TextInput value={editText} onChange={setEditText} aria-label="Edit item" />
                <Button small variant="primary" onClick={async () => { if (await attempt(() => fin.saveChecklistItem({ ...t, text: editText }))) setEdit(null); }}>Save</Button>
              </>
            ) : <span style={{ flex: 1 }}>{t.text}</span>}
            <button className="icon-btn" aria-label="Move up" onClick={() => move(i, -1)}>↑</button>
            <button className="icon-btn" aria-label="Move down" onClick={() => move(i, 1)}>↓</button>
            <button className="icon-btn" aria-label="Edit" onClick={() => { setEdit(t.id); setEditText(t.text); }}>✎</button>
            <button className="icon-btn" aria-label="Delete" onClick={() => attempt(() => fin.deleteChecklistItem(t.id))}>✕</button>
          </div>
        ))}
        {!items.length && <p className="muted small">Add the steps you follow every time you budget.</p>}
        <form className="row" style={{ marginTop: 10 }} onSubmit={async (e) => { e.preventDefault(); if (await attempt(() => fin.saveChecklistItem({ id: uid(), text, order: items.length, active: true }))) setText(''); }}>
          <div style={{ flex: 1 }}><TextInput value={text} onChange={setText} placeholder="Add a checklist step" aria-label="New checklist step" /></div>
          <Button type="submit" variant="primary" disabled={!text.trim()}>Add</Button>
        </form>
      </Card>
      <Card title="Generated from your forecast" symbol="☽" subtitle="Upcoming obligations through the next three paychecks.">
        {auto.length ? auto.map((t, i) => (
          <div key={i} className="checklist-item"><span className={t.tone === 'bad' ? 'neg' : ''} style={{ flex: 1 }}>{t.text}</span></div>
        )) : <Empty>Nothing upcoming.</Empty>}
      </Card>
    </div>
  );
}

export function autoTasks(plan: ReturnType<typeof useApp>['plan'], money: (c: number) => string) {
  const out: { text: string; tone?: 'bad' }[] = [];
  for (const s of plan.forecast.shortfalls) out.push({ text: `⚠ Resolve projected shortfall of ${money(s.amount)} by ${fmtDate(s.lowestDate)}`, tone: 'bad' });
  for (const e of plan.forecast.missingVariables) out.push({ text: `Enter amount: ${e.label} (due ${fmtDate(e.dueDate)})` });
  for (const e of plan.forecast.events) {
    if (e.cashDelta >= 0) continue;
    const verb = e.source === 'debt_min' ? 'Make required payment' : e.source === 'goal' ? 'Fund goal' : e.group === 'reward' ? 'Reward purchase' : e.isTransfer ? 'Transfer to savings' : e.source === 'card_repayment' ? 'Repay card' : 'Pay';
    out.push({ text: `${fmtDate(e.date)} · ${verb}: ${e.label.replace(/^Goal: |^Reward: /, '')} — ${money(e.amount)}` });
  }
  return out;
}

// ---------------------------------------------------------------------------
// What-if scenarios (never saved unless applied)
// ---------------------------------------------------------------------------

interface Scenario {
  income: Record<string, number>;
  expenses: Record<string, number>;
  minPayments: Record<string, number>;
  goals: Record<string, number>;
  allocations: Record<string, { amount?: number; date?: string }>;
  purchases: { id: string; name: string; amount: number; payday: string }[];
  extraDebt?: number;
}
const emptyScenario = (): Scenario => ({ income: {}, expenses: {}, minPayments: {}, goals: {}, allocations: {}, purchases: [] });

function WhatIf() {
  const { data, plan, money, today } = useApp();
  const [sc, setSc] = useState<Scenario>(emptyScenario);
  const [applying, setApplying] = useState(false);
  const { ask, element } = useConfirm();
  const changed = JSON.stringify(sc) !== JSON.stringify(emptyScenario());

  const transform = (i: ForecastInput): ForecastInput => ({
    ...i,
    incomeSchedules: i.incomeSchedules.map((s) => (sc.income[s.id] !== undefined ? { ...s, netAmount: sc.income[s.id] } : s)),
    expenseSchedules: i.expenseSchedules.map((s) => (sc.expenses[s.id] !== undefined ? { ...s, amount: sc.expenses[s.id] } : s)),
    accounts: i.accounts.map((a) => (sc.minPayments[a.id] !== undefined ? { ...a, minimumPayment: sc.minPayments[a.id] } : a)),
    goalContributions: i.goalContributions.map((g) => (sc.goals[g.goalId] !== undefined ? { ...g, perPaycheck: sc.goals[g.goalId] } : g)),
    allocations: [
      ...i.allocations.map((a) => (sc.allocations[a.id] ? { ...a, ...Object.fromEntries(Object.entries(sc.allocations[a.id]).filter(([, v]) => v !== undefined)) } : a)),
      ...sc.purchases.map((p) => ({ id: p.id, kind: 'other' as const, name: `What-if: ${p.name}`, fundingPayday: p.payday, date: p.payday, amount: p.amount, fundingSource: 'cash' as const, status: 'planned' as const, createdAt: '' })),
    ],
  });
  const after = useMemo(() => computeForecast(transform(plan.input)), [sc, plan]);
  const debtsBase = useMemo(() => simulateDebts(data.accounts, { startDate: today, strategy: data.settings.debtStrategy, extraMonthly: data.settings.extraDebtMonthly }), [data, today]);
  const debtsAfter = useMemo(() => simulateDebts(data.accounts, { startDate: today, strategy: data.settings.debtStrategy, extraMonthly: sc.extraDebt ?? data.settings.extraDebtMonthly, paymentOverrides: sc.minPayments }), [data, today, sc]);
  const goalsAfter = data.goals.filter((g) => g.status === 'active').map((g) => analyseGoal(g, { today, accounts: data.accounts, funds: data.funds, deps: data.goalDependencies, goals: data.goals, paydays: plan.paydays, atRisk: after.goalsAtRisk }));

  const apply = async () => {
    if (!(await ask('Apply this scenario?', 'The changed amounts will be saved to your real schedules, accounts, goals and allocations. Hypothetical purchases become one-time expenses.', 'Apply changes'))) return;
    setApplying(true);
    const ok = await attempt(async () => {
      for (const [id, amt] of Object.entries(sc.income)) { const s = data.incomeSchedules.find((x) => x.id === id)!; await fin.saveIncome({ ...s, netAmount: amt }); }
      for (const [id, amt] of Object.entries(sc.expenses)) { const s = data.expenseSchedules.find((x) => x.id === id)!; await fin.saveExpense({ ...s, amount: amt }); }
      for (const [id, amt] of Object.entries(sc.minPayments)) { const a = data.accounts.find((x) => x.id === id)!; await fin.saveAccount({ ...a, minimumPayment: amt }); }
      for (const [id, amt] of Object.entries(sc.goals)) { const g = data.goals.find((x) => x.id === id)!; await saveGoal({ ...g, contributionOverride: amt }); }
      for (const [id, ch] of Object.entries(sc.allocations)) { const a = data.allocations.find((x) => x.id === id)!; if (a.kind !== 'reward') await fin.saveAllocation({ ...a, ...ch } as BudgetAllocation); }
      for (const p of sc.purchases) await fin.saveExpense({ id: uid(), name: p.name, kind: 'one_time', frequency: 'once', anchorDate: p.payday, amount: p.amount, isVariable: false, essential: false, active: true });
      if (sc.extraDebt !== undefined) await mutate(['settings'], async (w) => { const s = (await db.settings.get('app'))!; await w.put('settings', { ...s, extraDebtMonthly: sc.extraDebt! }); });
    }, 'Scenario applied');
    setApplying(false);
    if (ok) setSc(emptyScenario());
  };

  const paydays = plan.forecast.periods.filter((p) => p.payday).map((p) => ({ value: p.payday!, label: `${p.label} — ${fmtDate(p.payday)}` }));
  const [pName, setPName] = useState('');
  const [pAmt, setPAmt] = useState<number | undefined>();
  const [pDay, setPDay] = useState(paydays[0]?.value ?? '');

  if (!plan.forecast.ok) return <Card><Empty>Set up accounts and salary to explore scenarios.</Empty></Card>;
  return (
    <div className="stack">
      <Callout tone="info" title="Sandbox">Nothing here changes your balances, budgets or points unless you press Apply.</Callout>
      <div className="grid-2">
        <Card title="Adjust">
          <h4>Hypothetical purchase</h4>
          <div className="form-grid">
            <Field label="Item"><TextInput value={pName} onChange={setPName} /></Field>
            <Field label="Amount"><MoneyInput value={pAmt} onChange={setPAmt} /></Field>
            <Field label="Paycheck"><Select value={pDay} onChange={setPDay} options={paydays} /></Field>
          </div>
          <Button small disabled={!pAmt || !pDay} onClick={() => { setSc({ ...sc, purchases: [...sc.purchases, { id: uid(), name: pName || 'Purchase', amount: pAmt!, payday: pDay }] }); setPName(''); setPAmt(undefined); }}>Add purchase</Button>
          {sc.purchases.map((p) => <div key={p.id} className="flow-line"><span>{p.name} · {fmtDate(p.payday)}</span><span className="row"><span className="num">{money(p.amount)}</span><button className="icon-btn" aria-label="Remove" onClick={() => setSc({ ...sc, purchases: sc.purchases.filter((x) => x.id !== p.id) })}>✕</button></span></div>)}
          <hr className="rule" />
          <h4>Income</h4>
          {data.incomeSchedules.filter((s) => s.active).map((s) => (
            <Field key={s.id} label={`${s.name} (now ${money(s.netAmount)})`}><MoneyInput value={sc.income[s.id] ?? s.netAmount} onChange={(c) => setSc({ ...sc, income: { ...sc.income, [s.id]: c ?? 0 } })} /></Field>
          ))}
          <h4 style={{ marginTop: 12 }}>Expenses</h4>
          {data.expenseSchedules.filter((s) => s.active).map((s) => (
            <Field key={s.id} label={s.name}><MoneyInput value={sc.expenses[s.id] ?? s.amount} onChange={(c) => setSc({ ...sc, expenses: { ...sc.expenses, [s.id]: c ?? 0 } })} /></Field>
          ))}
          <h4 style={{ marginTop: 12 }}>Debt payments</h4>
          {data.accounts.filter((a) => a.active && isDebtType(a.type) && a.balance > 0).map((a) => (
            <Field key={a.id} label={`${a.name} required payment`}><MoneyInput value={sc.minPayments[a.id] ?? a.minimumPayment} onChange={(c) => setSc({ ...sc, minPayments: { ...sc.minPayments, [a.id]: c ?? 0 } })} /></Field>
          ))}
          <Field label="Extra toward debt each month (projection)"><MoneyInput value={sc.extraDebt ?? data.settings.extraDebtMonthly} onChange={(c) => setSc({ ...sc, extraDebt: c ?? 0 })} /></Field>
          <h4 style={{ marginTop: 12 }}>Goal contributions per paycheck</h4>
          {plan.goals.filter((g) => g.active).map((g) => (
            <Field key={g.goal.id} label={g.goal.name}><MoneyInput value={sc.goals[g.goal.id] ?? g.contribution} onChange={(c) => setSc({ ...sc, goals: { ...sc.goals, [g.goal.id]: c ?? 0 } })} /></Field>
          ))}
          {data.allocations.filter((a) => a.status === 'planned').length > 0 && <h4 style={{ marginTop: 12 }}>Planned purchases & allocations</h4>}
          {data.allocations.filter((a) => a.status === 'planned').map((a) => (
            <div key={a.id} className="form-grid">
              <Field label={`${a.name} amount`}><MoneyInput value={sc.allocations[a.id]?.amount ?? a.amount} onChange={(c) => setSc({ ...sc, allocations: { ...sc.allocations, [a.id]: { ...sc.allocations[a.id], amount: c ?? 0 } } })} /></Field>
              <Field label="Timing"><Select value={sc.allocations[a.id]?.date ?? a.date} onChange={(v) => setSc({ ...sc, allocations: { ...sc.allocations, [a.id]: { ...sc.allocations[a.id], date: v } } })} options={[{ value: a.date, label: fmtDate(a.date) }, ...paydays.filter((p) => p.value !== a.date)]} /></Field>
            </div>
          ))}
        </Card>
        <Card title="Effect" actions={<><Button small disabled={!changed} onClick={() => setSc(emptyScenario())}>Reset</Button><Button small variant="primary" disabled={!changed || applying} onClick={apply}>Apply</Button></>}>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Paycheck</th><th className="num">Closing now</th><th className="num">With changes</th><th className="num">Capacity now</th><th className="num">With changes</th></tr></thead>
            <tbody>{plan.forecast.periods.map((p, i) => {
              const q = after.periods[i];
              return <tr key={p.key}><td>{p.payday ? fmtDate(p.payday) : 'Now'}</td><td className="num">{money(p.closing)}</td><td className={`num ${q && q.closing < 0 ? 'neg' : ''}`}>{money(q?.closing)}</td><td className="num">{money(p.shoppingCapacity)}</td><td className="num">{money(q?.shoppingCapacity)}</td></tr>;
            })}</tbody>
          </table></div>
          {after.shortfalls.length > 0 ? <Callout tone="bad" title="Creates a shortfall">{after.shortfalls.map((s) => `${money(s.amount)} short on ${fmtDate(s.lowestDate)}`).join('; ')}</Callout> : <Callout tone="good">No cash shortfalls in the forecast.</Callout>}
          <h4>Debt payoff</h4>
          {debtsAfter.debts.map((d) => {
            const b = debtsBase.debts.find((x) => x.accountId === d.accountId);
            return <div key={d.accountId} className="flow-line"><span>{d.name}</span><span className="num">{fmtDate(b?.payoffDate)} → {d.neverPaysOff ? 'never' : fmtDate(d.payoffDate)}</span></div>;
          })}
          <div className="flow-line total"><span>Estimated interest</span><span className="num">{money(debtsBase.totalInterest)} → {money(debtsAfter.totalInterest)}</span></div>
          <h4 style={{ marginTop: 12 }}>Goal funding</h4>
          {goalsAfter.map((g) => <div key={g.goal.id} className="flow-line"><span>{g.goal.name}</span><span><Badge tone={['on_track', 'completed'].includes(g.status) ? 'good' : 'warn'}>{g.status.replace('_', ' ')}</Badge></span></div>)}
        </Card>
      </div>
      {element}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Completed budget history
// ---------------------------------------------------------------------------

function BudgetHistory() {
  const { data, money } = useApp();
  const [open, setOpen] = useState<string | null>(null);
  const plans = [...data.budgetPlans].reverse();
  if (!plans.length) return <Card><Empty>Completed paycheck plans appear here. Plans are frozen automatically when you begin a review after payday, or with "Complete plan".</Empty></Card>;
  return (
    <Card title="Completed paycheck plans" subtitle="Planned amounts as they were when each plan was completed. Later schedule changes never alter them.">
      {plans.map((p) => (
        <div key={p.id}>
          <div className="list-item clickable" role="button" tabIndex={0} onClick={() => setOpen(open === p.id ? null : p.id)}>
            <div className="grow"><div className="title-line">Paycheck {fmtDate(p.payday, 'long')}</div><div className="muted small">Completed {new Date(p.finalisedAt).toLocaleDateString()} · planned values</div></div>
            <div className="num right"><div>{money(p.closingCash)}</div><div className="tiny muted">planned closing</div></div>
          </div>
          {open === p.id && (
            <div style={{ padding: '6px 10px 14px' }}>
              <div className="flow-line"><span>Opening (planned)</span><span className="num">{money(p.openingCash)}</span></div>
              {p.lines.map((l, i) => <div key={i} className="flow-line sub"><span>{fmtDate(l.date)} · {l.label}{l.estimated ? ' (estimate)' : ''}</span><span className="num">{money(l.amount)}</span></div>)}
              <div className="flow-line total"><span>Closing (planned)</span><span className="num">{money(p.closingCash)}</span></div>
            </div>
          )}
        </div>
      ))}
    </Card>
  );
}

