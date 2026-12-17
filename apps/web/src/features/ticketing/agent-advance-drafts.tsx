'use client';

import { useRef, useState, type SubmitEvent } from 'react';
import { AgentAdvanceTermsSchema, type AgentAdvanceDraft, type TicketParty } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useCommandVerification } from '@/features/auth/command-verification';
import { erp } from '@/shared/api';
import { DateInput } from '@/shared/date-input';
import { DecimalInput } from '@/shared/decimal-input';
import { accountingDay, localDay, summaryMoney } from '@/shared/format';
import { Failure, Notice, Panel } from '@/shared/ui';

export function AgentAdvanceDrafts({
  party,
  onClose,
}: {
  party: TicketParty;
  onClose: () => void;
}) {
  const { company, generation, scope, timezone, caps } = useCompany();
  const verification = useCommandVerification();
  const path = 'travel/ticketing/parties/' + party.id + '/advance-drafts';
  const drafts = useCompanyQuery<{ items: AgentAdvanceDraft[] }>(path, { code: party.code });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [issue, setIssue] = useState('');
  const attempt = useRef<{ body: string; id: string } | null>(null);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const result = AgentAdvanceTermsSchema.safeParse(Object.fromEntries(new FormData(form)));
    if (!result.success) {
      setIssue(result.error.issues[0]?.message ?? 'Review the advance amounts.');
      return;
    }
    if (!verification.authorize()) return;
    setBusy(true);
    setIssue('');
    setError(null);
    try {
      const body = JSON.stringify(result.data);
      if (attempt.current?.body !== body) attempt.current = { body, id: crypto.randomUUID() };
      await erp<AgentAdvanceDraft>(
        generation,
        path,
        scope,
        {},
        {
          method: 'POST',
          body: {
            code: party.code,
            advance: result.data,
            operationId: attempt.current.id,
          },
        },
      );
      attempt.current = null;
      form.reset();
      await drafts.refetch();
    } catch (failure) {
      if (!verification.promptFor(failure)) setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title={'Advance drafts · ' + party.name}
      aside={
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="panel-body stack">
        {verification.dialog}
        {party.active && caps.mfaLevel !== 'unknown' && (
          <form className="stack" onSubmit={(event) => void save(event)}>
            <fieldset className="panel-body finance-review-filters" disabled={busy}>
              <label>
                Payment date
                <DateInput
                  name="date"
                  required
                  defaultValue={localDay(timezone)}
                  timeZone={timezone}
                />
              </label>
              <label>
                Cash · {company.baseCurrency}
                <DecimalInput name="cash" defaultValue="0" required />
              </label>
              <label>
                Bank · {company.baseCurrency}
                <DecimalInput name="bank" defaultValue="0" required />
              </label>
              <label>
                Payment reference
                <input name="reference" required maxLength={120} />
              </label>
            </fieldset>
            <div className="actions">
              <Button type="submit" disabled={busy}>
                {busy ? 'Saving draft' : 'Save advance draft'}
              </Button>
            </div>
          </form>
        )}
        {error !== null && <Failure error={error} />}
        {issue && (
          <Notice title="Review the advance" tone="error">
            {issue}
          </Notice>
        )}
        {drafts.error && <Failure error={drafts.error} retry={() => void drafts.refetch()} />}
        {drafts.isPending && <Notice title="Loading advance drafts" />}
        {drafts.data?.items.length === 0 && <p>No advance drafts for this agent.</p>}
        {Boolean(drafts.data?.items.length) && (
          <div className="table-region">
            <table aria-label="Agent advance drafts">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Reference</th>
                  <th scope="col">Cash</th>
                  <th scope="col">Bank</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {drafts.data?.items.map(({ id, advance, currency, amount }) => (
                  <tr key={id}>
                    <td>{accountingDay(advance.date)}</td>
                    <td>{advance.reference}</td>
                    <td className="amount">{summaryMoney(advance.cash, currency)}</td>
                    <td className="amount">{summaryMoney(advance.bank, currency)}</td>
                    <td className="amount">
                      {currency} {summaryMoney(amount, currency)}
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
