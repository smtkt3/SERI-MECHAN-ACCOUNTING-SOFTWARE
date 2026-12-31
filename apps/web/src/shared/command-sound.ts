import { savedMessage } from './save-feedback';
import { playFeedback, type Cue } from './sound-feedback';
import { ApiError } from './api-error';

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}
function word(value: unknown) {
  return typeof value === 'string' ? value.toLowerCase() : '';
}
function isCommand(path: string, method: string, body: Record<string, unknown>) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return false;
  if (
    /(^|\/)(preview|lookup|sync|search|validate|check|calculate|download|export|query|history|presence|heartbeat|suggestions|chat|read|verify|session|startup|resolve)(\/|$)/.test(
      path,
    ) ||
    body.channel === 'staff'
  )
    return false;
  if (
    [
      'preview',
      'view',
      'sync',
      'read',
      'list',
      'query',
      'search',
      'download',
      'check',
      'verify',
      'lookup',
      'validate',
      'status',
      'presence',
      'resolve',
    ].includes(word(body.action ?? body.op))
  )
    return false;
  return (
    method !== 'POST' ||
    !!savedMessage(path, method, undefined) ||
    typeof body.operationId === 'string' ||
    typeof body.idempotencyKey === 'string' ||
    /\/(post|approve|reject|submit|decision|cancel|discard|delete|save|create|update|reverse|direct|complete|withdraw|return|execute|publish|finalize|finalise)$/.test(
      path,
    )
  );
}
// Select one cue for the confirmed outcome. A request flag such as postVoucher
// indicates intent only. Pending decisions and blocked postings take precedence.
export function commandSound(
  path: string,
  method: string,
  input: unknown,
  result: unknown,
): Cue | undefined {
  const body = fields(input);
  if (!isCommand(path, method, body)) return;
  const output = fields(result);
  const status = word(output.status ?? output.state);
  const action = word(body.decision ?? body.action ?? body.op ?? path.split('/').at(-1));
  if (['preview', 'absent', 'unchanged'].includes(status) || output.outcome === 'absent') return;
  if (
    output.ok === false ||
    output.success === false ||
    /^(failed|error|posting_blocked|blocked|posting_failed)$/.test(status)
  )
    return 'error';
  if (status === 'rejected' || action === 'reject') return 'rejected';
  if (
    /^(pending|pending_approval|awaiting_approval|awaiting_second|submitted|in_review|queued|posting)$/.test(
      status,
    )
  )
    return 'submitted';
  const draft = fields(body.draft);
  const kind = word(draft.kind ?? output.kind ?? body.kind);
  const journal = output.journalId ?? fields(output.receipt).journalId;
  if (
    status === 'posted' ||
    (typeof journal === 'string' && journal.length > 0 && status !== 'draft')
  ) {
    if (path.includes('/refunds') || kind === 'refund') return 'refunded';
    if (kind === 'receipt' || kind === 'receive' || action === 'receive') return 'received';
    return 'posted';
  }
  if (status === 'approved' || action === 'approve') return 'approved';
  if (status === 'draft' || status === 'pending_accounting')
    return method === 'PATCH' || method === 'PUT' ? 'updated' : 'saved';
  if (action === 'submit') return 'submitted';
  if (action === 'post' || action === 'direct' || action === 'execute') return;
  if (method === 'DELETE' || ['delete', 'discard', 'remove', 'archive-preset'].includes(action))
    return 'deleted';
  if (
    method === 'PATCH' ||
    method === 'PUT' ||
    ['update', 'edit', 'revise', 'correct', 'replace'].includes(action) ||
    body.correctReceipt === true
  )
    return 'updated';
  if (
    action === 'create' ||
    action === 'add' ||
    /^(accounting\/(accounts(\/groups)?|financial-years)|assets\/register|operations\/calendar|finance\/cheques|travel\/ticketing\/(masters(\/routine(\/parties)?)?|parties|receiving-accounts))$/.test(
      path,
    )
  )
    return 'added';
  return 'saved';
}

export function commandFeedback(
  generation: string,
  companyId: string,
  path: string,
  method: string,
  body: unknown,
  outcome: { result: unknown } | { error: unknown },
) {
  try {
    const scope = { generation, companyId };
    if ('error' in outcome) {
      const error = outcome.error;
      if (
        !isCommand(path, method, fields(body)) ||
        (error instanceof Error && error.name === 'AbortError')
      )
        return;
      if (error instanceof ApiError && error.status === 401) return;
      const invalid =
        error instanceof ApiError &&
        ((error.issues?.length ?? 0) > 0 || [400, 422].includes(error.status));
      playFeedback(invalid ? 'validation' : 'error', scope);
      return;
    }
    const cue = commandSound(path, method, body, outcome.result);
    const operation = fields(body).operationId ?? fields(body).idempotencyKey;
    if (cue) playFeedback(cue, scope, typeof operation === 'string' ? operation : undefined);
  } catch {
    /* A feedback failure cannot change a confirmed response or obscure an API error. */
  }
}
