/**
 * Aurum logical data model.
 *
 * Conventions
 * - All money is stored as integer minor units (cents) in `Cents` fields.
 * - All calendar dates are ISO local dates `YYYY-MM-DD` (no time zone), so the
 *   user's intended calendar day never shifts with time zones or DST.
 * - Interest rates are stored in basis points (1% = 100 bps) as integers.
 * - Relationships use stable string identifiers, never names.
 * - Derived values (progress, balances of points, forecasts) are calculated from
 *   these authoritative records and never stored as independent values, except
 *   inside deliberately frozen historical records (snapshots, completed budgets).
 */

export type ID = string;
export type ISODate = string;
export type Cents = number;

export type Element = 'fire' | 'water' | 'air' | 'earth';

export interface Category {
  id: ID;
  name: string;
  element?: Element;
  color: string;
  symbol: string;
  builtIn: boolean;
  order: number;
}

export type AccountType = 'checking' | 'savings' | 'credit_card' | 'bnpl' | 'personal_loan' | 'car_loan';
export const DEBT_TYPES: AccountType[] = ['credit_card', 'bnpl', 'personal_loan', 'car_loan'];
export const isDebtType = (t: AccountType) => DEBT_TYPES.includes(t);

export type PaymentFrequency = 'monthly' | 'biweekly' | 'weekly';
export type InterestMethod = 'daily_compound' | 'monthly' | 'simple_daily' | 'none';

export interface FinancialAccount {
  id: ID;
  name: string;
  type: AccountType;
  /**
   * Asset accounts: amount held. Debt accounts: amount owed (positive).
   * A negative debt balance is a credit balance owed to the user.
   */
  balance: Cents;
  balanceDate: ISODate;
  active: boolean;
  notes?: string;
  /** Whether the account's balance is operating cash for forecasting. Default: checking yes, savings no. */
  includeInCashPool?: boolean;
  createdAt: string;
  order?: number;

  // Debt fields (only applicable to debt types)
  aprBps?: number;
  minimumPayment?: Cents;
  paymentFrequency?: PaymentFrequency;
  /** Next (or a known) payment due date; recurring dates are generated from it. */
  nextPaymentDate?: ISODate;
  promoAprBps?: number;
  promoExpires?: ISODate;
  /** 'standard': ordinary promotional APR. 'deferred': deferred-interest promotion. */
  promoType?: 'standard' | 'deferred';
  /** Deferred-interest promotions: start date and interest already accrued, if known from statements. */
  promoStartDate?: ISODate;
  deferredAccruedInterest?: Cents;
  rateType?: 'fixed' | 'variable';
  remainingInstalments?: number;
  repaymentPriority?: number;
  interestMethod?: InterestMethod;
  creditLimit?: Cents;
  purchaseUse?: 'repayment_only' | 'planned_purchases';
}

export interface SavingsFund {
  id: ID;
  accountId: ID;
  name: string;
  balance: Cents;
  isEmergency: boolean;
  active: boolean;
  notes?: string;
  order?: number;
}

export interface FinancialReview {
  id: ID;
  status: 'in_progress' | 'finalised';
  startedAt: string;
  effectiveDate: ISODate;
  confirmedAccountIds: ID[];
  reviewedFunds: boolean;
  finalisedAt?: string;
  snapshotId?: ID;
  notes?: string;
}

export interface SnapshotMetrics {
  cash: Cents;
  savings: Cents;
  totalAssets: Cents;
  totalDebt: Cents;
  netWorth: Cents;
  availableSpending: Cents | null;
  emergencyFund: Cents;
  emergencyCoverageMonths: number | null;
  debtToIncome: number | null;
  plannedMonthlyCashFlow: Cents | null;
}

export interface BalanceSnapshot {
  id: ID;
  reviewId: ID;
  effectiveDate: ISODate;
  createdAt: string;
  accounts: { accountId: ID; name: string; type: AccountType; balance: Cents; active: boolean }[];
  funds: { fundId: ID; name: string; accountId: ID; balance: Cents; isEmergency: boolean }[];
  metrics: SnapshotMetrics;
}

