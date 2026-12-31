import type { TicketLookups, TicketMasterEntry, TicketParty } from '@erp/contracts';

export type SourceSupplier = Pick<TicketParty, 'id' | 'name' | 'kind' | 'active' | 'control'>;
type Source = Pick<TicketMasterEntry, 'id' | 'details'>;
type Directory = Pick<TicketLookups, 'suppliers' | 'supplierSources'>;

// Supplier lookup rows carry the effective account (dedicated or shared). A global
// default or an old reference account is never evidence of this supplier's control.
export function sourceBinding(
  row: Source | undefined,
  directory: Directory | undefined,
  chosen?: SourceSupplier,
  parent?: SourceSupplier,
) {
  const link = row && directory?.supplierSources?.find((item) => item.id === row.id);
  const approved = link?.approved === true;
  const savedId = link?.supplierId ?? row?.details?.supplierId;
  const id = approved || (parent && row) ? savedId : (parent?.id ?? chosen?.id ?? savedId);
  // Keep the selected search result after the search box clears on selection.
  // A refreshed directory record for this exact supplier takes precedence.
  const supplier = id
    ? (directory?.suppliers.find((item) => item.id === id) ??
      (parent?.id === id ? parent : undefined) ??
      (chosen?.id === id ? chosen : undefined))
    : undefined;
  const matching = link?.supplierId === id ? link : undefined;
  const control = matching?.control ?? supplier?.control;
  const assigning = !row || (!!chosen && id !== savedId && !approved);
  const issue = !assigning
    ? undefined
    : !supplier?.active || supplier.kind !== 'supplier'
      ? 'Choose an active supplier.'
      : !control
        ? 'Set up the payable account in Supplier Info first.'
        : undefined;

  return {
    id,
    name: supplier?.name ?? matching?.supplierName,
    control,
    approved,
    assigning,
    issue,
    // Approved mappings belong to the posting policy. Preserve legacy reference
    // accounts exactly, without writing a supplier's current control into them.
    details: {
      ...(row?.details?.accountId && { accountId: row.details.accountId }),
      ...(!approved && id && (assigning || row.details?.supplierId === id) && { supplierId: id }),
    },
  };
}
