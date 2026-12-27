import { db, SYNCED_TABLES, tableOf, type AurumDB, type SyncedTable } from '../db/db';
import { isISODate } from '../domain/dates';
import { SCHEMA_VERSION } from './defaults';

/**
 * Complete application backup format (versioned JSON).
 *
 * {
 *   "format": "aurum-backup", "formatVersion": 1, "schemaVersion": 1,
 *   "exportedAt": ISO timestamp, "tables": { "<table>": [records...] }
 * }
 *
 * Contains every synchronised table, including product images (data URLs).
 * Device-local bookkeeping (sync queue, recovery snapshots) is excluded.
 */

export const BACKUP_FORMAT = 'aurum-backup';
export const BACKUP_FORMAT_VERSION = 1;

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  schemaVersion: number;
  exportedAt: string;
  tables: Record<SyncedTable, any[]>;
}

export async function exportAll(target: AurumDB = db): Promise<BackupFile> {
  const tables = {} as Record<SyncedTable, any[]>;
  const tbl = (t: SyncedTable) => (target as any)[t];
  await target.transaction('r', SYNCED_TABLES.map(tbl), async () => {
    for (const t of SYNCED_TABLES) tables[t] = await tbl(t).toArray();
  });
  return { format: BACKUP_FORMAT, formatVersion: BACKUP_FORMAT_VERSION, schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), tables };
}

export interface ValidationResult { ok: boolean; errors: string[]; counts: Record<string, number>; backup?: BackupFile }

const MONEY_FIELDS: Partial<Record<SyncedTable, string[]>> = {
  accounts: ['balance'], funds: ['balance'], incomeSchedules: ['netAmount'], allocations: ['amount'], goals: ['targetAmount', 'startingAmount'], rewards: ['price'],
};
const DATE_FIELDS: Partial<Record<SyncedTable, string[]>> = {
  accounts: ['balanceDate'], incomeSchedules: ['anchorDate'], expenseSchedules: ['anchorDate'], goals: ['startDate', 'targetDate'], snapshots: ['effectiveDate'], ledger: ['date'],
};

export function validateBackup(raw: unknown): ValidationResult {
  const errors: string[] = [];
  const counts: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['File is not a JSON object.'], counts };
  const b = raw as BackupFile;
  if (b.format !== BACKUP_FORMAT) errors.push('This is not an Aurum backup file.');
  if (typeof b.formatVersion !== 'number' || b.formatVersion > BACKUP_FORMAT_VERSION) errors.push('Backup format version is newer than this app supports. Update Aurum first.');
  if (typeof b.schemaVersion !== 'number' || b.schemaVersion > SCHEMA_VERSION) errors.push('Backup was made by a newer version of Aurum.');
  if (!b.tables || typeof b.tables !== 'object') errors.push('Backup has no tables.');
  if (errors.length) return { ok: false, errors, counts };
  for (const t of SYNCED_TABLES) {
    const rows = (b.tables as any)[t];
    if (rows === undefined) { counts[t] = 0; continue; }
    if (!Array.isArray(rows)) { errors.push(`Table ${t} is malformed.`); continue; }
    counts[t] = rows.length;
    const ids = new Set<string>();
    for (const r of rows) {
      if (!r || typeof r.id !== 'string' || !r.id) { errors.push(`A record in ${t} has no id.`); break; }
      if (ids.has(r.id)) { errors.push(`Duplicate id in ${t}.`); break; }
      ids.add(r.id);
      for (const f of MONEY_FIELDS[t] ?? []) if (r[f] !== undefined && !Number.isInteger(r[f])) { errors.push(`${t}.${f} must be whole cents.`); break; }
      for (const f of DATE_FIELDS[t] ?? []) if (r[f] !== undefined && !isISODate(r[f])) { errors.push(`${t}.${f} has an invalid date.`); break; }
    }
  }
  const uniq = (t: SyncedTable, f: string) => {
    const vals = ((b.tables as any)[t] ?? []).map((r: any) => r[f]).filter((v: any) => v !== undefined && v !== null);
    if (new Set(vals).size !== vals.length) errors.push(`Duplicate ${f} values in ${t}.`);
  };
  uniq('ledger', 'dedupeKey');
  uniq('snapshots', 'reviewId');
  uniq('reservations', 'allocationId');
  // Checkbox habits: one entry per habit and date.
  const checks = ((b.tables as any).habitLogs ?? []).filter((l: any) => typeof l?.id === 'string' && l.id === `${l.habitId}:${l.date}`).map((l: any) => l.id);
  if (new Set(checks).size !== checks.length) errors.push('Duplicate habit entries in habitLogs.');
  for (const l of (b.tables as any).habitLogs ?? []) if (l && (!isISODate(l.date) || typeof l.value !== 'number' || !Number.isFinite(l.value) || l.value < 0)) { errors.push('A habit entry has an invalid date or amount.'); break; }
  for (const c of (b.tables as any).achievementCycles ?? []) if (c?.month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(c.month)) { errors.push('An achievement cycle has an invalid month.'); break; }
  if (((b.tables as any).achievementCycles ?? []).filter((c: any) => c?.status === 'active').length > 1) errors.push('Backup has more than one active achievement cycle.');
  if (!((b.tables as any).settings ?? []).some((s: any) => s.id === 'app')) errors.push('Backup has no application settings.');
  return { ok: errors.length === 0, errors, counts, backup: errors.length ? undefined : b };
}

/** Replace all synchronised data with the backup's (caller creates a recovery snapshot first). */
export async function replaceAllData(b: BackupFile): Promise<void> {
  await db.transaction('rw', [...SYNCED_TABLES.map(tableOf), db.outbox, db.shadow, db.conflicts], async () => {
    // Sync bookkeeping describes the replaced data; it is rebuilt when the
    // restored data is made the shared dataset (Sync → replace cloud).
    await db.outbox.clear();
    await db.shadow.clear();
    await db.conflicts.clear();
    for (const t of SYNCED_TABLES) {
      await tableOf(t).clear();
      const rows = (b.tables as any)[t] ?? [];
      if (rows.length) await tableOf(t).bulkAdd(rows);
    }
  });
}

export function backupFileName(prefix = 'aurum-backup') {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`;
}
