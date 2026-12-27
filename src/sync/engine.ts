import { db, FINANCIAL_TABLES, SYNCED_TABLES, tableOf, type ConflictEntry, type OutboxEntry, type SyncedTable } from '../db/db';
import { nowIso, uid } from '../db/repo';
import { createRecoverySnapshot } from '../services/recovery';
import { threeWayMerge } from './merge';
import { canonical, UNIQUE_FIELDS, type PushResult, type RemoteChange, type RemoteRow, type RemoteStore } from './remote';

/**
 * Client sync engine (local-first, offline-capable).
 *
 * - Every local write is already in IndexedDB and queued in `outbox` (see repo.ts).
 * - `shadow` keeps the last server version (rev + data) of every record; it is
 *   the base for optimistic concurrency and three-way merges.
 * - Pull: apply server rows newer than the cursor, EXCEPT records with pending
 *   local changes (those are reconciled at push time, never overwritten).
 * - Push: send queued records with their base revision, grouped so the server
 *   validates related records atomically.
 * - Conflicts: non-overlapping field edits merge automatically; overlapping
 *   edits to financial records wait for the user; other records resolve
 *   last-writer-wins and are logged.
 * - Rejections (duplicate award, insufficient points, immutable record): the
 *   whole local group is rolled back to the server state and the user is told.
 */

export type SyncPhase = 'disabled' | 'idle' | 'syncing' | 'offline' | 'error' | 'needs_setup';

export interface SyncNotice { id: string; at: string; level: 'info' | 'warning'; message: string }

export interface SyncState {
  phase: SyncPhase;
  lastSyncAt: string | null;
  pending: number;
  openConflicts: number;
  error: string | null;
  notices: SyncNotice[];
}

const BATCH = 200;
const PAGE = 500;

const LABELS: Partial<Record<SyncedTable, string>> = {
  ledger: 'point award', reservations: 'reward reservation', allocations: 'budget allocation', snapshots: 'financial snapshot',
  accounts: 'account', funds: 'savings fund', projectMilestones: 'milestone', routineEntries: 'routine entry',
  achievementCycles: 'achievement cycle (only one cycle can be active)', achievementInstances: 'achievement', subcategories: 'subcategory',
  habits: 'habit', habitLogs: 'habit entry', achievementCategories: 'achievement subcategory',
};

export async function getMeta<T = any>(key: string, fallback: T): Promise<T> {
  return ((await db.meta.get(key))?.value as T) ?? fallback;
}
export async function setMeta(key: string, value: any) {
  await db.meta.put({ key, value });
}

export async function deviceId(): Promise<string> {
  let id = await getMeta<string | null>('deviceId', null);
  if (!id) { id = uid(); await setMeta('deviceId', id); }
  return id;
}

function stripLocal(rec: any) {
  if (!rec) return rec;
  return JSON.parse(JSON.stringify(rec)); // drops undefined; records are plain JSON
}

export class SyncEngine {
  private running: Promise<void> | null = null;
  private again = false;
  /** Set when a rollback needs server rows the pull cursor has already passed. */
  private rewind: number | null = null;
  private listeners = new Set<(s: SyncState) => void>();
  state: SyncState = { phase: 'idle', lastSyncAt: null, pending: 0, openConflicts: 0, error: null, notices: [] };

  constructor(public remote: RemoteStore) {}

  subscribe(fn: (s: SyncState) => void) {
    this.listeners.add(fn);
    fn(this.state);
    return () => { this.listeners.delete(fn); };
  }

  private async emit(patch: Partial<SyncState> = {}) {
    const [pending, openConflicts, lastSyncAt] = await Promise.all([
      db.outbox.count(), db.conflicts.where('status').equals('open').count(), getMeta<string | null>('sync.lastSyncAt', null),
    ]);
    this.state = { ...this.state, pending, openConflicts, lastSyncAt, ...patch };
    this.listeners.forEach((l) => l(this.state));
  }

  private notice(message: string, level: SyncNotice['level'] = 'warning') {
    this.state.notices = [{ id: uid(), at: nowIso(), level, message }, ...this.state.notices].slice(0, 20);
  }

  dismissNotice(id: string) {
    this.state.notices = this.state.notices.filter((n) => n.id !== id);
    this.emit();
  }

