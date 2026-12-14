import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useApp } from '../context';
import { Badge, Button, Stat, Callout, Card, DateInput, Empty, Field, Modal, MoneyInput, NumberInput, Select, Tabs, TextArea, TextInput, Toggle, attempt, fmtDate, useConfirm } from '../components';
import { pointBalances, rewardPointCost, rewardState, type RewardState } from '../../domain/points';
import { earliestAffordablePaycheck, evaluatePurchase, type PurchaseSpec } from '../../domain/forecast';
import type { CardRepayment, Reward } from '../../domain/types';
import * as rewards from '../../services/rewards';
import { db } from '../../db/db';
import { nowIso, uid } from '../../db/repo';
import { useOutboxProvisional } from '../hooks';

type Tab = 'shop' | 'budgeted';

const STATE_LABEL: Record<RewardState, string> = { locked: 'Locked', unlocked: 'Unlocked', budgeted: 'Budgeted', purchased: 'Purchased' };
const STATE_TONE: Record<RewardState, 'neutral' | 'good' | 'accent' | 'info'> = { locked: 'neutral', unlocked: 'good', budgeted: 'accent', purchased: 'info' };

export function Bazaar() {
  const { data, sub, go, money, plan } = useApp();
  const tab: Tab = sub === 'budgeted' ? 'budgeted' : 'shop';
  const bal = useMemo(() => pointBalances(data.ledger), [data.ledger]);
  const rate = data.settings.pointsPerDollarMilli / 1000;
  return (
    <div>
      <div className="page-head">
        <div>
          <h1><span className="sym">⚖</span>{data.settings.moduleNames.bazaar}</h1>
          <p>Rewards need both enough points <em>and</em> room in your paycheck budget. Conversion: {rate} point{rate === 1 ? '' : 's'} per $1, rounded up.</p>
        </div>
      </div>
      <div className="stat-row" style={{ marginBottom: 16 }}>
        <Stat label="Points available" value={bal.available} />
        <Stat label="Points reserved" value={bal.reserved} />
        <Stat label="Can spend this paycheck" value={money(plan.forecast.periods[0]?.shoppingCapacity ?? 0)} />
      </div>
      {bal.negative && <Callout tone="bad" title="Negative point balance">Redemptions are blocked until a correction brings your available points back to zero or more.</Callout>}
      <Tabs<Tab> value={tab} onChange={(t) => go('bazaar', t)} tabs={[{ value: 'shop', label: 'Rewards' }, { value: 'budgeted', label: 'Budgeted' }]} />
      {tab === 'shop' && <Shop />}
      {tab === 'budgeted' && <Budgeted />}
    </div>
  );
}

export function RewardImage({ reward, size = 160 }: { reward: Reward; size?: number }) {
  const img = useLiveQuery(() => (reward.imageId ? db.images.get(reward.imageId) : undefined), [reward.imageId, db.name]);
  const [broken, setBroken] = useState(false);
  const src = img?.dataUrl ?? (!broken ? reward.imageUrl : undefined);
  return (
    <div className="reward-img" style={{ height: size }}>
      {src ? <img src={src} alt="" onError={() => setBroken(true)} referrerPolicy="no-referrer" loading="lazy" /> : <span className="reward-placeholder" aria-hidden>❖</span>}
    </div>
  );
}

