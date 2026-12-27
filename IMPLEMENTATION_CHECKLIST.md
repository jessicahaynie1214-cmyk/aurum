# Aurum — Implementation checklist

Status key:
- ✅ **Implemented and covered by automated tests.** Test names are in brackets: D = domain, S = services, Y = sync engine, X = extras, Q = SQL, E = end-to-end.
- 🟡 **Implemented in the UI; behaviour exercised manually or indirectly.** The underlying calculation is tested, but this specific screen has no dedicated automated test.
- ⚠️ **Implemented but not verifiable in the development environment.** Explained in the note.

## Foundation

| Requirement | Status |
|---|---|
| React + TypeScript + Vite PWA, offline-capable service worker, installable manifest | ✅ E (offline load, manifest) |
| IndexedDB (Dexie), normalised entities, integer cents, local calendar dates | ✅ D, S |
| Atomic transactions for multi-record changes (record + sync outbox together) | ✅ S, Y |
| iPad-first layout (portrait and landscape), desktop and phone layouts, touch-sized controls | ✅ E (screenshots, 44 px targets, no overflow) |
| Light and dark themes, presets, custom colours, element colours, guaranteed text contrast | 🟡 (contrast maths in `theme.ts`) |
| Guided setup wizard: resumable, skippable, empty start, demo data in a separate database | ✅ E, X |
| No notifications, ads, telemetry, tracking or external requests | ✅ E (asserts zero external requests) |
| No daily habits, streaks, penalties, levels, XP, bank integrations, transaction register, social features | ✅ (by design; none present) |

## The Treasury

| Requirement | Status |
|---|---|
| Accounts: checking, savings, credit card, BNPL, personal loan, car loan; debt fields only for debt types | ✅ E |
| Debt fields: APR, minimum, frequency, next payment, promo APR and expiry, deferred interest, fixed or variable, instalments, priority, interest method, credit limit, purchase use | ✅ D |
| Virtual savings funds that never exceed or inflate account balances; single emergency fund | ✅ S, D (balance limits) 🟡 (single emergency fund rule) |
| Financial review workflow (10 steps), resumable, abandon option | ✅ E, S |
| Finalising creates exactly one snapshot; later edits never change it | ✅ S, E, Q, Y |
| Metrics: available spending, total debt, debt reduction, savings growth, emergency coverage, DTI (gross), planned monthly cash flow, YTD with disclosed baseline | ✅ D (available spending, fund/asset totals, YTD baseline) 🟡 (other metric formulas; values shown in E screenshots) |
| Historical charts from snapshots | 🟡 |
| Debt forecasts: payoff dates, interest, minimum vs extra, promo expiry, deferred interest flagged, fixed instalments, snowball, avalanche and custom | ✅ D |

## The Oracle

| Requirement | Status |
|---|---|
| Biweekly 14-day paydays from an anchor; overrides; bonuses and one-off income | ✅ D |
| Next three paychecks plus current partial period | ✅ D, E |
| Reflection rule (no double counting) | ✅ D |
| Expense types and frequencies; variable amounts per paycheck with missing-amount warnings | ✅ D |
| Reassignment with due vs funding distinction and late-funding warnings | ✅ D (no duplication) 🟡 (late-funding warning) |
| Formula `opening + income − … = closing`, carried forward | ✅ D |
| Cash cushion; cumulative spending capacity; dated cash checks | ✅ D |
| Credit-card purchases: debt, repayment schedule, interest, no double count, credit ≠ cash | ✅ D |
| Shortfall warnings with amount, date, contributors and suggestions; never auto-applied; never suggest skipping mandatory debt | ✅ D (detection between paychecks) 🟡 (suggestion wording) |
| What-if scenarios, not saved unless applied, with reset | 🟡 |
| Budget checklist: reusable items plus auto tasks, reset per review | 🟡 |
| Completed budget history frozen (never overwritten) | ✅ S |

## The Destiny Map

| Requirement | Status |
|---|---|
| Goal types and fields; annual goals with cumulative quarterly milestones | ✅ D |
| Contribution = remaining ÷ eligible paychecks; overrides kept and flagged | ✅ D |
| Behind-schedule recalculation; debt goals with interest | ✅ D |
| Linked progress (fund, account, custom); no double use of a savings balance | ✅ D |
| Simultaneous and sequential goals, dependencies, cycle prevention | ✅ D, S |
| Quarter rollover: carry, revise or cancel | 🟡 |
| Achievement history; **no points for financial goals** | ✅ S |

