import { canonical } from './remote';

const IGNORE = new Set(['updatedAt']);

export interface MergeResult {
  merged: any | null;
  overlapping: string[];
}

/**
 * Field-level three-way merge of one record.
 * base = last version both sides agreed on (the server version this device last saw).
 * A field changed on only one side takes that side's value. A field changed on
 * both sides to different values is "overlapping" and needs a decision.
 * Deletion versus edit is always overlapping.
 */
export function threeWayMerge(base: any | null, local: any | null, server: any | null): MergeResult {
  if (local === null && server === null) return { merged: null, overlapping: [] };
  if (local === null || server === null) {
    const other = local ?? server;
    const changedSinceBase = base === null || canonical(strip(other)) !== canonical(strip(base));
    if (!changedSinceBase) return { merged: null, overlapping: [] }; // one side deleted, other untouched → delete
    return { merged: other, overlapping: ['(deleted on one device, edited on another)'] };
  }
  const merged: any = {};
  const overlapping: string[] = [];
  const keys = new Set([...Object.keys(local), ...Object.keys(server), ...Object.keys(base ?? {})]);
  for (const k of keys) {
    if (IGNORE.has(k)) continue;
    const b = base?.[k];
    const l = local[k];
    const s = server[k];
    const eq = (x: any, y: any) => canonical(x) === canonical(y);
    let v: any;
    if (eq(l, s)) v = l;
    else if (base && eq(l, b)) v = s;
    else if (base && eq(s, b)) v = l;
    else { overlapping.push(k); v = l; }
    if (v !== undefined) merged[k] = v;
  }
  merged.updatedAt = new Date().toISOString();
  return { merged, overlapping };
}

function strip(x: any) {
  if (!x) return x;
  const { updatedAt: _u, ...rest } = x;
  return rest;
}

export const FIELD_LABELS: Record<string, string> = {
  balance: 'Balance', balanceDate: 'Balance date', name: 'Name', amount: 'Amount', netAmount: 'Net amount', targetAmount: 'Target amount',
  minimumPayment: 'Minimum payment', aprBps: 'APR', status: 'Status', price: 'Price', fundingPayday: 'Paycheck', cashCushion: 'Cash cushion',
};
