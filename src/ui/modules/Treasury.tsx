import { useMemo, useState } from 'react';
import { useApp } from '../context';
import {
  Badge, BarList, Button, Callout, Card, DateInput, Empty, Field, LineChart, Modal, MoneyInput, NumberInput, PercentInput,
  Select, Stat, Tabs, TextArea, TextInput, Toggle, attempt, fmtDate, useConfirm,
} from '../components';
import { computeMetrics, overAllocatedAccounts, ytdBaseline, changeBetween, snapshotsInRange, essentialMonthlyExpenses, monthlyIncome } from '../../domain/metrics';
import { simulateDebts, type Strategy } from '../../domain/debt';
import { unallocatedBalance } from '../../domain/goals';
import { addMonths } from '../../domain/dates';
import { bpsToPercent } from '../../domain/money';
import { isDebtType, type FinancialAccount, type SavingsFund } from '../../domain/types';
import { deleteAccount, deleteFund, saveAccount, saveFund, startReview } from '../../services/finance';
import { mutate, nowIso, uid } from '../../db/repo';
import { db } from '../../db/db';
import { ACCOUNT_TYPES, accountTypeLabel, pct } from '../util';

type Tab = 'overview' | 'accounts' | 'funds' | 'debt' | 'history';

export function Treasury() {
  const { data, sub, go } = useApp();
  const tab = (sub as Tab) ?? 'overview';
  return (
    <div>
      <div className="page-head">
        <div>
          <h1><span className="sym">🜃</span>{data.settings.moduleNames.treasury}</h1>
          <p>Financial command centre — your confirmed position and its trajectory.</p>
        </div>
        <ReviewButton />
      </div>
      <Tabs<Tab> value={tab} onChange={(t) => go('treasury', t)} tabs={[
        { value: 'overview', label: 'Overview' }, { value: 'accounts', label: 'Accounts' }, { value: 'funds', label: 'Savings funds' },
        { value: 'debt', label: 'Debt plan' }, { value: 'history', label: 'History' },
      ]} />
      {tab === 'overview' && <Overview />}
      {tab === 'accounts' && <Accounts />}
      {tab === 'funds' && <Funds />}
      {tab === 'debt' && <DebtPlan />}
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
  const { data, plan, money, go, today } = useApp();
  const m = useMemo(() => computeMetrics({
    accounts: data.accounts, funds: data.funds, income: data.incomeSchedules, expenses: data.expenseSchedules,
    includeDebtMinimumsInEssential: data.settings.includeDebtMinimumsInEssential, availableSpending: plan.forecast.availableSpending,
  }), [data, plan]);
  const ess = essentialMonthlyExpenses(data.expenseSchedules, data.accounts, data.settings.includeDebtMinimumsInEssential);
  const gross = monthlyIncome(data.incomeSchedules, 'gross');
  const over = overAllocatedAccounts(data.accounts, data.funds);
  const ytd = ytdBaseline(data.snapshots, Number(today.slice(0, 4)));
  const ytdChange = ytd.snapshot ? changeBetween(ytd.snapshot, { metrics: m }) : null;
  const f = plan.forecast;

  if (!data.accounts.length) {
    return <Card><Empty action={<Button variant="primary" onClick={() => go('treasury', 'accounts')}>Add your first account</Button>}>No accounts yet. Add checking, savings and debt accounts to begin.</Empty></Card>;
  }
  return (
    <div className="stack">
      {f.stale && <Callout tone="warn" title="Balances are out of date">Your cash balances were last confirmed {fmtDate(f.asOf)}. Begin a financial review so forecasts use current figures.</Callout>}
      {over.map((o) => <Callout key={o.accountId} tone="bad" title="Savings funds exceed balance">Funds in {o.accountName} total {money(o.allocated)} but the balance is {money(o.balance)}. Reduce allocations in Savings funds.</Callout>)}
      {f.affordabilityBlocked && f.ok && <Callout tone="warn" title="Spending capacity unconfirmed">Essential variable expenses are missing amounts. <a href="#/oracle">Enter them in the Oracle</a>.</Callout>}
      <div className="grid-4">
        <Stat label="Available spending" value={f.affordabilityBlocked ? '—' : money(m.availableSpending)} hint="After bills, goals, rewards & cushion through 3 paychecks" tone={f.shortfalls.length ? 'bad' : undefined} />
        <Stat label="Total debt" value={money(m.totalDebt)} tone={m.totalDebt > 0 ? undefined : 'good'} />
        <Stat label="Cash (checking)" value={money(m.cash)} />
        <Stat label="Savings" value={money(m.savings)} hint="Funds are allocations within this" />
        <Stat label="Emergency coverage" value={m.emergencyCoverageMonths === null ? '—' : `${m.emergencyCoverageMonths.toFixed(1)} mo`}
          hint={m.emergencyCoverageMonths === null ? (ess.amount ? 'Designate an emergency fund' : 'Add essential expenses') : `${money(m.emergencyFund)} ÷ ${money(ess.amount)}/mo essentials`} />
        <Stat label="Debt-to-income" value={pct(m.debtToIncome, 1)} hint={m.debtToIncome === null ? 'Enter gross income on your salary' : 'Required debt payments ÷ gross monthly income'}
          tone={m.debtToIncome !== null && m.debtToIncome > 0.36 ? 'warn' : undefined} />
        <Stat label="Planned monthly cash flow" value={money(m.plannedMonthlyCashFlow)} hint="Estimated from schedules, not transactions" tone={(m.plannedMonthlyCashFlow ?? 0) < 0 ? 'bad' : undefined} />
        <Stat label="Net worth" value={money(m.netWorth)} />
      </div>
      {ess.missing.length > 0 && <p className="muted small">Essential expenses without amounts (excluded from coverage): {ess.missing.join(', ')}.</p>}
      {gross.missingGross && <p className="muted small">Some income has no gross amount; debt-to-income uses only schedules with gross figures.</p>}
      <div className="grid-2">
        <Card title="Year-to-date progress" symbol="✧" subtitle={ytd.disclosure}>
          {ytdChange ? (
            <div className="grid-3">
              <Stat label={ytdChange.debtReduction >= 0 ? 'Debt reduced' : 'Debt increased'} value={money(Math.abs(ytdChange.debtReduction))} tone={ytdChange.debtReduction >= 0 ? 'good' : 'bad'} />
              <Stat label={ytdChange.savingsGrowth >= 0 ? 'Savings growth' : 'Savings decline'} value={money(Math.abs(ytdChange.savingsGrowth))} tone={ytdChange.savingsGrowth >= 0 ? 'good' : 'bad'} />
              <Stat label="Net worth change" value={money(ytdChange.netWorthChange)} tone={ytdChange.netWorthChange >= 0 ? 'good' : 'bad'} />
            </div>
          ) : <Empty>Finalise a financial review to begin tracking progress.</Empty>}
        </Card>
        <Card title="Debts" symbol="⛓">
          {data.accounts.filter((a) => a.active && isDebtType(a.type)).length ? (
            <BarList format={(v) => money(v)} rows={data.accounts.filter((a) => a.active && isDebtType(a.type)).map((a) => ({ label: a.name, value: a.balance, color: 'var(--el-fire)' }))} />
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
                        {a.type === 'credit_card' && ` · ${a.purchaseUse === 'planned_purchases' ? 'available for planned purchases' : 'repayment only'}`}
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
        <Field label="Type"><Select value={a.type} onChange={(v) => set({ type: v, includeInCashPool: v === 'checking' ? true : v === 'savings' ? false : undefined, purchaseUse: v === 'credit_card' ? a.purchaseUse ?? 'repayment_only' : undefined })} options={ACCOUNT_TYPES} /></Field>
        <Field label={debt ? 'Amount owed' : 'Current balance'} hint={debt ? 'Enter a negative amount for a credit balance owed to you.' : undefined}>
          <MoneyInput value={a.balance} onChange={(c) => set({ balance: c ?? 0 })} allowNegative />
        </Field>
        <Field label="Balance effective date"><DateInput value={a.balanceDate} onChange={(v) => set({ balanceDate: v })} /></Field>
        {(a.type === 'checking' || a.type === 'savings') && (
          <div className="full"><Toggle checked={a.type === 'checking' ? a.includeInCashPool !== false : !!a.includeInCashPool} onChange={(v) => set({ includeInCashPool: v })}
            label={a.type === 'checking' ? 'Use as operating cash in forecasts' : 'Treat as operating cash (not recommended — savings are normally restricted)'} /></div>
        )}
        {debt && (
          <>
            <Field label="APR"><PercentInput bps={a.aprBps} onChange={(v) => set({ aprBps: v })} /></Field>
            <Field label="Interest rate type"><Select value={a.rateType ?? 'fixed'} onChange={(v) => set({ rateType: v })} options={[{ value: 'fixed', label: 'Fixed' }, { value: 'variable', label: 'Variable' }]} /></Field>
            <Field label={a.type === 'bnpl' || a.type === 'car_loan' || a.type === 'personal_loan' ? 'Scheduled payment' : 'Minimum payment'}>
              <MoneyInput value={a.minimumPayment} onChange={(c) => set({ minimumPayment: c })} />
            </Field>
            <Field label="Payment frequency"><Select value={a.paymentFrequency ?? 'monthly'} onChange={(v) => set({ paymentFrequency: v })} options={[{ value: 'monthly', label: 'Monthly' }, { value: 'biweekly', label: 'Every two weeks' }, { value: 'weekly', label: 'Weekly' }]} /></Field>
            <Field label="Next payment due date"><DateInput value={a.nextPaymentDate} onChange={(v) => set({ nextPaymentDate: v || undefined })} /></Field>
            {(a.type === 'bnpl' || a.type === 'car_loan' || a.type === 'personal_loan') && (
              <Field label="Remaining scheduled instalments" hint="Leave empty if not a fixed schedule"><NumberInput value={a.remainingInstalments} min={0} onChange={(v) => set({ remainingInstalments: v })} /></Field>
            )}
            <Field label="Interest calculation" hint="How the lender charges interest">
              <Select value={a.interestMethod ?? (a.type === 'bnpl' ? 'none' : a.type === 'credit_card' ? 'daily_compound' : 'simple_daily')} onChange={(v) => set({ interestMethod: v })} options={[
                { value: 'daily_compound', label: 'Daily compounding (most cards)' }, { value: 'simple_daily', label: 'Simple daily interest (most loans)' },
                { value: 'monthly', label: 'Monthly (APR ÷ 12)' }, { value: 'none', label: 'No interest' },
              ]} />
            </Field>
            <Field label="Repayment priority" hint="Used by the custom repayment order (1 = first)"><NumberInput value={a.repaymentPriority} min={1} onChange={(v) => set({ repaymentPriority: v })} /></Field>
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
                <Field label="Use"><Select value={a.purchaseUse ?? 'repayment_only'} onChange={(v) => set({ purchaseUse: v })} options={[{ value: 'repayment_only', label: 'Repayment only' }, { value: 'planned_purchases', label: 'Available for planned purchases' }]} /></Field>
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
              <div className="list-item"><div className="grow muted">Unallocated</div><div className={`num ${un < 0 ? 'neg' : ''}`}>{money(un)}</div></div>
            </div>
            {un < 0 && <Callout tone="bad" title="Over-allocated">Funds exceed the account balance by {money(-un)}. Reduce fund balances.</Callout>}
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
// Debt plan
// ---------------------------------------------------------------------------

const STRATEGIES: { value: Strategy; label: string }[] = [
  { value: 'avalanche', label: 'Avalanche — highest rate first' },
  { value: 'snowball', label: 'Snowball — smallest balance first' },
  { value: 'custom', label: 'Custom order (priority numbers)' },
  { value: 'minimum', label: 'Minimum payments only' },
];

export function DebtPlan() {
  const { data, money, today } = useApp();
  const [extra, setExtra] = useState<number | undefined>(data.settings.extraDebtMonthly);
  const strategy = data.settings.debtStrategy;
  const debts = data.accounts.filter((a) => a.active && isDebtType(a.type) && a.balance > 0);
  const sims = useMemo(() => {
    const out: Record<Strategy, ReturnType<typeof simulateDebts>> = {} as any;
    for (const s of ['avalanche', 'snowball', 'custom', 'minimum'] as Strategy[]) {
      out[s] = simulateDebts(debts, { startDate: today, strategy: s, extraMonthly: s === 'minimum' ? 0 : extra ?? 0 });
    }
    return out;
  }, [debts, today, extra]);
  if (!debts.length) return <Card><Empty>No outstanding debt balances. 🜃</Empty></Card>;
  const sim = sims[strategy];
  const saveSettings = (p: Partial<typeof data.settings>) => attempt(() => mutate(['settings'], async (w) => { const s = (await db.settings.get('app'))!; await w.put('settings', { ...s, ...p }); }));
  return (
    <div className="stack">
      <Card title="Repayment strategy" symbol="⛓" subtitle="Required payments are always made first; extra money goes to debts in strategy order, and freed-up payments roll over.">
        <div className="form-grid">
          <Field label="Strategy"><Select value={strategy} onChange={(v) => saveSettings({ debtStrategy: v as any })} options={STRATEGIES.filter((s) => s.value !== 'minimum')} /></Field>
          <Field label="Extra paid toward debt each month" hint="Used for projections only — it is not added to your budget automatically.">
            <MoneyInput value={extra} onChange={(c) => { setExtra(c); saveSettings({ extraDebtMonthly: c ?? 0 }); }} />
          </Field>
        </div>
      </Card>
      <Card title="Projected payoff (estimates)">
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Debt</th><th className="num">Balance</th><th>Payoff</th><th className="num">Est. interest</th></tr></thead>
          <tbody>
            {sim.debts.map((d) => (
              <tr key={d.accountId}>
                <td>{d.name}{d.notes.map((n, i) => <div key={i} className="tiny muted">⚠ {n}</div>)}</td>
                <td className="num">{money(d.startBalance)}</td>
                <td>{d.neverPaysOff ? <Badge tone="bad">Not paying off</Badge> : fmtDate(d.payoffDate)}</td>
                <td className="num">{money(d.totalInterest)}</td>
              </tr>
            ))}
            <tr className="total"><td>All debts</td><td className="num">{money(debts.reduce((s, d) => s + d.balance, 0))}</td><td>{sim.debtFreeDate ? `Debt-free ${fmtDate(sim.debtFreeDate)}` : '—'}</td><td className="num">{money(sim.totalInterest)}</td></tr>
          </tbody>
        </table></div>
        <LineChart ariaLabel="Projected total debt balance" format={(v) => money(Math.round(v)).replace(/\.\d\d$/, '')} series={[
          { name: STRATEGIES.find((s) => s.value === strategy)!.label.split(' —')[0], color: 'var(--accent)', points: [{ x: today, y: debts.reduce((s, d) => s + d.balance, 0) }, ...sim.schedule.filter((_, i) => i % 3 === 2).map((r) => ({ x: r.date, y: r.totalBalance }))].slice(0, 80) },
          { name: 'Minimum only', color: 'var(--el-fire)', dashed: true, points: [{ x: today, y: debts.reduce((s, d) => s + d.balance, 0) }, ...sims.minimum.schedule.filter((_, i) => i % 3 === 2).map((r) => ({ x: r.date, y: r.totalBalance })).filter((p) => p.x <= addMonths(today, 240))].slice(0, 80) },
        ]} />
        {sim.notes.map((n, i) => <p key={i} className="muted small">{n}</p>)}
      </Card>
      <Card title="Compare strategies">
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Strategy</th><th>Debt-free</th><th className="num">Total interest</th></tr></thead>
          <tbody>{STRATEGIES.map((s) => (
            <tr key={s.value}><td>{s.label}</td><td>{sims[s.value].debtFreeDate ? fmtDate(sims[s.value].debtFreeDate) : 'Not within 50 years'}</td><td className="num">{money(sims[s.value].totalInterest)}</td></tr>
          ))}</tbody>
        </table></div>
      </Card>
    </div>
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
            <Stat label={change.debtReduction >= 0 ? 'Debt reduction' : 'Debt INCREASE'} value={money(Math.abs(change.debtReduction))} tone={change.debtReduction >= 0 ? 'good' : 'bad'} hint={`${fmtDate(first.effectiveDate)} → ${fmtDate(last.effectiveDate)}`} />
            <Stat label="Savings growth" value={money(change.savingsGrowth)} tone={change.savingsGrowth >= 0 ? 'good' : 'bad'} />
            <Stat label="Net worth change" value={money(change.netWorthChange)} tone={change.netWorthChange >= 0 ? 'good' : 'bad'} />
          </div>
        ) : <p className="muted small">At least two snapshots in the range are needed to measure change.</p>}
      </Card>
      <Card title="Snapshots">
        {snaps.length ? <div className="table-wrap"><table className="table">
          <thead><tr><th>Effective date</th><th className="num">Cash</th><th className="num">Savings</th><th className="num">Debt</th><th className="num">Net worth</th><th className="num">Emergency</th></tr></thead>
          <tbody>{[...snaps].reverse().map((s) => (
            <tr key={s.id}><td>{fmtDate(s.effectiveDate)}</td><td className="num">{money(s.metrics.cash)}</td><td className="num">{money(s.metrics.savings)}</td><td className="num">{money(s.metrics.totalDebt)}</td><td className="num">{money(s.metrics.netWorth)}</td><td className="num">{s.metrics.emergencyCoverageMonths === null ? '—' : `${s.metrics.emergencyCoverageMonths.toFixed(1)} mo`}</td></tr>
          ))}</tbody>
        </table></div> : <Empty>No snapshots in this range.</Empty>}
      </Card>
    </div>
  );
}
