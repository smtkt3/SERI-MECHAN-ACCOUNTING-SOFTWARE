'use client';
import { useId, useRef, useState } from 'react';
import type { TicketRefundRecord } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { exact } from '@/shared/format';

// A draft can be saved with narrower permissions than those needed to post it.
export function canDirectTicket(permissions: readonly string[], kind: OwnerConfirmation['kind']) {
  return [
    'travel.ticketing.read',
    'travel.ticketing.cost',
    'travel.ticketing.post',
    'accounting.journal.post',
    kind === 'refund' ? 'travel.ticketing.draft' : 'travel.ticketing.correct',
  ].every((permission) => permissions.includes(permission));
}

export interface OwnerConfirmation {
  kind: 'refund' | 'supplier_correction';
  amount: string;
  reason: string;
}

interface Context {
  disabled: boolean;
  confirm: (intent: OwnerConfirmation) => Promise<void>;
}

export function OwnerRefund({ saved, ...context }: Context & { saved: TicketRefundRecord }) {
  const values = saved.breakdown;
  if (!values) return <small>Save the refund amounts before posting.</small>;
  return (
    <OwnerPost
      {...context}
      key={saved.id + '/' + String(saved.version)}
      kind="refund"
      currency={saved.currency}
      reference={saved.receiptNumber + ' · ' + saved.billedTo}
      reason={saved.draft.pricing?.plan?.reason}
      amount={values.netCredit}
      effects={[
        ['Credit against due', values.dueOffset],
        ['Payout now', values.paidNow ?? values.payout],
        ...(values.held ? [['Held for customer', values.held] as const] : []),
        ['Remaining due', values.dueAfter],
        ['Supplier credit', values.supplierCredit],
      ]}
    />
  );
}

export function OwnerPost({
  disabled,
  confirm,
  kind,
  reference,
  currency,
  amount,
  reason,
  effects,
}: Context & {
  kind: OwnerConfirmation['kind'];
  currency: string;
  amount: string;
  reason?: string | undefined;
  reference: string;
  effects: readonly (readonly [string, string])[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [note, setNote] = useState('');
  const [working, setWorking] = useState(false);
  const fixed = (reason?.trim().length ?? 0) >= 3 ? reason?.trim() : undefined;
  const why = fixed ?? note.trim();
  const refund = kind === 'refund';
  const action = refund ? 'Post refund' : 'Post correction';
  return (
    <>
      <Button
        type="button"
        disabled={disabled || working}
        onClick={() => dialog.current?.showModal()}
      >
        {action}
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby={title}
        className="m-auto w-[min(27rem,94vw)] rounded-xl bg-white p-5 shadow-xl backdrop:bg-slate-950/40"
      >
        <div className="stack">
          <div>
            <small>Approval OFF · Direct posting</small>
            <h2 className="text-lg font-semibold" id={title}>
              {refund ? 'Confirm refund' : 'Confirm supplier payment correction'}
            </h2>
            <p className="break-words">{reference}</p>
          </div>
          <dl className="divide-y divide-slate-200">
            {[[refund ? 'Customer credit' : 'Payment reversed', amount] as const, ...effects].map(
              ([label, value]) => (
                <div key={label} className="flex justify-between gap-4 py-2">
                  <dt>{label}</dt>
                  <dd className="font-semibold tabular-nums">
                    {currency} {exact(value)}
                  </dd>
                </div>
              ),
            )}
          </dl>
          {fixed ? (
            <p className="break-words">
              <strong>Reason</strong> · {fixed}
            </p>
          ) : (
            <label>
              {refund ? 'Reason for refund' : 'Reason for correction'}
              <input
                value={note}
                maxLength={500}
                onChange={(e) => {
                  setNote(e.target.value);
                }}
              />
            </label>
          )}
          <p>
            {refund
              ? 'This posts the saved refund immediately.'
              : 'This restores the original payment accounts and reopens the supplier payable.'}{' '}
            No second reviewer is required.
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => dialog.current?.close()}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={disabled || working || why.length < 3}
              onClick={() => {
                setWorking(true);
                dialog.current?.close();
                void confirm({ kind, amount, reason: why }).finally(() => {
                  setWorking(false);
                });
              }}
            >
              Confirm and post
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
}
