import { useMemo, useState } from 'react';
import { useApp } from '../context';
import { Badge, Button, Callout, Card, DateInput, Empty, Field, Modal, MoneyInput, NumberInput, Progress, Select, Tabs, TextArea, TextInput, attempt, fmtDate, useConfirm } from '../components';
import { contributionOn, goalProgress, type GoalAnalysis } from '../../domain/goals';
import { addDays, quarterEnd, quarterOf, quarterStart, weekday } from '../../domain/dates';
import { isDebtType, type FinancialGoal, type GoalLink } from '../../domain/types';
import { addDependency, deleteGoal, newGoal, removeDependency, saveGoal, setGoalStatus, setManualProgress } from '../../services/goals';
import { acknowledgeQuarter, carryGoalForward, unfinishedQuarterGoals } from '../../services/finance';
import { analyseGoals } from '../../services/data';
import { GOAL_TYPES } from '../util';

type Tab = 'weekly' | 'quarterly' | 'all' | 'achieved';
const TABS: Tab[] = ['weekly', 'quarterly', 'all', 'achieved'];

/**
 * THE DESTINY MAP (Revision 1.1). Observational: goals are Linked or Not
 * Linked; there are no on-track / behind / at-risk statuses or feasibility
 * warnings. Financial goals award no points directly.
 */
