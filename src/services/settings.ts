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
  if (patch.weekStartsOn !== undefined && (!Number.isInteger(patch.weekStartsOn) || patch.weekStartsOn < 0 || patch.weekStartsOn > 6)) throw new ValidationError('Choose a day of the week.');
  if (patch.defaultCycleBonus !== undefined && (!Number.isInteger(patch.defaultCycleBonus) || patch.defaultCycleBonus < 0)) throw new ValidationError('Cycle bonus must be a whole number of points, 0 or more.');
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

// ---------------------------------------------------------------------------
// Bazaar subcategories (Revision 1.1). Deleting a subcategory never deletes
// rewards: they are reassigned or left unassigned.
// ---------------------------------------------------------------------------

const norm = (s: string) => s.trim().toLowerCase();

/** The built-in category of an element (rewards carry their element through their category). */
async function elementCategoryId(el: T.Element): Promise<string> {
  const cats = await db.categories.toArray();
  const c = cats.find((x) => x.element === el && x.builtIn) ?? cats.find((x) => x.element === el);
  if (!c) throw new ValidationError('Element category not found.');
  return c.id;
}

export async function saveSubcategory(sub: T.Subcategory) {
  const name = sub.name.trim();
  if (!name) throw new ValidationError('Subcategory name is required.');
  await mutate(['subcategories', 'rewards', 'categories'], async (w) => {
    const all = await db.subcategories.toArray();
    if (all.some((x) => x.id !== sub.id && x.element === sub.element && norm(x.name) === norm(name))) {
      throw new ValidationError(`"${name}" already exists in this element.`);
    }
    const prev = all.find((x) => x.id === sub.id);
    await w.put('subcategories', { ...sub, name });
    if (prev && prev.element !== sub.element) {
      // Moving a subcategory to another element moves its rewards with it.
      const catId = await elementCategoryId(sub.element);
      for (const r of await db.rewards.toArray()) if (r.subcategoryId === sub.id) await w.put('rewards', { ...r, categoryId: catId });
    }
  });
}

export async function newSubcategoryOrder(el: T.Element): Promise<number> {
  const inEl = await db.subcategories.where('element').equals(el).toArray();
  return inEl.reduce((m, x) => Math.max(m, x.order), -1) + 1;
}

export async function reorderSubcategories(ids: string[]) {
  await mutate(['subcategories'], async (w) => {
    for (let i = 0; i < ids.length; i++) {
      const x = await db.subcategories.get(ids[i]);
      if (x && x.order !== i) await w.put('subcategories', { ...x, order: i });
    }
  });
}

/** Delete a subcategory; its rewards move to `reassignTo` (same element) or become unassigned. */
export async function deleteSubcategory(id: string, reassignTo?: string) {
  await mutate(['subcategories', 'rewards'], async (w) => {
    const sub = await db.subcategories.get(id);
    if (!sub) return;
    if (reassignTo) {
      const target = await db.subcategories.get(reassignTo);
      if (!target || target.element !== sub.element || target.id === id) throw new ValidationError('Choose another subcategory in the same element.');
    }
    for (const r of await db.rewards.toArray()) {
      if (r.subcategoryId === id) await w.put('rewards', { ...r, subcategoryId: reassignTo || undefined });
    }
    await w.delete('subcategories', id);
  });
}

/** Assign many rewards to a subcategory (or clear it). The subcategory's element is applied. */
export async function assignRewards(rewardIds: string[], subcategoryId: string | null) {
  await mutate(['subcategories', 'rewards', 'categories'], async (w) => {
    const sub = subcategoryId ? await db.subcategories.get(subcategoryId) : undefined;
    if (subcategoryId && !sub) throw new ValidationError('Subcategory not found.');
    const catId = sub ? await elementCategoryId(sub.element) : undefined;
    for (const id of rewardIds) {
      const r = await db.rewards.get(id);
      if (!r) continue;
      await w.put('rewards', sub ? { ...r, subcategoryId: sub.id, categoryId: catId } : { ...r, subcategoryId: undefined });
    }
  });
}