## The Grimoire

| Requirement | Status |
|---|---|
| Routine point entries, including date ranges | ✅ S, E |
| Projects: milestone or percentage thresholds, suggested points from configurable effort scale | ✅ S, E |
| Completion bonus once; statuses; no project limit | ✅ S |
| Points awarded exactly once (also across devices) | ✅ S, Y, Q, E |
| Custom achievements | 🟡 |
| Points ledger, corrections with required note, no silent deletes, immutable events | ✅ S, Q |

## The Bazaar

| Requirement | Status |
|---|---|
| Single point currency; configurable rate (default 1 pt per $1), rounded up | ✅ D, E |
| Reward fields: name, price, link, uploaded image (compressed, local), image URL, category, repeatable, notes | 🟡 |
| States: locked, unlocked, budgeted, purchased | ✅ D |
| Both points **and** financial affordability required; no override | ✅ S, E |
| Earliest affordable paycheck within the forecast horizon only | ✅ D |
| Reservation, consumption and release without double deduction | ✅ S, E |
| Price revision with confirmation | ✅ S 🟡 (dialog) |
| No purchase-history UI; no waiting period | ✅ (none present) |

## Reports, backup and recovery

| Requirement | Status |
|---|---|
| Excel workbook with worksheets and an Assumptions sheet | ✅ X, E |
| PDF reports (position, forecast, goals, debt, history) with effective date; estimates flagged | ✅ X, E |
| Versioned JSON backup; validation; warnings; pre-restore recovery snapshot | ✅ S, E |
| Automatic local recovery snapshots with configurable retention | ✅ S |
| Saving to Files or iCloud via the share sheet | 🟡 (Web Share API with download fallback) |
| Exports work offline | ✅ E |

## Cross-device sync (amendment)

| Requirement | Status |
|---|---|
| Supabase free tier for auth and database; IndexedDB stays the local store | ✅ Y, Q ⚠️ |
| One shared dataset and point balance across iPad, Android and desktop | ✅ Y ⚠️ |
| Private single-user account; first claimant is the sole owner | ✅ Q ⚠️ |
| Public registration disabled after owner established | Manual dashboard step (README §3.5); `claim_owner()` also denies later accounts ✅ Q |
| RLS on all user tables; writes only through a validated function | ✅ Q |
| Privileged credentials never in the frontend (service_role and secret keys rejected) | ✅ E |
| Offline view and edit; immediate local save; queued changes | ✅ Y, E |
| Auto-sync on reconnect, focus, local change, heartbeat and realtime while the app is active | 🟡 (triggers in `sync/manager.ts`) ⚠️ |
| Last sync time and pending changes shown | 🟡 |
| Conflict detection and resolution; financial balances never silently overwritten | ✅ Y 🟡 (resolution dialog) |
| No duplicate awards, reservations, budget commitments or snapshots during sync | ✅ Y, Q |
| Offline reward allocations provisional until server-validated; purchases blocked until then | ✅ Y, S |
| Phone UI for quick point entries, project updates and adding rewards | ✅ E |
| Sync is not presented as a backup; backups and exports remain | ✅ (UI copy, README) |

⚠️ **Live Supabase not tested.** The development environment cannot reach supabase.co, and running a local Supabase Auth or PostgREST stack was not possible there. Coverage instead comes from: the SQL schema tested on PostgreSQL 16 with a shim of Supabase's auth functions and roles; the sync engine tested end to end against an in-memory server implementing the same contract; and browser tests of the configuration UI. After you deploy, follow README §3 and do one manual cross-device check.

---

## Revision 1.1 (December 2026)

Test keys added: R = Revision 1.1 services, M = migration (version 1 → 2, including the optional real-backup run).
Superseded v1.0 rows above (expenses, checklist, what-if, debt plan, affordability, DTI, emergency coverage, cash flow) are **retired from the UI and calculations**; their records are kept.

