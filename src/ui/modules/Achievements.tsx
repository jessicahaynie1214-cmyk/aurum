import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useApp } from '../context';
import { Badge, Button, Callout, Card, Empty, Field, Modal, NumberInput, Progress, Select, TextArea, TextInput, Toggle, attempt, fmtDate, useConfirm } from '../components';
import {
  CRITERION_LABEL, cycleLabel, earnedCount, evaluateInstance, holdsAward, instanceFraction, slotInstances, type EvalContext, type InstanceEvaluation,
} from '../../domain/achievements';
import { HABIT_MEASURE_LABEL, addMonthsToKey, formatAmount, monthBounds, monthLabel, monthOf } from '../../domain/habits';
import { pointBalances } from '../../domain/points';
import type {
  AchievementCategory, AchievementCriterion, AchievementCycle, AchievementDefinition, AchievementInstance, AchievementKind, CriterionKind, Element, HabitCombine, HabitMeasure,
} from '../../domain/types';
import * as ach from '../../services/achievements';
import { DEFAULT_WEEK_START, ELEMENTS, ELEMENT_TITLE } from '../../services/defaults';
import { db } from '../../db/db';
import { uid } from '../../db/repo';

/**
 * ACHIEVEMENTS (Revision 1.1, monthly cycles and the library from Revision 1.2):
 * achievement definitions, ten-slot monthly cycles, automatic awards and
 * histories. Viewing, previewing or copying never awards points. Reversing an
 * award always needs the user's explicit confirmation.
 */

type Section = 'active' | 'library' | 'history' | 'cycles';
const SECTION_KEY = 'aurum.achievementsSection';

