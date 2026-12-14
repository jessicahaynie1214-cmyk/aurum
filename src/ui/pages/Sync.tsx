import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useApp } from '../context';
import { Badge, Button, Callout, Card, Empty, Field, Modal, TextInput, attempt, toast, useConfirm } from '../components';
import { useSyncState } from '../hooks';
import { db, isDemo, type ConflictEntry } from '../../db/db';
import { getEngine, getSyncConfig, saveSyncConfig, startEngine, stopEngine } from '../../sync/manager';
import { getClient, validateConfig, type SupabaseConfig } from '../../sync/supabase';
import { getMeta, setMeta } from '../../sync/engine';
import { FIELD_LABELS } from '../../sync/merge';
import { formatDistance } from '../util';

/**
 * Devices & sync. The browser only ever holds the project URL, the public
 * anon/publishable key and the owner's own session.
 */
export function SyncPage() {
  const state = useSyncState();
  const [cfg, setCfg] = useState<SupabaseConfig | null | undefined>(undefined);
  const [email, setEmail] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const refresh = async () => {
    const c = await getSyncConfig();
    setCfg(c);
    setEnabled(await getMeta('sync.enabled', false));
    if (c) {
      try { const { data } = await getClient(c).auth.getSession(); setEmail(data.session?.user.email ?? null); } catch { setEmail(null); }
    } else setEmail(null);
  };
  useEffect(() => { refresh(); }, [state?.phase]);

  if (isDemo()) return <Page><Callout tone="info" title="Demo mode">Sync is disabled for demonstration data. Switch back to your own data to connect devices.</Callout></Page>;
  if (cfg === undefined) return <Page><p className="muted">Loading…</p></Page>;
  return (
    <Page>
      {!cfg && <ConfigCard onSaved={refresh} />}
      {cfg && !email && <SignInCard cfg={cfg} onSignedIn={refresh} />}
      {cfg && email && !enabled && <ConnectCard email={email} onDone={refresh} />}
      {cfg && email && enabled && <StatusCard email={email} onChange={refresh} />}
      {enabled && <Conflicts />}
      {cfg && <Advanced cfg={cfg} email={email} onChange={refresh} />}
      <Card title="Important">
        <ul className="small">
          <li>Sync keeps your devices in step; it is <strong>not a backup</strong>. Download backups regularly from Backup & recovery.</li>
          <li>Your data is stored in your own Supabase project, readable only by your owner account (Row Level Security).</li>
          <li>Data in this browser is not encrypted by Aurum. Protect your devices with a passcode.</li>
          <li>Free Supabase projects pause after a period of inactivity; restore it from the Supabase dashboard if sync stops working.</li>
        </ul>
      </Card>
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div>
      <div className="page-head"><div><h1><span className="sym">⇅</span>Devices & sync</h1><p>One shared dataset and point balance across your iPad, phone and computer. Works offline; changes sync when you reconnect.</p></div></div>
      <div className="stack">{children}</div>
    </div>
  );
}

function ConfigCard({ onSaved }: { onSaved: () => void }) {
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const err = url || key ? validateConfig({ url, anonKey: key }) : null;
  return (
    <Card title="1 · Connect your Supabase project" subtitle="See README → “Cross-device sync” for the step-by-step setup.">
      <div className="form-grid">
        <Field label="Project URL"><TextInput value={url} onChange={setUrl} placeholder="https://xxxxxxxx.supabase.co" autoCapitalize="off" autoCorrect="off" spellCheck={false} /></Field>
        <Field label="Anon / publishable key" hint="Never the service_role or secret key."><TextInput value={key} onChange={setKey} autoCapitalize="off" autoCorrect="off" spellCheck={false} /></Field>
      </div>
      {err && <Callout tone="bad">{err}</Callout>}
      <Button variant="primary" disabled={!url || !key || !!err} onClick={() => attempt(async () => { await saveSyncConfig({ url: url.trim(), anonKey: key.trim() }); onSaved(); }, 'Project saved')}>Save</Button>
    </Card>
  );
}

