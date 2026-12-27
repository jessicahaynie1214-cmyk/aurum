import { db } from '../db/db';
import { mutate } from '../db/repo';
import { DEFAULT_CATEGORIES, DEFAULT_SUBCATEGORIES, DEFAULT_WEEK_START, ELEMENTS, LEGACY_GRIMOIRE_NAME, SCHEMA_VERSION, defaultSettings, defaultSubcategoryId } from './defaults';
import { analyseGoal, type GoalAnalysis } from '../domain/goals';
import { paycheckPlan, type PaycheckInput, type PaycheckRow } from '../domain/paychecks';
import { paydaysBetween } from '../domain/schedule';
import { addDays } from '../domain/dates';
import type * as T from '../domain/types';

export interface DataSet {
  settings: T.ApplicationSettings;
  categories: T.Category[];
  accounts: T.FinancialAccount[];
  funds: T.SavingsFund[];
  reviews: T.FinancialReview[];
  snapshots: T.BalanceSnapshot[];
  incomeSchedules: T.IncomeSchedule[];
  incomeOccurrences: T.IncomeOccurrence[];
  expenseSchedules: T.ExpenseSchedule[];
  expenseOccurrences: T.ExpenseOccurrence[];
  allocations: T.BudgetAllocation[];
  budgetPlans: T.BudgetPlan[];
  checklistTemplates: T.ChecklistTemplate[];
  checklistCompletions: T.ChecklistCompletion[];
  goals: T.FinancialGoal[];
  goalDependencies: T.GoalDependency[];
  projects: T.Project[];
  projectMilestones: T.ProjectMilestone[];
  routineEntries: T.RoutinePointEntry[];
  ledger: T.PointLedgerEvent[];
  rewards: T.Reward[];
  reservations: T.RewardReservation[];
  achievements: T.Achievement[];
  subcategories: T.Subcategory[];
  achievementDefinitions: T.AchievementDefinition[];
  achievementCycles: T.AchievementCycle[];
  achievementInstances: T.AchievementInstance[];
  achievementProgress: T.AchievementCriterionProgress[];
  habits: T.Habit[];
  habitLogs: T.HabitLog[];
  achievementCategories: T.AchievementCategory[];
}

/** Creates settings and built-in categories on first run, then applies data migrations. Idempotent. */
export async function ensureInitialised(): Promise<void> {
  if (!(await db.settings.get('app'))) {
    await mutate(['settings', 'categories'], async (w) => {
      if (await db.settings.get('app')) return;
      await w.put('settings', defaultSettings());
      for (const c of DEFAULT_CATEGORIES) if (!(await db.categories.get(c.id))) await w.put('categories', c);
    });
  }
  await migrateRevision11();
  await migrateRevision12();
}

/**
 * Revision 1.2 settings migration. Non-destructive and idempotent (flagged):
 * - week start becomes Monday unless a week start was explicitly chosen
 *   (user-confirmed Monday–Sunday);
 * - the Grimoire becomes "Quests" only if its name was never customised.
 * No record other than the settings row is touched. Cycles are never changed
 * here: a cycle without a month is assigned one only when the user chooses.
 */
export async function migrateRevision12(): Promise<boolean> {
  const s = await db.settings.get('app');
  if (!s || (s.rev12Migrated && (s.schemaVersion ?? 1) >= SCHEMA_VERSION)) return false;
  return mutate(['settings'], async (w) => {
    const cur = (await db.settings.get('app'))!;
    if (cur.rev12Migrated && (cur.schemaVersion ?? 1) >= SCHEMA_VERSION) return false;
    const moduleNames = { ...cur.moduleNames };
    if (!cur.rev12Migrated && moduleNames.grimoire === LEGACY_GRIMOIRE_NAME) moduleNames.grimoire = 'Quests';
    await w.put('settings', {
      ...cur, moduleNames,
      weekStartsOn: cur.weekStartsOn ?? DEFAULT_WEEK_START,
      rev12Migrated: true,
      schemaVersion: Math.max(cur.schemaVersion ?? 1, SCHEMA_VERSION),
    });
    return true;
  });
}

/**
 * Revision 1.1 data migration. Non-destructive and idempotent:
 * - adds the default Bazaar subcategories ONCE (a settings flag prevents
 *   re-adding defaults the user later deleted); an existing subcategory with the
 *   same name in the same element is reused, never duplicated;
 * - copies each v1.0 achievement into an achievement definition (the original
 *   record is kept). Nothing is placed in a cycle and no points are awarded.
 * Existing rewards keep no subcategory (they are never guessed).
 */
