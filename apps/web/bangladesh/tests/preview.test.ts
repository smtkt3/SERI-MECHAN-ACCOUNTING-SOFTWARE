import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { Catalogue } from '../app/catalogue';
import { WorkingCopies } from '../app/preview-store';
import { Preview, columns } from '../app/preview';
import { opensRegister } from '../app/voucher-register';
import { forms } from '../app/forms';
import { live } from '../app/routes';
import { menu } from '../app/menu';
import { Menu } from '../app/navigation';

const today = '2026-12-15';
describe('Bangladesh workspace', () => {
  it('has one navigation link per route', () => {
    const home = menu.find((i) => i.id === 'overview');
    if (!home) throw new Error('Missing dashboard');
    const markup = renderToStaticMarkup(
      h(Catalogue, { items: menu, children: h(Menu, { date: today, page: home }) }),
    );
    expect(markup.match(/href=/g)).toHaveLength(menu.length);
  });
  it('offers only the three finance review workflows and accounting setup in Settings', () => {
    expect(menu.filter((item) => item.group === 'Finance review').map(({ id }) => id)).toEqual([
      'approvals',
      'bank-review',
      'close-review',
    ]);
    expect(menu.find((item) => item.id === 'readiness')).toMatchObject({
      group: 'Settings',
      title: 'Accounting Setup',
    });
    expect(
      menu.some(({ id }) => ['sabre-imports', 'developer-hub', 'airline-review'].includes(id)),
    ).toBe(false);
  });
  for (const page of menu.filter((item) => !live(item.id))) {
    it('renders ' + page.title + ' without a country or authentication leak', () => {
      function render(selected: string) {
        const screen = h(Preview, { page, today, company: 'Test BD', scope: 'test', selected });
        return renderToStaticMarkup(
          h(Catalogue, { items: menu, children: h(WorkingCopies, { children: screen }) }),
        );
      }
      const markup = render('');
      expect(markup).not.toMatch(/MYR|MyInvois|Kuala Lumpur|Malaysian|type="password"/);

      if (page.id === 'receipt') {
        for (const label of [
          'New Receipt',
          'Find ticket sales',
          'Search by',
          'List View',
          'List Details View',
          'More filters',
          'Receipts per page',
        ])
          expect(markup).toContain(label);
        expect(markup).not.toContain('Walk-in customer');
      } else if (page.id === 'compare' || page.id === 'refund-compare') {
        for (const label of [
          'Database tickets',
          'Source tickets',
          'Paste rows',
          'Import source',
          'Compare tickets',
          'Reset data',
        ])
          expect(markup).toContain(label);
        if (page.id === 'refund-compare') expect(markup).toContain('DB to Source');
      } else if (forms[page.id]) {
        if (opensRegister(page.id)) {
          expect(markup).toContain(page.id === 'refund' ? 'Find refund' : 'Search records');
          expect(markup).toContain('Rows per page');
        }
        const form = render('new');
        expect(form).toContain('type="submit"');
        if (
          [
            'payment-vouchers',
            'receive-vouchers',
            'receipt-voucher',
            'journals',
            'supplier-payments',
            'contra-vouchers',
          ].includes(page.id)
        ) {
          expect(form).toContain('Save &amp; Post');
          expect(form).toContain('Posting preview');
          expect(form).toMatch(/disabled="">Post to ledger/);
        }
      } else if (page.id === 'settings' || page.id === 'developer-hub')
        expect(markup).toContain('Asia/Dhaka');
      else {
        expect(columns[page.id]?.length).toBeGreaterThan(1);
        expect(markup).toContain('Print preview');
      }
    });
  }
});
