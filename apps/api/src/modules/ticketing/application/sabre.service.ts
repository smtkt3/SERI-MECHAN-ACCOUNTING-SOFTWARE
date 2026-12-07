import { Inject, Injectable } from '@nestjs/common';
import {
  sabreCapabilitiesSchema,
  sabreConfigurationStatusSchema,
  sabreCandidateSchema,
  sabreDetailSchema,
  sabreDiagnosticsSchema,
  sabreEnsPartySchema,
  sabreErrorCodeSchema,
  sabreIndexSchema,
  sabreObservationSchema,
  type SabreCapabilities,
  type SabreDetail,
  type SabreDraftCommand,
  type SabreListQuery,
  type SabreLookup,
} from '@erp/contracts';
import { parseSabreEnsBinding } from '@erp/config';
import { z } from 'zod';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { ApiConfigService } from '../../../config/api-config.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { requireJournalCompany } from '../../accounting';
import { SABRE_PROVIDER, type SabreConnectionRef, type SabreProvider } from './sabre.port';
import { TICKET_REPOSITORY, type TicketingRepository } from './ticketing.port';

const checked = z.object({
  fetchedAt: z.iso.datetime({ offset: true }),
  error: sabreErrorCodeSchema.nullable(),
  authVerified: z.boolean(),
});
const listResult = z.object({
  items: z.array(sabreObservationSchema),
  nextCursor: z.uuid().nullable(),
  lastChecks: z.record(z.string(), checked),
});
const reviewResult = z.object({
  observation: sabreObservationSchema,
  companyCurrency: z.string().regex(/^[A-Z]{3}$/),
  candidates: z.array(sabreCandidateSchema),
  suggestedCustomerId: z.uuid().nullable(),
});
const mutationResult = z.object({ id: z.uuid(), replayed: z.boolean().optional() });
const category = new Map([
  ['ADT', 'adult'],
  ['CHD', 'child'],
  ['CNN', 'child'],
  ['INF', 'infant'],
] as const);
type Capability = SabreCapabilities['services'][number];

function sabreError(code: string, statusCode: number, message: string): never {
  throw new DomainRuleViolationError({
    code,
    statusCode,
    slug: code.toLowerCase().replaceAll('_', '-'),
    message,
  });
}

@Injectable()
export class SabreImportService {
  private readonly ensBinding: ReturnType<typeof parseSabreEnsBinding>;

  constructor(
    @Inject(TICKET_REPOSITORY) private readonly repo: TicketingRepository,
    @Inject(SABRE_PROVIDER) private readonly provider: SabreProvider,
    config: ApiConfigService,
  ) {
    this.ensBinding = parseSabreEnsBinding(config.raw);
  }

  permittedConnection(ctx: AuthenticatedRequestContext): SabreConnectionRef | null {
    const config = this.provider.configuration;
    if (config.state !== 'configured' || config.connection.companyId !== ctx.companyId) return null;
    const { branchId } = config.connection;
    if (
      branchId &&
      !ctx.memberships.branchMemberships.some(
        (b) =>
          b.branchId === branchId &&
          b.companyId === ctx.companyId &&
          b.tenantId === ctx.tenantId &&
          b.branchStatus === 'active' &&
          b.membershipStatus === 'active',
      )
    )
      return null;
    return config.connection;
  }

  private requireConnection(ctx: AuthenticatedRequestContext) {
    const connection = this.permittedConnection(ctx);
    if (!connection)
      sabreError(
        'SABRE_SCOPE_DENIED',
        403,
        'The company has no Sabre connection available to this user.',
      );
    return connection;
  }

