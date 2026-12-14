import { AurumDB, useDatabase } from '../db/db';
import { ensureInitialised } from '../services/data';
import { saveAccount, saveIncome } from '../services/finance';
import { setAutoRecovery } from '../services/recovery';
import { acct, salary } from './fixtures';

setAutoRecovery(false);
let n = 0;

export async function freshDb(name = `test-${Date.now()}-${n++}`) {
  const d = new AurumDB(name);
  useDatabase(d);
  await d.open();
  await ensureInitialised();
  return d;
}

/** Minimal finances so rewards can be affordable: $1,000 checking, $2,000 biweekly pay. */
export async function seedFinance(today = '2026-01-01') {
  await saveAccount(acct({ id: 'chk', name: 'Checking', type: 'checking', balance: 100000, balanceDate: today }));
  await saveIncome(salary());
}
