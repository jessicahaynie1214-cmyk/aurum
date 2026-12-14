import { useState } from 'react';
import { useApp } from '../context';
import { Button, Callout, Card, attempt } from '../components';
import { saveFile } from '../util';
import { PDF_TITLES, type PdfKind } from '../../services/reportTitles';

export function ReportsPage() {
  const { data, plan, today } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const stamp = today;
  const run = (key: string, fn: () => Promise<void>) => { setBusy(key); attempt(fn, 'Export ready').finally(() => setBusy(null)); };
  return (
    <div>
      <div className="page-head"><div><h1><span className="sym">⎙</span>Reports & exports</h1><p>Generated on this device. Nothing is uploaded.</p></div></div>
      <div className="stack">
        {!plan.forecast.ok && <Callout tone="warn" title="Forecast incomplete">{plan.forecast.blockers.join(' ')} Forecast sections will be partial.</Callout>}
        <Card title="Excel workbook" subtitle="Accounts, funds, snapshots, forecast, paycheck budgets, completed budgets, goals, projects, points ledger, rewards and an Assumptions sheet.">
          <Button variant="primary" disabled={!!busy} onClick={() => run('xlsx', async () => {
            const { buildWorkbook } = await import('../../services/reports');
            await saveFile(await buildWorkbook(data, plan, today), `aurum-${stamp}.xlsx`);
          })}>{busy === 'xlsx' ? 'Preparing…' : 'Download .xlsx'}</Button>
        </Card>
        <Card title="PDF reports" subtitle="Each includes its effective date and marks estimates.">
          <div className="row">
            {(Object.keys(PDF_TITLES) as PdfKind[]).map((k) => (
              <Button key={k} disabled={!!busy} onClick={() => run(k, async () => {
                const { buildPdf } = await import('../../services/reports');
                await saveFile(await buildPdf(k, data, plan, today), `aurum-${k}-${stamp}.pdf`);
              })}>{busy === k ? 'Preparing…' : PDF_TITLES[k]}</Button>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
