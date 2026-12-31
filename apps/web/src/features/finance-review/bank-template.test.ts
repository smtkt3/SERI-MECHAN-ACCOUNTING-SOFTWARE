import { describe, expect, it } from 'vitest';
import {
  bankRow,
  bankSignedColumns,
  bankSplitColumns,
  gatewayRow,
  importStatement,
  sha256,
} from './statement-files';

const file = (csv: string) => new File([csv], 'statement.csv', { type: 'text/csv' });
const read = (csv: string) => importStatement(file(csv), bankRow, bankSignedColumns);
const signed = bankSignedColumns.join(',');
const split = bankSplitColumns.join(',');
describe('Bank CSV templates', () => {
  it('retains the original byte checksum, quoted evidence and signed precision', async () => {
    const csv = '\ufeff' + signed + '\r\nA,2026-12-30,MYR,-12.0001,J1|J2,"Bank, ref"\r\n';
    const result = await read(csv);
    expect(result.rows[0]).toMatchObject({
      amount: '-12.0001',
      reference: 'A',
      ledger_references: 'J1|J2',
      evidence: 'Bank, ref',
    });
    expect(result.sha256).toBe(await sha256(await file(csv).arrayBuffer()));
  });
  it('converts bank credits to deposits and debits to withdrawals without floating point', async () => {
    const rows = (
      await read(
        split + '\nA,2026-12-30,BDT,0,100.0001,,E1\nB,2026-12-30,BDT,9007199254740993.1234,,,E2',
      )
    ).rows;
    expect(rows.map((r) => r.amount)).toEqual(['100.0001', '-9007199254740993.1234']);
  });
  it('supports reordered headings, whitespace and optional ledger references', async () => {
    const input = ' Evidence , CURRENCY , dAtE,reference , AMOUNT';
    expect((await read(input + '\nE,MYR,2026-12-30,A,0.0001')).rows[0]?.ledger_references).toBe('');
    expect(
      (await read(input + ',Ledger  References\nE,MYR,2026-12-30,A,50,J1')).rows[0]
        ?.ledger_references,
    ).toBe('J1');
    expect(
      (await read('reference,date,currency,credit,debit,evidence\nA,2026-12-30,BDT,,23,E')).rows[0]
        ?.amount,
    ).toBe('-23');
  });
  it.each(['0,0', ',', '1,2', '-2,', '1e2,', '12.00001,', 'x,3', '0,-1'])(
    'rejects ambiguous or malformed split %s',
    async (pair) => {
      await expect(read(split + '\nA,2026-12-30,MYR,' + pair + ',,E')).rejects.toThrow(/row 1/);
    },
  );
  const valid = 'A,2026-12-30,MYR,5,,E';
  it.each([
    'a,2026-12-30,MYR,7,,F',
    ',,,,,',
    'B,30/12/2026,MYR,3,,E',
    'B,2026-02-29,MYR,3,,E',
    'B,2026-12-30,,3,,E',
    'B,2026-12-30,MYR,0,,E',
    'B,2026-12-30,MYR,3,J1|J1,E',
    'B,2026-12-30,MYR,3,,',
    'B,2026-12-30,MYR,3,E',
  ])('rejects invalid or duplicate data rows %s', async (bad) => {
    await expect(read(signed + '\n' + valid + '\n' + bad)).rejects.toThrow(/row 2/);
  });
  it.each([
    signed + ',Amount',
    split + ',amount',
    signed.replace('amount', 'credit'),
    signed + ',unknown',
  ])('rejects mixed, duplicate and unknown headers %s', async (h) => {
    await expect(read(h + '\n' + valid)).rejects.toThrow(/headings|optional/);
  });
  it('leaves other statement import rules unchanged', async () => {
    const cols = Object.keys(gatewayRow.shape);
    await expect(
      importStatement(file(cols.join(',').toUpperCase() + '\n' + valid), gatewayRow, cols),
    ).rejects.toThrow(/headers/);
  });
});
