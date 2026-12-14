import { db } from '../db/db';
import { onLocalChange } from '../db/repo';
import { SyncEngine, getMeta, setMeta, type SyncState } from './engine';
import { getClient, SupabaseRemote, type SupabaseConfig } from './supabase';
import type { RemoteStore } from './remote';

/**
 * Owns the running sync engine and its automatic triggers:
 * local changes (debounced), reconnection, returning to the app,
 * realtime notifications and a slow heartbeat while the app is visible.
 */

let engine: SyncEngine | null = null;
let teardown: (() => void)[] = [];
const stateListeners = new Set<(s: SyncState | null) => void>();
let lastState: SyncState | null = null;

export const getEngine = () => engine;

export function onSyncState(fn: (s: SyncState | null) => void) {
  stateListeners.add(fn);
  fn(lastState);
  return () => { stateListeners.delete(fn); };
}

const envConfig = (): SupabaseConfig | null => {
  const url = (import.meta as any).env?.VITE_SUPABASE_URL;
  const anonKey = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY;
  return url && anonKey ? { url, anonKey } : null;
};

export async function getSyncConfig(): Promise<SupabaseConfig | null> {
  return (await getMeta<SupabaseConfig | null>('sync.config', null)) ?? envConfig();
}
export async function saveSyncConfig(c: SupabaseConfig | null) {
  await setMeta('sync.config', c);
}

export async function startEngine(remote?: RemoteStore) {
  stopEngine();
  let r = remote;
  if (!r) {
    const cfg = await getSyncConfig();
    if (!cfg) return null;
    const sb = getClient(cfg);
    const { data } = await sb.auth.getSession();
    if (!data.session) return null;
    r = new SupabaseRemote(sb);
  }
  engine = new SyncEngine(r);
  teardown.push(engine.subscribe((s) => { lastState = s; stateListeners.forEach((l) => l(s)); }));
  let timer: ReturnType<typeof setTimeout> | null = null;
  const soon = (ms = 1500) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => engine?.sync(), ms);
  };
  teardown.push(onLocalChange(() => soon()));
  if (typeof window !== 'undefined') {
    const online = () => soon(200);
    const visible = () => { if (document.visibilityState === 'visible') soon(200); };
    window.addEventListener('online', online);
    window.addEventListener('offline', () => engine?.refreshState());
    document.addEventListener('visibilitychange', visible);
    const beat = setInterval(() => { if (document.visibilityState === 'visible') engine?.sync(); }, 60_000);
    teardown.push(() => { window.removeEventListener('online', online); document.removeEventListener('visibilitychange', visible); clearInterval(beat); });
  }
  if (r.subscribe) teardown.push(r.subscribe(() => soon(300)));
  if (await getMeta('sync.enabled', false)) engine.sync();
  else engine.refreshState();
  return engine;
}

export function stopEngine() {
  teardown.forEach((f) => { try { f(); } catch { /* ignore */ } });
  teardown = [];
  engine = null;
  lastState = null;
  stateListeners.forEach((l) => l(null));
}

export async function pendingCount() {
  return db.outbox.count();
}
