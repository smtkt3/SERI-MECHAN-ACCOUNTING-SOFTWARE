import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { parseSabreEnsBinding } from '@erp/config';
import { sabreEnsQueueSchema, type SabreEnsDelivery } from '@erp/contracts';
import { z } from 'zod';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { ApiConfigService } from '../../../config/api-config.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { requireJournalCompany } from '../../accounting';
import { SABRE_PROVIDER, type SabreProvider } from './sabre.port';
import { SabreImportService } from './sabre.service';
import { TICKET_REPOSITORY, type TicketingRepository } from './ticketing.port';

const claim = z.object({
  id: z.uuid(),
  reference: z.string(),
  attempt: z.number().int().positive(),
});
const disabled = {
  enabled: false,
  pending: 0,
  failed: 0,
  lastReceivedAt: null,
  items: [],
} as const;

function forbidden(): never {
  throw new DomainRuleViolationError({
    code: 'SABRE_ENS_SCOPE_DENIED',
    statusCode: 403,
    message: 'This action requires the configured Sabre ENS relay and subscription.',
  });
}

@Injectable()
export class SabreEnsService {
  private readonly binding: ReturnType<typeof parseSabreEnsBinding>;

  constructor(
    config: ApiConfigService,
    private readonly imports: SabreImportService,
    @Inject(TICKET_REPOSITORY) private readonly repo: TicketingRepository,
    @Inject(SABRE_PROVIDER) private readonly provider: SabreProvider,
  ) {
    this.binding = parseSabreEnsBinding(config.raw);
  }

  private relay(ctx: AuthenticatedRequestContext) {
    requireJournalCompany(ctx, 'travel.ticketing.read');
    const scope = requireJournalCompany(ctx, 'travel.ticketing.draft');
    const binding = this.binding;
    const connection = this.imports.permittedConnection(ctx);
    if (
      !binding ||
      !connection ||
      connection.restMode === 'DISABLED' ||
      scope.actorSubject.toLowerCase() !== binding.actor
    )
      forbidden();
    return { scope, binding, connection };
  }

  async enqueue(ctx: AuthenticatedRequestContext, event: SabreEnsDelivery) {
    const { scope, binding, connection } = this.relay(ctx);
    if (
      event.ownerPcc !== connection.pcc ||
      event.subscriberPcc !== binding.subscriberPcc ||
      event.subscriptionId.toLowerCase() !== binding.subscriptionId
    )
      forbidden();
    await this.repo.sabreEns(scope, connection, binding, 'enqueue', event);
  }

  async status(ctx: AuthenticatedRequestContext) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.read');
    const connection = this.imports.permittedConnection(ctx);
    if (!connection || !this.binding || connection.restMode === 'DISABLED') return disabled;
    return sabreEnsQueueSchema.parse(
      await this.repo.sabreEns(scope, connection, this.binding, 'status', {}),
    );
  }

  async process(ctx: AuthenticatedRequestContext) {
    const { scope, binding, connection } = this.relay(ctx);
    const job = claim
      .nullable()
      .parse(await this.repo.sabreEns(scope, connection, binding, 'claim', {}));
    if (!job) return { processed: false };
    const snapshot = await this.provider.booking(scope.tenantId, job.reference);
    const booking = snapshot.booking;
    const issued = (booking?.documents ?? []).filter(
      (doc) =>
        doc.kind === 'TICKET' &&
        doc.issuingPcc === connection.pcc &&
        doc.event === 'issued' &&
        doc.issueDate,
    );
    const wrongReference = Boolean(booking?.locator && booking.locator !== job.reference);
    let outcome: object;
    if (wrongReference || snapshot.error === 'SABRE_ACCESS_DENIED') {
      outcome = { status: 'failed' };
    } else if (!snapshot.error && booking?.ticketed === true && issued.length) {
      const evidence = createHash('sha256')
        .update(
          JSON.stringify(
            issued.map((doc) => [doc.number, doc.issueDate, doc.issuingPcc].join(':')).sort(),
          ),
        )
        .digest('hex');
      outcome = { status: 'confirmed', evidence, snapshot };
    } else if (job.attempt < (snapshot.error ? 6 : 4)) {
      outcome = { status: 'retry', seconds: [2, 5, 15, 30, 60][job.attempt - 1] ?? 60 };
    } else {
      outcome = { status: snapshot.error || booking?.ticketed ? 'failed' : 'unticketed' };
    }
    await this.repo.sabreEns(scope, connection, binding, 'complete', { ...job, ...outcome });
    return { processed: true };
  }
}
