# Aurum — Personal Financial RPG

Aurum is a private, installable web app (PWA) that combines paycheck-based financial planning with a personal reward system. It runs on iPad, Android phones and desktop browsers, works offline, and can keep one shared dataset in sync across your devices through **your own** free Supabase project.

| Module | Purpose |
|---|---|
| **The Treasury** | Accounts (checking, savings, credit cards, buy-now-pay-later, personal and car loans), balances, savings funds, financial reviews and snapshots, total debt and debt-reduction history |
| **The Oracle** | Paycheck Forecast (the next three paychecks with scheduled income, additional income, goal contributions, budgeted rewards and **Unallocated Income**; income schedules and per-paycheck overrides; past paychecks), then the goal views formerly in the Destiny Map: Weekly View, Quarterly View, All Goals and Achieved. Goals are *Linked* (progress read from balances) or *Not Linked* (progress entered by you); target dates are optional. Financial goals never award points. |
| **Quests** (formerly the Grimoire) | Habit Tracker (evidence only, never points), Routine points, Projects (overdue first, then by deadline), **Achievements** (a library in Fire, Water, Air and Earth collections and monthly ten-achievement cycles with an optional completion bonus), the permanent points Ledger and Completed projects. No streaks, levels, penalties or reminders. |
| **The Bazaar** | Rewards organised by element and optional subcategory, priced in points (default 1 point per $1, rounded up). Budgeting a reward reserves its points and places its price in the paycheck you choose. |

