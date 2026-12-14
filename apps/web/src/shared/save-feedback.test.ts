import { describe, expect, it, vi } from 'vitest';
import { notifySaved, onSaved, savedMessage } from './save-feedback';

describe('Workspace save feedback', () => {
  it('stays silent for reads, including registers served through POST', () => {
    expect(savedMessage('accounting/accounts', 'GET', {})).toBeUndefined();
    expect(savedMessage('travel/ticketing/sales-register', 'POST', { items: [] })).toBeUndefined();
  });

  it('distinguishes saved documents and drafts from posted transactions', () => {
    const documentPath = 'travel/ticketing/documents';
    const journalPath = 'accounting/journal-workflows';
    expect(savedMessage(documentPath, 'POST', { journalId: null })).toBe('Document saved');
    expect(savedMessage(documentPath, 'POST', { journalId: 'posted' })).toBe('Transaction posted');
    expect(savedMessage(journalPath, 'POST', {})).toBe('Draft saved');
    expect(savedMessage(journalPath + '/1/post', 'POST', {})).toBeUndefined();
    expect(savedMessage(journalPath + '/1/post', 'POST', { journalId: 'posted' })).toBe(
      'Transaction posted',
    );
  });

  it('passes the session and company to active listeners and unsubscribes on cleanup', () => {
    const listener = vi.fn();
    const unsubscribe = onSaved(listener);
    try {
      notifySaved('operations/calendar', 'POST', {}, 'session-a', 'company-a');
      notifySaved('travel/ticketing/sales-register', 'POST', {}, 'session-a', 'company-a');
    } finally {
      unsubscribe();
    }
    notifySaved('operations/calendar', 'POST', {}, 'session-b', 'company-b');
    expect(listener).toHaveBeenCalledExactlyOnceWith('Changes saved', 'session-a', 'company-a');
  });
});
