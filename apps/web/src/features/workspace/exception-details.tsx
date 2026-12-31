'use client';

import { transactionLabel } from '@erp/contracts';
import {
  exceptionActionSchema,
  type ExceptionAction,
  type ExceptionActionName,
  type ExceptionDetail,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useCompany } from '@/entities/company-session';
import { useCommandVerification } from '@/features/auth/command-verification';
import { companyPrefix, refreshAuthorization } from '@/entities/company-queries';
import { erp, ApiError } from '@/shared/api';
import { summaryMoney } from '@/shared/format';
import { DateInput } from '@/shared/date-input';
import { Failure, Notice, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { caseAdvice } from './action-insights';
import { Sparkles, RefreshCw } from 'lucide-react';
import {
  companyDateInput,
  companyDateInstant,
  exceptionActions,
  exceptionAmount,
  exceptionDate,
  exceptionPath,
  exceptionStatus,
  label,
  relatedDocumentLabel,
  sourceConditionLabels,
  sourceLink,
} from './exception-shared';

export function ExceptionDetails({
  row,
  base,
  onDenied,
  onSource,
  recheck,
  checking,
  scanText,
}: {
  onSource?: () => void;
  recheck?: (() => void) | undefined;
  checking?: boolean;
  scanText?: string;
  row: ExceptionDetail | undefined;
  base: string;
  onDenied: () => void;
}) {
  const { timezone } = useCompany();
  const [riskRefresh, setRiskRefresh] = useState<string>();
  if (!row)
    return (
      <p className="muted" role="status">
        Loading exception details…
      </p>
    );

  const href = sourceLink(base, row.sourcePath);
  const document = relatedDocumentLabel(row);
  const hasEvidenceValues = [row.expected, row.observed, row.difference].some(
    (value) => typeof value === 'string',
  );
  const [original, observed, difference] = evidenceLabels[row.evidenceKind ?? 'default'];
  return (
    <>
      <section className="ac-advice">
        <strong>
          <Sparkles size={16} /> Seri AI · Suggested next step
        </strong>
        <p>{caseAdvice(row)}</p>
        <div className="actions">
          {href && (
            <Button asChild>
              <WorkspaceLink href={href} onNavigate={() => onSource?.()}>
                {row.sourceLinkKind === 'record' ? 'Open ' + document : 'Open source workspace'}
              </WorkspaceLink>
            </Button>
          )}
          {recheck && !row.disposition && (
            <Button variant="outline" disabled={checking} onClick={recheck}>
              <RefreshCw size={14} />
              {checking ? 'Checking…' : 'Recheck'}
            </Button>
          )}
        </div>
        {scanText && <small role="status">{scanText}</small>}
      </section>
      <p>{row.description}</p>
      {row.disposition === 'accepted_risk' && row.sourceCondition !== 'cleared' && (
        <Notice title="Accepted risk" tone="warning">
          The verifier recorded a risk decision. The source condition remains visible below.
        </Notice>
      )}
      {row.reassignmentRequired && (
        <Notice title="Reassignment required" tone="warning">
          The assigned employee no longer has the access needed to work on this case.
        </Notice>
      )}
      <details>
        <summary>
          Case details · {exceptionStatus(row)} · {row.assigneeName ?? 'Unassigned'}
        </summary>
        <dl className="exception-details-list">
          <Fact label="Priority" value={label(row.severity)} />
          <Fact label="Task status" value={exceptionStatus(row)} />
          <Fact label="Source condition" value={sourceConditionLabels[row.sourceCondition]} />
          <Fact label="Department" value={row.department} />
          <Fact
            label="Assigned employee"
            value={
              row.assigneeName ??
              (row.reassignmentRequired ? 'Previous assignee unavailable' : 'Unassigned')
            }
          />
          <Fact label="Follow-up deadline" value={exceptionDate(row.deadline, timezone)} />
          <Fact label="Source due date" value={exceptionDate(row.sourceDueDate, timezone)} />
          {row.snoozedUntil && (
            <Fact label="Snoozed until" value={exceptionDate(row.snoozedUntil, timezone)} />
          )}
          <Fact label="First detected" value={exceptionDate(row.detectedAt, timezone)} />
          <Fact label="Last observed" value={exceptionDate(row.lastObservedAt, timezone)} />
          <Fact label="Amount" value={exceptionAmount(row)} />
        </dl>
      </details>
      <Panel title="Source evidence">
        <div className="panel-body stack">
          <dl className="exception-details-list">
            <Fact label="Source" value={transactionLabel(row.sourceType)} />
            {row.sourceReference && <Fact label="Related document" value={row.sourceReference} />}
            {hasEvidenceValues && (
              <>
                <Fact label={original} value={evidenceAmount(row.expected, row.currency)} />
                <Fact label={observed} value={evidenceAmount(row.observed, row.currency)} />
                <Fact label={difference} value={evidenceAmount(row.difference, row.currency)} />
              </>
            )}
          </dl>
          {caseAdvice(row) !== row.recommendedAction && <p>{row.recommendedAction}</p>}
        </div>
      </Panel>
      {riskRefresh && (
        <Notice title={riskRefresh} tone="warning">
          {row.sourceCondition === 'unavailable'
            ? 'Review the evidence after an authorized source refresh succeeds.'
            : 'Review the latest source evidence and enter a new reason before accepting risk.'}
        </Notice>
      )}
      {row.allowedActions.length > 0 && (
        <Panel title="Task actions">
          <div className="panel-body">
            <ExceptionActions
              key={row.id + ':' + String(row.version)}
              row={row}
              onDenied={onDenied}
              onRiskRefresh={setRiskRefresh}
            />
          </div>
        </Panel>
      )}
      <Panel title="Activity timeline">
        <div className="panel-body">
          {row.activity.length > 0 ? (
            <ol className="exception-timeline">
              {row.activity.map((event) => (
                <li key={event.id}>
                  <strong>{activityLabels[event.action] ?? label(event.action)}</strong>
                  <p className="muted">
                    {exceptionDate(event.at, timezone)} · {event.actorName ?? 'System'}
                  </p>
                  {event.note && <p>{event.note}</p>}
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">No activity recorded yet.</p>
          )}
        </div>
      </Panel>
    </>
  );
}

const evidenceLabels = {
  customer_debt: ['Original amount', 'Committed collections', 'Outstanding amount'],
  supplier_debt: ['Original amount', 'Committed settlements', 'Outstanding amount'],
  bsp_sale: ['Booked cost', 'Billed amount', 'Billed less booked cost'],
  default: ['Expected amount', 'Observed amount', 'Difference'],
} satisfies Record<
  NonNullable<ExceptionDetail['evidenceKind']> | 'default',
  readonly [string, string, string]
>;

const activityLabels: Readonly<Record<string, string>> = {
  resolve: 'Verified closure',
  accept_risk: 'Accepted risk',
  cancel: 'Cancelled case',
};

function Fact({ label: title, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{title}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function evidenceAmount(value: string | null | undefined, currency: string | null) {
  return value && currency ? currency + ' ' + summaryMoney(value, currency) : '—';
}

function ExceptionActions({
  row,
  onDenied,
  onRiskRefresh,
}: {
  row: ExceptionDetail;
  onDenied: () => void;
  onRiskRefresh: (message: string | undefined) => void;
}) {
  const fallback = row.allowedActions.includes('comment') ? 'comment' : row.allowedActions[0];
  const [choice, setChoice] = useState<ExceptionActionName | undefined>(fallback);
  const action = choice && row.allowedActions.includes(choice) ? choice : fallback;
  return (
    <div className="exception-action-form">
      <label>
        Action
        <select
          value={action}
          onChange={(event) => {
            setChoice(row.allowedActions.find((value) => value === event.target.value));
          }}
        >
          {row.allowedActions.map((value) => (
            <option value={value} key={value}>
              {exceptionActions[value]}
            </option>
          ))}
        </select>
      </label>
      {action && (
        <ActionFields
          key={action}
          row={row}
          action={action}
          onDenied={onDenied}
          onRiskRefresh={onRiskRefresh}
        />
      )}
    </div>
  );
}

function ActionFields({
  row,
  action,
  onDenied,
  onRiskRefresh,
}: {
  row: ExceptionDetail;
  action: ExceptionActionName;
  onDenied: () => void;
  onRiskRefresh: (message: string | undefined) => void;
}) {
  const workspace = useCompany();
  const verification = useCommandVerification();
  const { generation, scope, timezone } = workspace;
  const queryClient = useQueryClient();
  const [person, setPerson] = useState(row.assigneeId ?? '');
  const [deadline, setDeadline] = useState(() => companyDateInput(row.deadline, timezone));
  const [snooze, setSnooze] = useState('');
  const [note, setNote] = useState('');
  const [riskReviewed, setRiskReviewed] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = () => request.current?.abort();
    window.addEventListener('erp-workspace-leaving', abort);
    window.addEventListener('erp-session-lost', abort);
    window.addEventListener('pagehide', abort);
    return () => {
      abort();
      window.removeEventListener('erp-workspace-leaving', abort);
      window.removeEventListener('erp-session-lost', abort);
      window.removeEventListener('pagehide', abort);
    };
  }, []);

  const setsDeadline = action === 'assign' || action === 'claim';
  const acceptsRisk = action === 'accept_risk';
  const path = exceptionPath + '/' + row.id;
  const refresh = () => {
    const prefix = companyPrefix(workspace);
    return Promise.all(
      [path, exceptionPath, exceptionPath + '/summary'].map((item) =>
        queryClient.invalidateQueries({ queryKey: [...prefix, item] }),
      ),
    );
  };
  const noteRequired = ['comment', 'snooze', 'accept_risk', 'reopen', 'cancel'].includes(action);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || (acceptsRisk && !riskReviewed)) return;
    setError(undefined);
    setMessage(undefined);
    if (acceptsRisk && !/[\p{L}\p{N}]/u.test(note)) {
      setMessage('Explain the risk and your reason for accepting it.');
      return;
    }
    let input: ExceptionAction;
    try {
      const candidate = exceptionActionSchema.safeParse({
        action,
        expectedVersion: row.version,
        ...(note.trim() && { note: note.trim() }),
        ...(action === 'assign' && { assigneeId: person }),
        ...(setsDeadline &&
          (deadline || row.deadline) && {
            deadline: companyDateInstant(deadline, timezone) ?? null,
          }),
        ...(action === 'snooze' && { snoozedUntil: companyDateInstant(snooze, timezone) }),
      });
      if (!candidate.success) {
        setMessage(candidate.error.issues[0]?.message ?? 'Check the task details.');
        return;
      }
      input = candidate.data;
    } catch (issue) {
      setMessage(issue instanceof Error ? issue.message : 'Check the task details.');
      return;
    }
    if (!verification.authorize()) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      await erp(
        generation,
        path,
        scope,
        {},
        { method: 'PATCH', body: input, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (acceptsRisk) onRiskRefresh(undefined);
      await refresh();
    } catch (issue) {
      if (controller.signal.aborted) return;
      if (verification.promptFor(issue)) return;
      if (issue instanceof ApiError && (issue.status === 403 || issue.status === 404)) {
        onDenied();
        await refreshAuthorization(queryClient, workspace, scope);
      } else if (issue instanceof ApiError && issue.status === 409) {
        const sourceUnavailable = issue.code === 'EXCEPTION_RISK_UNAVAILABLE';
        const sourceChanged = issue.code === 'EXCEPTION_RISK_CHANGED';
        if (acceptsRisk) {
          setRiskReviewed(false);
          setNote('');
          onRiskRefresh(
            sourceUnavailable
              ? 'Source evidence is unavailable'
              : sourceChanged
                ? 'Source evidence changed'
                : 'This task changed',
          );
        } else {
          setMessage('This task or source changed. Review the latest details before trying again.');
        }
        await refresh();
      } else {
        setError(issue);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      className="exception-action-form"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {action === 'assign' && (
        <label>
          Eligible employee
          <select
            required
            value={person}
            onChange={(event) => {
              setPerson(event.target.value);
            }}
          >
            <option value="">Choose employee</option>
            {row.assignees.map((employee) => (
              <option value={employee.id} key={employee.id}>
                {employee.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {setsDeadline && (
        <label>
          Follow-up deadline ({timezone})
          <DateInput
            type="datetime-local"
            timeZone={timezone}
            value={deadline}
            onChange={(event) => {
              setDeadline(event.target.value);
            }}
          />
        </label>
      )}
      {action === 'snooze' && (
        <label>
          Resume on ({timezone})
          <DateInput
            required
            type="datetime-local"
            timeZone={timezone}
            value={snooze}
            onChange={(event) => {
              setSnooze(event.target.value);
            }}
          />
        </label>
      )}
      {acceptsRisk && (
        <label className="exception-policy-check">
          <input
            type="checkbox"
            required
            checked={riskReviewed}
            onChange={(event) => {
              setRiskReviewed(event.target.checked);
            }}
          />
          I reviewed the current source evidence and accept the unresolved risk.
        </label>
      )}
      <label>
        {action === 'comment' ? 'Investigation note' : noteRequired ? 'Reason' : 'Note (optional)'}
        <textarea
          value={note}
          required={noteRequired}
          minLength={acceptsRisk ? 12 : undefined}
          maxLength={2000}
          rows={3}
          onChange={(event) => {
            setNote(event.target.value);
          }}
        />
      </label>
      {message && (
        <p className="field-error" role="alert">
          {message}
        </p>
      )}
      {verification.dialog}
      {!!error && <Failure error={error} />}
      <div>
        <Button
          type="submit"
          disabled={
            busy || (acceptsRisk && !riskReviewed) || (action === 'assign' && !row.assignees.length)
          }
        >
          {busy ? 'Saving…' : exceptionActions[action]}
        </Button>
      </div>
    </form>
  );
}
