import type { DataSet, Plan } from './data';
import { computeMetrics, ytdBaseline } from '../domain/metrics';
import { pointBalances, rewardPointCost, projectPointsEarned } from '../domain/points';
import { formatMoney } from '../domain/money';
import { isDebtType } from '../domain/types';

/**
 * Excel and PDF exports. Generated entirely on the device — nothing is uploaded.
 * The heavy libraries are loaded on demand (and precached for offline use).
 */

const dollars = (c: number | null | undefined) => (c === null || c === undefined ? null : c / 100);

export function assumptions(d: DataSet, p: Plan, today: string): [string, string][] {
  const first = p.paychecks[0]?.payday ?? '—';
  const last = p.paychecks[p.paychecks.length - 1]?.periodEnd ?? '—';
  const dates = d.accounts.filter((a) => a.active).map((a) => a.balanceDate).filter(Boolean).sort();
  const snap = [...d.snapshots].sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0];
  return [
    ['Report generated', new Date().toISOString()],
    ['Today', today],
    ['Effective date of balances', dates.length ? (dates[0] === dates[dates.length - 1] ? dates[0] : `${dates[0]} to ${dates[dates.length - 1]} (per account)`) : 'No balances entered'],
    ['Latest review snapshot', snap ? snap.effectiveDate : 'None yet'],
    ['Paycheck forecast', `Next three paychecks: ${first} to ${last}`],
    ['Unallocated Income', 'Scheduled income + additional income − planned goal contributions − budgeted rewards. These are the only deductions; expenses and ordinary debt payments are not tracked. May be negative.'],
    ['Goal contributions', 'Your planned amount per paycheck where set; otherwise remaining ÷ paychecks before the target date'],
    ['Money', 'Integer cents; displayed values rounded to cents'],
    ['Savings funds', 'Labels within savings balances; they never add money'],
    ['Unavailable metrics', 'Debt-to-income, emergency-fund coverage and cash flow need untracked inputs and are not calculated for new snapshots. Older snapshots keep their recorded values.'],
    ['Points conversion', `${d.settings.pointsPerDollarMilli / 1000} point(s) per $1, rounded up`],
    ['Estimates', 'Planned figures are based on your entered schedules and goals; they are not financial advice'],
  ];
}

