import { db } from '../db/db';
import { mutate, nowIso, uid, ValidationError } from '../db/repo';
import { isISODate } from '../domain/dates';
import { pointBalances, rewardPointCost } from '../domain/points';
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

export async function saveReward(r: T.Reward) {
  if (!r.name.trim()) throw new ValidationError('Reward name is required.');
  if (!Number.isInteger(r.price) || r.price <= 0) throw new ValidationError('Enter the estimated price.');
  if (r.link && !/^https?:\/\//i.test(r.link)) throw new ValidationError('Product link must start with http:// or https://');
  await mutate(['rewards', 'subcategories', 'categories'], async (w) => {
    if (r.subcategoryId) {
      const sub = await db.subcategories.get(r.subcategoryId);
      const cat = r.categoryId ? await db.categories.get(r.categoryId) : undefined;
      if (!sub) throw new ValidationError('That subcategory no longer exists.');
      if (!cat || cat.element !== sub.element) throw new ValidationError('The subcategory must belong to the reward\'s element.');
    }
    await w.put('rewards', r);
  });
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
  /** The paycheck (payday) the user chose. */
  fundingPayday: T.ISODate;
}

/**
 * Budget a reward to a paycheck (Revision 1.1). The only requirement is
 * sufficient AVAILABLE points; the reservation, allocation and ledger event are
 * written atomically. There is no affordability check: the paycheck view simply
 * shows the reward among that paycheck's budgeted rewards.
 */
export async function allocateReward(req: AllocationRequest, today: T.ISODate) {
  if (!isISODate(req.fundingPayday)) throw new ValidationError('Choose a paycheck.');
  const result = await mutate(['settings', 'ledger', 'rewards', 'reservations', 'allocations'], async (w) => {
    const [settings, reward, reservations, ledger] = await Promise.all([
      db.settings.get('app'), db.rewards.get(req.rewardId), db.reservations.where('rewardId').equals(req.rewardId).toArray(), db.ledger.toArray(),
    ]);
    if (!reward || reward.retired) throw new ValidationError('Reward is not available.');
    if (reservations.some((r) => r.status === 'active')) {
      throw new ValidationError('This reward is already budgeted. Confirm or cancel that allocation first.');
    }
    const balances = pointBalances(ledger);
    const cost = rewardPointCost(reward.price, settings!.pointsPerDollarMilli);
    if (balances.available < cost) throw new ValidationError(`Requires ${cost} points; ${Math.max(0, balances.available)} available.`);

    const allocationId = uid();
    const reservationId = uid();
    const allocation: T.BudgetAllocation = {
      id: allocationId, kind: 'reward', name: `Reward: ${reward.name}`, fundingPayday: req.fundingPayday, date: req.fundingPayday,
      amount: reward.price, fundingSource: 'cash', rewardId: reward.id, reservationId, status: 'planned', createdAt: nowIso(),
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

/** Reassign a budgeted reward to a different paycheck. Points are unaffected. */
export async function moveAllocation(allocationId: string, fundingPayday: T.ISODate) {
  if (!isISODate(fundingPayday)) throw new ValidationError('Choose a paycheck.');
  await mutate(['allocations'], async (w) => {
    const a = await db.allocations.get(allocationId);
    if (!a || a.kind !== 'reward') throw new ValidationError('Allocation not found.');
    if (a.status !== 'planned') throw new ValidationError('Only planned rewards can be moved.');
    await w.put('allocations', { ...a, fundingPayday, date: fundingPayday });
  });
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
  await mutate(['settings', 'ledger', 'rewards', 'reservations', 'allocations'], async (w) => {
    const a = await db.allocations.get(allocationId);
    const res = a?.reservationId ? await db.reservations.get(a.reservationId) : undefined;
    const reward = a?.rewardId ? await db.rewards.get(a.rewardId) : undefined;
    const settings = await db.settings.get('app');
    if (!a || !res || !reward || res.status !== 'active') throw new ValidationError('Allocation not found.');
    const newCost = rewardPointCost(reward.price, settings!.pointsPerDollarMilli);
    const delta = newCost - res.points;
    const bal = pointBalances(await db.ledger.toArray());
    if (delta > 0 && bal.available < delta) throw new ValidationError(`Needs ${delta} more points; ${Math.max(0, bal.available)} available.`);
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
