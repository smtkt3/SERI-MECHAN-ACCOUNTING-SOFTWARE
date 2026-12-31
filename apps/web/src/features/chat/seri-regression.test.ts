import { expect, it } from 'vitest';
import { conversational } from '../../shared/question-context';
import { cashIntent } from './intelligence';
import { accessSections } from '@erp/contracts';
import { workspaceHelp } from './workspace-help';
import { dialogue, windows } from '../../shared/dialogue';
it('43 recognises 480 distinct requests across sales, ticket counts and tender types', () => {
  const samples = new Set<string>();
  for (const prefix of ['', 'please ', 'hey seri ', 'could you check ', 'can you tell me ', 'pls '])
    for (const [metric, list] of [
      [
        'Sales',
        [
          'how much did we sell',
          'sales figures',
          'total selling',
          'what were our sales',
          'what did we sell',
        ],
      ],
      [
        'Tickets',
        [
          'tickets sold',
          'how many tickets did we sell',
          'how many tickets have we sold',
          'how many tickets were sold',
        ],
      ],
      ['Customers', ['how many unique buyers', 'how many customers did we serve', 'koto customer']],
      [
        'Cash sales',
        ['cash sales figures', 'cash sell koto', 'how much were cash sales', 'cash bikri koto'],
      ],
      [
        'Payment split',
        [
          'cash vs bank',
          'how much was paid in cash',
          'bank and cash collections',
          'how much was paid by bank',
        ],
      ],
    ] as const)
      for (const phrase of list)
        for (const window of windows) {
          const q = prefix + phrase + ' ' + window + '?';
          samples.add(q);
          const value = conversational(q);
          const actual = cashIntent(value) ?? dialogue(value).report;
          expect(actual, q).toBe(metric + ' ' + window);
        }
  expect(samples.size).toBe(480);
});
it('43 does not restore help links after a section is removed', () => {
  for (const item of accessSections) {
    const allowed = accessSections.filter((s) => s.path !== item.path);
    const guide = workspaceHelp('Explain this page', allowed, item.path);
    expect(guide?.sources.some((x) => x.report === item.path) ?? false).toBe(false);
  }
});