export async function buildWorkbook(d: DataSet, p: Plan, today: string): Promise<Blob> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = d.settings.appName;
  wb.created = new Date();
  const money = '#,##0.00;[Red]-#,##0.00';
  const sheet = (name: string, cols: { header: string; key: string; width?: number; money?: boolean }[], rows: Record<string, unknown>[]) => {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width ?? Math.max(12, c.header.length + 2), style: c.money ? { numFmt: money } : undefined }));
    ws.getRow(1).font = { bold: true };
    for (const r of rows) ws.addRow(r);
    return ws;
  };
  const acct = (id?: string) => d.accounts.find((a) => a.id === id)?.name ?? '';

  sheet('Accounts', [
    { header: 'Name', key: 'name', width: 24 }, { header: 'Type', key: 'type' }, { header: 'Balance', key: 'balance', money: true },
    { header: 'Balance date', key: 'date' }, { header: 'Active', key: 'active' }, { header: 'APR %', key: 'apr' }, { header: 'Credit limit', key: 'limit', money: true },
  ], d.accounts.map((a) => ({
    name: a.name, type: a.type, balance: dollars(a.balance), date: a.balanceDate, active: a.active ? 'Yes' : 'No',
    apr: a.aprBps !== undefined ? a.aprBps / 100 : null, limit: dollars(a.creditLimit),
  })));

  sheet('Savings funds', [{ header: 'Fund', key: 'name', width: 24 }, { header: 'Account', key: 'acct', width: 20 }, { header: 'Balance', key: 'bal', money: true }, { header: 'Emergency fund', key: 'em' }],
    d.funds.filter((f) => f.active).map((f) => ({ name: f.name, acct: acct(f.accountId), bal: dollars(f.balance), em: f.isEmergency ? 'Yes' : '' })));

  sheet('Snapshots', [
    { header: 'Effective date', key: 'date' }, { header: 'Cash', key: 'cash', money: true }, { header: 'Savings', key: 'sav', money: true },
    { header: 'Total debt', key: 'debt', money: true }, { header: 'Net worth', key: 'nw', money: true }, { header: 'Available spending', key: 'avail', money: true },
    { header: 'Emergency fund', key: 'em', money: true }, { header: 'Emergency coverage (months)', key: 'cov' }, { header: 'Debt-to-income %', key: 'dti' },
    { header: 'Planned monthly cash flow', key: 'flow', money: true },
  ], [...d.snapshots].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate)).map((s) => ({
    date: s.effectiveDate, cash: dollars(s.metrics.cash), sav: dollars(s.metrics.savings), debt: dollars(s.metrics.totalDebt), nw: dollars(s.metrics.netWorth),
    avail: dollars(s.metrics.availableSpending), em: dollars(s.metrics.emergencyFund), cov: s.metrics.emergencyCoverageMonths !== null ? Number(s.metrics.emergencyCoverageMonths.toFixed(1)) : null,
    dti: s.metrics.debtToIncome !== null ? Number((s.metrics.debtToIncome * 100).toFixed(1)) : null, flow: dollars(s.metrics.plannedMonthlyCashFlow),
  })));

  sheet('Paycheck forecast', [
    { header: 'Payday', key: 'p' }, { header: 'Item', key: 'label', width: 30 }, { header: 'Kind', key: 'kind', width: 20 }, { header: 'Amount', key: 'amt', money: true },
  ], p.paychecks.flatMap((r) => [
    ...r.scheduled.map((l) => ({ p: r.payday, label: l.label, kind: 'Scheduled income', amt: dollars(l.amount) })),
    ...r.additional.map((l) => ({ p: r.payday, label: l.label, kind: 'Additional income', amt: dollars(l.amount) })),
    ...r.goals.map((l) => ({ p: r.payday, label: l.label, kind: 'Goal contribution', amt: dollars(-l.amount) })),
    ...r.rewards.map((l) => ({ p: r.payday, label: l.label, kind: 'Budgeted reward', amt: dollars(-l.amount) })),
    { p: r.payday, label: 'Unallocated Income', kind: 'Result', amt: dollars(r.unallocated) },
  ]));

  sheet('Paycheck summary', [
    { header: 'Payday', key: 'p' }, { header: 'Scheduled income', key: 's', money: true }, { header: 'Additional income', key: 'a', money: true },
    { header: 'Goal contributions', key: 'g', money: true }, { header: 'Budgeted rewards', key: 'r', money: true }, { header: 'Unallocated Income', key: 'u', money: true },
  ], p.paychecks.map((r) => ({ p: r.payday, s: dollars(r.scheduledIncome), a: dollars(r.additionalIncome), g: dollars(r.goalTotal), r: dollars(r.rewardTotal), u: dollars(r.unallocated) })));

  sheet('Completed budgets', [
    { header: 'Payday', key: 'p' }, { header: 'Item', key: 'label', width: 30 }, { header: 'Group', key: 'group' }, { header: 'Date', key: 'date' }, { header: 'Amount', key: 'amt', money: true }, { header: 'Estimated', key: 'est' }, { header: 'Model', key: 'model', width: 22 },
  ], [...d.budgetPlans].sort((a, b) => a.payday.localeCompare(b.payday)).flatMap((b) => b.lines.map((l) => ({ p: b.payday, label: l.label, group: l.group, date: l.date, amt: dollars(l.amount), est: l.estimated ? 'Estimate' : '', model: b.model === 'unallocated' ? 'Unallocated income' : 'Original (pre-1.1)' }))));

  sheet('Goals', [
    { header: 'Goal', key: 'name', width: 26 }, { header: 'Type', key: 'type' }, { header: 'Status', key: 'status' }, { header: 'Target', key: 't', money: true }, { header: 'Progress', key: 'p', money: true },
    { header: 'Remaining', key: 'r', money: true }, { header: 'Target date', key: 'd' }, { header: 'Planned per paycheck', key: 'pp', money: true }, { header: 'Link', key: 'fs' },
  ], p.goals.map((a) => ({ name: a.goal.name, type: a.goal.type, status: a.goal.status, t: dollars(a.goal.targetAmount), p: dollars(a.progress), r: dollars(a.remaining), d: a.goal.targetDate ?? '', pp: dollars(a.contribution), fs: a.linked ? 'Linked' : 'Not Linked' })));

  sheet('Projects', [{ header: 'Project', key: 'name', width: 26 }, { header: 'Status', key: 'status' }, { header: 'Method', key: 'm' }, { header: 'Progress %', key: 'pct' }, { header: 'Points earned', key: 'pts' }, { header: 'Completed', key: 'done' }],
    d.projects.map((x) => ({ name: x.name, status: x.status, m: x.method, pct: x.method === 'percentage' ? x.progressPercent : null, pts: projectPointsEarned(d.ledger, x.id), done: x.completedDate })));

  sheet('Points ledger', [{ header: 'Date', key: 'date' }, { header: 'Type', key: 'type', width: 20 }, { header: 'Points', key: 'pts' }, { header: 'Note', key: 'note', width: 30 }, { header: 'Recorded', key: 'at', width: 22 }],
    [...d.ledger].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((e) => ({ date: e.date, type: e.type, pts: e.points, note: e.note, at: e.createdAt })));

  const cycleName = (id: string) => { const c = d.achievementCycles.find((x) => x.id === id); return c ? (c.name?.trim() || `Cycle ${c.sequence}`) : ''; };
  sheet('Achievements', [{ header: 'Cycle', key: 'cycle', width: 20 }, { header: 'Slot', key: 'slot' }, { header: 'Achievement', key: 'name', width: 26 }, { header: 'Status', key: 's' }, { header: 'Earned', key: 'at', width: 22 }, { header: 'Reward points', key: 'pts' }],
    d.achievementInstances.filter((i) => d.achievementCycles.some((c) => c.id === i.cycleId && c.status !== 'draft'))
      .sort((a, b) => cycleName(a.cycleId).localeCompare(cycleName(b.cycleId)) || a.slot - b.slot)
      .map((i) => ({ cycle: cycleName(i.cycleId), slot: i.slot + 1, name: i.snapshot.name, s: i.status === 'earned' && i.awardState && i.awardState !== 'paid' ? `earned (${i.awardState})` : i.status, at: i.earnedAt, pts: i.status === 'earned' && i.awardState !== 'reversed' && !i.alreadyPaid ? i.snapshot.reward : null })));
  sheet('Cycles', [{ header: 'Cycle', key: 'name', width: 20 }, { header: 'Month', key: 'm' }, { header: 'Status', key: 's' }, { header: 'Activated', key: 'a', width: 22 }, { header: 'Ended', key: 'e', width: 22 }, { header: 'Bonus', key: 'b' }],
    [...d.achievementCycles].sort((a, b) => a.sequence - b.sequence).map((c) => ({ name: cycleName(c.id), m: c.month ?? '', s: c.status, a: c.activatedAt, e: c.completedAt ?? c.closedAt ?? c.resetAt, b: c.status === 'completed' && !c.bonusReversalEventId && c.bonusEventId ? c.bonus : null })));

  // Revision 1.2: habits are evidence only (no points).
  const habitName = (id: string) => d.habits.find((h) => h.id === id)?.name ?? '';
  sheet('Habits', [{ header: 'Habit', key: 'name', width: 26 }, { header: 'Tracking', key: 'mode' }, { header: 'Unit', key: 'unit' }, { header: 'Schedule', key: 'sch', width: 18 }, { header: 'Target', key: 't' }, { header: 'Status', key: 's' }, { header: 'Entries', key: 'n' }],
    d.habits.map((h) => ({ name: h.name, mode: h.mode === 'numeric' ? 'Amount' : 'Checkbox', unit: h.unit ?? '', sch: h.schedule, t: h.target ?? null, s: h.status, n: d.habitLogs.filter((l) => l.habitId === h.id).length })));
  sheet('Habit entries', [{ header: 'Date', key: 'date' }, { header: 'Habit', key: 'h', width: 26 }, { header: 'Amount', key: 'v' }, { header: 'Note', key: 'note', width: 30 }],
    [...d.habitLogs].sort((a, b) => a.date.localeCompare(b.date)).map((l) => ({ date: l.date, h: habitName(l.habitId), v: l.value, note: l.note ?? '' })));

  const bal = pointBalances(d.ledger);
  sheet('Rewards', [{ header: 'Reward', key: 'name', width: 26 }, { header: 'Price', key: 'price', money: true }, { header: 'Point cost', key: 'cost' }, { header: 'Repeatable', key: 'rep' }, { header: 'Status', key: 's' }],
    d.rewards.map((r) => ({ name: r.name, price: dollars(r.price), cost: rewardPointCost(r.price, d.settings.pointsPerDollarMilli), rep: r.repeatable ? 'Yes' : '', s: r.retired ? 'Purchased' : d.reservations.some((x) => x.rewardId === r.id && x.status === 'active') ? 'Budgeted' : 'Available' })));

  const ws = sheet('Assumptions', [{ header: 'Assumption', key: 'k', width: 34 }, { header: 'Value', key: 'v', width: 90 }], [
    ...assumptions(d, p, today).map(([k, v]) => ({ k, v })),
    { k: 'Points available / reserved', v: `${bal.available} / ${bal.reserved}` },
  ]);
  ws.getColumn('v').alignment = { wrapText: true };

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

