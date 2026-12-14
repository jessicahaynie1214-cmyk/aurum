import type { ISODate } from './types';

/**
 * Calendar-date helpers. Dates are ISO `YYYY-MM-DD` strings representing the
 * user's local calendar day. Arithmetic is done on UTC day numbers so it is
 * immune to time zones and daylight-saving transitions.
 */

const MS_PER_DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

export function isISODate(s: unknown): s is ISODate {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= daysInMonth(y, m);
}

export function toDayNum(d: ISODate): number {
  const [y, m, dd] = d.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, dd) / MS_PER_DAY);
}

export function fromDayNum(n: number): ISODate {
  const dt = new Date(n * MS_PER_DAY);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export const addDays = (d: ISODate, n: number): ISODate => fromDayNum(toDayNum(d) + n);
/** Number of days from a to b (b − a). */
export const diffDays = (a: ISODate, b: ISODate): number => toDayNum(b) - toDayNum(a);
export const minDate = (...ds: ISODate[]) => ds.reduce((a, b) => (a < b ? a : b));
export const maxDate = (...ds: ISODate[]) => ds.reduce((a, b) => (a > b ? a : b));

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parts(d: ISODate) {
  const [y, m, dd] = d.split('-').map(Number);
  return { y, m, d: dd };
}

export function makeDate(y: number, m: number, d: number): ISODate {
  // normalise month overflow
  const yy = y + Math.floor((m - 1) / 12);
  const mm = (((m - 1) % 12) + 12) % 12 + 1;
  const dd = Math.min(d, daysInMonth(yy, mm));
  return `${yy}-${pad(mm)}-${pad(dd)}`;
}

/** Add calendar months, clamping to the month end. `dayOfMonth` keeps the original anchor day. */
export function addMonths(d: ISODate, n: number, dayOfMonth?: number): ISODate {
  const p = parts(d);
  return makeDate(p.y, p.m + n, dayOfMonth ?? p.d);
}

export function todayLocal(now: Date = new Date()): ISODate {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function quarterOf(d: ISODate): { year: number; q: number; key: string } {
  const { y, m } = parts(d);
  const q = Math.floor((m - 1) / 3) + 1;
  return { year: y, q, key: `${y}-Q${q}` };
}

export function quarterStart(year: number, q: number): ISODate {
  return makeDate(year, (q - 1) * 3 + 1, 1);
}

export function quarterEnd(year: number, q: number): ISODate {
  const m = q * 3;
  return makeDate(year, m, daysInMonth(year, m));
}

export const yearStart = (y: number) => `${y}-01-01`;
export const yearEnd = (y: number) => `${y}-12-31`;

/** All quarters overlapping [from, to], in order. */
export function quartersBetween(from: ISODate, to: ISODate) {
  const out: { year: number; q: number; key: string; start: ISODate; end: ISODate }[] = [];
  let { year, q } = quarterOf(from);
  for (let i = 0; i < 400; i++) {
    const start = quarterStart(year, q);
    if (start > to) break;
    out.push({ year, q, key: `${year}-Q${q}`, start, end: quarterEnd(year, q) });
    q++;
    if (q > 4) { q = 1; year++; }
  }
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function weekday(d: ISODate): number {
  return ((toDayNum(d) % 7) + 4 + 7) % 7; // 1970-01-01 was a Thursday
}

export function formatDate(d: ISODate | undefined | null, style: 'short' | 'long' | 'month' = 'short'): string {
  if (!d) return '—';
  const { y, m, d: dd } = parts(d);
  if (style === 'month') return `${MONTHS[m - 1]} ${y}`;
  if (style === 'long') return `${WEEKDAYS[weekday(d)]} ${dd} ${MONTHS[m - 1]} ${y}`;
  return `${dd} ${MONTHS[m - 1]} ${y}`;
}

/** Inclusive day count of a range, for multi-day routine entries. */
export const inclusiveDays = (from: ISODate, to?: ISODate) => (to ? diffDays(from, to) + 1 : 1);
