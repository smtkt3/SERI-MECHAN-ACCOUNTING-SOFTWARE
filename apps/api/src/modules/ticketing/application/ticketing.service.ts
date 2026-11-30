import { Inject, Injectable } from '@nestjs/common';
import type { TicketDraft, TicketReportQuery } from '@erp/contracts';
import type { PermissionCode } from '@erp/permissions';
import { z } from 'zod';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { requireJournalCompany } from '../../accounting';
import {
  TICKET_REPOSITORY,
  type TicketMasterMode,
  type TicketRead,
  type TicketWrite,
  type TicketingRepository,
} from './ticketing.port';

const cursorPayload = z.strictObject({
  binding: z.string(),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  key: z.tuple([z.string().regex(/^(?:[0-9-]{10}|[0-9]{1,60}(?:\.[0-9]{1,4})?)$/), z.uuid()]),
});
const pageShape = z
  .object({ version: z.string(), next: cursorPayload.shape.key.nullable() })
  .loose();
const financialDay = z.iso.date();
const unsigned = z.string().regex(/^[0-9]{1,60}(?:\.[0-9]{1,4})?$/);

function invalidCursor(): never {
  throw new DomainRuleViolationError({
    statusCode: 400,
    slug: 'invalid-ticket-report-cursor',
    code: 'TICKET_CURSOR_INVALID',
    message: 'The continuation does not belong to this company, report and date range.',
  });
}

@Injectable()
export class TicketingService {
  constructor(@Inject(TICKET_REPOSITORY) private readonly repo: TicketingRepository) {}

  master(ctx: AuthenticatedRequestContext, mode: TicketMasterMode, input: object) {
    const manage = mode !== 'list';
    const scope = requireJournalCompany(
      ctx,
      manage ? 'travel.master.manage' : 'travel.master.read',
      manage,
    );
    return this.repo.master(scope, mode, input);
  }

  write(
    ctx: AuthenticatedRequestContext,
    action: TicketWrite,
    id: string | null,
    input: object,
    draft?: TicketDraft,
  ) {
    const permission: PermissionCode =
      action === 'approve'
        ? 'travel.ticketing.approve'
        : action === 'post'
          ? 'travel.ticketing.post'
          : action.startsWith('party-')
            ? 'travel.master.manage'
            : draft?.kind === 'sale'
              ? 'travel.ticketing.draft'
              : draft?.kind === 'receipt'
                ? 'travel.ticketing.collect'
                : 'travel.ticketing.read';
    const scope = requireJournalCompany(
      ctx,
      permission,
      action === 'approve' || action === 'post' || action.startsWith('party-'),
    );
    if (action === 'post') requireJournalCompany(ctx, 'accounting.journal.post', true);
    if (draft?.kind === 'sale') requireJournalCompany(ctx, 'travel.ticketing.cost');
    return this.repo.write(scope, action, id, input);
  }

  read(ctx: AuthenticatedRequestContext, view: TicketRead, id: string | null, input: object = {}) {
    const permission =
      view === 'lookups'
        ? 'travel.master.read'
        : view === 'open-items'
          ? 'travel.ticketing.collect'
          : 'travel.ticketing.read';
    return this.repo.read(requireJournalCompany(ctx, permission), view, id, input);
  }

  async report(
    ctx: AuthenticatedRequestContext,
    view: 'dashboard' | 'receivables' | 'payables' | 'statement',
    id: string | null,
    query: TicketReportQuery,
  ) {
    const scope = requireJournalCompany(ctx, 'travel.reporting.read');
    const { cursor, ...dates } = query;
    const binding = JSON.stringify([
      scope.tenantId,
      scope.companyId,
      view,
      id,
      dates.asOf,
      dates.from,
      dates.to,
    ]);
    let after: z.output<typeof cursorPayload> | undefined;
    if (cursor) {
      try {
        after = cursorPayload.parse(
          JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown,
        );
      } catch {
        invalidCursor();
      }
      if (
        after.binding !== binding ||
        !(view === 'statement' ? financialDay : unsigned).safeParse(after.key[0]).success
      )
        invalidCursor();
    }
    const result = await this.repo.read(scope, view, id, { ...dates, ...(after && { after }) });
    if (view === 'dashboard') return result;
    const { next, ...report } = pageShape.parse(result);
    return {
      ...report,
      nextCursor: next
        ? Buffer.from(
            JSON.stringify({ key: next, version: report.version, binding }),
            'utf8',
          ).toString('base64url')
        : null,
    };
  }
}
