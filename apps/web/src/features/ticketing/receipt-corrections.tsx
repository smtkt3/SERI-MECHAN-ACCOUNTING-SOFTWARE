'use client';
import { AncillaryCorrection, ReissuePrice, reissueQuote } from './service-pricing';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, History, PencilLine, X } from 'lucide-react';
import {
  correctionChangeSchema,
  receiptEffectSchema,
  type CorrectionChange,
  type ReceiptEffect,
  type ReceiptControlReport,
  type TicketDetail,
  type TicketSaleDraft,
  type ReceiptAncillary,
  type TicketLookups,
  type TicketReceiptDraft,
} from '@erp/contracts';
import { ticketPrices } from './ancillary-pricing';
import {
  parseFinancialDecimal,
  subtractFinancialDecimals,
  formatFixedDecimal,
} from '@erp/financial-math';
import { PurchaseSource, type Purchase } from './purchase-source';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { erp, ApiError } from '@/shared/api';
import { DecimalInput } from '@/shared/decimal-input';
import { accountingDay, eventTime, exact } from '@/shared/format';
import { Failure, Notice, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { TicketFeedback, ticketPath, totalMoney, useTicketCommand } from './ticketing-data';
import { TenderRows } from './receipt-voucher-fields';
import { correctionTender } from './posted-card';
import './receipt-corrections.css';

const path = ticketPath + '/receipt-controls';
interface Choice {
  line?: number;
  label: string;
  change: CorrectionChange;
}
type Payments = TicketReceiptDraft['payments'];
const names: Record<string, string> = {
  cost: 'Cost',
  sell: 'Selling price',
  agencyFee: 'Agency fee',
  fareDifference: 'Fare difference',
  taxDifference: 'Tax difference',
  airlinePenalty: 'Airline penalty',
  penaltyBearer: 'Penalty paid by',
};
const diff = (a: string, b: string) => formatFixedDecimal(subtractFinancialDecimals(a, b), 4);
function choicesFor(detail: TicketDetail): Choice[] {
  const out: Choice[] = [];
  if (detail.draft.kind !== 'sale') return out;
  detail.draft.lines.forEach((ticket, line) => {
    const prefix = 'Ticket ' + String(line + 1) + ' · ' + ticket.passenger + ' · ';
    const extras = ticket.ancillaries ?? [];
    const later = (detail.receiptEdit?.changes ?? []).flatMap(({ service, version }) =>
      service?.lineIndex === line ? [{ service, version }] : [],
    );
    if (ticket.cost)
      out.push({
        label: prefix + 'Fare',
        change: {
          kind: 'fare',
          ...(ticket.pricing && { pricing: ticket.pricing }),
          line,
          sell: diff(
            ticket.sell,
            totalMoney([
              ...extras.flatMap((x) => [x.sell, x.agencyFee]),
              ...later.map((x) => x.service.sellDelta),
            ]),
          ),
          cost: diff(
            ticket.cost,
            totalMoney([
              ...extras.map((x) => x.cost ?? '0'),
              ...later.map((x) => x.service.costDelta),
            ]),
          ),
        },
      });
    extras.forEach((x, index) => {
      if (x.cost !== undefined)
        out.push({
          label: prefix + x.service + ' · ' + (x.reference ?? String(index + 1)),
          change: { kind: 'included', index, line, charge: { ...x, cost: x.cost } },
        });
    });
    for (const { service, version } of later) {
      const charge = Object.fromEntries(
        Object.entries(service).filter(
          ([k]) => !['issuer', 'lineIndex', 'sellDelta', 'costDelta'].includes(k),
        ),
      );
      const parsed = correctionChangeSchema.safeParse({ kind: 'service', version, charge });
      if (parsed.success)
        out.push({
          label:
            prefix +
            (service.kind === 'ancillary'
              ? service.service + ' · ' + service.reference
              : 'Reissue · ' + service.linkedTicket),
          line,
          change: parsed.data,
        });
    }
  });
  for (const v of detail.paymentHistory ?? []) {
    const rows = detail.receiptEdit?.payments?.filter((x) => x.voucherId === v.id) ?? [];
    if (!rows.length || rows.some((x) => !x.accountId || !x.editable)) continue;
    const payments: Payments = rows.map((x) => correctionTender(x, detail.document.currency));
    out.push({
      label: 'Payment · ' + v.reference + ' · ' + exact(v.amount),
      change: { kind: 'payment', voucherId: v.id, payments },
    });
  }
  return out;
}
function fieldValue(label: string, v: string | null) {
  if (!v) return '—';
  if (label === 'Payment')
    return v.replace(
      /(MYR|BDT) ([0-9.]+)/g,
      (_m: string, c: string, n: string) => c + ' ' + exact(n),
    );
  return /price|cost|amount|tax|fee|penalty|difference|sell/i.test(label) ? exact(v) : v;
}
function Fields({ fields }: { fields: ReceiptEffect['fields'] }) {
  return (
    <div className="rc-fields">
      {fields.map((field, index) => (
        <div key={index}>
          <strong>
            {field.label.replace(
              /(fareDifference|taxDifference|airlinePenalty|agencyFee|penaltyBearer)/g,
              (key) => names[key] ?? key,
            )}
          </strong>
          <span>{fieldValue(field.label, field.before)}</span>
          <ArrowRight size={14} />
          <span>{fieldValue(field.label, field.after)}</span>
        </div>
      ))}
    </div>
  );
}
function Effect({ effect: e }: { effect: ReceiptEffect }) {
  return (
    <div className="stack">
      <Fields fields={e.fields} />
      <div className="table-region">
        <table>
          <thead>
            <tr>
              <th>{e.currency}</th>
              <th>Before</th>
              <th>After</th>
              <th>Change</th>
            </tr>
          </thead>
          <tbody>
            {(['sell', 'cost', 'paid', 'balance'] as const).map((k, i) => (
              <tr key={k}>
                <th>{['Selling', 'Cost', 'Collected', 'Balance'][i]}</th>
                <td>{exact(e.before[k])}</td>
                <td>
                  <strong>{exact(e.after[k])}</strong>
                </td>
                <td>{exact(diff(e.after[k], e.before[k]))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {e.after.balance.startsWith('-') && (
        <Notice title={'Customer credit · ' + e.currency + ' ' + exact(e.after.balance.slice(1))}>
          No money will be paid out.
        </Notice>
      )}
      <div>
        <b>Reason</b> · {e.reason}
      </div>
      <div className="muted">Posting date · {accountingDay(e.date)}</div>
      {e.review && (
        <Notice title="Independent review required" tone="warning">
          {e.flags.join(' · ')}
        </Notice>
      )}
    </div>
  );
}
function CorrectionDialog({
  title,
  close,
  children,
  busy = false,
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  return (
    <dialog
      className="receipt-corrections"
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="rc-heading">
        <h2>{title}</h2>
        <Button
          aria-label="Close corrections"
          variant="ghost"
          type="button"
          disabled={busy}
          onClick={close}
        >
          <X size={16} />
        </Button>
      </div>
      <div className="rc-body stack">{children}</div>
    </dialog>
  );
}
type Sale = TicketSaleDraft;
type Row = Sale['lines'][number];

// Intermediate input such as an empty charge must not interrupt the subtotal render.
// Submit always validates the original, unmodified text.
function forTotals(x: ReceiptAncillary): ReceiptAncillary {
  return {
    ...x,
    sell: totalMoney([x.sell]),
    cost: totalMoney([x.cost]),
    agencyFee: totalMoney([x.agencyFee]),
  };
}
function normalized(value: unknown, key = ''): unknown {
  if (typeof value === 'string' && (key === 'amount' || (names[key] && key !== 'penaltyBearer'))) {
    try {
      return formatFixedDecimal(parseFinancialDecimal(value), 4);
    } catch {
      return value;
    }
  }
  return value;
}

export function usePostedEdit(
  detail: TicketDetail | undefined,
  collect: boolean,
  dirty: (v: boolean) => void,
) {
  const [original] = useState(() =>
    detail ? choicesFor(detail).filter((x) => x.change.kind !== 'payment' || collect) : [],
  );
  const [edits, setEdits] = useState(original);
  const [preview, setPreview] = useState<{ changes: CorrectionChange[]; reason: string }>();
  const [fare] = useState(
    () =>
      new Map(
        original.flatMap(({ change }) =>
          change.kind === 'fare' ? [[change.line, change] as const] : [],
        ),
      ),
  );
  const settled = detail?.receiptEdit?.supplierSettled;
  function prepare(line: Row, i: number) {
    const f = fare.get(i);
    return f ? { ...line, cost: f.cost, sell: f.sell } : ticketPrices(line, 'exclude');
  }
  function replace(index: number, change: CorrectionChange) {
    setEdits((old) => old.map((it, i) => (i === index ? { ...it, change } : it)));
    dirty(true);
  }
  const later = new Map<number, { cost: string; sell: string; tax: string }>();
  const payments: string[] = [];
  const editable = new Set<string>();
  const extras: ReceiptAncillary[] = [];
  const included = new Map<number, ReceiptAncillary[]>();
  for (const { change, line } of edits) {
    if (change.kind === 'payment') {
      editable.add(change.voucherId);
      for (const row of change.payments) payments.push(row.amount);
    } else if (change.kind === 'included') {
      const items = included.get(change.line) ?? [];
      items[change.index] = forTotals(change.charge);
      included.set(change.line, items);
    } else if (change.kind === 'service' && line !== undefined) {
      const charge = change.charge;
      const prev = later.get(line);
      const tax = charge.kind === 'reissue' ? charge.taxDifference : '0';
      const cost =
        charge.kind === 'reissue'
          ? totalMoney([charge.fareDifference, tax, charge.airlinePenalty])
          : charge.cost;
      const sell =
        charge.kind === 'reissue'
          ? totalMoney([
              charge.fareDifference,
              tax,
              charge.penaltyBearer === 'customer' ? charge.airlinePenalty : '0',
            ])
          : charge.sell;
      if (charge.kind === 'ancillary') extras.push(forTotals(charge));
      later.set(line, {
        sell: totalMoney([prev?.sell ?? '0', sell, charge.agencyFee]),
        cost: totalMoney([prev?.cost ?? '0', cost]),
        tax: totalMoney([prev?.tax ?? '0', tax]),
      });
    }
  }
  const locked = detail?.paymentHistory?.filter((x) => !editable.has(x.id)) ?? [];
  const paid = totalMoney([...payments, ...locked.map((x) => x.amount)]);
  function withIncluded(line: Row, i: number) {
    const items = included.get(i);
    return items ? { ...line, ancillaries: items } : line;
  }
  function gross(line: Row, i: number) {
    const base = ticketPrices(withIncluded(line, i), 'include');
    const extra = later.get(i);
    return extra
      ? {
          ...base,
          sell: totalMoney([base.sell, extra.sell]),
          cost: totalMoney([base.cost, extra.cost]),
        }
      : base;
  }
  function changes(draft: Sale) {
    return edits.flatMap(({ change }, i) => {
      let next = change;
      if (change.kind === 'fare') {
        const row = draft.lines[change.line];
        if (!row) throw new Error('Ticket missing');
        next = {
          ...change,
          sell: row.sell,
          cost: row.cost,
          ...(row.pricing && { pricing: row.pricing }),
        };
      }
      const before = original[i]?.change;
      return JSON.stringify(before, (k, v: unknown) => normalized(v, k)) ===
        JSON.stringify(next, (k, v: unknown) => normalized(v, k))
        ? []
        : [next];
    });
  }
  const reissues = edits.flatMap(({ change }) =>
    change.kind === 'service' && change.charge.kind === 'reissue' ? [change.charge] : [],
  );
  const reissueSell = totalMoney(
    reissues.flatMap((x) => [
      x.fareDifference,
      x.taxDifference,
      x.penaltyBearer === 'customer' ? x.airlinePenalty : '0',
      x.agencyFee,
    ]),
  );
  const taxDifference = diff(
    totalMoney(reissues.map((x) => x.taxDifference)),
    totalMoney(
      original.flatMap(({ change }) =>
        change.kind === 'service' && change.charge.kind === 'reissue'
          ? [change.charge.taxDifference]
          : [],
      ),
    ),
  );
  return {
    original,
    edits,
    replace,
    settled,
    settledLines: detail?.receiptEdit?.settledLines,
    locked,
    paid,
    prepare,
    changes,
    gross,
    withIncluded,
    extras,
    reissueFee: totalMoney(reissues.map((x) => x.agencyFee)),
    reissueSell: reissues.length ? reissueSell : undefined,
    taxDifference,
    preview,
    setPreview,
  };
}
type PostedEdit = ReturnType<typeof usePostedEdit>;

export function PostedPayments({
  edit,
  base,
  currency,
  day,
  focus,
}: {
  edit: PostedEdit;
  base: string;
  currency: string;
  day: string;
  focus?: string;
}) {
  useEffect(() => {
    if (focus) document.getElementById('payment-' + focus)?.scrollIntoView({ block: 'center' });
  }, [focus]);
  if (!edit.edits.some((x) => x.change.kind === 'payment') && !edit.locked.length)
    return (
      <p className="muted">No payment recorded. Use Receive payment to collect a new amount.</p>
    );
  return (
    <div className="rc-payments">
      {edit.edits.map(({ label, change }, i) => {
        if (change.kind !== 'payment') return null;
        const prior = edit.original[i]?.change;
        if (prior?.kind !== 'payment') return null;
        const undo = !change.payments.length;
        return (
          <details
            key={change.voucherId}
            className="sale-payment-plan ticket-rail-disclosure"
            id={'payment-' + change.voucherId}
            data-validation-scope={'voucher.' + change.voucherId}
            open={!focus || focus === change.voucherId}
          >
            <summary>{label}</summary>
            {prior.payments.some((row) => row.card) ? (
              <small className="posted-card-note">Captured card payments are read-only.</small>
            ) : (
              <label className="rc-checkbox">
                <input
                  type="checkbox"
                  checked={undo}
                  onChange={(e) => {
                    edit.replace(i, {
                      ...change,
                      payments: e.target.checked ? [] : prior.payments,
                    });
                  }}
                />
                Undo this entire payment
              </label>
            )}
            {undo ? (
              <Notice title="Reverse all rows of this voucher" tone="warning">
                This reopens the amount due after approval. It does not send money to a bank.
              </Notice>
            ) : (
              <TenderRows
                rows={change.payments}
                preservePayment
                balance={totalMoney(prior.payments.map((x) => x.amount))}
                currency={currency}
                accountingDate={day}
                valueDate={day}
                base={base}
                onRows={(payments) => {
                  edit.replace(i, { ...change, payments });
                }}
              />
            )}
          </details>
        );
      })}
      {edit.locked.map((v) => (
        <div key={v.id} className="muted">
          {v.reference} · {currency} {exact(v.amount)} · Read-only payment
        </div>
      ))}
    </div>
  );
}

export function PostedServices({
  edit,
  start,
  end,
}: {
  edit: PostedEdit;
  start: number;
  end: number;
}) {
  return (
    <>
      {edit.edits.map(({ label, change, line }, i) => {
        if (change.kind !== 'included' && change.kind !== 'service') return null;
        const n = change.kind === 'included' ? change.line : line;
        if (n === undefined || n < start || n >= end) return null;
        const locked =
          (edit.settledLines?.includes(n) ?? edit.settled) &&
          !('purchaseSourceId' in change.charge && change.charge.purchaseSourceId);
        const update = (key: string, value: string) => {
          if (change.kind === 'service')
            edit.replace(i, { ...change, charge: { ...change.charge, [key]: value } });
          else edit.replace(i, { ...change, charge: { ...change.charge, [key]: value } });
        };
        return (
          <details
            className="rc-record"
            key={i}
            data-validation-scope={'lines.' + String(n) + '.services.' + String(i)}
          >
            <summary>{label}</summary>
            <div className="rc-grid">
              {(change.kind === 'included' || change.charge.kind === 'ancillary') && (
                <PurchaseSource
                  value={'purchaseSourceId' in change.charge ? change.charge : {}}
                  onChange={(next: Purchase) => {
                    if (change.kind === 'included')
                      edit.replace(i, { ...change, charge: { ...change.charge, ...next } });
                    else if (change.charge.kind === 'ancillary')
                      edit.replace(i, { ...change, charge: { ...change.charge, ...next } });
                  }}
                />
              )}
              {'sell' in change.charge ? (
                <AncillaryCorrection
                  locked={Boolean(locked)}
                  value={change.charge}
                  apply={(price) => {
                    if (change.kind === 'included')
                      edit.replace(i, { ...change, charge: { ...change.charge, ...price } });
                    else if (change.charge.kind === 'ancillary')
                      edit.replace(i, { ...change, charge: { ...change.charge, ...price } });
                  }}
                />
              ) : (
                <>
                  {Object.entries(change.charge)
                    .filter(([k]) => names[k] && k !== 'agencyFee')
                    .map(([k, v]) => (
                      <label key={k}>
                        {names[k]}
                        {k === 'penaltyBearer' ? (
                          <select
                            data-validation-field={'charge.' + k}
                            value={v}
                            onChange={(e) => {
                              update(k, e.target.value);
                            }}
                          >
                            <option value="agency">Agency</option>
                            <option value="customer">Customer</option>
                          </select>
                        ) : (
                          <DecimalInput
                            data-validation-field={'charge.' + k}
                            readOnly={
                              locked &&
                              ['fareDifference', 'taxDifference', 'airlinePenalty'].includes(k)
                            }
                            value={v}
                            onChange={(e) => {
                              update(k, e.target.value);
                            }}
                          />
                        )}
                      </label>
                    ))}
                  <ReissuePrice
                    correction
                    {...reissueQuote(
                      change.charge.fareDifference,
                      change.charge.taxDifference,
                      change.charge.airlinePenalty,
                      change.charge.penaltyBearer === 'agency',
                    )}
                    fee={change.charge.agencyFee}
                    onChange={(fee) => {
                      update('agencyFee', fee);
                    }}
                  />
                </>
              )}
            </div>
          </details>
        );
      })}
    </>
  );
}
export function ReviewReceipt({
  detail,
  changes,
  reason,
  close,
  complete,
}: {
  detail: TicketDetail;
  changes: CorrectionChange[];
  reason: string;
  close: () => void;
  complete: (message: string) => void;
}) {
  const { generation, scope } = useCompany();
  const [version] = useState(detail.document.version);
  const [effect, setEffect] = useState<ReceiptEffect>();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<unknown>();
  const command = useTicketCommand('receipt-control-' + detail.document.id);
  const query = useQueryClient();
  const stale = version !== detail.document.version;
  const [common] = useState(() => ({
    saleId: detail.document.id,
    expectedVersion: version,
    reason: reason.trim(),
    change: changes.length === 1 ? changes[0] : { kind: 'batch', changes },
  }));
  useEffect(() => {
    let current = true;
    void erp<{ effect: unknown }>(
      generation,
      path,
      scope,
      {},
      {
        method: 'POST',
        body: { ...common, action: 'preview', operationId: crypto.randomUUID() },
      },
    )
      .then((result) => {
        if (current) setEffect(receiptEffectSchema.parse(result.effect));
      })
      .catch((err: unknown) => {
        if (current) setError(err);
      });
    return () => {
      current = false;
    };
  }, [common, generation, scope]);
  const locked = command.working;
  const done = (status?: string) => {
    void query.invalidateQueries({ predicate: (q) => q.queryKey.includes(path) });
    complete(
      status === 'pending'
        ? 'Sent for independent review. Track it in Approvals.'
        : 'Receipt updated. Check the payment history and balance.',
    );
  };
  async function submit() {
    if (!effect || stale || locked) return;
    const result = await command.run('receipt-control', path, {
      ...common,
      action: 'submit',
      digest: effect.digest,
      duplicateConfirmed: confirm,
    });
    if (result) done(result.status);
  }
  return (
    <CorrectionDialog
      title={'Review correction · ' + (detail.document.documentNumber ?? 'Receipt')}
      busy={locked}
      close={close}
    >
      <TicketFeedback
        command={command}
        recover={(x) => {
          done(x.status);
        }}
      />
      {stale && (
        <Notice tone="warning" title="This receipt changed. Close and reopen it before saving." />
      )}
      {error instanceof ApiError && error.detail ? (
        <Notice tone="error" title={error.detail} />
      ) : (
        Boolean(error) && <Failure error={error} />
      )}
      {!effect && !error && <div role="status">Checking totals and payment accounts…</div>}
      {effect && (
        <>
          <Effect effect={effect} />
          {effect.duplicate && (
            <label className="rc-checkbox">
              <input
                type="checkbox"
                checked={confirm}
                onChange={(e) => {
                  setConfirm(e.target.checked);
                }}
              />
              A payment matches this amount, account and reference. I checked for a duplicate.
            </label>
          )}
        </>
      )}
      <div className="actions">
        <Button type="button" variant="outline" disabled={locked} onClick={close}>
          Back to editing
        </Button>
        <Button
          type="button"
          disabled={locked || stale || !effect || (effect.duplicate && !confirm)}
          onClick={() => void submit()}
        >
          {effect?.review ? 'Send for approval' : 'Confirm correction'}
        </Button>
      </div>
    </CorrectionDialog>
  );
}

function CorrectionPanel({ mode, base }: { mode: 'report' | 'review' | 'settings'; base: string }) {
  const { timezone } = useCompany();
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [status, setStatus] = useState('');
  const [prefs, setPrefs] = useState<{
    reviewPrices: boolean;
    reviewAccounts: boolean;
    revision: number;
  }>();
  const query = useCompanyQuery<ReceiptControlReport>(
    path,
    Object.fromEntries(Object.entries(filters).filter(([, v]) => !!v)),
  );
  const lookup = useCompanyQuery<TicketLookups>(ticketPath + '/lookups', {}, mode === 'report');
  const command = useTicketCommand('receipt-controls-' + mode);
  const data = query.data;
  if (query.error) return <Failure error={query.error} />;
  if (!data) return <Notice title="Checking corrections…" />;
  const rules = prefs ?? data;
  const update = async (input: object) => {
    const response = await command.run('receipt-control', path, input);
    if (response) {
      setStatus(
        response.status === 'approved'
          ? 'Approved. The original operator can now post the correction.'
          : response.status === 'posted'
            ? 'Correction posted.'
            : response.status === 'saved'
              ? 'Rules saved.'
              : 'Request updated.',
      );
      setPrefs(undefined);
      await query.refetch();
    }
  };
  const filter = (name: string, value: string) => {
    setFilters({ ...filters, [name]: value, before: '' });
  };
  return (
    <div className="stack panel-body">
      <TicketFeedback command={command} recover={() => void query.refetch()} />
      {status && <Notice title={status} />}
      {mode === 'settings' ? (
        <>
          <label className="rc-checkbox">
            <input
              type="checkbox"
              disabled={!data.canManage}
              checked={rules.reviewPrices}
              onChange={(e) => {
                setPrefs({ ...rules, reviewPrices: e.target.checked });
              }}
            />
            Require review for every fare, ancillary or reissue price correction
          </label>
          <label className="rc-checkbox">
            <input
              type="checkbox"
              disabled={!data.canManage}
              checked={rules.reviewAccounts}
              onChange={(e) => {
                setPrefs({ ...rules, reviewAccounts: e.target.checked });
              }}
            />
            Require review for every payment or receiving account change
          </label>
          <div className="muted">
            Prior-day sales, reduced collections, reversals, bank-reviewed payments and customer
            credits always require independent approval. Posting uses the current open day. Payment
            approval routing follows the supplier correction reviewer rules when configured.
          </div>
          {data.canManage && (
            <div>
              <Button
                type="button"
                disabled={!prefs || command.working}
                onClick={() =>
                  void update({
                    action: 'settings',
                    expectedRevision: rules.revision,
                    reviewPrices: rules.reviewPrices,
                    reviewAccounts: rules.reviewAccounts,
                  })
                }
              >
                Save correction rules
              </Button>
            </div>
          )}
        </>
      ) : mode === 'report' ? (
        <>
          <div className="rc-grid">
            <label>
              From
              <input
                type="date"
                value={filters.from ?? ''}
                onChange={(e) => {
                  filter('from', e.target.value);
                }}
              />
            </label>
            <label>
              To
              <input
                type="date"
                value={filters.to ?? ''}
                onChange={(e) => {
                  filter('to', e.target.value);
                }}
              />
            </label>
            <label>
              Staff
              <input
                type="search"
                value={filters.staff ?? ''}
                onChange={(e) => {
                  filter('staff', e.target.value);
                }}
              />
            </label>
            <label>
              Branch
              <select
                value={filters.branchId ?? ''}
                onChange={(e) => {
                  filter('branchId', e.target.value);
                }}
              >
                <option value="">All accessible branches</option>
                {lookup.data?.branches?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!data.items.length && <span>No corrections for this selection.</span>}
          {data.items.map((item) => (
            <details key={item.id} className="rc-record">
              <summary>
                {item.number} · {item.staff} · {item.branch} · {eventTime(item.at, timezone)}
              </summary>
              <div className="stack">
                <strong>{item.reason}</strong>
                <Fields fields={item.fields} />
                <WorkspaceLink className="text-link" href={base + '/ticketing/' + item.saleId}>
                  Open receipt
                </WorkspaceLink>
              </div>
            </details>
          ))}
          <div className="actions">
            {filters.before && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  filter('before', '');
                }}
              >
                Newest
              </Button>
            )}
            {data.items.length === 100 && (
              <Button
                type="button"
                onClick={() => {
                  setFilters({ ...filters, before: data.items.at(-1)?.id ?? '' });
                }}
              >
                Older corrections
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          {!data.requests.length && <span>No receipt corrections awaiting action.</span>}
          {data.requests.map((row) => {
            const act = (decision: string) =>
              void update({ action: 'decide', requestId: row.id, decision });
            return (
              <details className="rc-record" key={row.id}>
                <summary>
                  {row.effect.number} · {row.staff} · {eventTime(row.at, timezone)} · {row.state}
                </summary>
                <div className="stack">
                  <Effect effect={row.effect} />
                  {row.reviewers.length > 0 && <span>Reviewed by {row.reviewers.join(', ')}</span>}
                  {row.effect.duplicate && (
                    <Notice tone="warning" title="The operator confirmed a possible duplicate." />
                  )}
                  <div className="actions">
                    {row.canDecide && (
                      <>
                        <Button
                          disabled={command.working}
                          variant="outline"
                          onClick={() => {
                            act('reject');
                          }}
                        >
                          Reject
                        </Button>
                        <Button
                          disabled={command.working}
                          onClick={() => {
                            act('approve');
                          }}
                        >
                          Approve correction
                        </Button>
                      </>
                    )}
                    {row.own && (
                      <Button
                        disabled={command.working}
                        variant="outline"
                        onClick={() => {
                          act('withdraw');
                        }}
                      >
                        Withdraw
                      </Button>
                    )}
                    {row.canPost && (
                      <Button
                        disabled={command.working}
                        onClick={() => {
                          act('post');
                        }}
                      >
                        Post approved correction
                      </Button>
                    )}
                  </div>
                </div>
              </details>
            );
          })}
        </>
      )}
    </div>
  );
}
export function ReceiptControlPanel({
  mode,
  base = '',
}: {
  mode: 'settings' | 'review' | 'report';
  base?: string;
}) {
  const { caps, scope } = useCompany();
  const [open, setOpen] = useState(false);
  if (
    !['01937000-0000-7000-8001-000000000001', '019b4a00-0faa-7000-8001-000000004868'].includes(
      scope.companyId,
    ) ||
    !caps.permissions.includes('travel.ticketing.read') ||
    !caps.permissions.includes('travel.ticketing.cost')
  )
    return null;
  const panel = <CorrectionPanel mode={mode} base={base} />;
  return mode === 'report' ? (
    <>
      <Button
        variant="outline"
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        <History size={16} />
        Correction report
      </Button>
      {open && (
        <CorrectionDialog
          title="Receipt corrections"
          close={() => {
            setOpen(false);
          }}
        >
          {panel}
        </CorrectionDialog>
      )}
    </>
  ) : (
    <Panel
      title={mode === 'settings' ? 'Receipt correction rules' : 'Receipt corrections'}
      icon={<PencilLine size={16} />}
    >
      {panel}
    </Panel>
  );
}
