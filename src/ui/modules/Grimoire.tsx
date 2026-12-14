import { useMemo, useState } from 'react';
import { useApp } from '../context';
import { Badge, Button, Callout, Card, DateInput, Empty, Field, Modal, NumberInput, Progress, Select, Tabs, TextArea, TextInput, Toggle, attempt, fmtDate, toast, useConfirm } from '../components';
import { pointBalances, projectPointsEarned, splitPoints, suggestPoints } from '../../domain/points';
import { inclusiveDays } from '../../domain/dates';
import type { Achievement, PointLedgerEvent, Project, ProjectMilestone } from '../../domain/types';
import * as game from '../../services/game';
import { nowIso, uid } from '../../db/repo';
import { ELEMENT_MEANING } from '../../services/defaults';

type Tab = 'projects' | 'routine' | 'ledger' | 'achievements' | 'history';

const LEDGER_LABEL: Record<PointLedgerEvent['type'], string> = {
  routine_award: 'Routine points', milestone_award: 'Milestone', threshold_award: 'Progress threshold', project_bonus: 'Completion bonus',
  correction: 'Correction', reward_reservation: 'Reserved for reward', reservation_release: 'Reservation released', reward_consumption: 'Reward purchased',
};

export function usePoints() {
  const { data } = useApp();
  return useMemo(() => pointBalances(data.ledger), [data.ledger]);
}

