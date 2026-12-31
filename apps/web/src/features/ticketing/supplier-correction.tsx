'use client';
import { DateInput } from '@/shared/date-input';
import { useRouter } from 'next/navigation';
import WorkspaceLink from '@/shared/workspace-link';
import { useEffect, useState, type SubmitEvent } from 'react';
import {
  supplierCorrectionDraftSchema,
  type SupplierCorrectionDraft,
  type TicketDetail,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { localDay, exact } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, totalMoney, useTicketCommand } from './ticketing-data';

export function SupplierCorrectionEditor({
  base,
  originalId,
  initial,
  documentId,
  version,
  onSaved,
}: {
  base: string;
  originalId: string;
  initial?: SupplierCorrectionDraft;
  documentId?: string;
  version?: number;
  onSaved?: () => void;
}) {
  const { timezone, caps, dirty } = useCompany();
  const router = useRouter();
  useEffect(
    () => () => {
      dirty(false);
    },
    [dirty],
  );
  const source = useCompanyQuery<TicketDetail>(ticketPath + '/documents/' + originalId);
  const command = useTicketCommand(documentId ?? 'correct-' + originalId);
  const [date, setDate] = useState(initial?.accountingDate ?? localDay(timezone));
  const [chosenMode, setMode] = useState<SupplierCorrectionDraft['mode']>(
    initial?.mode ?? 'partial',
  );
  const [manualAmounts, setAmounts] = useState<Record<string, string>>(
    Object.fromEntries((initial?.allocations ?? []).map((a) => [a.allocationId, a.amount])),
  );
  const [reason, setReason] = useState(initial?.reason ?? '');
  const [evidence, setEvidence] = useState(initial?.evidenceReference ?? '');
  const [backdate, setBackdate] = useState(initial?.backdateReason ?? '');
  const [error, setError] = useState('');
  if (
    !caps.permissions.includes('travel.ticketing.correct') ||
    !caps.permissions.includes('travel.ticketing.cost')
  )
    return <Notice title="Access restricted" />;
  if (source.error) return <Failure error={source.error} />;
  if (!source.data) return <Notice title="Loading original payment" />;
  const { document: payment, correctable = [], draft } = source.data;
  if (payment.status !== 'posted' || draft.kind !== 'supplier_payment')
    return <Notice title="Choose a posted supplier payment" />;
  const go = (id: string) => {
    dirty(false);
    if (id === documentId && onSaved) onSaved();
    else router.push(base + '/payment-vouchers/supplier/' + id);
  };
  const full = (rows = correctable) =>
    Object.fromEntries(
      rows.filter((a) => /[1-9]/.test(a.available)).map((a) => [a.id, a.available]),
    );
  const split = draft.payments.length > 1;
  const mode = split ? 'full_remaining' : chosenMode;
  const amounts = split ? full() : manualAmounts;
  async function refreshRemaining() {
    const latest = await source.refetch();
    if (latest.data && !latest.isError) setAmounts(full(latest.data.correctable ?? []));
  }
  const switchMode = (next: SupplierCorrectionDraft['mode']) => {
    setMode(next);
    if (next === 'full_remaining') setAmounts(full());
  };
  async function save(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = supplierCorrectionDraftSchema.safeParse({
      kind: 'supplier_correction',
      originalPaymentId: originalId,
      mode,
      accountingDate: date,
      reason,
      evidenceReference: evidence,
      ...(backdate && { backdateReason: backdate }),
      allocations: Object.entries(amounts)
        .filter(([, amount]) => amount !== '')
        .map(([allocationId, amount]) => ({ allocationId, amount })),
    });
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => i.path.join(' · ') + ' — ' + i.message).join('\n'));
      return;
    }
    const result = await command.run(
      documentId ? 'revise' : 'create',
      ticketPath + '/documents' + (documentId ? '/' + documentId : ''),
      { draft: parsed.data, ...(documentId && { expectedVersion: version }) },
      documentId ? 'PATCH' : 'POST',
    );
    if (result) go(result.id);
  }
  return (
    <div className="stack">
      <PageHeading
        title="Correct accounting entry"
        subtitle={payment.customer + ' · ' + payment.currency}
      />
      <p>This adjustment corrects the recorded payment. It sends no bank instruction.</p>
      <p>
        Original payment ·{' '}
        <WorkspaceLink
          className="text-link"
          href={base + '/payment-vouchers/supplier/' + payment.id}
        >
          {payment.documentNumber}
        </WorkspaceLink>{' '}
        · {payment.accountingDate} · {payment.currency} {exact(payment.amount ?? '0')}
      </p>
      <TicketFeedback
        command={command}
        recover={(r) => {
          go(r.id);
        }}
      />
      {error && (
        <Notice title="Check correction details" tone="error">
          {error}
        </Notice>
      )}
      <form
        onChangeCapture={() => {
          dirty(true);
        }}
        onSubmit={(e) => void save(e)}
      >
        <Panel title="Original payment allocations">
          <div className="form-grid">
            <label>
              Correction date
              <DateInput
                type="date"
                required
                min={payment.accountingDate}
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                }}
              />
            </label>
            <label>
              Correction mode
              <select
                disabled={split}
                value={mode}
                onChange={(e) => {
                  switchMode(e.target.value === 'full_remaining' ? 'full_remaining' : 'partial');
                }}
              >
                <option value="partial">Partial</option>
                <option value="full_remaining">Correct remaining amount</option>
              </select>
            </label>
            {split && (
              <small>
                Correct the full voucher to restore each original funding amount. Enter a
                replacement payment for the revised split.
              </small>
            )}
            {mode === 'full_remaining' && (
              <Button
                type="button"
                variant="outline"
                disabled={source.isFetching || command.working}
                onClick={() => {
                  void refreshRemaining();
                }}
              >
                Refresh remaining amounts
              </Button>
            )}
            <label>
              Correction reason
              <input
                required
                minLength={10}
                maxLength={500}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                }}
              />
            </label>
            <label>
              Evidence reference
              <input
                required
                maxLength={120}
                value={evidence}
                onChange={(e) => {
                  setEvidence(e.target.value);
                }}
              />
            </label>
            {date && date < localDay(timezone) && (
              <label>
                Backdate reason
                <input
                  required
                  minLength={10}
                  value={backdate}
                  onChange={(e) => {
                    setBackdate(e.target.value);
                  }}
                />
              </label>
            )}
          </div>
          <div className="table-region">
            <table>
              <thead>
                <tr>
                  <th>Sale</th>
                  <th>Original allocation</th>
                  <th>Still correctable</th>
                  <th>Correction amount</th>
                </tr>
              </thead>
              <tbody>
                {correctable.map((a) => (
                  <tr key={a.id}>
                    <td>{a.saleNumber}</td>
                    <td>{exact(a.amount)}</td>
                    <td>{exact(a.available)}</td>
                    <td>
                      <input
                        aria-label={'Correction for ' + a.saleNumber}
                        inputMode="decimal"
                        readOnly={mode === 'full_remaining'}
                        value={amounts[a.id] ?? ''}
                        onChange={(e) => {
                          setAmounts({ ...amounts, [a.id]: e.target.value });
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            Total correction · {payment.currency} {exact(totalMoney(Object.values(amounts)))}
          </p>
          <div className="actions panel-actions">
            <Button
              type="submit"
              disabled={command.working || Boolean(command.pending && !command.pending.absent)}
            >
              Save correction draft
            </Button>
          </div>
        </Panel>
      </form>
    </div>
  );
}
