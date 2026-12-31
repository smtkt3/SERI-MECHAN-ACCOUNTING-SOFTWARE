import { it, expect } from 'vitest';
import { dialogue, windows } from '../../shared/dialogue';
it('handles 320 phrasing and period combinations', () => {
  const names = {
    Tickets: ['tickets', 'tix', 'tikets', 'ticktes', 'bookings'],
    Customers: ['customers', 'buyers', 'people', 'clients', 'custmers'],
    Sales: ['sales', 'turnover', 'salse', 'gross sales', 'total sales'],
    'Profit and expenses': ['profit', 'expenses', 'income', 'margin', 'porfit'],
  };
  let checked = 0;
  for (const [label, words] of Object.entries(names))
    for (const word of words)
      for (const lead of ['Show me ', 'Can you check ', 'What is our ', 'Please give me '])
        for (const period of windows) {
          const question = lead + word + ' ' + period + '?';
          expect(dialogue(question).report, question).toBe(label + ' ' + period);
          checked++;
        }
  expect(checked).toBe(320);
});
it('supports mixed language and refuses unsupported scopes and changes', () => {
  expect(dialogue('আজ কত ticket বিক্রি হয়েছে?').report).toBe('Tickets today');
  expect(dialogue('berapa tickets semalam').report).toBe('Tickets yesterday');
  expect(dialogue('How many clients are unpaid?', true).report).toBe('Unpaid');
  expect(dialogue('balance').options).toHaveLength(3);
  for (const s of [
    'delete tickets',
    'my password',
    'sales for a different branch',
    'show tickets last year',
    'sales jane',
    'new customers today',
    'today or yesterday',
  ])
    expect(dialogue(s).report).toBeUndefined();
});
import { continuity, eraseIntent } from '../../shared/turn-context';
it('carries subject or period only inside the current conversation', () => {
  expect(continuity('and yesterday?', ['Tickets today']).report).toBe('Tickets yesterday');
  expect(continuity('same for sales', ['Top routes last month']).report).toBe('Sales last month');
  expect(continuity('and expenses', ['Customers yesterday']).report).toBe(
    'Profit and expenses yesterday',
  );
  expect(continuity('semalam', ['Top agents today']).report).toBe('Top agents yesterday');
  expect(continuity('last month', ['Unpaid'], true).report).toBe('Subscription trend');
  expect(continuity('yesterday', [])).toEqual({});
  expect(continuity('go back', ['Sales today', 'Tickets today']).report).toBe('Tickets today');
  expect(eraseIntent('Start over')).toBe(true);
});
import { workspaceHelp } from './workspace-help';
it('guides only to pages granted in this workspace', () => {
  const links = [
    { title: 'Receipt', path: '/ticketing', group: 'Ticketing' },
    { title: 'Calendar', path: '/calendar', group: 'Workspace' },
  ];
  expect(workspaceHelp('how do I create a receipt?', links, '/')?.sources[0]?.report).toBe(
    '/ticketing',
  );
  expect(workspaceHelp('Explain this page', links, '/calendar')?.answer).toContain('reminders');
  expect(workspaceHelp('where is payroll?', links, '/')?.sources).toEqual([]);
  expect(
    workspaceHelp('where is login', [{ title: 'login', path: '//outside', group: 'bad' }], '/')
      ?.sources,
  ).toEqual([]);
});
import { rankQuestion, breakdown, range, registerRows } from './sales-breakdown';
const day = '2026-12-18';
const receipt = {
  id: '019a1234-0000-7000-8000-111111111111',
  currency: 'MYR',
  documentNumber: 'D',
  accountingDate: day,
  customer: 'Dummy',
  contactPhone: null,
  sector: 'ABC-XYZ',
  source: 'A',
  pnr: 'B',
  status: 'posted',
  preparedBy: 'Demo',
  selling: '90.1234',
  cost: '80.0001',
  collected: '0',
  outstanding: '90.1234',
  tickets: [
    {
      number: '123',
      category: 'adult',
      carrier: 'AB',
      flight: null,
      sell: '90.1234',
      cost: '80.0001',
    },
  ],
};
const page = { snapshot: 'token', total: 1, page: 1, pageSize: 100, items: [receipt] };
it('uses complete authorized posted lists with exact margin and no private fields', async () => {
  for (const field of ['routes', 'agents', 'staff', 'airlines', 'customers'] as const) {
    const result = await breakdown({ field, period: 'today' }, day, 'MYR', true, async () => page);
    expect(result.answer).toContain('10.1233');
    const limited = await breakdown(
      { field, period: 'today' },
      day,
      'MYR',
      false,
      async () => page,
    );
    expect(limited.answer).not.toContain('Margin');
  }
  for (const change of [
    { total: 3 },
    { snapshot: '' },
    { items: [{ ...receipt, status: 'draft' }] },
    { items: [{ ...receipt, currency: 'BDT' }] },
    { items: [{ ...receipt, selling: '120' }] },
  ])
    await expect(
      registerRows({ from: day, to: day }, 'MYR', async () => ({ ...page, ...change })),
    ).rejects.toThrow();
  expect(range('2028-03-14', 'last month').to).toBe('2028-02-29');
  expect(rankQuestion('Which agent contributed most?', 'Sales yesterday')).toEqual({
    field: 'agents',
    period: 'yesterday',
  });
});
it('does not request a different branch in an assigned view', async () => {
  const ids: string[] = [];
  const view = {
    companyWide: false,
    id: 'only',
    choices: [
      { id: 'only', code: 'A', name: 'Allowed' },
      { id: 'not', code: 'B', name: 'Blocked' },
    ],
  };
  await expect(
    breakdown({ field: 'branches', period: 'today' }, day, 'BDT', false, async () => page, {
      company: 'demo',
      view,
      load: async (id) => {
        ids.push(id);
        return {};
      },
    }),
  ).rejects.toThrow();
  expect(ids).toEqual(['only']);
});
import { liquidity } from './financial-overview';
import { reviewReceipts, reviewIntent } from './finance-review';
it('reconciles dates and cash before estimating ticket coverage', () => {
  const age = {
    notDue: '100',
    dueToday: '20',
    days1To30: '40.3001',
    days31To60: '0',
    over60: '0',
    unknown: '0',
  };
  const side = { numerical: 'matched' as const, ageing: age };
  const row = {
    cashBankBalance: '50',
    outstandingPayables: '160.3001',
    currency: 'BDT',
    complete: true,
    configured: true,
    debtCoverage: { receivable: side, payable: side },
  };
  expect(liquidity(row, true)).toContain('Shortfall · BDT 10.3001');
  expect(liquidity(row, false)).not.toContain('10.3001');
  expect(liquidity({ ...row, outstandingPayables: '1' }, true)).toContain('unavailable');
  age.unknown = '1';
  expect(liquidity({ ...row, outstandingPayables: '161.3001' }, true)).toContain('unavailable');
  expect(reviewIntent('Can we pay suppliers?')).toBe('Cash coverage');
});
it('checks size independently from cost and suppresses unauthorized margins', async () => {
  const items = ['10', '10', '10', '10', '20'].map((selling, i) => ({
    ...receipt,
    id: receipt.id.slice(0, -1) + String(i),
    selling,
    tickets: [{ ...receipt.tickets[0], sell: selling }],
  }));
  for (const cost of [true, false]) {
    const result = await reviewReceipts('today', day, 'MYR', cost, async () => ({
      ...page,
      total: 5,
      items,
    }));
    expect(result.answer).toContain(cost ? '5 flagged' : '1 flagged');
    expect(result.answer.includes('below cost')).toBe(cost);
  }
});