export type IncomeKind = 'salary' | 'bonus' | 'other';
export type IncomeFrequency = 'biweekly' | 'once' | 'monthly';

export interface IncomeSchedule {
  id: ID;
  name: string;
  kind: IncomeKind;
  /** The primary salary defines the paycheck periods. Exactly one may be primary. */
  isPrimary: boolean;
  frequency: IncomeFrequency;
  anchorDate: ISODate;
  endDate?: ISODate;
  netAmount: Cents;
  /** Gross per occurrence, used only for analytical metrics (debt-to-income). */
  grossAmount?: Cents;
  active: boolean;
  notes?: string;
}

export type OccurrenceStatus = 'planned' | 'pending' | 'skipped';

/** Per-occurrence override for an income schedule (manual amount or payday adjustment). */
export interface IncomeOccurrence {
  id: ID; // `${scheduleId}:${scheduledDate}` — deterministic, prevents duplicates
  scheduleId: ID;
  scheduledDate: ISODate;
  actualDate?: ISODate;
  amount?: Cents;
  /** 'pending' = dated on/before the balance date but NOT yet reflected in balances. */
  status: OccurrenceStatus;
  note?: string;
}

export type ExpenseKind =
  | 'fixed_bill'
  | 'variable_bill'
  | 'debt_extra'
  | 'groceries'
  | 'household'
  | 'subscription'
  | 'savings_contribution'
  | 'irregular'
  | 'one_time'
  | 'annual_bill'
  | 'quarterly_bill';

export type ExpenseFrequency =
  | 'once'
  | 'weekly'
  | 'biweekly'
  | 'per_paycheck'
  | 'monthly'
  | 'quarterly'
  | 'semiannual'
  | 'annual';

export interface ExpenseSchedule {
  id: ID;
  name: string;
  kind: ExpenseKind;
  frequency: ExpenseFrequency;
  anchorDate: ISODate;
  endDate?: ISODate;
  /** Fixed amount, or the planning estimate for a variable expense. */
  amount?: Cents;
  isVariable: boolean;
  essential: boolean;
  active: boolean;
  /** Internal transfer to savings (does not reduce total assets). */
  toAccountId?: ID;
  toFundId?: ID;
  /** Additional debt payment target (reduces cash and debt). */
  debtAccountId?: ID;
  categoryId?: ID;
  notes?: string;
}

/** Per-occurrence override for an expense (entered variable amount, reassignment, skip). */
export interface ExpenseOccurrence {
  id: ID; // `${scheduleId}:${dueDate}`; debt minimums use scheduleId `debt:${accountId}`
  scheduleId: ID;
  dueDate: ISODate;
  amount?: Cents;
  fundingPayday?: ISODate;
  paymentDate?: ISODate;
  status: OccurrenceStatus;
  note?: string;
}

export type AllocationKind = 'reward' | 'savings_transfer' | 'debt_payment' | 'other';
export type CardRepayment = 'next_due' | 'instalments' | 'immediate';

export interface BudgetAllocation {
  id: ID;
  kind: AllocationKind;
  name: string;
  /** Paycheck (payday date) funding this allocation. */
  fundingPayday: ISODate;
  /** Date of the purchase / cash movement. */
  date: ISODate;
  amount: Cents;
  fundingSource: 'cash' | 'credit_card';
  creditAccountId?: ID;
  cardRepayment?: CardRepayment;
  instalmentCount?: number;
  toAccountId?: ID;
  toFundId?: ID;
  debtAccountId?: ID;
  rewardId?: ID;
  reservationId?: ID;
  status: 'planned' | 'completed' | 'cancelled';
  completedDate?: ISODate;
  createdAt: string;
  note?: string;
}

