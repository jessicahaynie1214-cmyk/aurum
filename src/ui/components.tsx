import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { centsToInput, formatMoney, parseMoney } from '../domain/money';
import { formatDate } from '../domain/dates';
import type { Cents } from '../domain/types';

// ---------------------------------------------------------------------------
// Toasts & error reporting
// ---------------------------------------------------------------------------

export interface Toast { id: number; kind: 'ok' | 'error' | 'info'; text: string }
let toastSeq = 0;
const toastListeners = new Set<(t: Toast[]) => void>();
let toasts: Toast[] = [];
export function toast(text: string, kind: Toast['kind'] = 'ok') {
  const t = { id: ++toastSeq, kind, text };
  toasts = [...toasts, t].slice(-4);
  toastListeners.forEach((l) => l(toasts));
  setTimeout(() => { toasts = toasts.filter((x) => x.id !== t.id); toastListeners.forEach((l) => l(toasts)); }, kind === 'error' ? 8000 : 3500);
}
export function Toasts() {
  const [list, setList] = useState<Toast[]>([]);
  useEffect(() => { toastListeners.add(setList); return () => { toastListeners.delete(setList); }; }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>)}
    </div>
  );
}

/** Run an action, surfacing validation/storage errors to the user. Returns true on success. */
export async function attempt(fn: () => Promise<unknown>, success?: string): Promise<boolean> {
  try {
    await fn();
    if (success) toast(success);
    return true;
  } catch (e: any) {
    console.error(e);
    toast(e?.message ?? 'Something went wrong.', 'error');
    return false;
  }
}

// ---------------------------------------------------------------------------
// Formatting helpers bound to settings
// ---------------------------------------------------------------------------

export function Money({ c, currency, signed, className }: { c: Cents | null | undefined; currency?: string; signed?: boolean; className?: string }) {
  const neg = (c ?? 0) < 0;
  const text = formatMoney(c ?? null, currency);
  return <span className={`num ${neg ? 'neg' : ''} ${className ?? ''}`}>{signed && (c ?? 0) > 0 ? '+' : ''}{text}</span>;
}

export const fmtDate = formatDate;

// ---------------------------------------------------------------------------
// Layout primitives
// ---------------------------------------------------------------------------

