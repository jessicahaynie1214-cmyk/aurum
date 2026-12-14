import { db } from '../db/db';
import { mutate, ValidationError } from '../db/repo';
import type * as T from '../domain/types';

/** Settings & categories. All changes are validated and atomic. */

export async function updateSettings(patch: Partial<T.ApplicationSettings>) {
  if (patch.appName !== undefined && !patch.appName.trim()) throw new ValidationError('Application name cannot be empty.');
  if (patch.pointsPerDollarMilli !== undefined && (!Number.isInteger(patch.pointsPerDollarMilli) || patch.pointsPerDollarMilli <= 0)) {
    throw new ValidationError('Conversion rate must be greater than zero.');
  }
  if (patch.cashCushion !== undefined && (!Number.isInteger(patch.cashCushion) || patch.cashCushion < 0)) throw new ValidationError('Cushion cannot be negative.');
  if (patch.extraDebtMonthly !== undefined && patch.extraDebtMonthly < 0) throw new ValidationError('Extra debt payment cannot be negative.');
  if (patch.recoveryRetention !== undefined && (patch.recoveryRetention < 1 || patch.recoveryRetention > 50)) throw new ValidationError('Keep between 1 and 50 recovery snapshots.');
  if (patch.effortScale) {
    if (!patch.effortScale.length) throw new ValidationError('Keep at least one effort level.');
    for (const e of patch.effortScale) if (!e.label.trim() || !Number.isInteger(e.points) || e.points < 0) throw new ValidationError('Every effort level needs a label and whole points ≥ 0.');
  }
  if (patch.moduleNames && Object.values(patch.moduleNames).some((n) => !n.trim())) throw new ValidationError('Module names cannot be empty.');
  await mutate(['settings'], async (w) => {
    const s = (await db.settings.get('app'))!;
    await w.put('settings', { ...s, ...patch });
  });
}

export async function saveCategory(c: T.Category) {
  if (!c.name.trim()) throw new ValidationError('Category name is required.');
  await mutate(['categories'], (w) => w.put('categories', c));
}

export async function deleteCategory(id: string) {
  const c = await db.categories.get(id);
  if (!c) return;
  if (c.builtIn) throw new ValidationError('The four elemental categories cannot be deleted (you can rename them).');
  const used = (await db.projects.filter((p) => p.categoryId === id).count()) + (await db.rewards.filter((r) => r.categoryId === id).count());
  if (used) throw new ValidationError('This category is in use by projects or rewards.');
  await mutate(['categories'], (w) => w.delete('categories', id));
}