export interface BudgetPlanLine {
  label: string;
  group: string;
  amount: Cents;
  date: ISODate;
  estimated: boolean;
}

/** A frozen, completed paycheck plan. Never rewritten by later schedule changes. */
export interface BudgetPlan {
  id: ID; // `plan:${payday}`
  payday: ISODate;
  status: 'completed';
  finalisedAt: string;
  openingCash: Cents;
  income: Cents;
  outflows: Cents;
  closingCash: Cents;
  lines: BudgetPlanLine[];
  /**
   * Absent on plans frozen before Revision 1.1 (original cash-flow model; shown
   * exactly as recorded). 'unallocated' = the simplified Revision 1.1 model.
   */
  model?: 'unallocated';
  scheduledIncome?: Cents;
  additionalIncome?: Cents;
  goalTotal?: Cents;
  rewardTotal?: Cents;
  unallocated?: Cents;
  note?: string;
}

export interface ChecklistTemplate {
  id: ID;
  text: string;
  order: number;
  active: boolean;
}

export interface ChecklistCompletion {
  id: ID; // `${reviewId}:${templateId}`
  reviewId: ID;
  templateId: ID;
  done: boolean;
}

export type GoalType = 'debt_payoff' | 'savings' | 'emergency_fund' | 'large_purchase' | 'annual_fund' | 'custom';

export type GoalLink =
  | { kind: 'fund'; fundId: ID }
  | { kind: 'account'; accountId: ID }
  | { kind: 'custom'; sources: { kind: 'account' | 'fund'; id: ID; sign: 1 | -1 }[]; mode: 'balance' | 'reduction' }
  | { kind: 'none' };

export interface FinancialGoal {
  id: ID;
  name: string;
  type: GoalType;
  /**
   * Savings-type goals: the target balance of the linked fund/account.
   * Debt payoff: the amount of reduction wanted (startingAmount − targetDebt).
   * Custom 'reduction' mode: the reduction wanted.
   */
  targetAmount: Cents;
  /** Progress measure at the goal's start (savings balance or starting debt). */
  startingAmount: Cents;
  startDate: ISODate;
  /** Optional since Revision 1.1. Without one, no contribution is calculated (a planned amount may still be set). */
  targetDate?: ISODate;
  period: 'quarterly' | 'annual';
  priority: number;
  mandatory: boolean;
  link: GoalLink;
  contributionOverride?: Cents;
  /** Progress entered by hand for goals that are Not Linked (Revision 1.1). */
  manualProgress?: Cents;
  status: 'active' | 'completed' | 'cancelled';
  completedDate?: ISODate;
  /** Exact time of completion (Revision 1.1; absent on older records). */
  completedAt?: string;
  createdAt: string;
  notes?: string;
}

export interface GoalDependency {
  id: ID;
  goalId: ID;
  dependsOnGoalId: ID;
}

/** Derived (not stored) quarterly milestone of a goal. */
export interface GoalMilestone {
  goalId: ID;
  label: string;
  quarterEnd: ISODate;
  plannedCumulative: Cents;
}

export type ProjectStatus = 'not_started' | 'active' | 'on_hold' | 'completed';

export interface Project {
  id: ID;
  name: string;
  categoryId?: ID;
  description?: string;
  deadline?: ISODate;
  method: 'milestone' | 'percentage';
  effortKey?: string;
  suggestedPoints: number;
  pointValue: number;
  completionBonus: number;
  progressPercent: number;
  status: ProjectStatus;
  completedDate?: ISODate;
  /** Exact time of completion (Revision 1.1; absent on older records). */
  completedAt?: string;
  createdAt: string;
}

export interface ProjectMilestone {
  id: ID;
  projectId: ID;
  name: string;
  kind: 'milestone' | 'threshold';
  thresholdPercent?: number;
  points: number;
  order: number;
  completed: boolean;
  completedDate?: ISODate;
  /** Exact time of completion (Revision 1.1; absent on older records). */
  completedAt?: string;
}

