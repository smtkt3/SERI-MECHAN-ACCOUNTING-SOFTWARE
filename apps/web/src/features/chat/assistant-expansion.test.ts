import { expect, it } from 'vitest';
import { accessSections } from '@erp/contracts';
import { tips, relatedHelp, workspaceHelp } from './workspace-help';
it('36 indexes the current catalogue and limits links at retrieval', () => {
  for (const item of accessSections) {
    expect(tips[item.path], item.path).toBeTruthy();
    expect(workspaceHelp('Explain this page', [item], item.path)?.sources).toEqual([
      { label: item.title, report: item.path },
    ]);
  }
  const q = 'What is the difference between Journal and Contra voucher?';
  expect(relatedHelp(q, accessSections)?.sources).toHaveLength(2);
  expect(relatedHelp(q, [])).toBeUndefined();
  expect(
    relatedHelp('Why is Maybank missing from receiving accounts?', accessSections)?.answer,
  ).toContain('transaction date');
  expect(relatedHelp('Why is my receipt pending?', accessSections)?.answer).toContain(
    'linked journal',
  );
});
import { conversational as talk } from '../../shared/question-context';
it('37 carries the selected metric and date through mixed language follow-ups', () => {
  expect(talk('Hey Seri AI, how much did we sell today?')).toBe('Sales today');
  expect(talk('How much of that was cash?', 'Sales today')).toBe('Payment split today');
  expect(talk('আর গতকাল?', 'Payment split today')).toBe('Payment split yesterday');
  expect(talk('and last month', 'Route margins this month')).toBe('Route margins last month');
  expect(talk('koto sell hoise ajke')).toBe('Sales today');
  expect(talk('Berapa jumlah jualan semalam?')).toBe('Sales yesterday');
  expect(talk('Who hasnt paid?', '', true)).toBe('Unpaid');
  expect(talk('delete sales today')).toBe('delete sales today');
  expect(talk('yesterday', 'malicious report today')).toBe('yesterday');
});
import { compareCollections } from './report-catalogue';
import { cashIntent, tenderAllowed } from './intelligence';
it('38 compares posted split collections to the last fractional unit in both currencies', async () => {
  expect(cashIntent(talk('is it better', 'Payment split today'))).toBe('Compare collections');
  expect(tenderAllowed({ permissions: [] })).toBe(false);
  for (const currency of ['BDT', 'MYR']) {
    const document = {
      id: '01937000-0000-7000-8000-000000000001',
      currency,
      kind: 'receipt',
      status: 'posted',
      accountingDate: '2026-12-21',
      amount: '1450.0012',
    };
    const result = await compareCollections('2026-12-22', currency, async (path, params) =>
      path === 'documents'
        ? { items: params.from === document.accountingDate ? [document] : [], nextCursor: null }
        : {
            document,
            draft: {
              kind: 'receipt',
              payments: [
                { currency, method: 'bank', amount: '450.0011' },
                { currency, method: 'cash', amount: '1000.0001' },
              ],
            },
          },
    );
    expect(result.answer).toContain('Change -1,450.0012');
    expect(result.answer).toContain(currency);
    expect(result.sources).toHaveLength(1);
    await expect(
      compareCollections('2026-12-22', currency, async () => ({
        items: [document],
        nextCursor: null,
      })),
    ).rejects.toThrow();
  }
});
import { fieldAdvice, diagnose } from '../../shared/page-diagnosis';
it('40 shares only approved captions and excludes form content', () => {
  const answer = fieldAdvice([
    'PNR *',
    'Ticket number 1',
    'PNR',
    'Private customer name',
    '12345678',
    'Bank reference',
  ]);
  expect(answer).toContain('13 digits');
  expect(answer).toContain('six letters');
  expect(answer).not.toMatch(/Private|12345678/);
  expect(answer.match(/PNR/g)).toHaveLength(1);
  expect(fieldAdvice([])).toMatch(/No visible/);
  expect(diagnose('submit the form')).toBeUndefined();
});
import { SuggestionWindow } from '../../shared/suggestion-window';
import { needsModel } from '../../shared/quick-reports';
it('41 skips model calls for deterministic answers and cools down on failures', () => {
  const win = new SuggestionWindow();
  expect(win.ready(0)).toBe(true);
  win.failed(2);
  expect(win.ready(30001)).toBe(false);
  expect(win.ready(30002)).toBe(true);
  expect(needsModel('sales today', true, undefined)).toBeUndefined();
  expect(needsModel('Unpaid', true, undefined, true)).toBeUndefined();
});
import { plain, transcript } from '../../shared/seri-actions';
it('42 makes long resumed threads fully searchable and exportable', () => {
  const items = Array.from({ length: 140 }, (_, i) => ({
    question: 'Question ' + String(i),
    answer: 'Answer ' + String(i),
  }));
  expect(transcript(items, 'Question 139')).toHaveLength(1);
  expect(plain(items)).toContain('Answer 0');
  expect(plain(items)).toContain('Answer 139');
});
import { withinWindow } from '../../shared/suggestion-window';
it('43 releases a non-cancellable server action, ignores stale output and avoids retry loops', async () => {
  const ac = new AbortController(),
    resolvers: ((value: string) => void)[] = [];
  const deferred = {
    promise: new Promise<string>((resolve) => resolvers.push(resolve)),
    resolve: (value: string) => resolvers[0]?.(value),
  };
  const wait = withinWindow(ac.signal, deferred.promise);
  ac.abort();
  expect(await wait).toBeUndefined();
  deferred.resolve('stale');
  expect(await withinWindow(new AbortController().signal, Promise.resolve('current'))).toBe(
    'current',
  );
  expect(await withinWindow(ac.signal, Promise.reject<string>(Error('ignored')))).toBeUndefined();
  const window = new SuggestionWindow();
  window.cold(0);
  expect(window.ready(1199)).toBe(false);
  expect(window.ready(1200)).toBe(true);
  window.cold(1200);
  expect(window.ready(31200)).toBe(true);
  expect(window.ready(31199)).toBe(false);
  window.succeeded();
  window.cold(32000);
  expect(window.ready(33200)).toBe(true);
});
