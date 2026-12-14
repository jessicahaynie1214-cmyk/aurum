import type { Cents } from './types';

/**
 * Money helpers. Amounts are integer cents. Any operation that can produce a
 * fractional cent (interest, proportional splits, division) must go through
 * `roundCents`, which rounds half away from zero — the conventional accounting
 * rounding rule — so results are deterministic and documented.
 */

export function roundCents(x: number): Cents {
  if (!Number.isFinite(x)) throw new Error('Non-finite monetary value');
  const r = Math.sign(x) * Math.round(Math.abs(x) + 1e-9);
  return r === 0 ? 0 : r; // avoid -0
}

export function assertCents(x: number): Cents {
  if (!Number.isInteger(x)) throw new Error(`Monetary value must be integer cents: ${x}`);
  return x;
}

export const sumCents = (xs: Cents[]): Cents => xs.reduce((a, b) => a + b, 0);

/** Divide cents into n parts, rounding UP so a required contribution is never understated. */
export function ceilDiv(amount: Cents, n: number): Cents {
  if (n <= 0) return amount;
  return Math.ceil(amount / n);
}

/** Parse user input such as "1,234.56", "$12", "-4.5", "(30.00)". Returns null when invalid. */
export function parseMoney(input: string | number | null | undefined): Cents | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') return Number.isFinite(input) ? roundCents(input * 100) : null;
  let s = input.trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[$£€,\s]/g, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (!/^\d*(\.\d*)?$/.test(s) || s === '' || s === '.') return null;
  const [whole, frac = ''] = s.split('.');
  const frac3 = (frac + '000').slice(0, 3);
  let cents = Number(whole || '0') * 100 + Number(frac3.slice(0, 2));
  if (Number(frac3[2]) >= 5) cents += 1; // half-up on the third decimal
  return neg ? -cents : cents;
}

let fmtCache: { key: string; fmt: Intl.NumberFormat } | null = null;
export function formatMoney(c: Cents | null | undefined, currency = 'USD', locale = 'en-US'): string {
  if (c === null || c === undefined || !Number.isFinite(c)) return '—';
  const key = `${currency}|${locale}`;
  if (!fmtCache || fmtCache.key !== key) {
    fmtCache = { key, fmt: new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: 2 }) };
  }
  return fmtCache.fmt.format(c / 100);
}

/** Plain decimal string for inputs, e.g. 123456 -> "1234.56". */
export function centsToInput(c: Cents | null | undefined): string {
  if (c === null || c === undefined) return '';
  const neg = c < 0;
  const a = Math.abs(c);
  return `${neg ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

export const bpsToPercent = (bps: number | undefined) => (bps ?? 0) / 100;
export function parsePercentToBps(s: string): number | null {
  const t = s.trim().replace('%', '');
  if (!t) return null;
  if (!/^\d*(\.\d{0,3})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