  private capabilities(
    connection: SabreConnectionRef | null,
    last?: z.output<typeof checked>,
  ): SabreCapabilities {
    const state = this.provider.configuration;
    const hasRest = Boolean(connection && connection.restMode !== 'DISABLED');
    const requiresContract = (name: string, detail: string): Capability => ({
      name,
      state: connection ? 'unverified' : 'unavailable',
      checkedAt: null,
      detail,
    });
    const services: Capability[] = [
      {
        name: 'REST authentication',
        state: last?.authVerified
          ? 'verified'
          : last?.error === 'SABRE_AUTH_FAILED'
            ? 'unavailable'
            : hasRest
              ? 'configured'
              : 'unavailable',
        checkedAt: last?.fetchedAt ?? null,
        detail: last?.authVerified
          ? 'Token creation succeeded for this connection.'
          : 'Verified separately from booking retrieval.',
      },
      {
        name: 'getBooking v1',
        state: !hasRest
          ? 'unavailable'
          : !last
            ? 'unverified'
            : last.error === null
              ? 'verified'
              : last.error === 'SABRE_ACCESS_DENIED'
                ? 'unavailable'
                : 'unverified',
        checkedAt: last?.fetchedAt ?? null,
        detail: last?.error ?? 'Known booking reference only, using the authenticated PCC.',
      },
      requiresContract(
        'SOAP GetReservationRQ',
        'Needs the account-enabled version, session profile and tested read entitlement.',
      ),
      requiresContract(
        'Ticket coupon and EMD details',
        'Needs the enabled agency document or SOAP service schema and entitlement.',
      ),
      requiresContract(
        'PCC sales discovery',
        'Needs the enabled agency reporting schema, reporting period rules and reconciliation evidence.',
      ),
    ];
    const safeConnection = connection && {
      id: connection.id,
      pcc: connection.pcc,
      environment: connection.environment,
      branchId: connection.branchId,
      restMode: connection.restMode,
      soapMode: connection.soapMode,
    };
    return sabreCapabilitiesSchema.parse({
      configuration: connection ? 'configured' : state.state === 'invalid' ? 'invalid' : 'disabled',
      missingFields: state.state === 'invalid' ? state.fields : [],
      connection: safeConnection,
      services,
    });
  }

