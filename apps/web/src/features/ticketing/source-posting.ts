import type { SourcePostingStatus, TicketLookups, TicketSaleDraft } from '@erp/contracts';

export const postingLabels: Record<SourcePostingStatus, string> = {
  ready: 'Posting ready',
  pending: 'Approval needed',
  unlinked: 'Link supplier',
  inactive: 'Inactive',
  payable: 'Check payable',
  conflict: 'Mapping conflict',
  policy: 'Posting disabled',
};

const actions = {
  pending: 'Finance must approve this supplier mapping.',
  unlinked: 'Link a supplier in Sources Info.',
  inactive: 'The source or its supplier is inactive.',
  payable: 'Check the supplier’s payable account.',
  conflict: 'The linked supplier differs from the posting policy. Ask Finance to review it.',
};

type Booking = Pick<TicketSaleDraft, 'sourceId' | 'purchaseSource' | 'extraBookings'>;
export function sourcePostingIssues(sale: Booking, states: TicketLookups['sourcePosting']) {
  if (!states) return [];
  const bookings = [sale, ...(sale.extraBookings ?? [])];
  return bookings.flatMap(({ sourceId, purchaseSource }, index) => {
    const state = sourceId ? states[sourceId] : undefined;
    // Disabled policies are handled as a company-level error. Never guess which
    // booking failed on a stale catalog or an older server.
    if (!state || state === 'ready' || state === 'policy') return [];
    const prefix = bookings.length > 1 ? 'Booking ' + String(index + 1) + ' · ' : '';
    return [
      {
        field: index ? 'extraBookings.' + String(index - 1) + '.sourceId' : 'sourceId',
        message: prefix + (purchaseSource || 'Source') + ' — ' + actions[state],
      },
    ];
  });
}
