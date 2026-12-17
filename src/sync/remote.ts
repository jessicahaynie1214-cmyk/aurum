/**
 * Contract between the client sync engine and the authoritative server.
 * Implemented by SupabaseRemote (production) and MemoryRemote (tests), which
 * mirror the same rules as the SQL function `push_changes`.
 */

export interface RemoteRow {
  tbl: string;
  id: string;
  rev: number;
  deleted: boolean;
  data: any | null;
  updated_at?: string;
}

export interface RemoteChange {
  tbl: string;
  id: string;
  grp: string;
  base_rev: number | null;
  deleted: boolean;
  data: any | null;
}

export type PushStatus = 'ok' | 'conflict' | 'rejected' | 'group_failed';

export interface PushResult {
  tbl: string;
  id: string;
  status: PushStatus;
  rev?: number;
  server?: RemoteRow | null;
  reason?: string;
}

export interface SyncInfo {
  epoch: number;
  maxRev: number;
  count: number;
  isOwner: boolean;
}

export interface RemoteStore {
  info(): Promise<SyncInfo>;
  push(device: string, changes: RemoteChange[]): Promise<PushResult[]>;
  pull(sinceRev: number, limit: number): Promise<RemoteRow[]>;
  /** Owner-only explicit action: delete the shared dataset and start a new epoch. */
  resetDataset(): Promise<number>;
  subscribe?(onChange: () => void): () => void;
}

export const IMMUTABLE_REMOTE = new Set(['ledger', 'snapshots', 'routineEntries']);
export const UNIQUE_FIELDS: Record<string, string> = { ledger: 'dedupeKey', snapshots: 'reviewId', reservations: 'allocationId' };

/** Canonical JSON for equality (key order independent). */
export function canonical(v: any): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

/** Available points on the server (mirrors available_points() after migration 0002): awards + corrections − reservations + releases (consumption is neutral). */
export function serverAvailablePoints(rows: Iterable<RemoteRow>): number {
  let total = 0;
  for (const r of rows) {
    if (r.tbl !== 'ledger' || r.deleted || !r.data) continue;
    const p = Number(r.data.points) || 0;
    switch (r.data.type) {
      case 'routine_award': case 'milestone_award': case 'threshold_award': case 'project_bonus': case 'correction':
      case 'achievement_award': case 'cycle_bonus': total += p; break;
      case 'reward_reservation': total -= p; break;
      case 'reservation_release': total += p; break;
    }
  }
  return total;
}

/**
 * In-memory authoritative server with the same semantics as push_changes():
 * - per-group atomicity (all changes of a group apply, or none),
 * - optimistic concurrency on base_rev,
 * - append-only tables are idempotent inserts and can never be changed or deleted,
 * - unique dedupe keys / review snapshots / reservation-per-allocation,
 * - point availability validated whenever a group adds a reward reservation.
 */
export class MemoryRemote implements RemoteStore {
  rows = new Map<string, RemoteRow>();
  rev = 0;
  epoch = 1;
  online = true;
  pushes = 0;
  private listeners = new Set<() => void>();

  private check() { if (!this.online) throw new Error('Network unavailable'); }

  async info(): Promise<SyncInfo> {
    this.check();
    return { epoch: this.epoch, maxRev: this.rev, count: [...this.rows.values()].filter((r) => !r.deleted).length, isOwner: true };
  }

  async pull(since: number, limit: number): Promise<RemoteRow[]> {
    this.check();
    return [...this.rows.values()].filter((r) => r.rev > since).sort((a, b) => a.rev - b.rev).slice(0, limit).map((r) => structuredClone(r));
  }

  async resetDataset(): Promise<number> {
    this.check();
    this.rows.clear();
    this.epoch++;
    return this.epoch;
  }

