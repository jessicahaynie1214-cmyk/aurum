# Aurum — Personal Financial RPG

Aurum is a private, installable web app (PWA) that combines paycheck-based financial planning with a personal reward system. It runs on iPad, Android phones and desktop browsers, works offline, and can keep one shared dataset in sync across your devices through **your own** free Supabase project.

| Module | Purpose |
|---|---|
| **The Treasury** | Accounts (checking, savings, credit cards, buy-now-pay-later, personal and car loans), savings funds, financial reviews and snapshots, dashboard metrics, history charts, debt payoff forecasts |
| **The Oracle** | Biweekly paycheck planner: next three paychecks, bills, variable expenses, reassignments, cushion, spending capacity, shortfall warnings, budget checklist, what-if scenarios, completed budget history |
| **The Destiny Map** | Annual and quarterly financial goals with cumulative milestones, per-paycheck contributions, dependencies and quarter rollover. Financial goals never award points. |
| **The Grimoire** | Points for routines and projects (milestones or percentage thresholds), corrections, achievements, and a permanent points ledger. No habits, streaks or penalties. |
| **The Bazaar** | Rewards priced in points (default 1 point per $1, rounded up). A reward needs enough points **and** room in a paycheck budget. |

Nothing financial is pre-filled. Aurum starts empty, and demo data lives in a separate database.

---

## Contents

