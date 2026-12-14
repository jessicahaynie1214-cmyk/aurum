import { createContext, useContext } from 'react';
import type { DataSet, Plan } from '../services/data';

export type Route = 'treasury' | 'oracle' | 'destiny' | 'grimoire' | 'bazaar' | 'review' | 'settings' | 'sync' | 'backup' | 'reports' | 'setup';

export interface AppContext {
  data: DataSet;
  plan: Plan;
  today: string;
  route: Route;
  sub: string | null;
  go: (r: Route, sub?: string) => void;
  money: (c: number | null | undefined) => string;
}

export const Ctx = createContext<AppContext | null>(null);
export function useApp(): AppContext {
  const c = useContext(Ctx);
  if (!c) throw new Error('App context missing');
  return c;
}
