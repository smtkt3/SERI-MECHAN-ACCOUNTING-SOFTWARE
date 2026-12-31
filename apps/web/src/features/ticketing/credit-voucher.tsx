import { useCompany } from '@/entities/company-session';
import { BookOpen } from 'lucide-react';
import { accountingDay, exact } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { ReceiptSlip } from './receipt-slip';
import {
  creditLink,
  movementLabel,
  netPayment,
  payoutNumber,
  positive,
  type CreditEvent,
  type Trail,
} from './credit-impact';
import { totalMoney } from './receipt-a5-data';
import './credits.css';

function creditReference(base: string, event: CreditEvent) {
  const reference = payoutNumber(event) ?? event.journal;
  if (!reference) return null;
  return (
    <WorkspaceLink
      className="text-link"
      href={
        creditLink(base, event.partyId, event.branchId) +
        '&event=' +
        event.id +
        '#credit-' +
        event.id
      }
    >
      {reference}
    </WorkspaceLink>
  );
}

export function CreditDocument({
  base,
  event,
  party,
  sources,
  actionsOnly = false,
}: {
  base: string;
  event: CreditEvent;
  party: string;
  sources: CreditEvent[];
  actionsOnly?: boolean;
}) {
  const { company, caps } = useCompany();
  const reference = payoutNumber(event) ?? event.journal;
  if (!reference) return null;
  const origins = new Map(sources.map((a) => [a.id, a]));
  const name = payoutNumber(event) ? 'Credit payment voucher' : movementLabel(event);
  const money = (v: string) => company.baseCurrency + ' ' + exact(v);
  const fields: [string, string][] = [
    ['Reference', reference],
    ['Party', party],
    ['Date', accountingDay(event.day)],
    ...(event.funding ?? []).map((s): [string, string] => {
      const a = origins.get(s.advanceId);
      return [
        'Source',
        [a?.receipt, a?.voucherNumber, a?.journal, money(s.amount)].filter(Boolean).join(' · '),
      ];
    }),
    ...event.rows.map((r): [string, string] => [
      r.method === 'bank' ? 'Bank' : 'Cash',
      [r.account, r.reference, money(r.amount)].filter(Boolean).join(' · '),
    ]),
    ['Total', money(event.amount)],
    ['Reason', event.reason],
    ['Recorded by', event.staff],
    ['Journal', event.journal ?? '—'],
  ];
  return (
    <span className={actionsOnly ? 'receipt-row-tools' : 'credit-document'}>
      {!actionsOnly && creditReference(base, event)}
      {event.journalId && caps.permissions.includes('accounting.ledger.read') && (
        <WorkspaceLink
          className={actionsOnly ? 'button receipt-row-journal' : 'text-link'}
          data-variant={actionsOnly ? 'outline' : undefined}
          aria-label="Journal"
          title={'View journal · ' + reference}
          href={base + '/posted/' + event.journalId}
        >
          {actionsOnly ? <BookOpen size={15} aria-hidden="true" /> : 'Journal'}
        </WorkspaceLink>
      )}
      <ReceiptSlip
        title={name}
        label={'Print ' + reference}
        receipt={
          event.receipt?.length
            ? event.receipt
            : [
                ...new Set(
                  sources
                    .filter((a) => event.funding?.some((f) => f.advanceId === a.id))
                    .map((a) => a.receipt)
                    .filter(Boolean),
                ),
              ].join(', ') || 'On account'
        }
        fields={fields}
      />
    </span>
  );
}
export function VoucherTrace({
  base,
  trail,
  party,
  amount,
  print = false,
}: {
  base: string;
  trail: Trail;
  party: string;
  amount: string;
  print?: boolean;
}) {
  const received = totalMoney([amount, ...trail.advances.map((e) => e.amount)]);
  const rows = trail.events.filter(
    ({ event: e }) => e.kind === 'pay' || !!e.restorePayoutId || e.kind === 'apply' || e.waiting,
  );
  return (
    <section
      className={print ? '' : 'panel voucher-trace'}
      aria-label="Receive voucher credit activity"
    >
      <strong>
        Received {exact(received)} · Applied {exact(amount)} · Credit added{' '}
        {exact(totalMoney(trail.advances.map((e) => e.amount)))}
      </strong>
      {trail.advances.map((advance) => (
        <div className="credit-document" key={advance.id}>
          {accountingDay(advance.day)} · Credit added ·{' '}
          {advance.rows
            .map((leg) =>
              [leg.account, leg.reference, exact(leg.amount)].filter(Boolean).join(' · '),
            )
            .join(' / ')}
          {print ? (
            advance.journal
          ) : (
            <CreditDocument base={base} event={advance} party={party} sources={trail.advances} />
          )}
        </div>
      ))}
      {rows.map(({ event: e, amount: value }) => (
        <div className="credit-document" key={e.id}>
          {accountingDay(e.day)} · {movementLabel(e)} · {exact(value)}
          {print ? (
            (payoutNumber(e) ?? e.journal)
          ) : (
            <CreditDocument base={base} event={e} party={party} sources={trail.advances} />
          )}
        </div>
      ))}
      {trail.unlinked ? (
        <span>Account-level credit activity needs review</span>
      ) : (
        <strong>
          Net received {exact(netPayment(received, trail))}
          {positive(trail.reserved) && ' · Reserved ' + exact(trail.reserved)}
        </strong>
      )}
    </section>
  );
}
export function CreditPaymentRows({
  base,
  trail,
  party,
}: {
  base: string;
  trail: Trail;
  party: string;
}) {
  return (
    <>
      {[...trail.events].reverse().map(({ event: e, amount, partial }) => {
        const out = e.kind === 'pay';
        if (!out && !e.restorePayoutId && !e.waiting && e.kind !== 'apply') return null;
        const cash = out || e.restorePayoutId;
        return (
          <tr key={e.id} className="credit-movement" data-credit-kind={e.kind}>
            <td>
              {creditReference(base, e)}
              <small className="receipt-credit-ref">
                {e.waiting ? 'Return reserved' : movementLabel(e)}
              </small>
            </td>
            <td>{accountingDay(e.day)}</td>
            <td>
              {cash
                ? [...new Set(e.rows.map((l) => (l.method === 'bank' ? 'Bank' : 'Cash')))].join(
                    ' + ',
                  )
                : 'Credit'}
            </td>
            <td>
              {cash
                ? e.rows.map((l, i) => (
                    <div key={i}>
                      {l.account} · {exact(l.amount)}
                    </div>
                  ))
                : (e.receipt ?? '—')}
              <small className="receipt-credit-ref">
                {partial ? 'Shared voucher · ' : ''}
                {e.rows
                  .map((l) => l.reference)
                  .filter(Boolean)
                  .join(' · ') || e.reason}
              </small>
            </td>
            <td className="amount">{cash ? (out ? '−' : '+') + exact(amount) : '—'}</td>
            <td className="amount">—</td>
            <td className="amount credit-figure">
              {e.waiting
                ? exact(amount) + ' held'
                : (e.restorePayoutId ? '+' : '−') + exact(amount)}
            </td>
            <td className="receipt-actions-column">
              <CreditDocument
                actionsOnly
                base={base}
                event={e}
                party={party}
                sources={trail.advances}
              />
            </td>
          </tr>
        );
      })}
    </>
  );
}
