// Stream the synthetic SQL checkpoints from CountryRecovery without storing identifying data.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { allocateFlight } from '../../apps/worker/mail/flown.mts';
import { documentFor, pdf } from '../../apps/worker/mail/documents.mts';
import { parseFinancialDecimal as decimal } from '../../packages/financial-math/dist/index.js';
let checks = 0;
for await (const text of createInterface({ input: process.stdin })) {
  const batch = JSON.parse(text);
  const { rows } = allocateFlight(batch, batch.day);
  assert(rows.length === 2 || rows.length === 3);
  const sum = (key) => rows.reduce((acc, r) => acc.plus(decimal(r[key])), decimal('0'));
  assert(sum('balance').eq(decimal(batch.outstanding)));
  assert(sum('paid').plus(sum('balance')).plus(sum('applied')).eq(sum('gross')));
  // Values are receipt-level, once per group. The first group has a
  // customer-borne penalty, then an agency-borne penalty. The other is fully refunded.
  const expectedCredit = ['0', '330', '905', '905', '905', '0', '100', '300'];
  const expectedMargin = ['500', '450', '325', '325', '325', '60', '40', '0'];
  assert(rows.every((r) => r.groupName === 'Winter tour'));
  assert(decimal(rows[0].refundCredit).eq(decimal(expectedCredit[checks])));
  assert(decimal(rows[0].margin).eq(decimal(expectedMargin[checks])));
  if (!checks) {
    assert.deepEqual(
      rows.map((r) => r.balance),
      ['100.0000', '90.0000', '60.0000'],
    );
    assert(rows.every((r) => r.status === 'floating'));
    const another = { ...batch.sales[0], party: 'other', number: 'Excluded contact' };
    const data = { ...batch, sales: [...batch.sales, another], outstanding: '500' };
    const store = {
      read: async () => ({ company: 'Flight test', currency: batch.currency }),
      client: { query: async () => ({ rows: [{ v: data }] }) },
    };
    const doc = await documentFor(
      store,
      {},
      { kind: 'flown', party: batch.sales[0].party, repeat: 'once' },
      batch.day,
      {},
    );
    assert.equal(doc.rows.length, 3);
    assert(doc.rows.every((r) => r[0] === batch.sales[0].number));
    assert.equal(doc.totals[0][1], '250.00');
    const file = await pdf(doc, batch.currency === 'BDT');
    assert(file.length > 1000);
  }
  if (checks === 7) assert(rows.every((r) => r.status === 'refunded'));
  checks++;
}
assert.equal(checks, 8);
process.stdout.write('All 8 statement allocations and single-recipient PDF verified.\n');
