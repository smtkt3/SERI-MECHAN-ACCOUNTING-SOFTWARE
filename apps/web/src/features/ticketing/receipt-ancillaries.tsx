'use client';
import { DecimalInput } from '@/shared/decimal-input';
import { AgencyFeeField, useFeePrice } from '@/shared/agency-fee-field';
import { clearFieldIssue, showFormIssues, type FormIssue } from '@/shared/form-validation';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ancillaryTypes,
  receiptAncillarySchema,
  type ReceiptAncillary,
  type TicketSaleDraft,
} from '@erp/contracts';
import { PurchaseSource, type Purchase } from './purchase-source';
import { Button } from '@erp/ui/button';
import { Luggage, Trash2, X } from 'lucide-react';
import { summaryMoney } from '@/shared/format';
import { serviceTotals } from './ancillary-pricing';
import './receipt-ancillaries.css';

type Lines = TicketSaleDraft['lines'];
export interface AncillarySelection {
  passenger?: number;
  item?: number;
}
export function ServiceEditor({
  target,
  lines,
  currency,
  close,
  apply,
}: {
  target: AncillarySelection;
  lines: Lines;
  currency: string;
  close: () => void;
  apply: (lines: Lines) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { passenger, item } = target;
  const initial =
    passenger !== undefined && item !== undefined
      ? lines[passenger]?.ancillaries?.[item]
      : undefined;
  const [selected, select] = useState(
    () => new Set(passenger !== undefined ? [passenger] : lines.length === 1 ? [0] : []),
  );
  const [filter, setFilter] = useState('');
  const [value, setValue] = useState<ReceiptAncillary>(
    initial ?? { service: 'Baggage', cost: '', sell: '', agencyFee: '' },
  );
  const pricing = useFeePrice(value, ({ cost, sell, agencyFee }) => {
    setValue({ ...value, cost, sell, agencyFee: agencyFee ?? '0' });
  });
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(40);
  const parsed = receiptAncillarySchema.safeParse({
    ...value,
    details: value.details?.trim() ? value.details.trim() : undefined,
    reference: value.reference?.trim() ? value.reference.trim() : undefined,
    agencyFee: value.agencyFee || '0',
  });
  const total = parsed.success ? serviceTotals([parsed.data], selected.size) : undefined;
  const labels = lines.map((line, i) =>
    [String(i + 1) + '.', line.passenger || 'Passenger ' + String(i + 1), line.ticketNumber]
      .join(' ')
      .trim(),
  );
  const matches = labels
    .map((label, index) => ({ label, index }))
    .filter(({ label }) => label.toLowerCase().includes(filter.trim().toLowerCase()));
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  function save(form: HTMLFormElement) {
    const issues: FormIssue[] = [];
    if (!selected.size)
      issues.push({ field: 'passengers', message: 'Select at least one passenger.' });
    if (!parsed.success) {
      for (const err of parsed.error.issues) {
        if (!err.path.length) {
          const keys = err.message === 'Describe the service.' ? ['details'] : ['cost', 'sell'];
          for (const field of keys) issues.push({ field, message: err.message });
        } else
          issues.push({
            field: err.path,
            message: ['cost', 'sell', 'agencyFee'].includes(String(err.path[0]))
              ? 'Enter an amount or zero.'
              : err.message,
          });
      }
    }
    if (!parsed.success || issues.length) {
      setError(showFormIssues(form, issues)[0]?.message ?? '');
      return;
    }
    setError('');
    const service = parsed.data;
    for (const i of selected) {
      const conflict = lines[i]?.ancillaries?.some(
        (a, k) =>
          k !== item &&
          (service.reference
            ? a.reference?.toUpperCase() === service.reference.toUpperCase()
            : !a.reference &&
              a.service === service.service &&
              a.details === service.details &&
              a.purchaseSourceId === service.purchaseSourceId &&
              a.sell === service.sell &&
              a.cost === service.cost &&
              a.agencyFee === service.agencyFee),
      );
      if (conflict) {
        showFormIssues(form, [
          {
            field: service.reference ? 'reference' : 'details',
            message:
              'Already added for ' +
              (labels[i] ?? 'this passenger') +
              '. Check the reference or details.',
          },
        ]);
        return;
      }
    }
    apply(
      lines.map((line, i) => {
        if (!selected.has(i)) return line;
        const items = [...(line.ancillaries ?? [])];
        items[item ?? items.length] = service;
        return { ...line, ancillaries: items };
      }),
    );
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="native-dialog ancillary-dialog"
      aria-labelledby="ancillary-heading"
      onClose={close}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          save(e.currentTarget);
        }}
      >
        <header>
          <h2 id="ancillary-heading">
            <Luggage size={18} />
            {initial ? 'Edit ancillary' : 'Add ancillary'}
          </h2>
          <Button type="button" variant="ghost" aria-label="Close ancillary" onClick={close}>
            <X size={16} />
          </Button>
        </header>
        {passenger !== undefined || lines.length === 1 ? (
          <strong>{labels[passenger ?? 0]}</strong>
        ) : (
          <fieldset>
            <legend>
              Passengers · {selected.size} of {lines.length}
            </legend>
            <div className="ancillary-tools">
              <label>
                <input
                  type="checkbox"
                  data-validation-field="passengers"
                  aria-label="All passengers"
                  checked={selected.size === lines.length}
                  onChange={(e) => {
                    select(new Set(e.target.checked ? lines.map((_, i) => i) : []));
                  }}
                />{' '}
                All passengers
              </label>
              <input
                type="search"
                aria-label="Find passenger"
                placeholder="Name or ticket number"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setLimit(40);
                }}
              />
            </div>
            <div className="ancillary-passengers">
              {matches.slice(0, limit).map(({ label, index }) => (
                <label key={index}>
                  <input
                    type="checkbox"
                    checked={selected.has(index)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(index);
                      else next.delete(index);
                      const all = dialog.current?.querySelector<HTMLInputElement>(
                        '[data-validation-field="passengers"]',
                      );
                      if (next.size && all) clearFieldIssue(all);
                      select(next);
                    }}
                  />
                  {label}
                </label>
              ))}
              {!matches.length && <span>No matching passengers</span>}
              {matches.length > limit && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setLimit(limit + 40);
                  }}
                >
                  Show more
                </Button>
              )}
            </div>
          </fieldset>
        )}
        <div className="ancillary-grid">
          <label>
            Service
            <select
              data-validation-field="service"
              value={value.service}
              onChange={(e) => {
                setValue({ ...value, service: e.target.value as ReceiptAncillary['service'] });
              }}
            >
              {ancillaryTypes.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Details
            <input
              data-validation-field="details"
              value={value.details ?? ''}
              placeholder="e.g. 20 kg · KUL–DAC"
              maxLength={160}
              onChange={(e) => {
                setValue({ ...value, details: e.target.value });
              }}
            />
          </label>
          <PurchaseSource
            value={value}
            onChange={(next: Purchase) => {
              setValue({ ...value, ...next });
            }}
          />
          <label style={{ gridColumn: '1 / -1' }}>
            EMD / reference
            <input
              data-validation-field="reference"
              value={value.reference ?? ''}
              maxLength={80}
              onChange={(e) => {
                setValue({ ...value, reference: e.target.value });
              }}
            />
          </label>
          {(['cost', 'sell'] as const).map((k, i) => (
            <label key={k}>
              {['Cost', 'Sell price'][i]} *
              <DecimalInput
                aria-label={'Ancillary ' + k}
                data-validation-field={k}
                value={k === 'sell' ? pricing.gross : value.cost}
                placeholder="0.00"
                onChange={(e) => {
                  pricing.change(k, e.target.value);
                }}
              />
            </label>
          ))}
          <AgencyFeeField {...pricing.field} label="Ancillary agency fee" />
        </div>
        <small>Prices in {currency} per passenger · Agency fee included in sell price</small>
        {error && <div role="alert">{error}</div>}
        <footer>
          <div aria-live="polite">
            {selected.size} selected · Total{' '}
            <strong>
              {currency} {total ? summaryMoney(total.charge, currency) : '—'}
            </strong>
            {total && (
              <small>
                Cost {summaryMoney(total.cost, currency)} · Fees included{' '}
                {summaryMoney(total.fee, currency)}
              </small>
            )}
          </div>
          <Button type="submit">{initial ? 'Update service' : 'Apply ancillary'}</Button>
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}