export function Grimoire() {
  const { data, sub, go } = useApp();
  const tab = (sub as Tab) ?? 'projects';
  const p = usePoints();
  return (
    <div>
      <div className="page-head">
        <div>
          <h1><span className="sym">✒</span>{data.settings.moduleNames.grimoire}</h1>
          <p>Personal accomplishments earn points. No streaks, no penalties, no daily check-ins.</p>
        </div>
      </div>
      <Card className="points-card">
        <div className="points-hero">
          <div className="points-orb" aria-label={`${p.available} points available`}><span className="big">{p.available}</span><span className="lbl">available</span></div>
          <div className="stack" style={{ gap: 4 }}>
            <div><strong>{p.reserved}</strong> <span className="muted">reserved for budgeted rewards</span></div>
            <div><strong>{p.spent}</strong> <span className="muted">spent on rewards</span></div>
            <div><strong>{p.earned}</strong> <span className="muted">earned in total (after corrections)</span></div>
          </div>
        </div>
        {p.negative && <Callout tone="bad" title="Negative point balance">A correction has left your available points below zero. Redemptions are paused until it is resolved.</Callout>}
      </Card>
      <div style={{ height: 16 }} />
      <Tabs<Tab> value={tab} onChange={(t) => go('grimoire', t)} tabs={[
        { value: 'projects', label: 'Projects' }, { value: 'routine', label: 'Routine points' }, { value: 'ledger', label: 'Ledger' },
        { value: 'achievements', label: 'Achievements' }, { value: 'history', label: 'Completed' },
      ]} />
      {tab === 'projects' && <Projects />}
      {tab === 'routine' && <Card title="Record routine points" symbol="✦"><QuickPoints /><RoutineList /></Card>}
      {tab === 'ledger' && <Ledger />}
      {tab === 'achievements' && <Achievements />}
      {tab === 'history' && <ProjectHistory />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Routine points (also used by the phone quick-action sheet)
// ---------------------------------------------------------------------------

export function QuickPoints({ onDone }: { onDone?: () => void }) {
  const { today } = useApp();
  const [points, setPoints] = useState<number | undefined>();
  const [range, setRange] = useState(false);
  const [date, setDate] = useState(today);
  const [end, setEnd] = useState(today);
  const [note, setNote] = useState('');
  const submit = async () => {
    if (await attempt(() => game.addRoutinePoints({ date, endDate: range ? end : undefined, points: points ?? 0, note }), `+${points} points recorded`)) {
      setPoints(undefined); setNote(''); onDone?.();
    }
  };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="chips" aria-label="Quick amounts">
        {[5, 10, 25, 50, 100].map((n) => <button type="button" key={n} className={`chip ${points === n ? 'active' : ''}`} onClick={() => setPoints(n)}>+{n}</button>)}
      </div>
      <div className="form-grid">
        <Field label="Points earned" hint="Any positive whole number you feel you earned."><NumberInput value={points} min={1} onChange={setPoints} ariaLabel="Points earned" /></Field>
        <Field label={range ? 'From' : 'Date'}><DateInput value={date} onChange={setDate} /></Field>
        {range && <Field label="To" hint={`${inclusiveDays(date, end)} days in one entry`}><DateInput value={end} min={date} onChange={setEnd} /></Field>}
      </div>
      <Toggle checked={range} onChange={setRange} label="Covers several days" />
      <Field label="Note (optional)"><TextInput value={note} onChange={setNote} placeholder="e.g. Gym three times, meal prep" /></Field>
      <Button type="submit" variant="primary" disabled={!points || points <= 0}>Record points</Button>
    </form>
  );
}

function RoutineList() {
  const { data } = useApp();
  const recent = [...data.routineEntries].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 15);
  if (!recent.length) return null;
  return (
    <>
      <hr className="rule" />
      <h4>Recent entries</h4>
      <div className="list">{recent.map((r) => (
        <div key={r.id} className="list-item"><div className="grow"><div>{r.note || 'Routine points'}</div><div className="muted small">{fmtDate(r.date)}{r.endDate ? ` – ${fmtDate(r.endDate)}` : ''}</div></div><div className="num">+{r.points}</div></div>
      ))}</div>
      <p className="muted tiny">Entries are permanent records. To fix one, add a correction in the Ledger.</p>
    </>
  );
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

function categoryClass(data: ReturnType<typeof useApp>['data'], id?: string) {
  const c = data.categories.find((x) => x.id === id);
  return { cls: c?.element ? `el-${c.element}` : '', cat: c };
}

function Projects() {
  const { data } = useApp();
  const [editing, setEditing] = useState<Project | null>(null);
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const list = data.projects.filter((p) => filter === 'all' || p.status !== 'completed').sort((a, b) => ['active', 'not_started', 'on_hold', 'completed'].indexOf(a.status) - ['active', 'not_started', 'on_hold', 'completed'].indexOf(b.status) || a.name.localeCompare(b.name));
  return (
    <div className="stack">
      <div className="row-between">
        <div className="chips"><button className={`chip ${filter === 'open' ? 'active' : ''}`} onClick={() => setFilter('open')}>In progress</button><button className={`chip ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>All</button></div>
        <Button variant="primary" onClick={() => setEditing(game.newProject())}>New project</Button>
      </div>
      {list.length ? <div className="grid-2">{list.map((p) => <ProjectCard key={p.id} p={p} onEdit={() => setEditing(p)} />)}</div>
        : <Card><Empty action={<Button variant="primary" onClick={() => setEditing(game.newProject())}>Create a project</Button>}>No projects yet.</Empty></Card>}
      {editing && <ProjectEditor project={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

const STATUS_LABEL: Record<Project['status'], string> = { not_started: 'Not started', active: 'Active', on_hold: 'On hold', completed: 'Completed' };

function ProjectCard({ p, onEdit }: { p: Project; onEdit: () => void }) {
  const { data, today } = useApp();
  const ms = data.projectMilestones.filter((m) => m.projectId === p.id).sort((a, b) => a.order - b.order);
  const earned = projectPointsEarned(data.ledger, p.id);
  const { cls, cat } = categoryClass(data, p.categoryId);
  const progress = p.method === 'percentage' ? p.progressPercent : ms.length ? (ms.filter((m) => m.completed).length / ms.length) * 100 : 0;
  return (
    <Card className={`${cls} accent-left`} title={p.name} subtitle={<>{cat && <span className="el-chip"><i />{cat.symbol} {cat.name}</span>} {p.deadline && <span> · due {fmtDate(p.deadline)}</span>}</>}
      actions={<><Badge tone={p.status === 'completed' ? 'good' : p.status === 'active' ? 'accent' : 'neutral'}>{STATUS_LABEL[p.status]}</Badge><Button small onClick={onEdit}>Edit</Button></>}>
      {p.description && <p className="muted small">{p.description}</p>}
      <Progress value={progress} label={`${p.name} progress`} />
      <p className="small muted" style={{ marginTop: 6 }}>{earned} points earned · completion bonus {p.completionBonus}</p>
      <ProjectProgressControls p={p} ms={ms} />
      {p.status !== 'completed' && (
        <div className="row" style={{ marginTop: 8 }}>
          {p.status !== 'active' && <Button small onClick={() => attempt(() => game.setProjectStatus(p.id, 'active', today))}>Mark active</Button>}
          {p.status === 'active' && <Button small onClick={() => attempt(() => game.setProjectStatus(p.id, 'on_hold', today))}>Put on hold</Button>}
          <Button small variant="primary" onClick={async () => {
            const already = data.ledger.some((e) => e.dedupeKey === `bonus:${p.id}`);
            await attempt(() => game.setProjectStatus(p.id, 'completed', today), already || p.completionBonus <= 0 ? 'Project completed' : `Project completed · +${p.completionBonus} bonus`);
          }}>Complete project</Button>
        </div>
      )}
    </Card>
  );
}

function ProjectProgressControls({ p, ms }: { p: Project; ms: ProjectMilestone[] }) {
  const { data, today } = useApp();
  const [pct, setPct] = useState(p.progressPercent);
  if (p.method === 'percentage') {
    const next = ms.filter((m) => !m.completed).sort((a, b) => (a.thresholdPercent ?? 0) - (b.thresholdPercent ?? 0))[0];
    return (
      <div className="stack" style={{ marginTop: 8 }}>
        <label className="field"><span className="field-label">Progress: {pct}%</span>
          <input type="range" min={0} max={100} step={5} value={pct} onChange={(e) => setPct(Number(e.target.value))} aria-label="Progress percent" style={{ width: '100%', accentColor: 'var(--accent)', minHeight: 36 }} />
        </label>
        <div className="row-between">
          <span className="muted small">{next ? `Next award at ${next.thresholdPercent}%: +${next.points}` : 'All thresholds reached'}</span>
          <Button small variant="primary" disabled={pct === p.progressPercent} onClick={() => attempt(() => game.setProjectProgress(p.id, pct), 'Progress saved')}>Save progress</Button>
        </div>
      </div>
    );
  }
  return (
    <div style={{ marginTop: 6 }}>
      {ms.map((m) => {
        const awarded = data.ledger.some((e) => e.dedupeKey === `milestone:${m.id}`);
        return (
          <label key={m.id} className={`checklist-item ${m.completed ? 'done' : ''}`}>
            <input type="checkbox" checked={m.completed} onChange={async (e) => {
              const checked = e.target.checked;
              await attempt(async () => {
                const r = await game.setMilestoneCompleted(m.id, checked, today);
                if (checked) toast(r.awarded ? `+${m.points} points · ${m.name}` : `${m.name} reopened earlier — already awarded, no new points`, r.awarded ? 'ok' : 'info');
              });
            }} />
            <span style={{ flex: 1 }}>{m.name}</span>
            <span className="num small">{awarded ? '✓ ' : ''}+{m.points}</span>
          </label>
        );
      })}
      {!ms.length && <p className="muted small">Add milestones in Edit.</p>}
    </div>
  );
}

export function ProjectEditor({ project, onClose }: { project: Project; onClose: () => void }) {
  const { data } = useApp();
  const exists = data.projects.some((x) => x.id === project.id);
  const [p, setP] = useState(project);
  const [ms, setMs] = useState<ProjectMilestone[]>(() => data.projectMilestones.filter((m) => m.projectId === project.id).sort((a, b) => a.order - b.order));
  const { ask, element } = useConfirm();
  const set = (x: Partial<Project>) => setP((y) => ({ ...y, ...x }));
  const awardedIds = new Set(data.ledger.filter((e) => e.milestoneId).map((e) => e.milestoneId!));
  const scale = data.settings.effortScale;
  const applySuggestion = () => {
    const total = suggestPoints(p.effortKey, scale);
    const bonus = Math.round(total * 0.2);
    const pool = total - bonus;
    set({ suggestedPoints: total, pointValue: total, completionBonus: bonus });
    if (p.method === 'percentage') {
      const editable = ms.filter((m) => !awardedIds.has(m.id));
      const parts = splitPoints(pool, editable.length || 1);
      setMs(ms.map((m) => { const i = editable.indexOf(m); return i >= 0 ? { ...m, points: parts[i] } : m; }));
    } else if (ms.length) {
      const editable = ms.filter((m) => !awardedIds.has(m.id));
      const parts = splitPoints(pool, editable.length || 1);
      setMs(ms.map((m) => { const i = editable.indexOf(m); return i >= 0 ? { ...m, points: parts[i] } : m; }));
    }
  };
  const total = ms.reduce((s, m) => s + m.points, 0) + p.completionBonus;
  return (
    <Modal open wide onClose={onClose} title={exists ? `Edit ${project.name}` : 'New project'} footer={<>
      {exists && <Button variant="danger" onClick={async () => { if (await ask('Delete project?', 'Projects that have earned points are kept for the ledger.', 'Delete', true) && await attempt(() => game.deleteProject(p.id), 'Project deleted')) onClose(); }}>Delete</Button>}
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={async () => { if (await attempt(() => game.saveProject({ ...p, pointValue: total }, ms.map((m, i) => ({ ...m, order: i }))), 'Project saved')) onClose(); }}>Save</Button>
    </>}>
      <div className="form-grid">
        <Field label="Project name"><TextInput value={p.name} onChange={(v) => set({ name: v })} /></Field>
        <Field label="Category"><Select value={p.categoryId ?? ''} onChange={(v) => set({ categoryId: v || undefined })} options={[{ value: '', label: 'None' }, ...data.categories.map((c) => ({ value: c.id, label: `${c.symbol} ${c.name}${c.element ? ` — ${ELEMENT_MEANING[c.element].split(',')[0]}` : ''}` }))]} /></Field>
        <Field label="Deadline (optional)"><DateInput value={p.deadline} onChange={(v) => set({ deadline: v || undefined })} /></Field>
        <Field label="Status"><Select value={p.status} onChange={(v) => set({ status: v })} options={Object.entries(STATUS_LABEL).map(([value, label]) => ({ value: value as Project['status'], label }))} /></Field>
        <Field label="Description"><TextArea value={p.description} onChange={(v) => set({ description: v })} /></Field>
        <Field label="Progress tracking">
          <Select value={p.method} onChange={(v) => {
            set({ method: v });
            if (v === 'percentage' && !ms.some((m) => m.kind === 'threshold')) setMs([...ms.filter((m) => awardedIds.has(m.id)), ...game.defaultThresholds(p.id, Math.max(0, (p.pointValue || 100) - p.completionBonus))]);
            if (v === 'milestone') setMs(ms.filter((m) => m.kind === 'milestone' || awardedIds.has(m.id)));
          }} options={[{ value: 'milestone', label: 'Milestones' }, { value: 'percentage', label: 'Percentage thresholds' }]} />
        </Field>
      </div>
      <hr className="rule" />
      <h4>Point value</h4>
      <div className="form-grid">
        <Field label="Effort / difficulty" hint="Suggestion scale is configurable in Settings.">
          <Select value={p.effortKey ?? ''} onChange={(v) => set({ effortKey: v || undefined })} options={[{ value: '', label: 'Choose…' }, ...scale.map((e) => ({ value: e.key, label: `${e.label} (${e.points})` }))]} />
        </Field>
        <div className="field"><span className="field-label">Suggestion</span><Button disabled={!p.effortKey} onClick={applySuggestion}>Apply {suggestPoints(p.effortKey, scale)} pts (80% progress, 20% bonus)</Button></div>
        <Field label="Completion bonus" hint="Awarded once, when completed."><NumberInput value={p.completionBonus} min={0} onChange={(v) => set({ completionBonus: v ?? 0 })} /></Field>
        <div className="field"><span className="field-label">Total project value</span><div className="stat-value">{total} pts</div></div>
      </div>
      <hr className="rule" />
      <h4>{p.method === 'percentage' ? 'Point-awarding thresholds' : 'Milestones'}</h4>
      {ms.filter((m) => (p.method === 'percentage' ? m.kind === 'threshold' : m.kind === 'milestone')).map((m) => {
        const locked = awardedIds.has(m.id);
        const upd = (x: Partial<ProjectMilestone>) => setMs(ms.map((y) => (y.id === m.id ? { ...y, ...x } : y)));
        return (
          <div key={m.id} className="row" style={{ marginBottom: 8 }}>
            {p.method === 'percentage'
              ? <div style={{ width: 110 }}><NumberInput value={m.thresholdPercent} min={1} max={100} onChange={(v) => upd({ thresholdPercent: v, name: `${v}% complete` })} ariaLabel="Threshold percent" /></div>
              : <div style={{ flex: 1, minWidth: 160 }}><TextInput value={m.name} onChange={(v) => upd({ name: v })} aria-label="Milestone name" /></div>}
            {p.method === 'percentage' && <span className="muted">%</span>}
            <div style={{ width: 110 }}><NumberInput value={m.points} min={0} onChange={(v) => upd({ points: v ?? 0 })} ariaLabel="Points" /></div>
            <span className="muted small">pts</span>
            {locked ? <Badge tone="good">Awarded</Badge> : <button className="icon-btn" aria-label="Remove" onClick={() => setMs(ms.filter((y) => y.id !== m.id))}>✕</button>}
          </div>
        );
      })}
      <Button small onClick={() => setMs([...ms, p.method === 'percentage'
        ? { id: uid(), projectId: p.id, name: 'Threshold', kind: 'threshold', thresholdPercent: 50, points: 0, order: ms.length, completed: false }
        : { id: uid(), projectId: p.id, name: '', kind: 'milestone', points: 0, order: ms.length, completed: false }])}>
        Add {p.method === 'percentage' ? 'threshold' : 'milestone'}
      </Button>
      <p className="muted tiny" style={{ marginTop: 8 }}>Changing point values never alters points already awarded.</p>
      {element}
    </Modal>
  );
}

export function QuickProject({ onDone }: { onDone: () => void }) {
  const { data } = useApp();
  const open = data.projects.filter((p) => p.status === 'active' || p.status === 'not_started');
  const [id, setId] = useState(open[0]?.id ?? '');
  const p = open.find((x) => x.id === id);
  if (!open.length) return <Empty>No active projects.</Empty>;
  return (
    <div className="stack">
      <Field label="Project"><Select value={id} onChange={setId} options={open.map((x) => ({ value: x.id, label: x.name }))} /></Field>
      {p && <ProjectProgressControls key={p.id} p={p} ms={data.projectMilestones.filter((m) => m.projectId === p.id).sort((a, b) => a.order - b.order)} />}
      <Button onClick={onDone}>Done</Button>
    </div>
  );
}

function ProjectHistory() {
  const { data } = useApp();
  const done = data.projects.filter((p) => p.status === 'completed').sort((a, b) => (b.completedDate ?? '').localeCompare(a.completedDate ?? ''));
  return (
    <Card title="Completed projects">
      {done.length ? <div className="table-wrap"><table className="table">
        <thead><tr><th>Project</th><th>Completed</th><th className="num">Points earned</th></tr></thead>
        <tbody>{done.map((p) => <tr key={p.id}><td>{p.name}</td><td>{fmtDate(p.completedDate)}</td><td className="num">{projectPointsEarned(data.ledger, p.id)}</td></tr>)}</tbody>
      </table></div> : <Empty>Completed projects will be listed here.</Empty>}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Ledger & corrections
// ---------------------------------------------------------------------------

function Ledger() {
  const { data, today } = useApp();
  const [show, setShow] = useState(false);
  const [pts, setPts] = useState<number | undefined>();
  const [note, setNote] = useState('');
  const [target, setTarget] = useState('');
  const events = [...data.ledger].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const name = (e: PointLedgerEvent) => e.projectId ? data.projects.find((p) => p.id === e.projectId)?.name : e.rewardId ? data.rewards.find((r) => r.id === e.rewardId)?.name : undefined;
  return (
    <div className="stack">
      <Card title="Points ledger" subtitle="Every point change, permanently recorded. Nothing is deleted or overwritten."
        actions={<Button small onClick={() => setShow(true)}>Add correction</Button>}>
        {events.length ? <div className="table-wrap"><table className="table">
          <thead><tr><th>Date</th><th>Event</th><th>Detail</th><th className="num">Points</th></tr></thead>
          <tbody>{events.map((e) => {
            const sign = ['reward_reservation'].includes(e.type) ? -1 : e.type === 'reward_consumption' ? 0 : 1;
            return (
              <tr key={e.id}><td>{fmtDate(e.date)}</td><td>{LEDGER_LABEL[e.type]}</td><td className="small">{[name(e), e.note].filter(Boolean).join(' — ')}{e.correctsEventId && <div className="tiny muted">Corrects an earlier entry</div>}</td>
                <td className="num">{sign === 0 ? <span className="muted">({e.points} spent)</span> : e.type === 'correction' ? (e.points > 0 ? `+${e.points}` : e.points) : `${sign > 0 ? '+' : '−'}${e.points}`}</td></tr>
            );
          })}</tbody>
        </table></div> : <Empty>No point events yet.</Empty>}
      </Card>
      <Modal open={show} onClose={() => setShow(false)} title="Point correction" footer={<><Button onClick={() => setShow(false)}>Cancel</Button>
        <Button variant="primary" onClick={async () => { if (await attempt(() => game.addCorrection(pts ?? 0, note, today, target || undefined), 'Correction recorded')) { setShow(false); setPts(undefined); setNote(''); setTarget(''); } }}>Record</Button></>}>
        <div className="form-grid">
          <Field label="Points (negative to deduct)"><NumberInput value={pts} onChange={setPts} /></Field>
          <Field label="Corrects (optional)"><Select value={target} onChange={setTarget} options={[{ value: '', label: 'General adjustment' }, ...events.filter((e) => e.type !== 'correction').slice(0, 50).map((e) => ({ value: e.id, label: `${fmtDate(e.date)} ${LEDGER_LABEL[e.type]} ${e.points}` }))]} /></Field>
          <div className="full"><Field label="Reason (required)"><TextArea value={note} onChange={setNote} /></Field></div>
        </div>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Achievements (no automatic points)
// ---------------------------------------------------------------------------

function Achievements() {
  const { data, today } = useApp();
  const [editing, setEditing] = useState<Achievement | null>(null);
  return (
    <div className="stack">
      <div className="row-between"><p className="muted small">Record meaningful moments. Achievements don't award points by themselves — add routine points or a correction if you want to.</p>
        <Button variant="primary" onClick={() => setEditing({ id: uid(), name: '', icon: '✶', date: today, createdAt: nowIso() })}>New achievement</Button></div>
      {data.achievements.length ? <div className="grid-3">{[...data.achievements].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')).map((a) => (
        <Card key={a.id} title={<><span style={{ fontSize: '1.5rem', marginRight: 8 }}>{a.icon || '✶'}</span>{a.name}</>} subtitle={fmtDate(a.date)} actions={<Button small onClick={() => setEditing(a)}>Edit</Button>}>
          {a.description && <p className="small">{a.description}</p>}
          {a.projectId && <p className="muted small">Project: {data.projects.find((p) => p.id === a.projectId)?.name}</p>}
        </Card>
      ))}</div> : <Card><Empty>No achievements recorded yet.</Empty></Card>}
      {editing && (
        <Modal open onClose={() => setEditing(null)} title="Achievement" footer={<>
          {data.achievements.some((x) => x.id === editing.id) && <Button variant="danger" onClick={async () => { if (await attempt(() => game.deleteAchievement(editing.id))) setEditing(null); }}>Delete</Button>}
          <div className="spacer" /><Button onClick={() => setEditing(null)}>Cancel</Button>
          <Button variant="primary" onClick={async () => { if (await attempt(() => game.saveAchievement(editing), 'Achievement saved')) setEditing(null); }}>Save</Button></>}>
          <div className="form-grid">
            <Field label="Name"><TextInput value={editing.name} onChange={(v) => setEditing({ ...editing, name: v })} /></Field>
            <Field label="Icon"><div className="chips">{['✶', '☀', '☾', '♆', '⚘', '♛', '✦', '⚜', '🜂', '🜄', '🜁', '🜃'].map((i) => <button type="button" key={i} className={`chip ${editing.icon === i ? 'active' : ''}`} onClick={() => setEditing({ ...editing, icon: i })}>{i}</button>)}</div></Field>
            <Field label="Date"><DateInput value={editing.date} onChange={(v) => setEditing({ ...editing, date: v })} /></Field>
            <Field label="Linked project"><Select value={editing.projectId ?? ''} onChange={(v) => setEditing({ ...editing, projectId: v || undefined })} options={[{ value: '', label: 'None' }, ...data.projects.map((p) => ({ value: p.id, label: p.name }))]} /></Field>
            <div className="full"><Field label="Description"><TextArea value={editing.description} onChange={(v) => setEditing({ ...editing, description: v })} /></Field></div>
          </div>
        </Modal>
      )}
    </div>
  );
}