  async list(ctx: AuthenticatedRequestContext, query: SabreListQuery) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.read');
    const connection = this.permittedConnection(ctx);
    if (!connection)
      return { capabilities: this.capabilities(connection), items: [], nextCursor: null };
    const result = listResult.parse(await this.repo.sabre(scope, connection, 'list', query));
    return sabreIndexSchema.parse({
      capabilities: this.capabilities(connection, result.lastChecks.getBooking),
      items: result.items,
      nextCursor: result.nextCursor,
    });
  }

  configuration(ctx: AuthenticatedRequestContext) {
    requireJournalCompany(ctx, 'travel.ticketing.read');
    const connection = this.permittedConnection(ctx);
    return sabreConfigurationStatusSchema.parse({ environment: connection?.environment ?? null });
  }

  async retrieve(ctx: AuthenticatedRequestContext, input: SabreLookup) {
    requireJournalCompany(ctx, 'travel.ticketing.read');
    const scope = requireJournalCompany(ctx, 'travel.ticketing.draft');
    const connection = this.requireConnection(ctx);
    if (connection.id !== input.connectionId || connection.pcc !== input.pcc)
      sabreError(
        'SABRE_SCOPE_DENIED',
        403,
        'The selected Sabre PCC does not match the authenticated access PCC.',
      );
    if (input.kind !== 'booking' || connection.restMode === 'DISABLED')
      sabreError(
        'SABRE_SERVICE_UNVERIFIED',
        422,
        'This connection currently supports booking references through getBooking only.',
      );
    // Authorise before transport. Persist the outcome in a new scoped transaction after transport.
    const result = await this.provider.booking(scope.tenantId, input.reference);
    return sabreObservationSchema.parse(
      await this.repo.sabre(scope, connection, 'stage', {
        ...result,
        reference: input.reference,
        kind: input.kind,
        service: 'getBooking',
      }),
    );
  }

  async review(ctx: AuthenticatedRequestContext, id: string): Promise<SabreDetail> {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.read');
    const connection = this.requireConnection(ctx);
    const { observation, candidates, companyCurrency, suggestedCustomerId } = reviewResult.parse(
      await this.repo.sabre(scope, connection, 'review', { id }),
    );
    const ens = this.ensBinding
      ? z
          .object({ customer: sabreEnsPartySchema.nullable() })
          .nullable()
          .parse(await this.repo.sabreEns(scope, connection, this.ensBinding, 'party', { id }))
      : null;
    const { booking } = observation;
    const review = new Set<string>();
    const tickets = booking?.documents.filter((doc) => doc.kind === 'TICKET') ?? [];
    const canApply = Boolean(
      scope.mayReadTicketCost && ctx.effectivePermissions.has('travel.ticketing.draft'),
    );
    if (connection.environment !== 'PROD') review.add('CERT_PREVIEW_ONLY');
    if (!canApply) review.add('ACCOUNTING_PERMISSION_REQUIRED');
    if (observation.error) review.add(observation.error);
    if (booking?.ticketed !== true || !tickets.length) review.add('ISSUANCE_NOT_CONFIRMED');
    if (!booking?.locator || booking.locator.length > 35) review.add('BOOKING_REFERENCE_REQUIRED');
    if (booking?.content !== 'ATPCO') review.add('CONTENT_REVIEW_REQUIRED');
    for (const warning of booking?.warnings ?? [])
      if (warning !== 'ANCILLARIES_PRESENT') review.add(warning);
    if (booking?.documents.some((ticket) => ticket.event === 'adjustment'))
      review.add('ADJUSTMENT_REVIEW_REQUIRED');
    if (tickets.length > 60 || new Set(tickets.map((doc) => doc.number)).size !== tickets.length)
      review.add('DOCUMENT_GROUP_REVIEW_REQUIRED');
    const draftLines: SabreDetail['draftLines'] = [];
    for (const doc of tickets) {
      if (doc.event !== 'issued' || !doc.issueDate) review.add('ISSUE_EVIDENCE_REQUIRED');
      if (doc.issuingPcc !== connection.pcc) review.add('ISSUING_OWNERSHIP_REQUIRED');
      if (!doc.currency || !doc.total) review.add('SOURCE_AMOUNT_REQUIRED');
      if (doc.currency && doc.currency !== companyCurrency)
        review.add('FOREIGN_CURRENCY_REVIEW_REQUIRED');
      const traveler =
        doc.travelerIndex === null ? undefined : booking?.travelers[doc.travelerIndex];
      const passenger = traveler?.name;
      const passengerType = category.get(traveler?.type as 'ADT' | 'CHD' | 'CNN' | 'INF');
      if (!passenger || passenger.length > 120 || !passengerType || !doc.carrier) {
        review.add('TICKET_ASSOCIATION_REQUIRED');
        continue;
      }
      draftLines.push({
        ticketNumber: doc.number,
        issuer: doc.number.slice(0, 3),
        passenger,
        category: passengerType,
        carrier: doc.carrier,
      });
    }
    const readyForDraft = review.size === 0 && !observation.linkedSaleId && candidates.length === 0;
    return sabreDetailSchema.parse({
      ...observation,
      candidates,
      suggestedCustomerId: ens ? (ens.customer?.id ?? null) : suggestedCustomerId,
      ensCustomer: ens?.customer,
      readyForDraft,
      canApply: canApply && review.size === 0,
      review: [...review],
      draftLines: draftLines.slice(0, 60),
    });
  }

  async diagnostic(ctx: AuthenticatedRequestContext, id: string) {
    requireJournalCompany(ctx, 'travel.ticketing.draft');
    const scope = requireJournalCompany(ctx, 'travel.ticketing.cost');
    return sabreDiagnosticsSchema.parse(
      await this.repo.sabre(scope, this.requireConnection(ctx), 'diagnostic', { id }),
    );
  }

  async create(ctx: AuthenticatedRequestContext, id: string, input: SabreDraftCommand) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.draft');
    requireJournalCompany(ctx, 'travel.ticketing.cost');
    const detail = await this.review(ctx, id);
    if (!detail.canApply)
      sabreError(
        'SABRE_REVIEW_REQUIRED',
        422,
        'Resolve the Sabre review items before creating a sale draft.',
      );
    const lineKeys = new Set(
      detail.draftLines.map((line) =>
        JSON.stringify([
          line.ticketNumber,
          line.issuer,
          line.carrier,
          line.passenger,
          line.category,
        ]),
      ),
    );
    if (
      input.draft.lines.length !== lineKeys.size ||
      input.draft.lines.some(
        (line) =>
          !lineKeys.delete(
            JSON.stringify([
              line.ticketNumber,
              line.issuer,
              line.carrier,
              line.passenger,
              line.category,
            ]),
          ),
      )
    )
      sabreError(
        'SABRE_REVIEW_REQUIRED',
        422,
        'The draft ticket lines no longer match the saved Sabre observation.',
      );
    return mutationResult.parse(
      await this.repo.sabre(scope, this.requireConnection(ctx), 'create', { ...input, id }),
    );
  }

  async link(ctx: AuthenticatedRequestContext, id: string, documentId: string) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.draft');
    requireJournalCompany(ctx, 'travel.ticketing.cost');
    if (!(await this.review(ctx, id)).canApply)
      sabreError(
        'SABRE_REVIEW_REQUIRED',
        422,
        'Resolve the Sabre review items before linking a sale.',
      );
    return mutationResult.parse(
      await this.repo.sabre(scope, this.requireConnection(ctx), 'link', { id, documentId }),
    );
  }
}
