'use client';

import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react';
import { ticketSaleDraftSchema, type TicketLookups, type TicketSaleDraft } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { Notice, Panel } from '@/shared/ui';

const settlementSchema = ticketSaleDraftSchema
  .pick({ supplierId: true, settlementReference: true, backdateReason: true })
  .partial({ supplierId: true });

export function SaleSettlementDialog({
  draft,
  suppliers,
  supplierOptional,
  backdated,
  close,
  save,
}: {
  draft: TicketSaleDraft;
  suppliers: TicketLookups['suppliers'];
  supplierOptional: boolean;
  backdated: boolean;
  close: () => void;
  save: (
    settlement: Pick<TicketSaleDraft, 'supplierId' | 'settlementReference' | 'backdateReason'>,
  ) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdateHint = useId();
  const [issue, setIssue] = useState('');

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  function dismiss() {
    dialog.current?.close();
    close();
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const supplierId = fields.get('supplierId');
    const reason = fields.get('backdateReason');
    const parsed = settlementSchema.safeParse({
      supplierId: supplierId === '' ? undefined : (supplierId ?? undefined),
      settlementReference: fields.get('settlementReference'),
      backdateReason: backdated
        ? typeof reason === 'string'
          ? reason.trim() || undefined
          : undefined
        : draft.backdateReason,
    });
    if (!parsed.success) {
      setIssue(
        parsed.error.issues[0]?.path[0] === 'supplierId'
          ? 'Select a supplier.'
          : parsed.error.issues[0]?.path[0] === 'backdateReason'
            ? 'Enter at least 10 characters for the backdate reason.'
            : 'Enter a settlement reference.',
      );
      return;
    }
    dismiss();
    save(parsed.data);
  }

  return (
    <dialog
      ref={dialog}
      className="native-dialog sale-settlement-dialog"
      aria-label="Supplier settlement"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <Panel title="Supplier settlement">
        <form className="stack panel-body" onSubmit={submit}>
          {issue && <Notice title={issue} tone="error" />}
          <label>
            Supplier
            <select
              name="supplierId"
              aria-label="Supplier"
              required={!supplierOptional}
              defaultValue={draft.supplierId ?? ''}
            >
              <option value="">
                {supplierOptional ? 'Select before submission' : 'Select supplier'}
              </option>
              {suppliers.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.code} · {supplier.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Settlement reference
            <input
              name="settlementReference"
              defaultValue={draft.settlementReference}
              required
              maxLength={100}
            />
          </label>
          {backdated && (
            <label>
              Backdate reason
              <input
                name="backdateReason"
                aria-label="Backdate reason"
                aria-describedby={backdateHint}
                defaultValue={draft.backdateReason}
                minLength={10}
                maxLength={500}
              />
              <span id={backdateHint} className="muted">
                Required before accounting review.
              </span>
            </label>
          )}
          <div className="actions">
            <Button type="button" variant="outline" onClick={dismiss}>
              Back
            </Button>
            <Button type="submit">Save draft</Button>
          </div>
        </form>
      </Panel>
    </dialog>
  );
}
