import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { buildPlan, loadAll, type DataSet, type Plan } from '../services/data';
import { todayLocal } from '../domain/dates';
import { onSyncState } from '../sync/manager';
import type { SyncState } from '../sync/engine';
import type { ForecastInput } from '../domain/forecast';

/** All user data, live: re-renders whenever IndexedDB changes (local edits or sync). */
export function useData(): DataSet | undefined {
  return useLiveQuery(() => loadAll(), [db.name]);
}

export function useToday(): string {
  const [t, setT] = useState(todayLocal());
  useEffect(() => {
    const i = setInterval(() => setT(todayLocal()), 60_000);
    return () => clearInterval(i);
  }, []);
  return t;
}

export function usePlan(data: DataSet | undefined, today: string, transform?: (i: ForecastInput) => ForecastInput): Plan | undefined {
  return useMemo(() => (data ? buildPlan(data, today, transform) : undefined), [data, today, transform]);
}

export function useSyncState(): SyncState | null {
  const [s, setS] = useState<SyncState | null>(null);
  useEffect(() => onSyncState(setS), []);
  return s;
}

export function useMedia(query: string): boolean {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const h = () => setM(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, [query]);
  return m;
}

export const usePhone = () => useMedia('(max-width: 640px)');

export function useOutboxProvisional(): Set<string> {
  const keys = useLiveQuery(async () => {
    const enabled = (await db.meta.get('sync.enabled'))?.value === true;
    if (!enabled) return [] as string[];
    return (await db.outbox.toArray()).map((o) => o.key);
  }, [db.name]);
  return useMemo(() => new Set(keys ?? []), [keys]);
}