function SignInCard({ cfg, onSignedIn }: { cfg: SupabaseConfig; onSignedIn: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [info, setInfo] = useState<string | null>(null);
  const submit = () => attempt(async () => {
    const sb = getClient(cfg);
    if (mode === 'signup') {
      if (password.length < 10) throw new Error('Use a password of at least 10 characters.');
      const { data, error } = await sb.auth.signUp({ email, password });
      if (error) throw error;
      if (!data.session) { setInfo('Check your email to confirm the account, then sign in here.'); return; }
    } else {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
    const { data: claimed, error } = await sb.rpc('claim_owner');
    if (error) throw error;
    if (!claimed) {
      await sb.auth.signOut();
      throw new Error('This Aurum project already has an owner. Only the owner account can sync.');
    }
    await startEngine();
    onSignedIn();
  }, mode === 'signin' ? 'Signed in' : 'Owner account created');
  return (
    <Card title="2 · Sign in as the owner" subtitle="The first account to sign in becomes the only account that can read or write this dataset.">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="form-grid">
          <Field label="Email"><TextInput type="email" value={email} onChange={setEmail} autoComplete="username" autoCapitalize="off" /></Field>
          <Field label="Password"><TextInput type="password" value={password} onChange={setPassword} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></Field>
        </div>
        {info && <Callout tone="info">{info}</Callout>}
        <div className="row">
          <Button type="submit" variant="primary" disabled={!email || !password}>{mode === 'signin' ? 'Sign in' : 'Create owner account'}</Button>
          <Button type="button" variant="ghost" onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>{mode === 'signin' ? 'First time? Create the owner account' : 'I already have an account'}</Button>
        </div>
        {mode === 'signup' && <p className="muted tiny">After creating it, turn off “Allow new users to sign up” in Supabase (Authentication → Sign In / Providers) so nobody else can register.</p>}
      </form>
    </Card>
  );
}

function ConnectCard({ email, onDone }: { email: string; onDone: () => void }) {
  const [cloud, setCloud] = useState<{ count: number } | null>(null);
  const { ask, element } = useConfirm();
  useEffect(() => {
    (async () => {
      const eng = getEngine() ?? await startEngine();
      if (!eng) return;
      try { const info = await (eng as any).remote.info(); setCloud({ count: info.count }); } catch (e: any) { toast(e.message, 'error'); }
    })();
  }, []);
  const run = (mode: 'auto' | 'download') => attempt(async () => {
    const eng = getEngine() ?? await startEngine();
    if (!eng) throw new Error('Not signed in.');
    const r = await eng.connect(mode);
    toast(r === 'uploaded' ? 'This device\'s data is now the shared dataset' : 'Shared dataset downloaded');
    onDone();
  });
  return (
    <Card title="3 · Turn on sync for this device" subtitle={`Signed in as ${email}`}>
      {cloud === null && <p className="muted">Checking the cloud dataset…</p>}
      {cloud?.count === 0 && <>
        <p>The cloud dataset is empty. This device's data will be uploaded and become the shared dataset.</p>
        <Button variant="primary" onClick={() => run('auto')}>Upload and turn on sync</Button>
      </>}
      {cloud && cloud.count > 0 && <>
        <p>The cloud already holds your shared dataset ({cloud.count} records). This device will download it. Its current local data is saved first in a recovery snapshot.</p>
        <div className="row">
          <Button variant="primary" onClick={async () => { if (await ask('Download the shared dataset?', 'Local data on this device is replaced by the shared dataset (a recovery snapshot is saved first).', 'Download')) run('download'); }}>Download and turn on sync</Button>
          <Button onClick={async () => {
            if (await ask('Replace the shared dataset?', 'This device\'s data REPLACES the cloud dataset for every device. Other devices download it next time they sync (each keeps a recovery snapshot).', 'Replace cloud data', true)) {
              attempt(async () => { const eng = getEngine(); if (!eng) throw new Error('Not signed in.'); await eng.replaceCloudWithLocal(); await setMeta('sync.enabled', true); await eng.sync(); onDone(); }, 'Cloud dataset replaced');
            }
          }}>Use this device's data instead</Button>
        </div>
      </>}
      {element}
    </Card>
  );
}

function StatusCard({ email, onChange }: { email: string; onChange: () => void }) {
  const s = useSyncState();
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;
  const phase = s?.phase ?? 'needs_setup';
  return (
    <Card title="Sync status" subtitle={`Owner: ${email}`} actions={<Button small variant="primary" onClick={() => attempt(async () => { const e = getEngine() ?? await startEngine(); await e?.sync(); onChange(); })}>Sync now</Button>}>
      <div className="grid-3">
        <div className="stat"><div className="stat-label">State</div><div className="stat-value small">
          <Badge tone={phase === 'idle' ? 'good' : phase === 'error' ? 'bad' : phase === 'offline' ? 'warn' : 'info'}>{!online ? 'Offline' : phase === 'idle' ? 'Up to date' : phase}</Badge></div></div>
        <div className="stat"><div className="stat-label">Last synced</div><div className="stat-value small">{s?.lastSyncAt ? formatDistance(s.lastSyncAt) : 'Never'}</div></div>
        <div className="stat"><div className="stat-label">Changes waiting to sync</div><div className="stat-value">{s?.pending ?? 0}</div></div>
      </div>
      {s?.error && <Callout tone="bad" title="Last sync error">{s.error}</Callout>}
      {!online && <Callout tone="info">You're offline. Changes are saved on this device and will sync automatically when you reconnect with the app open. Reward allocations made offline stay provisional until the shared database validates them.</Callout>}
      {s?.notices.length ? <div className="stack" style={{ marginTop: 10 }}>{s.notices.slice(-8).reverse().map((n) => (
        <Callout key={n.id} tone={n.level === 'warning' ? 'warn' : 'info'}>{n.message} <span className="muted tiny">{formatDistance(n.at)}</span> <button className="icon-btn" aria-label="Dismiss" onClick={() => getEngine()?.dismissNotice(n.id)}>✕</button></Callout>
      ))}</div> : null}
    </Card>
  );
}

function fmtValue(v: unknown): string {
  if (v === undefined || v === null || v === '') return '—';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function Conflicts() {
  const open = useLiveQuery(() => db.conflicts.where('status').equals('open').toArray(), [db.name]) ?? [];
  const history = useLiveQuery(() => db.conflicts.where('status').equals('auto_resolved').reverse().limit(20).toArray(), [db.name]) ?? [];
  const [active, setActive] = useState<ConflictEntry | null>(null);
  return (
    <>
      <Card title="Conflicts" subtitle="When two devices change the same financial field, nothing is overwritten until you choose.">
        {open.length ? <div className="list">{open.map((c) => (
          <div key={c.key} className="list-item"><div className="grow"><strong>{(c.local ?? c.server)?.name ?? c.tbl}</strong><div className="muted small">{c.tbl} · fields: {c.fields.map((f) => FIELD_LABELS[f] ?? f).join(', ')}</div></div><Button small variant="primary" onClick={() => setActive(c)}>Resolve</Button></div>
        ))}</div> : <Empty>No conflicts need your attention.</Empty>}
        {history.length > 0 && <details style={{ marginTop: 10 }}><summary className="small">Recently resolved ({history.length})</summary>
          <ul className="small">{history.map((c) => <li key={c.key + c.createdAt}>{(c.local ?? c.server)?.name ?? c.tbl}: {c.resolution} <span className="muted">({formatDistance(c.createdAt)})</span></li>)}</ul></details>}
      </Card>
      {active && <ConflictDialog c={active} onClose={() => setActive(null)} />}
    </>
  );
}

function ConflictDialog({ c, onClose }: { c: ConflictEntry; onClose: () => void }) {
  const { money } = useApp();
  const [choice, setChoice] = useState<Record<string, 'local' | 'server'>>(Object.fromEntries(c.fields.map((f) => [f, 'server'])));
  const show = (f: string, v: unknown) => (typeof v === 'number' && /balance|amount|payment|limit|price|cushion/i.test(f) ? money(v) : fmtValue(v));
  const resolve = (x: 'local' | 'server' | Record<string, 'local' | 'server'>) => attempt(async () => { const e = getEngine(); if (!e) throw new Error('Sync is not running. Sign in first.'); await e.resolveConflict(c.key, x); onClose(); }, 'Conflict resolved');
  return (
    <Modal open wide onClose={onClose} title="Resolve conflicting edits" footer={<>
      <Button onClick={() => resolve('server')}>Keep other device's version</Button>
      <Button onClick={() => resolve('local')}>Keep this device's version</Button>
      <div className="spacer" />
      <Button variant="primary" onClick={() => resolve(choice)}>Apply field choices</Button>
    </>}>
      {c.local === null && <Callout tone="warn">This device deleted the record; the other device changed it.</Callout>}
      {c.server === null && <Callout tone="warn">The other device deleted the record; this device changed it.</Callout>}
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Field</th><th>Before</th><th>This device</th><th>Other device</th></tr></thead>
        <tbody>{c.fields.map((f) => (
          <tr key={f}><td>{FIELD_LABELS[f] ?? f}</td><td className="muted">{show(f, c.base?.[f])}</td>
            <td><label className="row"><input type="radio" name={f} checked={choice[f] === 'local'} onChange={() => setChoice({ ...choice, [f]: 'local' })} />{show(f, c.local?.[f])}</label></td>
            <td><label className="row"><input type="radio" name={f} checked={choice[f] === 'server'} onChange={() => setChoice({ ...choice, [f]: 'server' })} />{show(f, c.server?.[f])}</label></td></tr>
        ))}</tbody>
      </table></div>
      <p className="muted tiny">Fields changed on only one device were merged automatically.</p>
    </Modal>
  );
}

function Advanced({ cfg, email, onChange }: { cfg: SupabaseConfig; email: string | null; onChange: () => void }) {
  const { ask, element } = useConfirm();
  const [enabled, setEnabled] = useState(false);
  useEffect(() => { getMeta('sync.enabled', false).then(setEnabled); });
  return (
    <Card title="Advanced">
      <p className="muted small">Project: {cfg.url}</p>
      <div className="row">
        {email && enabled && <Button onClick={async () => {
          if (await ask('Re-download the shared dataset?', 'Replaces this device\'s data with the cloud copy. Unsynced changes on this device are lost (a recovery snapshot is saved first).', 'Re-download', true)) {
            attempt(async () => { await getEngine()?.replaceLocalWithCloud(); onChange(); }, 'Downloaded');
          }
        }}>Re-download from cloud</Button>}
        {email && enabled && <Button onClick={async () => {
          if (await ask('Replace the shared dataset?', 'This device\'s data REPLACES the cloud dataset for all devices.', 'Replace cloud data', true)) {
            attempt(async () => { await getEngine()?.replaceCloudWithLocal(); onChange(); }, 'Cloud dataset replaced');
          }
        }}>Replace cloud with this device</Button>}
        {enabled && <Button onClick={async () => { if (await ask('Turn off sync on this device?', 'Your data stays on this device. Changes made while sync is off are not shared.', 'Turn off')) attempt(async () => { await getEngine()?.disable(); await setMeta('sync.enabled', false); onChange(); }, 'Sync turned off'); }}>Turn off sync</Button>}
        {email && <Button onClick={() => attempt(async () => { await getClient(cfg).auth.signOut(); stopEngine(); onChange(); }, 'Signed out')}>Sign out</Button>}
        {!email && <Button variant="danger" onClick={async () => { if (await ask('Forget this project?', 'Removes the project URL and key from this device. Your data stays.', 'Forget')) attempt(async () => { await saveSyncConfig(null); await setMeta('sync.enabled', false); onChange(); }); }}>Forget project</Button>}
      </div>
      {element}
    </Card>
  );
}