| Requirement | Status |
|---|---|
| §2 Non-destructive versioned migration; no reset, reseed or deletion; URL, storage origin and ids unchanged | ✅ M (every v1 record byte-identical; real backup reconciled: counts, balances, points, relationships) |
| §2 Recovery snapshot before migrating; never pruned | ✅ M, E |
| §2 Defaults not duplicated; no historical points | ✅ R, M |
| §3 No guilt, streaks, levels, XP, check-ins or prescriptive warnings | ✅ E (Oracle wording), by design |
| §4 Element → optional subcategory; exact default lists (34) | ✅ R, M |
| §4 Create, rename, reorder, reassign; same-name reuse; removing keeps rewards | ✅ R |
| §4 Filters: all, element, element's subcategories, one subcategory, unassigned | 🟡 (UI; counts derived from records) |
| §4 Square 1:1 contained images | ✅ E |
| §4 Points-only validation: reserve, consume once, restore on cancel; move paycheck keeps reservation | ✅ S, R |
| §5 Debt plan removed (records kept); total debt and debt-reduction history kept; DTI, coverage, cash flow unavailable | ✅ D, E 🟡 (Treasury screens) |
| §6 Oracle: no expenses, checklist, what-if or warnings; next three paychecks with scheduled, additional, goals, rewards, Unallocated Income (may be negative, neutral) | ✅ D, S, E |
| §6 User chooses the paycheck; suggestion labelled "sufficient unallocated income" | ✅ D 🟡 (dialog) |
| §6 Historical plans keep original values | ✅ D 🟡 (history screen) |
| §7 Destiny tabs: Weekly, Quarterly, All Goals, Achieved; calendar weeks; Linked / Not Linked; manual progress; optional dates; neutral rollover | ✅ D, E (tab order) 🟡 (weekly and quarterly screens) |
| §8 Grimoire tabs: Routine Points, Projects, Ledger, Achievements, Completed; ledger shows achievement awards and cycle bonuses; Completed totals | ✅ E |
| §9 Achievement fields, badge upload (PNG/JPEG/WebP, transparency kept) | ✅ E (PNG transparency) |
| §9 Five criteria types, ALL/ANY, points since activation (ordinary earning only, fresh baseline, corrections consistent, spending ignored) | ✅ D, R |
| §9 Reward once per instance, never duplicated by refresh, restore or sync | ✅ R, Y, E |
| §9 Earned badges full colour, unearned muted | ✅ E |
| §10 Exactly ten; one active; drafts; activate only when full | ✅ R, Y, Q |
| §10 Bonus default 100, per cycle, never retroactive; awarded once, in the ledger | ✅ R, E |
| §10 Grid 5×2 large screens, fewer columns on phones, no horizontal scroll | ✅ E (5 columns on iPad) 🟡 (phone columns via CSS) |
| §10 Replace only unearned; reset keeps points, no bonus | ✅ R |
| §10 Celebration; nothing auto-starts; same / new / mix next cycle | ✅ E (celebration, no auto-start) 🟡 (next-cycle options) |
| §10 Reuse choice per criterion: count prior, require new, replace links; preview | ✅ R |
| §11 Active Cycle, Library, Achievement History, Cycle History; edits ask about unearned instances, never change history; viewing or copying awards nothing | ✅ R, E |
| §12–13 Definitions, criteria, cycles, instances (snapshots), progress; ledger types `achievement_award`, `cycle_bonus` | ✅ R, Q |
| §14–16 Settings: categories, default cycle bonus, conversion, themes, income, week start, backup, exports, sync; no notifications | 🟡 |
| §14–16 Backups include new records and images; restore awards nothing | ✅ R, E |
| §14–16 Sync: one active cycle, no duplicate awards | ✅ Y, Q |
| §17 Old achievements become definitions; none in a cycle; no awards | ✅ R, M |
| Server rule changes (0002) applied in your Supabase project | ⚠️ Must be run by you in the SQL Editor before updating (README §3.9) |

## Revision 1.2 (December 2026)

Test keys added: H = Revision 1.2 services (`src/services/revision12.test.ts`, isolated fixtures), M = migration (version 1 → 3 and 2 → 3, plus the optional real-backup run), Y = sync engine, E = browser end-to-end (including the optional real-backup run).
The navigation rows for the Destiny Map and the Grimoire above are superseded: both are now inside the Oracle and Quests.

