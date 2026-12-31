import { it, expect } from 'vitest';
import { needsModel, modelWindow } from '../../shared/quick-reports';
it('27 sends only unmatched public wording to inference, within a bounded window', () => {
  expect(needsModel('And yesterday?', true, 'tickets')).toBeUndefined();
  expect(needsModel('How many are unpaid?', true, undefined, true)).toBeUndefined();
  expect(needsModel('cash on hand please', false, undefined)?.words).toContain('cash');
  expect(needsModel('phone 012340', false, undefined)).toBeUndefined();
  const ac = new AbortController();
  const stage = modelWindow(ac.signal);
  ac.abort();
  expect(stage.aborted).toBe(true);
});
import { pairedAsk, salesDelta, compareDays } from './paired-sales';
import { dialogue } from '../../shared/dialogue';
it('28 distinguishes follow-up comparisons and dates across languages', () => {
  expect(pairedAsk('what about today?', 'Tickets yesterday')).toBe('Daily comparison');
  expect(pairedAsk('why?', 'Customers yesterday')).toBe('Yesterday vs prior day');
  expect(pairedAsk('why?', 'Profit and expenses yesterday')).toBeUndefined();
  expect(dialogue('ajke koyta tiket bikri hoise?').report).toBe('Tickets today');
  expect(dialogue('are we growing?', true).report).toBe('Subscription trend');
  const prior = {
    from: '2026-10-01',
    to: '2026-10-01',
    amount: '123.4',
    tickets: 35,
    customers: 7,
    buyingAgents: 2,
  };
  const answer = salesDelta({ ...prior, tickets: 42, amount: '123.4001' }, prior, 'MYR');
  expect(answer).toContain('+7 (+20.0%)');
  expect(answer).toContain('+0.0001');
});
it('28 refuses cross-company day comparisons', async () => {
  await expect(
    compareDays(
      '2026-10-01',
      false,
      { id: 'A', baseCurrency: 'BDT' },
      async () => ({ companyId: 'B' }),
      new AbortController().signal,
    ),
  ).rejects.toThrow();
});
import { commercial, margins, repeat, previousRange, analyse } from './commercial-review';
it('29 ranks actual gross margin and handles repeat names and leap years', () => {
  const r = {
    preparedBy: 'A',
    customer: 'Smith',
    sector: 'KUL',
    selling: '1000.0101',
    cost: '900.01',
  };
  expect(
    margins([r, { ...r, sector: 'DAC', cost: '900.0101' }], 'Route margins', 'BDT')[0],
  ).toContain('KUL · BDT 100.0001');
  expect(() => margins([{ ...r, cost: null }], 'Route margins', 'MYR')).toThrow();
  expect(repeat([r, r], [r, { customer: 'K' }])[1]).toContain('1 of 2 (50.0%)');
  expect(previousRange('2024-03-31', 'this month').to).toBe('2024-02-29');
  expect(commercial('which routes were most profitable last month?')?.title).toBe(
    'Route margins last month',
  );
  expect(commercial('delete refunds')).toBeUndefined();
});
it('29 never shows restricted costs or includes drafts as posted refunds', async () => {
  const read = async () => {
    throw Error('must not read');
  };
  const q = commercial('agent margins');
  const refund = commercial('refund trends');
  if (!q || !refund) throw Error();
  expect((await analyse(q, '2026-01-02', 'BDT', false, read, read, true)).sources).toEqual([]);
  const id = '01937000-0000-7000-8000-000000000001',
    leg = { date: '2026-01-01' };
  const r = {
    id,
    reference: 'r',
    version: 1,
    status: 'posted',
    breakdown: {
      gross: '120',
      supplierCredit: '100',
      netCredit: '100',
      dueBefore: '20',
      dueOffset: '20',
      payout: '80',
      dueAfter: '0',
    },
    journalId: id,
    canReview: false,
    canPost: false,
    isOwner: true,
    receiptNumber: 'X',
    pnr: 'Y',
    billedTo: 'X',
    currency: 'BDT',
    draft: {
      saleId: id,
      entryDate: leg.date,
      tickets: [1],
      action: 'applied',
      supplier: leg,
      customer: leg,
    },
  };
  const result = await analyse(
    refund,
    '2026-01-02',
    'BDT',
    false,
    read,
    async () => ({
      items: [r, { ...r, id: id.slice(0, -1) + '2', status: 'draft' }],
      nextCursor: null,
    }),
    false,
  );
  expect(result.answer).toContain('Payout · BDT 80.0000');
  expect(result.answer).toContain('Posted refunds · 1');
});
import { checks, expenseSignal, refundSignal } from './movement-alerts';
it('30 reviews separate receipts and respects hidden costs and exact thresholds', () => {
  const t = {
    number: '1234567891234',
    carrier: 'BG',
    category: 'adult' as const,
    sell: '100',
    cost: null,
    flight: null,
  };
  const x = { id: 'x', selling: '100', cost: '95', tickets: [t, t] },
    y = { ...x, id: 'y', cost: '95.0001' };
  expect(checks([x], true)(x)).toEqual([]);
  expect(checks([x, y], true)(y)).toEqual(['possible duplicate ticket', 'margin below 5%']);
  expect(checks([x, y], false)(y)).toEqual(['possible duplicate ticket']);
  expect(expenseSignal('115', '100')).toContain('15.0%');
  expect(expenseSignal('115', '0')).toContain('baseline');
  expect(refundSignal(2, 1)).toContain('twice');
  expect(refundSignal(1, 0)).toContain('New');
});
import { cashIntent, cashReport, paymentSplit, directAllowed } from './intelligence';
import { myPrompts } from '../../shared/assistant-profile';
import { relatedHelp } from './workspace-help';
it('31 recognises cash sell and routes only to permitted pages', async () => {
  for (const q of [
    "today's cash sell",
    'Today’s cash sales',
    'cash sell today',
    'cash sales',
    'আজকের ক্যাশ বিক্রি',
    'jualan tunai hari ini',
    "what is today's cash sell?",
  ])
    expect(cashIntent(q)).toBe('Cash sales today');
  expect(cashIntent('and yesterday?', 'Cash sales today')).toBe('Cash sales yesterday');
  expect(cashIntent('cash balance')).toBeUndefined();
  expect(cashIntent('cash received today')).toBe('Payment split today');
  expect(directAllowed({ permissions: [] })).toBe(false);
  expect(
    myPrompts({
      roles: ['cashier'],
      branch: true,
      rank: false,
      ledger: false,
      direct: false,
      cash: false,
    }),
  ).toEqual(['Tickets today', 'Collections today', 'Sales this month', 'Financial overview']);
  expect(relatedHelp('how do I assign staff access?', [])).toBeUndefined();
  const test = {
    items: [],
    totals: { amount: '220.0000', received: '190.0000', balance: '30.0000' },
    currency: 'MYR',
    nextCursor: null,
  };
  const result = await cashReport('Cash sales today', '2026-12-22', 'MYR', async () => test);
  expect(result.answer).toContain('MYR 220.0000');
  expect(result.answer).toContain('cash, bank');
  await expect(
    cashReport('Cash sales today', '2026-12-22', 'BDT', async () => test),
  ).rejects.toThrow();
});
it('31 separates split tenders and ignores drafts', async () => {
  const d = {
    id: '01937000-0000-7000-8000-000000000001',
    currency: 'BDT',
    kind: 'receipt',
    accountingDate: '2026-12-22',
    status: 'posted',
    amount: '300',
  };
  const split = await paymentSplit('Payment split today', d.accountingDate, 'BDT', async (path) =>
    path === 'documents'
      ? { items: [d, { ...d, id: d.id.slice(0, -1) + '2', status: 'draft' }], nextCursor: null }
      : {
          document: d,
          draft: {
            kind: 'receipt',
            payments: [
              { currency: 'BDT', method: 'bank', amount: '280' },
              { currency: 'BDT', method: 'cash', amount: '20' },
            ],
          },
        },
  );
  expect(split.answer).toContain('Cash received · BDT 20.0000');
  expect(split.answer).toContain('Bank received · BDT 280.0000');
});
import { plain, transcript, offline, pushTurn } from '../../shared/seri-actions';
it('32 preserves prior messages and searches the last 24 questions locally', () => {
  const data = Array.from({ length: 33 }, (_, i) => ({
    question: 'cash ' + String(i),
    answer: 'total amount',
  })).reduce<Parameters<typeof pushTurn>[0]>((a, x) => pushTurn(a, x), []);
  expect(data).toHaveLength(24);
  expect(transcript(data, 'CASH 32')).toHaveLength(1);
  expect(plain(data)).toContain('You\ncash 32\n\nSeri AI\ntotal amount');
});
it('32 disables recognition when a local-only engine cannot be verified', async () => {
  expect(await offline(undefined, 'en-US')).toBeUndefined();
});
import { taskDraft, prepared } from './assistant-actions';
it('33 prepares private tasks for explicit review and separates console reports', () => {
  expect(taskDraft('Remind me to check collections tomorrow', '2026-12-31')).toMatchObject({
    title: 'check collections',
    date: '2027-01-01',
  });
  expect(taskDraft('Create a task review sales next Friday', '2027-01-01')).toMatchObject({
    date: '2027-01-08',
  });
  expect(taskDraft('Remind me to check today or tomorrow', '2027-01-01')?.missing).toBe(true);
  expect(prepared('prepare a profit report last month')).toBe('Profit and expenses last month');
  expect(prepared('draft a management summary', true)).toBe('Subscription health');
  expect(prepared('email a management summary')).toBeUndefined();
});
import { SessionAnswers } from '../../shared/assistant-corrections';
import { windows } from '../../shared/dialogue';
it('34 honours local correction, vocabulary, isolation and clearing', () => {
  const local = new SessionAnswers(),
    admin = new SessionAnswers(true);
  expect(local.learn('cash on hand please', 'Financial overview')).toBe(true);
  expect(local.get('Cash on hand please?')).toBe('Financial overview');
  expect(admin.get('cash on hand please')).toBeUndefined();
  expect(admin.learn('support', 'Financial overview')).toBe(false);
  expect(local.learn('details 0123456', 'Sales today')).toBe(false);
  expect(local.learn('delete tickets', 'Tickets today')).toBe(false);
  expect(local.missed('cash today')).toBe(1);
  expect(local.missed('cash today')).toBe(2);
  local.clear();
  expect(local.get('cash on hand please')).toBeUndefined();
});
it('34 checks 640 distinct report questions across spelling variations and date windows', () => {
  const evidence = new Set<string>();
  for (const [subject, words] of Object.entries({
    Tickets: ['tickets', 'tix', 'tikets', 'ticket count', 'bookings'],
    Sales: ['sales', 'sles', 'salse', 'gross sales', 'turnover'],
    Customers: ['customers', 'clients', 'buyers', 'visitors', 'people'],
    'Profit and expenses': ['expenses', 'profit', 'income', 'porfit', 'profits'],
  })) {
    for (const word of words)
      for (const p of windows)
        for (const lead of [
          'Tell me',
          'Can I see',
          'Please show',
          'Show our',
          'Give me our',
          'Could you check',
          'I want to see',
          'What was our',
        ]) {
          const q = lead + ' ' + word + ' ' + p + '?';
          evidence.add(q);
          expect(dialogue(q).report, q).toBe(subject + ' ' + p);
        }
  }
  expect(evidence.size).toBe(640);
});
import { accessSections } from '@erp/contracts';
import { workspaceHelp } from './workspace-help';
it('34 covers each registered page in context, without proposing inaccessible pages', () => {
  expect(accessSections.length).toBeGreaterThan(35);
  for (const section of accessSections) {
    const result = workspaceHelp('Explain this page', accessSections, section.path);
    expect(result?.sources[0]?.report, section.title).toBe(section.path);
    expect(result?.answer, section.path).toContain(section.title);
    expect(workspaceHelp('Explain this page', [], section.path)?.sources).toEqual([]);
  }
  expect(relatedHelp('how can I change my bank account?', accessSections)?.sources[0]?.report).toBe(
    '/master-entry/account',
  );
  expect(relatedHelp('I need to pay a supplier', accessSections)?.sources[0]?.report).toBe(
    '/payment-vouchers/supplier',
  );
});
it('34 does not classify a different date or a mixed currency as verified cash', async () => {
  const read = async () => ({
    items: [],
    totals: { amount: '2300.00', received: '1900.00', balance: '301.00' },
    currency: 'MYR',
    nextCursor: null,
  });
  await expect(cashReport('Cash sales today', '2026-12-22', 'MYR', read)).rejects.toThrow();
  expect(cashIntent('cash sell yesterday and today')).toBeUndefined();
  expect(cashIntent('payment split last month')).toBe('Payment split last month');
  expect(cashIntent('payment split next month')).toBeUndefined();
});
