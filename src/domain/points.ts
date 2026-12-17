import type { Cents, EffortLevel, PointLedgerEvent, Reward, RewardReservation } from './types';

/**
 * THE GRIMOIRE / BAZAAR point economy.
 *
 * The ledger is authoritative:
 *   earned    = Σ awards + Σ corrections (signed)
 *   reserved  = Σ reservations − Σ releases − Σ consumptions
 *   spent     = Σ consumptions
 *   available = earned − spent − reserved
 * Consumption converts a reservation into spending, so points are never deducted twice.
 */

const AWARD_TYPES = new Set(['routine_award', 'milestone_award', 'threshold_award', 'project_bonus']);
/** Revision 1.1 awards: count toward earned/available points but never toward achievement point targets. */
const ACHIEVEMENT_AWARD_TYPES = new Set(['achievement_award', 'cycle_bonus']);
/** Ordinary earning events — the only ones that count toward an achievement's point target. */
export const POINT_TARGET_TYPES: ReadonlySet<string> = AWARD_TYPES;

export interface PointBalances {
  earned: number;
  reserved: number;
  spent: number;
  available: number;
  negative: boolean;
}

export function pointBalances(events: PointLedgerEvent[]): PointBalances {
  let earned = 0, reserved = 0, spent = 0;
  for (const e of events) {
    if (AWARD_TYPES.has(e.type) || ACHIEVEMENT_AWARD_TYPES.has(e.type)) earned += e.points;
    else if (e.type === 'correction') earned += e.points;
    else if (e.type === 'reward_reservation') reserved += e.points;
    else if (e.type === 'reservation_release') reserved -= e.points;
    else if (e.type === 'reward_consumption') { reserved -= e.points; spent += e.points; }
  }
  const available = earned - spent - reserved;
  return { earned, reserved, spent, available, negative: available < 0 };
}

/** Point cost = ceil(price × points-per-dollar), using integer math (rate in thousandths). */
export function rewardPointCost(priceCents: Cents, pointsPerDollarMilli: number): number {
  if (priceCents <= 0) return 0;
  return Math.ceil((priceCents * pointsPerDollarMilli) / 100_000);
}

export type RewardState = 'locked' | 'unlocked' | 'budgeted' | 'purchased';

export function rewardState(reward: Reward, reservations: RewardReservation[], available: number, cost: number): RewardState {
  if (reward.retired) return 'purchased';
  if (reservations.some((r) => r.rewardId === reward.id && r.status === 'active')) return 'budgeted';
  return available >= cost ? 'unlocked' : 'locked';
}

export function suggestPoints(effortKey: string | undefined, scale: EffortLevel[]): number {
  return scale.find((e) => e.key === effortKey)?.points ?? 0;
}

/** Split a total across n parts as whole points, remainder to the last part. */
export function splitPoints(total: number, n: number): number[] {
  if (n <= 0) return [];
  const each = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? total - each * (n - 1) : each));
}

export const DEFAULT_THRESHOLDS = [25, 50, 75, 100];

export function projectPointsEarned(events: PointLedgerEvent[], projectId: string): number {
  return events
    .filter((e) => e.projectId === projectId && (AWARD_TYPES.has(e.type) || e.type === 'correction'))
    .reduce((s, e) => s + e.points, 0);
}
