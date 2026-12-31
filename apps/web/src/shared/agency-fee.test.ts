import { describe, it, expect } from 'vitest';
import { autoFee, editPrice, finalPrice, difference, withFee, type Price } from './agency-fee';
describe('Agency fee included in the final selling price', () => {
  it.each(['MYR', 'BDT'])('keeps a single gross %s amount when editing a ticket or invoice', () => {
    const initial = { cost: '100', sell: '145.50' };
    expect(autoFee(initial.cost, initial.sell)).toBe('45.50');
    const custom = editPrice(initial, undefined, 'agencyFee', '20');
    expect(custom.price).toEqual({ cost: '100', sell: '120.00' });
    const held = editPrice(custom.price, custom.custom, 'cost', '125');
    expect(held.price.sell).toBe('145.00');
    const reset = editPrice(held.price, held.custom, 'auto', '');
    expect(reset.custom).toBeUndefined();
    const changed = editPrice(reset.price, reset.custom, 'cost', '130');
    expect(changed.price.sell).toBe('145.00');
    expect(autoFee(changed.price.cost, changed.price.sell)).toBe('15.00');
  });
  it('supports an explicit zero fee and returns to Auto on selling price entry', () => {
    const free = editPrice({ cost: '12', sell: '15' }, undefined, 'agencyFee', '0');
    expect(free.price.sell).toBe('12.00');
    expect(editPrice(free.price, free.custom, 'cost', '20').price.sell).toBe('20.00');
    const next = editPrice(free.price, free.custom, 'sell', '17');
    expect(next.custom).toBeUndefined();
    expect(next.price.sell).toBe('17');
  });
  it('keeps a legacy base and separate fee until the user reprices', () => {
    const initial: Price = { cost: '100.0000', sell: '147.0000', agencyFee: '6.0000' };
    expect(finalPrice(initial)).toBe('153.00');
    const next = editPrice(initial, undefined, 'sell', '175');
    expect(next.price).toEqual({ cost: '100.0000', sell: '100.00', agencyFee: '75.00' });
    expect(finalPrice(next.price)).toBe('175.00');
    const custom = editPrice(next.price, undefined, 'agencyFee', '20.75');
    expect(custom.price.sell).toBe('100.00');
    expect(finalPrice(custom.price)).toBe('120.75');
  });
  it('preserves negative margins and never generates a negative fee', () => {
    const loss = editPrice(
      { cost: '130', sell: '100', agencyFee: '30' },
      undefined,
      'sell',
      '105.55',
    );
    expect(loss.price.agencyFee).toBe('0.00');
    expect(finalPrice(loss.price)).toBe('105.55');
    expect(difference(loss.gross, '130')).toBe('-24.45');
  });
  it('retains exact sub-cent costs and avoids float arithmetic even above the safe integer range', () => {
    expect(autoFee('0.1001', '0.3005')).toBe('0.2004');
    expect(withFee('0.1', '0.2')).toBe('0.30');
    expect(autoFee('9007199254740992.01', '9007199254740992.03')).toBe('0.02');
  });
  it('invalid input cannot become a valid new selling amount', () => {
    for (const v of ['-1', '1.', '1.22345', '+12', '1e1', 'foo', '-0']) {
      expect(editPrice({ cost: '6', sell: '7' }, undefined, 'agencyFee', v).price.sell).toBe('');
      expect(autoFee(v, '3')).toBe('');
    }
  });
});
