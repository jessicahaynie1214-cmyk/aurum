// End-to-end checks against the production build (vite preview).
// Usage: npm run build && npm run test:e2e
// Uses the Playwright + Chromium available in the dev environment.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(root, 'e2e', 'screenshots');
mkdirSync(shots, { recursive: true });
const PORT = 4180;
const BASE = `http://localhost:${PORT}/`;

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); };

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'pipe' });
const stop = () => { try { server.kill(); } catch { /* ignore */ } };
process.on('exit', stop);

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE); if (r.ok) return; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('preview server did not start');
}

function watch(page, label) {
  const errors = [];
  const external = [];
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${label}: ${m.text()}`); });
  page.on('request', (r) => { const u = r.url(); if (!/^(http:\/\/localhost|data:|blob:)/.test(u)) external.push(u); });
  return { errors, external };
}

const dialog = (page) => page.getByRole('dialog').last();
async function toastSeen(page, text) {
  try { await page.getByText(text).first().waitFor({ timeout: 4000 }); return true; } catch { return false; }
}

async function main() {
  await waitForServer();
  const browser = await chromium.launch();

  // ---------------------------------------------------------------- iPad landscape: full flow
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, acceptDownloads: true });
  const page = await ctx.newPage();
  const w = watch(page, 'ipad');
  await page.goto(BASE);
  await page.getByText('Start fresh').waitFor();
  check('Empty start shows setup wizard', await page.getByText('Nothing is pre-filled').isVisible());

  // Setup: accounts
  await page.getByRole('button', { name: 'Start setup' }).click();
  await page.getByRole('button', { name: 'Continue →' }).click(); // personalise
  await page.getByRole('button', { name: '+ Checking' }).click();
  await dialog(page).getByLabel('Account name').fill('E2E Checking');
  await dialog(page).getByLabel('Current balance').fill('1500.00');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await page.getByText('E2E Checking').waitFor();
  await page.getByRole('button', { name: '+ Credit card' }).click();
  await dialog(page).getByLabel('Account name').fill('E2E Card');
  check('Debt fields shown only for debt accounts', await dialog(page).getByLabel('APR').first().isVisible());
  await dialog(page).getByLabel('Amount owed').fill('300');
  await dialog(page).getByLabel('Minimum payment').fill('35');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await page.getByText('E2E Card').waitFor();
  await page.getByRole('button', { name: 'Continue →' }).click();

  // Pay schedule
  await page.getByRole('button', { name: 'Add primary paycheck' }).click();
  await dialog(page).getByLabel('Name').fill('E2E Salary');
  await dialog(page).getByLabel('Net amount (take-home)').fill('2000');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await page.getByText('E2E Salary').waitFor();
  await page.getByRole('button', { name: 'Continue →' }).click(); // expenses
  await page.getByRole('button', { name: 'Continue →' }).click(); // funds
  await page.getByRole('button', { name: 'Continue →' }).click(); // cushion
  await page.getByRole('button', { name: 'Continue →' }).click(); // done
  await page.getByRole('button', { name: /^Open / }).click();
  await page.waitForURL(/#\/treasury/);
  check('Setup completes into the Treasury', await page.getByText('E2E Checking').first().isVisible().catch(() => false) || (await page.locator('main').innerText()).includes('Treasury'));
  await page.screenshot({ path: join(shots, 'ipad-landscape-treasury.png') });

  // Oracle forecast
  await page.goto(`${BASE}#/oracle`);
  await page.waitForTimeout(400);
  const oracle = await page.locator('main').innerText();
  check('Oracle shows paycheck forecast', /Before next paycheck/.test(oracle) && /\$2,000\.00/.test(oracle), oracle.slice(0, 400).replace(/\n/g, ' | '));
  await page.screenshot({ path: join(shots, 'ipad-landscape-oracle.png') });

  // Grimoire: routine points + project milestone award exactly once
  await page.goto(`${BASE}#/grimoire/routine`);
  await page.getByLabel('Points earned').fill('120');
  await page.getByRole('button', { name: 'Record points' }).click();
  check('Routine points recorded', await toastSeen(page, '+120 points recorded'));
  await page.goto(`${BASE}#/grimoire/projects`);
  await page.getByRole('button', { name: 'New project' }).click();
  await dialog(page).getByLabel('Project name').fill('E2E Project');
  await dialog(page).getByRole('button', { name: 'Add milestone' }).click();
  await dialog(page).getByLabel('Milestone name').fill('First step');
  await dialog(page).getByLabel('Points').first().fill('30');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await page.getByText('E2E Project').waitFor();
  const ms = page.getByRole('checkbox').first();
  await ms.click();
  check('Milestone awards points', await toastSeen(page, '+30 points'));
  await page.waitForTimeout(300); await ms.click(); await page.waitForTimeout(400); await ms.click();
  check('Re-completing a milestone does not award again', await toastSeen(page, 'already awarded'));
  const orb = await page.locator('.points-orb .big').innerText();
  check('Point balance = 150', orb.trim() === '150', `got ${orb}`);
  await page.screenshot({ path: join(shots, 'ipad-landscape-grimoire.png') });

  // Bazaar: add, budget, confirm
  await page.goto(`${BASE}#/bazaar`);
  await page.getByRole('button', { name: 'Add reward' }).click();
  await dialog(page).getByLabel('Reward name').fill('E2E Book');
  await dialog(page).getByLabel('Estimated price').fill('24.10');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await page.getByText('E2E Book').waitFor();
  check('Point cost rounds up (24.10 → 25 pts)', await page.getByText('25 pts').first().isVisible());
  await page.getByRole('button', { name: 'Budget it' }).click();
  const reserveBtn = dialog(page).getByRole('button', { name: /Reserve 25 pts/ });
  await reserveBtn.waitFor();
  check('Affordability evaluated for a paycheck', await dialog(page).getByText(/Affordable|Not affordable/).first().isVisible());
  if (await reserveBtn.isEnabled()) {
    await reserveBtn.click();
    check('Reward budgeted and points reserved', await toastSeen(page, '25 points reserved'));
    await page.goto(`${BASE}#/bazaar/budgeted`);
    await page.getByRole('button', { name: 'I bought it' }).click();
    await dialog(page).getByRole('button', { name: 'Confirm purchase' }).click();
    check('Purchase confirmed', await toastSeen(page, 'Purchase confirmed'));
    await page.goto(`${BASE}#/grimoire/ledger`);
    const orb2 = await page.locator('.points-orb .big').innerText();
    check('Points after purchase = 125 (no double deduction)', orb2.trim() === '125', `got ${orb2}`);
  } else check('Reward budgeted and points reserved', false, 'reserve button disabled');

  // Review: finalise creates one snapshot
  await page.goto(`${BASE}#/review`);
  await page.getByRole('button', { name: 'Begin financial review' }).click();
  await page.getByRole('button', { name: 'Next: Account balances →' }).click();
  for (let i = 0; i < 10 && await page.getByRole('button', { name: 'Unchanged' }).count(); i++) { await page.getByRole('button', { name: 'Unchanged' }).first().click(); await page.waitForTimeout(250); }
  await page.locator('.stepper .step').last().click();
  await page.getByRole('button', { name: 'Finalise and save snapshot' }).click();
  check('Review finalised with snapshot', await toastSeen(page, 'snapshot saved'));
  const snaps = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('aurum'); r.onsuccess = () => { const c = r.result.transaction('snapshots').objectStore('snapshots').count(); c.onsuccess = () => res(c.result); }; }));
  check('Exactly one snapshot stored', snaps === 1, `count ${snaps}`);

  // Exports
  await page.goto(`${BASE}#/reports`);
  const [xlsx] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.getByRole('button', { name: 'Download .xlsx' }).click()]);
  check('Excel export downloads', /\.xlsx$/.test(xlsx.suggestedFilename()));
  const [pdf] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.getByRole('button', { name: 'Three-paycheck forecast' }).click()]);
  const pdfPath = await pdf.path();
  check('PDF export downloads', readFileSync(pdfPath).subarray(0, 5).toString() === '%PDF-');

  // Backup
  await page.goto(`${BASE}#/backup`);
  const [bk] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download backup' }).click()]);
  const backup = JSON.parse(readFileSync(await bk.path(), 'utf8'));
  check('Backup file is versioned & complete', backup.format === 'aurum-backup' && backup.tables.accounts.length === 2 && backup.tables.ledger.length >= 4);

  // Persistence & offline
  await page.reload();
  await page.goto(`${BASE}#/treasury/accounts`);
  await page.waitForTimeout(500);
  check('Data persists across reload', (await page.locator('main').innerText()).includes('E2E Checking'));
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload(); // ensure the page is controlled by the service worker
  await page.waitForTimeout(800);
  await ctx.setOffline(true);
  await page.goto(`${BASE}#/treasury/accounts`);
  await page.reload();
  await page.waitForTimeout(800);
  check('App loads offline from the service worker', (await page.locator('main').innerText()).includes('E2E Checking'));
  await page.goto(`${BASE}#/grimoire/routine`);
  await page.getByLabel('Points earned').fill('5');
  await page.getByRole('button', { name: 'Record points' }).click();
  check('Edits work offline (saved locally)', await toastSeen(page, '+5 points recorded'));
  await page.goto(`${BASE}#/reports`);
  const [offXlsx] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.getByRole('button', { name: 'Download .xlsx' }).click()]);
  check('Excel export works offline (lazy chunk precached)', /\.xlsx$/.test(offXlsx.suggestedFilename()));
  await ctx.setOffline(false);

  // Portrait iPad
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto(`${BASE}#/treasury`); await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'ipad-portrait-treasury.png') });
  await page.goto(`${BASE}#/destiny`); await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'ipad-portrait-destiny.png') });

  // Touch target size on iPad
  const small = await page.evaluate(() => [...document.querySelectorAll('button, a.navbtn, input[type=checkbox]')]
    .filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect()).filter((r) => r.height < 32 && r.width > 0).length);
  check('Interactive controls are touch-sized', small === 0, `${small} small controls`);

  // Manifest
  const manifest = await (await fetch(`${BASE}manifest.webmanifest`)).json();
  check('PWA manifest is installable', manifest.display === 'standalone' && manifest.icons.some((i) => i.sizes === '512x512') && manifest.icons.some((i) => (i.purpose ?? '').includes('maskable')));

  check('No external network requests', w.external.length === 0, w.external.slice(0, 3).join(', '));
  check('No runtime errors (iPad)', w.errors.length === 0, w.errors.slice(0, 3).join(' | '));
  await ctx.close();

  // ---------------------------------------------------------------- Phone: quick actions + demo isolation
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  const pp = await phone.newPage();
  const pw = watch(pp, 'phone');
  await pp.goto(BASE);
  await pp.getByRole('button', { name: 'Explore demo' }).click();
  await pp.getByRole('button', { name: 'Load demo data' }).click();
  await pp.waitForURL(/#\/treasury/);
  await pp.waitForTimeout(600);
  check('Demo banner shown', await pp.getByText('Demonstration data.').isVisible());
  await pp.screenshot({ path: join(shots, 'phone-treasury-demo.png') });
  await pp.getByRole('button', { name: 'Quick actions' }).click();
  await pp.getByRole('button', { name: /Add points/ }).click();
  await pp.getByLabel('Points earned').fill('10');
  await pp.getByRole('button', { name: 'Record points' }).click();
  check('Phone quick point entry', await toastSeen(pp, '+10 points recorded'));
  await pp.goto(`${BASE}#/bazaar`); await pp.waitForTimeout(400);
  await pp.screenshot({ path: join(shots, 'phone-bazaar-demo.png') });
  await pp.goto(`${BASE}#/oracle`); await pp.waitForTimeout(400);
  await pp.screenshot({ path: join(shots, 'phone-oracle-demo.png') });
  const realCount = await pp.evaluate(() => new Promise((res) => { const r = indexedDB.open('aurum'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('accounts')) return res(0); const c = db.transaction('accounts').objectStore('accounts').count(); c.onsuccess = () => res(c.result); }; }));
  check('Demo data never enters the real database', realCount === 0, `real accounts ${realCount}`);
  const overflow = await pp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('Phone layout has no horizontal overflow', overflow <= 1, `${overflow}px`);
  check('No runtime errors (phone)', pw.errors.length === 0, pw.errors.slice(0, 3).join(' | '));
  check('No external network requests (phone)', pw.external.length === 0, pw.external.slice(0, 3).join(', '));
  await phone.close();

  // ---------------------------------------------------------------- Sync setup refuses privileged keys
  const sc = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const sp = await sc.newPage();
  await sp.goto(`${BASE}#/sync`);
  await sp.getByLabel('Project URL').fill('https://abcdefghijkl.supabase.co');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  await sp.getByLabel(/Anon \/ publishable key/).fill(`${b64({ alg: 'HS256' })}.${b64({ role: 'service_role', iss: 'supabase' })}.signaturesignaturesignature`);
  check('Sync setup rejects a service_role key', await sp.getByText('That is the SERVICE ROLE key').isVisible() && await sp.getByRole('button', { name: 'Save' }).isDisabled());
  await sp.getByLabel(/Anon \/ publishable key/).fill('sb_secret_abcdefghijklmnopqrstuvwxyz0123456789');
  check('Sync setup rejects a secret key', await sp.getByText('That is a SECRET key').isVisible());
  await sc.close();

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  stop();
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); stop(); process.exit(1); });
