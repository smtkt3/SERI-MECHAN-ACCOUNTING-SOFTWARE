import { z } from 'zod';
import { exceptionSummarySchema, type MailAccount, type ExceptionSummary } from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import type { Capture } from './engine.mts';
import type { Store } from './store.mts';
import type { deliverApproval } from './approval.mts';

const envelope = z
  .object({
    id: z.uuid(),
    lease: z.uuid(),
    recipient: z.email(),
    day: z.iso.date(),
    summary: exceptionSummarySchema,
  })
  .nullable();
export function briefingBody(stats: ExceptionSummary, url: string) {
  const b = stats.briefing;
  return [
    'Seri AI · Daily Action Centre briefing',
    b?.day ?? '',
    String(stats.open) +
      ' open · ' +
      String(stats.critical) +
      ' urgent · ' +
      String(stats.overdue) +
      ' overdue',
    String(stats.assignedToMe) +
      ' assigned to you · ' +
      String(stats.awaitingVerification) +
      ' pending review · ' +
      String(stats.resolvedToday) +
      ' verified today',
    String(b?.unassigned ?? 0) + ' unassigned · ' + String(b?.recurred ?? 0) + ' recurring',
    '',
    ...(b?.topics ?? [])
      .slice(0, 8)
      .map(
        (t) =>
          t.label +
          ' (' +
          String(t.count) +
          ')' +
          (t.amount !== null && t.currency
            ? ' · ' + t.currency + ' ' + parseFinancialDecimal(t.amount).toFixed(2)
            : ''),
      ),
    'Amounts are grouped by issue. They may overlap.',
    !stats.detectors.length || stats.detectors.some((d) => d.state !== 'current')
      ? 'Some sources still need checking.'
      : '',
    'Review the latest records',
    url,
  ].join('\n');
}
// The shared local Accounts mailbox is already verified before this worker is called.
export async function deliverActionBrief(
  store: Store,
  box: Capture,
  account: MailAccount,
  identity: { tenant: string; company: string; subject: string },
  remember: Parameters<typeof deliverApproval>[3],
) {
  const { tenant, company, subject: senderSubject } = identity;
  async function call(op: 'claim' | 'finish', payload: object) {
    const response = await store.client.query<{ value: unknown }>(
      'SELECT integration.local_action_digest($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::jsonb) AS value',
      [tenant, company, account.owner, senderSubject, op, JSON.stringify(payload)],
    );
    return response.rows[0]?.value;
  }
  const item = envelope.parse(await call('claim', {}));
  if (!item) return false;
  const { id, lease, recipient, day, summary } = item;
  const origin = store.cfg.portal === 'BD' ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
  const body = briefingBody(
    summary,
    origin + '/workspace/' + tenant + '/' + company + '/exceptions',
  );
  const subject = 'Action Centre · ' + day;
  let outcome: 'captured' | 'failed' | 'unknown' = 'unknown';
  try {
    const result = await box.send({ id, account, to: [recipient], cc: [], bcc: [], subject, body });
    if (typeof result === 'string') outcome = 'failed';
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
        bytes: result.raw.length,
      });
    }
  } finally {
    z.object({ updated: z.literal(true) }).parse(await call('finish', { id, lease, outcome }));
  }
  return true;
}