export function Destiny() {
  const { data, sub, go, today } = useApp();
  const tab: Tab = TABS.includes(sub as Tab) ? (sub as Tab) : 'weekly';
  const [editing, setEditing] = useState<FinancialGoal | null>(null);
  const rollover = unfinishedQuarterGoals(data.goals, today);
  const showRollover = rollover.length > 0 && data.settings.lastQuarterAcknowledged !== quarterOf(today).key;
  return (
    <div>
      <div className="page-head">
        <div>
          <h1><span className="sym">✧</span>{data.settings.moduleNames.destiny}</h1>
          <p>Your financial aspirations — targets, progress and planned contributions.</p>
        </div>
        <Button variant="primary" onClick={() => setEditing(newGoal(today))}>New goal</Button>
      </div>
      {showRollover && <Rollover goals={rollover} onRevise={setEditing} />}
      <Tabs<Tab> value={tab} onChange={(t) => go('destiny', t)} tabs={[
        { value: 'weekly', label: 'Weekly View' }, { value: 'quarterly', label: 'Quarterly View' }, { value: 'all', label: 'All Goals' }, { value: 'achieved', label: 'Achieved' },
      ]} />
      {tab === 'weekly' && <WeeklyView />}
      {tab === 'quarterly' && <QuarterlyView />}
      {tab === 'all' && <AllGoals onEdit={setEditing} />}
      {tab === 'achieved' && <Achieved />}
      {editing && <GoalEditor goal={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

const LinkBadge = ({ a }: { a: GoalAnalysis }) => <Badge tone={a.linked ? 'info' : 'neutral'}>{a.linked ? 'Linked' : 'Not Linked'}</Badge>;

// ---------------------------------------------------------------------------
// Weekly View — actual calendar weeks; contributions only on real paydays
// ---------------------------------------------------------------------------

export function weekStartOf(d: string, startsOn: number): string {
  return addDays(d, -((weekday(d) - startsOn + 7) % 7));
}

function WeeklyView() {
  const { data, plan, today, money } = useApp();
  const startsOn = data.settings.weekStartsOn ?? 0;
  const thisWeek = weekStartOf(today, startsOn);
  const [start, setStart] = useState(thisWeek);
  const end = addDays(start, 6);
  const paydays = plan.paydays.filter((p) => p >= start && p <= end);
  const rows = paydays.map((p) => ({
    payday: p,
    lines: plan.goals.map((a) => ({ a, amt: contributionOn(a, p) })).filter((x) => x.amt > 0).sort((x, y) => x.a.goal.priority - y.a.goal.priority),
  }));
  const total = rows.reduce((s, r) => s + r.lines.reduce((t, l) => t + l.amt, 0), 0);
  const due = plan.goals.filter((a) => a.goal.targetDate && a.goal.targetDate >= start && a.goal.targetDate <= end);
  const achieved = data.goals.filter((g) => g.status === 'completed' && g.completedDate && g.completedDate >= start && g.completedDate <= end);
  return (
    <div className="stack">
      <div className="period-nav">
        <Button onClick={() => setStart(addDays(start, -7))} aria-label="Previous week">←</Button>
        <div className="grow center"><strong>{fmtDate(start)} – {fmtDate(end)}</strong>{start === thisWeek ? <div className="muted tiny">This week</div> : null}</div>
        <Button onClick={() => setStart(addDays(start, 7))} aria-label="Next week">→</Button>
      </div>
      {start !== thisWeek && <div className="center"><Button small variant="ghost" onClick={() => setStart(thisWeek)}>Back to this week</Button></div>}
      <Card title="Planned contributions" subtitle={paydays.length ? `${paydays.length} paycheck${paydays.length === 1 ? '' : 's'} this week` : 'No paycheck falls in this week.'}>
        {rows.map((r) => (
          <div key={r.payday} style={{ marginBottom: 10 }}>
            <div className="flow-line"><span>Paycheck {fmtDate(r.payday, 'long')}</span><span className="num">{money(r.lines.reduce((t, l) => t + l.amt, 0))}</span></div>
            {r.lines.map(({ a, amt }) => <div key={a.goal.id} className="flow-line sub"><span>{a.goal.name}</span><span className="num">{money(amt)}</span></div>)}
            {!r.lines.length && <p className="muted small">{r.payday < today ? 'Past paycheck.' : 'No contributions planned.'}</p>}
          </div>
        ))}
        {rows.length > 0 && <div className="flow-line total"><span>Week total</span><span className="num">{money(total)}</span></div>}
      </Card>
      {(due.length > 0 || achieved.length > 0) && (
        <Card title="Goals this week">
          {due.map((a) => <div key={a.goal.id} className="list-item"><div className="grow"><strong>{a.goal.name}</strong><div className="muted small">Target date {fmtDate(a.goal.targetDate)} · {money(a.progress)} of {money(a.goal.targetAmount)}</div></div><LinkBadge a={a} /></div>)}
          {achieved.map((g) => <div key={g.id} className="list-item"><div className="grow"><strong>✧ {g.name}</strong><div className="muted small">Achieved {fmtDate(g.completedDate)}</div></div></div>)}
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Quarterly View
// ---------------------------------------------------------------------------

function QuarterlyView() {
  const { data, plan, today, money } = useApp();
  const cur = quarterOf(today);
  const [yq, setYq] = useState({ year: cur.year, q: cur.q });
  const qs = quarterStart(yq.year, yq.q);
  const qe = quarterEnd(yq.year, yq.q);
  const key = `${yq.year}-Q${yq.q}`;
  const shift = (n: number) => { const i = yq.year * 4 + (yq.q - 1) + n; setYq({ year: Math.floor(i / 4), q: (i % 4) + 1 }); };
  // Analyses of every active goal over the paydays of this quarter.
  const rows = useMemo(() => plan.goals.filter((a) => a.goal.startDate <= qe && (!a.goal.targetDate || a.goal.targetDate >= qs)).map((a) => {
    const pays = plan.paydays.filter((p) => p >= qs && p <= qe);
    const planned = pays.reduce((s, p) => s + contributionOn(a, p), 0);
    const milestone = a.milestones.find((m) => m.label === key);
    return { a, planned, paychecks: pays.filter((p) => contributionOn(a, p) > 0).length, milestone };
  }).sort((x, y) => x.a.goal.priority - y.a.goal.priority), [plan, qs, qe, key]);
  const achieved = data.goals.filter((g) => g.status === 'completed' && g.completedDate && g.completedDate >= qs && g.completedDate <= qe);
  return (
    <div className="stack">
      <div className="period-nav">
        <Button onClick={() => shift(-1)} aria-label="Previous quarter">←</Button>
        <div className="grow center"><strong>{key}</strong><div className="muted tiny">{fmtDate(qs)} – {fmtDate(qe)}{key === cur.key ? ' · this quarter' : ''}</div></div>
        <Button onClick={() => shift(1)} aria-label="Next quarter">→</Button>
      </div>
      {rows.length ? rows.map(({ a, planned, paychecks, milestone }) => (
        <Card key={a.goal.id} title={a.goal.name} subtitle={`${a.goal.period === 'quarterly' ? 'Quarterly goal' : 'Annual goal'}${a.goal.targetDate ? ` · target ${fmtDate(a.goal.targetDate)}` : ''}`} actions={<LinkBadge a={a} />}>
          <div className="row-between"><span className="num">{money(a.progress)} of {money(a.goal.targetAmount)}</span><span className="muted small">{a.percent.toFixed(0)}%</span></div>
          <Progress value={a.percent} label={`${a.goal.name} progress`} />
          <div className="grid-3" style={{ marginTop: 10 }}>
            <div><div className="muted small">Remaining target</div><div className="num">{money(a.remaining)}</div></div>
            <div><div className="muted small">Planned this quarter</div><div className="num">{money(planned)}</div><div className="tiny muted">{paychecks} paycheck{paychecks === 1 ? '' : 's'}</div></div>
            {milestone && <div><div className="muted small">Milestone by {fmtDate(milestone.quarterEnd)}</div><div className="num">{money(milestone.plannedCumulative)}</div></div>}
          </div>
        </Card>
      )) : <Card><Empty>No goals in this quarter.</Empty></Card>}
      {achieved.length > 0 && <Card title="Achieved this quarter">{achieved.map((g) => <div key={g.id} className="flow-line"><span>✧ {g.name}</span><span>{fmtDate(g.completedDate)}</span></div>)}</Card>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// All Goals
// ---------------------------------------------------------------------------

function AllGoals({ onEdit }: { onEdit: (g: FinancialGoal) => void }) {
  const { plan, today } = useApp();
  const list = [...plan.goals].sort((a, b) => a.goal.priority - b.goal.priority || a.goal.name.localeCompare(b.goal.name));
  if (!list.length) return <Card><Empty action={<Button variant="primary" onClick={() => onEdit(newGoal(today))}>Create a goal</Button>}>No active goals.</Empty></Card>;
  return (
    <div className="stack">
      {list.map((a) => <GoalCard key={a.goal.id} a={a} onEdit={() => onEdit(a.goal)} />)}
      <details className="explain">
        <summary>How planned contributions are calculated</summary>
        <p>Calculated contribution = remaining amount ÷ paychecks left before the target date (rounded up to the cent). A planned amount you enter is used instead and never changed. Goals without a target date use only the amount you enter.</p>
        <p>Debt payoff goals count only the contribution you plan here; ordinary debt payments are not tracked. Goals with prerequisites start after those are achieved.</p>
      </details>
    </div>
  );
}

function GoalCard({ a, onEdit }: { a: GoalAnalysis; onEdit: () => void }) {
  const { money, today, data } = useApp();
  const g = a.goal;
  const [progressInput, setProgressInput] = useState<number | undefined>(undefined);
  const deps = data.goalDependencies.filter((d) => d.goalId === g.id).map((d) => data.goals.find((x) => x.id === d.dependsOnGoalId)?.name).filter(Boolean);
  const curQ = quarterOf(today).key;
  return (
    <Card title={<>{g.name} <span className="muted small">#{g.priority}</span></>} subtitle={`${GOAL_TYPES.find((t) => t.value === g.type)?.label} · from ${fmtDate(g.startDate)}${g.targetDate ? ` to ${fmtDate(g.targetDate)}` : ''}`}
      actions={<><LinkBadge a={a} /><Button small onClick={onEdit}>Edit</Button></>}>
      <div className="row-between">
        <span className="num">{money(a.progress)} of {money(g.targetAmount)}{g.type === 'debt_payoff' && a.linked ? ' reduced' : ''}</span>
        <span className="muted small">{a.percent.toFixed(0)}%</span>
      </div>
      <Progress value={a.percent} label={`${g.name} progress`} />
      <div className="grid-3" style={{ marginTop: 10 }}>
        <div><div className="muted small">Remaining</div><div className="num">{money(a.remaining)}</div></div>
        <div><div className="muted small">Planned per paycheck</div><div className="num">{a.active ? money(a.contribution) : '—'}</div>
          {g.contributionOverride !== undefined && a.calculatedPerPaycheck !== null && <div className="tiny muted">Calculated: {money(a.calculatedPerPaycheck)}</div>}</div>
        <div><div className="muted small">Paychecks to target date</div><div className="num">{g.targetDate ? a.eligiblePaydays.length : '—'}</div></div>
      </div>
      {!a.linked && (
        <div className="row" style={{ marginTop: 10 }}>
          <div style={{ width: 170 }}><MoneyInput value={progressInput ?? a.progress} onChange={setProgressInput} ariaLabel={`${g.name} progress`} /></div>
          <Button small disabled={progressInput === undefined || progressInput === a.progress} onClick={async () => { if (await attempt(() => setManualProgress(g.id, progressInput ?? 0), 'Progress updated')) setProgressInput(undefined); }}>Update progress</Button>
        </div>
      )}
      {deps.length > 0 && <p className="muted small">Starts after: {deps.join(', ')}</p>}
      {a.milestones.length > 1 && (
        <div className="table-wrap" style={{ marginTop: 8 }}><table className="table">
          <thead><tr><th>Quarter</th><th>Ends</th><th className="num">Cumulative target</th></tr></thead>
          <tbody>{a.milestones.map((m) => (
            <tr key={m.label} style={m.label === curQ ? { fontWeight: 700 } : undefined}><td>{m.label}{m.label === curQ ? ' (now)' : ''}</td><td>{fmtDate(m.quarterEnd)}</td><td className="num">{money(m.plannedCumulative)}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {g.status === 'active' && (
        <div className="row" style={{ marginTop: 8 }}><Button small variant={a.remaining === 0 ? 'primary' : 'subtle'} onClick={() => attempt(() => setGoalStatus(g.id, 'completed', today), 'Goal achieved ✧')}>Mark achieved</Button></div>
      )}
    </Card>
  );
}

function Rollover({ goals, onRevise }: { goals: FinancialGoal[]; onRevise: (g: FinancialGoal) => void }) {
  const { today, money } = useApp();
  return (
    <Card title={`A new quarter has begun (${quarterOf(today).key})`} symbol="☾" subtitle="These quarterly goals reached their target date. Choose what to do with each, whenever you like.">
      {goals.map((g) => (
        <div key={g.id} className="list-item">
          <div className="grow"><div className="title-line">{g.name}</div><div className="muted small">Target {money(g.targetAmount)}{g.targetDate ? ` by ${fmtDate(g.targetDate)}` : ''}</div></div>
          <div className="row">
            <Button small onClick={() => attempt(() => carryGoalForward(g.id, today), 'Carried forward to this quarter')}>Carry forward</Button>
            <Button small onClick={() => onRevise(g)}>Revise</Button>
            <Button small onClick={() => attempt(() => setGoalStatus(g.id, 'cancelled'), 'Goal closed')}>Close goal</Button>
          </div>
        </div>
      ))}
      <Button small variant="ghost" onClick={() => attempt(() => acknowledgeQuarter(today))}>Decide later</Button>
    </Card>
  );
}

function Achieved() {
  const { data, money, today } = useApp();
  const done = data.goals.filter((g) => g.status === 'completed').sort((a, b) => (b.completedDate ?? '').localeCompare(a.completedDate ?? ''));
  const analyses = useMemo(() => analyseGoals(data, today, undefined, (g) => g.status === 'completed'), [data, today]);
  return (
    <Card title="Achieved goals" subtitle="Financial goals award no points directly; they can count toward achievements.">
      {done.length ? <div className="table-wrap"><table className="table">
        <thead><tr><th>Goal</th><th className="num">Target</th><th>Achieved</th><th></th></tr></thead>
        <tbody>{done.map((g) => { const a = analyses.find((x) => x.goal.id === g.id); return <tr key={g.id}><td>✧ {g.name}</td><td className="num">{money(g.targetAmount)}</td><td>{fmtDate(g.completedDate)}</td><td>{a && <LinkBadge a={a} />}</td></tr>; })}</tbody>
      </table></div> : <Empty>Achieved goals will be recorded here.</Empty>}
    </Card>
  );
}

export function GoalEditor({ goal, onClose }: { goal: FinancialGoal; onClose: () => void }) {
  const { data, money, plan } = useApp();
  const [g, setG] = useState(goal);
  const exists = data.goals.some((x) => x.id === goal.id);
  const set = (p: Partial<FinancialGoal>) => setG((x) => ({ ...x, ...p }));
  const { ask, element } = useConfirm();
  const [dep, setDep] = useState('');
  const debtAccounts = data.accounts.filter((a) => a.active && isDebtType(a.type));
  const linkValue = g.link.kind === 'fund' ? `f:${g.link.fundId}` : g.link.kind === 'account' ? `a:${g.link.accountId}` : g.link.kind === 'custom' ? 'custom' : '';
  const linkOptions = g.type === 'debt_payoff'
    ? [{ value: '', label: 'Not linked' }, ...debtAccounts.map((a) => ({ value: `a:${a.id}`, label: a.name }))]
    : [{ value: '', label: 'Not linked' }, ...data.funds.filter((f) => f.active).map((f) => ({ value: `f:${f.id}`, label: `Fund: ${f.name}` })),
      ...data.accounts.filter((a) => a.active && a.type === 'savings').map((a) => ({ value: `a:${a.id}`, label: `Unallocated balance of ${a.name}` })),
      { value: 'custom', label: 'Custom combination of balances…' }];
  const setLink = (v: string) => {
    let link: GoalLink = { kind: 'none' };
    if (v.startsWith('f:')) link = { kind: 'fund', fundId: v.slice(2) };
    else if (v.startsWith('a:')) link = { kind: 'account', accountId: v.slice(2) };
    else if (v === 'custom') link = { kind: 'custom', sources: [], mode: 'balance' };
    const patch: Partial<FinancialGoal> = { link };
    if (g.type === 'debt_payoff' && link.kind === 'account') {
      const acct = data.accounts.find((a) => a.id === (link as any).accountId);
      if (acct && !exists) { patch.startingAmount = acct.balance; patch.targetAmount = acct.balance; }
    } else if (!exists) {
      patch.startingAmount = goalProgress({ ...g, link }, data.accounts, data.funds) ?? 0;
    }
    set(patch);
  };
  const deps = data.goalDependencies.filter((d) => d.goalId === g.id);
  const analysis = plan.goals.find((a) => a.goal.id === g.id);
  return (
    <Modal open wide onClose={onClose} title={exists ? `Edit ${goal.name}` : 'New financial goal'} footer={<>
      {exists && <Button variant="danger" onClick={async () => { if (await ask('Delete goal?', 'Consider cancelling instead to keep it in your history.', 'Delete', true) && await attempt(() => deleteGoal(g.id), 'Goal deleted')) onClose(); }}>Delete</Button>}
      {exists && g.status === 'active' && <Button onClick={async () => { if (await attempt(() => setGoalStatus(g.id, 'cancelled'), 'Goal cancelled')) onClose(); }}>Cancel goal</Button>}
      <div className="spacer" /><Button onClick={onClose}>Close</Button>
      <Button variant="primary" onClick={async () => { if (await attempt(() => saveGoal(g), 'Goal saved')) onClose(); }}>Save</Button>
    </>}>
      <div className="form-grid">
        <Field label="Goal name"><TextInput value={g.name} onChange={(v) => set({ name: v })} /></Field>
        <Field label="Type"><Select value={g.type} onChange={(v) => set({ type: v, link: { kind: 'none' } })} options={GOAL_TYPES} /></Field>
        <Field label={g.type === 'debt_payoff' ? 'Debt to pay down' : 'Linked balance'} hint="Linked goals update automatically from this balance; Not Linked goals are updated by hand.">
          <Select value={linkValue} onChange={setLink} options={linkOptions} />
        </Field>
        {g.link.kind === 'custom' && (
          <div className="full">
            <CustomLinkEditor link={g.link} onChange={(link) => set({ link })} />
          </div>
        )}
        {g.type === 'debt_payoff' ? (
          <>
            <Field label="Starting debt balance"><MoneyInput value={g.startingAmount} onChange={(c) => set({ startingAmount: c ?? 0 })} /></Field>
            <Field label="Target remaining debt" hint="0 to pay it off completely">
              <MoneyInput value={g.startingAmount - g.targetAmount} onChange={(c) => set({ targetAmount: g.startingAmount - (c ?? 0) })} />
            </Field>
          </>
        ) : (
          <>
            <Field label={g.link.kind === 'custom' && g.link.mode === 'reduction' ? 'Reduction wanted' : 'Target balance'}><MoneyInput value={g.targetAmount} onChange={(c) => set({ targetAmount: c ?? 0 })} /></Field>
            <Field label="Balance at start" hint="For the original plan line; usually the balance when you created the goal."><MoneyInput value={g.startingAmount} onChange={(c) => set({ startingAmount: c ?? 0 })} allowNegative /></Field>
          </>
        )}
        <Field label="Start date"><DateInput value={g.startDate} onChange={(v) => set({ startDate: v })} /></Field>
        <Field label="Target date (optional)" hint="Without a date no per-paycheck amount is calculated."><DateInput value={g.targetDate} onChange={(v) => set({ targetDate: v || undefined })} /></Field>
        <Field label="Planning period"><Select value={g.period} onChange={(v) => set({ period: v })} options={[{ value: 'annual', label: 'Annual (with quarterly milestones)' }, { value: 'quarterly', label: 'Quarterly' }]} /></Field>
        <Field label="Priority" hint="Orders goals in lists and paychecks (1 first)"><NumberInput value={g.priority} min={1} onChange={(v) => set({ priority: v ?? 1 })} /></Field>
        {g.link.kind === 'none' && <Field label="Progress so far" hint="Not Linked goals are updated by hand."><MoneyInput value={g.manualProgress} onChange={(c) => set({ manualProgress: c })} /></Field>}
        <Field label="Planned contribution per paycheck (optional)" hint={analysis?.calculatedPerPaycheck != null ? `Calculated: ${money(analysis.calculatedPerPaycheck)} (remaining ÷ paychecks before the target date)` : 'Leave empty to use the calculated amount.'}>
          <MoneyInput value={g.contributionOverride} onChange={(c) => set({ contributionOverride: c })} />
        </Field>
        <Field label="Notes"><TextArea value={g.notes} onChange={(v) => set({ notes: v })} /></Field>
      </div>
      {exists && (
        <>
          <hr className="rule" />
          <h4>Prerequisites</h4>
          <p className="muted tiny">A goal with prerequisites starts receiving planned contributions once they are achieved.</p>
          {deps.map((d) => <div key={d.id} className="flow-line"><span>After: {data.goals.find((x) => x.id === d.dependsOnGoalId)?.name}</span><button className="icon-btn" aria-label="Remove prerequisite" onClick={() => attempt(() => removeDependency(d.id))}>✕</button></div>)}
          <div className="row">
            <div style={{ flex: 1 }}><Select value={dep} onChange={setDep} options={[{ value: '', label: 'Choose a goal that must finish first…' }, ...data.goals.filter((x) => x.id !== g.id && x.status !== 'cancelled').map((x) => ({ value: x.id, label: x.name }))]} /></div>
            <Button disabled={!dep} onClick={async () => { if (await attempt(() => addDependency(g.id, dep), 'Prerequisite added')) setDep(''); }}>Add</Button>
          </div>
        </>
      )}
      {!exists && <Callout tone="info">Save the goal first to add prerequisites.</Callout>}
      {element}
    </Modal>
  );
}

function CustomLinkEditor({ link, onChange }: { link: Extract<GoalLink, { kind: 'custom' }>; onChange: (l: GoalLink) => void }) {
  const { data } = useApp();
  const opts = [...data.accounts.filter((a) => a.active).map((a) => ({ value: `account:${a.id}`, label: a.name })), ...data.funds.filter((f) => f.active).map((f) => ({ value: `fund:${f.id}`, label: `Fund: ${f.name}` }))];
  const [pick, setPick] = useState('');
  return (
    <Card title="Custom balance calculation" subtitle="Progress = sum of the selected balances (+ or −), shown as a balance or as a reduction from the starting amount.">
      <Field label="Measure"><Select value={link.mode} onChange={(v) => onChange({ ...link, mode: v })} options={[{ value: 'balance', label: 'Combined balance' }, { value: 'reduction', label: 'Reduction from starting amount' }]} /></Field>
      {link.sources.map((s, i) => (
        <div key={i} className="flow-line">
          <span>{s.sign > 0 ? '+' : '−'} {s.kind === 'fund' ? data.funds.find((f) => f.id === s.id)?.name : data.accounts.find((a) => a.id === s.id)?.name}</span>
          <span className="row">
            <Button small onClick={() => onChange({ ...link, sources: link.sources.map((x, j) => (j === i ? { ...x, sign: (x.sign * -1) as 1 | -1 } : x)) })}>±</Button>
            <button className="icon-btn" aria-label="Remove" onClick={() => onChange({ ...link, sources: link.sources.filter((_, j) => j !== i) })}>✕</button>
          </span>
        </div>
      ))}
      <div className="row"><div style={{ flex: 1 }}><Select value={pick} onChange={setPick} options={[{ value: '', label: 'Add a balance…' }, ...opts]} /></div>
        <Button disabled={!pick} onClick={() => { const [kind, id] = pick.split(':'); onChange({ ...link, sources: [...link.sources, { kind: kind as 'account' | 'fund', id, sign: 1 }] }); setPick(''); }}>Add</Button></div>
    </Card>
  );
}

