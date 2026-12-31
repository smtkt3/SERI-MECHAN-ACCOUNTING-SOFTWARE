import type { TicketSaleRegister } from '@erp/contracts';
import { describe, expect, it, vi } from 'vitest';
import { prepareReceiptPrint } from './receipt-print';

function pageOf(page: number, total: number, tickets = 1): TicketSaleRegister {
  const offset = (page - 1) * 100;
  return {
    page,
    total,
    pageSize: 100,
    snapshot: 'fixture',
    items: Array.from({ length: Math.min(total - offset, 100) }, (_, index) => ({
      id: String(offset + index + 1).padStart(8, '0'),
      currency: 'MYR',
      accountingDate: '2026-12-14',
      sector: 'KUL-PEN',
      customer: 'Test',
      source: 'Test',
      preparedBy: null,
      documentNumber: null,
      contactPhone: null,
      status: 'draft',
      pnr: 'SYN',
      cost: null,
      selling: '10.0000',
      collected: null,
      outstanding: null,
      tickets: Array.from({ length: tickets }, () => ({
        number: '000123',
        category: 'adult',
        carrier: 'MH',
        flight: null,
        sell: '10.0000',
        cost: null,
      })),
    })),
  };
}

function request(total: number, tickets = 1) {
  return {
    mode: 'list' as const,
    total,
    oldest: true,
    signal: new AbortController().signal,
    load: vi.fn((page: number) => Promise.resolve(pageOf(page, total, tickets))),
    onProgress: vi.fn(),
  };
}

describe('Receipt register printing', () => {
  it('prints all small matches once and preserves hidden costs and exact amounts', async () => {
    const args = request(101);
    const batch = await prepareReceiptPrint(args);
    expect(batch.rows).toHaveLength(101);
    expect(batch.rows[100]).toMatchObject({ selling: '10.0000', cost: null, contactPhone: null });
    expect(batch.next).toBeUndefined();
    expect(args.onProgress.mock.calls).toEqual([[100], [101]]);
  });

  it('checks newest-first ordering and rejects duplicate or reversed keys', async () => {
    const args = request(2);
    args.oldest = false;
    await expect(prepareReceiptPrint(args)).rejects.toThrow('changed');
    const reversed = pageOf(1, 2);
    reversed.items.reverse();
    args.load.mockResolvedValue(reversed);
    await expect(prepareReceiptPrint(args)).resolves.toMatchObject({ rows: reversed.items });
    const duplicate = pageOf(1, 2);
    const first = duplicate.items[0];
    if (!first) throw new Error('Missing test fixture');
    duplicate.items[1] = first;
    args.load.mockResolvedValue(duplicate);
    await expect(prepareReceiptPrint(args)).rejects.toThrow('changed');
  });

  it('refuses snapshot drift, metadata mismatches and incomplete pages before printing', async () => {
    for (const corrupt of [
      { snapshot: undefined },
      { snapshot: 'changed' },
      { total: 102 },
      { page: 1 },
      { pageSize: 50 as const },
      { items: [] },
    ]) {
      const args = request(101);
      args.load
        .mockResolvedValueOnce(pageOf(1, 101))
        .mockResolvedValueOnce({ ...pageOf(2, 101), ...corrupt });
      await expect(prepareReceiptPrint(args)).rejects.toThrow(/changed|incomplete/);
    }
  });

  it('bounds large lists, carries the snapshot forward and rejects changed continuations', async () => {
    const args = request(1001);
    const batch = await prepareReceiptPrint(args);
    expect(batch.rows).toHaveLength(1000);
    expect(args.load).toHaveBeenCalledTimes(10);
    expect(batch.next?.offset).toBe(1000);
    const next = await prepareReceiptPrint({ ...args, resume: batch.next });
    expect(next.rows.map((row) => row.id)).toEqual(['00001001']);
    expect(next.next).toBeUndefined();
    args.load.mockResolvedValueOnce({ ...pageOf(11, 1001), snapshot: 'changed' });
    await expect(prepareReceiptPrint({ ...args, resume: batch.next })).rejects.toThrow('changed');
  });

  it('keeps an oversized group on one receipt across print batches', async () => {
    const args = { ...request(2, 1100), mode: 'details' as const };
    const batch = await prepareReceiptPrint(args);
    expect(batch.rows).toHaveLength(1);
    expect(batch.rows[0]?.tickets).toHaveLength(1100);
    const next = await prepareReceiptPrint({ ...args, resume: batch.next });
    expect(next.rows).toHaveLength(1);
    expect(next.next).toBeUndefined();
  });

  it('resumes inside a page without splitting ticket groups or dropping receipts', async () => {
    const args = { ...request(21, 60), mode: 'details' as const };
    const batch = await prepareReceiptPrint(args);
    expect(batch.rows).toHaveLength(16);
    const next = await prepareReceiptPrint({ ...args, resume: batch.next });
    expect([...batch.rows, ...next.rows]).toEqual(pageOf(1, 21, 60).items);
    expect(next.next).toBeUndefined();
  });

  it('stops after cancellation even if a pending request still resolves', async () => {
    const controller = new AbortController();
    const args = request(101);
    args.load.mockImplementation((page) => {
      controller.abort();
      return Promise.resolve(pageOf(page, 101));
    });
    await expect(prepareReceiptPrint({ ...args, signal: controller.signal })).rejects.toMatchObject(
      {
        name: 'AbortError',
      },
    );
    expect(args.load).toHaveBeenCalledOnce();
    expect(args.onProgress).not.toHaveBeenCalled();
  });
});
