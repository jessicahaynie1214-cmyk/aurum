import { useState } from 'react';
import { useApp } from '../context';
import { Badge, Button, Callout, Card, Field, MoneyInput, Money, TextInput, attempt } from '../components';
import { updateSettings } from '../../services/settings';
import { THEME_PRESETS } from '../../services/defaults';
import { DB_MODE_KEY, isDemo } from '../../db/db';
import { AccountEditor, FundEditor, newAccount } from '../modules/Treasury';
import { IncomeEditor, ExpenseEditor, newIncome, newExpense } from '../modules/Oracle';
import { accountTypeLabel, expenseKindLabel, ACCOUNT_TYPES } from '../util';
import { uid } from '../../db/repo';
import type { ExpenseSchedule, FinancialAccount, IncomeSchedule, SavingsFund } from '../../domain/types';

/**
 * Guided setup. Resumable (the step is stored in settings, so it also
 * resumes on another device), every step can be skipped, and the app starts
 * empty: nothing financial is invented.
 */
const STEPS = ['Welcome', 'Personalise', 'Accounts', 'Pay schedule', 'Recurring expenses', 'Savings funds', 'Cushion & points', 'Done'];

export function SetupPage() {
  const { data } = useApp();
  const step = Math.min(data.settings.setupStep ?? 0, STEPS.length - 1);
  const go = (n: number) => attempt(() => updateSettings({ setupStep: n }));
  const finish = () => attempt(async () => { await updateSettings({ setupComplete: true, setupStep: 0 }); location.hash = '#/treasury'; }, 'Setup complete');
  return (
    <div className="setup">
      <div className="page-head"><div><h1><span className="sym">✧</span>Set up {data.settings.appName}</h1><p>Step {step + 1} of {STEPS.length}: {STEPS[step]}. You can skip any step and return later from the menu.</p></div>
        <Button variant="ghost" onClick={finish}>Skip setup</Button></div>
      <div className="progress" aria-hidden><div style={{ width: `${(step / (STEPS.length - 1)) * 100}%` }} /></div>
      <div style={{ marginTop: 16 }}>
        {step === 0 && <Welcome next={() => go(1)} />}
        {step === 1 && <Personalise />}
        {step === 2 && <Accounts />}
        {step === 3 && <Pay />}
        {step === 4 && <Expenses />}
        {step === 5 && <Funds />}
        {step === 6 && <CushionPoints />}
        {step === 7 && <Card title="You're ready"><p>Begin a financial review from the Treasury whenever you update balances. Add projects and rewards in the Grimoire and the Bazaar.</p><Button variant="primary" onClick={finish}>Open {data.settings.appName}</Button></Card>}
      </div>
      {step > 0 && step < 7 && (
        <div className="row-between" style={{ marginTop: 16 }}>
          <Button onClick={() => go(step - 1)}>← Back</Button>
          <div className="row"><Button variant="ghost" onClick={() => go(step + 1)}>Skip</Button><Button variant="primary" onClick={() => go(step + 1)}>Continue →</Button></div>
        </div>
      )}
    </div>
  );
}

function Welcome({ next }: { next: () => void }) {
  const { today } = useApp();
  if (isDemo()) {
    return (
      <Card title="Demonstration mode" subtitle="A separate database with fictional data. Your own data is untouched.">
        <div className="row">
          <Button variant="primary" onClick={() => attempt(async () => { const { loadDemoData } = await import('../../services/demo'); await loadDemoData(today); location.hash = '#/treasury'; }, 'Demo data loaded')}>Load demo data</Button>
          <Button onClick={() => { localStorage.setItem(DB_MODE_KEY, 'real'); location.reload(); }}>Back to my data</Button>
        </div>
      </Card>
    );
  }
  return (
    <div className="grid-2">
      <Card title="Start fresh" subtitle="Enter your own accounts, pay schedule and bills. Nothing is pre-filled."><Button variant="primary" onClick={next}>Start setup</Button></Card>
      <Card title="Already use Aurum on another device?" subtitle="Connect to your Supabase project and download your shared dataset."><Button onClick={() => { location.hash = '#/sync'; }}>Connect devices</Button></Card>
      <Card title="Restore a backup file" subtitle="Bring back data from an Aurum backup (.json)."><Button onClick={() => { location.hash = '#/backup'; }}>Restore backup</Button></Card>
      <Card title="Just looking?" subtitle="Explore with fictional demo data kept in a separate database."><Button onClick={() => { localStorage.setItem(DB_MODE_KEY, 'demo'); location.hash = '#/setup'; location.reload(); }}>Explore demo</Button></Card>
    </div>
  );
}

function Personalise() {
  const { data } = useApp();
  const [name, setName] = useState(data.settings.appName);
  return (
    <Card title="Make it yours">
      <Field label="Application name"><TextInput value={name} onChange={setName} onBlur={() => name.trim() && attempt(() => updateSettings({ appName: name.trim() }))} /></Field>
      <div className="preset-grid" style={{ marginTop: 12 }}>
        {Object.entries(THEME_PRESETS).map(([k, p]) => (
          <button key={k} className={`preset ${data.settings.theme.preset === k ? 'active' : ''}`} style={{ background: p.background, color: p.accent, borderColor: p.accent }} onClick={() => attempt(() => updateSettings({ theme: structuredClone(p) }))}>
            <span style={{ background: p.surface }} className="swatch" />{k[0].toUpperCase() + k.slice(1)}<small>{p.mode}</small>
          </button>
        ))}
      </div>
      <p className="muted small">More colours, module names and categories are in Settings.</p>
    </Card>
  );
}

