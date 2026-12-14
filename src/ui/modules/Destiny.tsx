import { useState } from 'react';
import { useApp } from '../context';
import { Badge, Button, Callout, Card, DateInput, Empty, Field, Modal, MoneyInput, NumberInput, Progress, Select, Tabs, TextArea, TextInput, Toggle, attempt, fmtDate, useConfirm } from '../components';
import type { GoalAnalysis } from '../../domain/goals';
import { goalProgress } from '../../domain/goals';
import { quarterOf } from '../../domain/dates';
import { isDebtType, type FinancialGoal, type GoalLink } from '../../domain/types';
import { addDependency, deleteGoal, newGoal, removeDependency, saveGoal, setGoalStatus } from '../../services/goals';
import { acknowledgeQuarter, carryGoalForward, unfinishedQuarterGoals } from '../../services/finance';
import { GOAL_TYPES } from '../util';

type Tab = 'annual' | 'quarterly' | 'completed';

const STATUS: Record<string, { label: string; tone: 'good' | 'bad' | 'warn' | 'info' | 'neutral' }> = {
  on_track: { label: 'On track', tone: 'good' }, behind: { label: 'Behind schedule', tone: 'warn' }, underfunded: { label: 'Override below required', tone: 'warn' },
  at_risk: { label: 'At risk — forecast shortfall', tone: 'bad' }, overdue: { label: 'Past deadline', tone: 'bad' }, no_paychecks: { label: 'No paychecks left', tone: 'bad' },
  unreachable: { label: 'Not reachable by deadline', tone: 'bad' }, waiting: { label: 'Waiting on prerequisite', tone: 'info' }, unlinked: { label: 'Not linked', tone: 'neutral' },
  completed: { label: 'Completed', tone: 'good' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
};

export function Destiny() {
  const { data, plan, sub, go, today } = useApp();
  const tab = (sub as Tab) ?? 'annual';
  const [editing, setEditing] = useState<FinancialGoal | null>(null);
  const rollover = unfinishedQuarterGoals(data.goals, today);
  const showRollover = rollover.length > 0 && data.settings.lastQuarterAcknowledged !== quarterOf(today).key;
  const list = plan.goals.filter((g) => (tab === 'quarterly' ? g.goal.period === 'quarterly' : tab === 'annual' ? true : false)).sort((a, b) => Number(b.goal.mandatory) - Number(a.goal.mandatory) || a.goal.priority - b.goal.priority);
  return (
    <div>
      <div className="page-head">
        <div>
          <h1><span className="sym">✧</span>{data.settings.moduleNames.destiny}</h1>
          <p>Quarterly and annual financial milestones. Completing them earns pride, not points.</p>
        </div>
        <Button variant="primary" onClick={() => setEditing(newGoal(today))}>New goal</Button>
      </div>
      {showRollover && <Rollover goals={rollover} onRevise={setEditing} />}
      <Tabs<Tab> value={tab} onChange={(t) => go('destiny', t)} tabs={[{ value: 'annual', label: 'All goals' }, { value: 'quarterly', label: 'Quarterly view' }, { value: 'completed', label: 'Achieved' }]} />
      {tab === 'completed' ? <Completed /> : (
        list.length ? <div className="stack">{list.map((g) => <GoalCard key={g.goal.id} a={g} quarterly={tab === 'quarterly'} onEdit={() => setEditing(g.goal)} />)}</div>
          : <Card><Empty action={<Button variant="primary" onClick={() => setEditing(newGoal(today))}>Create a goal</Button>}>No active goals{tab === 'quarterly' ? ' with a quarterly period' : ''}.</Empty></Card>
      )}
      {tab !== 'completed' && plan.goals.length > 0 && (
        <details className="explain">
          <summary>How contributions are calculated</summary>
          <p>Required contribution = remaining amount ÷ paychecks left before the deadline (rounded up to the cent). When you fall behind, the remaining amount is spread over fewer paychecks automatically. A manual override is never changed; you'll see the required figure beside it.</p>
          <p>Debt payoff goals solve for the extra payment needed on top of required payments, including estimated interest. Goals with a prerequisite start receiving contributions only once it is completed (sequential funding); otherwise goals are funded simultaneously, mandatory goals first, then by rank.</p>
        </details>
      )}
      {editing && <GoalEditor goal={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function GoalCard({ a, quarterly, onEdit }: { a: GoalAnalysis; quarterly: boolean; onEdit: () => void }) {
  const { money, today, data } = useApp();
  const g = a.goal;
  const st = STATUS[a.status] ?? { label: a.status, tone: 'neutral' as const };
  const deps = data.goalDependencies.filter((d) => d.goalId === g.id).map((d) => data.goals.find((x) => x.id === d.dependsOnGoalId)?.name).filter(Boolean);
  const curQ = quarterOf(today).key;
  return (
    <Card title={<>{g.name} <span className="muted small">#{g.priority}</span></>} subtitle={`${GOAL_TYPES.find((t) => t.value === g.type)?.label} · ${fmtDate(g.startDate)} → ${fmtDate(g.targetDate)} · ${g.mandatory ? 'Mandatory' : 'Optional'}`}
      actions={<><Badge tone={st.tone}>{st.label}</Badge><Button small onClick={onEdit}>Edit</Button></>}>
      <div className="row-between">
        <span className="num">{a.progress === null ? 'Link a balance to track progress' : `${money(a.progress)} of ${money(g.targetAmount)}${g.type === 'debt_payoff' ? ' reduced' : ''}`}</span>
        <span className="muted small">{a.percent.toFixed(0)}%</span>
      </div>
      <Progress value={a.percent} label={`${g.name} progress`} />
      <div className="grid-3" style={{ marginTop: 10 }}>
        <div><div className="muted small">Remaining</div><div className="num">{money(a.remaining)}</div></div>
        <div><div className="muted small">Per paycheck {g.contributionOverride !== undefined ? '(override)' : ''}</div><div className="num">{a.active ? money(a.contribution) : '—'}</div>
          {a.requiredPerPaycheck !== null && g.contributionOverride !== undefined && <div className="tiny muted">Required: {money(a.requiredPerPaycheck)}</div>}</div>
        <div><div className="muted small">Paychecks left</div><div className="num">{a.eligiblePaychecks}</div></div>
      </div>
      {a.behind && <p className="small" style={{ color: 'var(--warning)' }}>Planned by today: {money(a.plannedToDate)}. Contributions have been recalculated over the remaining paychecks.</p>}
      {deps.length > 0 && <p className="muted small">Starts after: {deps.join(', ')}</p>}
      {a.notes.map((n) => <p key={n} className="muted tiny">{n}</p>)}
      {a.milestones.length > 1 && (
        <div className="table-wrap" style={{ marginTop: 8 }}><table className="table">
          <thead><tr><th>Quarter</th><th>Ends</th><th className="num">Cumulative target</th></tr></thead>
          <tbody>{a.milestones.filter((m) => !quarterly || m.label >= curQ).map((m) => (
            <tr key={m.label} style={m.label === curQ ? { fontWeight: 700 } : undefined}><td>{m.label}{m.label === curQ ? ' (now)' : ''}</td><td>{fmtDate(m.quarterEnd)}</td><td className="num">{money(m.plannedCumulative)}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {a.remaining === 0 && g.status === 'active' && (
        <div className="row" style={{ marginTop: 8 }}><Button small variant="primary" onClick={() => attempt(() => setGoalStatus(g.id, 'completed', today), 'Goal achieved ✧')}>Mark achieved</Button></div>
      )}
    </Card>
  );
}

function Rollover({ goals, onRevise }: { goals: FinancialGoal[]; onRevise: (g: FinancialGoal) => void }) {
  const { today, money } = useApp();
  return (
    <Card title={`A new quarter has begun (${quarterOf(today).key})`} symbol="☾" subtitle="These quarterly goals ended unfinished. Nothing is discarded automatically.">
      {goals.map((g) => (
        <div key={g.id} className="list-item">
          <div className="grow"><div className="title-line">{g.name}</div><div className="muted small">Target {money(g.targetAmount)} by {fmtDate(g.targetDate)}</div></div>
          <div className="row">
            <Button small onClick={() => attempt(() => carryGoalForward(g.id, today), 'Carried forward to this quarter')}>Carry forward</Button>
            <Button small onClick={() => onRevise(g)}>Revise</Button>
            <Button small variant="danger" onClick={() => attempt(() => setGoalStatus(g.id, 'cancelled'), 'Goal cancelled')}>Cancel</Button>
          </div>
        </div>
      ))}
      <Button small variant="ghost" onClick={() => attempt(() => acknowledgeQuarter(today))}>Decide later</Button>
    </Card>
  );
}

function Completed() {
  const { data, money } = useApp();
  const done = data.goals.filter((g) => g.status === 'completed').sort((a, b) => (b.completedDate ?? '').localeCompare(a.completedDate ?? ''));
  return (
    <Card title="Achievement history">
      {done.length ? <div className="table-wrap"><table className="table">
        <thead><tr><th>Goal</th><th className="num">Target</th><th>Completed</th></tr></thead>
        <tbody>{done.map((g) => <tr key={g.id}><td>✧ {g.name}</td><td className="num">{money(g.targetAmount)}</td><td>{fmtDate(g.completedDate)}</td></tr>)}</tbody>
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
    ? [{ value: '', label: 'Choose a debt…' }, ...debtAccounts.map((a) => ({ value: `a:${a.id}`, label: a.name }))]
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
        <Field label={g.type === 'debt_payoff' ? 'Debt to pay down' : 'Linked balance'} hint="Progress updates automatically from this balance.">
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
        <Field label="Target completion date"><DateInput value={g.targetDate} onChange={(v) => set({ targetDate: v })} /></Field>
        <Field label="Planning period"><Select value={g.period} onChange={(v) => set({ period: v })} options={[{ value: 'annual', label: 'Annual (with quarterly milestones)' }, { value: 'quarterly', label: 'Quarterly' }]} /></Field>
        <Field label="Priority rank" hint="1 is funded first"><NumberInput value={g.priority} min={1} onChange={(v) => set({ priority: v ?? 1 })} /></Field>
        <div className="full"><Toggle checked={g.mandatory} onChange={(v) => set({ mandatory: v })} label="Mandatory (funded before optional goals; never suggested for reallocation)" /></div>
        <Field label="Manual contribution per paycheck (optional)" hint={analysis?.requiredPerPaycheck != null ? `Calculated requirement: ${money(analysis.requiredPerPaycheck)}` : 'Leave empty to use the calculated amount.'}>
          <MoneyInput value={g.contributionOverride} onChange={(c) => set({ contributionOverride: c })} />
        </Field>
        <Field label="Notes"><TextArea value={g.notes} onChange={(v) => set({ notes: v })} /></Field>
      </div>
      {exists && (
        <>
          <hr className="rule" />
          <h4>Prerequisites (sequential funding)</h4>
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

