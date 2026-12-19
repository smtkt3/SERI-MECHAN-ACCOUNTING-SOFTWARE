'use client';

import { useRef, useState, type SubmitEvent } from 'react';
import {
  TicketChangeInputSchema,
  type TicketChangeDraft,
  type TicketSaleView,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useCommandVerification } from '@/features/auth/command-verification';
import { erp } from '@/shared/api';
import { DateInput } from '@/shared/date-input';
import { DecimalInput } from '@/shared/decimal-input';
import { accountingDay, localDay, summaryMoney } from '@/shared/format';
import { Failure, Notice, Panel } from '@/shared/ui';

const labels = {
  reissue: 'Exchange or reissue',
  void: 'Void',
  emd: 'Extra service (EMD)',
} as const;

export function TicketChangeDrafts({ saleId, sale }: { saleId: string; sale: TicketSaleView }) {
  const { caps, generation, scope, timezone } = useCompany();
  const verification = useCommandVerification();
  const path = 'travel/ticketing/documents/' + saleId + '/ticket-changes';
  const drafts = useCompanyQuery<{ items: TicketChangeDraft[] }>(path);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<keyof typeof labels>('reissue');
  const [pending, setPending] = useState(false);
  const [validation, setValidation] = useState('');
  const [error, setError] = useState<unknown>(null);
  const attempt = useRef<{ body: string; id: string } | null>(null);
  const canSave =
    caps.permissions.includes('travel.ticketing.draft') && caps.mfaLevel !== 'unknown';

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || pending) return;
    const fields = new FormData(event.currentTarget);
    const data = TicketChangeInputSchema.safeParse({
      ...Object.fromEntries(fields),
      linkedTicket: fields.get('linkedTicket') ?? '',
    });
    if (!data.success) {
      setValidation(data.error.issues[0]?.message ?? 'Review the draft details.');
      return;
    }
    if (!verification.authorize()) return;
    setValidation('');
    setError(null);
    setPending(true);
    try {
      const body = JSON.stringify(data.data);
      if (attempt.current?.body !== body) attempt.current = { body, id: crypto.randomUUID() };
      await erp<TicketChangeDraft>(
        generation,
        path,
        scope,
        {},
        {
          method: 'POST',
          body: { operationId: attempt.current.id, change: data.data },
        },
      );
      attempt.current = null;
      await drafts.refetch();
      setOpen(false);
    } catch (failure) {
      if (!verification.promptFor(failure)) setError(failure);
    } finally {
      setPending(false);
    }
  }

  if (!open && !drafts.error && !drafts.data?.items.length)
    return canSave ? (
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          setOpen(true);
        }}
      >
        New change draft
      </Button>
    ) : null;
  return (
    <Panel
      title="Ticket changes"
      aside={
        canSave && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setOpen(!open);
            }}
            disabled={pending}
          >
            {open ? 'Close draft form' : 'New change draft'}
          </Button>
        )
      }
    >
      <div className="panel-body stack">
        {verification.dialog}
        {drafts.error && <Failure error={drafts.error} retry={() => void drafts.refetch()} />}
        {drafts.isPending && <Notice title="Loading ticket change drafts" />}

        {open && (
          <form className="stack" onSubmit={(event) => void save(event)}>
            <fieldset disabled={pending} className="panel-body finance-review-filters">
              <label>
                Change type
                <select
                  name="kind"
                  value={kind}
                  onChange={(event) => {
                    setKind(event.target.value as keyof typeof labels);
                  }}
                >
                  {Object.entries(labels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Original ticket
                <select
                  name="originalTicket"
                  required
                  defaultValue={sale.lines.length === 1 ? sale.lines[0]?.ticketNumber : ''}
                >
                  <option value="">Choose an issued ticket</option>
                  {sale.lines.map((line) => (
                    <option key={line.ticketNumber}>{line.ticketNumber}</option>
                  ))}
                </select>
              </label>
              {kind !== 'void' && (
                <label>
                  {kind === 'emd' ? 'EMD number' : 'Replacement ticket'}
                  <input
                    name="linkedTicket"
                    required
                    inputMode="numeric"
                    pattern="[0-9]{8,18}"
                    maxLength={18}
                  />
                </label>
              )}
              <label>
                Change date
                <DateInput
                  name="changeDate"
                  required
                  defaultValue={localDay(timezone)}
                  timeZone={timezone}
                />
              </label>
              <label>
                Airline or GDS evidence reference
                <input name="reference" required maxLength={120} />
              </label>
              <label>
                {kind === 'emd' ? 'Service charge' : 'Fare difference'}
                <DecimalInput name="fareDifference" defaultValue="0" required />
              </label>
              <label>
                Tax difference
                <DecimalInput name="taxDifference" defaultValue="0" required />
              </label>
              <label>
                Airline penalty
                <DecimalInput name="airlinePenalty" defaultValue="0" required />
              </label>
              <label>
                Penalty paid by
                <select name="penaltyBearer">
                  <option value="customer">Customer</option>
                  <option value="agency">Agency</option>
                </select>
              </label>
              <label>
                Agency fee
                <DecimalInput name="agencyFee" defaultValue="0" required />
              </label>
            </fieldset>
            {validation && (
              <Notice title="Review the ticket change" tone="error">
                {validation}
              </Notice>
            )}
            {error !== null && <Failure error={error} />}
            <div className="actions">
              <Button type="submit" disabled={pending}>
                {pending ? 'Saving draft' : 'Save change draft'}
              </Button>
            </div>
          </form>
        )}
        {Boolean(drafts.data?.items.length) && (
          <div className="table-region">
            <table aria-label="Ticket change drafts">
              <thead>
                <tr>
                  <th scope="col">Type</th>
                  <th scope="col">Original ticket</th>
                  <th scope="col">Linked document</th>
                  <th scope="col">Change date</th>
                  <th scope="col">Evidence</th>
                  <th scope="col">Estimated customer change</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {drafts.data?.items.map(({ id, details, currency, customerChange }) => (
                  <tr key={id}>
                    <td>{labels[details.kind]}</td>
                    <td>{details.originalTicket}</td>
                    <td>{details.linkedTicket || '—'}</td>
                    <td>{accountingDay(details.changeDate)}</td>
                    <td>{details.reference}</td>
                    <td className="money">
                      {currency} {summaryMoney(customerChange, currency)}
                    </td>
                    <td>Draft</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Panel>
  );
}
