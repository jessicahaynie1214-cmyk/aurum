/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { db } from '../db/db';
import { freshDb } from '../test/harness';
import { exportAll, replaceAllData, validateBackup, type BackupFile } from './backup';
import { reconcile } from './reconcile';

/**
 * Isolated restore verification for a REAL backup file.
 * Runs only when AURUM_BACKUP points at a file:
 *   AURUM_BACKUP=/path/to/aurum-backup.json npx vitest run src/services/verifyBackup.test.ts
 * The data is restored into a throwaway in-memory database and never leaves the machine.
 */
const file = process.env.AURUM_BACKUP;

describe.skipIf(!file)('verify a real backup restores exactly', () => {
  it('validates, restores into an isolated database and reconciles', async () => {
    const raw = JSON.parse(readFileSync(file!, 'utf8'));
    const v = validateBackup(raw);
    expect(v.errors).toEqual([]);
    const before = reconcile(raw as BackupFile);

    await freshDb(`verify-${Date.now()}`);
    await replaceAllData(v.backup!);
    const restored = await exportAll(db);
    const after = reconcile(restored);

    // Byte-for-byte equality of every record in every table.
    for (const [t, rows] of Object.entries(raw.tables as Record<string, any[]>)) {
      const sort = (a: any[]) => [...a].sort((x, y) => String(x.id).localeCompare(String(y.id)));
      expect(sort((restored.tables as any)[t] ?? []), `table ${t}`).toEqual(sort(rows));
    }
    expect(after).toEqual(before);
    expect(before.brokenLinks).toEqual([]);
    expect(before.points.reserved).toBe(before.reservedPointsFromReservations);

    // Print only aggregate counts and totals — never record contents.
    const { accountBalances, fundBalances, ...summary } = before;
    console.log(JSON.stringify({
      ...summary,
      accounts: Object.keys(accountBalances).length,
      funds: Object.keys(fundBalances).length,
    }, null, 2));
  });
});
