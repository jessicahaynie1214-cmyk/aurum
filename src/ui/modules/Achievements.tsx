import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useApp } from '../context';
import { Badge, Button, Callout, Card, Empty, Field, Modal, NumberInput, Progress, Select, TextArea, TextInput, Toggle, attempt, fmtDate, useConfirm } from '../components';
import {
  CRITERION_LABEL, cycleLabel, earnedCount, evaluateInstance, instanceFraction, slotInstances, type EvalContext, type InstanceEvaluation,
} from '../../domain/achievements';
import type { AchievementCriterion, AchievementCycle, AchievementDefinition, AchievementInstance, CriterionKind } from '../../domain/types';
import * as ach from '../../services/achievements';
import { db } from '../../db/db';
import { uid } from '../../db/repo';

/**
 * ACHIEVEMENTS (Revision 1.1): achievement definitions, ten-slot cycles,
 * awards and histories. Viewing, previewing or copying never awards points.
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
  const { data } = useApp();
  return useMemo(() => ({ projects: data.projects, milestones: data.projectMilestones, goals: data.goals, ledger: data.ledger, progress: data.achievementProgress }),
    [data.projects, data.projectMilestones, data.goals, data.ledger, data.achievementProgress]);
}

function linkNames(c: AchievementCriterion, data: ReturnType<typeof useApp>['data']): string[] {
  if (c.kind === 'projects') return (c.projectIds ?? []).map((id) => data.projects.find((p) => p.id === id)?.name ?? 'Removed project');
  if (c.kind === 'milestones') return (c.milestoneIds ?? []).map((id) => {
    const m = data.projectMilestones.find((x) => x.id === id);
    return m ? `${data.projects.find((p) => p.id === m.projectId)?.name ?? 'Project'}: ${m.name}` : 'Removed milestone';
  });
  if (c.kind === 'goals') return (c.goalIds ?? []).map((id) => data.goals.find((g) => g.id === id)?.name ?? 'Removed goal');
  return [];
}

export function criterionText(c: AchievementCriterion): string {
  switch (c.kind) {
    case 'projects': return `Complete ${c.projectIds?.length ?? 0} project${c.projectIds?.length === 1 ? '' : 's'}`;
    case 'milestones': return `Complete ${c.milestoneIds?.length ?? 0} milestone${c.milestoneIds?.length === 1 ? '' : 's'}`;
    case 'goals': return `Achieve ${c.goalIds?.length ?? 0} Destiny goal${c.goalIds?.length === 1 ? '' : 's'}`;
    case 'points': return `Earn ${c.points ?? 0} points`;
    case 'manual': return c.label?.trim() || 'Confirm it myself';
  }
}

const criteriaSummary = (s: { criteria: AchievementCriterion[]; logic: 'all' | 'any' }) =>
  s.criteria.map(criterionText).join(s.logic === 'any' ? ' · or · ' : ' · and · ');

// ---------------------------------------------------------------------------
// Active cycle
// ---------------------------------------------------------------------------

function ActiveCycle({ onLibrary }: { onLibrary: () => void }) {
  const { data } = useApp();
  const active = data.achievementCycles.find((c) => c.status === 'active');
  const draft = data.achievementCycles.find((c) => c.status === 'draft');
  if (active) return <><CycleBoard cycle={active} />{draft && <Card><p className="small">A draft for the next cycle is ready. It can be activated once this cycle is completed or reset.</p><DraftBuilder cycle={draft} onLibrary={onLibrary} /></Card>}</>;
  if (draft) return <DraftBuilder cycle={draft} onLibrary={onLibrary} />;
  const defs = data.achievementDefinitions.filter((d) => !d.archived);
  return (
    <Card title="No active cycle" symbol="✶">
      <p className="small">A cycle holds ten achievements. Earn all ten for the cycle bonus. Nothing starts until you choose the ten and activate it.</p>
      {defs.length < 1 && <Callout tone="info">Create achievements in the Achievement Library first.</Callout>}
      <div className="row">
        <Button variant="primary" onClick={() => attempt(() => ach.createDraftCycle(), 'Draft cycle created')}>Build a cycle</Button>
        <Button onClick={onLibrary}>Open Achievement Library</Button>
      </div>
    </Card>
  );
}

function CycleBoard({ cycle }: { cycle: AchievementCycle }) {
  const { data } = useApp();
  const ctx = useEvalContext();
  const { ask, element } = useConfirm();
  const [open, setOpen] = useState<AchievementInstance | null>(null);
  const slots = slotInstances(cycle.id, data.achievementInstances);
  const earned = earnedCount(slots);
  return (
    <Card title={<>{cycleLabel(cycle)} <span className="muted small">· #{cycle.sequence}</span></>}
      subtitle={`${earned} of 10 earned · completion bonus ${cycle.bonus} points`}
      actions={cycle.status === 'active' ? <Button small onClick={async () => {
        if (await ask('Reset this cycle?', 'The cycle ends now without a bonus. Achievements already earned keep their points and stay in your history.', 'Reset cycle', true)) await attempt(() => ach.resetCycle(cycle.id), 'Cycle reset');
      }}>Reset cycle</Button> : <Badge tone="good">Completed</Badge>}>
      <Progress value={earned * 10} label={`${earned} of 10 achievements earned`} />
      <div className="cycle-grid" style={{ marginTop: 14 }}>
        {slots.map((inst, i) => {
          if (!inst) return <div key={i} className="slot-card empty">Empty</div>;
          const ev = inst.status === 'pending' ? evaluateInstance(inst, ctx) : null;
          const pct = inst.status === 'earned' ? 100 : ev ? Math.round(instanceFraction(ev, inst.snapshot.logic) * 100) : 0;
          return (
            <button key={inst.id} className={`slot-card ${inst.status}`} onClick={() => setOpen(inst)} aria-label={`${inst.snapshot.name}: ${inst.status === 'earned' ? 'earned' : `${pct}%`}`}>
              <BadgeImage imageId={inst.snapshot.imageId} icon={inst.snapshot.icon} muted={inst.status !== 'earned'} />
              <span className="slot-name">{inst.snapshot.name}</span>
              <span className="slot-meta">{inst.status === 'earned' ? '✓ Earned' : inst.status === 'void' ? 'Not earned' : `${pct}%`}</span>
            </button>
          );
        })}
      </div>
      {open && <InstanceDetail instance={open} onClose={() => setOpen(null)} />}
      {element}
    </Card>
  );
}

function InstanceDetail({ instance, onClose }: { instance: AchievementInstance; onClose: () => void }) {
  const { data } = useApp();
  const ctx = useEvalContext();
  const inst = data.achievementInstances.find((i) => i.id === instance.id) ?? instance;
  const cycle = data.achievementCycles.find((c) => c.id === inst.cycleId);
  const ev: InstanceEvaluation = evaluateInstance(inst, ctx);
  const [replacing, setReplacing] = useState(false);
  const [replacement, setReplacement] = useState('');
  const canAct = cycle?.status === 'active' && inst.status === 'pending';
  const s = inst.snapshot;
  return (
    <Modal open onClose={onClose} title={s.name} footer={<>
      {canAct && !replacing && <Button onClick={() => setReplacing(true)}>Replace…</Button>}
      <div className="spacer" /><Button onClick={onClose}>Close</Button>
    </>}>
      <div className="row" style={{ alignItems: 'flex-start', gap: 16 }}>
        <BadgeImage imageId={s.imageId} icon={s.icon} muted={inst.status !== 'earned'} size="lg" />
        <div className="grow">
          {s.description && <p className="small">{s.description}</p>}
          <p className="small">{inst.status === 'earned' ? <Badge tone="good">Earned {inst.earnedAt ? fmtDate(inst.earnedAt.slice(0, 10)) : ''}</Badge> : inst.status === 'void' ? <Badge>Not earned (cycle reset)</Badge> : <Badge tone="accent">In progress</Badge>}</p>
          <p className="muted small">Reward: {s.reward > 0 ? `${s.reward} points` : 'none'}{cycle ? ` · ${cycleLabel(cycle)}` : ''}</p>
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
                <div className="muted small">{inst.status === 'earned' ? 'Completed' : r.summary}{inst.reuse?.[r.criterion.id] === 'require_new' ? ' · new completions only' : ''}</div>
                {names.length > 0 && <div className="tiny muted">{names.join(' · ')}</div>}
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
      {inst.snapshot.criteria.some((c) => c.kind === 'points') && inst.activatedAt && <p className="muted tiny">Points count from {new Date(inst.activatedAt).toLocaleString()}. Spending points never reduces this progress.</p>}
      {replacing && (
        <div className="card-inset" style={{ marginTop: 12 }}>
          <Field label="Replace with" hint="The new achievement starts fresh in this slot. This one is kept in the cycle's record as replaced.">
            <Select value={replacement} onChange={setReplacement} options={[{ value: '', label: 'Choose an achievement…' }, ...data.achievementDefinitions.filter((d) => !d.archived).map((d) => ({ value: d.id, label: d.name }))]} />
          </Field>
          <div className="row"><Button onClick={() => setReplacing(false)}>Cancel</Button>
            <Button variant="primary" disabled={!replacement} onClick={async () => { if (await attempt(() => ach.replaceInstance(inst.id, replacement), 'Achievement replaced')) onClose(); }}>Replace</Button></div>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Draft builder (exactly ten to activate)
// ---------------------------------------------------------------------------

function DraftBuilder({ cycle, onLibrary }: { cycle: AchievementCycle; onLibrary: () => void }) {
  const { data } = useApp();
  const ctx = useEvalContext();
  const { ask, element } = useConfirm();
  const [name, setName] = useState(cycle.name ?? '');
  const [bonus, setBonus] = useState<number | undefined>(cycle.bonus);
  useEffect(() => { setName(cycle.name ?? ''); setBonus(cycle.bonus); }, [cycle.id]);
  const slots = slotInstances(cycle.id, data.achievementInstances);
  const filled = slots.filter(Boolean).length;
  const defs = data.achievementDefinitions.filter((d) => !d.archived);
  const otherActive = data.achievementCycles.some((c) => c.status === 'active');
  const now = useMemo(() => new Date().toISOString(), [data]);
  const preview = slots.map((i) => (i ? evaluateInstance(i, ctx, now) : null));
  const immediate = slots.filter((i, k) => i && preview[k]?.met).length;
  return (
    <Card title={`Draft: ${name.trim() || `Cycle ${cycle.sequence}`}`} subtitle={`${filled} of 10 slots filled`}
      actions={<Button small onClick={async () => { if (await ask('Discard this draft?', 'Only the draft is removed. Achievement definitions stay in the library.', 'Discard', true)) await attempt(() => ach.discardDraft(cycle.id), 'Draft discarded'); }}>Discard draft</Button>}>
      <div className="form-grid">
        <Field label="Cycle name (optional)"><TextInput value={name} onChange={setName} onBlur={() => attempt(() => ach.updateDraft(cycle.id, { name }))} placeholder={`Cycle ${cycle.sequence}`} /></Field>
        <Field label="Completion bonus" hint="Awarded once when all ten are earned."><NumberInput value={bonus} min={0} onChange={(v) => { setBonus(v); if (v !== undefined) attempt(() => ach.updateDraft(cycle.id, { bonus: v })); }} ariaLabel="Cycle bonus" /></Field>
      </div>
      {!defs.length && <Callout tone="info">Your library is empty. <Button small onClick={onLibrary}>Create achievements</Button></Callout>}
      <div className="draft-slots">
        {slots.map((inst, k) => (
          <div key={k} className="draft-slot">
            <div className="row" style={{ gap: 10 }}>
              <span className="slot-n">{k + 1}</span>
              {inst && <BadgeImage imageId={inst.snapshot.imageId} icon={inst.snapshot.icon} size="sm" />}
              <div className="grow"><Select ariaLabel={`Slot ${k + 1}`} value={inst?.definitionId ?? ''} onChange={(v) => attempt(() => ach.setDraftSlot(cycle.id, k, v || null))}
                options={[{ value: '', label: 'Empty slot' }, ...defs.map((d) => ({ value: d.id, label: d.name }))]} /></div>
            </div>
            {inst && preview[k] && <ReuseChoices inst={inst} ev={preview[k]!} />}
            {inst && preview[k]?.met && <div className="tiny" style={{ color: 'var(--success)' }}>Would be earned immediately on activation.</div>}
          </div>
        ))}
      </div>
      {filled === 10 && <p className="small">{immediate ? `${immediate} achievement${immediate === 1 ? '' : 's'} would qualify immediately when activated.` : 'No achievement would qualify immediately.'}</p>}
      <div className="row" style={{ marginTop: 10 }}>
        <Button variant="primary" disabled={filled !== 10 || otherActive} onClick={async () => {
          if (await ask('Activate this cycle?', `Progress starts now for all ten.${immediate ? ` ${immediate} will be earned immediately.` : ''}`, 'Activate')) await attempt(() => ach.activateCycle(cycle.id), 'Cycle activated');
        }}>Activate cycle</Button>
        {filled !== 10 && <span className="muted small">Fill all ten slots to activate.</span>}
        {otherActive && <span className="muted small">Another cycle is active.</span>}
      </div>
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
  const { data, go } = useApp();
  const cycle = data.achievementCycles.find((c) => c.status === 'completed' && !c.celebrated);
  if (!cycle) return null;
  const slots = slotInstances(cycle.id, data.achievementInstances);
  const points = slots.reduce((s, i) => s + (i?.status === 'earned' ? i.snapshot.reward : 0), 0);
  const close = async (next?: 'same' | 'new' | 'mix') => {
    await attempt(async () => {
      await ach.markCelebrated(cycle.id);
      if (!next) return;
      if (data.achievementCycles.some((c) => c.status === 'draft')) throw new Error('A draft cycle already exists; open it under Active Cycle.');
      await ach.createDraftCycle(next === 'new' ? [] : slots.map((i) => i?.definitionId));
      sessionStorage.setItem(SECTION_KEY, 'active');
      go('grimoire', 'achievements');
    });
  };
  return (
    <Modal open onClose={() => close()} title={`${cycleLabel(cycle)} complete`}>
      <div className="celebrate">
        <div className="celebrate-badges">{slots.map((i, k) => i ? <BadgeImage key={k} imageId={i.snapshot.imageId} icon={i.snapshot.icon} size="sm" /> : null)}</div>
        <p>All ten achievements earned. {cycle.bonus > 0 ? `The ${cycle.bonus}-point cycle bonus has been added to your ledger.` : ''}</p>
        <p className="muted small">{points} points from individual achievements · {cycle.bonus} bonus · {points + cycle.bonus} total</p>
      </div>
      <h4>What next?</h4>
      <div className="stack" style={{ gap: 8 }}>
        <Button onClick={() => close('same')}>Draft a new cycle with the same ten</Button>
        <Button onClick={() => close('mix')}>Draft with the same ten, then swap some</Button>
        <Button onClick={() => close('new')}>Draft a cycle with ten new achievements</Button>
        <Button variant="ghost" onClick={() => close()}>Not now</Button>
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
  const [showArchived, setShowArchived] = useState(false);
  const defs = data.achievementDefinitions.filter((d) => showArchived || !d.archived).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="stack">
      <div className="row-between">
        <Toggle checked={showArchived} onChange={setShowArchived} label="Show archived" />
        <Button variant="primary" onClick={() => setEditing(ach.newDefinition())}>New achievement</Button>
      </div>
      {defs.length ? <div className="lib-grid">{defs.map((d) => (
        <Card key={d.id} className="lib-card">
          <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
            <BadgeImage imageId={d.imageId} icon={d.icon} />
            <div className="grow">
              <strong>{d.name}</strong> {d.archived && <Badge>Archived</Badge>}
              <div className="muted small">{criteriaSummary(d)}</div>
              <div className="tiny muted">Reward: {d.reward > 0 ? `${d.reward} pts` : 'none'}{d.legacyAchievementId ? ' · from v1.0' : ''}</div>
            </div>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <Button small onClick={() => setEditing(d)}>Edit</Button>
            <Button small onClick={() => attempt(() => ach.duplicateDefinition(d.id), 'Duplicated')}>Duplicate</Button>
            {!d.archived && <Button small onClick={() => attempt(async () => { const slot = await ach.addToDraft(d.id); return slot; }, 'Added to the draft cycle')}>Add to draft</Button>}
            {d.archived
              ? <Button small onClick={() => attempt(() => ach.restoreDefinition(d.id), 'Restored')}>Restore</Button>
              : <Button small variant="danger" onClick={async () => { if (await ask('Remove from library?', 'If it was ever used in a cycle it is archived instead, so history stays intact.', 'Remove', true)) await attempt(() => ach.removeDefinition(d.id)); }}>Remove</Button>}
          </div>
        </Card>
      ))}</div> : <Card><Empty action={<Button variant="primary" onClick={() => setEditing(ach.newDefinition())}>Create an achievement</Button>}>No achievements in your library yet.</Empty></Card>}
      {editing && <DefinitionEditor def={editing} onClose={() => setEditing(null)} />}
      {element}
    </div>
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
  const save = async () => {
    let applyToUnearned = false;
    if (exists && unearnedInUse) {
      applyToUnearned = await ask('Apply to the current cycle?',
        `${unearnedInUse} unearned achievement${unearnedInUse === 1 ? '' : 's'} in your draft or active cycle use this. Apply the changes to ${unearnedInUse === 1 ? 'it' : 'them'} too? Earned achievements and past cycles are never changed. Choose Cancel to apply the changes to future cycles only.`,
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
              <div style={{ flex: 1, maxWidth: 280 }}><Select ariaLabel="Criterion type" value={c.kind} onChange={(k) => setCrit(i, { id: c.id, kind: k as CriterionKind })}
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
        <div className="full"><Toggle checked={d.reward > 0} onChange={(v) => set({ reward: v ? Math.max(1, d.reward || 25) : 0 })} label="Award points when earned (once per cycle)" /></div>
        {d.reward > 0 && <Field label="Reward points"><NumberInput value={d.reward} min={1} onChange={(v) => set({ reward: v ?? 0 })} ariaLabel="Reward points" /></Field>}
      </div>
      {exists && unearnedInUse > 0 && <Callout tone="info">Used by {unearnedInUse} unearned achievement{unearnedInUse === 1 ? '' : 's'} in a draft or active cycle. You'll choose whether the changes apply there too.</Callout>}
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
      return <MultiPick empty="No Destiny goals yet." value={c.goalIds ?? []} onChange={(v) => onChange({ ...c, goalIds: v })}
        options={data.goals.filter((g) => g.status !== 'cancelled').map((g) => ({ value: g.id, label: g.name, hint: g.status === 'completed' ? 'achieved' : undefined }))} />;
    case 'points':
      return <Field label="Points to earn after activation" hint="Counts routine, milestone and project points. Spending, refunds and achievement awards don't count."><NumberInput value={c.points} min={1} onChange={(v) => onChange({ ...c, points: v })} ariaLabel="Points target" /></Field>;
    case 'manual':
      return <Field label="What you'll confirm"><TextInput value={c.label} onChange={(v) => onChange({ ...c, label: v })} placeholder="e.g. Ran a 10k" /></Field>;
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
        return (
          <Card key={i.id}>
            <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
              <BadgeImage imageId={i.snapshot.imageId} icon={i.snapshot.icon} />
              <div className="grow">
                <strong>{i.snapshot.name}</strong>
                <div className="muted small">{c ? cycleLabel(c) : 'Cycle'} · earned {i.earnedAt ? fmtDate(i.earnedAt.slice(0, 10)) : ''} · {i.snapshot.reward > 0 ? `${i.snapshot.reward} pts` : 'no points'}</div>
                <div className="tiny muted">{criteriaSummary(i.snapshot)}</div>
              </div>
              {def && <Button small onClick={() => attempt(() => ach.addToDraft(def.id), 'Added to the draft cycle')}>Reuse</Button>}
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

function CycleHistory() {
  const { data } = useApp();
  const cycles = data.achievementCycles.filter((c) => c.status === 'completed' || c.status === 'reset').sort((a, b) => b.sequence - a.sequence);
  if (!cycles.length) return <Card><Empty>Completed and reset cycles will be listed here.</Empty></Card>;
  return (
    <div className="stack">
      {cycles.map((c) => {
        const slots = slotInstances(c.id, data.achievementInstances);
        const earned = earnedCount(slots);
        const individual = slots.reduce((s, i) => s + (i?.status === 'earned' ? i.snapshot.reward : 0), 0);
        const bonus = c.status === 'completed' ? c.bonus : 0;
        return (
          <Card key={c.id} title={<>{cycleLabel(c)} <span className="muted small">· #{c.sequence}</span></>}
            subtitle={`${c.status === 'completed' ? `Completed ${c.completedAt ? fmtDate(c.completedAt.slice(0, 10)) : ''}` : `Reset ${c.resetAt ? fmtDate(c.resetAt.slice(0, 10)) : ''}`} · ${earned} of 10 earned`}
            actions={<><Badge tone={c.status === 'completed' ? 'good' : 'neutral'}>{c.status === 'completed' ? 'Completed' : 'Reset'}</Badge>
              <Button small onClick={() => attempt(() => ach.createDraftCycle(slots.map((i) => i?.definitionId)), 'Draft created from this cycle')}>Reuse</Button></>}>
            <div className="mini-badges">{slots.map((i, k) => i ? <BadgeImage key={k} imageId={i.snapshot.imageId} icon={i.snapshot.icon} muted={i.status !== 'earned'} size="sm" /> : <span key={k} className="badge-img badge-sm muted" />)}</div>
            <p className="small" style={{ marginTop: 8 }}>{individual} pts individual · {bonus} pts bonus · <strong>{individual + bonus} pts total</strong></p>
          </Card>
        );
      })}
    </div>
  );
}