export function Card({ title, subtitle, actions, children, className, symbol }: { title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; symbol?: string }) {
  return (
    <section className={`card ${className ?? ''}`}>
      {(title || actions) && (
        <header className="card-head">
          <div>
            {title && <h3>{symbol && <span className="sym" aria-hidden>{symbol}</span>}{title}</h3>}
            {subtitle && <p className="muted small">{subtitle}</p>}
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'good' | 'bad' | 'warn' }) {
  return (
    <div className={`stat ${tone ? `tone-${tone}` : ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'good' | 'bad' | 'warn' | 'info' | 'accent' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Progress({ value, tone, label }: { value: number; tone?: string; label?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className="progress" role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className="progress-fill" style={{ width: `${v}%`, background: tone }} />
    </div>
  );
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="empty"><p>{children}</p>{action}</div>;
}

export function Callout({ tone = 'info', title, children }: { tone?: 'info' | 'warn' | 'bad' | 'good'; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className={`callout callout-${tone}`} role={tone === 'bad' ? 'alert' : undefined}>
      {title && <strong className="callout-title">{title}</strong>}
      <div>{children}</div>
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: ReactNode }[] }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} className={`tab ${value === t.value ? 'active' : ''}`} onClick={() => onChange(t.value)} type="button">
          {t.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Buttons & dialogs
// ---------------------------------------------------------------------------

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' | 'subtle'; small?: boolean };
export function Button({ variant = 'subtle', small, className, ...p }: BtnProps) {
  return <button type="button" {...p} className={`btn btn-${variant} ${small ? 'btn-small' : ''} ${className ?? ''}`} />;
}

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Keep the latest onClose without re-running the open effect (which moves focus) on every render.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Only the top-most dialog reacts to Escape.
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (e.key === 'Escape' && dialogs[dialogs.length - 1] === ref.current) closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    return () => {
      document.removeEventListener('keydown', onKey);
      setTimeout(() => { if (!document.querySelector('[role="dialog"]')) document.body.classList.remove('modal-open'); }, 0);
      prev?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} ref={ref}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}

export function useConfirm() {
  const [state, setState] = useState<{ title: string; body: ReactNode; confirm: string; danger?: boolean; resolve: (v: boolean) => void } | null>(null);
  const ask = (title: string, body: ReactNode, confirm = 'Confirm', danger = false) =>
    new Promise<boolean>((resolve) => setState({ title, body, confirm, danger, resolve }));
  const close = (v: boolean) => { state?.resolve(v); setState(null); };
  const element = (
    <Modal open={!!state} onClose={() => close(false)} title={state?.title ?? ''}
      footer={<><Button onClick={() => close(false)}>Cancel</Button><Button variant={state?.danger ? 'danger' : 'primary'} onClick={() => close(true)}>{state?.confirm}</Button></>}>
      <div>{state?.body}</div>
    </Modal>
  );
  return { ask, element };
}

// ---------------------------------------------------------------------------
// Form fields
// ---------------------------------------------------------------------------

export function Field({ label, hint, error, children, inline }: { label: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode; inline?: boolean }) {
  return (
    <label className={`field ${inline ? 'field-inline' : ''}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && !error && <span className="field-hint">{hint}</span>}
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}

export function TextInput({ value, onChange, ...p }: { value: string | undefined; onChange: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  return <input {...p} className={`input ${p.className ?? ''}`} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
}

export function TextArea({ value, onChange, rows = 3 }: { value: string | undefined; onChange: (v: string) => void; rows?: number }) {
  return <textarea className="input" rows={rows} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
}

/**
 * Money entry. Keeps the user's text while typing; reports integer cents
 * (or undefined when empty) so no floating-point values ever reach the data.
 */
export function MoneyInput({ value, onChange, allowNegative, placeholder, required, ariaLabel }: { value: Cents | undefined | null; onChange: (c: Cents | undefined) => void; allowNegative?: boolean; placeholder?: string; required?: boolean; ariaLabel?: string }) {
  const [text, setText] = useState(centsToInput(value ?? undefined));
  const [err, setErr] = useState<string | null>(null);
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) { setText(centsToInput(value ?? undefined)); last.current = value; }
  }, [value]);
  return (
    <span className="money-input">
      <span className="money-prefix" aria-hidden>$</span>
      <input
        className={`input num ${err ? 'invalid' : ''}`}
        inputMode="decimal"
        aria-label={ariaLabel}
        placeholder={placeholder ?? (required ? 'Required' : '0.00')}
        value={text}
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          if (!t.trim()) { setErr(null); last.current = undefined; onChange(undefined); return; }
          const c = parseMoney(t);
          if (c === null || (!allowNegative && c < 0)) { setErr('Enter a valid amount'); return; }
          setErr(null);
          last.current = c;
          onChange(c);
        }}
        onBlur={() => { if (!err && text.trim()) { const c = parseMoney(text); if (c !== null) setText(centsToInput(c)); } }}
      />
      {err && <span className="field-error">{err}</span>}
    </span>
  );
}

export function NumberInput({ value, onChange, min, max, step, ariaLabel }: { value: number | undefined; onChange: (n: number | undefined) => void; min?: number; max?: number; step?: number; ariaLabel?: string }) {
  return (
    <input className="input num" type="number" inputMode="numeric" aria-label={ariaLabel} min={min} max={max} step={step ?? 1}
      value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
  );
}

export function DateInput({ value, onChange, ariaLabel, min }: { value: string | undefined; onChange: (v: string) => void; ariaLabel?: string; min?: string }) {
  return <input className="input" type="date" aria-label={ariaLabel} min={min} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
}

