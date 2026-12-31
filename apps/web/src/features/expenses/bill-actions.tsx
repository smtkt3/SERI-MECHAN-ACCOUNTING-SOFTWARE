import { useState } from 'react';
import type { ExpenseItem, ExpensePlan, ExpenseCommand } from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { DecimalInput } from '@/shared/decimal-input';
import { available } from './model';
import { paymentReady } from './register-model';

export type Save = (cmd: ExpenseCommand) => void;
export type StartPayment = (i: ExpenseItem, amount: string, payee: string) => void;
export type EditIntent = 'edit' | 'copy' | 'renew';

export function confirmChange(
  plan: ExpensePlan,
  item: ExpenseItem | undefined,
  save: Save,
  action: 'pause' | 'resume' | 'cancel' | 'skip' | 'restore',
) {
  const cycle = action === 'skip' || action === 'restore';
  const target = cycle ? item : plan;
  if (!target) return;
  const verb = {
    pause: 'Pause',
    resume: 'Resume',
    cancel: 'Cancel future payments for',
    skip: 'Skip',
    restore: 'Restore',
  }[action];
  if (
    !window.confirm(
      verb +
        ' ' +
        plan.rule.name +
        '? ' +
        (cycle && item
          ? 'Only the bill due ' + item.due + ' will change.'
          : 'Only future unpaid bills will change.'),
    )
  )
    return;
  save({ action, operationId: crypto.randomUUID(), id: target.id, version: target.version });
}

export function BillPayment({
  item,
  busy,
  pay,
}: {
  item: ExpenseItem;
  busy: boolean;
  pay: StartPayment;
}) {
  const r = item.rule;
  const [value, setValue] = useState(available(item).toFixed());
  const [payee, typePayee] = useState(r.vendor);
  const valid =
    /^(?:0|[1-9]\d{0,13})(?:\.\d{1,4})?$/.test(value) &&
    dec(value).gt(0) &&
    dec(value).lte(available(item));

  if (!paymentReady(item)) return null;
  return (
    <div className="expense-actions">
      {!r.vendor && (
        <label>
          Payee for voucher
          <input
            value={payee}
            maxLength={120}
            onChange={(e) => {
              typePayee(e.target.value);
            }}
          />
        </label>
      )}
      <label>
        Pay now
        <DecimalInput
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
          }}
        />
      </label>
      <Button
        disabled={busy || !valid || !payee.trim()}
        onClick={() => {
          pay(item, value, payee.trim());
        }}
      >
        Open Payment Voucher
      </Button>
      {!valid && (
        <small role="alert">Enter an amount above zero, up to the unreserved balance.</small>
      )}
      <small>Enter the amount to settle now. The remaining balance stays open.</small>
    </div>
  );
}