function Shop() {
  const { data, money } = useApp();
  const [editing, setEditing] = useState<Reward | null | 'new'>(null);
  const [allocating, setAllocating] = useState<Reward | null>(null);
  const bal = pointBalances(data.ledger);
  const list = data.rewards.filter((r) => !r.retired).map((r) => {
    const cost = rewardPointCost(r.price, data.settings.pointsPerDollarMilli);
    return { r, cost, state: rewardState(r, data.reservations, bal.available, cost) };
  }).sort((a, b) => a.cost - b.cost);
  return (
    <div className="stack">
      <div className="row-between"><span className="muted small">{list.length} reward{list.length === 1 ? '' : 's'}</span><Button variant="primary" onClick={() => setEditing('new')}>Add reward</Button></div>
      {list.length ? <div className="grid-3">{list.map(({ r, cost, state }) => (
        <Card key={r.id} className={`reward-card state-${state}`}>
          <RewardImage reward={r} />
          <div className="row-between" style={{ marginTop: 10 }}><strong>{r.name}</strong><Badge tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge></div>
          <div className="row-between small"><span>{money(r.price)}</span><span className="num">{cost} pts</span></div>
          {state === 'locked' && <div className="tiny muted">{cost - bal.available} more points needed</div>}
          {r.repeatable && <div className="tiny muted">Repeatable</div>}
          <div className="row" style={{ marginTop: 8 }}>
            <Button small onClick={() => setEditing(r)}>Edit</Button>
            {r.link && <a className="btn btn-subtle btn-small" href={r.link} target="_blank" rel="noopener noreferrer">Link ↗</a>}
            {state === 'unlocked' && !bal.negative && <Button small variant="primary" onClick={() => setAllocating(r)}>Budget it</Button>}
          </div>
        </Card>
      ))}</div> : <Card><Empty action={<Button variant="primary" onClick={() => setEditing('new')}>Add your first reward</Button>}>Your reward list is empty.</Empty></Card>}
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
        if (await ask('Update the budgeted allocation?', `The price changed from ${money(reward.price)} to ${money(next.price)} (${delta >= 0 ? '+' : ''}${delta} points). Apply this to the existing budget allocation now? It is re-checked against points and your paycheck budget.`, 'Apply new price')) {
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
        <Field label="Category"><Select value={r.categoryId ?? ''} onChange={(v) => set({ categoryId: v || undefined })} options={[{ value: '', label: 'None' }, ...data.categories.map((c) => ({ value: c.id, label: `${c.symbol} ${c.name}` }))]} /></Field>
        <div className="full"><Toggle checked={r.repeatable} onChange={(v) => set({ repeatable: v })} label="Repeatable (stays in the shop after purchase)" /></div>
        <div className="full"><Field label="Notes"><TextArea value={r.notes} onChange={(v) => set({ notes: v || undefined })} /></Field></div>
      </div>
      {(pendingImage || r.imageId || r.imageUrl) && <div style={{ maxWidth: 240 }}>{pendingImage ? <div className="reward-img" style={{ height: 160 }}><img src={pendingImage} alt="" /></div> : <RewardImage reward={r} />}
        {r.imageId && !pendingImage && <Button small onClick={() => set({ imageId: undefined })}>Remove uploaded image</Button>}</div>}
      {active && <Callout tone="info">This reward is budgeted. Changing the price will ask before revising the allocation.</Callout>}
      {element}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Allocation (points + paycheck budget)
// ---------------------------------------------------------------------------

function AllocateDialog({ reward, onClose }: { reward: Reward; onClose: () => void }) {
  const { data, plan, today, money } = useApp();
  const cards = data.accounts.filter((a) => a.active && a.type === 'credit_card' && a.purchaseUse === 'planned_purchases');
  const [source, setSource] = useState<'cash' | 'credit_card'>('cash');
  const [cardId, setCardId] = useState(cards[0]?.id ?? '');
  const [repay, setRepay] = useState<CardRepayment>('next_due');
  const [instalments, setInstalments] = useState<number | undefined>(3);
  const [date, setDate] = useState<string | undefined>();
  const base = { name: reward.name, amount: reward.price, fundingSource: source, creditAccountId: source === 'credit_card' ? cardId : undefined, cardRepayment: source === 'credit_card' ? repay : undefined, instalmentCount: repay === 'instalments' ? instalments : undefined } satisfies Omit<PurchaseSpec, 'fundingPayday'>;
  const earliest = useMemo(() => earliestAffordablePaycheck(plan.input, { ...base, date }), [plan.input, source, cardId, repay, instalments, date]);
  const paydays = plan.forecast.periods.filter((p) => p.payday).map((p) => p.payday!);
  const [payday, setPayday] = useState<string>('');
  const chosen = payday || earliest.payday || paydays[0] || '';
  const ev = useMemo(() => chosen ? evaluatePurchase(plan.input, { ...base, fundingPayday: chosen, date: date && date > chosen ? date : chosen }) : null, [plan.input, chosen, source, cardId, repay, instalments, date]);
  const cost = rewardPointCost(reward.price, data.settings.pointsPerDollarMilli);
  const bal = pointBalances(data.ledger);
  const submit = async () => {
    if (await attempt(() => rewards.allocateReward({ rewardId: reward.id, fundingPayday: chosen, date: date && date > chosen ? date : chosen, ...base }, today), `${reward.name} budgeted · ${cost} points reserved`)) onClose();
  };
  return (
    <Modal open onClose={onClose} title={`Budget ${reward.name}`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!ev?.affordable || bal.available < cost} onClick={submit}>Reserve {cost} pts & budget {money(reward.price)}</Button></>}>
      <p className="small">Points: <strong>{cost}</strong> of {bal.available} available. Price {money(reward.price)}.</p>
      {!plan.forecast.ok && <Callout tone="warn" title="Forecast incomplete">{plan.forecast.blockers.join(' ')}</Callout>}
      <div className="form-grid">
        <Field label="Pay with"><Select value={source} onChange={setSource} options={[{ value: 'cash', label: 'Cash (checking)' }, ...(cards.length ? [{ value: 'credit_card' as const, label: 'Credit card' }] : [])]} /></Field>
        {source === 'credit_card' && <>
          <Field label="Card"><Select value={cardId} onChange={setCardId} options={cards.map((c) => ({ value: c.id, label: c.name }))} /></Field>
          <Field label="Repayment plan"><Select value={repay} onChange={(v) => setRepay(v)} options={[{ value: 'next_due', label: 'Repay in full by next due date' }, { value: 'instalments', label: 'Repay over several paychecks' }, { value: 'immediate', label: 'Repay immediately' }]} /></Field>
          {repay === 'instalments' && <Field label="Number of paycheck instalments"><NumberInput value={instalments} min={2} max={12} onChange={setInstalments} /></Field>}
        </>}
        <Field label="Purchase date (optional)" hint="Defaults to the payday."><DateInput value={date} onChange={(v) => setDate(v || undefined)} /></Field>
        <Field label="Funding paycheck" hint={earliest.payday ? `Earliest affordable: ${fmtDate(earliest.payday)}` : 'Not affordable in any paycheck in the forecast horizon.'}>
          <Select value={chosen} onChange={setPayday} options={paydays.map((p) => ({ value: p, label: `${fmtDate(p)}${earliest.evaluations[p]?.affordable ? ' — affordable' : earliest.evaluations[p] ? ' — not affordable' : ''}` }))} />
        </Field>
      </div>
      {ev && (ev.affordable
        ? <Callout tone="good" title="Affordable">After this purchase every paycheck budget stays at or above your {money(data.settings.cashCushion)} cushion.</Callout>
        : <Callout tone="bad" title="Not affordable from this paycheck">{ev.reasons.map((r, i) => <div key={i}>{r}</div>)}</Callout>)}
      {source === 'credit_card' && <p className="muted tiny">A card purchase adds to that card's debt; its repayment is scheduled in the forecast. Available credit is not spending money.</p>}
    </Modal>
  );
}

function Budgeted() {
  const { data, today, money } = useApp();
  const provisional = useOutboxProvisional();
  const { ask, element } = useConfirm();
  const active = data.allocations.filter((a) => a.kind === 'reward' && a.status === 'planned').sort((a, b) => a.date.localeCompare(b.date));
  if (!active.length) return <Card><Empty>No budgeted rewards. Budget an unlocked reward from the Rewards tab.</Empty></Card>;
  return (
    <div className="stack">
      {active.map((a) => {
        const res = data.reservations.find((x) => x.id === a.reservationId);
        const reward = data.rewards.find((x) => x.id === a.rewardId);
        const isProv = provisional.has(`reservations:${a.reservationId}`) || provisional.has(`allocations:${a.id}`);
        const priceChanged = reward && res && reward.price !== res.cashAmount;
        return (
          <Card key={a.id} title={reward?.name ?? a.name} subtitle={`Paycheck ${fmtDate(a.fundingPayday)} · purchase ${fmtDate(a.date)}${a.fundingSource === 'credit_card' ? ' · credit card' : ''}`}
            actions={isProv ? <Badge tone="warn">Provisional — awaiting sync</Badge> : <Badge tone="accent">Budgeted</Badge>}>
            <div className="row small"><span>{money(a.amount)}</span><span>·</span><span>{res?.points ?? 0} pts reserved</span></div>
            {priceChanged && <Callout tone="warn" title="Price changed">Now {money(reward!.price)} ({rewardPointCost(reward!.price, data.settings.pointsPerDollarMilli)} pts). <Button small onClick={async () => { if (await ask('Revise allocation?', 'Re-check points and paycheck budget at the new price and update the reservation.', 'Revise')) await attempt(() => rewards.reviseAllocation(a.id, today), 'Allocation revised'); }}>Revise allocation</Button></Callout>}
            {isProv && <p className="muted tiny">Made offline or not yet confirmed by the shared database. Points and budget are validated there before the purchase can be confirmed.</p>}
            <div className="row" style={{ marginTop: 8 }}>
              <Button small variant="primary" disabled={isProv} onClick={async () => { if (await ask('Confirm purchase?', `Mark ${reward?.name ?? a.name} as bought. ${res?.points ?? 0} reserved points become spent.`, 'Confirm purchase')) await attempt(() => rewards.confirmPurchase(a.id, today), 'Purchase confirmed'); }}>I bought it</Button>
              <Button small onClick={async () => { if (await ask('Cancel allocation?', 'Reserved points return to your available balance and the budget line is removed.', 'Cancel allocation', true)) await attempt(() => rewards.cancelAllocation(a.id, today), 'Allocation cancelled'); }}>Cancel allocation</Button>
            </div>
          </Card>
        );
      })}
      {element}
    </div>
  );
}
