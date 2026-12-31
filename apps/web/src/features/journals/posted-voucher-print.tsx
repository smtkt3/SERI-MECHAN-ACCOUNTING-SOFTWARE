'use client';

import { createPortal } from 'react-dom';
import { useEffect } from 'react';
import { consumePrint, VerifyEvidence } from '../receive-money/tools';
import { Printer } from 'lucide-react';
import type { JournalDraft, JournalWorkflowSummary } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ledgerPath } from '@/entities/workspace';
import { accountingDay, summaryMoney } from '@/shared/format';
import { BrandEnd, usePrintBranding } from '@/shared/print-branding';
import { StatementLetterhead } from '@/features/reports/statement-letterhead';
import { useVoucherAccountNames } from './voucher-fields';
import { type VoucherLedger, voucherPrintTotal } from './voucher-print-data';
import '@/features/reports/financial-statement.css';
import './posted-voucher-print.css';

export function PostedVoucherPrint({
  workflow,
  journalId,
  title,
  preparedBy,
  draftLines,
  synthetic,
}: {
  workflow: JournalWorkflowSummary;
  journalId: string;
  title: string;
  preparedBy: string;
  draftLines: JournalDraft['lines'];
  synthetic: boolean;
}) {
  const { company } = useCompany();
  const branding = usePrintBranding('voucher', journalId);
  const entry = useCompanyQuery<VoucherLedger>(ledgerPath + '/journals/' + journalId);
  const { labels, pending } = useVoucherAccountNames(true);
  const ready =
    !!entry.data &&
    !pending &&
    !entry.isFetching &&
    !!voucherPrintTotal(workflow, entry.data) &&
    draftLines.length === entry.data.lines.length &&
    entry.data.lines.every(
      (line, i) =>
        draftLines[i]?.accountId === line.accountId && draftLines[i].direction === line.direction,
    );
  useEffect(() => {
    if (!ready || (workflow.voucherKind !== 'receive' && workflow.voucherKind !== 'payment'))
      return;
    const frame = requestAnimationFrame(() => {
      if (consumePrint('/workspace/' + company.tenantId + '/' + company.id, workflow.id))
        window.print();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [ready, company.tenantId, company.id, workflow.id, workflow.voucherKind]);
  if (entry.error) {
    return (
      <Button variant="outline" onClick={() => void entry.refetch()}>
        Retry loading voucher
      </Button>
    );
  }
  if (!entry.data || typeof document === 'undefined')
    return <Button disabled>Loading voucher…</Button>;
  const total = voucherPrintTotal(workflow, entry.data);
  if (
    !total ||
    draftLines.length !== entry.data.lines.length ||
    entry.data.lines.some((line, index) => {
      const original = draftLines[index];
      return original?.accountId !== line.accountId || original.direction !== line.direction;
    })
  )
    return <span role="alert">Cannot print. Check the posted journal and totals.</span>;
  const { journal, lines, reversedById } = entry.data;
  const amount = (value: string) => summaryMoney(value, journal.baseCurrency);
  return (
    <>
      {workflow.voucherKind === 'receive' && <VerifyEvidence reference={journal.description} />}
      <Button
        disabled={pending || entry.isFetching}
        onClick={() => {
          window.print();
        }}
      >
        <Printer size={16} /> Print voucher
      </Button>
      {!pending &&
        createPortal(
          <article className="posted-voucher-copy" aria-label="Posted voucher print copy">
            <StatementLetterhead
              profile={branding.data}
              legalName={company.legalName}
              synthetic={synthetic}
            />
            <header>
              <h1>{title}</h1>
              <strong>{journal.journalNumber}</strong>
            </header>
            <p>
              {accountingDay(journal.accountingDate)} · {journal.baseCurrency} ·{' '}
              {reversedById ? 'Reversed' : 'Posted'}
            </p>
            <p>{journal.description}</p>
            <table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Details</th>
                  <th>Debit</th>
                  <th>Credit</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line, index) => (
                  <tr key={line.id}>
                    <td>{labels.get(line.accountId) ?? line.accountId}</td>
                    <td>
                      {workflow.voucherKind === 'payment' && draftLines[index]?.payee && (
                        <div>
                          <strong>Payee</strong> {draftLines[index].payee}
                        </div>
                      )}
                      {workflow.voucherKind === 'receive' && draftLines[index]?.payer && (
                        <div>
                          <strong>Received from</strong> {draftLines[index].payer}
                        </div>
                      )}
                      {line.description ?? '—'}
                      {line.transactionCurrency !== journal.baseCurrency && (
                        <div>
                          {line.transactionCurrency}{' '}
                          {summaryMoney(line.transactionAmount, line.transactionCurrency)}
                        </div>
                      )}
                    </td>
                    <td>{line.direction === 'debit' ? amount(line.baseDebit) : '—'}</td>
                    <td>{line.direction === 'credit' ? amount(line.baseCredit) : '—'}</td>
                  </tr>
                ))}
                <tr className="voucher-total">
                  <th colSpan={2}>Total ({journal.baseCurrency})</th>
                  <td>{amount(total)}</td>
                  <td>{amount(total)}</td>
                </tr>
              </tbody>
            </table>
            <p>Prepared by {preparedBy}</p>
            <BrandEnd profile={branding.data} />
          </article>,
          document.body,
        )}
    </>
  );
}
