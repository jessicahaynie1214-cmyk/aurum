import { db, IMMUTABLE_TABLES, tableOf, type SyncedTable } from './db';

/**
 * The single write path for user data.
 *
 * `mutate` opens ONE IndexedDB read-write transaction over the named tables
 * plus the sync outbox. Every record written through the Writer is stamped
 * with `updatedAt` and queued (keyed by table+id, so the queue never holds
 * more than one entry per record). If anything throws, IndexedDB rolls the
 * whole transaction back: related records are created together or not at all.
 *
 * All changes made in one `mutate` share a `group` id. The sync server applies
 * a group atomically, so (for example) a reward reservation, its budget
 * allocation and its ledger event are validated and accepted together.
 */

export const uid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

export const nowIso = () => new Date().toISOString();

let seqCounter = 0;
const nextSeq = () => Date.now() * 1000 + (seqCounter++ % 1000);

export class StorageError extends Error {
  constructor(message: string, public cause?: unknown) {
    super(message);
    this.name = 'StorageError';
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

type Listener = () => void;
const listeners = new Set<Listener>();
export const onLocalChange = (l: Listener) => { listeners.add(l); return () => listeners.delete(l); };

export class Writer {
  readonly touched: { tbl: SyncedTable; id: string }[] = [];
  constructor(readonly group: string) {}

  // NOTE: these methods deliberately return Dexie promise chains rather than
  // being `async`, so the IndexedDB transaction stays alive across every step.
  private enqueue(tbl: SyncedTable, id: string) {
    const key = `${tbl}:${id}`;
    this.touched.push({ tbl, id });
    return db.outbox.put({ key, tbl, id, group: this.group, seq: nextSeq(), createdAt: nowIso() });
  }

  /** Insert or replace a mutable record. */
  put<T extends { id: string }>(tbl: SyncedTable, rec: T): Promise<T> {
    const r = { ...rec, updatedAt: nowIso() };
    const write = () => tableOf(tbl).put(r).then(() => this.enqueue(tbl, rec.id)).then(() => r);
    if (IMMUTABLE_TABLES.includes(tbl)) {
      return tableOf(tbl).get(rec.id).then((existing) => {
        if (existing) throw new ValidationError(`Records in ${tbl} cannot be modified once written.`);
        return write();
      });
    }
    return write();
  }

  /** Insert only; fails on an existing id or unique-index violation (e.g. duplicate dedupe key). */
  add<T extends { id: string }>(tbl: SyncedTable, rec: T): Promise<T> {
    const r = { ...rec, updatedAt: nowIso() };
    return tableOf(tbl).add(r).then(() => this.enqueue(tbl, rec.id)).then(() => r);
  }

  update<T extends { id: string }>(tbl: SyncedTable, id: string, patch: Partial<T>): Promise<T> {
    return tableOf(tbl).get(id).then((cur) => {
      if (!cur) throw new ValidationError('Record not found.');
      return this.put(tbl, { ...cur, ...patch, id });
    });
  }

  delete(tbl: SyncedTable, id: string): Promise<void> {
    if (IMMUTABLE_TABLES.includes(tbl)) return Promise.reject(new ValidationError(`Records in ${tbl} cannot be deleted.`));
    return tableOf(tbl).delete(id).then(() => this.enqueue(tbl, id)).then(() => undefined);
  }
}

export async function mutate<R>(tables: SyncedTable[], fn: (w: Writer) => Promise<R>, extra: any[] = []): Promise<R> {
  const w = new Writer(uid());
  const scope = [...new Set(tables)].map(tableOf);
  try {
    const result = await db.transaction('rw', [...scope, db.outbox, ...extra], () => fn(w));
    // Only real writes notify listeners (sync push, achievement evaluation),
    // so a no-op check cannot trigger another round of checks.
    if (w.touched.length) listeners.forEach((l) => { try { l(); } catch { /* ignore */ } });
    return result;
  } catch (e) {
    if (e instanceof ValidationError) throw e;
    const name = (e as any)?.name ?? '';
    if (name === 'ConstraintError' || (e as any)?.inner?.name === 'ConstraintError') {
      throw new ValidationError('This change would create a duplicate record and was not saved.');
    }
    if (name === 'QuotaExceededError' || (e as any)?.inner?.name === 'QuotaExceededError') {
      throw new StorageError('Device storage is full. Your change was NOT saved. Free up space or export a backup.', e);
    }
    if (e instanceof Error && !/Dexie|IndexedDB|Transaction|Abort|Database/i.test(name + e.message)) throw e;
    throw new StorageError('Your change could not be saved to this device. Nothing was partially saved; please try again.', e);
  }
}