export function Select<T extends string>({ value, onChange, options, ariaLabel }: { value: T | undefined; onChange: (v: T) => void; options: { value: T; label: string }[]; ariaLabel?: string }) {
  return (
    <select className="input" aria-label={ariaLabel} value={value ?? ''} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  const id = useId();
  return (
    <label className="toggle" htmlFor={id}>
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden><span className="toggle-thumb" /></span>
      <span>{label}</span>
    </label>
  );
}

export function PercentInput({ bps, onChange, ariaLabel }: { bps: number | undefined; onChange: (bps: number | undefined) => void; ariaLabel?: string }) {
  const [text, setText] = useState(bps === undefined ? '' : String(bps / 100));
  return (
    <span className="money-input">
      <input className="input num" inputMode="decimal" aria-label={ariaLabel} value={text} placeholder="0.00"
        onChange={(e) => {
          setText(e.target.value);
          const t = e.target.value.trim();
          if (!t) return onChange(undefined);
          if (/^\d*(\.\d{0,3})?$/.test(t)) onChange(Math.round(Number(t) * 100));
        }} />
      <span className="money-suffix" aria-hidden>%</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Minimal SVG charts (bundled, offline, no external libraries)
// ---------------------------------------------------------------------------

export interface Series { name: string; color: string; points: { x: string; y: number }[]; dashed?: boolean }

export function LineChart({ series, height = 220, format = (v: number) => String(v), yZero = true, ariaLabel }: { series: Series[]; height?: number; format?: (v: number) => string; yZero?: boolean; ariaLabel: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort();
  if (xs.length === 0) return <Empty>No history yet — finalise a financial review to start charting.</Empty>;
  const ys = series.flatMap((s) => s.points.map((p) => p.y));
  let min = Math.min(...ys, yZero ? 0 : Infinity);
  let max = Math.max(...ys, yZero ? 0 : -Infinity);
  if (min === max) { max += 1; min -= yZero ? 0 : 1; }
  const W = 640, H = height, L = 64, R = 12, T = 12, B = 28;
  const x = (i: number) => L + (xs.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (xs.length - 1));
  const y = (v: number) => T + (1 - (v - min) / (max - min)) * (H - T - B);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => min + t * (max - min));
  return (
    <figure className="chart" aria-label={ariaLabel}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}
        onPointerMove={(e) => {
          const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - rect.left) / rect.width) * W;
          let best = 0;
          xs.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
          setHover(best);
        }}
        onPointerLeave={() => setHover(null)}>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="grid" />
            <text x={L - 6} y={y(t) + 4} textAnchor="end" className="axis">{format(t)}</text>
          </g>
        ))}
        {xs.map((d, i) => (xs.length <= 8 || i % Math.ceil(xs.length / 8) === 0) && (
          <text key={d} x={x(i)} y={H - 8} textAnchor="middle" className="axis">{formatDate(d, 'month')}</text>
        ))}
        {series.map((s) => {
          const pts = s.points.map((p) => `${x(xs.indexOf(p.x))},${y(p.y)}`).join(' ');
          return (
            <g key={s.name}>
              <polyline points={pts} fill="none" stroke={s.color} strokeWidth={2.5} strokeDasharray={s.dashed ? '6 5' : undefined} strokeLinejoin="round" />
              {s.points.map((p) => <circle key={p.x} cx={x(xs.indexOf(p.x))} cy={y(p.y)} r={3.5} fill={s.color} />)}
            </g>
          );
        })}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="hover-line" />}
      </svg>
      <figcaption className="chart-legend">
        {series.map((s) => <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>)}
        {hover !== null && (
          <span className="chart-readout">
            {formatDate(xs[hover])}: {series.map((s) => { const p = s.points.find((q) => q.x === xs[hover]); return p ? `${s.name} ${format(p.y)}` : null; }).filter(Boolean).join(' · ')}
          </span>
        )}
      </figcaption>
    </figure>
  );
}

export function BarList({ rows, format }: { rows: { label: string; value: number; color?: string }[]; format: (v: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
  return (
    <div className="barlist">
      {rows.map((r) => (
        <div key={r.label} className="barlist-row">
          <span className="barlist-label">{r.label}</span>
          <span className="barlist-track"><span className="barlist-fill" style={{ width: `${(Math.abs(r.value) / max) * 100}%`, background: r.color }} /></span>
          <span className="num barlist-value">{format(r.value)}</span>
        </div>
      ))}
    </div>
  );
}
