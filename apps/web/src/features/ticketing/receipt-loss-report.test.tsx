import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { receiptLossReadSchema, type ReceiptLossReport } from '@erp/contracts';
import type { Capabilities } from '@/entities/workspace';
import { canCheckLosses, lossHref, ReceiptLossBell, ReceiptLossLink } from './receipt-loss-bell';
import { lossRange, LossRows, unreadLosses } from './receipt-loss-report';

vi.mock('@/shared/workspace-link', () => ({
  default: (props: ComponentProps<'a'>) => <a {...props} />,
}));

const caps: Capabilities = {
  activeScope: { tenantId: 'tenant', companyId: 'company', branchId: null, scopeLevel: 'company' },
  mfaLevel: 'aal1',
  roles: [],
  permissions: ['travel.reporting.read', 'travel.ticketing.read', 'travel.ticketing.cost'],
};
const row = {
  id: '019c30ec-1a25-7000-8000-000000000002',
  documentId: '019c30ec-1a25-7000-8000-000000000003',
  userId: '019c30ec-1a25-7000-8000-000000000004',
  sourceId: null,
  number: 'TR-2028-000001',
  staff: 'Test operator',
  source: 'IATA KUL',
  day: '2028-02-29',
  at: '2028-02-29T10:00:00Z',
  tickets: 2,
  cost: '1010.0000',
  selling: '1009.9999',
  loss: '0.0001',
  unread: true,
};
const report: ReceiptLossReport = {
  eligible: true,
  unread: 1,
  newestDay: row.day,
  total: 51,
  cost: '7000.0000',
  selling: '6800.0000',
  loss: '200.0000',
  items: [row, { ...row, id: '019c30ec-1a25-7000-8000-000000000012', unread: false }],
};
const query = { data: report };
vi.mock('@/entities/company-session', () => ({
  useCompany: () => ({ caps, scope: {} }),
  useCompanyQuery: () => query,
}));

describe('owner below-cost sales', () => {
  it('rejects selected branches and missing cost access before querying', () => {
    expect(canCheckLosses(caps)).toBe(true);
    expect(canCheckLosses(caps, 'DAC')).toBe(false);
    expect(canCheckLosses({ ...caps, permissions: caps.permissions.slice(0, 2) })).toBe(false);
  });
  it('links to the latest unread entry date and validates the 366-day limit', () => {
    expect(lossHref('/test', row.day)).toBe(
      '/test/ticket-dashboard?view=losses&from=2028-02-01&to=2028-02-29',
    );
    expect(lossRange('2028-01-01', '2028-12-31', row.day)).toEqual({
      from: '2028-01-01',
      to: '2028-12-31',
    });
    for (const from of ['2027-12-31', '2029-01-01', '2028-02-30', null]) {
      expect(lossRange(from, '2028-12-31', row.day)).toEqual({ from: '2028-02-01', to: row.day });
    }
  });
  it('shows only the owner a report link and a separate unread badge', () => {
    const render = () =>
      renderToStaticMarkup(
        <>
          <ReceiptLossBell base="/app" />
          <ReceiptLossLink base="/app" />
        </>,
      );
    query.data = { ...report, eligible: false };
    expect(render()).toBe('');
    query.data = { ...report, unread: 0 };
    expect(render()).toContain('Loss Sales Report');
    expect(render()).not.toContain('unread');
    query.data = report;
    expect(render()).toContain('1 unread');
    expect(render()).toContain('to=2028-02-29');
  });
  it('marks exactly the unread alerts on this page', () => {
    const ids = unreadLosses(report);
    expect(ids).toEqual([row.id]);
    expect(unreadLosses({ ...report, eligible: false })).toEqual([]);
    expect(receiptLossReadSchema.safeParse({ ids }).success).toBe(true);
    expect(receiptLossReadSchema.safeParse({ ids: [row.id, row.id] }).success).toBe(false);
  });
  it.each(['MYR', 'BDT'])(
    'renders server totals and preserves fractional loss for %s without marking automatically',
    (currency) => {
      const mark = vi.fn();
      const render = (data: ReceiptLossReport, link: boolean) =>
        renderToStaticMarkup(
          <LossRows
            data={data}
            link={link}
            base="/app"
            timezone={currency === 'MYR' ? 'Asia/Kuala_Lumpur' : 'Asia/Dhaka'}
            currency={currency}
            busy={false}
            mark={mark}
          />,
        );
      const text = render(report, true);
      expect(text).toContain(currency + ' 200.00');
      expect(text).toContain('0.0001');
      expect(text).toContain('Mark page as read (1)');
      expect(text).toContain('/ticketing/' + row.documentId);
      expect(render(report, false)).not.toContain('/ticketing/');
      expect(render({ ...report, eligible: false }, true)).toBe('');
      expect(mark).not.toHaveBeenCalled();
    },
  );
});
