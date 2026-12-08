'use client';

import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { ticketSaleDraftSchema, type TicketLookups, type TicketSaleDraft } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { Notice, Panel } from '@/shared/ui';

const settlementSchema = ticketSaleDraftSchema
  .pick({ supplierId: true, settlementReference: true })
  .partial({ supplierId: true });

export function SaleSettlementDialog({
  draft,
  suppliers,
  supplierOptional,
  close,
  save,
}: {
  draft: TicketSaleDraft;
  suppliers: TicketLookups['suppliers'];
  supplierOptional: boolean;
  close: () => void;
  save: (settlement: Pick<TicketSaleDraft, 'supplierId' | 'settlementReference'>) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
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
    const parsed = settlementSchema.safeParse({
      supplierId: fields.get('supplierId') || undefined,
      settlementReference: fields.get('settlementReference'),
    });
    if (!parsed.success) {
      setIssue(
        parsed.error.issues[0]?.path[0] === 'supplierId'
          ? 'Select a supplier.'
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
