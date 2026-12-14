import Dexie, { type Table } from 'dexie';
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
] as const;
export type SyncedTable = (typeof SYNCED_TABLES)[number];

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
  // local-only
  outbox!: Table<OutboxEntry, string>;
  shadow!: Table<ShadowEntry, string>;
  conflicts!: Table<ConflictEntry, string>;
  meta!: Table<MetaEntry, string>;
  backups!: Table<T.BackupMetadata, string>;
  recoveryData!: Table<T.RecoveryData, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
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
    });
    // Future migrations: this.version(2).stores({...}).upgrade(tx => ...)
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