export interface RoutinePointEntry {
  id: ID;
  date: ISODate;
  endDate?: ISODate;
  points: number;
  note?: string;
  createdAt: string;
}

export type LedgerEventType =
  | 'routine_award'
  | 'milestone_award'
  | 'threshold_award'
  | 'project_bonus'
  | 'correction'
  | 'reward_reservation'
  | 'reservation_release'
  | 'reward_consumption'
  /** Revision 1.1: Individual Achievement Award (dedupeKey `achievement:<instanceId>`). */
  | 'achievement_award'
  /** Revision 1.1: Achievement Cycle Completion Bonus (dedupeKey `cycle-bonus:<cycleId>`). */
  | 'cycle_bonus';

export interface PointLedgerEvent {
  id: ID;
  date: ISODate;
  createdAt: string;
  type: LedgerEventType;
  /**
   * Awards: positive points. Corrections: signed points.
   * Reservation / release / consumption: positive magnitude of the movement.
   */
  points: number;
  projectId?: ID;
  milestoneId?: ID;
  routineEntryId?: ID;
  rewardId?: ID;
  reservationId?: ID;
  allocationId?: ID;
  correctsEventId?: ID;
  achievementInstanceId?: ID;
  cycleId?: ID;
  /** Unique key that makes one-time awards idempotent (e.g. `milestone:<id>`). */
  dedupeKey?: string;
  note?: string;
}

export interface Reward {
  id: ID;
  name: string;
  price: Cents;
  link?: string;
  imageId?: ID;
  imageUrl?: string;
  categoryId?: ID;
  /** Optional Bazaar subcategory (Revision 1.1); must belong to the reward's element. */
  subcategoryId?: ID;
  repeatable: boolean;
  /** One-time rewards are retired (hidden from the shop) once purchased. */
  retired: boolean;
  createdAt: string;
  notes?: string;
}

export interface RewardReservation {
  id: ID;
  rewardId: ID;
  allocationId: ID;
  points: number;
  cashAmount: Cents;
  status: 'active' | 'consumed' | 'released';
  createdAt: string;
  resolvedAt?: string;
}

