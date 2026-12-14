import type { DataSet, Plan } from './data';
import { computeMetrics, ytdBaseline } from '../domain/metrics';
import { simulateDebts } from '../domain/debt';
import { pointBalances, rewardPointCost, projectPointsEarned } from '../domain/points';
import { formatMoney } from '../domain/money';
import { isDebtType } from '../domain/types';
import { GROUP_LABELS, type ForecastEvent, type PeriodSummary } from '../domain/forecast';

/**
 * Excel and PDF exports. Generated entirely on the device — nothing is uploaded.
 * The heavy libraries are loaded on demand (and precached for offline use).
 */

/** Running paycheck-budget balance: opening plus each item in order (budget basis). */
function withRunning(per: PeriodSummary): { e: ForecastEvent; bal: number }[] {
  let bal = per.opening;
  return per.events.map((e) => { bal += e.cashDelta; return { e, bal }; });
}

const dollars = (c: number | null | undefined) => (c === null || c === undefined ? null : c / 100);

export function assumptions(d: DataSet, p: Plan, today: string): [string, string][] {
  const f = p.forecast;
  return [
    ['Report generated', new Date().toISOString()],
    ['Effective date (balances as of)', f.asOf],
    ['Today', today],
    ['Forecast horizon', `${f.asOf} to ${f.horizonEnd} (current period + next three paychecks)`],
    ['Money', 'Integer cents; displayed values rounded to cents'],
    ['Reflection rule', 'Income/expenses dated on or before the balance date are assumed already reflected in balances unless marked pending'],
    ['Cash pool', 'Checking and savings accounts marked as included in the cash pool; savings funds are labels within balances and never add money'],
    ['Cash cushion', formatMoney(d.settings.cashCushion, d.settings.currency, d.settings.locale)],
    ['Variable expenses', 'Entered per paycheck; missing amounts use the planned estimate where one exists and are flagged'],
    ['Debt interest', 'Estimated from APR and the account\'s interest method; promotional rates until expiry; deferred interest flagged, not predicted exactly'],
    ['Debt-to-income', 'Required monthly debt payments ÷ gross monthly income'],
    ['Debt strategy', `${d.settings.debtStrategy}, extra ${formatMoney(d.settings.extraDebtMonthly, d.settings.currency, d.settings.locale)}/month scenario`],
    ['Points conversion', `${d.settings.pointsPerDollarMilli / 1000} point(s) per $1, rounded up`],
    ['Estimates', 'All projections are estimates based on the entered schedules and balances; they are not financial advice'],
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
    { header: 'Balance date', key: 'date' }, { header: 'Active', key: 'active' }, { header: 'APR %', key: 'apr' }, { header: 'Minimum payment', key: 'min', money: true },
    { header: 'Next payment', key: 'next' }, { header: 'Promo APR %', key: 'promo' }, { header: 'Promo expires', key: 'promoExp' }, { header: 'Promo type', key: 'promoType' },
    { header: 'Credit limit', key: 'limit', money: true }, { header: 'Remaining instalments', key: 'inst' },
  ], d.accounts.map((a) => ({
    name: a.name, type: a.type, balance: dollars(a.balance), date: a.balanceDate, active: a.active ? 'Yes' : 'No',
    apr: a.aprBps !== undefined ? a.aprBps / 100 : null, min: dollars(a.minimumPayment), next: a.nextPaymentDate, promo: a.promoAprBps !== undefined ? a.promoAprBps / 100 : null,
    promoExp: a.promoExpires, promoType: a.promoType, limit: dollars(a.creditLimit), inst: a.remainingInstalments,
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

  sheet('Forecast', [
    { header: 'Period', key: 'period', width: 22 }, { header: 'Date', key: 'date' }, { header: 'Item', key: 'label', width: 30 }, { header: 'Group', key: 'group' },
    { header: 'Amount', key: 'amt', money: true }, { header: 'Running balance', key: 'bal', money: true }, { header: 'Estimated', key: 'est' }, { header: 'Missing amount', key: 'miss' },
  ], p.forecast.periods.flatMap((per) => withRunning(per).map(({ e, bal }) => ({
    period: per.label, date: e.date, label: e.label, group: GROUP_LABELS[e.group], amt: dollars(e.cashDelta), bal: dollars(bal),
    est: e.estimated ? 'Estimate' : '', miss: e.missing ? 'MISSING' : '',
  }))));

  sheet('Paycheck budgets', [
    { header: 'Period', key: 'label', width: 22 }, { header: 'Opening', key: 'o', money: true }, { header: 'Income', key: 'i', money: true }, { header: 'Outflows', key: 'out', money: true },
    { header: 'Closing', key: 'c', money: true }, { header: 'Lowest dated balance', key: 'low', money: true }, { header: 'Shopping capacity', key: 'cap', money: true },
  ], p.forecast.periods.map((x) => ({ label: x.label, o: dollars(x.opening), i: dollars(x.income), out: dollars(x.outflows), c: dollars(x.closing), low: dollars(x.lowestDated.balance), cap: dollars(x.shoppingCapacity) })));

  sheet('Completed budgets', [
    { header: 'Payday', key: 'p' }, { header: 'Item', key: 'label', width: 30 }, { header: 'Group', key: 'group' }, { header: 'Date', key: 'date' }, { header: 'Amount', key: 'amt', money: true }, { header: 'Estimated', key: 'est' },
  ], [...d.budgetPlans].sort((a, b) => a.payday.localeCompare(b.payday)).flatMap((b) => b.lines.map((l) => ({ p: b.payday, label: l.label, group: l.group, date: l.date, amt: dollars(l.amount), est: l.estimated ? 'Estimate' : '' }))));

  sheet('Goals', [
    { header: 'Goal', key: 'name', width: 26 }, { header: 'Type', key: 'type' }, { header: 'Status', key: 'status' }, { header: 'Target', key: 't', money: true }, { header: 'Progress', key: 'p', money: true },
    { header: 'Remaining', key: 'r', money: true }, { header: 'Deadline', key: 'd' }, { header: 'Per paycheck', key: 'pp', money: true }, { header: 'Funding status', key: 'fs' },
  ], p.goals.map((a) => ({ name: a.goal.name, type: a.goal.type, status: a.goal.status, t: dollars(a.goal.targetAmount), p: dollars(a.progress), r: dollars(a.remaining), d: a.goal.targetDate, pp: dollars(a.contribution), fs: a.status })));

  sheet('Projects', [{ header: 'Project', key: 'name', width: 26 }, { header: 'Status', key: 'status' }, { header: 'Method', key: 'm' }, { header: 'Progress %', key: 'pct' }, { header: 'Points earned', key: 'pts' }, { header: 'Completed', key: 'done' }],
    d.projects.map((x) => ({ name: x.name, status: x.status, m: x.method, pct: x.method === 'percentage' ? x.progressPercent : null, pts: projectPointsEarned(d.ledger, x.id), done: x.completedDate })));

  sheet('Points ledger', [{ header: 'Date', key: 'date' }, { header: 'Type', key: 'type', width: 20 }, { header: 'Points', key: 'pts' }, { header: 'Note', key: 'note', width: 30 }, { header: 'Recorded', key: 'at', width: 22 }],
    [...d.ledger].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((e) => ({ date: e.date, type: e.type, pts: e.points, note: e.note, at: e.createdAt })));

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
  doc.text(`Effective date: ${p.forecast.asOf}   ·   Generated: ${new Date().toLocaleString(d.settings.locale)}`, 40, y); y += 14;
  doc.text('Figures marked * are estimates based on your schedules. Not financial advice.', 40, y); y += 18;
  doc.setTextColor(0);
  const table = (head: string[], body: (string | number)[][], title?: string) => {
    if (title) { doc.setFontSize(12); doc.text(title, 40, y); y += 6; }
    autoTable(doc, { startY: y, head: [head], body, margin: { left: 40, right: 40 }, styles: { fontSize: 9 }, headStyles: { fillColor: [60, 45, 90] } });
    y = (doc as any).lastAutoTable.finalY + 20;
    if (y > doc.internal.pageSize.getHeight() - 80) { doc.addPage(); y = 48; }
  };

  if (kind === 'position') {
    const mt = computeMetrics({ accounts: d.accounts, funds: d.funds, income: d.incomeSchedules, expenses: d.expenseSchedules, includeDebtMinimumsInEssential: d.settings.includeDebtMinimumsInEssential, availableSpending: p.forecast.affordabilityBlocked ? null : p.forecast.availableSpending });
    table(['Metric', 'Value'], [
      ['Cash', m(mt.cash)], ['Savings', m(mt.savings)], ['Total debt', m(mt.totalDebt)], ['Net worth', m(mt.netWorth)],
      ['Available spending (this paycheck)*', mt.availableSpending === null ? 'Blocked — see warnings' : m(mt.availableSpending)],
      ['Emergency fund', m(mt.emergencyFund)], ['Emergency coverage*', mt.emergencyCoverageMonths === null ? '—' : `${mt.emergencyCoverageMonths.toFixed(1)} months`],
      ['Debt-to-income (gross)', mt.debtToIncome === null ? '—' : `${(mt.debtToIncome * 100).toFixed(1)}%`], ['Planned monthly cash flow*', m(mt.plannedMonthlyCashFlow)],
    ], 'Summary');
    table(['Account', 'Type', 'Balance', 'As of'], d.accounts.filter((a) => a.active).map((a) => [a.name, a.type.replace('_', ' '), m(a.balance), a.balanceDate]), 'Accounts');
    const funds = d.funds.filter((f) => f.active);
    if (funds.length) table(['Fund', 'Account', 'Balance'], funds.map((f) => [f.name, d.accounts.find((a) => a.id === f.accountId)?.name ?? '', m(f.balance)]), 'Savings funds');
  }
  if (kind === 'forecast') {
    for (const per of p.forecast.periods) {
      table(['Date', 'Item', 'Amount', 'Balance'], withRunning(per).map(({ e, bal }) => [e.date, `${e.label}${e.estimated || e.missing ? ' *' : ''}${e.missing ? ' (missing)' : ''}`, m(e.cashDelta), m(bal)]),
        `${per.label}: opening ${m(per.opening)} → closing ${m(per.closing)} · capacity ${m(per.shoppingCapacity)}*`);
    }
    if (p.forecast.shortfalls.length) table(['From', 'Lowest', 'Amount'], p.forecast.shortfalls.map((s) => [s.startDate, `${m(s.lowestBalance)} on ${s.lowestDate}`, m(s.amount)]), 'Shortfall warnings');
  }
  if (kind === 'goals') {
    table(['Goal', 'Target', 'Progress', 'Deadline', 'Per paycheck*', 'Status'], p.goals.map((a) => [a.goal.name, m(a.goal.targetAmount), m(a.progress), a.goal.targetDate, m(a.contribution), a.status.replace(/_/g, ' ')]), 'Goals');
  }
  if (kind === 'debt') {
    const debts = d.accounts.filter((a) => a.active && isDebtType(a.type) && a.balance > 0);
    for (const s of ['minimum', d.settings.debtStrategy] as const) {
      const r = simulateDebts(debts, { startDate: today, strategy: s, extraMonthly: s === 'minimum' ? 0 : d.settings.extraDebtMonthly });
      table(['Debt', 'Balance', 'Payoff*', 'Interest*'], r.debts.map((x) => [x.name, m(x.startBalance), x.neverPaysOff ? 'Never at this payment' : x.payoffDate ?? '—', m(x.totalInterest)]),
        `${s === 'minimum' ? 'Minimum payments only' : `${s[0].toUpperCase()}${s.slice(1)} with ${m(d.settings.extraDebtMonthly)}/month extra`} — debt-free ${r.debtFreeDate ?? 'not within projection'}*`);
      if (r.notes.length) { doc.setFontSize(9); doc.text(doc.splitTextToSize(r.notes.join(' '), W - 80), 40, y); y += 14 * Math.ceil(r.notes.join(' ').length / 110) + 6; }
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