import { PDF_TITLES, type PdfKind } from './reportTitles';
export { PDF_TITLES, type PdfKind };

export async function buildPdf(kind: PdfKind, d: DataSet, p: Plan, today: string): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const m = (c: number | null | undefined) => (c === null || c === undefined ? '—' : formatMoney(c, d.settings.currency, d.settings.locale));
  const W = doc.internal.pageSize.getWidth();
  let y = 48;
  doc.setFontSize(18); doc.text(`${d.settings.appName} — ${PDF_TITLES[kind]}`, 40, y); y += 20;
  doc.setFontSize(10); doc.setTextColor(90);
  doc.text(`Date: ${today}   ·   Generated: ${new Date().toLocaleString(d.settings.locale)}`, 40, y); y += 14;
  doc.text('Planned figures are based on your schedules and goals. Not financial advice.', 40, y); y += 18;
  doc.setTextColor(0);
  const table = (head: string[], body: (string | number)[][], title?: string) => {
    if (title) { doc.setFontSize(12); doc.text(title, 40, y); y += 6; }
    autoTable(doc, { startY: y, head: [head], body, margin: { left: 40, right: 40 }, styles: { fontSize: 9 }, headStyles: { fillColor: [60, 45, 90] } });
    y = (doc as any).lastAutoTable.finalY + 20;
    if (y > doc.internal.pageSize.getHeight() - 80) { doc.addPage(); y = 48; }
  };

  if (kind === 'position') {
    const mt = computeMetrics({ accounts: d.accounts, funds: d.funds });
    table(['Metric', 'Value'], [
      ['Cash', m(mt.cash)], ['Savings', m(mt.savings)], ['Total debt', m(mt.totalDebt)], ['Net worth', m(mt.netWorth)], ['Emergency fund', m(mt.emergencyFund)],
    ], 'Summary');
    table(['Account', 'Type', 'Balance', 'As of'], d.accounts.filter((a) => a.active).map((a) => [a.name, a.type.replace('_', ' '), m(a.balance), a.balanceDate]), 'Accounts');
    const funds = d.funds.filter((f) => f.active);
    if (funds.length) table(['Fund', 'Account', 'Balance'], funds.map((f) => [f.name, d.accounts.find((a) => a.id === f.accountId)?.name ?? '', m(f.balance)]), 'Savings funds');
  }
  if (kind === 'forecast') {
    table(['Payday', 'Scheduled', 'Additional', 'Goals', 'Rewards', 'Unallocated'], p.paychecks.map((r) => [r.payday, m(r.scheduledIncome), m(r.additionalIncome), m(r.goalTotal), m(r.rewardTotal), m(r.unallocated)]), 'Next three paychecks');
    for (const r of p.paychecks) {
      const rows = [
        ...r.goals.map((l) => ['Goal contribution', l.label, m(l.amount)]),
        ...r.rewards.map((l) => ['Budgeted reward', l.label, m(l.amount)]),
        ...r.additional.map((l) => ['Additional income', l.label, m(l.amount)]),
      ];
      if (rows.length) table(['Kind', 'Item', 'Amount'], rows, `Paycheck ${r.payday}`);
    }
    doc.setFontSize(9); doc.text(doc.splitTextToSize('Unallocated Income = scheduled + additional income − goal contributions − budgeted rewards. It is not a measure of safe or available spending.', W - 80), 40, y); y += 24;
  }
  if (kind === 'goals') {
    table(['Goal', 'Target', 'Progress', 'Target date', 'Planned per paycheck', 'Link'], p.goals.map((a) => [a.goal.name, m(a.goal.targetAmount), m(a.progress), a.goal.targetDate ?? '—', m(a.contribution), a.linked ? 'Linked' : 'Not Linked']), 'Goals');
  }
  if (kind === 'debt') {
    const debts = d.accounts.filter((a) => a.active && isDebtType(a.type));
    table(['Debt', 'Type', 'Balance', 'As of'], debts.map((a) => [a.name, a.type.replace('_', ' '), m(a.balance), a.balanceDate]), `Current debt balances — total ${m(debts.filter((a) => a.balance > 0).reduce((s, a) => s + a.balance, 0))}`);
    const snaps = [...d.snapshots].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
    if (snaps.length) {
      table(['Review date', 'Total debt', 'Change'], snaps.map((s, i) => [s.effectiveDate, m(s.metrics.totalDebt), i ? m(s.metrics.totalDebt - snaps[i - 1].metrics.totalDebt) : '—']), 'Total debt by review');
    }
  }
  if (kind === 'history') {
    const snaps = [...d.snapshots].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
    const ytd = ytdBaseline(d.snapshots, Number(today.slice(0, 4)));
    doc.setFontSize(9); doc.text(ytd.disclosure, 40, y); y += 16;
    table(['Date', 'Cash', 'Savings', 'Debt', 'Net worth', 'Emergency'], snaps.map((s) => [s.effectiveDate, m(s.metrics.cash), m(s.metrics.savings), m(s.metrics.totalDebt), m(s.metrics.netWorth), m(s.metrics.emergencyFund)]), 'Snapshots');
  }
  doc.setFontSize(8); doc.setTextColor(120);
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.text(`Page ${i} of ${pages}`, W - 90, doc.internal.pageSize.getHeight() - 24); }
  return doc.output('blob');
}