import { prioritiesFor, dailyAsk } from './daily-review';
it('prioritizes reconciliation and shows only accessible follow-ups', () => {
  expect(dailyAsk('What should I focus on today?')).toBe(true);
  expect(prioritiesFor(['Partial data', 'Supplier overdue'], true, true)).toEqual([
    'Financial overview',
  ]);
  expect(prioritiesFor(['Supplier due today'], true, true)).toEqual([
    'Cash coverage',
    'Overdue',
    'Receipt review today',
  ]);
  expect(prioritiesFor(['Supplier due today'], false, false)).toEqual([
    'Overdue',
    'Sales forecast',
  ]);
});
import { IntentCache } from '../../shared/intent-cache';
it('limits reusable topic decisions to public vocabulary, session, prior topic and expiry', () => {
  const topics = new IntentCache(),
    q = { words: ['sales'] };
  topics.save(q, 'sales', false, 100);
  expect(topics.get(q, false, 200)).toBe('sales');
  expect(topics.get(q, true, 200)).toBeUndefined();
  expect(topics.get({ ...q, previous: 'customers' }, false, 200)).toBeUndefined();
  expect(topics.get(q, false, 180100)).toBeUndefined();
  topics.save({ words: ['invalid123'] }, 'sales');
  expect(topics.get({ words: ['invalid123'] })).toBeUndefined();
  topics.save(q, 'sales');
  topics.clear();
  expect(topics.get(q)).toBeUndefined();
});
import { interpret } from '../../shared/seri-conversation';
it('separates what we owe from what we are owed even if the model chose incorrectly', () => {
  expect(dialogue('What are we owed?').report).toBe('Receivables');
  expect(interpret({ words: ['what', 'are', 'we', 'owed'] }, 'payable')).toBe('Receivables');
  expect(interpret({ words: ['what', 'do', 'we', 'owe'] }, 'receivable')).toBe('Payables');
});
