import Dexie, { type Table, type Transaction } from 'dexie';
import type * as T from '../domain/types';

/**
 * IndexedDB schema (Dexie). Versioned: every schema change adds a new
 * `this.version(n)` block with an upgrade function; existing data is preserved.
 *
 * Synchronised tables hold the user's data. Local-only tables hold sync
 * bookkeeping (outbox, shadow copies of the last server version, conflicts),
 * device-level metadata and local recovery snapshots.
 */

export const SYNCED_TABLES = [
  'settings', 'categories', 'accounts', 'funds', 'reviews', 'snapshots', 'incomeSchedules', 'incomeOccurrences',
  'expenseSchedules', 'expenseOccurrences', 'allocations', 'budgetPlans', 'checklistTemplates', 'checklistCompletions',
  'goals', 'goalDependencies', 'projects', 'projectMilestones', 'routineEntries', 'ledger', 'rewards', 'reservations',
  'achievements', 'images',
  // Revision 1.1 (database version 2)
  'subcategories', 'achievementDefinitions', 'achievementCycles', 'achievementInstances', 'achievementProgress',
  // Revision 1.2 (database version 3)
  'habits', 'habitLogs', 'achievementCategories',
] as const;
export type SyncedTable = (typeof SYNCED_TABLES)[number];

/** The synchronised tables of database version 1 (used by the version 2 upgrade). */
const V1_SYNCED_TABLES = SYNCED_TABLES.slice(0, 24);
/** The synchronised tables of database version 2 (used by the version 3 upgrade). */
const V2_SYNCED_TABLES = SYNCED_TABLES.slice(0, 29);

/** Store a complete local recovery snapshot of the tables as they are before an upgrade. */
async function preMigrationSnapshot(tx: Transaction, tables: readonly string[], fromSchema: number, label: string) {
  // One upgrade can run several version steps (e.g. 1 → 3): one snapshot, of the original data, is enough.
  const marked = tx as Transaction & { __aurumSnapshot?: boolean };
  if (marked.__aurumSnapshot) return false;
  marked.__aurumSnapshot = true;
  const data: Record<string, any[]> = {};
  for (const t of tables) data[t] = await tx.table(t).toArray();
  if (!data.settings.length) return false; // brand-new database: nothing to preserve
  const json = JSON.stringify({ format: 'aurum-backup', formatVersion: 1, schemaVersion: fromSchema, exportedAt: new Date().toISOString(), tables: data });
  const id = `pre-migration-v${fromSchema + 1}-${Date.now().toString(36)}`;
  await tx.table('backups').add({ id, createdAt: new Date().toISOString(), kind: 'pre_migration', reason: `Before upgrading to ${label} (automatic)`, sizeBytes: json.length });
  await tx.table('recoveryData').add({ id, json });
  // Earlier app versions skip records of tables they do not know while
  // advancing the sync cursor. Re-read the shared dataset once from the start;
  // records already held are recognised by revision and skipped.
  await tx.table('meta').put({ key: 'sync.cursor', value: 0 });
  return true;
}

/** Database version 1 schema (Aurum v1.0). Never edit: later versions only add. */
export const V1_STORES: Record<string, string> = {
  settings: 'id',
  categories: 'id, order',
  accounts: 'id, type, active',
  funds: 'id, accountId',
  reviews: 'id, status, effectiveDate',
  snapshots: 'id, &reviewId, effectiveDate',
  incomeSchedules: 'id',
  incomeOccurrences: 'id, scheduleId',
  expenseSchedules: 'id',
  expenseOccurrences: 'id, scheduleId',
  allocations: 'id, fundingPayday, status, rewardId',
  budgetPlans: 'id, payday',
  checklistTemplates: 'id, order',
  checklistCompletions: 'id, reviewId',
  goals: 'id, status',
  goalDependencies: 'id, goalId, dependsOnGoalId',
  projects: 'id, status',
  projectMilestones: 'id, projectId',
  routineEntries: 'id, date',
  ledger: 'id, date, type, projectId, reservationId, &dedupeKey',
  rewards: 'id',
  reservations: 'id, rewardId, &allocationId, status',
  achievements: 'id',
  images: 'id',
  outbox: 'key, seq, group',
  shadow: 'key',
  conflicts: 'key, status',
  meta: 'key',
  backups: 'id, createdAt',
  recoveryData: 'id',
};

/** Tables added by database version 2 (Revision 1.1). Never edit. */
export const V2_STORES_ADDED: Record<string, string> = {
  subcategories: 'id, element, order',
  achievementDefinitions: 'id',
  achievementCycles: 'id, status, sequence',
  achievementInstances: 'id, cycleId, definitionId, status',
  achievementProgress: 'id, instanceId',
};

/** Tables whose records are append-only once written (never edited or deleted). */
export const IMMUTABLE_TABLES: SyncedTable[] = ['ledger', 'snapshots', 'routineEntries'];