  subscribe(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  async push(_device: string, changes: RemoteChange[]): Promise<PushResult[]> {
    this.check();
    this.pushes++;
    const results: PushResult[] = [];
    const groups: string[] = [];
    for (const c of changes) if (!groups.includes(c.grp)) groups.push(c.grp);
    for (const g of groups) {
      const members = changes.filter((c) => c.grp === g);
      const backup = new Map([...this.rows].map(([k, v]) => [k, structuredClone(v)]));
      const backupRev = this.rev;
      const gr: PushResult[] = [];
      let failed: PushResult | null = null;
      let addsReservation = false;
      for (const c of members) {
        const r = this.applyOne(c);
        gr.push(r);
        if (r.status !== 'ok') { failed = r; break; }
        if (c.tbl === 'ledger' && !c.deleted && c.data?.type === 'reward_reservation' && r.reason !== 'exists') addsReservation = true;
      }
      if (!failed && addsReservation && serverAvailablePoints(this.rows.values()) < 0) {
        const idx = members.findIndex((c) => c.tbl === 'ledger' && c.data?.type === 'reward_reservation');
        gr[idx] = { tbl: members[idx].tbl, id: members[idx].id, status: 'rejected', reason: 'insufficient_points' };
        failed = gr[idx];
      }
      if (failed) {
        this.rows = backup;
        this.rev = backupRev;
        for (const c of members) {
          const own = gr.find((x) => x === failed && x.tbl === c.tbl && x.id === c.id);
          results.push(own ?? { tbl: c.tbl, id: c.id, status: 'group_failed', reason: failed.reason ?? failed.status });
        }
      } else results.push(...gr);
    }
    if (results.some((r) => r.status === 'ok')) this.listeners.forEach((l) => l());
    return results;
  }

  private applyOne(c: RemoteChange): PushResult {
    const key = `${c.tbl}:${c.id}`;
    const ex = this.rows.get(key);
    if (IMMUTABLE_REMOTE.has(c.tbl)) {
      if (c.deleted) return { tbl: c.tbl, id: c.id, status: 'rejected', reason: 'immutable' };
      if (ex) {
        if (canonical(ex.data) === canonical(c.data)) return { tbl: c.tbl, id: c.id, status: 'ok', rev: ex.rev, reason: 'exists' };
        return { tbl: c.tbl, id: c.id, status: 'rejected', reason: 'immutable' };
      }
    } else if (ex) {
      if (ex.rev !== c.base_rev) {
        if (ex.deleted === c.deleted && canonical(ex.data) === canonical(c.data)) return { tbl: c.tbl, id: c.id, status: 'ok', rev: ex.rev };
        return { tbl: c.tbl, id: c.id, status: 'conflict', server: structuredClone(ex), reason: 'stale_base' };
      }
    } else if (c.base_rev !== null && c.base_rev !== undefined) {
      // Record vanished on the server (dataset reset) — treat as conflict with nothing.
      return { tbl: c.tbl, id: c.id, status: 'conflict', server: null, reason: 'missing' };
    }
    const uf = UNIQUE_FIELDS[c.tbl];
    if (uf && !c.deleted && c.data?.[uf] !== undefined && c.data?.[uf] !== null) {
      for (const r of this.rows.values()) {
        if (r.tbl === c.tbl && r.id !== c.id && !r.deleted && r.data?.[uf] === c.data[uf]) {
          return { tbl: c.tbl, id: c.id, status: 'rejected', reason: 'duplicate' };
        }
      }
    }
    if (c.tbl === 'achievementCycles' && !c.deleted && c.data?.status === 'active') {
      // Mirrors the unique index records_one_active_cycle (migration 0002).
      for (const r of this.rows.values()) {
        if (r.tbl === c.tbl && r.id !== c.id && !r.deleted && r.data?.status === 'active') {
          return { tbl: c.tbl, id: c.id, status: 'rejected', reason: 'duplicate' };
        }
      }
    }
    const rev = ++this.rev;
    this.rows.set(key, { tbl: c.tbl, id: c.id, rev, deleted: c.deleted, data: c.deleted ? null : structuredClone(c.data), updated_at: new Date().toISOString() });
    return { tbl: c.tbl, id: c.id, status: 'ok', rev };
  }
}
