import { db } from '../db/db';
import { mutate } from '../db/repo';
import { DEFAULT_CATEGORIES, defaultSettings } from './defaults';
import { computeForecast, type ForecastInput, type ForecastResult } from '../domain/forecast';
import { analyseGoal, contributionSpecs, type GoalAnalysis } from '../domain/goals';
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
}

/** Creates settings and built-in categories on first run. Idempotent. */
export async function ensureInitialised(): Promise<void> {
  const s = await db.settings.get('app');
  if (s) return;
  await mutate(['settings', 'categories'], async (w) => {
    if (await db.settings.get('app')) return;
    await w.put('settings', defaultSettings());
    for (const c of DEFAULT_CATEGORIES) if (!(await db.categories.get(c.id))) await w.put('categories', c);
  });
}

export async function loadAll(): Promise<DataSet> {
  const [settings, categories, accounts, funds, reviews, snapshots, incomeSchedules, incomeOccurrences, expenseSchedules,
    expenseOccurrences, allocations, budgetPlans, checklistTemplates, checklistCompletions, goals, goalDependencies, projects,
    projectMilestones, routineEntries, ledger, rewards, reservations, achievements] = await Promise.all([
    db.settings.get('app'), db.categories.orderBy('order').toArray(), db.accounts.toArray(), db.funds.toArray(), db.reviews.toArray(),
    db.snapshots.orderBy('effectiveDate').toArray(), db.incomeSchedules.toArray(), db.incomeOccurrences.toArray(),
    db.expenseSchedules.toArray(), db.expenseOccurrences.toArray(), db.allocations.toArray(), db.budgetPlans.orderBy('payday').toArray(),
    db.checklistTemplates.orderBy('order').toArray(), db.checklistCompletions.toArray(), db.goals.toArray(), db.goalDependencies.toArray(),
    db.projects.toArray(), db.projectMilestones.toArray(), db.routineEntries.toArray(), db.ledger.orderBy('date').toArray(),
    db.rewards.toArray(), db.reservations.toArray(), db.achievements.toArray(),
  ]);
  return {
    settings: settings ?? defaultSettings(), categories, accounts: accounts.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name)),
    funds, reviews, snapshots, incomeSchedules, incomeOccurrences, expenseSchedules, expenseOccurrences, allocations, budgetPlans,
    checklistTemplates, checklistCompletions, goals, goalDependencies, projects, projectMilestones, routineEntries, ledger, rewards,
    reservations, achievements,
  };
}

export interface Plan {
  input: ForecastInput;
  forecast: ForecastResult;
  goals: GoalAnalysis[];
  paydays: T.ISODate[];
}

/** Paydays spanning all goal windows (for contribution and milestone maths). */
export function goalPaydays(d: Pick<DataSet, 'incomeSchedules' | 'incomeOccurrences' | 'goals'>, today: T.ISODate): T.ISODate[] {
  const ov = new Map(d.incomeOccurrences.map((o) => [o.id, o]));
  const starts = d.goals.map((g) => g.startDate);
  const ends = d.goals.map((g) => g.targetDate);
  const from = [today, ...starts].sort()[0];
  const to = [addDays(today, 400), ...ends].sort().pop()!;
  return paydaysBetween(d.incomeSchedules, ov, addDays(from, -1), to);
}

/**
 * Builds the complete plan: goal analyses → goal contributions → forecast.
 * Goals flagged at risk by the forecast are re-analysed so their status shows it.
 */
export function buildPlan(d: DataSet, today: T.ISODate, transform?: (i: ForecastInput) => ForecastInput): Plan {
  const paydays = goalPaydays(d, today);
  const ctx = { today, accounts: d.accounts, funds: d.funds, deps: d.goalDependencies, goals: d.goals, paydays };
  let goals = d.goals.filter((g) => g.status === 'active').map((g) => analyseGoal(g, ctx));
  let input: ForecastInput = {
    today,
    accounts: d.accounts,
    funds: d.funds,
    incomeSchedules: d.incomeSchedules,
    incomeOverrides: d.incomeOccurrences,
    expenseSchedules: d.expenseSchedules,
    expenseOverrides: d.expenseOccurrences,
    allocations: d.allocations,
    goalContributions: contributionSpecs(goals, d.accounts),
    cashCushion: d.settings.cashCushion,
  };
  if (transform) input = transform(input);
  const forecast = computeForecast(input);
  if (forecast.goalsAtRisk.length) {
    goals = d.goals.filter((g) => g.status === 'active').map((g) => analyseGoal(g, { ...ctx, atRisk: forecast.goalsAtRisk }));
  }
  return { input, forecast, goals, paydays };
}
