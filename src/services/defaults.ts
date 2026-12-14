import type { ApplicationSettings, Category, EffortLevel, ThemeSettings } from '../domain/types';

export const SCHEMA_VERSION = 1;

export const THEME_PRESETS: Record<string, ThemeSettings> = {
  midnight: {
    preset: 'midnight', mode: 'dark', background: '#15101f', surface: '#211a30', accent: '#c9a24a',
    elementColors: { fire: '#c8553d', water: '#3d7fa6', air: '#9b8fc9', earth: '#6f9a5b' },
  },
  obsidian: {
    preset: 'obsidian', mode: 'dark', background: '#121315', surface: '#1d1f23', accent: '#d4af61',
    elementColors: { fire: '#cf6a4c', water: '#4a8bb0', air: '#a99bd6', earth: '#7aa564' },
  },
  verdigris: {
    preset: 'verdigris', mode: 'dark', background: '#0f1c1c', surface: '#172a2a', accent: '#cfa85a',
    elementColors: { fire: '#c96a4a', water: '#4d9bb5', air: '#a6a0d0', earth: '#7fae6a' },
  },
  parchment: {
    preset: 'parchment', mode: 'light', background: '#f4ede0', surface: '#fffaf0', accent: '#8a6416',
    elementColors: { fire: '#a8432c', water: '#2a6688', air: '#6a5aa8', earth: '#4d7a3a' },
  },
};

export const DEFAULT_EFFORT_SCALE: EffortLevel[] = [
  { key: 'minor', label: 'Minor — a few hours', points: 25 },
  { key: 'moderate', label: 'Moderate — a few days', points: 75 },
  { key: 'major', label: 'Major — several weeks', points: 200 },
  { key: 'epic', label: 'Epic — months of effort', points: 500 },
];

export const DEFAULT_CATEGORIES: Category[] = [
  { id: 'cat-fire', name: 'Fire', element: 'fire', color: '', symbol: '🜂', builtIn: true, order: 1 },
  { id: 'cat-water', name: 'Water', element: 'water', color: '', symbol: '🜄', builtIn: true, order: 2 },
  { id: 'cat-air', name: 'Air', element: 'air', color: '', symbol: '🜁', builtIn: true, order: 3 },
  { id: 'cat-earth', name: 'Earth', element: 'earth', color: '', symbol: '🜃', builtIn: true, order: 4 },
];

export const ELEMENT_MEANING: Record<string, string> = {
  fire: 'Physical development, health, fitness and beauty',
  water: 'Emotional development, spirituality, home and personal life',
  air: 'Intellectual development, creativity, education and writing',
  earth: 'Finances, career, material resources and professional development',
};

export function defaultSettings(): ApplicationSettings {
  return {
    id: 'app',
    schemaVersion: SCHEMA_VERSION,
    appName: 'Aurum',
    moduleNames: { treasury: 'The Treasury', oracle: 'The Oracle', destiny: 'The Destiny Map', grimoire: 'The Grimoire', bazaar: 'The Bazaar' },
    theme: structuredClone(THEME_PRESETS.midnight),
    currency: 'USD',
    locale: 'en-US',
    pointsPerDollarMilli: 1000,
    effortScale: structuredClone(DEFAULT_EFFORT_SCALE),
    cashCushion: 0,
    debtStrategy: 'avalanche',
    extraDebtMonthly: 0,
    includeDebtMinimumsInEssential: true,
    recoveryRetention: 10,
    setupComplete: false,
    setupStep: 0,
    createdAt: new Date().toISOString(),
  };
}
