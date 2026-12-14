import { db } from '../db/db';
import { mutate, nowIso, uid, ValidationError } from '../db/repo';
import { evaluatePurchase, type PurchaseSpec } from '../domain/forecast';
import { pointBalances, rewardPointCost } from '../domain/points';
import { buildPlan, loadAll } from './data';
import { scheduleRecovery } from './recovery';
import { isProvisional } from '../sync/status';
import type * as T from '../domain/types';

/**
 * THE BAZAAR services.
 *
 * allocateReward is atomic: the point reservation, the budget allocation and
 * the ledger reservation event are written in one IndexedDB transaction (and
 * pushed to the sync server as one group that is validated together).
 */

const FORECAST_TABLES = [
  'settings', 'accounts', 'funds', 'incomeSchedules', 'incomeOccurrences', 'expenseSchedules', 'expenseOccurrences',
  'allocations', 'goals', 'goalDependencies', 'ledger', 'rewards', 'reservations', 'categories', 'reviews', 'snapshots',
  'budgetPlans', 'checklistTemplates', 'checklistCompletions', 'projects', 'projectMilestones', 'routineEntries', 'achievements',
] as const;

export async function saveReward(r: T.Reward) {
  if (!r.name.trim()) throw new ValidationError('Reward name is required.');
  if (!Number.isInteger(r.price) || r.price <= 0) throw new ValidationError('Enter the estimated price.');
  if (r.link && !/^https?:\/\//i.test(r.link)) throw new ValidationError('Product link must start with http:// or https://');
  await mutate(['rewards'], (w) => w.put('rewards', r));
}

export async function deleteReward(id: string) {
  const res = await db.reservations.where('rewardId').equals(id).toArray();
  if (res.some((r) => r.status === 'active')) throw new ValidationError('Cancel the active allocation first.');
  await mutate(['rewards', 'images'], async (w) => {
    const r = await db.rewards.get(id);
    if (!r) return;
    if (res.length) await w.put('rewards', { ...r, retired: true }); // keep for ledger integrity
    else {
      if (r.imageId) await w.delete('images', r.imageId);
      await w.delete('rewards', id);
    }
  });
}

export interface AllocationRequest {
  rewardId: string;
  fundingPayday: T.ISODate;
  date?: T.ISODate;
  fundingSource: 'cash' | 'credit_card';
  creditAccountId?: string;
  cardRepayment?: T.CardRepayment;
  instalmentCount?: number;
}

export async function allocateReward(req: AllocationRequest, today: T.ISODate) {
  const result = await mutate([...FORECAST_TABLES], async (w) => {
    const data = await loadAll();
    const reward = data.rewards.find((r) => r.id === req.rewardId);
    if (!reward || reward.retired) throw new ValidationError('Reward is not available.');
    if (data.reservations.some((r) => r.rewardId === reward.id && r.status === 'active')) {
      throw new ValidationError('This reward is already budgeted. Confirm or cancel that allocation first.');
    }
    const balances = pointBalances(data.ledger);
    if (balances.negative) throw new ValidationError('Your point balance is negative. Resolve it with a correction before redeeming.');
    const cost = rewardPointCost(reward.price, data.settings.pointsPerDollarMilli);
    if (balances.available < cost) throw new ValidationError(`Requires ${cost} points; ${balances.available} available.`);
    const plan = buildPlan(data, today);
    const spec: PurchaseSpec = { name: reward.name, amount: reward.price, ...req, date: req.date ?? req.fundingPayday };
    const ev = evaluatePurchase(plan.input, spec);
    if (!ev.affordable) throw new ValidationError(`Not financially affordable: ${ev.reasons.join(' ')}`);

    const allocationId = uid();
    const reservationId = uid();
    const allocation: T.BudgetAllocation = {
      id: allocationId, kind: 'reward', name: `Reward: ${reward.name}`, fundingPayday: req.fundingPayday, date: spec.date!,
      amount: reward.price, fundingSource: req.fundingSource, creditAccountId: req.creditAccountId, cardRepayment: req.cardRepayment,
      instalmentCount: req.instalmentCount, rewardId: reward.id, reservationId, status: 'planned', createdAt: nowIso(),
    };
    const reservation: T.RewardReservation = {
      id: reservationId, rewardId: reward.id, allocationId, points: cost, cashAmount: reward.price, status: 'active', createdAt: nowIso(),
    };
    await w.add('allocations', allocation);
    await w.add('reservations', reservation);
    await w.add('ledger', {
      id: uid(), date: today, createdAt: nowIso(), type: 'reward_reservation', points: cost, rewardId: reward.id,
      reservationId, allocationId, dedupeKey: `reserve:${reservationId}`, note: reward.name,
    } satisfies T.PointLedgerEvent);
    return { allocation, reservation };
  });
  scheduleRecovery('Reward allocated');
  return result;
}

export async function confirmPurchase(allocationId: string, date: T.ISODate) {
  const al = await db.allocations.get(allocationId);
  if (!al?.reservationId) throw new ValidationError('Allocation not found.');
  if (await isProvisional('reservations', al.reservationId)) {
    throw new ValidationError('This allocation is still provisional: it must be validated by the shared database (sync) before the purchase can be confirmed.');
  }
  await mutate(['allocations', 'reservations', 'ledger', 'rewards'], async (w) => {
    const a = await db.allocations.get(allocationId);
    const res = await db.reservations.get(a!.reservationId!);
    if (!a || !res) throw new ValidationError('Allocation not found.');
    if (res.status !== 'active' || a.status !== 'planned') throw new ValidationError('This purchase was already confirmed or cancelled.');
    // Convert the reservation into spending — the points were already removed from "available".
    await w.put('reservations', { ...res, status: 'consumed', resolvedAt: nowIso() });
    await w.add('ledger', {
      id: uid(), date, createdAt: nowIso(), type: 'reward_consumption', points: res.points, rewardId: res.rewardId,
      reservationId: res.id, allocationId: a.id, dedupeKey: `consume:${res.id}`,
    } satisfies T.PointLedgerEvent);
    await w.put('allocations', { ...a, status: 'completed', completedDate: date });
    const reward = await db.rewards.get(res.rewardId);
    if (reward && !reward.repeatable) await w.put('rewards', { ...reward, retired: true });
  });
  scheduleRecovery('Reward purchase confirmed');
}

export async function cancelAllocation(allocationId: string, date: T.ISODate) {
  await mutate(['allocations', 'reservations', 'ledger'], async (w) => {
    const a = await db.allocations.get(allocationId);
    const res = a?.reservationId ? await db.reservations.get(a.reservationId) : undefined;
    if (!a || !res) throw new ValidationError('Allocation not found.');
    if (res.status !== 'active' || a.status !== 'planned') throw new ValidationError('Only planned allocations can be cancelled.');
    await w.put('reservations', { ...res, status: 'released', resolvedAt: nowIso() });
    await w.add('ledger', {
      id: uid(), date, createdAt: nowIso(), type: 'reservation_release', points: res.points, rewardId: res.rewardId,
      reservationId: res.id, allocationId: a.id, dedupeKey: `release:${res.id}`,
    } satisfies T.PointLedgerEvent);
    await w.put('allocations', { ...a, status: 'cancelled' });
  });
  scheduleRecovery('Reward allocation cancelled');
}

/**
 * Re-price a budgeted reward after its estimated price changed. The caller
 * shows the extra points / cash first; this applies it only if still valid.
 */
export async function reviseAllocation(allocationId: string, today: T.ISODate) {
  await mutate([...FORECAST_TABLES], async (w) => {
    const data = await loadAll();
    const a = data.allocations.find((x) => x.id === allocationId);
    const res = data.reservations.find((x) => x.id === a?.reservationId);
    const reward = data.rewards.find((x) => x.id === a?.rewardId);
    if (!a || !res || !reward || res.status !== 'active') throw new ValidationError('Allocation not found.');
    const newCost = rewardPointCost(reward.price, data.settings.pointsPerDollarMilli);
    const delta = newCost - res.points;
    const bal = pointBalances(data.ledger);
    if (delta > 0 && bal.available < delta) throw new ValidationError(`Needs ${delta} more points; ${bal.available} available.`);
    const ev = evaluatePurchase(buildPlan(data, today).input, {
      name: reward.name, amount: reward.price, fundingPayday: a.fundingPayday, date: a.date, fundingSource: a.fundingSource,
      creditAccountId: a.creditAccountId, cardRepayment: a.cardRepayment, instalmentCount: a.instalmentCount, excludeAllocationId: a.id,
    });
    if (!ev.affordable) throw new ValidationError(`Not affordable at the new price: ${ev.reasons.join(' ')}`);
    if (delta !== 0) {
      await w.add('ledger', {
        id: uid(), date: today, createdAt: nowIso(), type: delta > 0 ? 'reward_reservation' : 'reservation_release', points: Math.abs(delta),
        rewardId: reward.id, reservationId: res.id, allocationId: a.id, dedupeKey: `revise:${res.id}:${uid()}`, note: 'Price revision',
      } satisfies T.PointLedgerEvent);
    }
    await w.put('reservations', { ...res, points: newCost, cashAmount: reward.price });
    await w.put('allocations', { ...a, amount: reward.price });
  });
}

export async function storeImage(dataUrl: string, mime: string): Promise<string> {
  const id = uid();
  await mutate(['images'], (w) => w.put('images', { id, dataUrl, mime, createdAt: nowIso() }));
  return id;
}
