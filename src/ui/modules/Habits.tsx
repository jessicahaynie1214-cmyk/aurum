import { useMemo, useState } from 'react';
import { useApp } from '../context';
import { Badge, Button, Callout, Card, DateInput, Empty, Field, Modal, Select, TextArea, TextInput, attempt, fmtDate, useConfirm } from '../components';
import { addDays, weekday } from '../../domain/dates';
import {
  addMonthsToKey, dailyActivity, dayKind, formatAmount, monthBounds, monthLabel, monthOf, periodProgress, weekStart,
} from '../../domain/habits';
import type { Element, Habit, HabitLog } from '../../domain/types';
import * as hs from '../../services/habits';
import { DEFAULT_WEEK_START, ELEMENTS, ELEMENT_TITLE } from '../../services/defaults';

/**
 * HABIT TRACKER (Revision 1.2). Records activity as evidence for achievements.
 * It awards no points and has no streaks, penalties or reminders. Past dates
 * can be logged (backdated); future dates cannot.
 */

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WD1 = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
type Period = 'week' | 'month';
type Show = 'active' | 'paused' | 'archived';

export function scheduleText(h: Habit): string {
  switch (h.schedule) {
    case 'daily': return 'Every day';
    case 'weekdays': return (h.weekdays ?? []).map((d) => WD[d]).join(', ');
    case 'weekly': return `${h.target} ${h.target === 1 ? 'time' : 'times'} a week`;
    case 'monthly': return `${h.target} ${h.target === 1 ? 'time' : 'times'} a month`;
  }
}

export function HabitTracker() {
  const { data, today } = useApp();
  const startsOn = data.settings.weekStartsOn ?? DEFAULT_WEEK_START;
  const [period, setPeriod] = useState<Period>('week');
  const [anchor, setAnchor] = useState(today);
  const [show, setShow] = useState<Show>('active');
  const [editing, setEditing] = useState<Habit | null>(null);
  const [day, setDay] = useState<{ habit: Habit; date: string } | null>(null);

  const range = useMemo(() => {
    if (period === 'week') { const s = weekStart(anchor, startsOn); return { from: s, to: addDays(s, 6) }; }
    const b = monthBounds(monthOf(anchor));
    return { from: b.start, to: b.end };
  }, [period, anchor, startsOn]);
  const isCurrent = today >= range.from && today <= range.to;
  const step = (n: number) => setAnchor(period === 'week' ? addDays(anchor, 7 * n) : `${addMonthsToKey(monthOf(anchor), n)}-01`);
  const label = period === 'week' ? `${fmtDate(range.from)} – ${fmtDate(range.to)}` : monthLabel(monthOf(range.from), data.settings.locale);

  const habits = data.habits.filter((h) => h.status === show).sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
  const counts = { active: 0, paused: 0, archived: 0 } as Record<Show, number>;
  for (const h of data.habits) counts[h.status]++;

  return (
    <div className="stack">
      <div className="row-between">
        <div className="chips" role="group" aria-label="Period">
          <button className={`chip ${period === 'week' ? 'active' : ''}`} aria-pressed={period === 'week'} onClick={() => setPeriod('week')}>Week</button>
          <button className={`chip ${period === 'month' ? 'active' : ''}`} aria-pressed={period === 'month'} onClick={() => setPeriod('month')}>Month</button>
        </div>
        <Button variant="primary" onClick={() => setEditing(hs.newHabit())}>New habit</Button>
      </div>
      <div className="period-nav" role="group" aria-label="Choose period">
        <Button small aria-label={`Previous ${period}`} onClick={() => step(-1)}>‹</Button>
        <strong className="period-label" aria-live="polite">{label}</strong>
        <Button small aria-label={`Next ${period}`} onClick={() => step(1)}>›</Button>
        {!isCurrent && <Button small variant="ghost" onClick={() => setAnchor(today)}>{period === 'week' ? 'This week' : 'This month'}</Button>}
      </div>
      <div className="chips" role="group" aria-label="Show habits">
        {(['active', 'paused', 'archived'] as Show[]).map((s) => (
          <button key={s} className={`chip ${show === s ? 'active' : ''}`} aria-pressed={show === s} onClick={() => setShow(s)}>
            {s === 'active' ? 'Active' : s === 'paused' ? 'Paused' : 'Archived'}<span className="chip-n">{counts[s]}</span>
          </button>
        ))}
      </div>
      <HabitLegend />
      {habits.length ? habits.map((h) => (
        <HabitCard key={h.id} h={h} logs={data.habitLogs} from={range.from} to={range.to} period={period} startsOn={startsOn} onEdit={() => setEditing(h)} onDay={(date) => setDay({ habit: h, date })} />
      )) : (
        <Card><Empty action={show === 'active' ? <Button variant="primary" onClick={() => setEditing(hs.newHabit())}>Create a habit</Button> : undefined}>
          {show === 'active' ? 'No habits yet. Habits record what you do; they can count toward achievements but never earn points by themselves.' : `No ${show} habits.`}
        </Empty></Card>
      )}
      {editing && <HabitEditor habit={editing} onClose={() => setEditing(null)} />}
      {day && <DayDialog habit={data.habits.find((h) => h.id === day.habit.id) ?? day.habit} date={day.date} onClose={() => setDay(null)} />}
    </div>
  );
}

