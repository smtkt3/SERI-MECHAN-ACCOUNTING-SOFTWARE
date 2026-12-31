'use client';

import { parseFinancialDecimal } from '@erp/financial-math';
import { useRef, useState } from 'react';
import type { DirectVoucherInput, DirectVoucherOptions, DirectVoucherResult } from '@erp/contracts';
import { ApiError, erp } from '@/shared/api';
import { useCompany, useCompanyQuery } from './company-session';
import { resolvePosting } from './voucher-recovery';
import { workflowPath } from './workspace';

const path = workflowPath + '/direct';

export function useDirectVoucher(
  kind: string,
  creating: boolean,
  allowReview = false,
  amount?: string,
) {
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
  const submitting = useRef(false);
  const [processing, setProcessing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [complete, setComplete] = useState(false);
  const limit = options.data?.limits?.[kind];
  const exceeded = !!limit && (amount === undefined || parseFinancialDecimal(amount).gt(limit));
  const active = eligible && !exceeded && options.data?.kinds.includes(kind) === true;
  const unavailable = eligible && options.isError && !checking;
  const busy =
    processing || unavailable || (eligible && options.isLoading && !checking) || complete;
  const label = complete
    ? 'Posted'
    : processing
      ? 'Processing…'
      : checking
        ? 'Check posting'
        : unavailable
          ? 'Reload to check posting'
          : busy
            ? 'Checking…'
            : active
              ? 'Save & Post'
              : exceeded
                ? 'Save draft for review'
                : 'Save draft';

  async function post(input: DirectVoucherInput) {
    if (submitting.current) throw new ApiError(409, 'WORKFLOW_POSTING_UNRESOLVED');
    submitting.current = true;
    setProcessing(true);
    try {
      return await submit(input);
    } finally {
      submitting.current = false;
      setProcessing(false);
    }
  }
  async function submit(input: DirectVoucherInput) {
    const send = (payload: DirectVoucherInput) =>
      erp<DirectVoucherResult>(generation, path, scope, {}, { method: 'POST', body: payload });
    const original = pending.current ?? input;
    if (complete) throw new ApiError(409, 'WORKFLOW_IDEMPOTENCY_MISMATCH');
    const result = await resolvePosting(input, pending, send, setChecking);
    if (!postedIdentifiers(result)) {
      pending.current = original;
      setChecking(true);
      throw new ApiError(409, 'WORKFLOW_POSTING_UNRESOLVED');
    }
    pending.current = null;
    setComplete(true);
    await refreshAfterChange(path, true);
    return result;
  }
  return {
    active: active || checking,
    splitPayments: options.data?.splitPayments === true,
    routed: exceeded || options.data?.approvalKinds?.includes(kind) === true,
    busy,
    label,
    post,
    accounts: options.data?.accounts,
  };
}
function postedIdentifiers(value: DirectVoucherResult | null | undefined) {
  return !!(value?.journalId && value.workflowId && value.journalNumber);
}
