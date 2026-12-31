import { turnFor, interpret, topicFor } from '../../shared/seri-conversation';
import { it, expect, vi } from 'vitest';
import { infer } from '../../shared/server/seri-qwen';

vi.mock('server-only', () => ({}));

it('does not process private inputs or cancelled questions', async () => {
  expect(await infer({ words: ['123'] }, 'MY')).toBeNull();
  expect(await infer({ words: ['sales'], actor: 'test' }, 'ADMIN')).toBeNull();
  expect(await infer({ words: ['sales'] }, 'BD', AbortSignal.abort())).toBeNull();
});
const examples = [
  ['how many tickets did we sell today', 'tickets'],
  ['what about yesterday', 'tickets', 'tickets'],
  ['how many customers did we serve', 'customers'],
  ['what do we owe suppliers', 'payable'],
  ['how much cash is available', 'cash'],
  ['what do customers owe us', 'receivable'],
  ['how are we doing compared to last month', 'comparison'],
  ['sales forecast', 'forecast'],
  ['profit and expenses', 'earnings'],
  ['unusual sales', 'investigation'],
  ['how much did we collect', 'collections'],
  ['financial summary', 'overview'],
  ['subscription trend', 'trends', '', true],
  ['hello', 'help'],
  ['আজ কত টিকিট বিক্রি হয়েছে', 'tickets'],
  ['berapa pelanggan hari ini', 'customers'],
  ['how many businesses are active', 'active', '', true],
  ['when do subscriptions expire', 'renewals', '', true],
  ['how many are unpaid', 'unpaid', '', true],
  ['open support requests', 'support', '', true],
] as const;
it.skipIf(process.env.SERI_LOCAL_TRIAL !== '1')(
  'runs the pinned local model against public questions only',
  async () => {
    const results = [];
    for (const [q, expected, prior, admin = false] of examples) {
      const input = turnFor(q, prior, admin);
      if (!input) throw Error(q);
      const start = Date.now();
      const model = await infer(input, admin ? 'ADMIN' : 'BD');
      if (!model) throw Error('No local inference response');
      const { topic } = model;
      const checked = interpret(input, topic, admin);
      results.push({
        expected,
        topic,
        checked: checked === 'help' ? checked : topicFor(checked, admin),
        ms: Date.now() - start,
      });
    }
    process.stdout.write('BENCH ' + JSON.stringify(results) + '\n');
    for (const row of results) expect(row.checked).toBe(row.expected);
  },
  210000,
);
it('41 resolves the sample topics without a model wait when RAM is tight', () => {
  for (const [q, expected, prior, admin = false] of examples) {
    const input = turnFor(q, prior, admin);
    if (!input) throw Error(q);
    const answer = interpret(input, 'unclear', admin);
    expect(answer === 'help' ? answer : topicFor(answer, admin), q).toBe(expected);
  }
});
