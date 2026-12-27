import { useMemo, useState } from 'react';
import { useApp } from '../context';
import { TreeIcon } from '../icons';
import {
  Badge, BarList, Button, Callout, Card, DateInput, Empty, Field, LineChart, Modal, MoneyInput, PercentInput,
  Select, Stat, Tabs, TextArea, TextInput, Toggle, attempt, fmtDate, useConfirm,
} from '../components';
import { computeMetrics, overAllocatedAccounts, ytdBaseline, changeBetween, snapshotsInRange } from '../../domain/metrics';
import { unallocatedBalance } from '../../domain/goals';
import { addMonths } from '../../domain/dates';
import { bpsToPercent } from '../../domain/money';
import { isDebtType, type FinancialAccount, type SavingsFund } from '../../domain/types';
import { deleteAccount, deleteFund, saveAccount, saveFund, startReview } from '../../services/finance';
import { nowIso, uid } from '../../db/repo';
import { ACCOUNT_TYPES, accountTypeLabel } from '../util';

type Tab = 'overview' | 'accounts' | 'funds' | 'history';

export function Treasury() {
  const { data, sub, go } = useApp();
  const tab: Tab = sub === 'accounts' || sub === 'funds' || sub === 'history' ? sub : 'overview';
  return (
    <div>
      <div className="page-head">
        <div>
          <h1><span className="sym"><TreeIcon size={26} /></span>{data.settings.moduleNames.treasury}</h1>
          <p>Your balances, debts and savings, and how they change over time.</p>
        </div>
        <ReviewButton />
      </div>
      <Tabs<Tab> value={tab} onChange={(t) => go('treasury', t)} tabs={[
        { value: 'overview', label: 'Overview' }, { value: 'accounts', label: 'Accounts' }, { value: 'funds', label: 'Savings funds' },
        { value: 'history', label: 'History' },
      ]} />
      {tab === 'overview' && <Overview />}
      {tab === 'accounts' && <Accounts />}
      {tab === 'funds' && <Funds />}
      {tab === 'history' && <History />}
    </div>
  );
}

export function ReviewButton() {
  const { data, today, go } = useApp();
  const active = !!data.settings.activeReviewId;
  return (
    <Button variant="primary" onClick={async () => { if (!active) await attempt(() => startReview(today)); go('review'); }}>
      {active ? 'Resume financial review' : 'Begin financial review'}
    </Button>
  );
}

