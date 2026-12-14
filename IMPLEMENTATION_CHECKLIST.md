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
