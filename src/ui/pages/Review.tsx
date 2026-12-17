import { useEffect, useState } from 'react';
import { useApp } from '../context';
import { Badge, Button, Callout, Card, DateInput, Empty, Money, MoneyInput, attempt, fmtDate, useConfirm } from '../components';
import * as fin from '../../services/finance';
import { ForecastView } from '../modules/Oracle';
import { FundEditor } from '../modules/Treasury';
import { accountTypeLabel } from '../util';
import { overAllocatedAccounts } from '../../domain/metrics';
import { pointBalances } from '../../domain/points';
import type { SavingsFund } from '../../domain/types';

/**
 * The financial review workflow. Resumable: progress lives in the review
 * record (confirmed accounts, funds reviewed) and the step in session state.
 * Finalising creates exactly one snapshot.
 */

const STEPS = ['Review date', 'Account balances', 'Savings funds', 'Upcoming paychecks', 'Goals', 'Rewards', 'Finalise'] as const;

export function ReviewPage() {
  const { data, today, go } = useApp();
  const review = data.reviews.find((r) => r.id === data.settings.activeReviewId && r.status === 'in_progress');
  const storeKey = review ? `aurum.reviewStep.${review.id}` : '';
  const [step, setStepState] = useState(() => Math.min(STEPS.length - 1, storeKey ? Number(sessionStorage.getItem(storeKey) ?? 0) || 0 : 0));
  const setStep = (n: number) => { setStepState(n); if (storeKey) sessionStorage.setItem(storeKey, String(n)); window.scrollTo({ top: 0 }); };
  const { ask, element } = useConfirm();

  if (!review) {
    const last = [...data.reviews].filter((r) => r.status === 'finalised').sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0];
    return (
      <div>
        <div className="page-head"><div><h1><span className="sym">☿</span>Financial review</h1><p>Update balances, look over the next paychecks and goals. Each finalised review saves one snapshot.</p></div></div>
        <Card>
          <Empty action={<Button variant="primary" onClick={() => attempt(() => fin.startReview(today))}>Begin financial review</Button>}>
            {last ? `Last review: ${fmtDate(last.effectiveDate)}.` : 'No reviews yet.'}
          </Empty>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <div className="page-head">
        <div><h1><span className="sym">☿</span>Financial review</h1><p>Effective {fmtDate(review.effectiveDate)} · started {fmtDate(review.startedAt.slice(0, 10))}. You can leave and resume at any time.</p></div>
        <Button variant="danger" onClick={async () => { if (await ask('Abandon review?', 'Balance updates you already saved stay saved. No snapshot is created.', 'Abandon', true)) { await attempt(() => fin.abandonReview(review.id), 'Review abandoned'); go('treasury'); } }}>Abandon</Button>
      </div>
      <nav className="stepper" aria-label="Review steps">
        {STEPS.map((s, i) => <button key={s} className={`step ${i === step ? 'active' : ''} ${i < step ? 'done' : ''}`} onClick={() => setStep(i)}><span className="n">{i + 1}</span><span className="t">{s}</span></button>)}
      </nav>
      <div style={{ marginTop: 16 }}>
        {step === 0 && <StepDate reviewId={review.id} date={review.effectiveDate} />}
        {step === 1 && <StepBalances reviewId={review.id} />}
        {step === 2 && <StepFunds reviewId={review.id} reviewed={review.reviewedFunds} />}
        {step === 3 && <ForecastView />}
        {step === 4 && <StepGoals />}
        {step === 5 && <StepRewards />}
        {step === 6 && <StepFinalise reviewId={review.id} />}
      </div>
      <div className="row-between" style={{ marginTop: 16 }}>
        <Button disabled={step === 0} onClick={() => setStep(step - 1)}>← Back</Button>
        {step < STEPS.length - 1 && <Button variant="primary" onClick={() => setStep(step + 1)}>Next: {STEPS[step + 1]} →</Button>}
      </div>
      {element}
    </div>
  );
}

function StepDate({ reviewId, date }: { reviewId: string; date: string }) {
  return (
    <Card title="When are these balances from?" subtitle="Usually today. Use an earlier date if you're recording balances you noted before.">
      <div style={{ maxWidth: 260 }}><DateInput value={date} onChange={(v) => v && attempt(() => fin.setReviewDate(reviewId, v))} ariaLabel="Review effective date" /></div>
    </Card>
  );
}

function StepBalances({ reviewId }: { reviewId: string }) {
  const { data } = useApp();
  const review = data.reviews.find((r) => r.id === reviewId)!;
  const accounts = data.accounts.filter((a) => a.active);
  const confirmed = new Set(review.confirmedAccountIds);
  if (!accounts.length) return <Card><Empty>Add accounts in the Treasury first.</Empty></Card>;
  return (
    <Card title="Account balances" subtitle={`${confirmed.size} of ${accounts.length} confirmed. Credit cards and loans: enter the amount owed as a positive number.`}>
      <div className="list">{accounts.map((a) => <BalanceRow key={a.id} reviewId={reviewId} accountId={a.id} confirmed={confirmed.has(a.id)} />)}</div>
    </Card>
  );
}

