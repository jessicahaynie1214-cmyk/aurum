import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './ui/styles.css';
import { App } from './ui/App';
import { ensureInitialised } from './services/data';
import { startEngine } from './sync/manager';
import { setUpdateHandler } from './ui/pwa';
import { isDemo } from './db/db';

async function boot() {
  try {
    await ensureInitialised();
  } catch (e) {
    console.error(e);
  }
  // Ask the browser to keep our storage; it may refuse (reported in Backup & Recovery).
  try { await navigator.storage?.persist?.(); } catch { /* not supported */ }
  // Demo data is never synced.
  if (!isDemo()) startEngine().catch((e) => console.warn('Sync not started', e));
  setUpdateHandler();
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}
boot();
