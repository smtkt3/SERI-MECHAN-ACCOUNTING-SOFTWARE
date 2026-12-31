import { describe, expect, it } from 'vitest';
import {
  companyPrintingSchema,
  defaultPrinting,
  printedBrand,
  receiptQuoteSchema,
} from '@erp/contracts';
import { receiptBdtPrice, sumReceiptBdtPrices } from '../ticketing/receipt-bdt';
const png = 'data:image/png;base64,iVBORw0KGgoAAAAA';
const design = companyPrintingSchema.parse({
  ...defaultPrinting,
  version: 1,
  logo: png,
  compactLogo: png,
  signature: png,
  stamp: png,
  workspaceIdentity: true,
  accent: '#175291',
});
describe('Company documents', () => {
  it('does not expose authorised marks on report, workspace or unposted copies', () => {
    for (const document of ['workspace', 'report', 'voucher', 'receipt', 'invoice'] as const) {
      const brand = printedBrand(
        design,
        { document },
        document === 'workspace' || document === 'report',
      );
      expect(brand.signature).toBeUndefined();
      expect(brand.stamp).toBeUndefined();
      expect(brand.logo).toBe(png);
      expect(brand.compactLogo).toBe(document === 'workspace' ? png : undefined);
    }
    expect(printedBrand(design, { document: 'receipt' }, true).stamp).toBe(png);
    expect(
      printedBrand({ ...design, reportLogo: false }, { document: 'report' }, true).logo,
    ).toBeUndefined();
    expect(
      printedBrand({ ...design, workspaceIdentity: false }, { document: 'workspace' }, true).logo,
    ).toBeUndefined();
  });
  it('accepts old versions and rejects external resources or injected CSS', () => {
    expect(companyPrintingSchema.parse(defaultPrinting)).toEqual(defaultPrinting);
    for (const patch of [
      { accent: 'red;' },
      { compactLogo: 'https://example.org/logo' },
      { displayName: 'a\nb' },
    ])
      expect(companyPrintingSchema.safeParse({ ...design, ...patch }).success).toBe(false);
  });
  it('sums the individually rounded ticket quotes without changing selling prices', () => {
    const prices = ['100.00', '200.00'];
    const quote = receiptQuoteSchema.parse({
      code: 'USD',
      rate: '0.24512345',
      rateDate: '2026-12-29',
      manual: true,
      print: true,
    });
    expect(sumReceiptBdtPrices(prices.map((p) => receiptBdtPrice(p, quote.rate)))).toBe('73.53');
    expect(prices).toEqual(['100.00', '200.00']);
    for (const rate of ['0', '-1', '1e3'])
      expect(receiptQuoteSchema.safeParse({ ...quote, rate }).success).toBe(false);
  });
});