function Accounts() {
  const { data, today } = useApp();
  const [editing, setEditing] = useState<FinancialAccount | null>(null);
  return (
    <Card title="Your accounts" subtitle="Checking, savings, credit cards, buy-now-pay-later and loans. Debt details appear only for debt accounts.">
      <div className="list">{data.accounts.filter((a) => a.active).map((a) => (
        <div key={a.id} className="list-item"><div className="grow"><strong>{a.name}</strong><div className="muted small">{accountTypeLabel(a.type)}</div></div><Money c={a.balance} /><Button small onClick={() => setEditing(a)}>Edit</Button></div>
      ))}</div>
      <div className="row" style={{ marginTop: 10 }}>{ACCOUNT_TYPES.map((t) => <Button key={t.value} small onClick={() => setEditing(newAccount(t.value, today))}>+ {t.label}</Button>)}</div>
      {editing && <AccountEditor account={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function Pay() {
  const { data, today, money } = useApp();
  const [editing, setEditing] = useState<IncomeSchedule | null>(null);
  const primary = data.incomeSchedules.find((s) => s.isPrimary && s.active);
  return (
    <Card title="Pay schedule" subtitle="Your main paycheck every 14 days defines the budget periods. Choose any past or upcoming payday as the anchor.">
      {primary ? <div className="list-item"><div className="grow"><strong>{primary.name}</strong> <Badge tone="accent">Primary</Badge><div className="muted small">Every 14 days from {primary.anchorDate}</div></div><span className="num">{money(primary.netAmount)} net</span><Button small onClick={() => setEditing(primary)}>Edit</Button></div>
        : <Button variant="primary" onClick={() => setEditing(newIncome(today, true))}>Add primary paycheck</Button>}
      <p className="muted small" style={{ marginTop: 8 }}>Bonuses, one-off income and per-paycheck overrides can be added in the Oracle.</p>
      {editing && <IncomeEditor schedule={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function Expenses() {
  const { data, today, money } = useApp();
  const [editing, setEditing] = useState<ExpenseSchedule | null>(null);
  return (
    <Card title="Recurring expenses" subtitle="Bills, groceries, subscriptions and savings transfers. Variable bills can be entered per paycheck later. Debt minimum payments come from the accounts.">
      <div className="list">{data.expenseSchedules.filter((e) => e.active).map((e) => (
        <div key={e.id} className="list-item"><div className="grow"><strong>{e.name}</strong><div className="muted small">{expenseKindLabel(e.kind)} · {e.frequency.replace('_', ' ')}</div></div><span className="num">{e.amount !== undefined ? money(e.amount) : 'varies'}</span><Button small onClick={() => setEditing(e)}>Edit</Button></div>
      ))}</div>
      <Button style={{ marginTop: 10 }} onClick={() => setEditing(newExpense(today))}>+ Add expense</Button>
      {editing && <ExpenseEditor schedule={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function Funds() {
  const { data } = useApp();
  const [editing, setEditing] = useState<SavingsFund | null>(null);
  const savings = data.accounts.filter((a) => a.active && (a.type === 'savings' || a.type === 'checking'));
  return (
    <Card title="Savings funds (optional)" subtitle="Divide an account's balance into labelled funds, e.g. Emergency fund. Funds never add money.">
      {!savings.length && <Callout tone="info">Add a savings or checking account first.</Callout>}
      <div className="list">{data.funds.filter((f) => f.active).map((f) => (
        <div key={f.id} className="list-item"><div className="grow"><strong>{f.name}</strong>{f.isEmergency && <Badge tone="info">Emergency</Badge>}</div><Money c={f.balance} /><Button small onClick={() => setEditing(f)}>Edit</Button></div>
      ))}</div>
      {savings.length > 0 && <Button style={{ marginTop: 10 }} onClick={() => setEditing({ id: uid(), accountId: savings[0].id, name: '', balance: 0, isEmergency: !data.funds.some((f) => f.isEmergency && f.active), active: true })}>+ Add fund</Button>}
      {editing && <FundEditor fund={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function CushionPoints() {
  const { data } = useApp();
  const [cushion, setCushion] = useState<number | undefined>(data.settings.cashCushion);
  const [rate, setRate] = useState<string>(String(data.settings.pointsPerDollarMilli / 1000));
  return (
    <Card title="Cushion & points">
      <div className="form-grid">
        <Field label="Cash cushion" hint="Every plan keeps at least this much in checking. Spending capacity is calculated above it."><MoneyInput value={cushion} onChange={setCushion} /></Field>
        <Field label="Reward points per $1" hint="Default 1 point per dollar, rounded up."><TextInput inputMode="decimal" value={rate} onChange={setRate} /></Field>
      </div>
      <Button variant="primary" onClick={() => attempt(() => updateSettings({ cashCushion: cushion ?? 0, pointsPerDollarMilli: Math.round(Number(rate) * 1000) }), 'Saved')}>Save</Button>
    </Card>
  );
}
