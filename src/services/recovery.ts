import { db, type AurumDB } from '../db/db';
import { uid } from '../db/repo';
import { exportAll, replaceAllData, validateBackup, type BackupFile } from './backup';
import type { BackupMetadata } from '../domain/types';

/**
 * Automatic LOCAL recovery snapshots, kept in this browser's storage.
 * They protect against mistakes (bad edits, a bad restore or sync choice),
 * NOT against losing the device or clearing browser data — use manual backups.
 */

export async function createRecoverySnapshot(reason: string, kind: BackupMetadata['kind'] = 'auto', target: AurumDB = db): Promise<BackupMetadata> {
  const data = await exportAll(target);
  const json = JSON.stringify(data);
  const meta: BackupMetadata = { id: uid(), createdAt: new Date().toISOString(), kind, reason, sizeBytes: json.length };
  await target.transaction('rw', target.backups, target.recoveryData, target.settings, async () => {
    await target.backups.add(meta);
    await target.recoveryData.add({ id: meta.id, json });
    const retention = Math.max(1, (await target.settings.get('app'))?.recoveryRetention ?? 10);
    // The pre-upgrade snapshot is kept until the user deletes it; it never counts toward retention.
    const all = (await target.backups.orderBy('createdAt').toArray()).filter((b) => b.kind !== 'pre_migration');
    const excess = all.length - retention;
    for (const old of all.slice(0, Math.max(0, excess))) {
      await target.backups.delete(old.id);
      await target.recoveryData.delete(old.id);
    }
  });
  return meta;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let pendingReason = '';
let disabled = false;
/** Tests disable background snapshots for determinism. */
export const setAutoRecovery = (on: boolean) => { disabled = !on; };
/** Debounced snapshot after significant changes; `immediate` for finalised reviews. */
export function scheduleRecovery(reason: string, immediate = false) {
  if (disabled) return;
  pendingReason = reason;
  const target = db;
  if (timer) clearTimeout(timer);
  const run = () => { timer = null; createRecoverySnapshot(pendingReason, 'auto', target).catch((e) => console.warn('Recovery snapshot failed', e)); };
  if (immediate) { run(); return; }
  timer = setTimeout(run, 4000);
}

export async function restoreRecoverySnapshot(id: string): Promise<void> {
  const rec = await db.recoveryData.get(id);
  if (!rec) throw new Error('Recovery snapshot not found.');
  const v = validateBackup(JSON.parse(rec.json));
  if (!v.ok) throw new Error(`Recovery snapshot is invalid: ${v.errors.join(' ')}`);
  await createRecoverySnapshot('Before restoring a recovery snapshot', 'pre_restore');
  await replaceAllData(v.backup as BackupFile);
}

export async function downloadRecoveryJson(id: string): Promise<string | undefined> {
  return (await db.recoveryData.get(id))?.json;
}