function HabitLegend() {
  return (
    <div className="habit-legend small muted" aria-label="Legend">
      <span><i className="hcell planned" /> Planned</span>
      <span><i className="hcell flexible" /> Any day</span>
      <span><i className="hcell logged" /> Logged</span>
      <span><i className="hcell na" /> Not applicable</span>
    </div>
  );
}

function HabitCard({ h, logs, from, to, period, startsOn, onEdit, onDay }: {
  h: Habit; logs: HabitLog[]; from: string; to: string; period: Period; startsOn: number; onEdit: () => void; onDay: (d: string) => void;
}) {
  const { today } = useApp();
  const act = useMemo(() => dailyActivity(h, logs, from, to < today ? to : today), [h, logs, from, to, today]);
  const prog = periodProgress(h, logs, from, to, today, period === 'month');
  const archived = h.status === 'archived';
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const lead = period === 'month' ? (weekday(from) - startsOn + 7) % 7 : 0;
  const headers = Array.from({ length: 7 }, (_, i) => (startsOn + i) % 7);

  const tap = (d: string) => {
    if (d > today || archived) return;
    if (h.mode === 'checkbox') attempt(() => hs.toggleCheck(h.id, d, !act.get(d)?.sessions, today));
    else onDay(d);
  };

  const summary = h.mode === 'checkbox'
    ? `${prog.completedDates} ${prog.completedDates === 1 ? 'day' : 'days'}${prog.goal ? ` of ${prog.goal}${prog.goalUnit === 'days' ? ' planned' : ''}` : ''}`
    : `${formatAmount(prog.total, h.unit)} · ${prog.sessions} ${prog.sessions === 1 ? 'session' : 'sessions'}${h.schedule === 'weekly' || h.schedule === 'monthly' ? ` (target ${prog.goal})` : prog.goal ? ` · ${prog.completedDates} of ${prog.goal} planned days` : ''}`;

  return (
    <Card className={h.element ? `el-${h.element} accent-left` : undefined} title={h.name}
      subtitle={<>{scheduleText(h)}{h.mode === 'numeric' ? ` · ${h.unit}${h.dailyThreshold ? `, ${formatAmount(h.dailyThreshold)} a day counts` : ''}` : ''}</>}
      actions={<>{h.status !== 'active' && <Badge>{h.status === 'paused' ? 'Paused' : 'Archived'}</Badge>}<Button small onClick={onEdit}>Edit</Button></>}>
      {h.description && <p className="muted small">{h.description}</p>}
      <p className="small" style={{ margin: '4px 0 8px' }}><strong>{summary}</strong></p>
      <div className={`habit-grid ${period}`} role="grid" aria-label={`${h.name}, ${period === 'week' ? 'this week' : 'this month'}`}>
        {headers.map((w, i) => <span key={`h${i}`} className="hhead" aria-hidden>{period === 'week' ? WD[w] : WD1[w]}</span>)}
        {Array.from({ length: lead }, (_, i) => <span key={`l${i}`} />)}
        {days.map((d) => {
          const kind = dayKind(h, d);
          const a = act.get(d);
          const future = d > today;
          const logged = !!a && a.sessions > 0;
          const cls = ['hcell', logged ? (a!.completed ? 'logged' : 'partial') : kind === 'not_applicable' ? 'na' : kind, future ? 'future' : '', d === today ? 'today' : ''].join(' ');
          const desc = `${fmtDate(d)}: ${logged ? (h.mode === 'numeric' ? formatAmount(a!.total, h.unit) : 'done') : kind === 'not_applicable' ? 'not applicable' : kind === 'planned' ? 'planned' : 'any day'}${future ? ', in the future' : ''}`;
          return (
            <button key={d} type="button" role="gridcell" className={cls} disabled={future || archived} aria-label={desc}
              aria-pressed={h.mode === 'checkbox' ? logged : undefined} onClick={() => tap(d)} title={desc}>
              <span className="hday">{Number(d.slice(8))}</span>
              {h.mode === 'numeric' && logged && <span className="hval">{formatAmount(a!.total)}</span>}
              {h.mode === 'checkbox' && logged && <span className="hval" aria-hidden>✓</span>}
            </button>
          );
        })}
      </div>
      {!archived && h.mode === 'numeric' && <div className="row" style={{ marginTop: 8 }}><Button small onClick={() => onDay(today >= from && today <= to ? today : to < today ? to : today)}>Log a session</Button></div>}
      {archived && <p className="muted small" style={{ marginTop: 8 }}>Archived. History is kept; unarchive to log again.</p>}
    </Card>
  );
}