function BalanceRow({ reviewId, accountId, confirmed }: { reviewId: string; accountId: string; confirmed: boolean }) {
  const { data } = useApp();
  const review = data.reviews.find((r) => r.id === reviewId)!;
  const a = data.accounts.find((x) => x.id === accountId)!;
  const [value, setValue] = useState<number | undefined>(a.balance);
  useEffect(() => setValue(a.balance), [a.balance]);
  const changed = value !== undefined && value !== a.balance;
  return (
    <div className="list-item wrap">
      <div className="grow"><strong>{a.name}</strong><div className="muted small">{accountTypeLabel(a.type)} · last {fmtDate(a.balanceDate)}</div></div>
      <div style={{ width: 170 }}><MoneyInput value={value} onChange={setValue} allowNegative ariaLabel={`${a.name} balance`} /></div>
      {changed
        ? <Button small variant="primary" onClick={async () => { await attempt(async () => { await fin.updateBalance(a.id, value!, review.effectiveDate); await fin.confirmAccountUnchanged(reviewId, a.id); }, `${a.name} updated`); }}>Save</Button>
        : confirmed ? <Badge tone="good">Confirmed</Badge>
          : <Button small onClick={() => attempt(() => fin.confirmAccountUnchanged(reviewId, a.id))}>Unchanged</Button>}
    </div>
  );
}

function StepFunds({ reviewId, reviewed }: { reviewId: string; reviewed: boolean }) {
  const { data, money } = useApp();
  const [editing, setEditing] = useState<SavingsFund | null>(null);
  const over = overAllocatedAccounts(data.accounts, data.funds);
  const funds = data.funds.filter((f) => f.active);
  return (
    <Card title="Savings funds" subtitle="Funds are labels on real account balances. They never add money.">
      {over.map((o) => <Callout key={o.accountId} tone="info" title={`${o.accountName} is over-allocated`}>Funds exceed the balance by {money(o.over)}. Adjust a fund before finalising.</Callout>)}
      {funds.length ? <div className="list">{funds.map((f) => (
        <div key={f.id} className="list-item"><div className="grow"><strong>{f.name}</strong>{f.isEmergency && <Badge tone="info">Emergency</Badge>}<div className="muted small">in {data.accounts.find((a) => a.id === f.accountId)?.name}</div></div><Money c={f.balance} /><Button small onClick={() => setEditing(f)}>Adjust</Button></div>
      ))}</div> : <Empty>No savings funds.</Empty>}
      <div className="row" style={{ marginTop: 10 }}>
        {reviewed ? <Badge tone="good">Funds reviewed</Badge> : <Button variant="primary" onClick={() => attempt(() => fin.markFundsReviewed(reviewId))}>Funds look right</Button>}
      </div>
      {editing && <FundEditor fund={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function StepGoals() {
  const { plan, money, go } = useApp();
  const active = plan.goals.filter((g) => g.goal.status === 'active');
  return (
    <Card title="Goals" subtitle="Progress updates from linked balances. Financial goals never award points." actions={<Button small onClick={() => go('destiny')}>Open Destiny Map</Button>}>
      {active.length ? <div className="list">{active.map((a) => (
        <div key={a.goal.id} className="list-item"><div className="grow"><strong>{a.goal.name}</strong><div className="muted small">{`${money(a.progress)} of ${money(a.goal.targetAmount)}`}</div></div>
          <Badge tone={a.linked ? 'info' : 'neutral'}>{a.linked ? 'Linked' : 'Not Linked'}</Badge>
          {a.contribution > 0 && <span className="num small">{money(a.contribution)}/paycheck</span>}</div>
      ))}</div> : <Empty>No active goals.</Empty>}
    </Card>
  );
}

function StepRewards() {
  const { data, go, money } = useApp();
  const p = pointBalances(data.ledger);
  const planned = data.allocations.filter((a) => a.kind === 'reward' && a.status === 'planned');
  return (
    <Card title="Rewards" subtitle={`${p.available} points available · ${p.reserved} reserved`} actions={<Button small onClick={() => go('bazaar')}>Open Bazaar</Button>}>
      {planned.length ? <div className="list">{planned.map((a) => <div key={a.id} className="list-item"><div className="grow">{a.name}<div className="muted small">Paycheck {fmtDate(a.fundingPayday)}</div></div><span className="num">{money(a.amount)}</span></div>)}</div> : <p className="muted small">No rewards currently budgeted.</p>}
    </Card>
  );
}

function StepFinalise({ reviewId }: { reviewId: string }) {
  const { data, today, go } = useApp();
  const [check, setCheck] = useState<fin.FinaliseCheck | null>(null);
  useEffect(() => { fin.checkFinalise(reviewId).then(setCheck); }, [reviewId, data]);
  return (
    <Card title="Finalise review" subtitle="Saves one snapshot of every balance and metric, dated to the review.">
      {check && !check.ok && <Callout tone="info" title="Before finalising">{check.problems.map((p, i) => <div key={i}>{p}</div>)}</Callout>}
      {check?.ok && <Callout tone="good" title="Ready">All accounts are confirmed.</Callout>}
      <Button variant="primary" disabled={!check?.ok} onClick={async () => { if (await attempt(() => fin.finaliseReview(reviewId, today), 'Review finalised · snapshot saved')) go('treasury', 'history'); }}>Finalise and save snapshot</Button>
      <p className="muted tiny" style={{ marginTop: 8 }}>Snapshots are permanent. Paychecks that had arrived were recorded in Oracle → Completed when the review began.</p>
    </Card>
  );
}
