import { describe, expect, it } from 'vitest';
import type { SupplierCentreData as Data, SupplierDistribution } from '@erp/contracts';
import {
  indexPurchases,
  filterDistribution,
  groupsFor,
  initialFilters,
  reconcile,
  totals,
} from './distribution-model';
import { attributed, message, sheet } from './distribution-export';
const sale: SupplierDistribution['sales'][number] = {
  doc: 'D1',
  buyerId: 'b1',
  buyer: 'Alpha & <A>',
  kind: 'agent',
  branch: 'Main',
  branchId: 'branch',
  staff: 'Alex',
  staffId: 'staff',
  issue: '2026-12-09',
  gross: '1250.00',
  received: '400',
  due: '850',
  credit: '0',
  payout: '0',
  lines: [
    {
      item: 'a',
      position: 1,
      ticket: '0012345678912',
      passenger: 'P1',
      airline: 'MH',
      fare: true,
      services: '',
      cost: '800',
      sell: '1000',
    },
    {
      item: 'b',
      position: 1,
      ticket: '0012345678912',
      passenger: 'P1',
      airline: 'MH',
      fare: false,
      services: 'Meal',
      cost: '150.55',
      sell: '250',
    },
  ],
};
function fixture(): Data {
  const item = {
    id: 'a',
    doc: 'D1',
    ref: 'TR-01',
    source: 'IATA',
    sourceId: 'S',
    day: sale.issue,
    due: sale.issue,
    cost: '800',
    paid: '800',
    remaining: '0',
    tickets: [],
    movements: [],
  };
  return {
    supplier: 'supplier',
    today: sale.issue,
    actor: 'u',
    staff: [],
    totals: { count: 1, due: '0', overdue: '0', credit: '0', week: '0' },
    items: [
      item,
      {
        ...item,
        id: 'b',
        source: 'Second',
        sourceId: 'S2',
        cost: '150.55',
        paid: '100',
        remaining: '50.55',
      },
    ],
    events: [],
    version: 1,
    distribution: {
      sales: [structuredClone(sale)],
      ledger: [
        { item: 'a', balance: '0.00' },
        { item: 'b', balance: '50.5500' },
      ],
    },
  };
}
describe('Ticket Distribution', () => {
  it('does not net one fully paid buyer against a different open receipt', () => {
    const data = fixture();
    const item = data.items[0],
      fare = sale.lines[0];
    if (!data.distribution || !item || !fare) throw Error();
    data.items.push({ ...item, doc: 'D2', ref: 'TR-02', id: 'c' });
    data.distribution.ledger.push({ item: 'c', balance: '0' });
    data.distribution.sales.push({
      ...sale,
      doc: 'D2',
      buyerId: 'b2',
      buyer: 'New walk-in',
      kind: 'direct',
      gross: '1000',
      received: '1000',
      due: '0',
      lines: [{ ...fare, item: 'c' }],
    });
    const index = indexPurchases(data);
    const report = reconcile(index, index.rows, true);
    expect(report.funded).toBe('1700');
    expect(report.stats.received).toBe('1400');
    expect(report.exposure).toBe('500');
    expect(
      reconcile(index, filterDistribution(index.rows, initialFilters, 'Walk-in customers'), false)
        .exposure,
    ).toBe('0');
  });
  it('does not expose the full settlement for a payable with a filtered zero-price service', () => {
    const data = fixture();
    const lines = data.distribution?.sales[0]?.lines;
    const fare = lines?.[0];
    if (!lines || !fare) throw Error();
    lines.push({ ...fare, position: 2, fare: false, sell: '0', cost: '0', services: 'Voucher' });
    const index = indexPurchases(data);
    expect(reconcile(index, index.rows.slice(0, 2), false)).toMatchObject({
      partial: true,
      exposure: null,
    });
  });
  it('assigns ticket and independent service costs once and avoids duplicating customer settlements', () => {
    const index = indexPurchases(fixture());
    const report = reconcile(index, index.rows, true);
    expect(report.stats).toMatchObject({
      count: 1,
      cost: '950.55',
      sell: '1250',
      margin: '299.45',
      received: '400',
      due: '850',
    });
    expect(report).toMatchObject({ issues: [], exposure: '500', assigned: '950.55', gap: '0' });
    const service = filterDistribution(
      index.rows,
      { ...initialFilters, source: 'S2' },
      'All tickets',
    );
    const sub = reconcile(index, service, false);
    expect(sub.stats).toMatchObject({ count: 0, sell: '250', cost: '150.55' });
    expect(sub.stats.shared).toHaveLength(1);
    expect(attributed(sub.stats, 'due')).toBeNull();
    expect(sub.exposure).toBeNull();
  });
  it('preserves exact settlement for fully paid or unpaid shared receipts and excludes extra customer payouts', () => {
    const { rows } = indexPurchases(fixture());
    const first = rows[0];
    if (!first) throw Error();
    Object.assign(first.sale, { received: '0', due: '1250' });
    expect(totals([first]).due).toBe('1000');
    Object.assign(first.sale, { received: '1250', due: '0' });
    expect(totals([first]).received).toBe('1000');
    Object.assign(first.sale, { credit: '250', payout: '250' });
    expect(attributed(totals([first]), 'received')).toBeNull();
    expect(attributed(totals([first]), 'due')).toBe('0');
    expect(totals(rows).received).toBe('1000');
  });
  it('keeps a filtered ticket from changing whole payable checks, even for offsetting differences', () => {
    const data = fixture();
    const base = data.distribution?.sales[0]?.lines[0];
    const svc = data.distribution?.sales[0]?.lines[1];
    if (!base || !svc) throw Error();
    base.cost = '799';
    svc.cost = '151.55';
    const index = indexPurchases(data);
    expect(reconcile(index, index.rows, true)).toMatchObject({ gap: '0', exposure: null });
    expect(reconcile(index, index.rows, true).issues).toHaveLength(2);
    svc.item = 'a';
    data.distribution?.ledger.splice(0, 1);
    const changed = indexPurchases(data);
    const sub = reconcile(changed, changed.rows.slice(0, 1), false);
    expect(sub.partial).toBe(true);
    expect(sub.checks[0]?.gl).toBeNull();
    expect(sub.exposure).toBeNull();
  });
  it('groups corrected walk-ins separately and filters on issue range, passenger and payment status', () => {
    const index = indexPurchases(fixture());
    const first = index.rows[0];
    if (!first) throw Error();
    expect(filterDistribution(index.rows, initialFilters, 'Walk-in customers')).toHaveLength(0);
    first.sale.kind = 'direct';
    expect(groupsFor(index.rows, 'By agent')[0]?.name).toBe('Walk-in customers');
    expect(groupsFor(index.rows, 'Walk-in customers')[0]?.name).toBe(sale.buyer);
    expect(groupsFor(index.rows, 'By staff')[0]?.name).toBe('Alex');
    expect(groupsFor(index.rows, 'By airline')[0]?.name).toBe('MH');
    const filters = {
      ...initialFilters,
      branch: 'branch',
      staff: 'staff|Alex',
      airline: 'MH',
      from: sale.issue,
      to: sale.issue,
      search: 'p1',
      payment: 'Partial',
    };
    expect(filterDistribution(index.rows, filters, 'Walk-in customers')).toHaveLength(2);
    expect(
      filterDistribution(index.rows, { ...filters, to: '2026-12-08' }, 'All tickets'),
    ).toHaveLength(0);
    expect(
      filterDistribution(index.rows, { ...filters, payment: 'Settled' }, 'All tickets'),
    ).toHaveLength(0);
  });
  it('checks uncategorised purchases and keeps exports exact, escaped and distinct from summary mail', () => {
    const index = indexPurchases(fixture());
    const groups = groupsFor(index.rows, 'By agent');
    const report = reconcile(index, index.rows, true);
    const xml = sheet('IATA', 'All', 'BDT', 'By agent', index.rows, report, groups);
    expect(xml).toContain('Alpha &amp; &lt;A&gt;');
    expect(xml).toContain('ss:Type="String">0012345678912');
    expect(xml.match(/<Worksheet /g)).toHaveLength(4);
    expect(message('IATA', 'All', 'BDT', report, groups)).not.toContain('0012345678912');
    const data = fixture();
    delete data.distribution;
    const unknown = indexPurchases(data);
    expect(reconcile(unknown, [], true).issues).toHaveLength(2);
  });
});
describe('Ticket sourcing', () => {
  function sourcing() {
    const data = fixture();
    const first = data.distribution?.sales[0];
    if (!first) throw Error('fixture');
    first.ledgerDue = '600';
    first.retained = '250';
    return indexPurchases({
      distribution: data.distribution,
      items: data.items.map((b, i) => ({
        ...b,
        supplierId: 'sup' + String(i),
        supplierName: i ? 'Other' : 'Main',
      })),
    });
  }
  it('counts each ticket once, including services bought from a second source', () => {
    const idx = sourcing();
    expect(
      groupsFor(idx.rows, 'By supplier').map((g) => [g.name, g.stats.count, g.stats.cost]),
    ).toEqual([
      ['Main', 1, '800'],
      ['Other', 0, '150.55'],
    ]);
    const report = reconcile(idx, idx.rows, true);
    expect(report.reviewCount).toBe(0);
    expect(report.exposure).toBe('500');
    expect(report.receiptChecks).toHaveLength(1);
    expect(
      sheet(
        'Example',
        'All',
        'MYR',
        'By source',
        idx.rows,
        report,
        groupsFor(idx.rows, 'By source'),
        true,
      ),
    ).toContain('Prior buyer credit');
  });
  it('keeps unallocated amounts private to the receipt when switching direction', () => {
    const idx = sourcing();
    const part = filterDistribution(idx.rows, { ...initialFilters, supplier: 'sup1' }, 'By source');
    expect(part).toHaveLength(1);
    expect(reconcile(idx, part, false).exposure).toBeNull();
    expect(
      filterDistribution(idx.rows, { ...initialFilters, buyer: 'another' }, 'By agent'),
    ).toHaveLength(0);
  });
  it('flags a missing AR entry and does not silently label it balanced', () => {
    const idx = sourcing();
    for (const r of idx.rows) r.sale.ledgerDue = null;
    expect(reconcile(idx, idx.rows, true)).toMatchObject({ exposure: null, reviewCount: 1 });
  });
});