function Overview() {
  const { data, money, go, today } = useApp();
  const m = useMemo(() => computeMetrics({ accounts: data.accounts, funds: data.funds }), [data]);
  const over = overAllocatedAccounts(data.accounts, data.funds);
  const ytd = ytdBaseline(data.snapshots, Number(today.slice(0, 4)));
  const ytdChange = ytd.snapshot ? changeBetween(ytd.snapshot, { metrics: m }) : null;
  const debts = data.accounts.filter((a) => a.active && isDebtType(a.type));
  const lastConfirmed = data.accounts.filter((a) => a.active).map((a) => a.balanceDate).sort()[0];

  if (!data.accounts.length) {
    return <Card><Empty action={<Button variant="primary" onClick={() => go('treasury', 'accounts')}>Add your first account</Button>}>No accounts yet. Add checking, savings and debt accounts to begin.</Empty></Card>;
  }
  return (
    <div className="stack">
      {over.map((o) => <Callout key={o.accountId} tone="info" title="Savings funds exceed balance">Funds in {o.accountName} total {money(o.allocated)} but the balance is {money(o.balance)}. Adjust them in Savings funds.</Callout>)}
      <div className="grid-4">
        <Stat label="Total debt" value={money(m.totalDebt)} />
        <Stat label="Cash (checking)" value={money(m.cash)} />
        <Stat label="Savings" value={money(m.savings)} hint="Funds are allocations within this" />
        <Stat label="Net worth" value={money(m.netWorth)} />
        <Stat label="Emergency fund" value={money(m.emergencyFund)} />
        <Stat label="Debt accounts" value={String(debts.filter((a) => a.balance > 0).length)} />
      </div>
      {lastConfirmed && <p className="muted small">Oldest balance date: {fmtDate(lastConfirmed)}. Debt-to-income, emergency coverage and cash-flow figures aren't shown because Aurum doesn't track expenses.</p>}
      <div className="grid-2">
        <Card title="Year-to-date change" symbol="✧" subtitle={ytd.disclosure}>
          {ytdChange ? (
            <div className="grid-3">
              <Stat label={ytdChange.debtReduction >= 0 ? 'Debt reduced' : 'Debt increased'} value={money(Math.abs(ytdChange.debtReduction))} tone={ytdChange.debtReduction > 0 ? 'good' : undefined} />
              <Stat label={ytdChange.savingsGrowth >= 0 ? 'Savings growth' : 'Savings change'} value={money(ytdChange.savingsGrowth)} tone={ytdChange.savingsGrowth > 0 ? 'good' : undefined} />
              <Stat label="Net worth change" value={money(ytdChange.netWorthChange)} />
            </div>
          ) : <Empty>Finalise a financial review to begin tracking change.</Empty>}
        </Card>
        <Card title="Debts" symbol="⛓">
          {debts.length ? (
            <BarList format={(v) => money(v)} rows={debts.map((a) => ({ label: a.name, value: a.balance, color: 'var(--el-fire)' }))} />
          ) : <Empty>No debt accounts.</Empty>}
        </Card>
      </div>
      <Card title="Debt & savings over time" symbol="☊" actions={<Button small variant="ghost" onClick={() => go('treasury', 'history')}>Full history</Button>}>
        <HistoryChart />
      </Card>
    </div>
  );
}

