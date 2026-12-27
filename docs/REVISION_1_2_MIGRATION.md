# Revision 1.2 — migration, backup and verification notes

## What the upgrade does

Opening the 1.2 app on a device with 1.0 or 1.1 data upgrades the local database (Dexie version 3, IndexedDB version 30):

1. **Recovery snapshot first.** A complete local snapshot ("Before app upgrade") is saved once per upgrade, even when going from version 1 straight to version 3. It is never pruned automatically.
2. **Tables added**: `habits`, `habitLogs`, `achievementCategories`. No existing table is changed, cleared or re-keyed.
3. **Settings** (only once; guarded by `rev12Migrated`):
   - `weekStartsOn` becomes Monday (1) only if it was never set; a chosen value is kept.
   - The Grimoire's display name becomes "Quests" only if it is still the default "The Grimoire".
   - `schemaVersion` becomes 3.
4. **Sync** re-reads the shared dataset from the server once (the 1.1 client ignored tables it did not know).

What the upgrade does **not** do:
- It does not assign a month to an existing cycle, classify achievements into collections, create habits, award points, pay a bonus or replay any award.
- It does not change ids, images, links, ledger events, reservations or balances.

### Existing active cycle

A 1.1 cycle that is active has no month. The Active Cycle screen asks **Which month is this cycle for?** and nothing changes until you answer:
- the current month: the cycle stays active for this month;
- a future month: it returns to a **draft** with its ten achievements, name and bonus, to activate during that month.

No award is made either way.

## Award keys (never duplicated)

| Event | Key |
|---|---|
| Achievement award, monthly cycle | `achievement:<definitionId>:<YYYY-MM>` |
| Cycle bonus, monthly cycle | `cycle-bonus:<YYYY-MM>` |
| Achievement award / bonus, cycle from before 1.2 | `achievement:<instanceId>` / `cycle-bonus:<cycleId>` (unchanged) |
| Reversal / bonus reversal | `reversal:<instanceId>:<n>` / `reversal:cycle:<cycleId>:<n>` (type `correction`, `correctsEventId` → original) |
| Reinstatement | `reinstatement:<instanceId>:<n>` (type `correction`) |

Keys are unique in the local database and on the server, so refreshes, retries, reloads, offline use on two devices, restores and sync cannot pay twice.

## Backups

- Format unchanged (`format: "aurum-backup"`, `formatVersion: 1`); `schemaVersion` inside is 3. Backups from 1.0 (schema 1) and 1.1 (schema 2) restore and are upgraded the same way.
- Validation before restoring additionally refuses: two checkbox entries for the same habit and date, invalid habit dates or amounts, and invalid cycle months.
- Restoring awards nothing. Achievements are evaluated afterwards; already-paid keys are recognised.

## How it was verified

- **Git checkpoint** before any change: branch `checkpoint/v1.1-pre-revision-1.2`.
- **Isolated fixtures only** for the automated suites (`npm test`, `npm run test:e2e`).
- **Genuine old databases**: the migration tests write real version-1 and version-2 IndexedDB databases with the old schemas taken from `src/db/db.ts` (`V1_STORES`, `V2_STORES_ADDED`), open them with the new code, and compare every earlier record byte-for-byte.
- **Reconciliation** (`src/services/reconcile.ts`) before and after: record counts per table, point balances (earned, available, reserved, spent), active reservations, images, the active cycle, award events and every link (including habit entries → habit, definitions → subcategory and habits, instances → award and correction events, cycles → bonus events). Running the migration or restore again produces no duplicates.
- **Real backup, optionally**: `AURUM_BACKUP=/path/backup.json npm test -- migration` and `AURUM_BACKUP=/path/backup.json npm run test:e2e` run the same checks on a real backup in a throwaway database or browser profile and print aggregates only (no screenshots, nothing written to the repository).

## Rolling back

If something looks wrong after updating: **Menu → Backup & recovery** → restore the "Before app upgrade" snapshot, or the backup file you downloaded before updating. Both are restored inside the 1.2 app. Going back to the 1.1 app on a device that has already upgraded is not supported (the browser database is a newer version); the 1.1 code remains available on the checkpoint branch above.
