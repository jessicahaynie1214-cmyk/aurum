import type { AccountType, ExpenseFrequency, ExpenseKind, GoalType } from '../domain/types';

export function formatDistance(iso: string): string {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export const ACCOUNT_TYPES: { value: AccountType; label: string }[] = [
  { value: 'checking', label: 'Checking' },
  { value: 'savings', label: 'Savings' },
  { value: 'credit_card', label: 'Credit card' },
  { value: 'bnpl', label: 'Buy now, pay later' },
  { value: 'personal_loan', label: 'Personal loan' },
  { value: 'car_loan', label: 'Car loan' },
];
export const accountTypeLabel = (t: AccountType) => ACCOUNT_TYPES.find((x) => x.value === t)?.label ?? t;

export const EXPENSE_KINDS: { value: ExpenseKind; label: string }[] = [
  { value: 'fixed_bill', label: 'Fixed recurring bill' },
  { value: 'variable_bill', label: 'Variable recurring bill' },
  { value: 'groceries', label: 'Groceries' },
  { value: 'household', label: 'Household' },
  { value: 'subscription', label: 'Subscription' },
  { value: 'savings_contribution', label: 'Savings contribution (transfer)' },
  { value: 'debt_extra', label: 'Additional debt payment' },
  { value: 'annual_bill', label: 'Annual bill' },
  { value: 'quarterly_bill', label: 'Quarterly bill' },
  { value: 'irregular', label: 'Irregular expense' },
  { value: 'one_time', label: 'One-time expense' },
];
export const expenseKindLabel = (k: ExpenseKind) => EXPENSE_KINDS.find((x) => x.value === k)?.label ?? k;

export const FREQUENCIES: { value: ExpenseFrequency; label: string }[] = [
  { value: 'once', label: 'Once' },
  { value: 'per_paycheck', label: 'Every paycheck' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Every two weeks' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'semiannual', label: 'Twice a year' },
  { value: 'annual', label: 'Annually' },
];

export const GOAL_TYPES: { value: GoalType; label: string }[] = [
  { value: 'savings', label: 'Savings accumulation' },
  { value: 'emergency_fund', label: 'Emergency fund' },
  { value: 'debt_payoff', label: 'Debt payoff' },
  { value: 'large_purchase', label: 'Large planned purchase' },
  { value: 'annual_fund', label: 'Annual spending fund' },
  { value: 'custom', label: 'Custom' },
];

export const pct = (n: number | null | undefined, digits = 0) => (n === null || n === undefined ? '—' : `${(n * 100).toFixed(digits)}%`);

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Share sheet when available (lets iPad/Android save to iCloud Drive / Files / Drive), else download. */
export async function saveFile(blob: Blob, filename: string) {
  const file = new File([blob], filename, { type: blob.type });
  const nav = navigator as any;
  if (nav.canShare?.({ files: [file] }) && /iPad|iPhone|Android/i.test(navigator.userAgent)) {
    try { await nav.share({ files: [file], title: filename }); return; } catch (e: any) { if (e?.name === 'AbortError') return; }
  }
  downloadBlob(blob, filename);
}
