import type { CardItem, CardRegister, ReceiptEditInfo, TicketReceiptDraft } from '@erp/contracts';
import { accountingDay, summaryMoney } from '@/shared/format';
import { netDeposit } from './card-values';

type Tender = TicketReceiptDraft['payments'][number];
type PostedTender = NonNullable<ReceiptEditInfo['payments']>[number];

export function correctionTender(row: PostedTender, currency: string): Tender {
  return {
    method: row.method === 'bank' ? 'bank' : 'cash',
    accountId: row.accountId ?? '',
    currency,
    valueDate: row.valueDate,
    amount: row.amount,
    ...(row.reference && { reference: row.reference }),
    ...(row.card && { card: row.card }),
  };
}

// References are unique per destination bank. Do not match a similarly priced
// tender from another voucher or from a different sale.
export function linkedCapture(
  register: CardRegister | undefined,
  saleId: string,
  voucherId: string,
  leg: Pick<PostedTender, 'accountId' | 'reference' | 'card'>,
) {
  if (!leg.card || !leg.accountId || !leg.reference) return;
  return register?.items.find(
    (item) =>
      item.saleId === saleId &&
      item.voucherId === voucherId &&
      item.bankId === leg.accountId &&
      item.reference === leg.reference?.trim(),
  );
}

export function ReadOnlyCapture({ row, bank }: { row: Tender; bank?: string }) {
  if (!row.card) return null;
  const net = netDeposit(row.amount, row.card.fee);
  const fmt = (value: string) => row.currency + ' ' + summaryMoney(value, row.currency);
  return (
    <div className="posted-card-summary" role="group" aria-label="Captured credit card payment">
      <strong>Credit card · {fmt(row.amount)}</strong>
      <span>
        {bank ?? 'Card payment'} · {accountingDay(row.valueDate)}
      </span>
      <span>Reference · {row.reference}</span>
      <span>Original fee estimate · {fmt(row.card.fee)}</span>
      {net && <span>Estimated deposit · {fmt(net)}</span>}
      <small>Recorded at capture. Use Refund for a customer return.</small>
    </div>
  );
}

const statusLabel = {
  pending: 'Pending deposit',
  settled: 'Settled',
  dispute: 'In dispute',
  chargeback: 'Chargeback',
};

export function CaptureStatus({ item, currency }: { item: CardItem; currency: string }) {
  const fmt = (value: string) => currency + ' ' + summaryMoney(value, currency);
  const dated = item.paidOn
    ? 'Deposited ' + accountingDay(item.paidOn)
    : 'Expected ' + accountingDay(item.expectedDate);
  return (
    <div className="receipt-card-status" data-state={item.status}>
      <strong>{statusLabel[item.status]}</strong>
      <span>{dated}</span>
      <span>
        {item.paidOn ? 'Fee' : 'Est. fee'} {fmt(item.fee)} · Net {fmt(item.net)}
      </span>
    </div>
  );
}