| Requirement | Status |
|---|---|
| Git checkpoint before changes (`checkpoint/v1.1-pre-revision-1.2`); backup and restore verified in isolation | ✅ M, H, E |
| Non-destructive, versioned, idempotent migration; no awards replayed; ids, images and links unchanged | ✅ M (earlier records byte-identical, one snapshot), H §10.1, E (real data: counts, images, points, nothing awarded on open) |
| Reconciliation before and after: counts, balances, points, reservations, images, active cycle, links, awards | ✅ M, H §10.1 (`reconcile()` incl. habit, award and correction links) |
| Active 1.1 cycle without a month is never changed silently; user assigns the month (future month → draft) | ✅ M, H, E |
| Navigation: Treasury (tree), Oracle (moon), Quests (sword), Bazaar (purse), in order; purple theme kept | ✅ E |
| No standalone Destiny or Grimoire; old links resolve (`#/destiny/*` → Oracle, `#/grimoire/*` → Quests) | ✅ H, E |
| Oracle tabs: Paycheck Forecast (default), Weekly View, Quarterly View, All Goals, Achieved | ✅ E |
| Goals, contributions, overrides, allocations unchanged; Unallocated Income incl. negatives; no duplicate weekly contributions; completed goals historical | ✅ H, D, E |
| Quests tabs: Habit Tracker (default), Routine, Projects, Achievements, Ledger, Completed | ✅ E |
| Habits: checkbox and numeric; daily, weekdays, weekly target, monthly target | ✅ H, E |
| Week and month views with navigation; planned / flexible / logged / not-applicable days distinct | ✅ E (week, month, legend) |
| Repeated checkbox tap never adds a completion; several numeric sessions per date; distinct dates | ✅ H, Y, E |
| No future dates; backdating, editing and undo change progress; pause and archive keep history | ✅ H, E |
| Habits never award points; no streaks, penalties or reminders | ✅ H, E (balance unchanged) |
| Project order: overdue, then today/future ascending, then undated; ties by creation; re-sorts on edit; completed → Completed; no deadline penalty | ✅ H |
| Habit criteria: sessions, dates, consecutive days, weekly minimum for N weeks, total quantity with unit validation; each / combined; no double counting | ✅ H |
| Habit logs count from the start of the cycle's month, never from other months | ✅ H |
| Existing criteria and reuse settings preserved; point targets count from activation | ✅ H, R |
| Awards automatic and once; zero-point badges; 9 earned → no bonus, 10th → bonus once; refresh, retry, reload, offline and sync cannot duplicate; spending ignored | ✅ H, Y, E |
| Monthly cycles: month `YYYY-MM`, exactly ten, one active, manual activation only within its month, future drafts | ✅ H, E |
| Month end: unfinished cycle closes Incomplete; awards kept; no bonus or penalty; never reopened | ✅ H |
| Early completion waits for the next month; no second bonus in a month; reset keeps history; replacement never pays a definition twice | ✅ H |
| Replace only unearned; no duplicate definition in a cycle | ✅ H |
| Corrections: live recompute; review list; reversal needs confirmation showing points and available/reserved impact; original award kept with linked correction; reinstate without duplicate; no automatic debit | ✅ H 🟡 (confirmation dialog checked by hand, not in e2e) |
| No reservation or balance corruption from corrections | ✅ H |
| Library: Fire, Water, Air, Earth with optional subcategories; Unclassified visible and never auto-classified | ✅ H, E (phone collections) |
| Types Recurring / Special / One-time; earned One-time hidden by default, unavailable for awards, visible in history | ✅ H |
| Search, favourites, type and collection filters, sorting, archive / unarchive; cycle picker uses the same filters and shows eligibility | ✅ H, E (picker marks "Already in this cycle") |
| Badge detail: earned count (incl. zero-point, after corrections) and history by year and month; one definition, distinct records | ✅ H |
| Archiving and edits never change instances, snapshots, points or balances | ✅ H |
| Backup, restore, export and sync include the new tables | ✅ H, Y, X (Habits and Habit entries sheets) |
| Phone: touch-sized controls, labels not clipped, no horizontal scroll, tabs wrap; PWA, offline and larger-screen smoke test | ✅ E |
| Regression of unaffected flows; square images; no to-do lists, reminders or financial advice | ✅ all suites |
| Server changes | ✅ none needed (existing owner-only function accepts the new tables; SQL suite still passes) |
| Production deploy | ⏸ Waiting for your authorisation (branch `revision-1.2`, not merged to `main`) |