  /** Run a sync cycle; concurrent calls coalesce into one follow-up run. */
  sync(): Promise<void> {
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.cycle();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async cycle() {
    if (!(await getMeta('sync.enabled', false))) { await this.emit({ phase: 'disabled' }); return; }
    if (typeof navigator !== 'undefined' && 'onLine' in navigator && navigator.onLine === false) {
      await this.emit({ phase: 'offline' });
      return;
    }
    await this.emit({ phase: 'syncing', error: null });
    try {
      const info = await this.remote.info();
      if (!info.isOwner) throw new Error('This account is not the owner of the Aurum dataset.');
      const epoch = await getMeta<number>('sync.epoch', 0);
      if (epoch && info.epoch !== epoch) {
        await this.adoptNewEpoch(info.epoch);
      }
      await this.pull();
      const pushed = await this.push();
      if (pushed) await this.pull();
      await setMeta('sync.lastSyncAt', nowIso());
      await this.emit({ phase: 'idle' });
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      const offline = /network|fetch|failed to fetch|unavailable|offline/i.test(msg);
      await this.emit({ phase: offline ? 'offline' : 'error', error: offline ? null : msg });
    }
  }

  /** The dataset was replaced from another device: keep a local recovery copy, then download. */
  private async adoptNewEpoch(epoch: number) {
    await createRecoverySnapshot('Before adopting replaced cloud dataset', 'pre_sync');
    await this.clearLocal();
    await setMeta('sync.epoch', epoch);
    await setMeta('sync.cursor', 0);
    this.notice('The shared dataset was replaced from another device. This device downloaded it; its previous data is in Recovery snapshots.');
  }

  private async clearLocal() {
    await db.transaction('rw', [...SYNCED_TABLES.map(tableOf), db.outbox, db.shadow, db.conflicts], async () => {
      for (const t of SYNCED_TABLES) await tableOf(t).clear();
      await db.outbox.clear();
      await db.shadow.clear();
      await db.conflicts.clear();
    });
  }

  // -------------------------------------------------------------------------
  // Pull
  // -------------------------------------------------------------------------

  async pull(): Promise<number> {
    let cursor = await getMeta<number>('sync.cursor', 0);
    let applied = 0;
    for (;;) {
      const rows = await this.remote.pull(cursor, PAGE);
      if (!rows.length) break;
      for (const row of rows) {
        if (!(SYNCED_TABLES as readonly string[]).includes(row.tbl)) continue;
        try {
          if (await this.applyRemote(row)) applied++;
        } catch (e: any) {
          if (!isConstraintError(e)) throw e;
          // The authoritative record collides with a local record the server has not
          // accepted (e.g. the same milestone award made on two devices offline).
          // The server wins: undo the local duplicate's whole group, then apply.
          await this.dropLocalDuplicates(row);
          if (await this.applyRemote(row)) applied++;
        }
      }
      cursor = rows[rows.length - 1].rev;
      if (this.rewind !== null) {
        // A rolled-back record's newer server version may already have been
        // skipped (it was pending locally): fetch from its last known revision.
        cursor = Math.min(cursor, this.rewind);
        this.rewind = null;
        await setMeta('sync.cursor', cursor);
        continue;
      }
      await setMeta('sync.cursor', cursor);
      if (rows.length < PAGE) break;
    }
    return applied;
  }

  private async applyRemote(row: RemoteRow): Promise<boolean> {
    const tbl = row.tbl as SyncedTable;
    const key = `${tbl}:${row.id}`;
    const table = tableOf(tbl);
    return db.transaction('rw', [table, db.outbox, db.shadow], async () => {
      const sh = await db.shadow.get(key);
      if (sh && sh.rev >= row.rev) return false;
      const pending = await db.outbox.get(key);
      const local = await table.get(row.id);
      if (pending) {
        // Local edits pending: never overwrite. If identical, just acknowledge.
        if (canonical(stripUpdated(local ?? null)) === canonical(stripUpdated(row.deleted ? null : row.data))) {
          await db.shadow.put({ key, tbl, id: row.id, rev: row.rev, data: row.deleted ? null : row.data });
          await db.outbox.delete(key);
          if (!row.deleted) await table.put(row.data); // adopt the server copy exactly
        }
        return false;
      }
      if (row.deleted) await table.delete(row.id);
      else await table.put(row.data);
      await db.shadow.put({ key, tbl, id: row.id, rev: row.rev, data: row.deleted ? null : row.data });
      return true;
    });
  }

  // -------------------------------------------------------------------------
  // Push
  // -------------------------------------------------------------------------

  async push(): Promise<boolean> {
    const blocked = new Set((await db.conflicts.where('status').equals('open').toArray()).map((c) => c.key));
    const entries = (await db.outbox.orderBy('seq').toArray()).filter((e) => !blocked.has(e.key));
    const blockedGroups = new Set((await db.outbox.toArray()).filter((e) => blocked.has(e.key)).map((e) => e.group));
    const ready = entries.filter((e) => !blockedGroups.has(e.group));
    if (!ready.length) return false;
    const dev = await deviceId();
    let any = false;
    // Batch without splitting groups.
    let i = 0;
    while (i < ready.length) {
      const batch: OutboxEntry[] = [];
      while (i < ready.length && (batch.length < BATCH || ready[i].group === batch[batch.length - 1]?.group)) batch.push(ready[i++]);
      const changes: (RemoteChange & { seq: number })[] = [];
      for (const e of batch) {
        const rec = await tableOf(e.tbl).get(e.id);
        const sh = await db.shadow.get(e.key);
        changes.push({ tbl: e.tbl, id: e.id, grp: e.group, base_rev: sh ? sh.rev : null, deleted: !rec, data: rec ? stripLocal(rec) : null, seq: e.seq });
      }
      const results = await this.remote.push(dev, changes.map(({ seq: _s, ...c }) => c));
      any = true;
      await this.handleResults(changes, results);
    }
    return any;
  }

  private async handleResults(changes: (RemoteChange & { seq: number })[], results: PushResult[]) {
    const rejectedGroups = new Map<string, string>();
    for (const r of results) {
      const c = changes.find((x) => x.tbl === r.tbl && x.id === r.id);
      if (!c) continue;
      const key = `${c.tbl}:${c.id}`;
      if (r.status === 'ok') {
        await db.transaction('rw', db.shadow, db.outbox, async () => {
          await db.shadow.put({ key, tbl: c.tbl as SyncedTable, id: c.id, rev: r.rev!, data: c.data });
          const cur = await db.outbox.get(key);
          if (cur && cur.seq === c.seq) await db.outbox.delete(key);
        });
      } else if (r.status === 'conflict') {
        await this.resolveOnConflict(c, r.server ?? null);
      } else if (r.status === 'rejected') {
        rejectedGroups.set(c.grp, r.reason ?? 'rejected');
        const label = LABELS[c.tbl as SyncedTable] ?? c.tbl;
        const msg = r.reason === 'insufficient_points'
          ? 'A reward allocation made on this device was rejected: the shared point balance was insufficient (points were spent on another device). It has been undone.'
          : r.reason === 'duplicate'
            ? `A duplicate ${label} was prevented (it was already recorded on another device). This device's copy has been undone.`
            : `A ${label} change was rejected by the server (${r.reason}). It has been undone.`;
        this.notice(msg);
      }
      // group_failed: stays queued and is retried (unless its group was rejected, below)
    }
    for (const [grp] of rejectedGroups) await this.rollbackGroup(grp);
  }

  private async dropLocalDuplicates(row: RemoteRow) {
    const field = UNIQUE_FIELDS[row.tbl];
    if (!field || !row.data) throw new Error(`Unexpected constraint conflict in ${row.tbl}`);
    const table = tableOf(row.tbl as SyncedTable);
    const clashes = (await table.toArray()).filter((r: any) => r.id !== row.id && r[field] === row.data[field]);
    for (const c of clashes) {
      const entry = await db.outbox.get(`${row.tbl}:${c.id}`);
      if (!entry) throw new Error(`Local ${row.tbl} record conflicts with an accepted record.`);
      await this.rollbackGroup(entry.group);
      this.notice(`A duplicate ${LABELS[row.tbl as SyncedTable] ?? row.tbl} was prevented (it was already recorded on another device). This device's copy has been undone.`);
    }
  }

  /** Restore every record of a rejected group to the server's version. */
  private async rollbackGroup(grp: string) {
    const entries = await db.outbox.where('group').equals(grp).toArray();
    let rewind: number | null = null;
    for (const e of entries) {
      const table = tableOf(e.tbl);
      await db.transaction('rw', [table, db.outbox, db.shadow], async () => {
        const sh = await db.shadow.get(e.key);
        if (sh?.data) await table.put(sh.data); else await table.delete(e.id);
        if (sh) rewind = Math.min(rewind ?? sh.rev, sh.rev);
        await db.outbox.delete(e.key);
      });
    }
    // The shadow copy may be older than the server's: pull again from there.
    if (rewind !== null) {
      this.rewind = Math.min(this.rewind ?? rewind, rewind);
      const cur = await getMeta<number>('sync.cursor', 0);
      if (rewind < cur) await setMeta('sync.cursor', rewind);
      this.again = true;
    }
  }

  private async resolveOnConflict(c: RemoteChange & { seq: number }, server: RemoteRow | null) {
    const tbl = c.tbl as SyncedTable;
    const key = `${tbl}:${c.id}`;
    const table = tableOf(tbl);
    const sh = await db.shadow.get(key);
    const base = sh?.data ?? null;
    const local = (await table.get(c.id)) ?? null;
    const serverData = server && !server.deleted ? server.data : null;
    const serverRev = server?.rev ?? 0;
    const { merged, overlapping } = threeWayMerge(base, local, serverData);

    if (!overlapping.length) {
      await db.transaction('rw', [table, db.shadow, db.outbox], async () => {
        // New base = server; local becomes the merge, still queued for push.
        await db.shadow.put({ key, tbl, id: c.id, rev: serverRev, data: serverData });
        if (merged) await table.put(merged); else await table.delete(c.id);
        if (canonical(stripUpdated(merged)) === canonical(stripUpdated(serverData))) await db.outbox.delete(key);
      });
      this.again = true;
      return;
    }
    if (FINANCIAL_TABLES.includes(tbl)) {
      const conflict: ConflictEntry = {
        key, tbl, id: c.id, createdAt: nowIso(), status: 'open', local, server: serverData, base, serverRev, fields: overlapping,
      };
      await db.conflicts.put(conflict);
      this.notice(`Conflicting edits to a ${LABELS[tbl] ?? tbl.replace(/s$/, '')} need your decision (Settings → Sync).`);
      return;
    }
    // Non-financial: last writer wins by edit time, logged for transparency.
    const localNewer = (local?.updatedAt ?? '') >= (serverData?.updatedAt ?? '');
    await db.transaction('rw', [table, db.shadow, db.outbox, db.conflicts], async () => {
      await db.shadow.put({ key, tbl, id: c.id, rev: serverRev, data: serverData });
      if (!localNewer) {
        if (serverData) await table.put(serverData); else await table.delete(c.id);
        await db.outbox.delete(key);
      }
      await db.conflicts.put({
        key, tbl, id: c.id, createdAt: nowIso(), status: 'auto_resolved', local, server: serverData, base, serverRev,
        fields: overlapping, resolution: localNewer ? 'Kept this device\'s newer edit' : 'Kept the other device\'s newer edit',
      });
    });
    this.again = true;
  }

  /** User decision on an open conflict. */
  async resolveConflict(key: string, choice: 'local' | 'server' | Record<string, 'local' | 'server'>) {
    const cf = await db.conflicts.get(key);
    if (!cf || cf.status !== 'open') return;
    const table = tableOf(cf.tbl);
    await db.transaction('rw', [table, db.shadow, db.outbox, db.conflicts], async () => {
      await db.shadow.put({ key, tbl: cf.tbl, id: cf.id, rev: cf.serverRev, data: cf.server });
      let result: any | null;
      if (choice === 'server') result = cf.server;
      else if (choice === 'local') result = cf.local;
      else {
        result = { ...(cf.server ?? cf.local) };
        for (const [f, side] of Object.entries(choice)) result[f] = (side === 'local' ? cf.local : cf.server)?.[f];
      }
      if (result) await table.put({ ...result, updatedAt: nowIso() }); else await table.delete(cf.id);
      const same = canonical(stripUpdated(result)) === canonical(stripUpdated(cf.server));
      if (same) await db.outbox.delete(key);
      else {
        const existing = await db.outbox.get(key);
        await db.outbox.put({ key, tbl: cf.tbl, id: cf.id, group: existing?.group ?? uid(), seq: Date.now() * 1000, createdAt: nowIso() });
      }
      await db.conflicts.put({ ...cf, status: 'auto_resolved', resolution: typeof choice === 'string' ? `Chose ${choice === 'local' ? 'this device' : 'the other device'}` : 'Combined field by field' });
    });
    await this.emit();
    return this.sync();
  }

  // -------------------------------------------------------------------------
  // Enabling sync and explicit dataset operations
  // -------------------------------------------------------------------------

  /**
   * First connection of this device.
   * - Empty cloud: this device's data becomes the shared dataset (uploaded).
   * - Non-empty cloud: this device downloads it (its own data is kept in a recovery snapshot).
   */
  async connect(mode: 'auto' | 'download' | 'upload' = 'auto'): Promise<'uploaded' | 'downloaded'> {
    const info = await this.remote.info();
    if (!info.isOwner) throw new Error('This account is not the owner of the Aurum dataset.');
    let action: 'uploaded' | 'downloaded';
    if (mode === 'upload' || (mode === 'auto' && info.count === 0)) {
      if (info.count > 0) throw new Error('The cloud already holds data. Replace it explicitly instead.');
      await this.enqueueEverything();
      await db.shadow.clear();
      action = 'uploaded';
    } else {
      await createRecoverySnapshot('Before downloading the shared dataset', 'pre_sync');
      await this.clearLocal();
      action = 'downloaded';
    }
    await setMeta('sync.epoch', info.epoch);
    await setMeta('sync.cursor', 0);
    await setMeta('sync.enabled', true);
    await this.sync();
    return action;
  }

  /** Owner-confirmed: replace the cloud dataset with this device's data (e.g. after restoring a backup). */
  async replaceCloudWithLocal() {
    await createRecoverySnapshot('Before replacing the cloud dataset', 'pre_sync');
    const epoch = await this.remote.resetDataset();
    await db.shadow.clear();
    await db.conflicts.clear();
    await this.enqueueEverything();
    await setMeta('sync.epoch', epoch);
    await setMeta('sync.cursor', 0);
    await this.sync();
  }

  /** Discard local data and download the cloud dataset. */
  async replaceLocalWithCloud() {
    await createRecoverySnapshot('Before re-downloading the cloud dataset', 'pre_sync');
    const info = await this.remote.info();
    await this.clearLocal();
    await setMeta('sync.epoch', info.epoch);
    await setMeta('sync.cursor', 0);
    await this.sync();
  }

  async disable() {
    await setMeta('sync.enabled', false);
    await this.emit({ phase: 'disabled' });
  }

  private async enqueueEverything() {
    const grp = uid();
    let seq = Date.now() * 1000;
    await db.transaction('rw', [...SYNCED_TABLES.map(tableOf), db.outbox], async () => {
      await db.outbox.clear();
      for (const t of SYNCED_TABLES) {
        if (t === 'ledger') {
          // The whole ledger is one group, in chronological order, so the server
          // validates point availability on the complete history at once.
          const events = (await db.ledger.toArray()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          for (const e of events) await db.outbox.put({ key: `ledger:${e.id}`, tbl: t, id: e.id, group: `${grp}:ledger`, seq: seq++, createdAt: nowIso() });
          continue;
        }
        const keys = (await tableOf(t).toCollection().primaryKeys()) as string[];
        // Small groups so one record can never block unrelated data.
        for (const id of keys) await db.outbox.put({ key: `${t}:${id}`, tbl: t, id, group: `${grp}:${t}:${id}`, seq: seq++, createdAt: nowIso() });
      }
    });
  }

  async refreshState() { await this.emit(); }
}

function stripUpdated(x: any) {
  if (!x) return x ?? null;
  const { updatedAt: _u, ...rest } = x;
  return rest;
}

function isConstraintError(e: any): boolean {
  return e?.name === 'ConstraintError' || e?.inner?.name === 'ConstraintError' || /constraint/i.test(String(e?.message));
}
