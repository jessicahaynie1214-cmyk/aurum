import { registerSW } from 'virtual:pwa-register';

/**
 * Service worker registration. Updates are offered, never forced, so an
 * update can't interrupt unsaved work. IndexedDB data is untouched by updates;
 * schema changes run versioned Dexie migrations on next open.
 */
let updater: ((reload?: boolean) => Promise<void>) | null = null;
const listeners = new Set<(ready: boolean) => void>();
let ready = false;
let offlineReady = false;

export function setUpdateHandler() {
  if (!('serviceWorker' in navigator)) return;
  updater = registerSW({
    immediate: true,
    onNeedRefresh() { ready = true; listeners.forEach((l) => l(true)); },
    onOfflineReady() { offlineReady = true; },
  });
}
export const isOfflineReady = () => offlineReady;
export function onUpdateReady(fn: (r: boolean) => void) { listeners.add(fn); fn(ready); return () => { listeners.delete(fn); }; }
export async function applyUpdate() { await updater?.(true); }
