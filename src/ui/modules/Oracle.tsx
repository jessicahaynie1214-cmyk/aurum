import { useState } from 'react';
import { useApp } from '../context';
import {
  Badge, Button, Card, DateInput, Empty, Field, Modal, MoneyInput, Select, Tabs, TextInput, Toggle,
  attempt, fmtDate,
} from '../components';
import { paydaysBetween } from '../../domain/schedule';
import { addDays } from '../../domain/dates';
import { upcomingPaydays, type PaycheckLine, type PaycheckRow } from '../../domain/paychecks';
import type { BudgetAllocation, BudgetPlan, IncomeSchedule } from '../../domain/types';
import * as fin from '../../services/finance';
import { moveAllocation } from '../../services/rewards';
import { uid } from '../../db/repo';
import { GOAL_TABS, GoalViews, type GoalTab } from './Destiny';
import { MoonIcon } from '../icons';

type Tab = 'forecast' | GoalTab;
type ForecastSection = 'forecast' | 'income' | 'history';

/**
 * THE ORACLE (Revision 1.2): paycheck allocations and financial goals (the
 * former Destiny Map). Tabs, in order: Paycheck Forecast (default), Weekly
 * View, Quarterly View, All Goals, Achieved. The paycheck forecast keeps its
 * income schedules and overrides, and completed paycheck history.
 */
