import { db } from '../db/db';
import { mutate, nowIso, uid, ValidationError } from '../db/repo';
import { isISODate, todayLocal } from '../domain/dates';
import { checkboxLogId, validateHabit, validateLogValue } from '../domain/habits';
import type * as T from '../domain/types';

/**
 * HABITS (Revision 1.2). Evidence only: no points, streaks, penalties or
 * reminders. Logs may be backdated, never dated in the future. Deleting a
 * habit that has logs is refused (archive it instead), so achievement evidence
 * and history are never lost by accident.
 */

export function newHabit(): T.Habit {
  return { id: uid(), name: '', mode: 'checkbox', schedule: 'daily', status: 'active', order: Date.now(), createdAt: nowIso() };
}

export async function saveHabit(h: T.Habit) {
  const habit: T.Habit = {
    ...h, name: h.name.trim(), description: h.description?.trim() || undefined, unit: h.mode === 'numeric' ? h.unit?.trim() || undefined : undefined,
    dailyThreshold: h.mode === 'numeric' && h.dailyThreshold ? h.dailyThreshold : undefined,
    weekdays: h.schedule === 'weekdays' ? [...new Set(h.weekdays ?? [])].sort() : undefined,
    target: h.schedule === 'weekly' || h.schedule === 'monthly' ? h.target : undefined,
  };
  const err = validateHabit(habit);
  if (err) throw new ValidationError(err);
  await mutate(['habits', 'habitLogs'], async (w) => {
    const prev = await db.habits.get(habit.id);
    if (prev && prev.mode !== habit.mode && (await db.habitLogs.where('habitId').equals(habit.id).count())) {
      throw new ValidationError('This habit already has entries, so its tracking type cannot change. Create a new habit instead.');
    }
    await w.put('habits', habit);
  });
}

export async function setHabitStatus(id: string, status: T.Habit['status']) {
  await mutate(['habits'], async (w) => {
    const h = await db.habits.get(id);
    if (!h) throw new ValidationError('Habit not found.');
    await w.put('habits', { ...h, status });
  });
}

/** Deletes a habit only when it has no entries and no achievement uses it. */
export async function deleteHabit(id: string) {
  await mutate(['habits', 'habitLogs', 'achievementDefinitions'], async (w) => {
    if (await db.habitLogs.where('habitId').equals(id).count()) throw new ValidationError('This habit has entries. Archive it instead, so its history is kept.');
    if ((await db.achievementDefinitions.toArray()).some((d) => d.criteria.some((c) => c.habitIds?.includes(id)))) throw new ValidationError('An achievement uses this habit. Archive it instead.');
    await w.delete('habits', id);
  });
}

function checkDate(date: string, today: string) {
  if (!isISODate(date)) throw new ValidationError('Choose a valid date.');
  if (date > today) throw new ValidationError('Entries cannot be dated in the future.');
}

async function activeHabit(id: string) {
  const h = await db.habits.get(id);
  if (!h) throw new ValidationError('Habit not found.');
  if (h.status === 'archived') throw new ValidationError('This habit is archived. Unarchive it to add entries.');
  return h;
}

/** Checkbox habits: one record per date (deterministic id). Returns the new state. */
export async function toggleCheck(habitId: string, date: string, done: boolean, today = todayLocal()) {
  checkDate(date, today);
  await mutate(['habits', 'habitLogs'], async (w) => {
    const h = await activeHabit(habitId);
    if (h.mode !== 'checkbox') throw new ValidationError('This habit records amounts.');
    const id = checkboxLogId(habitId, date);
    const exists = await db.habitLogs.get(id);
    if (done && !exists) await w.put('habitLogs', { id, habitId, date, value: 1, createdAt: nowIso() });
    if (!done && exists) await w.delete('habitLogs', id);
  });
}

/** Numeric habits: add one session (any number per date). */
export async function addSession(habitId: string, date: string, value: number, note?: string, today = todayLocal()) {
  checkDate(date, today);
  await mutate(['habits', 'habitLogs'], async (w) => {
    const h = await activeHabit(habitId);
    if (h.mode !== 'numeric') throw new ValidationError('This habit is a checkbox.');
    const err = validateLogValue(h, value) ?? (value > 0 ? null : 'Enter an amount greater than zero.');
    if (err) throw new ValidationError(err);
    await w.add('habitLogs', { id: uid(), habitId, date, value, note: note?.trim() || undefined, createdAt: nowIso() });
  });
}

export async function updateSession(logId: string, patch: { date?: string; value?: number; note?: string }, today = todayLocal()) {
  if (patch.date) checkDate(patch.date, today);
  await mutate(['habits', 'habitLogs'], async (w) => {
    const l = await db.habitLogs.get(logId);
    if (!l) throw new ValidationError('Entry not found.');
    const h = await activeHabit(l.habitId);
    if (h.mode !== 'numeric') throw new ValidationError('Checkbox entries are toggled, not edited.');
    const value = patch.value ?? l.value;
    const err = validateLogValue(h, value) ?? (value > 0 ? null : 'Enter an amount greater than zero.');
    if (err) throw new ValidationError(err);
    await w.put('habitLogs', { ...l, date: patch.date ?? l.date, value, note: patch.note !== undefined ? patch.note.trim() || undefined : l.note });
  });
}

export async function deleteSession(logId: string) {
  await mutate(['habits', 'habitLogs'], async (w) => {
    const l = await db.habitLogs.get(logId);
    if (!l) return;
    await activeHabit(l.habitId);
    await w.delete('habitLogs', logId);
  });
}
