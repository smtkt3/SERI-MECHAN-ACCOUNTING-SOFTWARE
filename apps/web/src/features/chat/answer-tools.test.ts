import { it, expect } from 'vitest';
import { alternatives } from '../../shared/answer-tools';
it('keeps follow-ups within the console or the selected business dimension', () => {
  expect(alternatives('Top agents this month')).toEqual([
    'Top agents today',
    'Top agents last month',
  ]);
  expect(alternatives('Cash coverage')).toEqual(['Collections today', 'Overdue']);
  expect(alternatives('Renewals', true)).toEqual(['Subscription trend', 'Top plans']);
  expect(alternatives('Profit and expenses today')).not.toContain('Profit and expenses today');
});