function HistoryChart({ from, to }: { from?: string; to?: string }) {
  const { data, money } = useApp();
  const snaps = from && to ? snapshotsInRange(data.snapshots, from, to) : data.snapshots;
  return (
    <LineChart ariaLabel="Debt, savings and net worth by review date" format={(v) => money(Math.round(v)).replace(/\.\d\d$/, '')} series={[
      { name: 'Total debt', color: 'var(--el-fire)', points: snaps.map((s) => ({ x: s.effectiveDate, y: s.metrics.totalDebt })) },
      { name: 'Savings', color: 'var(--el-water)', points: snaps.map((s) => ({ x: s.effectiveDate, y: s.metrics.savings })) },
      { name: 'Net worth', color: 'var(--accent)', dashed: true, points: snaps.map((s) => ({ x: s.effectiveDate, y: s.metrics.netWorth })) },
    ]} />
  );
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

function Accounts() {
  const { data, money } = useApp();
  const [editing, setEditing] = useState<FinancialAccount | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const groups: [string, (a: FinancialAccount) => boolean][] = [
    ['Cash', (a) => a.type === 'checking'], ['Savings', (a) => a.type === 'savings'], ['Debts', (a) => isDebtType(a.type)],
  ];
  const visible = data.accounts.filter((a) => showInactive || a.active);
  return (
    <div className="stack">
      <div className="row-between">
        <Toggle checked={showInactive} onChange={setShowInactive} label="Show inactive" />
        <Button variant="primary" onClick={() => setEditing(newAccount('checking'))}>Add account</Button>
      </div>
      {groups.map(([label, test]) => {
        const list = visible.filter(test);
        return (
          <Card key={label} title={label}>
            {list.length ? (
              <div className="list">
                {list.map((a) => (
                  <div key={a.id} className="list-item clickable" onClick={() => setEditing(a)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setEditing(a)}>
                    <div className="grow">
                      <div className="title-line">{a.name} {!a.active && <Badge>Inactive</Badge>}</div>
                      <div className="muted small">
                        {accountTypeLabel(a.type)} · as of {fmtDate(a.balanceDate)}
                        {isDebtType(a.type) && a.aprBps !== undefined && ` · ${bpsToPercent(a.aprBps)}% APR`}
                        {a.promoExpires && ` · promo ${bpsToPercent(a.promoAprBps)}% until ${fmtDate(a.promoExpires)}`}
                      </div>
                    </div>
                    <div className="num right">
                      <div>{money(a.balance)}</div>
                      {isDebtType(a.type) && a.balance < 0 && <div className="tiny muted">credit owed to you</div>}
                      {a.type === 'savings' && <div className="tiny muted">{money(unallocatedBalance(a, data.funds))} unallocated</div>}
                    </div>
                  </div>
                ))}
              </div>
            ) : <Empty>No {label.toLowerCase()} accounts.</Empty>}
          </Card>
        );
      })}
      {editing && <AccountEditor account={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

export function newAccount(type: FinancialAccount['type'], today = new Date().toISOString().slice(0, 10)): FinancialAccount {
  return { id: uid(), name: '', type, balance: 0, balanceDate: today, active: true, createdAt: nowIso(), includeInCashPool: type === 'checking' ? true : undefined, purchaseUse: type === 'credit_card' ? 'repayment_only' : undefined };
}

export function AccountEditor({ account, onClose }: { account: FinancialAccount; onClose: () => void }) {
  const { today } = useApp();
  const [a, setA] = useState<FinancialAccount>({ ...account, balanceDate: account.balanceDate || today });
  const exists = useMemo(() => !!account.name, [account]);
  const { ask, element } = useConfirm();
  const set = (p: Partial<FinancialAccount>) => setA((x) => ({ ...x, ...p }));
  const debt = isDebtType(a.type);
  return (
    <Modal open onClose={onClose} wide title={exists ? `Edit ${account.name}` : 'New account'} footer={
      <>
        {exists && <Button variant="danger" onClick={async () => {
          if (await ask('Remove account?', 'Accounts with history or links are deactivated instead of deleted.', 'Remove', true)) {
            if (await attempt(async () => { const r = await deleteAccount(a.id); return r; }, 'Account removed')) onClose();
          }
        }}>Remove</Button>}
        <div className="spacer" />
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={async () => { if (await attempt(() => saveAccount(a), 'Account saved')) onClose(); }}>Save</Button>
      </>
    }>
      <div className="form-grid">
        <Field label="Account name"><TextInput value={a.name} onChange={(v) => set({ name: v })} placeholder="e.g. Everyday checking" /></Field>
        <Field label="Type"><Select value={a.type} onChange={(v) => set({ type: v })} options={ACCOUNT_TYPES} /></Field>
        <Field label={debt ? 'Amount owed' : 'Current balance'} hint={debt ? 'Enter a negative amount for a credit balance owed to you.' : undefined}>
          <MoneyInput value={a.balance} onChange={(c) => set({ balance: c ?? 0 })} allowNegative />
        </Field>
        <Field label="Balance effective date"><DateInput value={a.balanceDate} onChange={(v) => set({ balanceDate: v })} /></Field>
        {debt && (
          <>
            <Field label="APR"><PercentInput bps={a.aprBps} onChange={(v) => set({ aprBps: v })} /></Field>
            <Field label="Interest rate type"><Select value={a.rateType ?? 'fixed'} onChange={(v) => set({ rateType: v })} options={[{ value: 'fixed', label: 'Fixed' }, { value: 'variable', label: 'Variable' }]} /></Field>
            <Field label="Promotional APR"><PercentInput bps={a.promoAprBps} onChange={(v) => set({ promoAprBps: v })} /></Field>
            <Field label="Promotion expires"><DateInput value={a.promoExpires} onChange={(v) => set({ promoExpires: v || undefined })} /></Field>
            {a.promoExpires && (
              <>
                <Field label="Promotion type"><Select value={a.promoType ?? 'standard'} onChange={(v) => set({ promoType: v })} options={[{ value: 'standard', label: 'Ordinary promotional APR' }, { value: 'deferred', label: 'Deferred interest (charged retroactively if unpaid)' }]} /></Field>
                {a.promoType === 'deferred' && (
                  <>
                    <Field label="Promotion start date" hint="Used to estimate accrued deferred interest"><DateInput value={a.promoStartDate} onChange={(v) => set({ promoStartDate: v || undefined })} /></Field>
                    <Field label="Accrued deferred interest (from statement)" hint="Optional; more accurate than the estimate"><MoneyInput value={a.deferredAccruedInterest} onChange={(c) => set({ deferredAccruedInterest: c })} /></Field>
                  </>
                )}
              </>
            )}
            {a.type === 'credit_card' && (
              <>
                <Field label="Credit limit"><MoneyInput value={a.creditLimit} onChange={(c) => set({ creditLimit: c })} /></Field>
              </>
            )}
          </>
        )}
        <div className="full"><Toggle checked={a.active} onChange={(v) => set({ active: v })} label="Active" /></div>
        <Field label="Notes"><TextArea value={a.notes} onChange={(v) => set({ notes: v })} /></Field>
      </div>
      {element}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Virtual savings funds
// ---------------------------------------------------------------------------

function Funds() {
  const { data, money } = useApp();
  const [editing, setEditing] = useState<SavingsFund | null>(null);
  const savings = data.accounts.filter((a) => a.active && a.type === 'savings');
  if (!savings.length) return <Card><Empty>Add a savings account first; funds are allocations inside a savings account.</Empty></Card>;
  return (
    <div className="stack">
      <Callout tone="info">Virtual funds divide a savings balance into purposes. They are not extra money: totals and goals use the account balance once.</Callout>
      {savings.map((acct) => {
        const funds = data.funds.filter((f) => f.accountId === acct.id && f.active);
        const un = unallocatedBalance(acct, data.funds);
        return (
          <Card key={acct.id} title={acct.name} subtitle={`Balance ${money(acct.balance)} as of ${fmtDate(acct.balanceDate)}`}
            actions={<Button small variant="primary" onClick={() => setEditing({ id: uid(), accountId: acct.id, name: '', balance: 0, isEmergency: false, active: true })}>Add fund</Button>}>
            <div className="list">
              {funds.map((f) => (
                <div key={f.id} className="list-item clickable" role="button" tabIndex={0} onClick={() => setEditing(f)}>
                  <div className="grow"><div className="title-line">{f.name} {f.isEmergency && <Badge tone="info">Emergency fund</Badge>}</div>
                    {data.goals.some((g) => g.status === 'active' && g.link.kind === 'fund' && g.link.fundId === f.id) && <div className="muted small">Backs goal: {data.goals.find((g) => g.link.kind === 'fund' && g.link.fundId === f.id)?.name}</div>}
                  </div>
                  <div className="num">{money(f.balance)}</div>
                </div>
              ))}
              <div className="list-item"><div className="grow muted">Unallocated</div><div className="num">{money(un)}</div></div>
            </div>
            {un < 0 && <Callout tone="info" title="Over-allocated">Funds exceed the account balance by {money(-un)}. Adjust fund balances.</Callout>}
          </Card>
        );
      })}
      {editing && <FundEditor fund={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

export function FundEditor({ fund, onClose }: { fund: SavingsFund; onClose: () => void }) {
  const { data, money } = useApp();
  const [f, setF] = useState(fund);
  const acct = data.accounts.find((a) => a.id === f.accountId);
  const exists = data.funds.some((x) => x.id === fund.id);
  const available = acct ? unallocatedBalance(acct, data.funds.filter((x) => x.id !== f.id)) : 0;
  return (
    <Modal open onClose={onClose} title={exists ? `Edit ${fund.name}` : 'New savings fund'} footer={<>
      {exists && <Button variant="danger" onClick={async () => { if (await attempt(() => deleteFund(f.id), 'Fund removed')) onClose(); }}>Remove</Button>}
      <div className="spacer" />
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={async () => { if (await attempt(() => saveFund(f), 'Fund saved')) onClose(); }}>Save</Button>
    </>}>
      <div className="form-grid">
        <Field label="Fund name"><TextInput value={f.name} onChange={(v) => setF({ ...f, name: v })} placeholder="e.g. Christmas fund" /></Field>
        <Field label="Allocated amount" hint={`Up to ${money(available)} available in ${acct?.name}`}><MoneyInput value={f.balance} onChange={(c) => setF({ ...f, balance: c ?? 0 })} /></Field>
        <div className="full"><Toggle checked={f.isEmergency} onChange={(v) => setF({ ...f, isEmergency: v })} label="This is my designated emergency fund" /></div>
        <Field label="Notes"><TextArea value={f.notes} onChange={(v) => setF({ ...f, notes: v })} /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

function History() {
  const { data, money, today } = useApp();
  const [range, setRange] = useState<'3m' | '6m' | '1y' | 'ytd' | 'all' | 'custom'>('1y');
  const [from, setFrom] = useState(addMonths(today, -12));
  const [to, setTo] = useState(today);
  const bounds = range === 'custom' ? [from, to] : range === 'all' ? ['0000-01-01', '9999-12-31'] : range === 'ytd' ? [`${today.slice(0, 4)}-01-01`, today]
    : [addMonths(today, range === '3m' ? -3 : range === '6m' ? -6 : -12), today];
  const snaps = snapshotsInRange(data.snapshots, bounds[0], bounds[1]);
  const first = snaps[0];
  const last = snaps[snaps.length - 1];
  const change = first && last && first !== last ? changeBetween(first, last) : null;
  return (
    <div className="stack">
      <Card title="Historical progress" subtitle="From finalised financial reviews only — no history is invented between reviews.">
        <div className="chips" style={{ marginBottom: 12 }}>
          {(['3m', '6m', '1y', 'ytd', 'all', 'custom'] as const).map((r) => <button key={r} className={`chip ${range === r ? 'active' : ''}`} onClick={() => setRange(r)}>{r === 'ytd' ? 'Year to date' : r === 'all' ? 'All' : r === 'custom' ? 'Custom' : r}</button>)}
        </div>
        {range === 'custom' && <div className="form-grid" style={{ marginBottom: 12 }}><Field label="From"><DateInput value={from} onChange={setFrom} /></Field><Field label="To"><DateInput value={to} onChange={setTo} /></Field></div>}
        <HistoryChart from={bounds[0]} to={bounds[1]} />
        {change ? (
          <div className="grid-3" style={{ marginTop: 12 }}>
            <Stat label={change.debtReduction >= 0 ? 'Debt reduction' : 'Debt increase'} value={money(Math.abs(change.debtReduction))} tone={change.debtReduction > 0 ? 'good' : undefined} hint={`${fmtDate(first.effectiveDate)} → ${fmtDate(last.effectiveDate)}`} />
            <Stat label="Savings change" value={money(change.savingsGrowth)} tone={change.savingsGrowth > 0 ? 'good' : undefined} />
            <Stat label="Net worth change" value={money(change.netWorthChange)} />
          </div>
        ) : <p className="muted small">At least two snapshots in the range are needed to measure change.</p>}
      </Card>
      <Card title="Snapshots">
        {snaps.length ? <div className="table-wrap"><table className="table">
          <thead><tr><th>Effective date</th><th className="num">Cash</th><th className="num">Savings</th><th className="num">Debt</th><th className="num">Net worth</th><th className="num">Emergency</th></tr></thead>
          <tbody>{[...snaps].reverse().map((s) => (
            <tr key={s.id}><td>{fmtDate(s.effectiveDate)}</td><td className="num">{money(s.metrics.cash)}</td><td className="num">{money(s.metrics.savings)}</td><td className="num">{money(s.metrics.totalDebt)}</td><td className="num">{money(s.metrics.netWorth)}</td><td className="num">{money(s.metrics.emergencyFund)}</td></tr>
          ))}</tbody>
        </table></div> : <Empty>No snapshots in this range.</Empty>}
      </Card>
    </div>
  );
}
