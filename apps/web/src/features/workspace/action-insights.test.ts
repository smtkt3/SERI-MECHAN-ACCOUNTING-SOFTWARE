import { describe, expect, it } from 'vitest';
import {
  actionRulesSchema,
  exceptionSummarySchema,
  exceptionListQuerySchema,
} from '@erp/contracts';
import { turnFor, promptFor, topicPrompt } from '@/shared/seri-conversation';
import { actionAnswer, actionIntent, limited } from './action-insights';
const topic = {
  label: 'Customer balance',
  count: 2,
  urgent: 1,
  overdue: 1,
  recurring: 1,
  currency: 'MYR',
  amount: '140.5000',
  rule: 'customer-debt-due',
  category: 'receivables',
};
const stats = exceptionSummarySchema.parse({
  open: 3,
  critical: 1,
  assignedToMe: 2,
  overdue: 1,
  awaitingVerification: 0,
  resolvedToday: 1,
  acceptedRiskToday: 0,
  cancelledToday: 0,
  detectors: [],
  reminders: [],
  briefing: {
    day: '2026-12-30',
    unassigned: 1,
    recurred: 1,
    topics: [
      topic,
      {
        ...topic,
        label: 'Supplier balance',
        currency: 'BDT',
        category: 'payables',
        rule: 'supplier-debt-due',
        amount: '190.5000',
      },
    ],
  },
});
describe('Action Centre briefings', () => {
  it('keeps individual currency amounts separate and flags gaps', () => {
    const reply = actionAnswer(stats, actionIntent('How much is affected?'));
    expect(limited(stats)).toBe(true);
    expect(reply.answer).toContain('MYR 140.50');
    expect(reply.answer).toContain('BDT 190.50');
    expect(reply.answer).not.toContain('331.00');
    expect(reply.answer).toContain('still need checking');
    expect(reply.sources).toHaveLength(2);
  });
  it('links to verified queues and keeps receipt information outside model input', () => {
    const input = turnFor('What should I fix first?');
    expect(input).toBeDefined();
    if (input) {
      const call = topicPrompt({ ...input, previous: 'actionCentre' }, false);
      expect(call.prompt).toContain('What is overdue? -> late');
      expect(call.grammar).toContain('"urgent"');
      expect(call.grammar).not.toContain('"profit"');
      expect(call.prompt).not.toContain('140.50');
    }
    if (input)
      expect(
        JSON.stringify(promptFor({ ...input, previous: 'actionCentre' }, false)),
      ).not.toContain('140.50');
    for (const query of [
      'post this receipt',
      'approve payments',
      'assign staff',
      'resolve all cases',
    ]) {
      expect(actionAnswer(stats, actionIntent(query)).sources).toHaveLength(0);
    }
    expect(turnFor('show overdue TR-2026-000007 for name@example.org')).toBeUndefined();
    for (const q of [
      'urgent',
      'Which issues are repeating?',
      'What is overdue?',
      'my tasks',
      'unassigned',
      'review',
      'refunds',
      'bank',
      'amounts',
      'summary',
    ]) {
      const answer = actionAnswer(stats, actionIntent(q));
      expect(answer.sources.length).toBeGreaterThan(0);
      for (const s of answer.sources) {
        const url = new URL(s.report, 'http://localhost');
        expect(url.pathname).toBe('/exceptions');
        expect(
          exceptionListQuerySchema.safeParse(Object.fromEntries(url.searchParams)).success,
        ).toBe(true);
      }
    }
  });
  it('rejects duplicate queues, invalid staff, hours and group filters', () => {
    const route = { category: 'payables', priority: 'high', staff: null };
    const policy = { dailyEmail: false, hour: 9, routes: [route], escalateAfter: null };
    expect(actionRulesSchema.safeParse(policy).success).toBe(true);
    for (const changes of [
      { hour: 24 },
      { routes: [route, route] },
      { routes: [{ ...route, staff: 'anyone' }] },
    ])
      expect(actionRulesSchema.safeParse({ ...policy, ...changes }).success).toBe(false);
    expect(exceptionListQuerySchema.safeParse({ cluster: 'anything' }).success).toBe(false);
  });
});
