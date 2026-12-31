import { accessSections } from '@erp/contracts';
import { menu, taxPages } from '../app/menu';
import { live } from '../app/routes';
import { forms } from '../app/forms';
import { checkAmounts, previewAmounts, evidence } from '../app/amounts';
import { describe, expect, it } from 'vitest';
import { dhakaToday, taka, plannedHosts } from '../app/edition';

describe('Bangladesh display rules', () => {
  it('changes business date at Dhaka midnight', () => {
    expect(dhakaToday(new Date('2026-12-31T17:59:59Z'))).toBe('2026-12-31');
    expect(dhakaToday(new Date('2026-12-31T18:00:00Z'))).toBe('2027-01-01');
  });
  it('keeps exact decimal strings and groups by lakh and crore', () => {
    expect(taka('0.0000')).toBe('৳0.00');
    expect(taka('12345.6000')).toBe('৳12,345.60');
    expect(taka('1234567.8910')).toBe('৳12,34,567.891');
    expect(taka('-9007199254740993.0001')).toBe('−৳9,00,71,99,25,47,40,993.0001');
    expect(taka('1e3')).toBe('—');
  });
  it('keeps planned public sites distinct', () => {
    expect(plannedHosts).toEqual({ BD: 'bd.smaccounting.com', MY: 'my.smaccounting.com' });
  });
});
describe('Bangladesh preview', () => {
  it('represents each shared page once and replaces country-specific tax labels', () => {
    const replacedTaxPaths = ['/tax-invoices', '/settings#myinvois'];
    const shared = accessSections.filter(
      (item) => item.path !== '/chat' && !replacedTaxPaths.includes(item.path),
    );
    expect(menu.some((item) => item.id === 'chat')).toBe(false);
    expect(menu.filter((item) => item.id === 'branding')).toHaveLength(1);
    expect(menu).toHaveLength(shared.length + Object.keys(taxPages).length + 2);
    for (const id of Object.keys(taxPages)) expect(menu.filter((i) => i.id === id)).toHaveLength(1);
    expect(new Set(menu.map((i) => i.id)).size).toBe(menu.length);
    expect(menu.map((i) => i.title).join(' ')).not.toMatch(/MyInvois|MYR|Malaysia|\bSST\b/);
    for (const page of menu)
      if (
        !live(page.id) &&
        !['Reports', 'Developer'].includes(page.group) &&
        !['settings', 'compare', 'refund-compare', 'history', 'approvals'].includes(page.id)
      )
        expect(forms[page.id], page.title).toBeDefined();
  });
  it('sums BDT entries exactly, protects against duplicate tickets and overdrafts', () => {
    expect(
      previewAmounts('receipt', {}, [{ 'Sell price': '100000.001' }, { 'Sell price': '0.009' }])
        .Balance,
    ).toBe('100000.01');
    expect(checkAmounts('receipt', {}, [{ 'Ticket no.': 'T1' }, { 'Ticket no.': 'T1' }])).toMatch(
      /unique/,
    );
    const split = [{ Amount: '80.55' }, { Amount: '20.25' }];
    expect(
      previewAmounts('receipt-voucher', { 'Net total': '130.80', Paid: '30' }, split).Remaining,
    ).toBe('0');
    expect(checkAmounts('receipt-voucher', { 'Net total': '100' }, split)).toContain('balance');
    expect(checkAmounts('journals', {}, [{ Debit: '10' }, { Credit: '9.99' }])).toContain('match');
  });
  it('distinguishes who bears the refund penalty in the example', () => {
    const f = {
      'Sell price': '500',
      Paid: '400',
      'Refund value': '200',
      'Agency fee': '5',
      'Airline penalty': '10',
    };
    expect(previewAmounts('refund', { ...f, 'Penalty paid by': 'Customer' }, [])).toMatchObject({
      'Against due': '100',
      Payout: '85',
    });
    expect(previewAmounts('refund', { ...f, 'Penalty paid by': 'Agency' }, []).Payout).toBe('95');
  });
  it('only adds supplied tax amounts and isolates the monthly register evidence', () => {
    expect(
      previewAmounts('tax-invoices', {}, [
        { 'Value excl. VAT': '100', 'VAT rate': '11', VAT: '3.25', SD: '0.04' },
      ])['Invoice total'],
    ).toBe('103.29');
    const row = {
      title: 'Test',
      id: 'test',
      view: 'vat-sales',
      lines: [],
      fields: { 'Issue date': '2027-01-01', VAT: '4.25' },
    };
    expect(evidence([row], '2026-12')[0][1]).toBe('0');
    expect(evidence([row], '2027-01')[0][1]).toBe('4.25');
    const withheld = {
      ...row,
      view: 'withholding',
      fields: {
        'Deduction date': '2027-01-20',
        Type: 'VDS · VAT',
        Direction: 'Deducted by us',
        Withheld: '11.26',
      },
    };
    expect(
      Object.fromEntries(
        evidence(
          [
            withheld,
            {
              ...withheld,
              fields: { ...withheld.fields, Direction: 'Deducted from us', Withheld: '4.71' },
            },
          ],
          '2027-01',
        ),
      ),
    ).toMatchObject({ 'VDS · by us': '11.26', 'VDS · from us': '4.71', 'TDS · from us': '0' });
  });
});
