import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Badge, Button, Callout, Card, Empty, attempt, useConfirm } from '../components';
import { db } from '../../db/db';
import { backupFileName, exportAll, replaceAllData, validateBackup, type ValidationResult } from '../../services/backup';
import { createRecoverySnapshot, downloadRecoveryJson, restoreRecoverySnapshot } from '../../services/recovery';
import { getEngine } from '../../sync/manager';
import { getMeta } from '../../sync/engine';
import { saveFile, formatDistance } from '../util';
import type { BackupMetadata } from '../../domain/types';

const KIND_LABEL: Record<BackupMetadata['kind'], string> = { auto: 'Automatic', manual_export: 'Before export', pre_restore: 'Before restore', pre_sync: 'Before sync change', pre_migration: 'Before app upgrade' };

/** When sync is on, a restore must become the shared dataset, or the devices would silently diverge. */
async function syncGuard(): Promise<'off' | 'ready'> {
  if (!(await getMeta('sync.enabled', false))) return 'off';
  if (!getEngine() || !navigator.onLine) throw new Error('Sync is on: restoring replaces the shared dataset on every device, so you must be online and signed in. Or turn sync off first (Devices & sync).');
  return 'ready';
}

export function BackupPage() {
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [estimate, setEstimate] = useState<{ usage?: number; quota?: number } | null>(null);
  const [pending, setPending] = useState<ValidationResult | null>(null);
  const [syncOn, setSyncOn] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const { ask, element } = useConfirm();
  const snapshots = useLiveQuery(() => db.backups.orderBy('createdAt').reverse().toArray(), [db.name]) ?? [];
  const lastBackup = useLiveQuery(() => db.meta.get('backup.lastManual'), [db.name]);

  useEffect(() => {
    navigator.storage?.persisted?.().then(setPersisted).catch(() => setPersisted(null));
    navigator.storage?.estimate?.().then(setEstimate).catch(() => undefined);
    getMeta('sync.enabled', false).then(setSyncOn);
  }, []);

  const download = () => attempt(async () => {
    const data = await exportAll();
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    await saveFile(blob, backupFileName());
    await db.meta.put({ key: 'backup.lastManual', value: new Date().toISOString() });
  }, 'Backup created');

  const onFile = async (f: File) => {
    try {
      const text = await f.text();
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { setPending({ ok: false, errors: ['This file is not valid JSON.'], counts: {} }); return; }
      setPending(validateBackup(parsed));
    } finally { if (fileRef.current) fileRef.current.value = ''; }
  };

  const restore = async () => {
    if (!pending?.backup) return;
    const mode = await syncGuard().catch((e) => { attempt(() => Promise.reject(e)); return null; });
    if (!mode) return;
    const msg = mode === 'ready'
      ? 'ALL current data is replaced by the backup and it becomes the shared dataset on every synced device. A recovery snapshot of the current data is saved first on this device.'
      : 'ALL current data on this device is replaced by the backup. A recovery snapshot of the current data is saved first.';
    if (!(await ask('Restore this backup?', msg, 'Restore', true))) return;
    if (await attempt(async () => {
      await createRecoverySnapshot('Before restoring a backup file', 'pre_restore');
      await replaceAllData(pending.backup!);
      if (mode === 'ready') await getEngine()!.replaceCloudWithLocal();
    }, 'Backup restored')) setPending(null);
  };

  return (
    <div>
      <div className="page-head"><div><h1><span className="sym">⛨</span>Backup & recovery</h1><p>Your data lives in this browser{syncOn ? ' and in your private Supabase project' : ''}. Keep your own backup files too.</p></div></div>
      <div className="stack">
        <Callout tone="warn" title="Protect your data">
          Browser storage can be cleared by the browser, by “Clear website data”, or lost with the device. It is not encrypted by Aurum. {syncOn ? 'Sync is not a backup: a mistake syncs to every device. ' : ''}
          Download a backup regularly and save it to Files / iCloud Drive / Google Drive.
        </Callout>
        <Card title="Manual backup" subtitle={lastBackup?.value ? `Last downloaded ${formatDistance(lastBackup.value)}` : 'No backup downloaded from this device yet.'}>
          <p className="small">A complete JSON file with every account, schedule, review, snapshot, goal, project, point event, reward and image.</p>
          <Button variant="primary" onClick={download}>Download backup</Button>
          <p className="muted tiny" style={{ marginTop: 6 }}>On iPad/iPhone, choose “Save to Files” in the share sheet.</p>
        </Card>
        <Card title="Restore from a backup file">
          <input ref={fileRef} type="file" accept="application/json,.json" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); }} aria-label="Choose backup file" />
          {pending && !pending.ok && <Callout tone="bad" title="This file can't be restored">{pending.errors.map((x, i) => <div key={i}>{x}</div>)}</Callout>}
          {pending?.ok && (
            <div className="stack" style={{ marginTop: 10 }}>
              <Callout tone="good" title="Backup is valid">Exported {pending.backup?.exportedAt.slice(0, 16).replace('T', ' ')} · {Object.entries(pending.counts).filter(([, n]) => n > 0).map(([t, n]) => `${n} ${t}`).join(', ')}</Callout>
              <div className="row"><Button variant="danger" onClick={restore}>Restore (replaces current data)</Button><Button onClick={() => setPending(null)}>Cancel</Button></div>
            </div>
          )}
        </Card>
        <Card title="Automatic recovery snapshots" subtitle="Kept on this device only. Taken after significant changes, before restores and before sync replacements. Number kept is set in Settings → Data.">
          {snapshots.length ? <div className="list">{snapshots.map((s) => (
            <div key={s.id} className="list-item wrap">
              <div className="grow"><div>{s.reason}</div><div className="muted small">{new Date(s.createdAt).toLocaleString()} · {(s.sizeBytes / 1024).toFixed(0)} KB</div></div>
              <Badge>{KIND_LABEL[s.kind]}</Badge>
              <Button small onClick={() => attempt(async () => { const j = await downloadRecoveryJson(s.id); if (j) await saveFile(new Blob([j], { type: 'application/json' }), backupFileName('aurum-recovery')); })}>Download</Button>
              <Button small variant="danger" onClick={async () => {
                const mode = await syncGuard().catch((e) => { attempt(() => Promise.reject(e)); return null; });
                if (!mode) return;
                if (await ask('Restore this snapshot?', `Current data is replaced by the snapshot from ${new Date(s.createdAt).toLocaleString()}${mode === 'ready' ? ' and it becomes the shared dataset on every device' : ''}. A snapshot of the current data is taken first.`, 'Restore', true)) {
                  attempt(async () => { await restoreRecoverySnapshot(s.id); if (mode === 'ready') await getEngine()!.replaceCloudWithLocal(); }, 'Snapshot restored');
                }
              }}>Restore</Button>
            </div>
          ))}</div> : <Empty>No recovery snapshots yet.</Empty>}
          <Button small style={{ marginTop: 10 }} onClick={() => attempt(() => createRecoverySnapshot('Manual snapshot'), 'Snapshot saved')}>Take snapshot now</Button>
        </Card>
        <Card title="Browser storage">
          <p className="small">Persistent storage: {persisted === null ? 'unknown' : persisted ? <Badge tone="good">granted</Badge> : <Badge tone="warn">not granted</Badge>}
            {estimate?.usage !== undefined && <> · using {(estimate.usage / 1024 / 1024).toFixed(1)} MB{estimate.quota ? ` of ~${(estimate.quota / 1024 / 1024).toFixed(0)} MB` : ''}</>}</p>
          {persisted === false && <p className="muted small">Installing Aurum to the Home Screen makes the browser less likely to clear its storage, but does not guarantee it.</p>}
        </Card>
      </div>
      {element}
    </div>
  );
}
