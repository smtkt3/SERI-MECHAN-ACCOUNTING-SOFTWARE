import { it, expect, describe } from 'vitest';
import type { TicketLookups } from '@erp/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { newSupplierPayable, SupplierPayablePicker } from './party-account';

const shared = { id: 'shared', code: '2111', name: 'Shared payable' };
const directory: Pick<TicketLookups, 'partyControls'> = {
  partyControls: {
    shared: { supplier: shared },
    choices: [
      { id: 'bank', code: '2020', name: 'Vendor B', kind: 'supplier', owner: null },
      { id: 'other', code: '2010', name: 'Assigned', kind: 'supplier', owner: 'supplier-2' },
      { id: 'ar', code: '1100', name: 'Agent', kind: 'agent', owner: null },
      { id: 'vendor', code: '2000', name: 'Vendor A', kind: 'supplier', owner: null },
      { ...shared, kind: 'supplier', owner: null },
    ],
  },
};
describe('Supplier payable setup', () => {
  it('previews the supplier name in one searchable field and never creates an account separately', () => {
    const render = (chosen: string, auto: boolean) =>
      renderToStaticMarkup(
        createElement(SupplierPayablePicker, {
          suggested: ' Demo Airlines ',
          choose: () => undefined,
          selection: newSupplierPayable(directory, chosen, true, auto),
        }),
      );
    const markup = render('', true);
    expect(markup).toContain('role="combobox"');
    expect(markup).toContain('value="Create automatically"');
    expect(markup).toContain('<strong>Demo Airlines</strong>');
    expect(markup).not.toContain('Create and select');
    expect(render('vendor', false)).toContain('2000 · Vendor A');
    expect(render('', false)).not.toContain('Create automatically');
  });
  it('defaults to one atomic creation request without a shared control selection', () => {
    const selection = newSupplierPayable(directory, '', true, true);
    expect(selection.payload).toEqual({ autoCreatePayable: true });
    expect(selection.options.map((x) => x.id)).toEqual(['auto', 'vendor', 'bank']);
    expect(selection.options[0]?.label).toBe('Create automatically');
  });
  it('supplies an explicit control assignment for an existing eligible account', () => {
    expect(newSupplierPayable(directory, 'vendor', true, true).payload).toEqual({
      control: { accountId: 'vendor', previous: 'shared', reason: 'Initial dedicated account' },
    });
  });
  it('requires explicit selection without account creation permission and rejects stale or assigned accounts', () => {
    const selection = newSupplierPayable(directory, '', true, false);
    expect(selection.options.map((x) => x.id)).toEqual(['vendor', 'bank']);
    expect(selection.payload).toBeUndefined();
    for (const id of ['shared', 'auto', 'ar', 'other', 'stale']) {
      expect(newSupplierPayable(directory, id, true, false).payload).toBeUndefined();
    }
    expect(newSupplierPayable(directory, 'vendor', true, false).payload?.control?.accountId).toBe(
      'vendor',
    );
  });
  it('fails closed without company controls or assignment access', () => {
    for (const selection of [
      newSupplierPayable(undefined, '', true, true),
      newSupplierPayable(directory, 'vendor', false, true),
      newSupplierPayable({ supplierAccount: shared }, '', true, true),
      newSupplierPayable({ partyControls: { shared: {}, choices: [] } }, '', true, true),
      newSupplierPayable(
        { partyControls: { shared: { supplier: shared }, choices: [] } },
        '',
        true,
        false,
      ),
    ]) {
      expect(selection.options).toHaveLength(0);
      expect(selection.payload).toBeUndefined();
      expect(selection.message).not.toBe('');
    }
  });
});