export function AchievementsHub() {
  const [section, setSectionState] = useState<Section>(() => (sessionStorage.getItem(SECTION_KEY) as Section) || 'active');
  const setSection = (s: Section) => { setSectionState(s); sessionStorage.setItem(SECTION_KEY, s); };
  return (
    <div className="stack">
      <nav className="subnav" aria-label="Achievements sections">
        {([['active', 'Active Cycle'], ['library', 'Achievement Library'], ['history', 'Achievement History'], ['cycles', 'Cycle History']] as [Section, string][]).map(([k, l]) => (
          <button key={k} className={`chip ${section === k ? 'active' : ''}`} aria-current={section === k ? 'page' : undefined} onClick={() => setSection(k)}>{l}</button>
        ))}
      </nav>
      {section === 'active' && <ActiveCycle onLibrary={() => setSection('library')} />}
      {section === 'library' && <Library />}
      {section === 'history' && <AchievementHistory />}
      {section === 'cycles' && <CycleHistory />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

export function BadgeImage({ imageId, icon, muted, size = 'md' }: { imageId?: string; icon?: string; muted?: boolean; size?: 'sm' | 'md' | 'lg' }) {
  const img = useLiveQuery(() => (imageId ? db.images.get(imageId) : undefined), [imageId, db.name]);
  return (
    <div className={`badge-img badge-${size} ${muted ? 'muted' : 'earned'}`}>
      {img ? <img src={img.dataUrl} alt="" /> : <span className="badge-icon" aria-hidden>{icon || '✶'}</span>}
    </div>
  );
}

function useEvalContext(): EvalContext {
  const { data, today } = useApp();
  return useMemo(() => ({
    projects: data.projects, milestones: data.projectMilestones, goals: data.goals, ledger: data.ledger, progress: data.achievementProgress,
    habits: data.habits, habitLogs: data.habitLogs, today, weekStartsOn: data.settings.weekStartsOn ?? DEFAULT_WEEK_START,
  }), [data.projects, data.projectMilestones, data.goals, data.ledger, data.achievementProgress, data.habits, data.habitLogs, today, data.settings.weekStartsOn]);
}

function linkNames(c: AchievementCriterion, data: ReturnType<typeof useApp>['data']): string[] {
  if (c.kind === 'projects') return (c.projectIds ?? []).map((id) => data.projects.find((p) => p.id === id)?.name ?? 'Removed project');
  if (c.kind === 'milestones') return (c.milestoneIds ?? []).map((id) => {
    const m = data.projectMilestones.find((x) => x.id === id);
    return m ? `${data.projects.find((p) => p.id === m.projectId)?.name ?? 'Project'}: ${m.name}` : 'Removed milestone';
  });
  if (c.kind === 'goals') return (c.goalIds ?? []).map((id) => data.goals.find((g) => g.id === id)?.name ?? 'Removed goal');
  if (c.kind === 'habits') return (c.habitIds ?? []).map((id) => data.habits.find((h) => h.id === id)?.name ?? 'Removed habit');
  return [];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function criterionText(c: AchievementCriterion): string {
  switch (c.kind) {
    case 'projects': return `Complete ${plural(c.projectIds?.length ?? 0, 'project')}`;
    case 'milestones': return `Complete ${plural(c.milestoneIds?.length ?? 0, 'milestone')}`;
    case 'goals': return `Achieve ${plural(c.goalIds?.length ?? 0, 'financial goal')}`;
    case 'points': return `Earn ${c.points ?? 0} points`;
    case 'manual': return c.label?.trim() || 'Confirm it myself';
    case 'habits': {
      const n = c.habitIds?.length ?? 0;
      const t = c.target ?? 0;
      const what = c.measure === 'dates' ? plural(t, 'completed date')
        : c.measure === 'consecutive' ? `${t} days in a row`
          : c.measure === 'weekly' ? `${c.perWeek ?? 1}+ per week for ${plural(t, 'week')}`
            : c.measure === 'quantity' ? formatAmount(t, c.unit)
              : plural(t, 'session');
      const scope = n > 1 ? ((c.combine ?? 'each') === 'each' ? ` with each of ${n} habits` : ` across ${n} habits combined`) : '';
      return `Habits: ${what}${scope}`;
    }
  }
}

const criteriaSummary = (s: { criteria: AchievementCriterion[]; logic: 'all' | 'any' }) =>
  s.criteria.map(criterionText).join(s.logic === 'any' ? ' · or · ' : ' · and · ');

const KIND_LABEL: Record<AchievementKind, string> = { recurring: 'Recurring', special: 'Special', one_time: 'One-time' };

/** Months a draft can be assigned to: the current month and the next eleven. */
function monthOptions(today: string, locale: string) {
  const now = monthOf(today);
  return Array.from({ length: 12 }, (_, i) => { const m = addMonthsToKey(now, i); return { value: m, label: monthLabel(m, locale) }; });
}

// ---------------------------------------------------------------------------
// Active cycle
// ---------------------------------------------------------------------------

function ActiveCycle({ onLibrary }: { onLibrary: () => void }) {
  const { data } = useApp();
  const active = data.achievementCycles.find((c) => c.status === 'active');
  const draft = data.achievementCycles.find((c) => c.status === 'draft');
  return (
    <div className="stack">
      <ReviewPanel />
      {active && !active.month && <MonthForActive cycle={active} />}
      {active && <CycleBoard cycle={active} />}
      {active && draft && <Card><p className="small">A draft for a later cycle is ready below. It can be activated during its own month, once this cycle has ended.</p></Card>}
      {draft && <DraftBuilder cycle={draft} onLibrary={onLibrary} />}
      {!active && !draft && <NoCycle onLibrary={onLibrary} />}
    </div>
  );
}

function NoCycle({ onLibrary }: { onLibrary: () => void }) {
  const { data, today } = useApp();
  const defs = data.achievementDefinitions.filter((d) => !d.archived);
  const [month, setMonth] = useState(() => suggestMonth(data.achievementCycles, today));
  const done = data.achievementCycles.find((c) => c.month === monthOf(today) && c.status === 'completed');
  return (
    <Card title="No active cycle" symbol="✶">
      <p className="small">A cycle is ten achievements for one calendar month. Earn all ten for the cycle bonus. Nothing starts until you choose the ten and activate the cycle during its month.</p>
      {done && <Callout tone="good">You completed {cycleLabel(done, data.settings.locale)}. The next cycle can start next month.</Callout>}
      {defs.length < 1 && <Callout tone="info">Create achievements in the Achievement Library first.</Callout>}
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <Field label="Month"><Select value={month} onChange={setMonth} options={monthOptions(today, data.settings.locale)} /></Field>
        <Button variant="primary" onClick={() => attempt(() => ach.createDraftCycle([], undefined, month), 'Draft cycle created')}>Build a cycle</Button>
        <Button onClick={onLibrary}>Open Achievement Library</Button>
      </div>
    </Card>
  );
}

/** An active cycle from before Revision 1.2 has no month: the user decides. */
function MonthForActive({ cycle }: { cycle: AchievementCycle }) {
  const { data, today } = useApp();
  const [month, setMonth] = useState(monthOf(today));
  const now = monthOf(today);
  const anyEarned = data.achievementInstances.some((i) => i.cycleId === cycle.id && i.status === 'earned');
  return (
    <Callout tone="info" title="Which month is this cycle for?">
      <p className="small">Cycles now belong to a calendar month. Choose this month to keep it running now; choose a later month to return it to a draft (all ten achievements and the bonus are kept) and activate it when that month starts.</p>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <Field label="Month"><Select value={month} onChange={setMonth} options={monthOptions(today, data.settings.locale).filter((o) => o.value === now || !anyEarned)} /></Field>
        <Button variant="primary" onClick={() => attempt(() => ach.assignMonthToActive(cycle.id, month, today), month === now ? 'Cycle assigned to this month' : 'Cycle returned to a draft')}>{month === now ? 'Keep it active this month' : 'Make it a draft'}</Button>
      </div>
    </Callout>
  );
}

function CycleBoard({ cycle }: { cycle: AchievementCycle }) {
  const { data } = useApp();
  const ctx = useEvalContext();
  const { ask, element } = useConfirm();
  const [open, setOpen] = useState<AchievementInstance | null>(null);
  const slots = slotInstances(cycle.id, data.achievementInstances);
  const earned = earnedCount(slots);
  const locale = data.settings.locale;
  return (
    <Card title={<>{cycleLabel(cycle, locale)} <span className="muted small">· #{cycle.sequence}</span></>}
      subtitle={`${earned} of 10 earned · completion bonus ${cycle.bonus} points${cycle.month ? ` · ends ${fmtDate(monthBounds(cycle.month).end)}` : ''}`}
      actions={cycle.status === 'active' ? <Button small onClick={async () => {
        if (await ask('Reset this cycle?', 'The cycle ends now without a bonus. Achievements already earned keep their points and stay in your history. You can prepare a replacement cycle for the same month; achievements already paid this month are not paid again.', 'Reset cycle', true)) await attempt(() => ach.resetCycle(cycle.id), 'Cycle reset');
      }}>Reset cycle</Button> : <Badge tone="good">Completed</Badge>}>
      <Progress value={earned * 10} label={`${earned} of 10 achievements earned`} />
      <div className="cycle-grid" style={{ marginTop: 14 }}>
        {slots.map((inst, i) => {
          if (!inst) return <div key={i} className="slot-card empty">Empty</div>;
          const ev = inst.status === 'pending' ? evaluateInstance(inst, ctx, undefined, { month: cycle.month }) : null;
          const held = holdsAward(inst);
          const pct = held ? 100 : ev ? Math.round(instanceFraction(ev, inst.snapshot.logic) * 100) : 0;
          return (
            <button key={inst.id} className={`slot-card ${held ? 'earned' : inst.status}`} onClick={() => setOpen(inst)} aria-label={`${inst.snapshot.name}: ${held ? 'earned' : inst.awardState === 'reversed' ? 'award reversed' : `${pct}%`}`}>
              <BadgeImage imageId={inst.snapshot.imageId} icon={inst.snapshot.icon} muted={!held} />
              <span className="slot-name">{inst.snapshot.name}</span>
              <span className="slot-meta">{held ? '✓ Earned' : inst.awardState === 'reversed' ? 'Reversed' : inst.status === 'void' ? 'Not earned' : `${pct}%`}</span>
            </button>
          );
        })}
      </div>
      {open && <InstanceDetail instance={open} onClose={() => setOpen(null)} />}
      {element}
    </Card>
  );
}

function instanceBadge(inst: AchievementInstance, cycle?: AchievementCycle) {
  if (inst.status === 'earned') {
    if (inst.awardState === 'reversed') return <Badge tone="warn">Award reversed</Badge>;
    return <Badge tone="good">Earned {inst.earnedAt ? fmtDate(inst.earnedAt.slice(0, 10)) : ''}{inst.awardState === 'reinstated' ? ' · reinstated' : ''}{inst.alreadyPaid ? ' · already paid this month' : ''}</Badge>;
  }
  if (inst.status === 'void') return <Badge>{cycle?.status === 'incomplete' ? 'Not earned (month ended)' : 'Not earned (cycle reset)'}</Badge>;
  if (inst.status === 'replaced') return <Badge>Replaced</Badge>;
  return <Badge tone="accent">In progress</Badge>;
}

function InstanceDetail({ instance, onClose }: { instance: AchievementInstance; onClose: () => void }) {
  const { data } = useApp();
  const ctx = useEvalContext();
  const inst = data.achievementInstances.find((i) => i.id === instance.id) ?? instance;
  const cycle = data.achievementCycles.find((c) => c.id === inst.cycleId);
  const ev: InstanceEvaluation = evaluateInstance(inst, ctx, undefined, { month: cycle?.month });
  const [replacing, setReplacing] = useState(false);
  const canAct = cycle?.status === 'active' && inst.status === 'pending';
  const s = inst.snapshot;
  return (
    <Modal open onClose={onClose} title={s.name} footer={<>
      {canAct && <Button onClick={() => setReplacing(true)}>Replace…</Button>}
      <div className="spacer" /><Button onClick={onClose}>Close</Button>
    </>}>
      <div className="row" style={{ alignItems: 'flex-start', gap: 16 }}>
        <BadgeImage imageId={s.imageId} icon={s.icon} muted={!holdsAward(inst)} size="lg" />
        <div className="grow">
          {s.description && <p className="small">{s.description}</p>}
          <p className="small">{instanceBadge(inst, cycle)}</p>
          <p className="muted small">Reward: {s.reward > 0 ? `${s.reward} points` : 'none'}{cycle ? ` · ${cycleLabel(cycle, data.settings.locale)}` : ''}</p>
        </div>
      </div>
      <h4>{s.criteria.length > 1 ? (s.logic === 'any' ? 'Any one of these' : 'All of these') : 'Criterion'}</h4>
      <div className="list">
        {ev.criteria.map((r) => {
          const names = linkNames(r.criterion, data);
          return (
            <div key={r.criterion.id} className="list-item wrap">
              <div className="grow">
                <strong>{criterionText(r.criterion)}</strong>
                <div className="muted small">{r.summary}{inst.reuse?.[r.criterion.id] === 'require_new' ? ' · new completions only' : ''}</div>
                {names.length > 0 && <div className="tiny muted">{names.join(' · ')}</div>}
                {r.evidence && r.evidence.length > 1 && <div className="tiny muted">{r.evidence.map((e) => `${e.name}: ${formatAmount(e.value)}`).join(' · ')}</div>}
                {r.total > 1 && inst.status === 'pending' && <Progress value={(r.done / r.total) * 100} label={r.summary} />}
              </div>
              {r.criterion.kind === 'manual' && canAct && (
                <Toggle checked={r.met} onChange={(v) => attempt(() => ach.confirmManual(inst.id, r.criterion.id, v), v ? 'Confirmed' : undefined)} label="Done" />
              )}
              {r.met && r.criterion.kind !== 'manual' && <Badge tone="good">✓</Badge>}
            </div>
          );
        })}
      </div>
      {s.criteria.some((c) => c.kind === 'habits') && cycle?.month && <p className="muted tiny">Habit entries dated {fmtDate(monthBounds(cycle.month).start)} – {fmtDate(monthBounds(cycle.month).end)} count, including ones logged before the cycle was activated.</p>}
      {s.criteria.some((c) => c.kind === 'points') && inst.activatedAt && <p className="muted tiny">Points count from {new Date(inst.activatedAt).toLocaleString()}. Spending points never reduces this progress.</p>}
      {replacing && cycle && (
        <DefinitionPicker title={`Replace ${s.name}`} cycleId={cycle.id} hint="The new achievement starts fresh in this slot. This one is kept in the cycle's record as replaced."
          onClose={() => setReplacing(false)} onPick={async (id) => { if (await attempt(() => ach.replaceInstance(inst.id, id), 'Achievement replaced')) { setReplacing(false); onClose(); } }} />
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Review: earned awards whose evidence changed (never automatic)
// ---------------------------------------------------------------------------

function ReviewPanel() {
  const { data } = useApp();
  const ctx = useEvalContext();
  const items = useMemo(() => ach.reviewItems(data, ctx), [data, ctx]);
  const [open, setOpen] = useState<ach.ReviewItem | null>(null);
  if (!items.length) return null;
  return (
    <Card title="Needs review" symbol="⚖" subtitle="Evidence changed after these were earned. Nothing changes unless you choose.">
      <div className="list">
        {items.map((it) => (
          <div key={it.instance.id} className="list-item wrap">
            <BadgeImage imageId={it.instance.snapshot.imageId} icon={it.instance.snapshot.icon} size="sm" />
            <div className="grow">
              <strong>{it.instance.snapshot.name}</strong>
              <div className="muted small">{it.kind === 'no_longer_qualifies' ? 'No longer meets its criteria.' : 'Meets its criteria again after its award was reversed.'} {cycleLabel(it.cycle, data.settings.locale)}</div>
            </div>
            <Button small onClick={() => setOpen(it)}>Review</Button>
          </div>
        ))}
      </div>
      {open && <ReviewDialog item={open} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function ReviewDialog({ item, onClose }: { item: ach.ReviewItem; onClose: () => void }) {
  const { data, today } = useApp();
  const [includeBonus, setIncludeBonus] = useState(false);
  const [needsNegative, setNeedsNegative] = useState(false);
  const p = pointBalances(data.ledger);
  const inst = item.instance;
  const amount = item.kind === 'no_longer_qualifies' ? item.points + (includeBonus ? item.bonus : 0) : item.points;
  const after = item.kind === 'no_longer_qualifies' ? p.available - amount : p.available + amount;
  const reverse = async () => {
    try {
      await ach.reverseAward(inst.id, { includeBonus, allowNegative: needsNegative }, today);
      onClose();
    } catch (e: any) {
      if (/negative/.test(e?.message ?? '')) setNeedsNegative(true);
      else await attempt(() => Promise.reject(e));
    }
  };
  return (
    <Modal open onClose={onClose} title={inst.snapshot.name} footer={<>
      <Button onClick={() => attempt(() => ach.keepAward(inst.id, item.signature), 'Kept as it is').then((ok) => ok && onClose())}>Keep as it is</Button>
      <div className="spacer" />
      {item.kind === 'no_longer_qualifies'
        ? <Button variant="danger" onClick={reverse}>{needsNegative ? 'Reverse anyway' : 'Reverse award'}</Button>
        : <Button variant="primary" onClick={() => attempt(() => ach.reinstateAward(inst.id, today), 'Award reinstated').then((ok) => ok && onClose())}>Reinstate award</Button>}
    </>}>
      <div className="stack">
        <p className="small">{item.kind === 'no_longer_qualifies'
          ? 'This achievement no longer meets its criteria (for example, a habit entry was corrected). You can keep the award, or record a correction that reverses it. The original award stays in your ledger, linked to the correction.'
          : 'This achievement meets its criteria again. Reinstating records a correction linked to the original award; it is never paid as a new award.'}</p>
        {item.kind === 'no_longer_qualifies' && item.bonus > 0 && (
          <Toggle checked={includeBonus} onChange={setIncludeBonus} label={`Also reverse the ${item.bonus}-point cycle bonus (the cycle stays completed)`} />
        )}
        <div className="card-inset">
          <div className="row-between"><span>{item.kind === 'no_longer_qualifies' ? 'Points deducted' : 'Points restored'}</span><strong className="num">{amount}</strong></div>
          <div className="row-between"><span>Available points</span><span className="num">{p.available} → <strong>{after}</strong></span></div>
          <div className="row-between"><span>Reserved for rewards</span><span className="num">{p.reserved} (unchanged)</span></div>
          {amount === 0 && <p className="muted tiny">No points were paid for this award{inst.alreadyPaid ? ' (it was already paid earlier this month)' : ''}; only its status changes.</p>}
        </div>
        {needsNegative && <Callout tone="warn" title="Available points would go below zero">Redemptions pause until the balance is positive again. Choose "Reverse anyway" to record it.</Callout>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Draft builder (exactly ten to activate)
// ---------------------------------------------------------------------------

function DraftBuilder({ cycle, onLibrary }: { cycle: AchievementCycle; onLibrary: () => void }) {
  const { data, today } = useApp();
  const ctx = useEvalContext();
  const { ask, element } = useConfirm();
  const [name, setName] = useState(cycle.name ?? '');
  const [bonus, setBonus] = useState<number | undefined>(cycle.bonus);
  const [picking, setPicking] = useState<number | null>(null);
  useEffect(() => { setName(cycle.name ?? ''); setBonus(cycle.bonus); }, [cycle.id]);
  const slots = slotInstances(cycle.id, data.achievementInstances);
  const filled = slots.filter(Boolean).length;
  const defs = data.achievementDefinitions.filter((d) => !d.archived);
  const now = useMemo(() => new Date().toISOString(), [data]);
  const preview = slots.map((i) => (i ? evaluateInstance(i, ctx, now, { month: cycle.month }) : null));
  const immediate = slots.filter((i, k) => i && preview[k]?.met).length;
  const blocker = ach.activationBlocker(cycle, data.achievementCycles, filled, today);
  const locale = data.settings.locale;
  const months = monthOptions(today, locale);
  return (
    <Card title={`Draft: ${cycleLabel(cycle, locale)}`} subtitle={`${filled} of 10 slots filled`}
      actions={<Button small onClick={async () => { if (await ask('Discard this draft?', 'Only the draft is removed. Achievement definitions stay in the library.', 'Discard', true)) await attempt(() => ach.discardDraft(cycle.id), 'Draft discarded'); }}>Discard draft</Button>}>
      <div className="form-grid">
        <Field label="Month" hint={cycle.month ? 'You activate it yourself, during this month.' : 'Choose the calendar month this cycle is for.'}>
          <Select value={cycle.month ?? ''} onChange={(m) => m && attempt(() => ach.updateDraft(cycle.id, { month: m }))}
            options={[...(cycle.month ? [] : [{ value: '', label: 'Choose month…' }]), ...(cycle.month && !months.some((o) => o.value === cycle.month) ? [{ value: cycle.month, label: monthLabel(cycle.month, locale) }] : []), ...months]} ariaLabel="Cycle month" />
        </Field>
        <Field label="Cycle name (optional)"><TextInput value={name} onChange={setName} onBlur={() => attempt(() => ach.updateDraft(cycle.id, { name }))} placeholder={cycle.month ? '' : `Cycle ${cycle.sequence}`} /></Field>
        <Field label="Completion bonus" hint="Awarded once when all ten are earned (at most once per month)."><NumberInput value={bonus} min={0} onChange={(v) => { setBonus(v); if (v !== undefined) attempt(() => ach.updateDraft(cycle.id, { bonus: v })); }} ariaLabel="Cycle bonus" /></Field>
      </div>
      {!defs.length && <Callout tone="info">Your library is empty. <Button small onClick={onLibrary}>Create achievements</Button></Callout>}
      <div className="draft-slots">
        {slots.map((inst, k) => (
          <div key={k} className="draft-slot">
            <div className="row" style={{ gap: 10 }}>
              <span className="slot-n">{k + 1}</span>
              {inst && <BadgeImage imageId={inst.snapshot.imageId} icon={inst.snapshot.icon} size="sm" />}
              <div className="grow">{inst ? <strong className="small">{inst.snapshot.name}</strong> : <span className="muted small">Empty slot</span>}</div>
              <Button small onClick={() => setPicking(k)}>{inst ? 'Change' : 'Choose'}</Button>
              {inst && <button className="icon-btn" aria-label={`Clear slot ${k + 1}`} onClick={() => attempt(() => ach.setDraftSlot(cycle.id, k, null))}>✕</button>}
            </div>
            {inst && preview[k] && <ReuseChoices inst={inst} ev={preview[k]!} />}
            {inst && preview[k]?.met && <div className="tiny" style={{ color: 'var(--success)' }}>Would be earned immediately on activation.</div>}
          </div>
        ))}
      </div>
      {filled === 10 && <p className="small">{immediate ? `${plural(immediate, 'achievement')} would qualify immediately when activated.` : 'No achievement would qualify immediately.'}</p>}
      <div className="row" style={{ marginTop: 10 }}>
        <Button variant="primary" disabled={!!blocker} onClick={async () => {
          if (await ask('Activate this cycle?', `Progress starts now for all ten.${immediate ? ` ${immediate} will be earned immediately.` : ''} At the end of ${cycle.month ? monthLabel(cycle.month, locale) : 'the month'}, anything unfinished closes without a bonus or penalty.`, 'Activate')) await attempt(() => ach.activateCycle(cycle.id, today), 'Cycle activated');
        }}>Activate cycle</Button>
        {blocker && <span className="muted small">{blocker}</span>}
      </div>
      {picking !== null && (
        <DefinitionPicker title={`Slot ${picking + 1}`} cycleId={cycle.id} currentId={slots[picking]?.definitionId}
          onClose={() => setPicking(null)} onPick={async (id) => { if (await attempt(() => ach.setDraftSlot(cycle.id, picking, id))) setPicking(null); }} />
      )}
      {element}
    </Card>
  );
}

/**
 * For criteria whose linked records are already complete: count them, require
 * new completions, or replace the links for this cycle only.
 */
function ReuseChoices({ inst, ev }: { inst: AchievementInstance; ev: InstanceEvaluation }) {
  const [linking, setLinking] = useState<AchievementCriterion | null>(null);
  const [ids, setIds] = useState<string[]>([]);
  const prior = ev.criteria.filter((r) => r.priorCompleted > 0);
  if (!prior.length) return null;
  const idsOf = (c: AchievementCriterion) => c.projectIds ?? c.milestoneIds ?? c.goalIds ?? [];
  return (
    <div className="reuse">
      {prior.map((r) => (
        <div key={r.criterion.id} className="tiny">
          <span className="muted">{criterionText(r.criterion)}: {r.priorCompleted} already complete. </span>
          <Select ariaLabel="Already completed records" value={inst.reuse?.[r.criterion.id] ?? 'count_prior'}
            onChange={(v) => {
              if (v === 'replace') { setIds(idsOf(r.criterion)); setLinking(r.criterion); return; }
              attempt(() => ach.setReuseMode(inst.id, r.criterion.id, v as 'count_prior' | 'require_new'));
            }}
            options={[{ value: 'count_prior', label: 'Count earlier completions' }, { value: 'require_new', label: 'Require new completions' }, { value: 'replace', label: 'Link different records…' }]} />
        </div>
      ))}
      {linking && (
        <Modal open onClose={() => setLinking(null)} title={`Links for ${inst.snapshot.name}`} footer={<>
          <div className="spacer" /><Button onClick={() => setLinking(null)}>Cancel</Button>
          <Button variant="primary" onClick={async () => { if (await attempt(() => ach.setInstanceLinks(inst.id, linking.id, ids), 'Links updated for this cycle')) setLinking(null); }}>Save</Button>
        </>}>
          <p className="small muted">Applies to this cycle only. The library achievement is unchanged.</p>
          <CriterionConfig c={{ ...linking, projectIds: linking.kind === 'projects' ? ids : undefined, milestoneIds: linking.kind === 'milestones' ? ids : undefined, goalIds: linking.kind === 'goals' ? ids : undefined }}
            onChange={(c) => setIds(idsOf(c))} />
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Celebration (shown once per completed cycle; never starts a new cycle)
// ---------------------------------------------------------------------------

export function CycleCelebration() {
  const { data, go, today } = useApp();
  const cycle = data.achievementCycles.find((c) => c.status === 'completed' && !c.celebrated);
  if (!cycle) return null;
  const slots = slotInstances(cycle.id, data.achievementInstances);
  const points = slots.reduce((s, i) => s + (i && holdsAward(i) && !i.alreadyPaid ? i.snapshot.reward : 0), 0);
  const bonus = cycle.bonusEventId ? cycle.bonus : 0;
  const next = cycle.month ? addMonthsToKey(cycle.month, 1) : addMonthsToKey(monthOf(today), 1);
  const close = async (choice?: 'same' | 'new' | 'mix') => {
    await attempt(async () => {
      await ach.markCelebrated(cycle.id);
      if (!choice) return;
      if (data.achievementCycles.some((c) => c.status === 'draft')) throw new Error('A draft cycle already exists; open it under Active Cycle.');
      await ach.createDraftCycle(choice === 'new' ? [] : slots.map((i) => i?.definitionId), undefined, next);
      sessionStorage.setItem(SECTION_KEY, 'active');
      go('quests', 'achievements');
    });
  };
  return (
    <Modal open onClose={() => close()} title={`${cycleLabel(cycle, data.settings.locale)} complete`}>
      <div className="celebrate">
        <div className="celebrate-badges">{slots.map((i, k) => i ? <BadgeImage key={k} imageId={i.snapshot.imageId} icon={i.snapshot.icon} size="sm" /> : null)}</div>
        <p>All ten achievements earned. {bonus > 0 ? `The ${bonus}-point cycle bonus has been added to your ledger.` : ''}</p>
        <p className="muted small">{points} points from individual achievements · {bonus} bonus · {points + bonus} total</p>
        {cycle.month && <p className="muted small">The next cycle can start on {fmtDate(`${next}-01`)}.</p>}
      </div>
      <h4>Prepare {monthLabel(next, data.settings.locale)}?</h4>
      <div className="stack" style={{ gap: 8 }}>
        <Button onClick={() => close('same')}>Draft next month with the same ten</Button>
        <Button onClick={() => close('mix')}>Draft with the same ten, then swap some</Button>
        <Button onClick={() => close('new')}>Draft next month with ten new achievements</Button>
        <Button variant="ghost" onClick={() => close()}>Not now</Button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Library filters (shared by the library and the cycle picker)
// ---------------------------------------------------------------------------

type ElementFilter = 'all' | Element | 'unclassified';
type SortKey = 'name' | 'recent' | 'created';
interface Filters { element: ElementFilter; categoryId: string; kind: '' | AchievementKind; favorites: boolean; archived: boolean; showEarnedOneTime: boolean; search: string; sort: SortKey }
const DEFAULT_FILTERS: Filters = { element: 'all', categoryId: '', kind: '', favorites: false, archived: false, showEarnedOneTime: false, search: '', sort: 'name' };
const ELEMENT_SHORT: Record<Element, string> = { fire: 'Fire', water: 'Water', air: 'Air', earth: 'Earth' };

function applyFilters(defs: AchievementDefinition[], f: Filters, instances: AchievementInstance[]) {
  const q = f.search.trim().toLowerCase();
  const out = defs.filter((d) => {
    if (f.archived ? !d.archived : d.archived) return false;
    if (f.element === 'unclassified' ? !!d.element : f.element !== 'all' && d.element !== f.element) return false;
    if (f.categoryId && d.categoryId !== f.categoryId) return false;
    if (f.kind && d.kind !== f.kind) return false;
    if (f.favorites && !d.favorite) return false;
    if (!f.showEarnedOneTime && !f.archived && d.kind === 'one_time' && instances.some((i) => i.definitionId === d.id && holdsAward(i))) return false;
    if (q && !(`${d.name} ${d.description ?? ''}`.toLowerCase().includes(q))) return false;
    return true;
  });
  const by: Record<SortKey, (a: AchievementDefinition, b: AchievementDefinition) => number> = {
    name: (a, b) => a.name.localeCompare(b.name),
    recent: (a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.name.localeCompare(b.name),
    created: (a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.name.localeCompare(b.name),
  };
  return out.sort(by[f.sort]);
}

function FilterBar({ f, setF, defs, compact }: { f: Filters; setF: (f: Filters) => void; defs: AchievementDefinition[]; compact?: boolean }) {
  const { data } = useApp();
  const live = defs.filter((d) => (f.archived ? d.archived : !d.archived));
  const count = (e: ElementFilter) => live.filter((d) => (e === 'all' ? true : e === 'unclassified' ? !d.element : d.element === e)).length;
  const cats = f.element !== 'all' && f.element !== 'unclassified' ? data.achievementCategories.filter((c) => c.element === f.element).sort((a, b) => a.order - b.order) : [];
  return (
    <div className="stack" style={{ gap: 8 }}>
      <TextInput value={f.search} onChange={(v) => setF({ ...f, search: v })} placeholder="Search achievements" aria-label="Search achievements" type="search" />
      <div className="chips filter-bar" role="group" aria-label="Collections">
        {(['all', ...ELEMENTS, 'unclassified'] as ElementFilter[]).map((e) => (
          <button key={e} className={`chip ${e !== 'all' && e !== 'unclassified' ? `el-chip el-${e}` : ''} ${f.element === e ? 'active' : ''}`} aria-pressed={f.element === e}
            onClick={() => setF({ ...f, element: e, categoryId: '' })}>
            {e === 'all' ? 'All' : e === 'unclassified' ? 'Unclassified' : ELEMENT_SHORT[e]}<span className="chip-n">{count(e)}</span>
          </button>
        ))}
      </div>
      {cats.length > 0 && (
        <div className="chips filter-bar sub" role="group" aria-label="Subcategories">
          <button className={`chip ${!f.categoryId ? 'active' : ''}`} onClick={() => setF({ ...f, categoryId: '' })}>All {ELEMENT_SHORT[f.element as Element]}</button>
          {cats.map((c) => <button key={c.id} className={`chip ${f.categoryId === c.id ? 'active' : ''}`} onClick={() => setF({ ...f, categoryId: c.id })}>{c.name}</button>)}
        </div>
      )}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 140 }}><Select<'' | AchievementKind> ariaLabel="Type" value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: '', label: 'Any type' }, { value: 'recurring', label: 'Recurring' }, { value: 'special', label: 'Special' }, { value: 'one_time', label: 'One-time' }]} /></div>
        <div style={{ minWidth: 150 }}><Select<SortKey> ariaLabel="Sort" value={f.sort} onChange={(v) => setF({ ...f, sort: v })} options={[{ value: 'name', label: 'Sort: name' }, { value: 'recent', label: 'Sort: recently used' }, { value: 'created', label: 'Sort: date created' }]} /></div>
        <button className={`chip ${f.favorites ? 'active' : ''}`} aria-pressed={f.favorites} onClick={() => setF({ ...f, favorites: !f.favorites })}>★ Favorites</button>
        {!compact && <button className={`chip ${f.archived ? 'active' : ''}`} aria-pressed={f.archived} onClick={() => setF({ ...f, archived: !f.archived })}>Archived</button>}
        <button className={`chip ${f.showEarnedOneTime ? 'active' : ''}`} aria-pressed={f.showEarnedOneTime} onClick={() => setF({ ...f, showEarnedOneTime: !f.showEarnedOneTime })}>Earned one-time</button>
      </div>
    </div>
  );
}

const elementLine = (d: AchievementDefinition, cats: AchievementCategory[]) => {
  if (!d.element) return 'Unclassified';
  const cat = cats.find((c) => c.id === d.categoryId);
  return `${ELEMENT_SHORT[d.element]}${cat ? ` · ${cat.name}` : ''}`;
};

/** The cycle picker: library filters plus eligibility. Ineligible achievements are shown with the reason, not offered. */
function DefinitionPicker({ title, cycleId, currentId, hint, onPick, onClose }: { title: string; cycleId: string; currentId?: string; hint?: string; onPick: (id: string) => void; onClose: () => void }) {
  const { data } = useApp();
  const [f, setF] = useState<Filters>(DEFAULT_FILTERS);
  const defs = applyFilters(data.achievementDefinitions, f, data.achievementInstances);
  return (
    <Modal open wide onClose={onClose} title={title} footer={<><div className="spacer" /><Button onClick={onClose}>Cancel</Button></>}>
      {hint && <p className="small muted">{hint}</p>}
      <FilterBar f={f} setF={setF} defs={data.achievementDefinitions} compact />
      <div className="list" style={{ marginTop: 10 }}>
        {defs.length ? defs.map((d) => {
          const el = d.id === currentId ? 'ok' : ach.eligibility(d, data.achievementInstances, cycleId);
          return (
            <div key={d.id} className={`list-item wrap ${d.element ? `el-${d.element}` : ''}`}>
              <BadgeImage imageId={d.imageId} icon={d.icon} size="sm" />
              <div className="grow">
                <strong>{d.favorite ? '★ ' : ''}{d.name}</strong>
                <div className="tiny muted">{elementLine(d, data.achievementCategories)}{d.kind ? ` · ${KIND_LABEL[d.kind]}` : ''} · {d.reward > 0 ? `${d.reward} pts` : 'no points'}</div>
                <div className="tiny muted">{criteriaSummary(d)}</div>
              </div>
              {el === 'ok'
                ? <Button small variant={d.id === currentId ? 'ghost' : 'primary'} disabled={d.id === currentId} onClick={() => onPick(d.id)}>{d.id === currentId ? 'Chosen' : 'Choose'}</Button>
                : <Badge>{ach.ELIGIBILITY_LABEL[el]}</Badge>}
            </div>
          );
        }) : <Empty>No achievements match.</Empty>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

function Library() {
  const { data } = useApp();
  const { ask, element } = useConfirm();
  const [editing, setEditing] = useState<AchievementDefinition | null>(null);
  const [detail, setDetail] = useState<AchievementDefinition | null>(null);
  const [cats, setCats] = useState<Element | null>(null);
  const [f, setF] = useState<Filters>(DEFAULT_FILTERS);
  const defs = applyFilters(data.achievementDefinitions, f, data.achievementInstances);
  const unclassified = data.achievementDefinitions.filter((d) => !d.element && !d.archived).length;
  const fresh = () => {
    const d = ach.newDefinition();
    if (f.element !== 'all' && f.element !== 'unclassified') { d.element = f.element; d.categoryId = f.categoryId || undefined; }
    return d;
  };
  return (
    <div className="stack">
      <div className="row-between">
        <span className="muted small">{data.achievementDefinitions.filter((d) => !d.archived).length} achievements{unclassified ? ` · ${unclassified} unclassified` : ''}</span>
        <div className="row">
          {f.element !== 'all' && f.element !== 'unclassified' && <Button small onClick={() => setCats(f.element as Element)}>Subcategories</Button>}
          <Button variant="primary" onClick={() => setEditing(fresh())}>New achievement</Button>
        </div>
      </div>
      <FilterBar f={f} setF={setF} defs={data.achievementDefinitions} />
      {defs.length ? <div className="lib-grid">{defs.map((d) => {
        const count = ach.earnedRecords(d.id, data.achievementInstances).length;
        return (
          <Card key={d.id} className={`lib-card ${d.element ? `el-${d.element} accent-left` : ''}`}>
            <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
              <button className="badge-btn" onClick={() => setDetail(d)} aria-label={`${d.name} details`}><BadgeImage imageId={d.imageId} icon={d.icon} muted={count === 0} /></button>
              <div className="grow">
                <strong>{d.name}</strong> {d.archived && <Badge>Archived</Badge>}
                <div className="tiny muted">{elementLine(d, data.achievementCategories)}{d.kind ? ` · ${KIND_LABEL[d.kind]}` : ''}{count ? ` · earned ${count}×` : ''}</div>
                <div className="muted small">{criteriaSummary(d)}</div>
                <div className="tiny muted">Reward: {d.reward > 0 ? `${d.reward} pts` : 'none'}{d.legacyAchievementId ? ' · from v1.0' : ''}</div>
              </div>
              <button className="icon-btn" aria-pressed={!!d.favorite} aria-label={d.favorite ? 'Remove from favorites' : 'Add to favorites'} onClick={() => attempt(() => ach.setFavorite(d.id, !d.favorite))}>{d.favorite ? '★' : '☆'}</button>
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <Button small onClick={() => setEditing(d)}>Edit</Button>
              <Button small onClick={() => setDetail(d)}>Details</Button>
              <Button small onClick={() => attempt(() => ach.duplicateDefinition(d.id), 'Duplicated')}>Duplicate</Button>
              {!d.archived && ach.eligibility(d, data.achievementInstances) === 'ok' && <Button small onClick={() => attempt(() => ach.addToDraft(d.id), 'Added to the draft cycle')}>Add to draft</Button>}
              {d.archived
                ? <Button small onClick={() => attempt(() => ach.restoreDefinition(d.id), 'Unarchived')}>Unarchive</Button>
                : <Button small onClick={() => attempt(() => ach.setArchived(d.id, true), 'Archived')}>Archive</Button>}
              {!data.achievementInstances.some((i) => i.definitionId === d.id) && <Button small variant="danger" onClick={async () => { if (await ask('Delete from library?', 'It has never been used in a cycle, so it is deleted.', 'Delete', true)) await attempt(() => ach.removeDefinition(d.id)); }}>Delete</Button>}
            </div>
          </Card>
        );
      })}</div> : <Card><Empty action={!f.archived ? <Button variant="primary" onClick={() => setEditing(fresh())}>Create an achievement</Button> : undefined}>{data.achievementDefinitions.length ? 'No achievements match these filters.' : 'No achievements in your library yet.'}</Empty></Card>}
      {editing && <DefinitionEditor def={editing} onClose={() => setEditing(null)} />}
      {detail && <BadgeDetail def={data.achievementDefinitions.find((d) => d.id === detail.id) ?? detail} onClose={() => setDetail(null)} onEdit={() => { setEditing(detail); setDetail(null); }} />}
      {cats && <CategoryManager element={cats} onClose={() => setCats(null)} />}
      {element}
    </div>
  );
}

/** Badge detail: earned count and dated history, by year and month. */
function BadgeDetail({ def, onClose, onEdit }: { def: AchievementDefinition; onClose: () => void; onEdit: () => void }) {
  const { data } = useApp();
  const records = ach.earnedRecords(def.id, data.achievementInstances);
  const reversed = data.achievementInstances.filter((i) => i.definitionId === def.id && i.status === 'earned' && i.awardState === 'reversed');
  const groups = new Map<string, AchievementInstance[]>();
  for (const r of records) {
    const c = data.achievementCycles.find((x) => x.id === r.cycleId);
    const key = c?.month ?? (r.earnedAt ?? '').slice(0, 7);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const years = [...new Set([...groups.keys()].map((k) => k.slice(0, 4)))].sort().reverse();
  return (
    <Modal open onClose={onClose} title={def.name} footer={<><Button onClick={onEdit}>Edit</Button><div className="spacer" /><Button onClick={onClose}>Close</Button></>}>
      <div className="row" style={{ gap: 16, alignItems: 'flex-start' }}>
        <BadgeImage imageId={def.imageId} icon={def.icon} muted={!records.length} size="lg" />
        <div className="grow">
          {def.description && <p className="small">{def.description}</p>}
          <p className="small"><strong>Earned {records.length}×</strong>{reversed.length ? <span className="muted"> · {reversed.length} reversed</span> : null}</p>
          <p className="tiny muted">{elementLine(def, data.achievementCategories)}{def.kind ? ` · ${KIND_LABEL[def.kind]}` : ''} · {def.reward > 0 ? `${def.reward} pts` : 'no points'}</p>
          <p className="tiny muted">{criteriaSummary(def)}</p>
        </div>
      </div>
      <h4>History</h4>
      {records.length ? years.map((y) => (
        <div key={y} style={{ marginBottom: 10 }}>
          <strong>{y}</strong>
          <ul className="plain-list">
            {[...groups.entries()].filter(([k]) => k.startsWith(y)).sort(([a], [b]) => b.localeCompare(a)).map(([k, list]) => list.map((r) => (
              <li key={r.id} className="row-between small">
                <span>{k.length === 7 ? monthLabel(k, data.settings.locale) : ''}</span>
                <span className="muted">earned {r.earnedAt ? fmtDate(r.earnedAt.slice(0, 10)) : ''}{r.alreadyPaid ? ' · already paid that month' : r.snapshot.reward ? ` · ${r.snapshot.reward} pts` : ''}</span>
              </li>
            )))}
          </ul>
        </div>
      )) : <p className="muted small">Not earned yet.{def.legacyDate ? ` Recorded ${fmtDate(def.legacyDate)} before cycles.` : ''}</p>}
    </Modal>
  );
}

function CategoryManager({ element, onClose }: { element: Element; onClose: () => void }) {
  const { data } = useApp();
  const { ask, element: dialog } = useConfirm();
  const cats = data.achievementCategories.filter((c) => c.element === element).sort((a, b) => a.order - b.order);
  const [name, setName] = useState('');
  return (
    <Modal open onClose={onClose} title={`${ELEMENT_TITLE[element]} subcategories`} footer={<><div className="spacer" /><Button onClick={onClose}>Done</Button></>}>
      <p className="small muted">Optional groupings for achievements in this collection. Removing one keeps its achievements in {ELEMENT_SHORT[element]}.</p>
      <ul className="plain-list">
        {cats.map((c) => <CategoryRow key={c.id} c={c} onDelete={async () => { if (await ask(`Remove "${c.name}"?`, 'Its achievements stay in the collection without a subcategory.', 'Remove', true)) attempt(() => ach.deleteAchievementCategory(c.id)); }} />)}
      </ul>
      <div className="row" style={{ marginTop: 10 }}>
        <TextInput value={name} onChange={setName} placeholder="New subcategory" aria-label="New subcategory name" />
        <Button variant="primary" disabled={!name.trim()} onClick={async () => { if (await attempt(() => ach.saveAchievementCategory({ id: uid(), element, name, order: (cats.at(-1)?.order ?? 0) + 1 }))) setName(''); }}>Add</Button>
      </div>
      {dialog}
    </Modal>
  );
}

function CategoryRow({ c, onDelete }: { c: AchievementCategory; onDelete: () => void }) {
  const [name, setName] = useState(c.name);
  return (
    <li className="row">
      <TextInput value={name} onChange={setName} onBlur={() => name !== c.name && attempt(() => ach.saveAchievementCategory({ ...c, name }))} aria-label="Subcategory name" />
      <Button small variant="ghost" onClick={onDelete}>Remove</Button>
    </li>
  );
}

async function processBadge(file: File): Promise<{ dataUrl: string; mime: string }> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Choose a PNG, JPEG or WebP image.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read that image.')); i.src = url; });
    const max = 512;
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    // PNG and WebP keep transparency (stored as PNG for broad support); JPEG stays JPEG.
    const mime = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    return { dataUrl: c.toDataURL(mime, 0.85), mime };
  } finally { URL.revokeObjectURL(url); }
}

function DefinitionEditor({ def, onClose }: { def: AchievementDefinition; onClose: () => void }) {
  const { data } = useApp();
  const { ask, element } = useConfirm();
  const [d, setD] = useState<AchievementDefinition>(structuredClone(def));
  const [badge, setBadge] = useState<{ dataUrl: string; mime: string } | null>(null);
  const exists = data.achievementDefinitions.some((x) => x.id === def.id);
  const unearnedInUse = data.achievementInstances.filter((i) => i.definitionId === def.id && i.status === 'pending'
    && ['draft', 'active'].includes(data.achievementCycles.find((c) => c.id === i.cycleId)?.status ?? '')).length;
  const set = (p: Partial<AchievementDefinition>) => setD((x) => ({ ...x, ...p }));
  const setCrit = (i: number, c: AchievementCriterion) => set({ criteria: d.criteria.map((x, j) => (j === i ? c : x)) });
  const cats = d.element ? data.achievementCategories.filter((c) => c.element === d.element).sort((a, b) => a.order - b.order) : [];
  const save = async () => {
    let applyToUnearned = false;
    if (exists && unearnedInUse) {
      applyToUnearned = await ask('Apply to the current cycle?',
        `${plural(unearnedInUse, 'unearned achievement')} in your draft or active cycle use this. Apply the changes to ${unearnedInUse === 1 ? 'it' : 'them'} too? Earned achievements and past cycles are never changed. Choose Cancel to apply the changes to future cycles only.`,
        'Also update current cycle');
    }
    const ok = await attempt(async () => {
      let next = d;
      if (badge) next = { ...next, imageId: await ach.storeBadge(badge.dataUrl, badge.mime) };
      await ach.saveDefinition(next, applyToUnearned);
    }, 'Achievement saved');
    if (ok) onClose();
  };
  return (
    <Modal open wide onClose={onClose} title={exists ? `Edit ${def.name}` : 'New achievement'} footer={<>
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button>
    </>}>
      <div className="form-grid">
        <Field label="Name"><TextInput value={d.name} onChange={(v) => set({ name: v })} /></Field>
        <Field label="Badge image (PNG, JPEG or WebP)" hint="Transparent backgrounds are kept. Shown in full colour once earned.">
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={async (e) => { const f = e.target.files?.[0]; if (f) await attempt(async () => setBadge(await processBadge(f))); }} />
        </Field>
        <div className="full"><Field label="Description (optional)"><TextArea value={d.description} onChange={(v) => set({ description: v })} /></Field></div>
        <Field label="Collection" hint={!d.element ? 'Unclassified until you choose.' : undefined}>
          <Select<'' | Element> value={d.element ?? ''} onChange={(v) => set({ element: v || undefined, categoryId: undefined })}
            options={[{ value: '', label: 'Unclassified' }, ...ELEMENTS.map((e) => ({ value: e, label: ELEMENT_TITLE[e] }))]} />
        </Field>
        {d.element && (
          <Field label="Subcategory (optional)">
            <Select value={d.categoryId ?? ''} onChange={(v) => set({ categoryId: v || undefined })}
              options={[{ value: '', label: cats.length ? 'None' : 'None (add them under Subcategories)' }, ...cats.map((c) => ({ value: c.id, label: c.name }))]} />
          </Field>
        )}
        <Field label="Type" hint="One-time achievements are hidden once earned and never awarded again.">
          <Select<'' | AchievementKind> value={d.kind ?? ''} onChange={(v) => set({ kind: v || undefined })}
            options={[{ value: '', label: 'Not set' }, { value: 'recurring', label: 'Recurring' }, { value: 'special', label: 'Special' }, { value: 'one_time', label: 'One-time' }]} />
        </Field>
      </div>
      <div className="row" style={{ gap: 12 }}>
        {badge ? <div className="badge-img badge-md earned"><img src={badge.dataUrl} alt="" /></div> : <BadgeImage imageId={d.imageId} icon={d.icon} />}
        {(badge || d.imageId) && <Button small onClick={() => { setBadge(null); set({ imageId: undefined }); }}>Remove image</Button>}
      </div>
      <hr className="rule" />
      <div className="row-between"><h4>Criteria</h4>
        {d.criteria.length > 1 && <div style={{ width: 230 }}><Select ariaLabel="Criteria logic" value={d.logic} onChange={(v) => set({ logic: v as 'all' | 'any' })} options={[{ value: 'all', label: 'ALL criteria must be met' }, { value: 'any', label: 'ANY one criterion is enough' }]} /></div>}
      </div>
      <div className="stack">
        {d.criteria.map((c, i) => (
          <div key={c.id} className="card-inset">
            <div className="row-between">
              <div style={{ flex: 1, maxWidth: 280 }}><Select ariaLabel="Criterion type" value={c.kind} onChange={(k) => setCrit(i, k === 'habits' ? { id: c.id, kind: k, measure: 'sessions', combine: 'each', habitIds: [] } : { id: c.id, kind: k as CriterionKind })}
                options={(Object.keys(CRITERION_LABEL) as CriterionKind[]).map((k) => ({ value: k, label: CRITERION_LABEL[k] }))} /></div>
              {d.criteria.length > 1 && <button className="icon-btn" aria-label="Remove criterion" onClick={() => set({ criteria: d.criteria.filter((_, j) => j !== i) })}>✕</button>}
            </div>
            <CriterionConfig c={c} onChange={(x) => setCrit(i, x)} />
          </div>
        ))}
        <Button small onClick={() => set({ criteria: [...d.criteria, { id: uid(), kind: 'manual', label: '' }] })}>Add criterion</Button>
      </div>
      <hr className="rule" />
      <div className="form-grid">
        <div className="full"><Toggle checked={d.reward > 0} onChange={(v) => set({ reward: v ? Math.max(1, d.reward || 25) : 0 })} label="Award points when earned (at most once per month)" /></div>
        {d.reward > 0 && <Field label="Reward points"><NumberInput value={d.reward} min={1} onChange={(v) => set({ reward: v ?? 0 })} ariaLabel="Reward points" /></Field>}
      </div>
      {exists && unearnedInUse > 0 && <Callout tone="info">Used by {plural(unearnedInUse, 'unearned achievement')} in a draft or active cycle. You'll choose whether the changes apply there too.</Callout>}
      {element}
    </Modal>
  );
}

function MultiPick({ options, value, onChange, empty }: { options: { value: string; label: string; hint?: string }[]; value: string[]; onChange: (v: string[]) => void; empty: string }) {
  if (!options.length) return <p className="muted small">{empty}</p>;
  return (
    <div className="multi-pick">
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <label key={o.value} className={`pick ${on ? 'on' : ''}`}>
            <input type="checkbox" checked={on} onChange={() => onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value])} />
            <span>{o.label}{o.hint && <span className="muted tiny"> · {o.hint}</span>}</span>
          </label>
        );
      })}
    </div>
  );
}

function HabitCriterionConfig({ c, onChange }: { c: AchievementCriterion; onChange: (c: AchievementCriterion) => void }) {
  const { data } = useApp();
  const ids = c.habitIds ?? [];
  const habits = data.habits.filter((h) => h.status !== 'archived' || ids.includes(h.id));
  const linked = ids.map((id) => data.habits.find((h) => h.id === id)).filter((h): h is NonNullable<typeof h> => !!h);
  const units = [...new Set(linked.map((h) => h.unit?.trim()).filter(Boolean))];
  const measure = c.measure ?? 'sessions';
  const pickHabits = (v: string[]) => {
    const lk = v.map((id) => data.habits.find((h) => h.id === id));
    onChange({ ...c, habitIds: v, unit: measure === 'quantity' ? lk[0]?.unit : c.unit });
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <MultiPick empty="No habits yet. Create them in the Habit Tracker." value={ids} onChange={pickHabits}
        options={habits.map((h) => ({ value: h.id, label: h.name, hint: h.mode === 'numeric' ? h.unit : 'checkbox' }))} />
      <div className="form-grid">
        <Field label="Count">
          <Select<HabitMeasure> value={measure} onChange={(m) => onChange({ ...c, measure: m, unit: m === 'quantity' ? linked[0]?.unit : undefined, perWeek: m === 'weekly' ? c.perWeek ?? 1 : undefined })}
            options={(Object.keys(HABIT_MEASURE_LABEL) as HabitMeasure[]).map((m) => ({ value: m, label: HABIT_MEASURE_LABEL[m] }))} />
        </Field>
        <Field label={measure === 'quantity' ? `Target amount${units.length === 1 ? ` (${units[0]})` : ''}` : measure === 'weekly' ? 'Number of weeks' : measure === 'consecutive' ? 'Days in a row' : measure === 'dates' ? 'Completed dates' : 'Sessions'}>
          <input className="input num" inputMode={measure === 'quantity' ? 'decimal' : 'numeric'} aria-label="Target" value={c.target ?? ''} onChange={(e) => onChange({ ...c, target: e.target.value ? Number(e.target.value.replace(',', '.')) : undefined })} />
        </Field>
        {measure === 'weekly' && (
          <Field label="Sessions needed each week"><NumberInput value={c.perWeek} min={1} onChange={(v) => onChange({ ...c, perWeek: v })} ariaLabel="Sessions per week" /></Field>
        )}
        {ids.length > 1 && (
          <Field label="With several habits">
            <Select<HabitCombine> value={c.combine ?? 'each'} onChange={(v) => onChange({ ...c, combine: v })}
              options={[{ value: 'each', label: 'Each habit must reach the target' }, { value: 'combined', label: 'Combine their activity' }]} />
          </Field>
        )}
      </div>
      {measure === 'quantity' && units.length > 1 && <Callout tone="warn">The chosen habits use different units ({units.join(', ')}). Choose habits with the same unit, or count sessions or dates.</Callout>}
      <p className="muted tiny">Counts entries dated in the cycle's calendar month, including ones logged before the cycle was activated. Weeks run {(data.settings.weekStartsOn ?? DEFAULT_WEEK_START) === 1 ? 'Monday–Sunday' : 'Sunday–Saturday'}; a week that crosses into another month counts only its days in this month.</p>
    </div>
  );
}

function CriterionConfig({ c, onChange }: { c: AchievementCriterion; onChange: (c: AchievementCriterion) => void }) {
  const { data } = useApp();
  switch (c.kind) {
    case 'projects':
      return <MultiPick empty="No projects yet." value={c.projectIds ?? []} onChange={(v) => onChange({ ...c, projectIds: v })}
        options={data.projects.map((p) => ({ value: p.id, label: p.name, hint: p.status === 'completed' ? 'completed' : undefined }))} />;
    case 'milestones':
      return <MultiPick empty="No milestones yet." value={c.milestoneIds ?? []} onChange={(v) => onChange({ ...c, milestoneIds: v })}
        options={data.projectMilestones.map((m) => ({ value: m.id, label: `${data.projects.find((p) => p.id === m.projectId)?.name ?? 'Project'}: ${m.name}`, hint: m.completed ? 'completed' : undefined }))} />;
    case 'goals':
      return <MultiPick empty="No financial goals yet." value={c.goalIds ?? []} onChange={(v) => onChange({ ...c, goalIds: v })}
        options={data.goals.filter((g) => g.status !== 'cancelled').map((g) => ({ value: g.id, label: g.name, hint: g.status === 'completed' ? 'achieved' : undefined }))} />;
    case 'points':
      return <Field label="Points to earn after activation" hint="Counts routine, milestone and project points. Spending, refunds and achievement awards don't count."><NumberInput value={c.points} min={1} onChange={(v) => onChange({ ...c, points: v })} ariaLabel="Points target" /></Field>;
    case 'manual':
      return <Field label="What you'll confirm"><TextInput value={c.label} onChange={(v) => onChange({ ...c, label: v })} placeholder="e.g. Ran a 10k" /></Field>;
    case 'habits':
      return <HabitCriterionConfig c={c} onChange={onChange} />;
  }
}

// ---------------------------------------------------------------------------
// Histories (with reuse)
// ---------------------------------------------------------------------------

function AchievementHistory() {
  const { data } = useApp();
  const earned = data.achievementInstances.filter((i) => i.status === 'earned').sort((a, b) => (b.earnedAt ?? '').localeCompare(a.earnedAt ?? ''));
  const legacy = data.achievementDefinitions.filter((d) => d.legacyAchievementId && d.legacyDate);
  if (!earned.length && !legacy.length) return <Card><Empty>Earned achievements will be listed here.</Empty></Card>;
  return (
    <div className="stack">
      {earned.map((i) => {
        const c = data.achievementCycles.find((x) => x.id === i.cycleId);
        const def = data.achievementDefinitions.find((x) => x.id === i.definitionId);
        const canReuse = def && ach.eligibility(def, data.achievementInstances) === 'ok';
        return (
          <Card key={i.id}>
            <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
              <BadgeImage imageId={i.snapshot.imageId} icon={i.snapshot.icon} muted={!holdsAward(i)} />
              <div className="grow">
                <strong>{i.snapshot.name}</strong> {i.awardState === 'reversed' && <Badge tone="warn">Reversed</Badge>}{i.awardState === 'reinstated' && <Badge>Reinstated</Badge>}
                <div className="muted small">{c ? cycleLabel(c, data.settings.locale) : 'Cycle'} · earned {i.earnedAt ? fmtDate(i.earnedAt.slice(0, 10)) : ''} · {i.alreadyPaid ? 'already paid this month' : i.snapshot.reward > 0 ? `${i.snapshot.reward} pts` : 'no points'}</div>
                <div className="tiny muted">{criteriaSummary(i.snapshot)}</div>
              </div>
              {canReuse && <Button small onClick={() => attempt(() => ach.addToDraft(def.id), 'Added to the draft cycle')}>Reuse</Button>}
            </div>
          </Card>
        );
      })}
      {legacy.map((d) => (
        <Card key={d.id}><div className="row" style={{ gap: 12 }}><BadgeImage imageId={d.imageId} icon={d.icon} /><div className="grow"><strong>{d.name}</strong><div className="muted small">Recorded {fmtDate(d.legacyDate)} (before cycles)</div></div></div></Card>
      ))}
    </div>
  );
}

/** The first month from now that can still take a new cycle (no active or completed cycle in it). */
function suggestMonth(cycles: AchievementCycle[], today: string): string {
  let m = monthOf(today);
  while (cycles.some((c) => c.month === m && (c.status === 'active' || c.status === 'completed'))) m = addMonthsToKey(m, 1);
  return m;
}

const CYCLE_STATUS: Record<string, { label: string; tone: 'good' | 'neutral' | 'warn' }> = {
  completed: { label: 'Completed', tone: 'good' }, reset: { label: 'Reset', tone: 'neutral' }, incomplete: { label: 'Incomplete', tone: 'neutral' },
};

function CycleHistory() {
  const { data, today } = useApp();
  const cycles = data.achievementCycles.filter((c) => c.status in CYCLE_STATUS).sort((a, b) => (b.month ?? '').localeCompare(a.month ?? '') || b.sequence - a.sequence);
  if (!cycles.length) return <Card><Empty>Completed, incomplete and reset cycles will be listed here.</Empty></Card>;
  const hasDraft = data.achievementCycles.some((c) => c.status === 'draft');
  return (
    <div className="stack">
      {cycles.map((c) => {
        const slots = slotInstances(c.id, data.achievementInstances);
        const earned = earnedCount(slots);
        const individual = slots.reduce((s, i) => s + (i && holdsAward(i) && !i.alreadyPaid ? i.snapshot.reward : 0), 0);
        const bonus = c.status === 'completed' && c.bonusEventId && !c.bonusReversalEventId ? c.bonus : 0;
        const when = c.status === 'completed' ? `Completed ${c.completedAt ? fmtDate(c.completedAt.slice(0, 10)) : ''}` : c.status === 'reset' ? `Reset ${c.resetAt ? fmtDate(c.resetAt.slice(0, 10)) : ''}` : `Closed at month end${c.closedAt ? ` (${fmtDate(c.closedAt.slice(0, 10))})` : ''}`;
        const st = CYCLE_STATUS[c.status];
        return (
          <Card key={c.id} title={<>{cycleLabel(c, data.settings.locale)} <span className="muted small">· #{c.sequence}</span></>}
            subtitle={`${when} · ${earned} of 10 earned`}
            actions={<><Badge tone={st.tone}>{st.label}</Badge>
              {!hasDraft && <Button small onClick={() => attempt(() => ach.createDraftCycle(slots.map((i) => i?.definitionId), undefined, suggestMonth(data.achievementCycles, today)), 'Draft created from this cycle')}>Reuse</Button>}</>}>
            <div className="mini-badges">{slots.map((i, k) => i ? <BadgeImage key={k} imageId={i.snapshot.imageId} icon={i.snapshot.icon} muted={!holdsAward(i)} size="sm" /> : <span key={k} className="badge-img badge-sm muted" />)}</div>
            <p className="small" style={{ marginTop: 8 }}>{individual} pts individual · {bonus} pts bonus · <strong>{individual + bonus} pts total</strong></p>
            {c.status === 'incomplete' && <p className="muted tiny">No bonus and no penalty. Earned achievements kept their points.</p>}
          </Card>
        );
      })}
    </div>
  );
}
