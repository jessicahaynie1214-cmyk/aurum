import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useApp } from '../context';
import { PurseIcon } from '../icons';
import { Badge, Button, Stat, Callout, Card, Empty, Field, Modal, MoneyInput, Select, Tabs, TextArea, TextInput, Toggle, attempt, fmtDate, useConfirm } from '../components';
import { pointBalances, rewardPointCost, rewardState, type RewardState } from '../../domain/points';
import { earliestSufficientUnallocated, paycheckRows, upcomingPaydays } from '../../domain/paychecks';
import type { BudgetAllocation, Element, Reward } from '../../domain/types';
import * as rewards from '../../services/rewards';
import { ELEMENTS } from '../../services/defaults';
import { db } from '../../db/db';
import { nowIso, uid } from '../../db/repo';
import { useOutboxProvisional } from '../hooks';
import { MoveRewardDialog } from './Oracle';

type Tab = 'shop' | 'budgeted';

const STATE_LABEL: Record<RewardState, string> = { locked: 'Locked', unlocked: 'Unlocked', budgeted: 'Budgeted', purchased: 'Purchased' };
const STATE_TONE: Record<RewardState, 'neutral' | 'good' | 'accent' | 'info'> = { locked: 'neutral', unlocked: 'good', budgeted: 'accent', purchased: 'info' };
const EL_SHORT: Record<Element, string> = { fire: 'Fire', water: 'Water', air: 'Air', earth: 'Earth' };

export function Bazaar() {
  const { data, sub, go } = useApp();
  const tab: Tab = sub === 'budgeted' ? 'budgeted' : 'shop';
  const bal = useMemo(() => pointBalances(data.ledger), [data.ledger]);
  const rate = data.settings.pointsPerDollarMilli / 1000;
  const budgeted = data.allocations.filter((a) => a.kind === 'reward' && a.status === 'planned').length;
  return (
    <div>
      <div className="page-head">
        <div>
          <h1><span className="sym"><PurseIcon size={26} /></span>{data.settings.moduleNames.bazaar}</h1>
          <p>Spend the points you have earned. {rate} point{rate === 1 ? '' : 's'} per $1, rounded up.</p>
        </div>
      </div>
      <div className="stat-row" style={{ marginBottom: 16 }}>
        <Stat label="Points available" value={bal.available} />
        <Stat label="Points reserved" value={bal.reserved} />
        <Stat label="Budgeted rewards" value={budgeted} />
      </div>
      {bal.negative && <Callout tone="info" title="Point balance below zero">Rewards can be budgeted again once available points are zero or more.</Callout>}
      <Tabs<Tab> value={tab} onChange={(t) => go('bazaar', t)} tabs={[{ value: 'shop', label: 'Rewards' }, { value: 'budgeted', label: 'Budgeted' }]} />
      {tab === 'shop' && <Shop />}
      {tab === 'budgeted' && <Budgeted />}
    </div>
  );
}

/** Square 1:1 container; the image is contained (never cropped or stretched) on neutral padding. */
export function RewardImage({ reward }: { reward: Reward }) {
  // 'loading' until IndexedDB answers: an uploaded image always wins, so the web
  // address is only used when there is no stored image (never as a placeholder).
  const img = useLiveQuery(async () => (reward.imageId ? (await db.images.get(reward.imageId)) ?? null : null), [reward.imageId, db.name], 'loading' as const);
  const [broken, setBroken] = useState(false);
  const src = img === 'loading' ? undefined : img?.dataUrl ?? (!broken ? reward.imageUrl : undefined);
  return (
    <div className="reward-img">
      {src ? <img src={src} alt="" onError={() => setBroken(true)} referrerPolicy="no-referrer" loading="lazy" /> : <span className="reward-placeholder" aria-hidden>❖</span>}
    </div>
  );
}

type ElFilter = 'all' | Element;
/** 'all' = every subcategory of the element; 'none' = unassigned; otherwise a subcategory id. */
type SubFilter = 'all' | 'none' | string;

