import { db, type SyncedTable } from '../db/db';

/** Sync is opt-in. When off, the app is purely local and nothing is provisional. */
export async function isSyncEnabled(): Promise<boolean> {
  return (await db.meta.get('sync.enabled'))?.value === true;
}

/** A record is acknowledged once the authoritative server has accepted it. */
export async function isAcknowledged(tbl: SyncedTable, id: string): Promise<boolean> {
  return !!(await db.shadow.get(`${tbl}:${id}`)) && !(await db.outbox.get(`${tbl}:${id}`));
}

/** Reservation is provisional while sync is on and the server has not validated it yet. */
export async function isProvisional(tbl: SyncedTable, id: string): Promise<boolean> {
  if (!(await isSyncEnabled())) return false;
  return !(await isAcknowledged(tbl, id));
}