/** v1.0 achievement record. Preserved; migrated to an AchievementDefinition in Revision 1.1. */
export interface Achievement {
  id: ID;
  name: string;
  description?: string;
  icon?: string;
  date?: ISODate;
  projectId?: ID;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Revision 1.1: Bazaar subcategories
// ---------------------------------------------------------------------------

export interface Subcategory {
  id: ID;
  element: Element;
  name: string;
  order: number;
}

// ---------------------------------------------------------------------------
// Revision 1.1: achievements and cycles
// ---------------------------------------------------------------------------

export type CriterionKind = 'projects' | 'milestones' | 'points' | 'goals' | 'manual' | 'habits';

/** Revision 1.2 habit-linked measures (evidence only from logs dated in the cycle's month). */
export type HabitMeasure = 'sessions' | 'dates' | 'consecutive' | 'weekly' | 'quantity';
/** With several linked habits: each habit must reach the target, or their activity is combined. */
export type HabitCombine = 'each' | 'combined';

export interface AchievementCriterion {
  /** Stable within its definition (and copied into instance snapshots). */
  id: ID;
  kind: CriterionKind;
  projectIds?: ID[];
  milestoneIds?: ID[];
  /** Points to earn after the instance is activated (ordinary earning events only). */
  points?: number;
  goalIds?: ID[];
  /** Manual criterion: what the user confirms. */
  label?: string;
  // Habit criterion (Revision 1.2)
  habitIds?: ID[];
  measure?: HabitMeasure;
  /** Sessions, dates, consecutive days, qualifying weeks (weekly) or total amount (quantity). */
  target?: number;
  /** Weekly: minimum sessions in a week for that week to qualify. */
  perWeek?: number;
  /** Quantity: unit of the linked numeric habits (must match). */
  unit?: string;
  combine?: HabitCombine;
}

export type CriteriaLogic = 'all' | 'any';

export interface AchievementDefinition {
  id: ID;
  name: string;
  description?: string;
  /** Uploaded badge (PNG/JPEG/WebP) in `images`. */
  imageId?: ID;
  /** Placeholder symbol when there is no badge image (e.g. a migrated v1.0 emoji). */
  icon?: string;
  criteria: AchievementCriterion[];
  logic: CriteriaLogic;
  /** Individual reward points (0 = none). */
  reward: number;
  createdAt: string;
  /** Set when migrated from a v1.0 Achievement. */
  legacyAchievementId?: ID;
  legacyDate?: ISODate;
  legacyProjectId?: ID;
  archived?: boolean;
  // Library organisation (Revision 1.2). Absent element / type = unclassified.
  element?: Element;
  /** Achievement subcategory (separate from Bazaar subcategories). */
  categoryId?: ID;
  /** recurring | special | one_time. Absent = unclassified (reusable, like recurring). */
  kind?: AchievementKind;
  favorite?: boolean;
  /** Last time it was placed in a cycle. */
  lastUsedAt?: string;
}

export type AchievementKind = 'recurring' | 'special' | 'one_time';

/** User-made subcategory inside an element's achievement collection. */
export interface AchievementCategory {
  id: ID;
  element: Element;
  name: string;
  order: number;
}

export type CycleStatus = 'draft' | 'active' | 'completed' | 'reset' | 'incomplete';

export interface AchievementCycle {
  id: ID;
  name?: string;
  sequence: number;
  status: CycleStatus;
  /** Bonus for this cycle, fixed when the cycle is created (never changed retroactively). */
  bonus: number;
  createdAt: string;
  activatedAt?: string;
  completedAt?: string;
  resetAt?: string;
  /** Ledger event of the completion bonus. */
  bonusEventId?: ID;
  /** The completion celebration was shown. */
  celebrated?: boolean;
  /** Revision 1.2: assigned local calendar month 'YYYY-MM'. Absent for older cycles. */
  month?: string;
  /** Closed as incomplete at the end of its month. */
  closedAt?: string;
  /** Cycle bonus reversed by an explicit correction. */
  bonusReversalEventId?: ID;
}

export type InstanceStatus = 'pending' | 'earned' | 'replaced' | 'void';
export type PriorCompletionMode = 'count_prior' | 'require_new';

/** Immutable copy of a definition taken when the instance is created. */
export interface AchievementSnapshot {
  name: string;
  description?: string;
  imageId?: ID;
  icon?: string;
  criteria: AchievementCriterion[];
  logic: CriteriaLogic;
  reward: number;
}

export interface AchievementInstance {
  id: ID;
  cycleId: ID;
  definitionId: ID;
  /** 0–9 */
  slot: number;
  status: InstanceStatus;
  snapshot: AchievementSnapshot;
  /** Point-target baseline: earning events recorded after this time count. Set on activation. */
  activatedAt?: string;
  /** Per criterion id: whether records already completed at activation count. Default count_prior. */
  reuse?: Record<string, PriorCompletionMode>;
  earnedAt?: string;
  awardEventId?: ID;
  /** Earned, but the reward had already been paid for this definition this month (reset / replacement). */
  alreadyPaid?: boolean;
  /** Award state after explicit review: reversed by a correction, or reinstated later. */
  awardState?: 'paid' | 'reversed' | 'reinstated';
  reversalEventIds?: ID[];
  reinstatementEventIds?: ID[];
  /** The user reviewed a discrepancy and chose to keep the award (until evidence changes again). */
  reviewKeptAt?: string;
  replacedAt?: string;
  replacedById?: ID;
  createdAt: string;
}

/** Manual confirmation of one criterion of one instance (deterministic id `${instanceId}:${criterionId}`). */
export interface AchievementCriterionProgress {
  id: ID;
  instanceId: ID;
  criterionId: ID;
  confirmedAt: string;
}

/** Product images are stored as compressed data URLs so they back up and synchronise with the record. */
export interface StoredImage {
  id: ID;
  dataUrl: string;
  mime: string;
  createdAt: string;
}

export interface BackupMetadata {
  id: ID;
  createdAt: string;
  kind: 'auto' | 'manual_export' | 'pre_restore' | 'pre_sync' | 'pre_migration';
  reason: string;
  sizeBytes: number;
}

export interface RecoveryData {
  id: ID; // same id as BackupMetadata
  json: string;
}

export interface EffortLevel {
  key: string;
  label: string;
  points: number;
}

export interface ThemeSettings {
  preset: string;
  mode: 'dark' | 'light';
  background: string;
  surface: string;
  accent: string;
  elementColors: Record<Element, string>;
}

export interface ApplicationSettings {
  id: 'app';
  schemaVersion: number;
  appName: string;
  moduleNames: { treasury: string; oracle: string; destiny: string; grimoire: string; bazaar: string };
  theme: ThemeSettings;
  currency: string;
  locale: string;
  /** Points per $1 in thousandths (1000 = 1 point per dollar). */
  pointsPerDollarMilli: number;
  effortScale: EffortLevel[];
  /** Retired in Revision 1.1 (kept for data preservation; not used). */
  cashCushion: Cents;
  /** Retired in Revision 1.1 (kept for data preservation; not used). */
  debtStrategy: 'avalanche' | 'snowball' | 'custom';
  extraDebtMonthly: Cents;
  includeDebtMinimumsInEssential: boolean;
  recoveryRetention: number;
  setupComplete: boolean;
  setupStep: number;
  lastQuarterAcknowledged?: string;
  activeReviewId?: ID;
  createdAt: string;
  // Revision 1.1 (optional so earlier records stay valid; defaults apply when absent)
  /** First day of the Destiny weekly view: 0 = Sunday … 6 = Saturday. Default 0. */
  weekStartsOn?: number;
  /** Bonus for completing a ten-achievement cycle, copied into each new cycle. Default 100. */
  defaultCycleBonus?: number;
  /** Set once the default Bazaar subcategories were added, so deleted defaults are never re-added. */
  subcategoriesSeeded?: boolean;
  /** Revision 1.2 settings migration applied (week start, Quests name). */
  rev12Migrated?: boolean;
}

// ---------------------------------------------------------------------------
// Habit Tracker (Revision 1.2). Habits supply achievement evidence only; they
// never award points by themselves.
// ---------------------------------------------------------------------------

export type HabitMode = 'checkbox' | 'numeric';
export type HabitScheduleKind = 'daily' | 'weekdays' | 'weekly' | 'monthly';

export interface Habit {
  id: ID;
  name: string;
  description?: string;
  element?: Element;
  icon?: string;
  mode: HabitMode;
  /** Numeric habits: e.g. "minutes", "sessions", "pages". */
  unit?: string;
  /** Numeric habits: amount in a day for that date to count as completed (default: any positive amount). */
  dailyThreshold?: number;
  schedule: HabitScheduleKind;
  /** 'weekdays': 0 = Sunday … 6 = Saturday. */
  weekdays?: number[];
  /** 'weekly' / 'monthly': sessions per week / month. */
  target?: number;
  startDate?: ISODate;
  endDate?: ISODate;
  status: 'active' | 'paused' | 'archived';
  order: number;
  createdAt: string;
}

/**
 * One log entry. Checkbox habits have at most one per date (deterministic id
 * `${habitId}:${date}`), so repeated taps never add a second completion.
 * Numeric habits may have several entries (sessions) per date.
 */
export interface HabitLog {
  id: ID;
  habitId: ID;
  /** Local calendar date of the activity. */
  date: ISODate;
  /** Checkbox: 1. Numeric: the amount (> 0). */
  value: number;
  note?: string;
  createdAt: string;
}
