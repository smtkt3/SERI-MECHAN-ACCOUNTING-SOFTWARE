import { z } from 'zod';
import { deliverPostingNotice } from './posting-notice.mts';
import { paymentApprovalMailClaimSchema, type MailAccount } from '@erp/contracts';
import type { Capture } from './engine.mts';
import type { Store } from './store.mts';

export interface ApprovalScope {
  tenant: string;
  company: string;
  accounts: MailAccount[];
  items: {
    account?: string;
    accountTest?: boolean;
    status: string;
    owner: string;
    identity: { tenant: string; company: string; subject: string };
  }[];
}

// Local profiles terminate delivery in captureMailbox, never a public SMTP server.
export async function deliverApproval(
  store: Store,
  box: Capture,
  state: ApprovalScope,
  remember: (message: {
    id: string;
    owner: string;
    senderSubject: string;
    recipient: string;
    account: MailAccount;
    subject: string;
    body: string;
    bytes: number;
  }) => Promise<void>,
) {
  const account = state.accounts.find(
    (a) => a.preferred && a.shared && a.department === 'Accounts' && a.health === 'Test passed',
  );
  if (!account) return false;
  const identity = state.items.find(
    (i) =>
      i.accountTest &&
      i.account === account.id &&
      i.status === 'Delivered' &&
      i.owner === account.owner,
  )?.identity;
  if (!identity?.subject || identity.tenant !== state.tenant || identity.company !== state.company)
    return false;
  const company = z.uuid().parse(state.company);
  const tenant = z.uuid().parse(state.tenant);
  const call = async (op: 'claim' | 'finish', payload: object) => {
    const result = await store.client.query<{ value: unknown }>(
      'SELECT integration.local_approval_delivery($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::jsonb) AS value',
      [tenant, company, account.owner, identity.subject, op, JSON.stringify(payload)],
    );
    return result.rows[0]?.value;
  };
  const claim = paymentApprovalMailClaimSchema.parse(await call('claim', {}));
  if (!claim) return deliverPostingNotice(store, box, account, identity, remember);
  const origin = store.cfg.portal === 'BD' ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
  const link =
    origin + '/workspace/' + tenant + '/' + company + '/approvals/' + claim.requestId + '#email';
  const subject = 'Approval requested · ' + claim.requestId.slice(-8).toUpperCase();
  const body =
    'A transaction needs your review. Sign in to see the original document and ledger entries.\n\nReview and decide\n' +
    link +
    '\n\nOpening this link does not approve the transaction. You can also open Pending Approvals in your workspace.';
  const result = await box.send({
    id: claim.id,
    account,
    to: [claim.recipient],
    cc: [],
    bcc: [],
    subject,
    body,
  });
  if (typeof result !== 'string')
    await remember({
      id: claim.id,
      owner: account.owner,
      senderSubject: identity.subject,
      recipient: claim.recipient,
      account,
      subject,
      body,
      bytes: result.raw.length,
    });
  const ack = await call('finish', {
    id: claim.id,
    lease: claim.lease,
    outcome: typeof result === 'string' ? 'failed' : 'captured',
  });
  z.object({ updated: z.literal(true) }).parse(ack);
  return true;
}