function DayDialog({ habit, date: initial, onClose }: { habit: Habit; date: string; onClose: () => void }) {
  const { data, today } = useApp();
  const [date, setDate] = useState(initial);
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const sessions = data.habitLogs.filter((l) => l.habitId === habit.id && l.date === date).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const total = sessions.reduce((s, l) => s + l.value, 0);
  const add = async () => {
    const n = Number(value.replace(',', '.'));
    if (await attempt(() => hs.addSession(habit.id, date, n, note, today), 'Session logged')) { setValue(''); setNote(''); }
  };
  return (
    <Modal open onClose={onClose} title={habit.name}
      footer={<Button onClick={onClose}>Done</Button>}>
      <div className="stack">
        <Field label="Date" hint="You can log past dates. Future dates are not allowed.">
          <DateInput value={date} onChange={(v) => setDate(v > today ? today : v)} ariaLabel="Date" />
        </Field>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label={`Amount (${habit.unit})`}>
            <input className="input num" inputMode="decimal" aria-label={`Amount in ${habit.unit}`} value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
          <Field label="Note (optional)"><TextInput value={note} onChange={setNote} /></Field>
          <Button variant="primary" disabled={!value || date > today} onClick={add}>Add session</Button>
        </div>
        <div>
          <strong>{fmtDate(date)}</strong> <span className="muted">· {formatAmount(total, habit.unit)} in {sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}</span>
          {sessions.length ? <ul className="plain-list">{sessions.map((l) => <SessionRow key={l.id} l={l} unit={habit.unit} />)}</ul> : <p className="muted small">Nothing logged on this date.</p>}
        </div>
      </div>
    </Modal>
  );
}

function SessionRow({ l, unit }: { l: HabitLog; unit?: string }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(String(l.value));
  const { ask, element } = useConfirm();
  if (edit) {
    return (
      <li className="row">
        <input className="input num" inputMode="decimal" aria-label="Amount" value={v} onChange={(e) => setV(e.target.value)} style={{ maxWidth: 110 }} />
        <Button small variant="primary" onClick={async () => { if (await attempt(() => hs.updateSession(l.id, { value: Number(v.replace(',', '.')) }))) setEdit(false); }}>Save</Button>
        <Button small onClick={() => setEdit(false)}>Cancel</Button>
      </li>
    );
  }
  return (
    <li className="row-between">
      <span>{formatAmount(l.value, unit)}{l.note ? <span className="muted"> · {l.note}</span> : null}</span>
      <span className="row">
        <Button small onClick={() => setEdit(true)}>Edit</Button>
        <Button small variant="ghost" onClick={async () => { if (await ask('Delete this session?', `${formatAmount(l.value, unit)} on ${fmtDate(l.date)}. Achievement progress is recalculated.`, 'Delete', true)) attempt(() => hs.deleteSession(l.id)); }}>Delete</Button>
      </span>
      {element}
    </li>
  );
}