export async function migrateRevision11(): Promise<{ subcategoriesAdded: number; definitionsAdded: number }> {
  const s = await db.settings.get('app');
  if (!s) return { subcategoriesAdded: 0, definitionsAdded: 0 };
  const legacy = await db.achievements.toArray();
  const defs = await db.achievementDefinitions.toArray();
  const missingDefs = legacy.filter((a) => !defs.some((d) => d.legacyAchievementId === a.id));
  if (s.subcategoriesSeeded && (s.schemaVersion ?? 1) >= 2 && !missingDefs.length) return { subcategoriesAdded: 0, definitionsAdded: 0 };
  return mutate(['settings', 'subcategories', 'achievementDefinitions', 'achievements'], async (w) => {
    let subcategoriesAdded = 0;
    let definitionsAdded = 0;
    const cur = (await db.settings.get('app'))!;
    if (!cur.subcategoriesSeeded) {
      const existing = await db.subcategories.toArray();
      for (const el of ELEMENTS) {
        const inEl = existing.filter((x) => x.element === el);
        let order = inEl.reduce((m, x) => Math.max(m, x.order), -1) + 1;
        for (const name of DEFAULT_SUBCATEGORIES[el]) {
          const key = name.trim().toLowerCase();
          if (inEl.some((x) => x.name.trim().toLowerCase() === key)) continue;
          const id = defaultSubcategoryId(el, name);
          if (await db.subcategories.get(id)) continue;
          await w.put('subcategories', { id, element: el, name, order: order++ });
          subcategoriesAdded++;
        }
      }
    }
    for (const a of await db.achievements.toArray()) {
      const id = `def-legacy-${a.id}`;
      if (await db.achievementDefinitions.get(id)) continue;
      await w.put('achievementDefinitions', {
        id, name: a.name, description: a.description, icon: a.icon, logic: 'all', reward: 0, createdAt: a.createdAt,
        criteria: [{ id: 'c1', kind: 'manual', label: a.name }],
        legacyAchievementId: a.id, legacyDate: a.date, legacyProjectId: a.projectId,
      } satisfies T.AchievementDefinition);
      definitionsAdded++;
    }
    if (!cur.subcategoriesSeeded || (cur.schemaVersion ?? 1) < 2) {
      await w.put('settings', { ...cur, subcategoriesSeeded: true, schemaVersion: Math.max(cur.schemaVersion ?? 1, 2) });
    }
    return { subcategoriesAdded, definitionsAdded };
  });
}

export async function loadAll(): Promise<DataSet> {
  const [settings, categories, accounts, funds, reviews, snapshots, incomeSchedules, incomeOccurrences, expenseSchedules,
    expenseOccurrences, allocations, budgetPlans, checklistTemplates, checklistCompletions, goals, goalDependencies, projects,
    projectMilestones, routineEntries, ledger, rewards, reservations, achievements, subcategories, achievementDefinitions,
    achievementCycles, achievementInstances, achievementProgress, habits, habitLogs, achievementCategories] = await Promise.all([
    db.settings.get('app'), db.categories.orderBy('order').toArray(), db.accounts.toArray(), db.funds.toArray(), db.reviews.toArray(),
    db.snapshots.orderBy('effectiveDate').toArray(), db.incomeSchedules.toArray(), db.incomeOccurrences.toArray(),
    db.expenseSchedules.toArray(), db.expenseOccurrences.toArray(), db.allocations.toArray(), db.budgetPlans.orderBy('payday').toArray(),
    db.checklistTemplates.orderBy('order').toArray(), db.checklistCompletions.toArray(), db.goals.toArray(), db.goalDependencies.toArray(),
    db.projects.toArray(), db.projectMilestones.toArray(), db.routineEntries.toArray(), db.ledger.orderBy('date').toArray(),
    db.rewards.toArray(), db.reservations.toArray(), db.achievements.toArray(),
    db.subcategories.orderBy('order').toArray(), db.achievementDefinitions.toArray(), db.achievementCycles.orderBy('sequence').toArray(),
    db.achievementInstances.toArray(), db.achievementProgress.toArray(),
    db.habits.orderBy('order').toArray(), db.habitLogs.orderBy('date').toArray(), db.achievementCategories.orderBy('order').toArray(),
  ]);
  return {
    settings: settings ?? defaultSettings(), categories, accounts: accounts.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name)),
    funds, reviews, snapshots, incomeSchedules, incomeOccurrences, expenseSchedules, expenseOccurrences, allocations, budgetPlans,
    checklistTemplates, checklistCompletions, goals, goalDependencies, projects, projectMilestones, routineEntries, ledger, rewards,
    reservations, achievements, subcategories, achievementDefinitions, achievementCycles, achievementInstances, achievementProgress,
    habits, habitLogs, achievementCategories,
  };
}

export interface Plan {
  today: T.ISODate;
  /** Analyses of active goals. */
  goals: GoalAnalysis[];
  /** Primary paydays spanning all goal windows. */
  paydays: T.ISODate[];
  /** The rolling next-three-paycheck allocation forecast. */
  paychecks: PaycheckRow[];
  input: PaycheckInput;
}

/** Paydays spanning all goal windows (for contribution and milestone maths). */
export function goalPaydays(d: Pick<DataSet, 'incomeSchedules' | 'incomeOccurrences' | 'goals'>, today: T.ISODate): T.ISODate[] {
  const ov = new Map(d.incomeOccurrences.map((o) => [o.id, o]));
  const starts = d.goals.map((g) => g.startDate);
  const ends = d.goals.map((g) => g.targetDate).filter((x): x is string => !!x);
  const from = [today, ...starts].sort()[0];
  const to = [addDays(today, 400), ...ends].sort().pop()!;
  return paydaysBetween(d.incomeSchedules, ov, addDays(from, -1), to);
}

export function analyseGoals(d: DataSet, today: T.ISODate, paydays = goalPaydays(d, today), which: (g: T.FinancialGoal) => boolean = (g) => g.status === 'active'): GoalAnalysis[] {
  const ctx = { today, accounts: d.accounts, funds: d.funds, deps: d.goalDependencies, goals: d.goals, paydays };
  return d.goals.filter(which).map((g) => analyseGoal(g, ctx));
}

/** Builds the plan: goal analyses → planned goal contributions → paycheck allocations. */
export function buildPlan(d: DataSet, today: T.ISODate): Plan {
  const paydays = goalPaydays(d, today);
  const goals = analyseGoals(d, today, paydays);
  const input: PaycheckInput = {
    today, incomeSchedules: d.incomeSchedules, incomeOverrides: d.incomeOccurrences, goals, allocations: d.allocations,
  };
  return { today, goals, paydays, paychecks: paycheckPlan(input), input };
}
