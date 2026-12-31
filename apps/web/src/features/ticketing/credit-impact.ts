import { transactionLabel } from '@erp/contracts';
import type { CreditRegister, TicketDetail } from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { totalMoney } from './receipt-a5-data';

export type CreditEvent = CreditRegister['events'][number];
type Event = CreditEvent;
export const payoutNumber = (e: Event) =>
  e.kind === 'pay' && e.journal ? 'CPV-' + e.journal : undefined;
export function movementLabel(e: Event) {
  if (e.restorePayoutId) return 'Payout recovered';
  return {
    advance: transactionLabel('advance_received'),
    apply: transactionLabel('credit_application'),
    request: 'Return requested',
    approve: 'Return approved',
    reject: 'Return declined',
    withdraw: 'Request withdrawn',
    pay: transactionLabel('credit_return'),
  }[e.kind];
}
type Allocation = NonNullable<TicketDetail['paymentHistory']>[number];
type Leg = NonNullable<NonNullable<TicketDetail['receiptEdit']>['payments']>[number];
export type PaymentLine = Pick<
  Leg,
  'accountId' | 'account' | 'valueDate' | 'method' | 'reference' | 'card'
> & {
  received: string;
  applied: string;
  added: string;
};
export const positive = (amount?: string | null) => !!amount && dec(amount).gt(0);
const sum = (rows: { amount: string }[]) => totalMoney(rows.map((x) => x.amount));

export function creditLink(
  base: string,
  party: string,
  branch?: string,
  action?: 'apply' | 'request',
  target?: string,
  origin?: string,
) {
  const q = new URLSearchParams({ party });
  if (branch) q.set('branch', branch);
  if (action) q.set('action', action);
  if (target) q.set('target', target);
  if (origin) q.set('origin', origin);
  return base + '/credits?' + q.toString();
}

// The register is already authorization filtered. Never join by amount, name or date.
export function creditTrail(data: CreditRegister | undefined, advances: Event[]) {
  if (!data?.canManage || !advances.length) return;
  const sources = new Map(advances.map((a) => [a.id, a]));
  const events = data.events.flatMap((e) => {
    const links =
      e.funding?.filter((x) => {
        const a = sources.get(x.advanceId);
        return a?.partyId === e.partyId && a.branchId === e.branchId;
      }) ?? [];
    if (!links.length) return [];
    const amount = sum(links);
    return [{ event: e, amount, partial: !dec(amount).eq(e.amount) }];
  });
  const total = (include: (e: Event) => boolean) => sum(events.filter((row) => include(row.event)));
  const paid = total((e) => e.kind === 'pay');
  const recovered = total((e) => !!e.restorePayoutId);
  const reserved = total((e) => e.kind === 'request' && e.waiting);
  const moved = total((e) => e.kind === 'apply');
  const returned = dec(paid).minus(recovered).toFixed(4);
  const available = totalMoney(advances.map((e) => e.remaining ?? '0'));
  const unlinked = data.events.some(
    (e) => e.unlinked && e.partyId === advances[0]?.partyId && e.branchId === advances[0].branchId,
  );
  const reconciled = dec(available).plus(reserved).plus(moved).plus(returned).eq(sum(advances));
  return {
    events,
    paid,
    recovered,
    reserved,
    moved,
    returned,
    available,
    unlinked: unlinked && !reconciled,
    advances,
  };
}
export type Trail = NonNullable<ReturnType<typeof creditTrail>>;
export const netPayment = (amount: string, trail?: Trail) =>
  dec(amount)
    .minus(trail?.returned ?? '0')
    .toFixed(4);
export function voucherCredits(data: CreditRegister | undefined, id: string) {
  return creditTrail(
    data,
    data?.events.filter((e) => e.kind === 'advance' && !e.restorePayoutId && e.voucherId === id) ??
      [],
  );
}
// Linked advances stay historical, even after the party spends or returns them.
// Only the current position may be offered for use or return.
export function receiptCredits(data: CreditRegister | undefined, detail: TicketDetail) {
  const { document: doc, draft } = detail;
  if (!data?.canManage || draft.kind !== 'sale' || doc.status !== 'posted' || !doc.customerId)
    return;
  const partyId = doc.customerId;
  const linked = data.events.filter((e) => e.source === doc.id && e.partyId === partyId);
  const open = data.open.find((o) => o.id === doc.id && o.partyId === partyId);
  const branchId = linked[0]?.branchId ?? open?.branchId ?? draft.branchId;
  if (!branchId) return;
  const branch = data.branches.find((b) => b.id === branchId);
  if (!branch) return;
  const position = data.balances.find((b) => b.partyId === partyId && b.branchId === branchId);
  const advances = linked.filter((e) => e.kind === 'advance' && e.branchId === branchId);
  const applications = linked.filter((e) => e.kind === 'apply' && e.branchId === branchId);
  if (!position && !advances.length && !applications.length) return;
  const available = position?.available ?? '0';
  const label =
    data.parties.find((p) => p.id === partyId)?.kind === 'agent'
      ? 'Agent credit'
      : 'Customer credit';
  return {
    partyId,
    branchId,
    branch: branch.name,
    label,
    available,
    pending: position?.pending ?? '0',
    today: data.today,
    trail: creditTrail(data, advances),
    advances,
    applications,
    added: sum(advances),
    used: sum(applications),
    canApply:
      positive(available) &&
      data.open.some((x) => x.partyId === partyId && x.branchId === branchId),
    canReturn: positive(available) && data.canPay,
    target: open?.id,
  };
}
export type ReceiptCredits = ReturnType<typeof receiptCredits>;

