# Changelog

## 1.2.0 — Revision 1.2 (December 2026)

### Navigation
- Four modules, in this order, with line icons: **Treasury** (tree), **Oracle** (crescent moon), **Quests** (sword), **Bazaar** (coin purse). The purple theme is unchanged.
- The Destiny Map is merged into the Oracle. The Grimoire is renamed **Quests** (only if you had not renamed it).
- Old links keep working: `#/destiny/...` opens the matching Oracle goal view, `#/grimoire/...` the matching Quests tab.
- On phones, tab rows wrap instead of scrolling, so no label is cut off.

### Oracle
- Tabs: Paycheck Forecast (default; Next paychecks, Income, Past paychecks), Weekly View, Quarterly View, All Goals, Achieved. Calculations are unchanged.

### Quests
- Tabs: Habit Tracker (default), Routine, Projects, Achievements, Ledger, Completed.
- **Habit Tracker** (new): checkbox or amount habits; every day, chosen weekdays, N per week or N per month; week and month views with navigation; planned, any-day, logged and not-applicable days drawn differently; pause, archive, backdating; no future dates. Evidence only: no points, streaks, penalties or reminders.
- **Projects**: overdue first, then by deadline, then without a deadline (ties by creation). Completed projects are listed under Completed only.

### Achievements
- New criterion **Track habits**: sessions, completed dates, consecutive days, total amount (same unit), or a weekly minimum for N weeks; several habits as *each* or *combined*.
- Awards are automatic and paid once; zero-point badges are allowed.
- **Monthly cycles**: each cycle has a calendar month, is activated by you during that month and closes as *Incomplete* at month end if unfinished (earned awards kept, no bonus, no penalty). Future months can be prepared as drafts. A replacement cycle in the same month never pays an achievement or the bonus twice.
- **Achievement Library**: Fire, Water, Air and Earth collections with optional subcategories; types Recurring, Special, One-time; search, favourites, filters, sorting, archive and unarchive; badge history grouped by year and month. The cycle picker uses the same filters and shows why an achievement cannot be chosen. Existing achievements stay *Unclassified* until you classify them.
- **Corrections**: awards that no longer qualify are listed for review. Reversal requires confirmation, shows the points and the effect on available and reserved points, and is recorded as a linked correction; the original award stays. Reinstating never creates a duplicate.

### Data, backup and sync
- Database version 3: adds `habits`, `habitLogs` and `achievementCategories`. Non-destructive and idempotent, with one recovery snapshot before upgrading. See [docs/REVISION_1_2_MIGRATION.md](docs/REVISION_1_2_MIGRATION.md).
- Week start defaults to Monday when it was never set.
- Backups, restores, exports (new Habits and Habit entries sheets) and sync include the new tables. No server (SQL) changes are needed.

## 1.1.0 — Revision 1.1 (December 2026)
- Simplified finance modules, Bazaar subcategories, ten-achievement cycles with an optional completion bonus. See README §13.

## 1.0.0
- Initial release: Treasury, Oracle, Destiny Map, Grimoire, Bazaar, offline PWA, Supabase sync.
