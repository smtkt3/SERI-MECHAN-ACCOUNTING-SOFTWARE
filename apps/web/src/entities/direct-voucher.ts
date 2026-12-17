'use client';

import { useRef, useState } from 'react';
import type { DirectVoucherInput, DirectVoucherOptions, DirectVoucherResult } from '@erp/contracts';
import { ApiError, erp } from '@/shared/api';
import { useCompany, useCompanyQuery } from './company-session';
import { workflowPath } from './workspace';

const path = workflowPath + '/direct';

export function useDirectVoucher(kind: string, creating: boolean, allowReview = false) {
  const { caps, generation, scope, refreshAfterChange } = useCompany();
  const eligible =
    creating &&
    ['accounting.journal.create', 'accounting.journal.post', 'accounting.ledger.read'].every(
      (permission) => caps.permissions.includes(permission),
    );
  const reviewEligible =
    allowReview &&
    ['accounting.journal.create', 'accounting.ledger.read'].every((permission) =>
      caps.permissions.includes(permission),
    );
  const options = useCompanyQuery<DirectVoucherOptions>(path, {}, eligible || reviewEligible);
  const pending = useRef<DirectVoucherInput | null>(null);
  const [checking, setChecking] = useState(false);
  const [complete, setComplete] = useState(false);
  const active = eligible && options.data?.kinds.includes(kind) === true;
  const unavailable = eligible && options.isError && !checking;
  const busy = unavailable || (eligible && options.isLoading && !checking) || complete;
  const label = complete
    ? 'Posted'
    : checking
      ? 'Check posting'
      : unavailable
        ? 'Reload to check posting'
        : busy
          ? 'Checking…'
          : active
            ? 'Save & Post'
            : 'Save draft';

  async function post(input: DirectVoucherInput) {
    const send = (payload: DirectVoucherInput) =>
      erp<DirectVoucherResult>(generation, path, scope, {}, { method: 'POST', body: payload });
    let result: DirectVoucherResult | undefined;
    const original = pending.current ?? input;
    if (complete) throw new ApiError(409, 'WORKFLOW_IDEMPOTENCY_MISMATCH');
    if (!pending.current) {
      try {
        result = await send(original);
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.status < 500 &&
          error.status !== 408 &&
          error.code !== 'WORKFLOW_POSTING_UNRESOLVED'
        )
          throw error;
        pending.current = original;
        setChecking(true);
      }
    }
    if (pending.current) {
      try {
        result = await send({ ...original, checkOnly: true });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'VOUCHER_POSTING_ABSENT') {
          pending.current = null;
          setChecking(false);
          throw error;
        }
        throw new ApiError(409, 'WORKFLOW_POSTING_UNRESOLVED');
      }
    }
    if (!result?.journalId || !result.workflowId || !result.journalNumber)
      throw new ApiError(409, 'WORKFLOW_POSTING_UNRESOLVED');
    pending.current = null;
    setComplete(true);
    await refreshAfterChange(path, true);
    return result;
  }
  return {
    active: active || checking,
    routed: options.data?.approvalKinds?.includes(kind) === true,
    busy,
    label,
    post,
    accounts: options.data?.accounts,
  };
}