1. [Quick start (local development)](#1-quick-start-local-development)
2. [Deploying for free (GitHub Pages)](#2-deploying-for-free-github-pages)
3. [Setting up cross-device sync (Supabase)](#3-setting-up-cross-device-sync-supabase)
4. [Installing on iPad, Android and desktop](#4-installing-on-ipad-android-and-desktop)
5. [Backups, recovery and restore](#5-backups-recovery-and-restore)
6. [Architecture](#6-architecture)
7. [Sync design](#7-sync-design)
8. [Database schema](#8-database-schema)
9. [Calculation assumptions](#9-calculation-assumptions)
10. [Tests](#10-tests)
11. [Known limitations](#11-known-limitations)
12. [Privacy and security](#12-privacy-and-security)

---

## 1. Quick start (local development)

Requirements: Node.js 20 or newer (22 recommended).

```bash
npm install
npm run dev          # http://localhost:5173 (service worker is disabled in dev)
npm test             # unit, service and sync-engine tests (Vitest)
npm run build        # type-check and production build into dist/
npm run preview      # serve the production build, service worker included
npm run test:e2e     # end-to-end browser checks against the production build (needs Playwright + Chromium)
npm run icons        # regenerate PNG icons from public/icons/icon.svg (needs Playwright + Chromium)
```

To use sync during development, either enter the project URL and key in **Menu → Devices & sync**, or create `.env.local`:

```
VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-or-publishable-key
```

`.env.local` is ignored by git. Never put a `service_role` or `sb_secret_…` key anywhere in this app; it refuses them.

---

## 2. Deploying for free (GitHub Pages)

The app is a static site, and any static host works. GitHub Pages is free for public repositories. The repository contains **no credentials and no financial data**, so it is safe for it to be public.

1. Create a new GitHub repository (for example `aurum`) and push this project to its `main` branch.
2. In the repository, open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Push to `main`, or run the **Deploy to GitHub Pages** workflow manually from the **Actions** tab. The workflow (`.github/workflows/deploy.yml`) installs dependencies, runs the tests, builds with `BASE_PATH=/<repository-name>/`, and publishes `dist/`.
4. Your app is served at `https://<your-username>.github.io/<repository-name>/`.

To keep the repository private, use a host with free private-repository deploys instead, such as Cloudflare Pages or Netlify. Use build command `npm run build` and output directory `dist`. Set `BASE_PATH=/` if the site is served from a domain root.

The site must be served over **HTTPS**, which service workers and installation require. GitHub Pages, Cloudflare Pages and Netlify all provide it.

Updates: when you deploy a new version, open apps show "A new version is ready". Tap **Update now**. Your data is kept.

---

## 3. Setting up cross-device sync (Supabase)

Sync is optional. Without it, Aurum works fully on one device. With it, your iPad, phone and computer share one dataset and one point balance.

### 3.1 Create the project (free tier)

1. Sign up at <https://supabase.com> and click **New project**.
2. Choose a name (for example `aurum`), set a strong database password (store it in your password manager; the app never needs it), pick the region closest to you, and stay on the **Free** plan.
3. Wait for the project to finish provisioning.

### 3.2 Create the database schema

1. In the Supabase dashboard, open **SQL Editor → New query**.
2. Paste the entire contents of [`supabase/migrations/0001_aurum_sync.sql`](supabase/migrations/0001_aurum_sync.sql) and click **Run**. It should report success. The script is idempotent, so running it again is harmless.

It creates the `records` and `app_owner` tables, enables Row Level Security on both, and adds the validated write functions (`claim_owner`, `sync_info`, `push_changes`, `reset_dataset`). It also adds `records` to the realtime publication.

### 3.3 Get the URL and public key

1. Open **Project Settings → API** (or **Connect**, depending on the dashboard version).
2. Copy the **Project URL**, which looks like `https://abcdefghijkl.supabase.co`.
3. Copy the **anon public** key, or the newer **publishable** key (`sb_publishable_…`).

> ⚠️ **Never** copy the `service_role` key or a `sb_secret_…` key into Aurum. They bypass all security. Aurum detects and rejects them.

### 3.4 Create the owner account (first device, e.g. your iPad)

1. Open Aurum and go to **Menu → Devices & sync**.
2. Paste the Project URL and the anon or publishable key, then click **Save**.
3. Click **First time? Create the owner account**, enter your email and a strong password (10 characters or more), and click **Create owner account**.
   - If Supabase email confirmation is enabled (it usually is by default), confirm the email, then come back and **Sign in**.
4. On first sign-in, the app calls `claim_owner()`. **The first account to claim becomes the only account that can read or write the dataset.** Any later account gets no access, even if registration were left open.
5. Click **Upload and turn on sync**. This device's data becomes the shared dataset.

### 3.5 Disable public registration (required)

In the Supabase dashboard, open **Authentication → Sign In / Providers** (named **Providers** or **Settings** in older versions) and **turn off "Allow new users to sign up"**. Save.

You can confirm that you are the owner in **Table Editor → app_owner**. It should contain exactly one row, holding your user id.

### 3.6 Add your other devices (phone, desktop)

On each additional device:

1. Open the deployed Aurum URL and choose **Already use Aurum on another device? → Connect devices**, or open **Menu → Devices & sync**.
2. Enter the same Project URL and key, then **Sign in** with the owner email and password.
3. Click **Download and turn on sync**. Any data already on that device is first saved as a local recovery snapshot.

### 3.7 Day-to-day behaviour

- Changes save locally immediately and sync automatically about 1.5 seconds later when you are online. Sync also runs when the app regains focus, when the connection returns, every 60 seconds while the app is visible, and when another device makes a change (realtime).
- The status pill in the top bar shows **Synced**, **Syncing…**, **Offline**, **Sync error** or a count of pending changes. **Devices & sync** shows the last sync time, pending changes and notices.
- Offline: everything stays usable. Changes queue and send on reconnection while Aurum is open. (iOS does not run web apps in the background.)
- Conflicts: if two devices change the **same field** of a financial record (an account balance, a fund, a budget allocation, a snapshot and so on), nothing is overwritten. A banner asks you to choose a value for each field, or a whole version. Edits to different fields merge automatically. Non-financial conflicts (such as a project's description) keep the most recent edit and are logged in **Recently resolved**.
- Reward allocations made offline are marked **Provisional — awaiting sync**. The server re-checks the shared point balance before accepting them. You cannot confirm a purchase until that check passes.

### 3.8 Free-tier notes

- Free Supabase projects **pause after a period of inactivity** (currently about one week without requests). Sync then reports an error. Open the Supabase dashboard and click **Restore project**. Local data on each device is unaffected.
- The free tier's database size limit is far beyond Aurum's needs. Uploaded reward images are stored compressed (about 640 px).

---

## 4. Installing on iPad, Android and desktop

**iPad / iPhone (Safari)**: open the app URL in **Safari**, tap **Share** (□↑), choose **Add to Home Screen**, then tap **Add**. Launch Aurum from the Home Screen icon. It opens full-screen and works offline after the first load.

**Android (Chrome)**: open the URL in **Chrome**. Tap **Install app** when prompted, or use **⋮ → Add to Home screen / Install app**.

**Desktop (Chrome / Edge)**: click the install icon in the address bar, or use **⋮ → Install Aurum**. Safari on macOS: **File → Add to Dock**.

Each installed copy has its **own local storage**. Data on an iPad's Home Screen app is separate from the same site opened in Safari's tabs. Use sync, or backup and restore, to move data between them.

Layout: iPad landscape (≥ 1024 px) uses a side rail and full dashboards. Portrait and phones use a bottom navigation bar. Phones also get a ✦ quick-action button for adding points, updating projects and adding rewards.

---

## 5. Backups, recovery and restore

Browser storage can be cleared by the browser or the user, or lost with the device. Aurum does not encrypt it. **Sync is not a backup**: a mistake syncs to every device. Keep your own backups.

- **Manual backup**: **Menu → Backup & recovery → Download backup**. You get a complete versioned JSON file (`format: "aurum-backup"`, `formatVersion: 1`) with every record and uploaded image. On iPad, choose **Save to Files** (iCloud Drive or On My iPad).
- **Restore**: choose a backup file. It is validated (format, version, table structure, dates, duplicate ids) and summarised before anything changes. Restoring first saves an automatic recovery snapshot of the current data. With sync on, a restore becomes the shared dataset on every device (you must be online). Other devices download it and keep their previous data as a local recovery snapshot.
- **Automatic recovery snapshots**: taken on this device after significant changes (finalised reviews, completed projects, reward allocations, purchases and cancellations), before restores, and before sync replacements. The number kept is configurable (**Settings → Data**, default 10). They protect against mistakes, **not** against losing the device or clearing browser data.
- **Exports**: **Menu → Reports & exports** produces an Excel workbook and PDF reports. These are for reading, not for restoring.

---

## 6. Architecture

```
src/
  domain/        Pure, deterministic calculations (no I/O): dates, money, schedules,
                 forecast, debt simulation, goals, points, metrics, types
  db/            Dexie (IndexedDB) schema, atomic writer with immutability rules + sync outbox
  services/      Use-cases: finance, goals, game (Grimoire), rewards (Bazaar), settings,
                 backup, recovery, reports (xlsx/pdf), demo data, data loading/plan building
  sync/          Sync engine, three-way merge, Supabase remote, in-memory remote (tests), manager
  ui/            React components, modules (Treasury, Oracle, Destiny, Grimoire, Bazaar),
                 pages (Review, Settings, Sync, Backup, Reports, Setup), theme, PWA update
supabase/
  migrations/    0001_aurum_sync.sql — tables, RLS, validated write functions
  tests/         SQL security & integrity tests (run against PostgreSQL)
e2e/             Browser end-to-end checks (Playwright) against the production build
```

- **Stack**: React 19 + TypeScript (strict), Vite 8, `vite-plugin-pwa` (Workbox precache of every asset, including lazily loaded export libraries, so exports work offline), Dexie 4 for IndexedDB, `@supabase/supabase-js` for auth and sync, `exceljs`, and `jspdf` with `jspdf-autotable` (loaded on demand).
- **Local-first**: the UI reads live from IndexedDB (`useLiveQuery`). Every write goes through `mutate()`, which opens a single read-write transaction covering the changed tables **and** the sync outbox, so a change and its sync entry are committed together or not at all.
- **Derived, not stored**: forecasts, goal milestones, metrics and point balances are recomputed from source records. The points balance is always the sum of the immutable ledger.
- **Immutable records**: point-ledger events, snapshots and routine entries cannot be edited or deleted. Mistakes are fixed with correction events.
- **Money** is stored as integer cents and rates as basis points. Dates are local calendar dates (`YYYY-MM-DD`), with arithmetic on UTC day numbers, so time zones and daylight saving cannot shift a day.
- **Demo data** lives in a separate IndexedDB database (`aurum-demo`) and is never synced.
- **Routing**: hash-based (`#/oracle/whatif`), so the app works from any sub-path and offline.

---

## 7. Sync design

**Contract.** Each synced record is stored remotely as one row `(table, id, rev, deleted, data)`. `rev` is a global, monotonically increasing revision assigned by the server.

**Push.** Local writes add one outbox entry per record (`table:id`). The entry carries a *group* id, and records written in one transaction share a group. The engine sends each change with its `base_rev`, the server revision it was edited from. The server function `push_changes`:

1. Accepts a change only if `base_rev` matches the current revision (optimistic concurrency). Otherwise it returns `conflict` with the server copy.
2. Validates whole groups atomically: if any change in a group is rejected, nothing in that group is written.
3. Enforces uniqueness with database indexes: one ledger event per `dedupeKey` (so each milestone, threshold, completion bonus, reservation, release and consumption counts once), one snapshot per review, and one reservation per budget allocation.
4. Recomputes the **authoritative available point balance** for any group that reserves points. A group that would make it negative is rejected.
5. Refuses changes to immutable records (ledger, snapshots, routine entries).

**Handling results.** Accepted changes update the local *shadow* (the last known server copy). A rejected group is rolled back locally as a whole, for example an offline reward allocation that would overspend points shared with another device, and a notice explains why. A conflict starts a three-way merge against the shadow (the common base):

- Non-overlapping field edits merge automatically.
- Overlapping edits to **financial** tables (settings, accounts, funds, income and expense schedules and occurrences, budget allocations, budget plans, reviews, goals, rewards, reservations) become an **open conflict**. Snapshots and ledger events are immutable, so they never conflict. The user decides field by field, and nothing is overwritten silently.
- Overlapping edits to other tables keep the newer edit and record the resolution.

**Pull.** The engine pages through rows with `rev > cursor`. Records with unsent local edits are never overwritten by a pull. If an incoming record collides with a local unacknowledged duplicate, for example the same milestone completed offline on two devices, the server copy wins and the local duplicate group is rolled back, so the points are awarded once.

**Dataset replacement.** "Replace cloud with this device" (also used after a restore) increments an `epoch`. Other devices notice the new epoch, save a local recovery snapshot, then download the replaced dataset.

**Provisional state.** While sync is on, a reservation that the server has not yet accepted is *provisional*. It shows a badge, and **I bought it** stays disabled until the server has validated it.

---

## 8. Database schema

**Local (IndexedDB, Dexie v1)**: one table per entity. The synced entities are `settings`, `categories`, `accounts`, `funds`, `reviews`, `snapshots` (unique `reviewId`), `incomeSchedules`, `incomeOccurrences`, `expenseSchedules`, `expenseOccurrences`, `allocations`, `budgetPlans`, `checklistTemplates`, `checklistCompletions`, `goals`, `goalDependencies`, `projects`, `projectMilestones`, `routineEntries`, `ledger` (unique `dedupeKey`), `rewards`, `reservations` (unique `allocationId`), `achievements` and `images`. Device-only tables are `outbox`, `shadow`, `conflicts`, `meta`, `backups` and `recoveryData`. Entity fields are documented in `src/domain/types.ts`.

**Remote (Supabase / PostgreSQL)**, from `supabase/migrations/0001_aurum_sync.sql`:

| Object | Purpose |
|---|---|
| `app_owner(singleton, user_id, epoch, claimed_at)` | Exactly one owner. Epoch counts dataset replacements. |
| `records(user_id, tbl, id, rev, deleted, data jsonb, updated_by, updated_at)` | All synced entities. PK `(user_id, tbl, id)`. |
| Unique partial indexes | Ledger `dedupeKey`, snapshot `reviewId`, reservation `allocationId` |
| RLS | Enabled on both tables. The only policy is **SELECT** of the owner's own rows. No insert, update or delete grants for `anon` or `authenticated`. |
| `claim_owner()` | First caller becomes owner (advisory lock). Returns whether the caller is the owner. |
| `sync_info()` | Owner, epoch, max revision and record count |
| `push_changes(device, changes)` | The only write path. Validates, deduplicates, checks points, applies groups atomically. |
| `reset_dataset()` | Owner-only. Clears records and increments the epoch. |
| `available_points(user)` | Internal. Not executable by clients. |

---

## 9. Calculation assumptions

These are shown in the app and included in the Excel *Assumptions* sheet.

**Money and rounding**: integer cents. Interest is rounded half away from zero to the cent at each step. Point costs are `ceil(price × rate)`, where the rate is stored in thousandths of a point per dollar.

**Pay periods**: the primary salary repeats every 14 days from an anchor payday (any real past or future payday). Each paycheck funds the period up to the day before the next payday. Overrides change one occurrence's amount or date, or skip it. Bonuses and one-off income are separate schedules.

**Forecast window**: from the cash balance date (the earliest balance date of the operating-cash accounts) through the current partial period plus the next **three** paychecks.

**Reflection rule** (avoids double counting): income or expenses dated on or before the balance date are treated as already reflected in the balance, unless the occurrence is marked **pending**.

**Cash pool**: checking accounts (and savings accounts you explicitly include). Savings funds are labels inside real balances. They never add money and can never exceed their account's balance.

**Due date vs funding paycheck**: an expense can be reassigned to an earlier paycheck. Budget totals then use the funding paycheck, while the dated balance check uses the actual payment date. A warning appears if you fund something from a paycheck that arrives after its due date.

**Per-period formula**: `closing = opening + income − fixed − variable − debt payments − savings transfers − goal contributions − other allocations − rewards − card repayments`. Each period's closing balance becomes the next period's opening balance.

**Spending capacity**: `max(0, min(lowest dated balance from the period start, lowest budget closing from this period onward) − cushion)`. It is cumulative, so it never allows spending that a later paycheck would need. It is blocked while essential variable amounts are missing.

**Shortfalls**: any dated balance or period closing below zero or below the cushion produces a warning with the amount, date, contributing items and suggestions. Suggestions are never applied automatically and never include skipping mandatory debt payments.

**Credit-card purchases**: the purchase adds to the card's debt, not to spending money. Repayment is scheduled as repay by the next due date, a number of paycheck instalments, or immediately. Interest is estimated only if the card already carries a balance past its grace period. Available credit is never treated as cash.

**Debt forecasts**: monthly simulation. Interest uses the account's method (daily compounding at APR/365, simple daily, or monthly at APR/12). Promotional APRs apply until expiry. For **deferred-interest** promotions, the retroactive charge is estimated from the promotion start date or from accrued interest you enter, and it is flagged as an estimate. Strategies: avalanche (highest APR first), snowball (smallest balance first), custom priority, and minimum-only. Required payments are always made first. Extra money and freed-up payments roll over in strategy order. Fixed-instalment loans follow their remaining instalments.

**Metrics**:

- *Total debt*: the sum of debt balances owed.
- *Emergency coverage*: emergency-fund balance ÷ essential monthly expenses (optionally including debt minimums).
- *Debt-to-income*: required monthly debt payments ÷ **gross** monthly income.
- *Planned monthly cash flow*: monthly-equivalent net income − expenses − debt minimums. It is estimated from schedules, not from transactions.
- *Year-to-date*: compared with the latest snapshot on or before 1 January. If there is none, the earliest snapshot of the year is used, and the app says so.

**Goals**: contribution per paycheck = remaining amount ÷ eligible paychecks before the deadline (after prerequisites are complete). Quarterly milestones are cumulative. If you fall behind, the requirement is recalculated from the remaining paychecks. Manual overrides are kept, with a warning when they are below the requirement. A savings balance can be used by only one goal at a time. Debt goals include projected interest. Financial goals never award points.

**Points**: `available = awards + corrections − reservations + releases`. A purchase converts a reservation into spending without deducting the points a second time. Corrections require a note.

---

## 10. Tests

| Suite | Command | What it covers |
|---|---|---|
| Domain (34) | `npm test` | Dates, month clamping and quarters, money parsing and rounding, biweekly schedules and overrides, the reflection rule, reassignment, forecast formula and carry-forward, capacity, shortfalls, card purchases, debt interest and promotions, deferred interest, strategies, goals and milestones, cycles, points |
| Services (24) | `npm test` | Atomic writes, one snapshot per review, immutable ledger, award-once semantics, reservations, purchase and cancel, price revision, negative balances, backup validation and restore |
| Sync engine (10) | `npm test` | Two simulated devices against an in-memory server with the same contract as Supabase: upload and download, offline queue and reconnection, financial conflicts not overwritten, field merge, duplicate award prevention, offline overspend rejection, one snapshot per review, deletions, dataset replacement, pending edits protected |
| Extras (8) | `npm test` | Settings validation, built-in categories, empty first run, xlsx worksheets, PDF generation, demo isolation, restore clears sync bookkeeping |
| SQL (27 checks) | `bash supabase/tests/run.sh` (needs local PostgreSQL) | Owner claim and denial of a second account, no direct table writes, RLS isolation, anon denial, base-revision conflicts, duplicate ledger rejection, idempotent resend, immutability, server-side point validation, atomic group rejection, cross-device overspend, one reservation per allocation, one snapshot per review, epoch reset, migration idempotency |
| End-to-end (34 checks) | `npm run build && npm run test:e2e` | Setup wizard, accounts with debt fields, forecast, points and project milestones (awarded once), reward budget, purchase and balances, review with exactly one snapshot, Excel and PDF downloads, backup file, persistence across reload, **offline load and offline edits**, iPad portrait and landscape and phone layouts, touch-target size, no horizontal overflow, PWA manifest, **no external network requests**, demo isolation, privileged-key rejection |

---

## 11. Known limitations

- **Sync has not been exercised against a live Supabase project from the development environment**, which has no access to supabase.co. The server logic is tested on PostgreSQL 16 with a minimal shim for Supabase's `auth.uid()` and roles. The engine is tested against an in-memory server that implements the same contract. Please do a short end-to-end check after setup: make a change on one device and watch it appear on the other.
- Sync runs only while Aurum is open (no background sync, especially on iOS). Open the app on each device occasionally.
- Free Supabase projects pause when inactive. See §3.8.
- Local data is **not encrypted** by Aurum. Protect devices with a passcode. Recovery snapshots live in the same browser storage and do not survive clearing it.
- Reports and forecasts are estimates based on the schedules and balances you enter. Aurum has no bank connection and no transaction register by design.
- Single currency per dataset.
- Deferred-interest charges are estimates unless you enter the accrued amount from a statement.
- Images from external URLs are loaded by your browser when shown, and may break if the site removes them. Uploaded images are more reliable.
- Uploading a reward image on one device syncs it as a compressed data URL, which adds a little to sync traffic.

---

## 12. Privacy and security

- No analytics, telemetry, advertising or third-party services. A Content Security Policy restricts network access to the app itself and `*.supabase.co`. The end-to-end tests assert that no other requests are made.
- Financial data goes only to **your** Supabase project, and only when you turn sync on. It is never sent to the static host.
- The browser holds only the public anon or publishable key and the owner's session (stored in local storage by `supabase-js`). Row Level Security plus owner-only functions mean the anon key alone cannot read or write anything.
- Public registration should be disabled after the owner account exists (§3.5). Even if it is left on, `claim_owner()` gives no access to later accounts.
- No credentials or personal financial information are embedded in the source code.