// Only attribute methods if this receipt covers the entire voucher.
export function receiptPaymentRows(
  detail: TicketDetail,
  payment: Pick<Allocation, 'id' | 'amount'>,
) {
  const rows = detail.receiptEdit?.payments?.filter((row) => row.voucherId === payment.id);
  return rows?.length && sum(rows) === sum([payment]) ? rows : [];
}

function paymentGroup(payment: Allocation, rows: Leg[], extra: Event[], application = false) {
  const added = sum(extra);
  const received = application ? '0' : totalMoney([payment.amount, added]);
  const lines: PaymentLine[] = rows.map((r) => ({
    ...r,
    received: r.amount,
    applied: r.amount,
    added: '0',
  }));
  if (!lines.length && (application || !extra.length || positive(payment.amount)))
    lines.push({
      method: application ? 'credit' : 'other',
      account: application
        ? 'Available credit'
        : positive(payment.amount)
          ? 'See Receive Voucher'
          : 'Payment reversed',
      valueDate: payment.date,
      received: application ? '0' : payment.amount,
      applied: payment.amount,
      added: '0',
    });
  for (const e of extra) {
    for (const r of e.rows) {
      const valueDate = r.valueDate ?? e.day;
      const match = lines.findLast(
        (l) =>
          !l.card &&
          l.accountId &&
          l.accountId === r.accountId &&
          l.method === r.method &&
          l.valueDate === valueDate &&
          (l.reference ?? '') === (r.reference ?? ''),
      );
      if (match) {
        match.received = totalMoney([match.received, r.amount]);
        match.added = totalMoney([match.added, r.amount]);
      } else lines.push({ ...r, valueDate, received: r.amount, added: r.amount, applied: '0' });
    }
  }
  return { payment, lines, received, added, application, editable: rows[0]?.editable, extra };
}

export function receiptPayments(detail: TicketDetail, impact: ReceiptCredits) {
  const history = detail.paymentHistory ?? [];
  // The allocation for credit use points back to the sale itself, never to a cash voucher.
  const groups = history
    .filter((p) => p.id !== detail.document.id || !impact?.applications.length)
    .map((p) =>
      paymentGroup(
        p,
        receiptPaymentRows(detail, p),
        impact?.advances.filter((e) => e.voucherId === p.id) ?? [],
        p.id === detail.document.id,
      ),
    );
  for (const e of impact?.advances ?? [])
    if (!history.some((p) => p.id === e.voucherId)) {
      groups.push(
        paymentGroup(
          { id: e.id, reference: e.journal ?? 'Advance', date: e.day, amount: '0' },
          [],
          [e],
        ),
      );
    }
  for (const e of impact?.applications ?? []) {
    groups.push(
      paymentGroup(
        { id: e.id, reference: e.journal ?? 'Credit applied', date: e.day, amount: e.amount },
        [],
        [],
        true,
      ),
    );
  }
  const received = totalMoney(groups.map((g) => g.received));
  const applied = totalMoney(groups.map((g) => g.payment.amount));
  return {
    groups,
    received,
    applied,
    added: impact?.added ?? '0',
    net: netPayment(received, impact?.trail),
  };
}

export function creditIndex(data?: CreditRegister) {
  const parties = new Map<string, string>(),
    sales = new Map<
      string,
      {
        added: string;
        used: string;
        partyId: string;
        branchId: string;
        returned: string;
        recovered: string;
        reserved: string;
        moved: string;
      }
    >(),
    vouchers = new Map<string, { added: string; returned: string; reserved: string }>();
  if (data?.canManage) {
    for (const b of data.balances)
      parties.set(b.partyId, totalMoney([parties.get(b.partyId) ?? '0', b.available]));
    for (const e of data.events)
      if (e.source && (e.kind === 'advance' || e.kind === 'apply')) {
        const v = sales.get(e.source) ?? {
          added: '0',
          returned: '0',
          recovered: '0',
          reserved: '0',
          moved: '0',
          used: '0',
          partyId: e.partyId,
          branchId: e.branchId,
        };
        const key = e.kind === 'advance' ? 'added' : 'used';
        v[key] = totalMoney([v[key], e.amount]);
        sales.set(e.source, v);
      }
    const sources = new Map(
      data.events.filter((e) => e.kind === 'advance' && e.source).map((e) => [e.id, e]),
    );
    for (const a of sources.values())
      if (a.voucherId) {
        const row = vouchers.get(a.voucherId) ?? { added: '0', returned: '0', reserved: '0' };
        row.added = totalMoney([row.added, a.amount]);
        vouchers.set(a.voucherId, row);
      }
    for (const e of [...data.events].reverse())
      for (const s of e.funding ?? []) {
        const a = sources.get(s.advanceId);
        if (!a?.source || a.partyId !== e.partyId || a.branchId !== e.branchId) continue;
        const sale = sales.get(a.source);
        const voucher = a.voucherId ? vouchers.get(a.voucherId) : undefined;
        if (!sale) continue;
        if (e.kind === 'apply') sale.moved = totalMoney([sale.moved, s.amount]);
        if (e.restorePayoutId) sale.recovered = totalMoney([sale.recovered, s.amount]);
        for (const v of [sale, voucher])
          if (v) {
            if (e.kind === 'pay') v.returned = totalMoney([v.returned, s.amount]);
            if (e.restorePayoutId) v.returned = dec(v.returned).minus(s.amount).toFixed(4);
            if (e.kind === 'request' && e.waiting) v.reserved = totalMoney([v.reserved, s.amount]);
          }
      }
  }
  return { parties, sales, vouchers };
}
