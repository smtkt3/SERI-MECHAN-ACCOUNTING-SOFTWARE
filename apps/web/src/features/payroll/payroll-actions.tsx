'use client';
import { useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import {
  payrollRunInputSchema,
  transactionAssured,
  type PayrollSlip,
  type PayrollTotals,
} from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import { erp } from '@/shared/api';
import { Failure } from '@/shared/ui';
export interface Preview {
  slips: PayrollSlip[];
  totals: PayrollTotals;
  digest: string;
}
const path = 'business/payroll';
export function usePayrollMutation(reload: () => Promise<unknown>) {
  const { generation, scope, caps, refreshAfterChange, company } = useCompany();
  const active = useRef(false);
  const previous = useRef<{ fingerprint: string; operationId: string } | undefined>(undefined);
  const [failure, setFailure] = useState<unknown>();
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [verify, setVerify] = useState(false);
  async function save<R = { id?: string }>(
    suffix: string,
    schema: z.ZodType,
    input: object,
    after?: (value: R) => void,
  ): Promise<R | undefined> {
    if (active.current) return;
    setFailure(undefined);
    setMessage('');
    const fingerprint = JSON.stringify([suffix, input]);
    const operationId =
      previous.current?.fingerprint === fingerprint
        ? previous.current.operationId
        : crypto.randomUUID();
    previous.current = { fingerprint, operationId };
    const checked = schema.safeParse({ ...input, operationId });
    if (!checked.success) {
      const issue = checked.error.issues[0];
      setMessage([issue?.path.join(' · '), issue?.message].filter(Boolean).join(' — '));
      return;
    }
    if (!transactionAssured(caps.mfaLevel, caps.authenticator)) {
      setVerify(true);
      return;
    }
    active.current = true;
    setSaving(true);
    try {
      const result = await erp<R>(
        generation,
        path + suffix,
        scope,
        {},
        {
          method: 'POST',
          body: checked.data as object,
        },
      );
      previous.current = undefined;
      after?.(result);
      if (suffix !== '/preview') {
        setMessage('Saved.');
        await Promise.all([refreshAfterChange(path, true), reload()]);
      }
      return result;
    } catch (error) {
      setFailure(error);
      return undefined;
    } finally {
      setSaving(false);
      active.current = false;
    }
  }
  const feedback = (
    <>
      {message && <p role="status">{message}</p>}
      {failure && <Failure error={failure} />}
    </>
  );
  const verification = verify && (
    <Authenticator
      generation={generation}
      onClose={() => {
        setVerify(false);
      }}
      onVerified={async () => {
        await refreshAfterChange(path, true);
        setMessage('Identity verified. Review your changes and confirm the action again.');
      }}
    />
  );
  return { save, saving, feedback, verification, currency: company.baseCurrency };
}

// A preview returns a calculation only. Never reuse it for a changed employee, month or scope.
export function useLivePayroll(key: string) {
  const { generation, scope } = useCompany();
  const [current, setCurrent] = useState<{ key: string; value?: Preview; error?: unknown }>();
  const scopedKey = JSON.stringify([generation, scope, key]);
  useEffect(() => {
    if (!key) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      const parsed = payrollRunInputSchema.safeParse({
        ...JSON.parse(key),
        operationId: crypto.randomUUID(),
      });
      if (!parsed.success) return;
      void erp<Preview>(
        generation,
        path + '/preview',
        scope,
        {},
        { method: 'POST', body: parsed.data, signal: request.signal },
      )
        .then((value) => {
          if (!request.signal.aborted) setCurrent({ key: scopedKey, value });
        })
        .catch((error: unknown) => {
          if (!request.signal.aborted) setCurrent({ key: scopedKey, error });
        });
    }, 650);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [scopedKey, generation, scope, key]);
  return key && current?.key === scopedKey ? current : undefined;
}
