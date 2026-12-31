import { describe, it, expect } from 'vitest';
import { recordRef, messageLink, readLink } from './record-links';
describe('Private record links', () => {
  const id = '019b4a00-0000-7000-8000-000000000123';
  it('only links to canonical workspace records and reports', () => {
    for (const path of [
      '/ticketing/' + id,
      '/calendar?entry=' + id,
      '/cash-book',
      '/receive-vouchers/' + id,
    ])
      expect(readLink(messageLink(path))?.path).toBe(path);
    expect(recordRef('/calendar?entry=' + id)?.focus).toBe(id);
  });
  it('rejects raw URLs, foreign companies, query strings and session data', () => {
    for (const path of [
      'https://example.com',
      '//other.com',
      '/workspace/' + id + '/calendar',
      '/cash-book?email=x',
      '/calendar?entry=' + id + '&token=abc',
      '/settings',
      '/ticketing/new-sale',
      '/ticketing/../dashboard',
      '/ticketing/' + id + '#hash',
    ])
      expect(readLink(messageLink(path))).toBeUndefined();
  });
});
