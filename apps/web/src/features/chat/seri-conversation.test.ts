import { expect, it } from 'vitest';
import {
  turnFor,
  interpret,
  promptFor,
  topicFor,
  turnSchema,
} from '../../shared/seri-conversation';
import { hasAssistantAccess } from '../../shared/server/seri-grant';
it('limits input to public words and a supported previous topic', () => {
  for (const q of [
    'Ayesha sales',
    'customer 001',
    'passWord',
    'transfer cash',
    'hello@abc.com',
    'send salary',
    'delete all tickets',
    'sales for branch',
    'নাম',
  ])
    expect(turnFor(q)).toBeUndefined();
  expect(turnSchema.safeParse({ words: ['private'], id: 'x' }).success).toBe(false);
  expect(() => promptFor({ words: ['cash'], previous: 'PII' }, false)).toThrow();
  expect(turnFor('cash', 'external')).toEqual({ words: ['cash'] });
});
it('resolves time only with a compatible previous report and rejects ambiguous requests', () => {
  expect(interpret({ words: ['and', 'yesterday'], previous: 'tickets' }, 'overview')).toBe(
    'Tickets yesterday',
  );
  expect(interpret({ words: ['and', 'yesterday'] }, 'sales')).toBeUndefined();
  expect(interpret({ words: ['today', 'yesterday', 'tickets'] }, 'tickets')).toBeUndefined();
  expect(interpret({ words: ['cash', 'yesterday'] }, 'cash')).toBeUndefined();
  expect(interpret({ words: ['sales'] }, 'support')).toBeUndefined();
  expect(interpret({ words: ['sales'] }, 'support', true)).toBeUndefined();
  expect(topicFor('Sales forecast')).toBe('forecast');
});
it('confirms report and section grants before local inference', () => {
  const caps = { permissions: ['travel.reporting.read'] };
  expect(hasAssistantAccess(caps)).toBe(true);
  expect(hasAssistantAccess({ ...caps, sectionAccess: null })).toBe(false);
  expect(hasAssistantAccess({ ...caps, sectionAccess: {} })).toBe(false);
  expect(hasAssistantAccess({ permissions: [] })).toBe(false);
});
