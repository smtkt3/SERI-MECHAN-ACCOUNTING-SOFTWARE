'use client';
import { useEffect, useRef, useState } from 'react';
import {
  addFinancialDecimals,
  formatFixedDecimal,
  parseFinancialDecimal,
} from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useCommandVerification } from '@/features/auth/command-verification';
import { ApiError, erp } from '@/shared/api';
import { Failure, Notice } from '@/shared/ui';
import { Button } from '@erp/ui/button';

export const ticketPath = 'travel/ticketing';
export const routineEntryPath = ticketPath + '/masters/routine';
export function useRoutineDirectory(enabled: boolean) {
  const timeRemaining = (data: { expiresAt: string | null } | undefined) =>
    data?.expiresAt ? Date.parse(data.expiresAt) - Date.now() : 0;
  const status = useCompanyQuery<{ expiresAt: string | null }>(
    routineEntryPath,
    {},
    enabled,
    (data) => (data?.expiresAt ? Math.max(1000, timeRemaining(data)) : false),
    undefined,
    (data) => Math.max(0, Math.min(timeRemaining(data), 30_000)),
  );
  return enabled && timeRemaining(status.data) > 0;
}
export const totalMoney = (values: readonly string[]) => {
  try {
    return formatFixedDecimal(
      values.reduce(
        (total, value) => addFinancialDecimals(total, value || '0'),
        parseFinancialDecimal('0'),
      ),
      4,
    );
  } catch {
    return '0.0000';
  }
};
interface Outcome {
  id: string;
  journalId?: string;
}
interface Pending {
  id: string;
  action: string;
  absent?: boolean;
}

export function useTicketCommand(document: string, operationPath = ticketPath + '/operations/') {
  const { generation, scope, profile, refreshAfterChange } = useCompany();
  const verification = useCommandVerification();
  const storage = [
    'ticketing-operation',
    profile.id,
    scope.tenantId,
    scope.companyId,
    document,
  ].join(':');
  const busy = useRef(false);
  const [working, setWorking] = useState(false);
  const [pending, setPending] = useState<Pending>();
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState('');
  useEffect(() => {
    const value = sessionStorage.getItem(storage);
    if (value) {
      try {
        setPending(JSON.parse(value) as Pending);
      } catch {
        sessionStorage.removeItem(storage);
      }
    }
  }, [storage]);
  function remember(value?: Pending) {
    setPending(value);
    if (value) sessionStorage.setItem(storage, JSON.stringify(value));
    else sessionStorage.removeItem(storage);
  }
  async function run(
    action: string,
    path: string,
    values: object,
    method = 'POST',
    showFieldError?: (error: unknown) => boolean,
  ) {
    if (busy.current || (pending && (!pending.absent || pending.action !== action))) return null;
    if (!verification.authorize()) return null;
    busy.current = true;
    setWorking(true);
    setError(undefined);
    setMessage('');
    const operation = { id: pending?.id ?? crypto.randomUUID(), action };
    // Persist the identity before the browser can lose or abandon the response.
    sessionStorage.setItem(storage, JSON.stringify(operation));
    try {
      const result = await erp<Outcome>(
        generation,
        path,
        scope,
        {},
        {
          method,
          body: { ...values, operationId: operation.id },
        },
      );
      remember();
      await refreshAfterChange(path, Boolean(result.journalId));
      return result;
    } catch (cause) {
      if (!(cause instanceof ApiError) || cause.status >= 500 || cause.status === 401)
        remember(operation);
      else remember();
      if (!verification.promptFor(cause) && !showFieldError?.(cause)) setError(cause);
      return null;
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }
  async function reconcile() {
    if (!pending || busy.current) return null;
    if (pending.action.startsWith('routine-') && !verification.authorize()) return null;
    busy.current = true;
    setWorking(true);
    setError(undefined);
    try {
      const outcome = await erp<Outcome & { outcome: 'committed' | 'absent' }>(
        generation,
        (pending.action.startsWith('routine-')
          ? routineEntryPath + '/operations/'
          : operationPath) + pending.id,
        scope,
      );
      if (outcome.outcome === 'absent') {
        remember({ ...pending, absent: true });
        setMessage('No committed operation was found. Review and retry the same action.');
        return null;
      }
      remember();
      setMessage('The original operation was committed.');
      await refreshAfterChange(
        document.startsWith('party')
          ? ticketPath + '/parties'
          : operationPath.replace(/\/operations\/$/, ''),
        Boolean(outcome.journalId) || pending.action === 'post',
      );
      return outcome;
    } catch (cause) {
      if (!verification.promptFor(cause)) setError(cause);
      return null;
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }
  return { run, reconcile, pending, working, error, message, verification };
}

export function TicketFeedback({
  command,
  recover,
}: {
  command: ReturnType<typeof useTicketCommand>;
  recover?: (outcome: Outcome) => void;
}) {
  return (
    <>
      {command.verification.dialog}
      {command.pending && !command.pending.absent && (
        <Notice title="Operation outcome is unconfirmed" tone="warning">
          <p>Recover the same operation before sending another command.</p>
          <Button
            variant="outline"
            disabled={command.working}
            onClick={() =>
              void command.reconcile().then((result) => {
                if (result) recover?.(result);
              })
            }
          >
            Reconcile operation
          </Button>
        </Notice>
      )}
      {command.message && <Notice title={command.message} />}
      {Boolean(command.error) &&
        (command.error instanceof ApiError &&
        !command.error.fieldIssuesShown &&
        command.error.code.startsWith('TICKET_') &&
        command.error.detail ? (
          <Notice title="Ticketing action needs attention" tone="error">
            {command.error.detail}
          </Notice>
        ) : (
          <Failure error={command.error} />
        ))}
    </>
  );
}
