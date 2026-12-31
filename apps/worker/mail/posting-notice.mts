import { z } from 'zod';
import { deliverActionBrief } from './action-digest.mts';
import { paymentApprovalKindSchema, type MailAccount } from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import type { Capture } from './engine.mts';
import type { Store } from './store.mts';
import type { deliverApproval } from './approval.mts';

const names: Record<z.infer<typeof paymentApprovalKindSchema>, string> = {
  payment: 'Payments and expenses',
  contra: 'Cash transfers',
  journal: 'Manual journals',
  supplier_payment: 'Supplier payments',
  supplier_correction: 'Supplier payment corrections',
  refund: 'Ticket refunds',
  supplier_bill: 'Invoice liabilities',
  sale: 'Ticket sales',
  receipt: 'Ticket collections',
  receive: 'Receive vouchers',
  advance: 'Advances',
  apply: 'Credit applications',
  ancillary: 'Ancillaries',
  reissue: 'Reissues',
};
const message = z
  .object({
    id: z.uuid(),
    lease: z.uuid(),
    recipient: z.email(),
    day: z.iso.date(),
    entry: z.object({ journalId: z.uuid(), reference: z.string(), maker: z.string() }).nullable(),
    items: z
      .array(
        z.object({
          kind: paymentApprovalKindSchema,
          count: z.number().int().positive(),
          currency: z.string().regex(/^[A-Z]{3}$/),
          total: z.string().regex(/^[0-9]+(?:\.[0-9]+)?$/),
        }),
      )
      .min(1)
      .max(14),
  })
  .nullable();

export async function deliverPostingNotice(
  store: Store,
  box: Capture,
  account: MailAccount,
  identity: { tenant: string; company: string; subject: string },
  remember: Parameters<typeof deliverApproval>[3],
) {
  const { tenant, company, subject: senderSubject } = identity;
  const call = async (op: 'claim' | 'finish', payload: object) => {
    const result = await store.client.query<{ value: unknown }>(
      'SELECT integration.local_posting_delivery($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::jsonb) AS value',
      [tenant, company, account.owner, senderSubject, op, JSON.stringify(payload)],
    );
    return result.rows[0]?.value;
  };
  const claim = message.parse(await call('claim', {}));
  if (!claim) return deliverActionBrief(store, box, account, identity, remember);
  const origin = store.cfg.portal === 'BD' ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
  const root = origin + '/workspace/' + tenant + '/' + company;
  const { id, recipient, entry, day, lease } = claim;
  const title = entry ? 'Staff posting' : 'Daily posting summary';
  const subject = title + ' · ' + day;
  const lines = claim.items.map(
    (i) =>
      names[i.kind] +
      ' (' +
      String(i.count) +
      ') · ' +
      i.currency +
      ' ' +
      parseFinancialDecimal(i.total).toFixed(2),
  );
  const link = entry
    ? root + '/posted/' + entry.journalId
    : root + '/approvals/notifications#history';
  const body = [
    title + ' · ' + day,
    entry
      ? (entry.maker + ' · ' + entry.reference).replace(/[\r\n]+/g, ' ')
      : 'Selected staff activity',
    '',
    'Posted · Journal debits',
    ...lines,
    '',
    'No approval needed.',
    entry ? 'View posted journal' : 'View notification history',
    link,
  ].join('\n');
  let outcome: 'captured' | 'failed' | 'unknown' = 'unknown';
  try {
    const sent = await box.send({ id, account, to: [recipient], cc: [], bcc: [], subject, body });
    if (typeof sent === 'string') outcome = 'failed';
    else {
      outcome = 'captured';
      await remember({
        id,
        owner: account.owner,
        senderSubject,
        recipient,
        account,
        subject,
        body,
        bytes: sent.raw.length,
      });
    }
  } finally {
    z.object({ updated: z.literal(true) }).parse(await call('finish', { id, lease, outcome }));
  }
  return true;
}
