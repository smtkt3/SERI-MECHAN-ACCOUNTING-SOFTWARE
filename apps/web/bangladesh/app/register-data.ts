import type {
  TicketSaleRegister,
  TicketCompareDatabase,
  TicketRefundCompareDatabase,
  TicketCompareQuery,
} from '@erp/contracts';
import { previewAmounts } from './amounts';
import type { Draft, Values } from './preview-store';

// Only the entries typed in this browser session. Never merge preview costs into server data.
export function reference(row: Pick<Draft, 'id' | 'view'>) {
  return (row.view === 'receipt' ? 'BD-' : 'RF-') + row.id.slice(-10).toUpperCase();
}
export function receiptRows(drafts: Draft[], filters: Values, user: string): TicketSaleRegister {
  const includes = (text: string | undefined, key: string) =>
    !filters[key] || (text ?? '').toLowerCase().includes(filters[key].toLowerCase());
  const matches = drafts
    .filter((row) => {
      if (row.view !== 'receipt') return false;
      const f = row.fields,
        date = f['Entry date'] ?? '';
      return (
        (!filters.from || date >= filters.from) &&
        (!filters.to || date <= filters.to) &&
        (!filters.status ||
          filters.status === 'pending_accounting' ||
          filters.status === 'submitted') &&
        (!filters.partyKind ||
          filters.partyKind === (f['Walk-in customer'] ? 'direct' : 'agent')) &&
        (!filters.customerId || filters.customerId === f.customerId) &&
        (!filters.phone ||
          (!!f.Phone && f.Phone.replace(/\D/g, '').includes(filters.phone.replace(/\D/g, '')))) &&
        includes(reference(row), 'receiptNumber') &&
        includes(f.PNR, 'pnr') &&
        includes(f.Source, 'source') &&
        includes(f.Sector?.trim() ? f.Sector : f.Route, 'sector') &&
        includes(f.Carrier, 'carrier') &&
        row.lines.some(
          (l) =>
            includes(l['Ticket no.'], 'ticket') &&
            includes(l.Flight, 'flight') &&
            includes(l.Type, 'category'),
        )
      );
    })
    .sort((a, b) => {
      const key = (r: Draft) => (r.fields['Entry date'] ?? '') + ':' + r.id;
      return (
        (key(a) < key(b) ? -1 : key(a) === key(b) ? 0 : 1) * (filters.sort === 'oldest' ? 1 : -1)
      );
    });
  const pageSize = filters.pageSize === '25' ? 25 : filters.pageSize === '100' ? 100 : 50;
  const page = Math.min(
    Math.max(1, Math.ceil(matches.length / pageSize)),
    parseInt(filters.page ?? '1', 10) || 1,
  );
  return {
    total: matches.length,
    page,
    pageSize,
    snapshot: matches.map((r) => r.version ?? r.id).join(':'),
    items: matches.slice((page - 1) * pageSize, page * pageSize).map((r) => {
      const f = r.fields,
        total = previewAmounts(r.view, f, r.lines);
      return {
        id: r.id,
        documentNumber: reference(r),
        accountingDate: f['Entry date'] ?? '',
        currency: 'BDT',
        customer: f['Walk-in customer'] ? 'Walk-in customer' : (f.Agent ?? ''),
        contactPhone: f.Phone ?? null,
        sector: f.Sector?.trim() ? f.Sector : (f.Route ?? ''),
        source: f.Source ?? '',
        pnr: f.PNR?.trim() ? f.PNR : '—',
        status: 'submitted',
        preparedBy: user,
        selling: total['Net total'] ?? '0',
        cost: total.Costing ?? null,
        collected: null,
        outstanding: null,
        tickets: r.lines.map((l) => ({
          number: l['Ticket no.'] ?? '',
          category: l.Type === 'Infant' ? 'infant' : l.Type === 'Child' ? 'child' : 'adult',
          carrier: f.Carrier?.trim() ? f.Carrier : '—',
          flight: l.Flight ?? null,
          cost: l['Cost price'] ?? null,
          sell: l['Sell price'] ?? '0',
        })),
      };
    }),
  };
}
export function comparison(
  drafts: Draft[],
  query: TicketCompareQuery,
  refund: boolean,
): TicketCompareDatabase | TicketRefundCompareDatabase {
  const currency = 'BDT';
  const selected = drafts.filter(
    (r) =>
      r.view === (refund ? 'refund' : 'receipt') &&
      (r.fields['Entry date'] ?? '') >= query.from &&
      (r.fields['Entry date'] ?? '') <= query.to &&
      (!query.source || query.source === r.fields.Source),
  );
  const common = (r: Draft) => ({
    currency,
    source: r.fields.Source?.trim() ? r.fields.Source : '—',
    issuer: r.fields.Carrier?.trim() ? r.fields.Carrier : '—',
    date: r.fields['Entry date'] ?? '',
  });
  if (refund)
    return {
      currency,
      rows: selected.map((r) => {
        const cost = r.fields['Supplier refund amount']?.trim()
          ? r.fields['Supplier refund amount']
          : null;
        return {
          ...common(r),
          id: r.id,
          documentId: r.fields.receiptId ?? r.id,
          receiptNumber: r.fields.Receipt?.trim() ? r.fields.Receipt : '—',
          refundId: r.id,
          refundReference: reference(r),
          ticketNumber: r.fields['Ticket no.'] ?? '',
          cost,
          amountIssue: cost === null ? ('missing' as const) : null,
        };
      }),
    };
  return {
    currency,
    rows: selected.flatMap((r) =>
      r.lines.map((l, i) => ({
        ...common(r),
        id: r.id + '-' + String(i),
        documentId: r.id,
        receiptNumber: reference(r),
        ticketNumber: l['Ticket no.'] ?? '',
        cost: l['Cost price'] ?? '0',
      })),
    ),
  };
}
