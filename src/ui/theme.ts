import type { ThemeSettings } from '../domain/types';

/**
 * Theme tokens → CSS variables. Text colours are DERIVED from the chosen
 * backgrounds so body text always meets WCAG AA contrast (4.5:1) whatever
 * colours the user picks; accent-coloured text is adjusted the same way.
 */

function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h || '000000', 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toHex = (r: number, g: number, b: number) => '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

export function mix(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return toHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

/** Move `fg` toward black or white until it reaches `ratio` against every background. */
export function ensureContrast(fg: string, bgs: string[], ratio = 4.5): string {
  const ok = (c: string) => bgs.every((bg) => contrast(c, bg) >= ratio);
  if (ok(fg)) return fg;
  const darkBg = luminance(bgs[0]) < 0.5;
  const target = darkBg ? '#ffffff' : '#000000';
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const c = mix(fg, target, t);
    if (ok(c)) return c;
  }
  return target;
}

export function themeVariables(t: ThemeSettings): Record<string, string> {
  const dark = luminance(t.background) < 0.4;
  const bg = t.background;
  const surface = t.surface;
  const surface2 = mix(surface, dark ? '#ffffff' : '#000000', 0.06);
  const baseText = dark ? '#f3eee2' : '#1d1828';
  const text = ensureContrast(baseText, [bg, surface, surface2], 7);
  const muted = ensureContrast(mix(text, bg, 0.35), [bg, surface, surface2], 4.5);
  const accentText = ensureContrast(t.accent, [bg, surface, surface2], 4.5);
  const onAccent = contrast('#ffffff', t.accent) >= contrast('#111111', t.accent) ? '#ffffff' : '#111111';
  const border = mix(surface, t.accent, 0.28);
  const vars: Record<string, string> = {
    '--bg': bg,
    '--surface': surface,
    '--surface-2': surface2,
    '--text': text,
    '--muted': muted,
    '--accent': t.accent,
    '--accent-text': accentText,
    '--on-accent': onAccent,
    '--border': border,
    '--border-soft': mix(surface, text, 0.12),
    '--danger': ensureContrast(dark ? '#ff8a7a' : '#b3261e', [bg, surface]),
    '--warning': ensureContrast(dark ? '#f0c060' : '#8a5a00', [bg, surface]),
    '--success': ensureContrast(dark ? '#8fd18f' : '#2e6b2e', [bg, surface]),
    '--info': ensureContrast(dark ? '#9cc4ff' : '#1f4f8f', [bg, surface]),
    '--shadow': dark ? 'rgba(0,0,0,0.45)' : 'rgba(40,30,10,0.12)',
  };
  for (const [el, c] of Object.entries(t.elementColors)) {
    vars[`--el-${el}`] = c;
    vars[`--el-${el}-text`] = ensureContrast(c, [bg, surface, surface2], 4.5);
  }
  return vars;
}

export function applyTheme(t: ThemeSettings) {
  const root = document.documentElement;
  const vars = themeVariables(t);
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  root.dataset.mode = luminance(t.background) < 0.4 ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.background);
}
