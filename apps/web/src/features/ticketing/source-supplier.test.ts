import { describe, expect, it } from 'vitest';
import type { TicketParty } from '@erp/contracts';
import { sourceBinding } from './source-supplier';

const shared = { id: 'shared', code: '2111', name: 'Trade payables', dedicated: false };
const dedicated = { id: 'new', code: '2112', name: 'Supplier One payable', dedicated: true };
const party: TicketParty = {
  id: 'supplier-1',
  kind: 'supplier',
  name: 'Supplier One',
  code: 'S1',
  active: true,
  termsDays: 0,
  creditLimit: null,
  phone: null,
  outstanding: '0',
  overdue: '0',
  availableCredit: null,
  applicableCredits: '0',
  control: dedicated,
};
const source = { id: 'source-1', details: { accountId: 'legacy-reference' } };
const link = {
  id: source.id,
  name: 'Source One',
  supplierId: party.id,
  supplierName: party.name,
  active: true,
  approved: true,
  control: dedicated,
};
const directory = {
  supplierAccount: shared,
  suppliers: [party],
  supplierSources: [link],
};

describe('Sources Info supplier payable inheritance', () => {
  it('shows no account before a supplier is chosen and requires a selection', () => {
    const empty = sourceBinding(undefined, directory);
    expect(empty.id).toBeUndefined();
    expect(empty.control).toBeUndefined();
    expect(empty.details).toEqual({});
    expect(empty.issue).toBe('Choose an active supplier.');
  });

  it('uses an active supplier selected by search even after the search result clears', () => {
    const otherPage = { ...directory, suppliers: [] };
    const found = sourceBinding(undefined, otherPage, party);
    expect(found.control).toEqual(dedicated);
    expect(found.details).toEqual({ supplierId: party.id });
    expect(found.issue).toBeUndefined();
    const refreshed = { ...directory, suppliers: [{ ...party, control: shared }] };
    expect(sourceBinding(undefined, refreshed, party).control).toEqual(shared);
  });

  it('preselects the exact parent on Supplier Info and keeps the parent account', () => {
    const embedded = sourceBinding(undefined, { suppliers: [] }, undefined, party);
    expect(embedded.control).toEqual(dedicated);
    expect(embedded.name).toBe(party.name);
    expect(embedded.details).toEqual({ supplierId: party.id });
    expect(embedded.issue).toBeUndefined();
  });

  it('rejects inactive parties and does not fall back to another control', () => {
    const inactive = { ...party, active: false };
    expect(sourceBinding(undefined, { suppliers: [inactive] }, party).issue).toBeTruthy();
    const missing = { id: party.id, name: party.name, kind: party.kind, active: true };
    const result = sourceBinding(undefined, { ...directory, suppliers: [] }, missing);
    expect(result.issue).toContain('Supplier Info');
    expect(result.control).toBeUndefined();
  });

  it('keeps approved source policy authoritative, even when legacy details differ', () => {
    const old = { ...source, details: { ...source.details, supplierId: 'old' } };
    const result = sourceBinding(old, directory, { ...party, id: 'other', control: shared });
    expect(result.approved).toBe(true);
    expect(result.id).toBe(party.id);
    expect(result.control).toEqual(dedicated);
    expect(result.details).toEqual({ accountId: 'legacy-reference' });
  });

  it('preserves old account references when editing unlinked records or explicitly linking one', () => {
    const unlinked = { suppliers: [party] };
    expect(sourceBinding(source, unlinked).details).toEqual(source.details);
    expect(sourceBinding(source, unlinked).issue).toBeUndefined();
    expect(sourceBinding(source, unlinked, party).details).toEqual({
      accountId: 'legacy-reference',
      supplierId: party.id,
    });
  });

  it('drops the previous payable immediately when selecting another unapproved supplier', () => {
    const replacement = { ...party, id: 'other', control: shared };
    const result = sourceBinding(
      source,
      {
        ...directory,
        supplierSources: [{ ...link, approved: false }],
      },
      replacement,
    );
    expect(result.control).toEqual(shared);
    expect(result.details.supplierId).toBe(replacement.id);
  });
});