**Revision 1.1** (December 2026) simplified the finance modules and added subcategories and achievement cycles. It was applied to existing data with a non-destructive migration; see [§3.9](#39-upgrading-to-revision-11) and [§13](#13-revision-11-changes).

**Revision 1.2** (December 2026) reduced the navigation to four modules (Treasury, Oracle, Quests, Bazaar), merged the Destiny Map into the Oracle, renamed the Grimoire to Quests, and added habit tracking, monthly achievement cycles, the elemental Achievement Library and award corrections. Old links still work. See [§3.10](#310-upgrading-to-revision-12), [§14](#14-revision-12-changes) and [CHANGELOG.md](CHANGELOG.md).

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
13. [Revision 1.1 changes](#13-revision-11-changes)
14. [Revision 1.2 changes](#14-revision-12-changes)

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

### 3.9 Upgrading to Revision 1.1

If sync was set up with v1.0, run the second script **once, before** updating the app on your devices:

1. Supabase dashboard → **SQL Editor → New query**.
2. Paste the entire contents of [`supabase/migrations/0002_revision_1_1.sql`](supabase/migrations/0002_revision_1_1.sql) and click **Run**. It changes rules only (no data): achievement awards and cycle bonuses count in the server's point balance, and at most one achievement cycle can be active. Running it again is harmless.
3. Then open Aurum on each device and tap **Update now**. On first start the app saves a local recovery snapshot ("Before app upgrade" under Backup & recovery), adds the new tables, seeds the default Bazaar subcategories once, and re-reads the shared dataset from the server.

### 3.10 Upgrading to Revision 1.2

**No SQL script is needed.** Revision 1.2 adds three tables (habits, habit entries, achievement subcategories), and the server's existing write function already accepts them under the same owner-only rules and Row Level Security.

1. Download a backup first (**Menu → Backup & recovery → Download backup**).
2. Open Aurum on each device and tap **Update now**. On first start the app saves a local recovery snapshot ("Before app upgrade"), adds the new tables, sets the week to Monday–Sunday if you never chose a week start, renames "The Grimoire" to "Quests" if you had not renamed it, and re-reads the shared dataset so the new tables sync.
3. If a cycle was already **active** from Revision 1.1, the Active Cycle screen asks *Which month is this cycle for?* Nothing is changed until you answer. Choosing the current month keeps it active for that month. Choosing a future month returns it to a **draft** with all ten achievements, its name and its bonus, ready to activate during that month. Nothing is ever awarded by this step.
4. Update every device you use. A device still on 1.1 keeps working but does not show habits.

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
- **Exports**: **Menu → Reports & exports** produces an Excel workbook and PDF reports. These are for reading, not for restoring. The workbook includes Achievements, Cycles (with month and status, including Incomplete), Habits and Habit entries.
- **Revision 1.2 tables** (habits, habit entries, achievement subcategories) and the new cycle and award fields (month, closing date, award state, linked corrections) are included in backups, restores and sync. Backups from 1.0 and 1.1 still restore. A restore is validated first: duplicate checkbox entries for one habit and date, impossible dates or amounts, and invalid cycle months are refused before anything changes. Restoring never awards points.

---

## 6. Architecture

```
src/
  domain/        Pure, deterministic calculations (no I/O): dates, money, schedules,
                 paychecks (Unallocated Income), goals, points, achievements, metrics, types
  db/            Dexie (IndexedDB) schema, atomic writer with immutability rules + sync outbox
  services/      Use-cases: finance, goals, game (Grimoire), rewards (Bazaar), settings,
                 backup, recovery, reports (xlsx/pdf), demo data, data loading/plan building
  sync/          Sync engine, three-way merge, Supabase remote, in-memory remote (tests), manager
  ui/            React components, modules (Treasury, Oracle with the goal views, Quests with the
                 Habit Tracker and Achievements, Bazaar), line icons,
                 pages (Review, Settings, Sync, Backup, Reports, Setup), theme, PWA update
supabase/
  migrations/    0001_aurum_sync.sql — tables, RLS, validated write functions
                 0002_revision_1_1.sql — achievement points, one active cycle
  tests/         SQL security & integrity tests (run against PostgreSQL)
e2e/             Browser end-to-end checks (Playwright) against the production build
```

- **Stack**: React 19 + TypeScript (strict), Vite 8, `vite-plugin-pwa` (Workbox precache of every asset, including lazily loaded export libraries, so exports work offline), Dexie 4 for IndexedDB, `@supabase/supabase-js` for auth and sync, `exceljs`, and `jspdf` with `jspdf-autotable` (loaded on demand).
- **Local-first**: the UI reads live from IndexedDB (`useLiveQuery`). Every write goes through `mutate()`, which opens a single read-write transaction covering the changed tables **and** the sync outbox, so a change and its sync entry are committed together or not at all.
- **Derived, not stored**: forecasts, goal milestones, metrics and point balances are recomputed from source records. The points balance is always the sum of the immutable ledger.
- **Immutable records**: point-ledger events, snapshots and routine entries cannot be edited or deleted. Mistakes are fixed with correction events.
- **Money** is stored as integer cents and rates as basis points. Dates are local calendar dates (`YYYY-MM-DD`), with arithmetic on UTC day numbers, so time zones and daylight saving cannot shift a day.
- **Demo data** lives in a separate IndexedDB database (`aurum-demo`) and is never synced.
- **Routing**: hash-based (`#/quests/achievements`), so the app works from any sub-path and offline. Old links (`#/destiny/...`, `#/grimoire/...`) are redirected to the Oracle and Quests.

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

**Local (IndexedDB, Dexie v2)**: one table per entity. The synced entities are `settings`, `categories`, `accounts`, `funds`, `reviews`, `snapshots` (unique `reviewId`), `incomeSchedules`, `incomeOccurrences`, `expenseSchedules`, `expenseOccurrences`, `allocations`, `budgetPlans`, `checklistTemplates`, `checklistCompletions`, `goals`, `goalDependencies`, `projects`, `projectMilestones`, `routineEntries`, `ledger` (unique `dedupeKey`), `rewards`, `reservations` (unique `allocationId`), `achievements` and `images`; version 2 (Revision 1.1) **added** `subcategories`, `achievementDefinitions`, `achievementCycles`, `achievementInstances` and `achievementProgress` without changing any version-1 table. Retired v1.0 records (expense schedules, checklists, debt-plan fields, legacy achievements) are kept and exported but no longer used. Device-only tables are `outbox`, `shadow`, `conflicts`, `meta`, `backups` and `recoveryData`. Entity fields are documented in `src/domain/types.ts`.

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
| `available_points(user)` | Internal. Not executable by clients. Since 0002 it also counts `achievement_award` and `cycle_bonus` events. |
| `records_one_active_cycle` (0002) | Unique partial index: at most one `achievementCycles` record with status `active` |

---

## 9. Calculation assumptions

These are shown in the app and included in the Excel *Assumptions* sheet.

**Money and rounding**: integer cents. Interest is rounded half away from zero to the cent at each step. Point costs are `ceil(price × rate)`, where the rate is stored in thousandths of a point per dollar.

**Pay periods**: the primary salary repeats every 14 days from an anchor payday (any real past or future payday). Each paycheck funds the period up to the day before the next payday. Overrides change one occurrence's amount or date, or skip it. Bonuses and one-off income are separate schedules.

**Unallocated Income** (per paycheck): `scheduled income + additional income − goal contributions − budgeted rewards`. These are the only deductions: expenses, bills and ordinary debt payments are not tracked. A debt-payoff goal's planned contribution counts once, as a goal contribution. The result can be negative and is shown neutrally. It is never described as available, safe or affordable money.

**Paycheck periods**: a paycheck covers its payday up to the day before the next payday. Primary pay on the payday is *scheduled income*; other income dated in the period (bonuses, side income) is *additional income*. Income between today and the first payday counts with the first paycheck. A "not received" override removes that occurrence.

**Rewards in paychecks**: budgeting a reward checks **points only**. You choose the paycheck; the app may suggest the earliest paycheck with *sufficient unallocated income*, nothing more. Moving a reward to another paycheck keeps its reservation.

**Completed paycheck plans** keep the values recorded at the time. Plans from v1.0 are shown in their original format.

**Metrics**: total debt (sum of balances owed), cash, savings and net worth from balances; debt reduction from snapshots. *Year-to-date* compares with the latest snapshot on or before 1 January (or the earliest of the year, disclosed). Debt-to-income, emergency coverage and cash flow need inputs Aurum no longer tracks and are shown as unavailable for new snapshots.

**Goals**: the planned contribution per paycheck is your own amount when set; otherwise remaining ÷ paychecks left before the target date (none without a target date), once prerequisites are complete. Quarterly milestones are cumulative. Progress is read from the linked balance, or entered manually for goals that are not linked. A savings balance can be used by only one goal at a time. Financial goals never award points. The Weekly View uses real calendar weeks (Monday to Sunday by default since Revision 1.2; Settings → Schedule).

**Achievements**: an achievement is earned when ALL (or ANY, as chosen) of its criteria are met: all selected projects completed, all selected milestones completed, selected goals achieved, N points earned since the cycle was activated, habit activity (see *Habit criteria*), or your own confirmation. *Points since activation* counts only routine, milestone, threshold and project-completion points (and corrections to those); spending, refunds, reservation releases, achievement awards and cycle bonuses never count, and each cycle starts a fresh count. For records already complete before activation you choose per criterion: count them, require new completions, or link different records. Each achievement's reward is a ledger event with a unique key (monthly cycles: `achievement:<definition>:<YYYY-MM>` and `cycle-bonus:<YYYY-MM>`; cycles from before Revision 1.2 keep `achievement:<instance>` and `cycle-bonus:<cycle>`). The keys are unique locally and on the server, so nothing is awarded twice by refreshing, reopening, retrying, restoring or syncing. Achievements are checked after your own changes, when the app opens or returns to the screen, and after a sync; never inside a restore.

**Habits** are evidence only: logging a habit never earns, spends or reserves points. A checkbox habit has at most one entry per date (tapping again undoes it). A numeric habit may have several sessions per date; a date counts as *completed* when that day's total reaches the habit's daily amount (any positive amount if none is set). Future dates cannot be logged; past dates can. Paused and archived habits keep their entries. Schedules (every day, chosen weekdays, N times a week, N times a month) only decide which days are shown as planned; missing a planned day has no consequence.

**Habit criteria** in achievements count, within the cycle's calendar month only (from the 1st, even before activation, up to today or the month end): sessions, distinct completed dates, consecutive completed days, a total amount (numeric habits with the same unit only), or a minimum number of completed dates per week for N weeks. Weeks follow the week start; days of a week outside the month do not count. With several habits, *each* means every habit must reach the target on its own, *combined* means their entries are added together (a date logged for two habits counts once for dates and consecutive days).

**Monthly cycles**: each cycle belongs to one calendar month (`YYYY-MM`) and has exactly ten achievements. Only one cycle is active. You activate it yourself, during its month; future months can be prepared as drafts. Criteria are checked only against activity dated in that month (projects, milestones, goals, points and confirmations dated later do not count). When the month ends, an unfinished cycle closes as **Incomplete**: earned awards are kept, no bonus, no penalty, and closed cycles are never reopened. The bonus is paid once, for the tenth earned achievement. A replacement cycle in the same month never pays an achievement or the bonus a second time: award keys are `achievement:<definition>:<YYYY-MM>` and `cycle-bonus:<YYYY-MM>`, unique locally and on the server. A One-time achievement is unavailable once earned.

**Corrections**: progress is always recomputed from current records, so fixing a habit entry or a project changes progress at once. An award that no longer qualifies is listed for review; it is never taken back automatically. Reversing it needs your confirmation, which shows the points and the effect on available and reserved points. The reversal is a separate correction linked to the original award, which stays in the ledger. If the achievement qualifies again you can reinstate it (another linked correction); no duplicate award is created.

**Points**: `available = awards (including achievement awards and cycle bonuses) + corrections − reservations + releases`. A purchase converts a reservation into spending without deducting the points a second time. Corrections require a note.

---

## 10. Tests

| Suite | Command | What it covers |
|---|---|---|
| Domain (26) | `npm test` | Dates, money, biweekly schedules and overrides, Unallocated Income per paycheck (negative allowed, cancelled rewards excluded, not-received income), sufficient-unallocated suggestion, frozen plans, Linked and Not Linked goals, optional target dates, dependencies, milestones, points, metrics marked unavailable, achievement criteria (point targets, prior completions, ALL/ANY, slots) |
| Services (24) | `npm test` | Atomic writes, one snapshot per review, immutable ledger, award-once semantics, points-only reservations, purchase, cancel and move, price revision, negative balances, backup validation and restore |
| Revision 1.1 (18) | `npm test` | Subcategory seeding once (idempotent, deleted defaults not re-added, same-name reuse), legacy achievements copied without awards, subcategory create/rename/reorder/delete with reassignment, cycles: ten slots, one active, award once, 9 earned = no bonus, 10th = bonus once, per-cycle bonus never retroactive, replace and reset, edits never change history, viewing/copying awards nothing, fresh points baseline, spending ignored, reuse choices, backup round-trip, restore awards nothing |
| Migration (3 + 1 optional) | `npm test` | Genuine version-1 and version-2 IndexedDB databases upgraded by the current code: every earlier record byte-for-byte unchanged, settings gain only the migration markers, exactly one recovery snapshot, sync re-read, an active cycle without a month is left for you to assign. With `AURUM_BACKUP=/path/to/backup.json` the same check runs on a real backup (isolated, prints aggregates only) |
| Sync engine (14) | `npm test` | Habit entries sync; the same checkbox date ticked on two devices gives one entry; a habit-based achievement earned offline on two devices is paid once. Two simulated devices against an in-memory server with the same contract as Supabase, including the same achievement earned offline on two devices (awarded once, bonus once) and two devices activating different cycles (one stays active) |
| Extras (8) | `npm test` | Settings validation, categories, empty first run, xlsx worksheets (including Achievements and Cycles), PDF generation, demo isolation, restore clears sync bookkeeping |
| SQL | `bash supabase/tests/run.sh` (needs local PostgreSQL) | v1.0 checks (owner claim, RLS, no direct writes, conflicts, duplicates, immutability, server-side points, atomic groups, epoch reset) plus 0002: achievement points counted, one active cycle, rules-only migration, idempotency |
| Revision 1.2 (28) | `npm test` | §10 acceptance groups 1–9 and 11 on isolated fixtures: idempotent migration and restore with reconciliation, old links, Unallocated Income including negatives, habits (four schedules, both modes, repeated taps, sessions, no future dates, edit/undo/backdate, archive), every habit measure with units, each/combined, month windows, automatic awards once, zero-point badges, 9 vs 10 earned, month-end Incomplete, early completion, reset and replacement in the same month, review/reverse/reinstate with balance impact, project order, library filters, eligibility, one-time badges, earned history by year and month |
| End-to-end (70 checks + 22 optional) | `npm run build && npm run test:e2e` | Four-item navigation in order with icons, old Destiny and Grimoire links, Oracle and Quests tab order, Habit Tracker (checkbox tap and undo, numeric sessions, no future dates, month navigation), phone: labels not clipped, no horizontal scroll, all six tabs visible, library collections; setup, Oracle wording, points and milestones, points-only reward budgeting, purchase, a full ten-achievement cycle in the browser (award once, bonus once, reload awards nothing, 5 × 2 grid, muted/full-colour badges), review with one snapshot, exports, backup with new tables, offline use, layouts, square reward images, no external requests. With `AURUM_BACKUP` set, a real 1.0 or 1.1 backup is written into a genuine version-1 or version-2 browser database, upgraded to version 3 and every module and old link rendered; counts, images and the points balance are compared and opening the app must award nothing (numbers only, no screenshots) |

---

## 11. Known limitations

- **Sync has not been exercised against a live Supabase project from the development environment**, which has no access to supabase.co. The server logic is tested on PostgreSQL 16 with a minimal shim for Supabase's `auth.uid()` and roles. The engine is tested against an in-memory server that implements the same contract. Please do a short end-to-end check after setup: make a change on one device and watch it appear on the other.
- Sync runs only while Aurum is open (no background sync, especially on iOS). Open the app on each device occasionally.
- Free Supabase projects pause when inactive. See §3.8.
- Local data is **not encrypted** by Aurum. Protect devices with a passcode. Recovery snapshots live in the same browser storage and do not survive clearing it.
- Reports and forecasts are estimates based on the schedules and balances you enter. Aurum has no bank connection and no transaction register by design.
- Single currency per dataset.
- Deferred-interest charges are estimates unless you enter the accrued amount from a statement.
- An image web address is used only when a reward has no uploaded image; it is then loaded by your browser when shown, and may break if the site removes them. Uploaded images are more reliable.
- Uploading a reward image on one device syncs it as a compressed data URL, which adds a little to sync traffic.

---

## 12. Privacy and security

- No analytics, telemetry, advertising or third-party services. A Content Security Policy restricts network access to the app itself and `*.supabase.co`. The end-to-end tests assert that no other requests are made.
- Financial data goes only to **your** Supabase project, and only when you turn sync on. It is never sent to the static host.
- The browser holds only the public anon or publishable key and the owner's session (stored in local storage by `supabase-js`). Row Level Security plus owner-only functions mean the anon key alone cannot read or write anything.
- Public registration should be disabled after the owner account exists (§3.5). Even if it is left on, `claim_owner()` gives no access to later accounts.
- No credentials or personal financial information are embedded in the source code.

---

## 13. Revision 1.1 changes

- **Data preserved.** The upgrade adds tables only. Nothing is reset, reseeded or deleted. Retired features (expenses, checklists, what-if, debt plan and strategy, cash cushion, DTI, emergency coverage, cash flow) are removed from screens and calculations, but their records stay in the database and in backups.
- **Before migrating**, the app stores a local recovery snapshot of the version-1 data ("Before app upgrade"), which is never pruned automatically.
- **Defaults added once**: 34 Bazaar subcategories (Fire 9, Water 9, Air 10, Earth 6). Existing rewards are not guessed into subcategories; assign them in the Bazaar or Settings → Categories.
- **Legacy achievements** become library achievements with a manual criterion and no reward. They are placed in no cycle and award nothing.
- **Editable defaults**: default cycle bonus (100 points; Settings → Points), week start (Sunday; Settings → Schedule), subcategories (Settings → Categories).
- **Server**: run `0002_revision_1_1.sql` once (§3.9) before updating.

---

## 14. Revision 1.2 changes

- **Data preserved.** The upgrade (database version 3) adds three tables only. Nothing is reset, reseeded, reclassified or deleted, and no ids change. Settings change only as described in §3.10. A recovery snapshot is taken once, before upgrading.
- **Navigation**: Treasury (tree), Oracle (crescent moon), Quests (sword), Bazaar (coin purse). Destiny and Grimoire are no longer separate modules; their links redirect.
- **Oracle tabs**: Paycheck Forecast (default; Next paychecks, Income, Past paychecks), Weekly View, Quarterly View, All Goals, Achieved. Goals, contributions, overrides and allocations are unchanged.
- **Quests tabs**: Habit Tracker (default), Routine, Projects, Achievements, Ledger, Completed.
- **Habit Tracker**: checkbox or amount habits, four schedules, week and month views with navigation, planned / any-day / logged / not-applicable days, pause, archive, backdating. No streaks, penalties, reminders or points.
- **Projects** are listed overdue first, then by deadline (today and later), then without a deadline; ties keep creation order. A missed deadline never costs points. Completed projects move to Completed.
- **Achievements**: habit criteria; automatic awards; zero-point badges; monthly cycles with Incomplete closing; Fire, Water, Air and Earth collections with optional subcategories; Recurring, Special and One-time types; search, favourites, filters, sorting, archive; badge history by year and month; review, reversal and reinstatement with linked corrections. Existing achievements are left **Unclassified** until you choose a collection; they are never classified automatically.
- **Server**: no SQL changes (§3.10).
- Migration, award keys, backup validation and how this was verified: [docs/REVISION_1_2_MIGRATION.md](docs/REVISION_1_2_MIGRATION.md).