export function ServiceLines({
  lines,
  offset,
  currency,
  edit,
  remove,
}: {
  lines: Lines;
  offset: number;
  currency: string;
  edit?: (target: AncillarySelection) => void;
  remove: (line: number, items: ReceiptAncillary[]) => void;
}) {
  const count = lines.reduce((n, line) => n + (line.ancillaries?.length ?? 0), 0);
  if (!count) return null;
  return (
    <details className="ancillary-lines" open={count <= 4}>
      <summary>Ancillaries · {count} on this page</summary>
      <div>
        {lines.map((l, i) =>
          l.ancillaries?.map((a, k) => (
            <div key={String(i) + '-' + String(k)}>
              <span>
                {offset + i + 1}. {l.passenger || 'Passenger'}
              </span>
              <strong>{a.service}</strong>
              <span>{[a.details, a.reference, a.merchant].filter(Boolean).join(' · ')}</span>
              <span>
                {currency} {summaryMoney(serviceTotals([a]).charge, currency)}
              </span>
              {edit && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      edit({ passenger: offset + i, item: k });
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={'Remove ' + a.service + ' from passenger ' + String(offset + i + 1)}
                    onClick={() => {
                      remove(offset + i, l.ancillaries?.filter((_, j) => j !== k) ?? []);
                    }}
                  >
                    <Trash2 size={14} />
                  </Button>
                </>
              )}
            </div>
          )),
        )}
      </div>
    </details>
  );
}
