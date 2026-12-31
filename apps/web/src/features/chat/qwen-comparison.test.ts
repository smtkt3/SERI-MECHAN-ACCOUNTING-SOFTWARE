import {
  turnFor,
  interpret,
  topicFor,
  topicPrompt,
  promptFor,
  options,
} from '../../shared/seri-conversation';
import { it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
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
  ['how many people bought tickets today', 'customers'],
  ['what is our gross sales value', 'sales'],
  ['ticket volume this month', 'tickets'],
  ['how much is left in the bank', 'cash'],
  ['what do we owe', 'payable'],
  ['what are we owed', 'receivable'],
  ['payments received this month', 'collections'],
  ['how much did we sell', 'sales'],
  ['jumlah tiket dijual hari ini', 'tickets'],
  ['গতকাল কত গ্রাহক', 'customers'],
  ['how many subscriptions are unpaid', 'unpaid', '', true],
  ['how many support cases are open', 'support', '', true],
] as const;
it('preserves direction, language and follow-up context for the reference topics', () => {
  for (const [q, expected, previous, owner = false] of examples) {
    const value = turnFor(q, previous, owner);
    if (!value) throw Error(q);
    const report = interpret(value, expected, owner);
    expect(report === 'help' ? report : topicFor(report, owner)).toBe(expected);
  }
});
it.skipIf(process.env.SERI_COMPARE !== '1')(
  'runs the pinned local model against public questions only',
  async () => {
    const home = process.env.LOCALAPPDATA;
    if (!home || process.platform !== 'win32') throw Error('Local comparison only');
    const key = await readFile(
      join(home, 'Seri Mechan Accounting', 'Qwen-local', 'inference.key'),
      'utf8',
    );
    if (!/^[A-F0-9]{64}$/.test(key)) throw Error('Model credential not configured');
    for (const [q, , previous, admin = false] of examples)
      if (!turnFor(q, previous, admin)) throw Error(q);
    const results = [];
    for (const [q, expected, prior, admin = false] of examples) {
      const input = turnFor(q, prior, admin);
      if (!input) throw Error(q);
      const start = Date.now();
      const constrained = process.env.SERI_COMPARE_FORMAT === 'choice';
      const body = constrained ? topicPrompt(input, admin) : promptFor(input, admin);
      const response = await fetch(
        'http://127.0.0.1:4892' + (constrained ? '/completion' : '/v1/chat/completions'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + key },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(40000),
          redirect: 'error',
        },
      );
      if (!response.ok) throw Error('Comparison runner unavailable');
      const responseBody: unknown = await response.json();
      let topic: string;
      try {
        if (constrained) {
          topic = z
            .object({ content: z.string().max(30), stopped_limit: z.literal(false).optional() })
            .parse(responseBody).content;
        } else {
          const answer = z
            .object({
              choices: z.tuple([
                z.object({
                  finish_reason: z.literal('stop'),
                  message: z.object({ content: z.string().max(100) }),
                }),
              ]),
            })
            .parse(responseBody);
          topic = z
            .strictObject({ topic: z.string() })
            .parse(JSON.parse(answer.choices[0].message.content)).topic;
        }
        if (!options(admin).includes(topic)) topic = 'invalid';
      } catch {
        topic = 'invalid';
      }
      const checked = interpret(input, topic, admin);
      results.push({
        expected,
        topic,
        checked: checked === 'help' ? checked : topicFor(checked, admin),
        ms: Date.now() - start,
      });
    }
    process.stdout.write('BENCH ' + JSON.stringify(results) + '\n');
    expect(results).toHaveLength(32);
    if (process.env.SERI_COMPARE_FORMAT === 'choice')
      expect(results.filter((row) => row.topic === 'invalid')).toHaveLength(0);
  },
  520000,
);
