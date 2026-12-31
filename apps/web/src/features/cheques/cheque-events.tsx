'use client';
import { allowsSection, chequeEventSchema, type ChequeRecord } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useState, useRef, type SubmitEvent } from 'react';
import { companyPath } from '@/entities/workspace';
import { useCompany } from '@/entities/company-session';
import { useCommandVerification } from '@/features/auth/command-verification';
import WorkspaceLink from '@/shared/workspace-link';
import { erp } from '@/shared/api';
import { accountingDay, localDay } from '@/shared/format';
import { DateInput } from '@/shared/date-input';
import { unmatchedSchemaMessage } from '@/shared/form-validation';
import { Panel, Failure, Notice } from '@/shared/ui';
import {
  availableActions,
  canRecordCheque,
  chequeStatus,
  eventMinimum,
  eventLabels,
  journalLabel,
  labels,
  type ChequeAction,
} from './cheque-actions';

export function ChequeStatus({ record }: { record: ChequeRecord }) {
  const status = chequeStatus(record);
  return (
    <span className="cheque-state" data-state={status}>
      {labels[status]}
    </span>
  );
}
const past = { clear: 'Cleared', bounce: 'Bounced', cancel: 'Cancelled' };
export function ChequeEvents({
  record,
  onSaved,
  onBusy,
  onEdited,
}: {
  record: ChequeRecord;
  onSaved: (r: ChequeRecord) => void;
  onBusy: (busy: boolean) => void;
  onEdited: (edited: boolean) => void;
}) {
  const { company, caps, generation, scope, timezone, dirty, refreshAfterChange } = useCompany();
  const verification = useCommandVerification();
  const base = companyPath(company);
  const today = localDay(timezone);
  const canView = (path: string) =>
    caps.permissions.includes('accounting.ledger.read') && allowsSection(caps.sectionAccess, path);
  const actions = canRecordCheque(caps, record.kind) ? availableActions(record) : [];
  const [action, select] = useState<ChequeAction>();
  const [fields, setFields] = useState({
    date: today,
    reference: '',
    reason: '',
    journalNumber: '',
  });
  const [error, setError] = useState<unknown>();
  const [issue, setIssue] = useState('');
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef<{ body: string; id: string }>(null);
  const busy = useRef(false);
  const journal = action ? journalLabel(record, action) : '';
  const events = record.events ?? [];
  const linked = record.kind === 'receive' && record.deposited;
  const link = (id?: string | null) =>
    id && canView('/posted') ? (
      <WorkspaceLink className="text-link" href={base + '/posted/' + id}>
        View journal
      </WorkspaceLink>
    ) : null;
  function choose(next?: ChequeAction) {
    setIssue('');
    setError(undefined);
    setSaved('');
    select(next);
    setFields({ date: today, reference: '', reason: '', journalNumber: '' });
    dirty(false);
    onEdited(false);
  }
  function change(key: keyof typeof fields, value: string) {
    setFields((prev) => ({ ...prev, [key]: value }));
    setIssue('');
    setError(undefined);
    dirty(true);
    onEdited(true);
  }
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || !actions.includes(action) || busy.current) return;
    const payload = {
      kind: record.kind,
      action,
      id: record.id,
      date: fields.date,
      reference: fields.reference.trim(),
      reason: fields.reason.trim(),
      ...(journal ? { journalNumber: fields.journalNumber.trim() } : {}),
    };
    const body = JSON.stringify(payload);
    if (pending.current?.body !== body) pending.current = { body, id: crypto.randomUUID() };
    const input = chequeEventSchema.safeParse({ ...payload, operationId: pending.current.id });
    if (!input.success) {
      setIssue(unmatchedSchemaMessage(event.currentTarget, input.error.issues));
      return;
    }
    if (input.data.date < eventMinimum(record, action) || input.data.date > today) {
      setIssue(
        unmatchedSchemaMessage(event.currentTarget, [
          { path: ['date'], message: 'Select an eligible date through today.' },
        ]),
      );
      return;
    }
    if (!verification.authorize()) return;
    busy.current = true;
    setSaving(true);
    onBusy(true);
    setError(undefined);
    try {
      const updated = await erp<ChequeRecord>(
        generation,
        'finance/cheques',
        scope,
        {},
        { method: 'POST', body: input.data },
      );
      onSaved(updated);
      choose();
      setSaved(past[action] + ' · Cheque ' + record.chequeNumber);
      pending.current = null;
      void refreshAfterChange('finance/cheques');
    } catch (problem) {
      if (!verification.promptFor(problem)) setError(problem);
    } finally {
      busy.current = false;
      setSaving(false);
      onBusy(false);
    }
  }
  return (
    <Panel title="Cheque activity" aside={<ChequeStatus record={record} />}>
      <div className="panel-body stack">
        {verification.dialog}
        {saved && <Notice title={saved} tone="success" />}
        {Boolean(error) && <Failure error={error} />}
        {issue && <Notice tone="error" title={issue} />}
        {linked && (
          <div>
            This cheque has a deposit record.{' '}
            {canView('/cheque-deposit') && (
              <WorkspaceLink className="text-link" href={base + '/cheque-deposit?history=1'}>
                Open deposit register
              </WorkspaceLink>
            )}
          </div>
        )}
        <ol className="cheque-history" aria-label="Cheque history">
          <li>
            <time dateTime={record.entryDate}>{accountingDay(record.entryDate)}</time>
            <b>
              {record.kind === 'receive'
                ? 'Received'
                : record.kind === 'payment'
                  ? 'Issued'
                  : 'Deposited'}
            </b>
            <span>{record.note}</span>
            {!events.length && link(record.journalId)}
          </li>
          {events.map((item, index) => (
            <li key={index}>
              <time dateTime={item.date}>{accountingDay(item.date)}</time>
              <b>{past[item.action]}</b>
              <span>
                {item.reference} · {item.reason}
              </span>
              {link(item.journalId)}
            </li>
          ))}
        </ol>
        {!action && !!actions.length && (
          <div className="actions">
            {actions.map((item) => (
              <Button
                type="button"
                key={item}
                variant={item === 'clear' ? undefined : 'outline'}
                onClick={() => {
                  choose(item);
                }}
              >
                {eventLabels[item]}
              </Button>
            ))}
          </div>
        )}
        {action && actions.includes(action) && (
          <form onSubmit={(event) => void submit(event)}>
            <fieldset className="cheque-fields" disabled={saving}>
              <legend>
                {eventLabels[action]} · {record.chequeNumber}
              </legend>
              <label>
                Event date
                <DateInput
                  type="date"
                  required
                  min={eventMinimum(record, action)}
                  max={today}
                  data-validation-field="date"
                  value={fields.date}
                  onChange={(e) => {
                    change('date', e.target.value);
                  }}
                />
              </label>
              <label>
                Reference
                <input
                  required
                  maxLength={100}
                  data-validation-field="reference"
                  value={fields.reference}
                  onChange={(e) => {
                    change('reference', e.target.value);
                  }}
                />
              </label>
              {journal && (
                <label>
                  {journal}
                  <input
                    required
                    maxLength={120}
                    data-validation-field="journalNumber"
                    value={fields.journalNumber}
                    onChange={(e) => {
                      change('journalNumber', e.target.value);
                    }}
                  />
                </label>
              )}
              <label>
                Reason
                <input
                  required
                  minLength={3}
                  maxLength={240}
                  data-validation-field="reason"
                  value={fields.reason}
                  onChange={(e) => {
                    change('reason', e.target.value);
                  }}
                />
              </label>
            </fieldset>
            <div className="cheque-save">
              <small>
                {journal
                  ? 'Links the existing posted journal. No additional ledger entry is created.'
                  : 'Updates this register only. No ledger entry is created.'}
              </small>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  choose();
                }}
              >
                Back
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? 'Saving…' : 'Confirm ' + eventLabels[action].toLowerCase()}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Panel>
  );
}
