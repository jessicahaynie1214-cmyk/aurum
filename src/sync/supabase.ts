import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { PushResult, RemoteChange, RemoteRow, RemoteStore, SyncInfo } from './remote';

/**
 * Supabase implementation of the sync contract.
 * Uses only the public anon key and the signed-in owner's session.
 * Reads go through Row Level Security; writes only through push_changes().
 */

export interface SupabaseConfig { url: string; anonKey: string }

export function validateConfig(c: SupabaseConfig): string | null {
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(c.url.trim()) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(c.url.trim())) {
    return 'Project URL should look like https://abcdefgh.supabase.co';
  }
  const key = c.anonKey.trim();
  if (key.length < 30) return 'Paste the project\'s anon / publishable key.';
  try {
    const payload = key.split('.')[1];
    if (payload) {
      const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
      if (json.role === 'service_role') return 'That is the SERVICE ROLE key. Never put it in the app — use the anon / publishable key.';
    }
  } catch { /* non-JWT publishable keys are fine */ }
  if (/^sb_secret_/.test(key)) return 'That is a SECRET key. Use the publishable (anon) key.';
  return null;
}

let client: SupabaseClient | null = null;
let clientKey = '';

export function getClient(c: SupabaseConfig): SupabaseClient {
  const k = `${c.url}|${c.anonKey}`;
  if (!client || clientKey !== k) {
    client = createClient(c.url.trim().replace(/\/$/, ''), c.anonKey.trim(), {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'aurum.auth' },
    });
    clientKey = k;
  }
  return client;
}

function fail(error: any): never {
  const msg = error?.message ?? String(error);
  throw new Error(msg);
}

export class SupabaseRemote implements RemoteStore {
  constructor(private sb: SupabaseClient) {}

  async info(): Promise<SyncInfo> {
    const { data, error } = await this.sb.rpc('sync_info');
    if (error) fail(error);
    return { epoch: Number(data.epoch), maxRev: Number(data.maxRev), count: Number(data.count), isOwner: !!data.isOwner };
  }

  async push(device: string, changes: RemoteChange[]): Promise<PushResult[]> {
    const { data, error } = await this.sb.rpc('push_changes', { p_device: device, p_changes: changes });
    if (error) fail(error);
    return (data as any[]).map((r) => ({ ...r, rev: r.rev === undefined || r.rev === null ? undefined : Number(r.rev) }));
  }

  async pull(since: number, limit: number): Promise<RemoteRow[]> {
    const { data, error } = await this.sb.from('records').select('tbl,id,rev,deleted,data,updated_at').gt('rev', since).order('rev', { ascending: true }).limit(limit);
    if (error) fail(error);
    return (data ?? []).map((r: any) => ({ ...r, rev: Number(r.rev) }));
  }

  async resetDataset(): Promise<number> {
    const { data, error } = await this.sb.rpc('reset_dataset');
    if (error) fail(error);
    return Number(data);
  }

  subscribe(onChange: () => void) {
    const ch = this.sb.channel('aurum-records')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'records' }, () => onChange())
      .subscribe();
    return () => { this.sb.removeChannel(ch); };
  }
}
