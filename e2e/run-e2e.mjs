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
  check('Debt plan fields are no longer asked for', (await dialog(page).getByLabel('Minimum payment').count()) === 0);
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await page.getByText('E2E Card').waitFor();
  await page.getByRole('button', { name: 'Continue →' }).click();

  // Pay schedule
  await page.getByRole('button', { name: 'Add primary paycheck' }).click();
  await dialog(page).getByLabel('Name').fill('E2E Salary');
  await dialog(page).getByLabel('Net amount (take-home)').fill('2000');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await page.getByText('E2E Salary').waitFor();
  await page.getByRole('button', { name: 'Continue →' }).click(); // funds
  await page.getByRole('button', { name: 'Continue →' }).click(); // points
  await page.getByRole('button', { name: 'Continue →' }).click(); // done
  await page.getByRole('button', { name: /^Open / }).click();
  await page.waitForURL(/#\/treasury/);
  check('Setup completes into the Treasury', await page.getByText('E2E Checking').first().isVisible().catch(() => false) || (await page.locator('main').innerText()).includes('Treasury'));
  await page.screenshot({ path: join(shots, 'ipad-landscape-treasury.png') });

  // Primary navigation (Revision 1.2): four modules in order, line icons
  const navLabels = (await page.locator('nav.bottomnav a.navbtn').allInnerTexts()).map((t) => t.trim());
  check('Navigation: Treasury, Oracle, Quests, Bazaar (no Destiny or Grimoire)', navLabels.join('|') === 'The Treasury|The Oracle|Quests|The Bazaar', navLabels.join('|'));
  check('Navigation icons are drawn (four SVGs)', (await page.locator('nav.bottomnav a.navbtn svg').count()) === 4);

  // Oracle forecast
  await page.goto(`${BASE}#/oracle`);
  await page.waitForTimeout(400);
  const oracle = await page.locator('main').innerText();
  check('Oracle shows paycheck forecast with Unallocated Income', /Unallocated Income/.test(oracle) && /\$2,000\.00/.test(oracle), oracle.slice(0, 400).replace(/\n/g, ' | '));
  const oTabs = (await page.getByRole('tab').allInnerTexts()).join('|');
  check('Oracle has no Expenses, Checklist or What-if tabs', !/What-if|Checklist|Expenses/i.test(oTabs), oTabs);
  check('Oracle tabs: Paycheck Forecast, Weekly View, Quarterly View, All Goals, Achieved', oTabs === 'Paycheck Forecast|Weekly View|Quarterly View|All Goals|Achieved', oTabs);
  await page.getByRole('button', { name: 'Income', exact: true }).click();
  check('Paycheck Forecast keeps the income schedules', /salary/i.test(await page.locator('main').innerText()));
  await page.getByRole('button', { name: 'Next paychecks', exact: true }).click();
  check('Oracle never calls income affordable, safe or available', !/affordable|safe to spend|available to spend|safe to use/i.test(oracle));
  await page.screenshot({ path: join(shots, 'ipad-landscape-oracle.png') });

  // Old Destiny links open the Oracle's goal views
  await page.goto(`${BASE}#/destiny/quarterly`);
  await page.waitForTimeout(300);
  const sel = (await page.getByRole('tab', { selected: true }).innerText()).trim();
  check('Old #/destiny link opens the Oracle (Quarterly View)', sel === 'Quarterly View' && page.url().endsWith('#/oracle/quarterly'), `${sel} · ${page.url().split('#')[1]}`);

  // Quests (formerly the Grimoire)
  await page.goto(`${BASE}#/grimoire`);
  await page.waitForTimeout(300);
  const gTabs = (await page.getByRole('tab').allInnerTexts()).map((t) => t.trim());
  check('Old #/grimoire link opens Quests', page.url().endsWith('#/quests'), page.url().split('#')[1]);
  check('Quests tabs: Habit Tracker, Routine, Projects, Achievements, Ledger, Completed', gTabs.join('|') === 'Habit Tracker|Routine|Projects|Achievements|Ledger|Completed', gTabs.join('|'));
  check('Quests opens on the Habit Tracker', (await page.getByRole('tab', { selected: true }).innerText()).trim() === 'Habit Tracker');

  // Habit Tracker: checkbox and numeric habits, no points
  await page.getByRole('button', { name: 'New habit' }).first().click();
  await dialog(page).getByLabel('Name', { exact: true }).fill('E2E Walk');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await page.getByText('E2E Walk').first().waitFor();
  const todayCell = page.locator('.card', { hasText: 'E2E Walk' }).locator('.hcell.today');
  await todayCell.click(); await page.waitForTimeout(300);
  check('Checkbox habit: tapping today logs it', await todayCell.getAttribute('aria-pressed') === 'true');
  await todayCell.click(); await page.waitForTimeout(300);
  check('Checkbox habit: tapping again undoes it (never counts twice)', await todayCell.getAttribute('aria-pressed') === 'false');
  await todayCell.click(); await page.waitForTimeout(300);
  const fut = page.locator('.card', { hasText: 'E2E Walk' }).locator('.hcell.future');
  check('Future dates cannot be logged', (await fut.count()) === 0 || await fut.first().isDisabled());
  await page.getByRole('button', { name: 'New habit' }).first().click();
  await dialog(page).getByLabel('Name', { exact: true }).fill('E2E Reading');
  await dialog(page).getByRole('button', { name: 'Amount (e.g. minutes)', exact: true }).click();
  await dialog(page).getByLabel('Unit').fill('pages');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await page.getByText('E2E Reading').first().waitFor();
  await page.locator('.card', { hasText: 'E2E Reading' }).getByRole('button', { name: 'Log a session' }).click();
  await dialog(page).getByLabel('Amount in pages').fill('12');
  await dialog(page).getByRole('button', { name: 'Add session' }).click();
  await page.waitForTimeout(300);
  await dialog(page).getByLabel('Amount in pages').fill('8');
  await dialog(page).getByRole('button', { name: 'Add session' }).click();
  await page.waitForTimeout(300);
  check('Numeric habit: two sessions on one date', /20 pages in 2 sessions/.test(await dialog(page).innerText()));
  await dialog(page).getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  await page.getByRole('button', { name: 'Previous month' }).click();
  const back = await page.getByRole('button', { name: 'This month' }).isVisible();
  await page.getByRole('button', { name: 'This month' }).click();
  check('Month view navigates, with a this-month shortcut', back && (await page.locator('.habit-grid.month').count()) === 2);
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  await page.screenshot({ path: join(shots, 'ipad-landscape-habits.png') });

  // Routine points + project milestone award exactly once
  await page.goto(`${BASE}#/quests/routine`);
  await page.getByLabel('Points earned').fill('120');
  await page.getByRole('button', { name: 'Record points' }).click();
  check('Routine points recorded', await toastSeen(page, '+120 points recorded'));
  await page.goto(`${BASE}#/quests/projects`);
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
  check('Point balance = 150 (habits awarded nothing)', orb.trim() === '150', `got ${orb}`);
  await page.screenshot({ path: join(shots, 'ipad-landscape-quests.png') });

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
  check('Allocation asks only for points and the paycheck', await dialog(page).getByLabel('Paycheck').isVisible() && !(await dialog(page).innerText()).match(/affordable/i));
  if (await reserveBtn.isEnabled()) {
    await reserveBtn.click();
    check('Reward budgeted and points reserved', await toastSeen(page, '25 points reserved'));
    await page.goto(`${BASE}#/bazaar/budgeted`);
    await page.getByRole('button', { name: 'I bought it' }).click();
    await dialog(page).getByRole('button', { name: 'Confirm purchase' }).click();
    check('Purchase confirmed', await toastSeen(page, 'Purchase confirmed'));
    await page.goto(`${BASE}#/quests/ledger`);
    const orb2 = await page.locator('.points-orb .big').innerText();
    check('Points after purchase = 125 (no double deduction)', orb2.trim() === '125', `got ${orb2}`);
  } else check('Reward budgeted and points reserved', false, 'reserve button disabled');

  // Achievements: ten definitions, a cycle, an award, the bonus
  await page.goto(`${BASE}#/quests/achievements`);
  await page.getByRole('button', { name: 'Achievement Library', exact: true }).click();
  for (let i = 0; i < 10; i++) {
    await page.getByRole('button', { name: 'New achievement' }).click();
    await dialog(page).getByLabel('Name', { exact: true }).fill(`E2E Badge ${i}`);
    await dialog(page).getByLabel("What you'll confirm").fill(`Did thing ${i}`);
    if (i === 0) {
      await dialog(page).getByText('Award points when earned').click();
      // 2×2 PNG with a fully transparent pixel: must stay PNG (transparency kept).
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4AWP4z8DwHwyBNAMDAxgAAD3gB/k4jJEAAAAASUVORK5CYII=', 'base64');
      await dialog(page).locator('input[type=file]').setInputFiles({ name: 'badge.png', mimeType: 'image/png', buffer: png });
      await page.waitForTimeout(300);
      const src = await dialog(page).locator('.badge-img img').getAttribute('src').catch(() => null);
      check('Badge upload keeps PNG (transparency)', !!src && src.startsWith('data:image/png'), (src ?? '').slice(0, 22));
    }
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await page.getByText(`E2E Badge ${i}`, { exact: true }).waitFor();
  }
  check('Ten achievements in the library', (await page.locator('.lib-grid .card').count()) === 10);
  await page.getByRole('button', { name: 'Active Cycle', exact: true }).click();
  await page.getByRole('button', { name: 'Build a cycle' }).click();
  const draftTitled = await page.getByText(/^Draft: [A-Z][a-z]+ \d{4}$/).first().waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
  check('A new draft is assigned to the current month', draftTitled);
  for (let i = 0; i < 10; i++) {
    await page.locator('.draft-slot').nth(i).getByRole('button', { name: 'Choose' }).click();
    if (i === 1) check('Cycle picker marks achievements already in the cycle', await dialog(page).getByText('Already in this cycle').first().isVisible());
    await dialog(page).locator('.list-item', { has: page.getByText(`E2E Badge ${i}`, { exact: true }) }).getByRole('button', { name: 'Choose' }).click();
    await page.waitForTimeout(200);
  }
  await page.getByRole('button', { name: 'Activate cycle' }).click();
  await dialog(page).getByRole('button', { name: 'Activate' }).click();
  await page.locator('.cycle-grid .slot-card').first().waitFor();
  const cols = await page.evaluate(() => getComputedStyle(document.querySelector('.cycle-grid')).gridTemplateColumns.split(' ').length);
  check('Active cycle grid is 5 × 2 on iPad landscape', cols === 5 && (await page.locator('.cycle-grid .slot-card').count()) === 10, `${cols} columns`);
  check('Unearned badges are muted', (await page.locator('.cycle-grid .badge-img.muted').count()) === 10);
  await page.locator('.slot-card', { hasText: 'E2E Badge 0' }).click();
  await dialog(page).getByText('Done').click();
  check('Earning an achievement awards its points once', await toastSeen(page, 'Achievement earned: E2E Badge 0 (+25 points)'));
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).last().click();
  await page.waitForTimeout(500);
  check('Earned badge in full colour', (await page.locator('.cycle-grid .badge-img.earned').count()) === 1);
  for (let i = 1; i < 10; i++) {
    await page.locator('.slot-card', { hasText: `E2E Badge ${i}` }).click();
    await dialog(page).getByText('Done').click();
    await dialog(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.waitForTimeout(350);
  }
  const celebrated = await page.getByText(/complete$/).first().waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
  check('Completing all ten shows a celebration (no automatic new cycle)', celebrated && await page.getByRole('button', { name: 'Not now' }).isVisible());
  if (celebrated) await page.getByRole('button', { name: 'Not now' }).click();
  await page.goto(`${BASE}#/quests/ledger`);
  await page.waitForTimeout(400);
  const ledgerText = await page.locator('main').innerText();
  check('Ledger shows one achievement award and one cycle bonus', (ledgerText.match(/Achievement award/g) ?? []).length === 1 && (ledgerText.match(/Cycle bonus/g) ?? []).length === 1);
  const orb3 = await page.locator('.points-orb .big').innerText();
  check('Points = 125 + 25 award + 100 bonus = 250', orb3.trim() === '250', `got ${orb3}`);
  await page.reload(); await page.waitForTimeout(800);
  check('Reload does not award again', (await page.locator('.points-orb .big').innerText()).trim() === '250');
  await page.goto(`${BASE}#/quests/achievements`);
  await page.getByRole('button', { name: 'Cycle History', exact: true }).click();
  check('Cycle history lists the completed cycle', await page.getByText('125 pts total').isVisible().catch(() => false) || (await page.locator('main').innerText()).includes('pts total'));
  await page.screenshot({ path: join(shots, 'ipad-landscape-cycle-history.png') });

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
  check('Backup file is versioned & complete', backup.format === 'aurum-backup' && backup.tables.accounts.length === 2 && backup.tables.ledger.length >= 4
    && backup.tables.achievementInstances.length === 10 && backup.tables.subcategories.length === 34);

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
  await page.goto(`${BASE}#/quests/routine`);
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
  await page.goto(`${BASE}#/oracle/weekly`); await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'ipad-portrait-oracle-weekly.png') });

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
  const imgRatio = await pp.evaluate(() => { const e = document.querySelector('.reward-img'); if (!e) return null; const r = e.getBoundingClientRect(); return Math.round((r.width / r.height) * 100) / 100; });
  check('Reward images are square', imgRatio === null || imgRatio === 1, `ratio ${imgRatio}`);
  await pp.screenshot({ path: join(shots, 'phone-bazaar-demo.png') });
  await pp.goto(`${BASE}#/oracle`); await pp.waitForTimeout(400);
  await pp.screenshot({ path: join(shots, 'phone-oracle-demo.png') });
  const phoneNav = (await pp.locator('nav.bottomnav a.navbtn').allInnerTexts()).map((t) => t.trim());
  check('Phone navigation: Treasury, Oracle, Quests, Bazaar', phoneNav.join('|') === 'Treasury|Oracle|Quests|Bazaar', phoneNav.join('|'));
  const clipped = await pp.evaluate(() => [...document.querySelectorAll('nav.bottomnav a.navbtn span, .tabs .tab')].filter((e) => e.scrollWidth > e.clientWidth + 1).length);
  check('Phone: navigation and tab labels are not clipped', clipped === 0, `${clipped} clipped`);
  await pp.goto(`${BASE}#/quests`); await pp.waitForTimeout(500);
  const qClip = await pp.evaluate(() => [...document.querySelectorAll('.tabs .tab')].filter((e) => { const r = e.getBoundingClientRect(); return e.scrollWidth > e.clientWidth + 1 || r.right > window.innerWidth; }).length);
  check('Phone: all six Quests tabs fully visible', qClip === 0, `${qClip} cut off`);
  await pp.screenshot({ path: join(shots, 'phone-quests-habits.png') });
  const ovQ = await pp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('Phone Habit Tracker has no horizontal overflow', ovQ <= 1, `${ovQ}px`);
  await pp.goto(`${BASE}#/quests/achievements`); await pp.waitForTimeout(400);
  await pp.getByRole('button', { name: 'Achievement Library', exact: true }).click(); await pp.waitForTimeout(300);
  const libChips = await pp.locator('[aria-label="Collections"] .chip').allInnerTexts();
  check('Library shows Fire, Water, Air and Earth collections (plus Unclassified)', ['All', 'Fire', 'Water', 'Air', 'Earth', 'Unclassified'].every((x, k) => (libChips[k] ?? '').startsWith(x)), libChips.join('|').replace(/\n/g, ''));
  await pp.screenshot({ path: join(shots, 'phone-achievement-library.png') });
  const ovL = await pp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('Phone library has no horizontal overflow', ovL <= 1, `${ovL}px`);
  const realCount = await pp.evaluate(() => new Promise((res) => { const r = indexedDB.open('aurum'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('accounts')) return res(0); const c = db.transaction('accounts').objectStore('accounts').count(); c.onsuccess = () => res(c.result); }; }));
  check('Demo data never enters the real database', realCount === 0, `real accounts ${realCount}`);
  const overflow = await pp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('Phone layout has no horizontal overflow', overflow <= 1, `${overflow}px`);
  check('No runtime errors (phone)', pw.errors.length === 0, pw.errors.slice(0, 3).join(' | '));
  check('No external network requests (phone)', pw.external.length === 0, pw.external.slice(0, 3).join(', '));
  await phone.close();

  // ---------------------------------------------------------------- Real v1.0 data upgraded in the browser (optional)
  // AURUM_BACKUP=/path/backup.json: writes the backup into a genuine version-1
  // IndexedDB database in a throwaway browser profile, opens the new build and
  // checks it upgrades and renders. Prints numbers only; no screenshots.
  if (process.env.AURUM_BACKUP) {
    const raw = JSON.parse(readFileSync(process.env.AURUM_BACKUP, 'utf8'));
    // The version-1 schema, read from the source of truth (src/db/db.ts).
    const src = readFileSync(join(root, 'src', 'db', 'db.ts'), 'utf8');
    const readStores = (name) => { const b = src.slice(src.indexOf(`export const ${name}`), src.indexOf('};', src.indexOf(`export const ${name}`))); return Object.fromEntries([...b.matchAll(/^\s*(\w+): '([^']*)'/gm)].map((m) => [m[1], m[2]])); };
    const v1Stores = readStores('V1_STORES');
    if (Object.keys(v1Stores).length !== 30) throw new Error('could not read V1_STORES');
    const from = raw.schemaVersion;
    const oldStores = from === 2 ? { ...v1Stores, ...readStores('V2_STORES_ADDED') } : v1Stores;
    if (from === 2 && Object.keys(oldStores).length !== 35) throw new Error('could not read V2_STORES_ADDED');
    const rc = await browser.newContext({ viewport: { width: 1180, height: 820 } });
    const rp = await rc.newPage();
    const rw = watch(rp, 'real');
    await rp.goto(`${BASE}manifest.webmanifest`);
    await rp.evaluate(async ({ stores, tables, version }) => {
      await new Promise((res, rej) => {
        const req = indexedDB.open('aurum', version); // Dexie version N = IndexedDB version N × 10
        req.onupgradeneeded = () => {
          const d = req.result;
          for (const [name, spec] of Object.entries(stores)) {
            const [pk, ...idx] = spec.split(',').map((x) => x.trim());
            const os = d.createObjectStore(name, { keyPath: pk });
            for (const i of idx) os.createIndex(i.replace(/^&/, ''), i.replace(/^&/, ''), { unique: i.startsWith('&') });
          }
        };
        req.onsuccess = () => {
          const d = req.result;
          const names = Object.keys(tables).filter((t) => d.objectStoreNames.contains(t) && tables[t].length);
          const tx = d.transaction(names, 'readwrite');
          for (const t of names) for (const r of tables[t]) tx.objectStore(t).add(r);
          tx.oncomplete = () => { d.close(); res(); };
          tx.onerror = () => rej(tx.error);
        };
        req.onerror = () => rej(req.error);
      });
    }, { stores: oldStores, tables: raw.tables, version: from * 10 });
    await rp.goto(`${BASE}#/treasury`);
    await rp.waitForTimeout(1500);
    const info = await rp.evaluate(() => new Promise((res) => {
      const r = indexedDB.open('aurum');
      r.onsuccess = () => {
        const d = r.result; const out = { version: d.version };
        const names = ['accounts', 'subcategories', 'ledger', 'rewards', 'backups', 'achievementDefinitions', 'achievementInstances', 'images', 'habits'];
        const tx = d.transaction(names, 'readonly');
        let n = 0; const done = () => { if (++n === names.length) res(out); };
        for (const t of names) { const c = tx.objectStore(t).count(); c.onsuccess = () => { out[t] = c.result; done(); }; }
      };
    }));
    console.log('real data after upgrade:', JSON.stringify(info));
    const len = (t) => (raw.tables[t] ?? []).length;
    check('Real data: database upgraded to version 3', info.version === 30);
    check('Real data: counts preserved', info.accounts === len('accounts') && info.ledger === len('ledger') && info.rewards === len('rewards') && info.images === len('images') && (from === 1 || (info.achievementDefinitions === len('achievementDefinitions') && info.achievementInstances === len('achievementInstances'))));
    check('Real data: subcategories kept, one pre-upgrade recovery snapshot', info.subcategories === (from === 1 ? 34 : len('subcategories')) && info.backups >= 1);
    check('Real data: no habits invented', info.habits === 0);
    for (const r of ['treasury', 'oracle', 'oracle/all', 'oracle/income', 'destiny', 'quests', 'grimoire', 'bazaar', 'quests/achievements', 'quests/projects', 'settings/categories', 'reports', 'backup']) {
      await rp.goto(`${BASE}#/${r}`); await rp.waitForTimeout(500);
      check(`Real data: ${r} renders`, (await rp.locator('main').innerText()).length > 40);
    }
    await rp.goto(`${BASE}#/quests/routine`); await rp.waitForTimeout(400);
    const pts = (await rp.locator('.points-orb .big').innerText()).trim();
    // available = earned − spent − reserved (same rule as src/domain/points.ts)
    let earned = 0, reserved = 0, spent = 0;
    for (const e of raw.tables.ledger) {
      if (['routine_award', 'milestone_award', 'threshold_award', 'project_bonus', 'achievement_award', 'cycle_bonus', 'correction'].includes(e.type)) earned += e.points;
      else if (e.type === 'reward_reservation') reserved += e.points;
      else if (e.type === 'reservation_release') reserved -= e.points;
      else if (e.type === 'reward_consumption') { reserved -= e.points; spent += e.points; }
    }
    check('Real data: available points unchanged', pts === String(earned - spent - reserved), `points ${pts === String(earned - spent - reserved) ? 'match' : 'differ'}`);
    const after = await rp.evaluate(() => new Promise((res) => { const r = indexedDB.open('aurum'); r.onsuccess = () => { const c = r.result.transaction('ledger').objectStore('ledger').count(); c.onsuccess = () => res(c.result); }; }));
    check('Real data: opening the app awards nothing', after === len('ledger'));
    if ((raw.tables.achievementCycles ?? []).some((c) => c.status === 'active' && !c.month)) {
      await rp.goto(`${BASE}#/quests/achievements`); await rp.waitForTimeout(500);
      await rp.getByRole('button', { name: 'Active Cycle', exact: true }).click(); await rp.waitForTimeout(300);
      check('Real data: the active cycle asks which month it is for (no silent change)', await rp.getByText('Which month is this cycle for?').isVisible());
    }
    check('No runtime errors (real data)', rw.errors.length === 0, rw.errors.slice(0, 3).join(' | ').slice(0, 300));
    check('No external network requests (real data)', rw.external.length === 0);
    await rc.close();
  }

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