function Shop() {
  const { data, money, go } = useApp();
  const [editing, setEditing] = useState<Reward | null | 'new'>(null);
  const [allocating, setAllocating] = useState<Reward | null>(null);
  const [el, setEl] = useState<ElFilter>('all');
  const [subF, setSubF] = useState<SubFilter>('all');
  const bal = pointBalances(data.ledger);
  const catEl = (r: Reward) => data.categories.find((c) => c.id === r.categoryId)?.element;
  const subName = (id?: string) => data.subcategories.find((x) => x.id === id)?.name;
  const all = data.rewards.filter((r) => !r.retired).map((r) => {
    const cost = rewardPointCost(r.price, data.settings.pointsPerDollarMilli);
    return { r, cost, el: catEl(r), state: rewardState(r, data.reservations, bal.available, cost) };
  }).sort((a, b) => a.cost - b.cost);
  const list = all.filter((x) => (el === 'all' || x.el === el)
    && (subF === 'all' || (subF === 'none' ? !x.r.subcategoryId : x.r.subcategoryId === subF)));
  const subs = el === 'all' ? [] : data.subcategories.filter((x) => x.element === el);
  const count = (f: (x: typeof all[number]) => boolean) => all.filter(f).length;
  return (
    <div className="stack">
      <div className="filter-bar" role="group" aria-label="Filter by element">
        <button className={`chip ${el === 'all' ? 'active' : ''}`} onClick={() => { setEl('all'); setSubF('all'); }}>All Elements <span className="chip-n">{all.length}</span></button>
        {ELEMENTS.map((e) => (
          <button key={e} className={`chip el-chip el-${e} ${el === e ? 'active' : ''}`} onClick={() => { setEl(e); setSubF('all'); }}>{EL_SHORT[e]} <span className="chip-n">{count((x) => x.el === e)}</span></button>
        ))}
        {el === 'all' && <button className={`chip ${subF === 'none' ? 'active' : ''}`} onClick={() => setSubF(subF === 'none' ? 'all' : 'none')}>Unassigned <span className="chip-n">{count((x) => !x.r.subcategoryId)}</span></button>}
      </div>
      {el !== 'all' && (
        <div className="filter-bar sub" role="group" aria-label="Filter by subcategory">
          <button className={`chip ${subF === 'all' ? 'active' : ''}`} onClick={() => setSubF('all')}>All {EL_SHORT[el]}</button>
          {subs.map((x) => <button key={x.id} className={`chip ${subF === x.id ? 'active' : ''}`} onClick={() => setSubF(x.id)}>{x.name} <span className="chip-n">{count((y) => y.r.subcategoryId === x.id)}</span></button>)}
          <button className={`chip ${subF === 'none' ? 'active' : ''}`} onClick={() => setSubF('none')}>Unassigned <span className="chip-n">{count((y) => y.el === el && !y.r.subcategoryId)}</span></button>
        </div>
      )}
      <div className="row-between"><span className="muted small">{list.length} reward{list.length === 1 ? '' : 's'}</span>
        <div className="row"><Button onClick={() => go('settings', 'categories')}>Categories</Button><Button variant="primary" onClick={() => setEditing('new')}>Add reward</Button></div></div>
      {list.length ? <div className="reward-grid">{list.map(({ r, cost, state, el: rel }) => (
        <Card key={r.id} className={`reward-card state-${state}`}>
          <RewardImage reward={r} />
          <div className="row-between" style={{ marginTop: 10 }}><strong>{r.name}</strong><Badge tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge></div>
          {rel && <div className="tiny muted">{EL_SHORT[rel]}{subName(r.subcategoryId) ? ` · ${subName(r.subcategoryId)}` : ''}</div>}
          <div className="row-between small"><span>{money(r.price)}</span><span className="num">{cost} pts</span></div>
          {state === 'locked' && <div className="tiny muted">{cost - Math.max(0, bal.available)} more points needed</div>}
          {r.repeatable && <div className="tiny muted">Repeatable</div>}
          <div className="row" style={{ marginTop: 8 }}>
            <Button small onClick={() => setEditing(r)}>Edit</Button>
            {r.link && <a className="btn btn-subtle btn-small" href={r.link} target="_blank" rel="noopener noreferrer">Link ↗</a>}
            {state === 'unlocked' && !bal.negative && <Button small variant="primary" onClick={() => setAllocating(r)}>Budget it</Button>}
          </div>
        </Card>
      ))}</div> : <Card><Empty action={all.length ? undefined : <Button variant="primary" onClick={() => setEditing('new')}>Add your first reward</Button>}>{all.length ? 'No rewards match this filter.' : 'Your reward list is empty.'}</Empty></Card>}
      {editing && <RewardEditor reward={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {allocating && <AllocateDialog reward={allocating} onClose={() => setAllocating(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reward editor (also the phone quick action)
// ---------------------------------------------------------------------------

async function compressImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read that image.')); i.src = url; });
    const max = 640;
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8);
  } finally { URL.revokeObjectURL(url); }
}

export function RewardEditor({ reward, onClose }: { reward: Reward | null; onClose: () => void }) {
  const { data, money, today } = useApp();
  const [r, setR] = useState<Reward>(reward ?? { id: uid(), name: '', price: 0, repeatable: false, retired: false, createdAt: nowIso() });
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const { ask, element } = useConfirm();
  const set = (x: Partial<Reward>) => setR((y) => ({ ...y, ...x }));
  const active = reward ? data.reservations.find((x) => x.rewardId === reward.id && x.status === 'active') : undefined;
  const cost = rewardPointCost(r.price, data.settings.pointsPerDollarMilli);
  const rewardEl = data.categories.find((c) => c.id === r.categoryId)?.element;
  const subs = data.subcategories.filter((x) => x.element === rewardEl);
  const save = async () => {
    const ok = await attempt(async () => {
      let next = r;
      if (pendingImage) {
        const imageId = await rewards.storeImage(pendingImage, 'image/jpeg');
        next = { ...next, imageId };
      }
      await rewards.saveReward(next);
      if (active && reward && reward.price !== next.price) {
        const delta = cost - active.points;
        if (await ask('Update the budgeted allocation?', `The price changed from ${money(reward.price)} to ${money(next.price)} (${delta >= 0 ? '+' : ''}${delta} points). Apply this to the existing budget allocation now? It is re-checked against your available points.`, 'Apply new price')) {
          const al = data.allocations.find((a) => a.id === active.allocationId);
          if (al) await rewards.reviseAllocation(al.id, today);
        }
      }
    }, 'Reward saved');
    if (ok) onClose();
  };
  return (
    <Modal open onClose={onClose} title={reward ? `Edit ${reward.name}` : 'New reward'} footer={<>
      {reward && <Button variant="danger" onClick={async () => { if (await ask('Remove reward?', 'Rewards with history are kept as retired records.', 'Remove', true) && await attempt(() => rewards.deleteReward(r.id), 'Reward removed')) onClose(); }}>Remove</Button>}
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button>
    </>}>
      <div className="form-grid">
        <Field label="Reward name"><TextInput value={r.name} onChange={(v) => set({ name: v })} /></Field>
        <Field label="Estimated price" hint={r.price > 0 ? `${cost} points` : undefined}><MoneyInput value={r.price || undefined} onChange={(v) => set({ price: v ?? 0 })} /></Field>
        <Field label="Product link (optional)"><TextInput type="url" value={r.link} onChange={(v) => set({ link: v || undefined })} placeholder="https://" /></Field>
        <Field label="Image URL (optional)" hint="Loaded by your browser only when shown."><TextInput type="url" value={r.imageUrl} onChange={(v) => set({ imageUrl: v || undefined })} placeholder="https://" /></Field>
        <Field label="Upload image (stored on this device and synced)">
          <input type="file" accept="image/*" onChange={async (e) => { const f = e.target.files?.[0]; if (f) await attempt(async () => setPendingImage(await compressImage(f))); }} />
        </Field>
        <Field label="Element"><Select value={r.categoryId ?? ''} onChange={(v) => set({ categoryId: v || undefined, subcategoryId: undefined })} options={[{ value: '', label: 'None' }, ...data.categories.map((c) => ({ value: c.id, label: `${c.symbol} ${c.name}` }))]} /></Field>
        {rewardEl && <Field label="Subcategory (optional)"><Select value={r.subcategoryId ?? ''} onChange={(v) => set({ subcategoryId: v || undefined })} options={[{ value: '', label: 'Unassigned' }, ...subs.map((x) => ({ value: x.id, label: x.name }))]} /></Field>}
        <div className="full"><Toggle checked={r.repeatable} onChange={(v) => set({ repeatable: v })} label="Repeatable (stays in the shop after purchase)" /></div>
        <div className="full"><Field label="Notes"><TextArea value={r.notes} onChange={(v) => set({ notes: v || undefined })} /></Field></div>
      </div>
      {(pendingImage || r.imageId || r.imageUrl) && <div style={{ maxWidth: 240 }}>{pendingImage ? <div className="reward-img"><img src={pendingImage} alt="" /></div> : <RewardImage reward={r} />}
        {r.imageId && !pendingImage && <Button small onClick={() => set({ imageId: undefined })}>Remove uploaded image</Button>}</div>}
      {active && <Callout tone="info">This reward is budgeted. Changing the price will ask before revising the allocation.</Callout>}
      {element}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Allocation: sufficient points + the paycheck the user chooses
// ---------------------------------------------------------------------------

function AllocateDialog({ reward, onClose }: { reward: Reward; onClose: () => void }) {
  const { data, plan, today, money } = useApp();
  const pays = useMemo(() => upcomingPaydays(data.incomeSchedules, data.incomeOccurrences, today, 7), [data, today]);
  const rows = useMemo(() => paycheckRows(plan.input, pays.slice(0, 6), pays[6] ?? null, today), [plan.input, pays, today]);
  const suggestion = earliestSufficientUnallocated(rows, reward.price);
  const [payday, setPayday] = useState<string>(rows[0]?.payday ?? '');
  const cost = rewardPointCost(reward.price, data.settings.pointsPerDollarMilli);
  const bal = pointBalances(data.ledger);
  const enough = bal.available >= cost;
  const submit = async () => {
    if (await attempt(() => rewards.allocateReward({ rewardId: reward.id, fundingPayday: payday }, today), `${reward.name} budgeted · ${cost} points reserved`)) onClose();
  };
  return (
    <Modal open onClose={onClose} title={`Budget ${reward.name}`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!enough || !payday} onClick={submit}>Reserve {cost} pts & budget {money(reward.price)}</Button></>}>
      <p className="small">Points: <strong>{cost}</strong> of {Math.max(0, bal.available)} available · price {money(reward.price)}.</p>
      {!enough && <Callout tone="info">{cost - Math.max(0, bal.available)} more points are needed.</Callout>}
      {!rows.length ? <Callout tone="info">Add your biweekly salary in the Oracle to choose a paycheck.</Callout> : (
        <Field label="Paycheck" hint={suggestion ? `Earliest paycheck with sufficient unallocated income: ${fmtDate(suggestion)}` : undefined}>
          <Select value={payday} onChange={setPayday} options={rows.map((r) => ({ value: r.payday, label: `${fmtDate(r.payday, 'long')} · unallocated ${money(r.unallocated)}` }))} />
        </Field>
      )}
      <p className="muted tiny">The reward is added to that paycheck's budgeted rewards. You can move it to another paycheck later.</p>
    </Modal>
  );
}

function Budgeted() {
  const { data, today, money } = useApp();
  const provisional = useOutboxProvisional();
  const { ask, element } = useConfirm();
  const [moving, setMoving] = useState<BudgetAllocation | null>(null);
  const active = data.allocations.filter((a) => a.kind === 'reward' && a.status === 'planned').sort((a, b) => a.fundingPayday.localeCompare(b.fundingPayday));
  if (!active.length) return <Card><Empty>No budgeted rewards. Budget an unlocked reward from the Rewards tab.</Empty></Card>;
  return (
    <div className="stack">
      {active.map((a) => {
        const res = data.reservations.find((x) => x.id === a.reservationId);
        const reward = data.rewards.find((x) => x.id === a.rewardId);
        const isProv = provisional.has(`reservations:${a.reservationId}`) || provisional.has(`allocations:${a.id}`);
        const priceChanged = reward && res && reward.price !== res.cashAmount;
        return (
          <Card key={a.id} title={reward?.name ?? a.name} subtitle={`Paycheck ${fmtDate(a.fundingPayday, 'long')}`}
            actions={isProv ? <Badge tone="warn">Provisional — awaiting sync</Badge> : <Badge tone="accent">Budgeted</Badge>}>
            <div className="row small"><span>{money(a.amount)}</span><span>·</span><span>{res?.points ?? 0} pts reserved</span></div>
            {priceChanged && <Callout tone="info" title="Price changed">Now {money(reward!.price)} ({rewardPointCost(reward!.price, data.settings.pointsPerDollarMilli)} pts). <Button small onClick={async () => { if (await ask('Revise allocation?', 'Re-check points at the new price and update the reservation.', 'Revise')) await attempt(() => rewards.reviseAllocation(a.id, today), 'Allocation revised'); }}>Revise allocation</Button></Callout>}
            {isProv && <p className="muted tiny">Made offline or not yet confirmed by the shared database. Points are validated there before the purchase can be confirmed.</p>}
            <div className="row" style={{ marginTop: 8 }}>
              <Button small variant="primary" disabled={isProv} onClick={async () => { if (await ask('Confirm purchase?', `Mark ${reward?.name ?? a.name} as bought. ${res?.points ?? 0} reserved points become spent.`, 'Confirm purchase')) await attempt(() => rewards.confirmPurchase(a.id, today), 'Purchase confirmed'); }}>I bought it</Button>
              <Button small onClick={() => setMoving(a)}>Move paycheck</Button>
              <Button small onClick={async () => { if (await ask('Cancel allocation?', 'Reserved points return to your available balance and the reward leaves the paycheck.', 'Cancel allocation', true)) await attempt(() => rewards.cancelAllocation(a.id, today), 'Allocation cancelled'); }}>Cancel allocation</Button>
            </div>
          </Card>
        );
      })}
      {moving && <MoveRewardDialog allocation={moving} onClose={() => setMoving(null)} />}
      {element}
    </div>
  );
}