/** Overlapping edits to these tables are never auto-resolved: the user decides. */
export const FINANCIAL_TABLES: SyncedTable[] = [
  'settings', 'accounts', 'funds', 'incomeSchedules', 'incomeOccurrences', 'expenseSchedules', 'expenseOccurrences',
  'allocations', 'goals', 'reviews', 'budgetPlans', 'reservations', 'rewards',
];

export interface OutboxEntry { key: string; tbl: SyncedTable; id: string; group: string; seq: number; createdAt: string }
export interface ShadowEntry { key: string; tbl: SyncedTable; id: string; rev: number; data: any | null }
export interface ConflictEntry {
  key: string; tbl: SyncedTable; id: string; createdAt: string;
  status: 'open' | 'auto_resolved';
  local: any | null; server: any | null; base: any | null; serverRev: number;
  fields: string[]; resolution?: string;
}
export interface MetaEntry { key: string; value: any }

export class AurumDB extends Dexie {
  settings!: Table<T.ApplicationSettings, string>;
  categories!: Table<T.Category, string>;
  accounts!: Table<T.FinancialAccount, string>;
  funds!: Table<T.SavingsFund, string>;
  reviews!: Table<T.FinancialReview, string>;
  snapshots!: Table<T.BalanceSnapshot, string>;
  incomeSchedules!: Table<T.IncomeSchedule, string>;
  incomeOccurrences!: Table<T.IncomeOccurrence, string>;
  expenseSchedules!: Table<T.ExpenseSchedule, string>;
  expenseOccurrences!: Table<T.ExpenseOccurrence, string>;
  allocations!: Table<T.BudgetAllocation, string>;
  budgetPlans!: Table<T.BudgetPlan, string>;
  checklistTemplates!: Table<T.ChecklistTemplate, string>;
  checklistCompletions!: Table<T.ChecklistCompletion, string>;
  goals!: Table<T.FinancialGoal, string>;
  goalDependencies!: Table<T.GoalDependency, string>;
  projects!: Table<T.Project, string>;
  projectMilestones!: Table<T.ProjectMilestone, string>;
  routineEntries!: Table<T.RoutinePointEntry, string>;
  ledger!: Table<T.PointLedgerEvent, string>;
  rewards!: Table<T.Reward, string>;
  reservations!: Table<T.RewardReservation, string>;
  achievements!: Table<T.Achievement, string>;
  images!: Table<T.StoredImage, string>;
  subcategories!: Table<T.Subcategory, string>;
  achievementDefinitions!: Table<T.AchievementDefinition, string>;
  achievementCycles!: Table<T.AchievementCycle, string>;
  achievementInstances!: Table<T.AchievementInstance, string>;
  achievementProgress!: Table<T.AchievementCriterionProgress, string>;
  habits!: Table<T.Habit, string>;
  habitLogs!: Table<T.HabitLog, string>;
  achievementCategories!: Table<T.AchievementCategory, string>;
  // local-only
  outbox!: Table<OutboxEntry, string>;
  shadow!: Table<ShadowEntry, string>;
  conflicts!: Table<ConflictEntry, string>;
  meta!: Table<MetaEntry, string>;
  backups!: Table<T.BackupMetadata, string>;
  recoveryData!: Table<T.RecoveryData, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores(V1_STORES);
    // Revision 1.1. Purely additive: new tables only; no existing table, index or
    // record is changed or removed. Before anything else, the upgrade stores a
    // complete local recovery snapshot of the version 1 data.
    this.version(2).stores(V2_STORES_ADDED).upgrade(async (tx) => {
      await preMigrationSnapshot(tx, V1_SYNCED_TABLES, 1, 'Revision 1.1');
    });
    // Revision 1.2. Purely additive again: habits, habit logs and achievement
    // subcategories. Existing records are untouched by the schema upgrade.
    this.version(3).stores({
      habits: 'id, status, order',
      habitLogs: 'id, habitId, date',
      achievementCategories: 'id, element, order',
    }).upgrade(async (tx) => {
      await preMigrationSnapshot(tx, V2_SYNCED_TABLES, 2, 'Revision 1.2');
    });
  }
}

export const REAL_DB_NAME = 'aurum';
export const DEMO_DB_NAME = 'aurum-demo';
export const DB_MODE_KEY = 'aurum.dbMode'; // pointer only; no financial data in localStorage

function initialDbName(): string {
  try {
    return globalThis.localStorage?.getItem(DB_MODE_KEY) === 'demo' ? DEMO_DB_NAME : REAL_DB_NAME;
  } catch {
    return REAL_DB_NAME;
  }
}

export let db = new AurumDB(initialDbName());
export const isDemo = () => db.name === DEMO_DB_NAME;

/** Test / mode switching hook: replace the active database instance. */
export function useDatabase(instance: AurumDB) {
  db = instance;
}

export function tableOf(name: SyncedTable): Table<any, string> {
  return (db as any)[name] as Table<any, string>;
}