export function Oracle() {
  const { data, sub, go } = useApp();
  const tab: Tab = GOAL_TABS.includes(sub as GoalTab) ? (sub as GoalTab) : 'forecast';
  const section: ForecastSection = sub === 'income' || sub === 'history' ? sub : 'forecast';
  return (
    <div>
      <div className="page-head">
        <div>
          <h1><span className="sym"><MoonIcon size={26} /></span>{data.settings.moduleNames.oracle}</h1>
          <p>Your paychecks and financial goals — income, contributions and budgeted rewards.</p>
        </div>
      </div>
      <Tabs<Tab> value={tab} onChange={(t) => go('oracle', t)} tabs={[
        { value: 'forecast', label: 'Paycheck Forecast' }, { value: 'weekly', label: 'Weekly View' }, { value: 'quarterly', label: 'Quarterly View' },
        { value: 'all', label: 'All Goals' }, { value: 'achieved', label: 'Achieved' },
      ]} />
      {tab === 'forecast' && (
        <div className="stack">
          <div className="chips" role="group" aria-label="Paycheck forecast sections">
            {([['forecast', 'Next paychecks'], ['income', 'Income'], ['history', 'Past paychecks']] as const).map(([v, l]) => (
              <button key={v} className={`chip ${section === v ? 'active' : ''}`} aria-pressed={section === v} onClick={() => go('oracle', v)}>{l}</button>
            ))}
          </div>
          {section === 'forecast' && <ForecastView />}
          {section === 'income' && <IncomeView />}
          {section === 'history' && <BudgetHistory />}
        </div>
      )}
      {tab !== 'forecast' && <GoalViews tab={tab} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Forecast
// ---------------------------------------------------------------------------

export function ForecastView() {
  const { plan, data, go } = useApp();
  const [editing, setEditing] = useState<PaycheckLine | null>(null);
  const [moving, setMoving] = useState<BudgetAllocation | null>(null);
  if (!data.incomeSchedules.some((s) => s.isPrimary && s.active)) {
    return <Card><Empty action={<Button variant="primary" onClick={() => go('oracle', 'income')}>Set up pay schedule</Button>}>Add your biweekly salary to see your next three paychecks.</Empty></Card>;
  }
  return (
    <div className="stack">
      <div className="paycheck-grid">
        {plan.paychecks.map((r, i) => (
          <PaycheckCard key={r.payday} r={r} index={i} onIncome={setEditing}
            onMove={(id) => setMoving(data.allocations.find((a) => a.id === id) ?? null)} />
        ))}
      </div>
      <p className="muted small">Unallocated Income = scheduled income + additional income − goal contributions − budgeted rewards. Expenses and everyday bills are not tracked here, so this is not a measure of spending money.</p>
      {editing && <PaycheckIncomeEditor line={editing} onClose={() => setEditing(null)} />}
      {moving && <MoveRewardDialog allocation={moving} onClose={() => setMoving(null)} />}
    </div>
  );
}

const ORDINAL = ['Next paycheck', 'Second paycheck', 'Third paycheck'];

export function PaycheckCard({ r, index, onIncome, onMove }: { r: PaycheckRow; index: number; onIncome?: (l: PaycheckLine) => void; onMove?: (allocationId: string) => void }) {
  const { money } = useApp();
  const Line = ({ l, sign, click }: { l: PaycheckLine; sign: 1 | -1; click?: () => void }) => (
    <div className={`flow-line sub${click ? ' clickable' : ''}`} role={click ? 'button' : undefined} tabIndex={click ? 0 : undefined} onClick={click}>
      <span>{l.label}{l.date !== r.payday ? <span className="muted tiny"> · {fmtDate(l.date)}</span> : null}</span>
      <span className="num">{sign < 0 ? '−' : ''}{money(l.amount)}</span>
    </div>
  );
  return (
    <Card className="paycheck-card" title={<>{ORDINAL[index] ?? 'Paycheck'} <span className="muted small">· {fmtDate(r.payday, 'long')}</span></>}>
      <div className="flow-line"><span>Scheduled income</span><span className="num">{money(r.scheduledIncome)}</span></div>
      {r.scheduled.map((l) => <Line key={l.key} l={l} sign={1} click={onIncome ? () => onIncome(l) : undefined} />)}
      <div className="flow-line"><span>Additional income</span><span className="num">{money(r.additionalIncome)}</span></div>
      {r.additional.map((l) => <Line key={l.key} l={l} sign={1} click={onIncome ? () => onIncome(l) : undefined} />)}
      <div className="flow-line"><span>Goal contributions</span><span className="num">−{money(r.goalTotal)}</span></div>
      {r.goals.map((l) => <Line key={l.key} l={l} sign={-1} />)}
      <div className="flow-line"><span>Budgeted rewards</span><span className="num">−{money(r.rewardTotal)}</span></div>
      {r.rewards.map((l) => <Line key={l.key} l={l} sign={-1} click={onMove && l.allocationId ? () => onMove(l.allocationId!) : undefined} />)}
      <div className="flow-line total"><span>Unallocated Income</span><span className="num">{money(r.unallocated)}</span></div>
    </Card>
  );
}

/** Override one income occurrence: amount, actual date, or not received. */
function PaycheckIncomeEditor({ line, onClose }: { line: PaycheckLine; onClose: () => void }) {
  const { data, money } = useApp();
  const occId = line.key;
  const scheduleId = line.scheduleId!;
  const schedule = data.incomeSchedules.find((s) => s.id === scheduleId);
  const scheduledDate = occId.slice(scheduleId.length + 1);
  const existing = data.incomeOccurrences.find((o) => o.id === occId);
  const [amount, setAmount] = useState<number | undefined>(existing?.amount);
  const [date, setDate] = useState<string>(existing?.actualDate ?? '');
  const [skip, setSkip] = useState(existing?.status === 'skipped');
  const save = () => fin.saveIncomeOverride({ id: occId, scheduleId, scheduledDate, amount, actualDate: date || undefined, status: skip ? 'skipped' : 'planned' });
  return (
    <Modal open onClose={onClose} title={`${line.label} · ${fmtDate(scheduledDate, 'long')}`} footer={<>
      {existing && <Button variant="ghost" onClick={async () => { if (await attempt(() => fin.clearIncomeOverride(occId), 'Reset to schedule')) onClose(); }}>Reset to schedule</Button>}
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={async () => { if (await attempt(save, 'Saved')) onClose(); }}>Save</Button>
    </>}>
      <div className="form-grid">
        <Field label="Amount for this date" hint={`Scheduled: ${money(schedule?.netAmount ?? line.amount)}`}>
          <MoneyInput value={amount} onChange={setAmount} placeholder={((schedule?.netAmount ?? 0) / 100).toFixed(2)} />
        </Field>
        <Field label="Actual date (if it moves)"><DateInput value={date} onChange={setDate} /></Field>
        <div className="full"><Toggle checked={skip} onChange={setSkip} label="Not received on this date" /></div>
      </div>
    </Modal>
  );
}

/** Reassign a budgeted reward to another upcoming paycheck. */
export function MoveRewardDialog({ allocation, onClose }: { allocation: BudgetAllocation; onClose: () => void }) {
  const { data, plan, today, money } = useApp();
  const options = upcomingPaydays(data.incomeSchedules, data.incomeOccurrences, today, 6);
  if (!options.includes(allocation.fundingPayday)) options.unshift(allocation.fundingPayday);
  const [payday, setPayday] = useState(allocation.fundingPayday);
  const row = (p: string) => plan.paychecks.find((x) => x.payday === p);
  return (
    <Modal open onClose={onClose} title={`Move ${allocation.name.replace(/^Reward: /, '')}`} footer={<>
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={payday === allocation.fundingPayday} onClick={async () => { if (await attempt(() => moveAllocation(allocation.id, payday), 'Reward moved')) onClose(); }}>Move</Button>
    </>}>
      <Field label="Paycheck">
        <Select value={payday} onChange={setPayday} options={options.map((p) => {
          const r = row(p);
          return { value: p, label: `${fmtDate(p, 'long')}${r ? ` · unallocated ${money(r.unallocated)}` : ''}` };
        })} />
      </Field>
      <p className="muted small">Moving changes only which paycheck carries {money(allocation.amount)}. Reserved points stay reserved.</p>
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
              <div className="muted small">{s.frequency === 'biweekly' ? `Every 14 days from ${fmtDate(s.anchorDate)}` : s.frequency === 'monthly' ? `Monthly from ${fmtDate(s.anchorDate)}` : `Once on ${fmtDate(s.anchorDate)}`}</div></div>
            <div className="num">{money(s.netAmount)}</div>
          </div>
        ))}</div> : <Empty>No income yet.</Empty>}
      </Card>
      {upcoming.length > 0 && (
        <Card title="Upcoming paydays">
          <div className="chips">{upcoming.map((d) => <span key={d} className="badge badge-accent">{fmtDate(d, 'long')}</span>)}</div>
          <p className="muted small" style={{ marginTop: 8 }}>To change one paycheck's amount or date, tap its income in the Forecast.</p>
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
                {s.frequency !== 'once' && <Field label="End date (optional)"><DateInput value={s.endDate} onChange={(v) => set({ endDate: v || undefined })} /></Field>}
        {s.frequency === 'biweekly' && <div className="full"><Toggle checked={s.isPrimary} onChange={(v) => set({ isPrimary: v })} label="Primary salary — defines paycheck periods" /></div>}
        <div className="full"><Toggle checked={s.active} onChange={(v) => set({ active: v })} label="Active" /></div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Completed paycheck plans (historical values are never recalculated)
// ---------------------------------------------------------------------------

function BudgetHistory() {
  const { data } = useApp();
  const [open, setOpen] = useState<string | null>(null);
  const plans = [...data.budgetPlans].sort((a, b) => b.payday.localeCompare(a.payday));
  if (!plans.length) return <Card><Empty>Completed paycheck plans appear here. A paycheck is recorded when you begin a review after its payday.</Empty></Card>;
  return (
    <Card title="Completed paycheck plans" subtitle="Each plan keeps the values it had when recorded. Later changes never alter it.">
      {plans.map((p) => <HistoryRow key={p.id} p={p} open={open === p.id} onToggle={() => setOpen(open === p.id ? null : p.id)} />)}
    </Card>
  );
}

function HistoryRow({ p, open, onToggle }: { p: BudgetPlan; open: boolean; onToggle: () => void }) {
  const { money } = useApp();
  const v2 = p.model === 'unallocated';
  return (
    <div>
      <div className="list-item clickable" role="button" tabIndex={0} onClick={onToggle}>
        <div className="grow"><div className="title-line">Paycheck {fmtDate(p.payday, 'long')} {!v2 && <Badge>Original plan format</Badge>}</div>
          <div className="muted small">Recorded {new Date(p.finalisedAt).toLocaleDateString()}</div></div>
        <div className="num right"><div>{money(v2 ? p.unallocated : p.closingCash)}</div><div className="tiny muted">{v2 ? 'unallocated' : 'planned closing'}</div></div>
      </div>
      {open && (
        <div style={{ padding: '6px 10px 14px' }}>
          {v2 ? <>
            <div className="flow-line"><span>Scheduled income</span><span className="num">{money(p.scheduledIncome)}</span></div>
            <div className="flow-line"><span>Additional income</span><span className="num">{money(p.additionalIncome)}</span></div>
            {p.lines.filter((l) => l.group === 'goal' || l.group === 'reward').map((l, i) => <div key={i} className="flow-line sub"><span>{l.group === 'goal' ? 'Goal' : 'Reward'} · {l.label}</span><span className="num">{money(l.amount)}</span></div>)}
            <div className="flow-line total"><span>Unallocated Income</span><span className="num">{money(p.unallocated)}</span></div>
          </> : <>
            <div className="flow-line"><span>Opening (planned)</span><span className="num">{money(p.openingCash)}</span></div>
            {p.lines.map((l, i) => <div key={i} className="flow-line sub"><span>{fmtDate(l.date)} · {l.label}{l.estimated ? ' (estimate)' : ''}</span><span className="num">{money(l.amount)}</span></div>)}
            <div className="flow-line total"><span>Closing (planned)</span><span className="num">{money(p.closingCash)}</span></div>
          </>}
        </div>
      )}
    </div>
  );
}