export function HabitEditor({ habit, onClose }: { habit: Habit; onClose: () => void }) {
  const { data } = useApp();
  const [h, setH] = useState<Habit>(habit);
  const [threshold, setThreshold] = useState(habit.dailyThreshold ? String(habit.dailyThreshold) : '');
  const { ask, element } = useConfirm();
  const exists = data.habits.some((x) => x.id === habit.id);
  const hasLogs = data.habitLogs.some((l) => l.habitId === habit.id);
  const usedBy = data.achievementDefinitions.filter((d) => d.criteria.some((c) => c.habitIds?.includes(habit.id)));
  const set = (p: Partial<Habit>) => setH({ ...h, ...p });
  const save = async () => {
    if (await attempt(() => hs.saveHabit({ ...h, dailyThreshold: threshold ? Number(threshold.replace(',', '.')) : undefined }), 'Habit saved')) onClose();
  };
  const startsOn = data.settings.weekStartsOn ?? DEFAULT_WEEK_START;
  const order = Array.from({ length: 7 }, (_, i) => (startsOn + i) % 7);
  return (
    <Modal open onClose={onClose} title={exists ? 'Edit habit' : 'New habit'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></>}>
      <div className="stack">
        <Field label="Name"><TextInput value={h.name} onChange={(v) => set({ name: v })} /></Field>
        <Field label="Description (optional)"><TextArea value={h.description} onChange={(v) => set({ description: v })} rows={2} /></Field>
        <Field label="Element (optional)">
          <Select<'' | Element> value={h.element ?? ''} onChange={(v) => set({ element: v || undefined })}
            options={[{ value: '', label: 'None' }, ...ELEMENTS.map((e) => ({ value: e, label: ELEMENT_TITLE[e] }))]} />
        </Field>
        <div className="field" role="group" aria-labelledby="habit-tracking-label">
          <span className="field-label" id="habit-tracking-label">Tracking</span>
          <div className="chips">
            <button type="button" disabled={hasLogs} className={`chip ${h.mode === 'checkbox' ? 'active' : ''}`} aria-pressed={h.mode === 'checkbox'} onClick={() => set({ mode: 'checkbox' })}>Checkbox (done / not done)</button>
            <button type="button" disabled={hasLogs} className={`chip ${h.mode === 'numeric' ? 'active' : ''}`} aria-pressed={h.mode === 'numeric'} onClick={() => set({ mode: 'numeric' })}>Amount (e.g. minutes)</button>
          </div>
          {hasLogs && <span className="field-hint">This habit has entries, so its tracking type cannot change.</span>}
        </div>
        {h.mode === 'numeric' && (
          <div className="grid-2">
            <Field label="Unit" hint="e.g. minutes, pages, glasses"><TextInput value={h.unit} onChange={(v) => set({ unit: v })} /></Field>
            <Field label="Amount that completes a day (optional)" hint="Leave empty: any amount completes the day.">
              <input className="input num" inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} aria-label="Daily amount" />
            </Field>
          </div>
        )}
        <Field label="Schedule">
          <Select<Habit['schedule']> value={h.schedule} onChange={(v) => set({ schedule: v })} options={[
            { value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Selected weekdays' },
            { value: 'weekly', label: 'A number of times per week' }, { value: 'monthly', label: 'A number of times per month' },
          ]} />
        </Field>
        {h.schedule === 'weekdays' && (
          <div className="chips" role="group" aria-label="Weekdays">
            {order.map((d) => {
              const on = (h.weekdays ?? []).includes(d);
              return <button key={d} type="button" className={`chip ${on ? 'active' : ''}`} aria-pressed={on} onClick={() => set({ weekdays: on ? (h.weekdays ?? []).filter((x) => x !== d) : [...(h.weekdays ?? []), d] })}>{WD[d]}</button>;
            })}
          </div>
        )}
        {(h.schedule === 'weekly' || h.schedule === 'monthly') && (
          <Field label={h.schedule === 'weekly' ? 'Times per week' : 'Times per month'}>
            <input className="input num" inputMode="numeric" value={h.target ?? ''} onChange={(e) => set({ target: e.target.value ? Number(e.target.value) : undefined })} aria-label="Target" />
          </Field>
        )}
        <div className="grid-2">
          <Field label="Starts (optional)"><DateInput value={h.startDate} onChange={(v) => set({ startDate: v || undefined })} /></Field>
          <Field label="Ends (optional)"><DateInput value={h.endDate} onChange={(v) => set({ endDate: v || undefined })} /></Field>
        </div>
        <Callout tone="info">Habits never award points by themselves, and there are no streaks, penalties or reminders. To earn points, link a habit to an achievement.</Callout>
        {exists && (
          <div className="row">
            {h.status !== 'paused' && h.status !== 'archived' && <Button onClick={() => attempt(() => hs.setHabitStatus(h.id, 'paused'), 'Habit paused').then((ok) => ok && onClose())}>Pause</Button>}
            {h.status === 'paused' && <Button onClick={() => attempt(() => hs.setHabitStatus(h.id, 'active'), 'Habit resumed').then((ok) => ok && onClose())}>Resume</Button>}
            {h.status !== 'archived' && <Button onClick={() => attempt(() => hs.setHabitStatus(h.id, 'archived'), 'Habit archived').then((ok) => ok && onClose())}>Archive</Button>}
            {h.status === 'archived' && <Button onClick={() => attempt(() => hs.setHabitStatus(h.id, 'active'), 'Habit unarchived').then((ok) => ok && onClose())}>Unarchive</Button>}
            {!hasLogs && !usedBy.length && <Button variant="danger" onClick={async () => { if (await ask('Delete this habit?', 'It has no entries and no achievement uses it.', 'Delete', true)) attempt(() => hs.deleteHabit(h.id), 'Habit deleted').then((ok) => ok && onClose()); }}>Delete</Button>}
          </div>
        )}
        {usedBy.length > 0 && <p className="muted small">Used by: {usedBy.map((d) => d.name).join(', ')}</p>}
      </div>
      {element}
    </Modal>
  );
}
