import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import {
  Injectable,
  ForbiddenException,
  ConflictException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '@erp/database';
import {
  decodeBspOriginal,
  classifyBsp,
  validateBspStatement,
  type BspReviewResult,
  isOwnedBspFixture,
  bspDocument,
  bspMatch,
  bspFeedConfig,
  BSP_MAX_BYTES,
  ticketCompareDatabaseSchema,
  type BspDetail,
  type BspOverview,
  type BspMatch,
} from '@erp/contracts';
import { addFinancialDecimals, compareDecimals } from '@erp/financial-math';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { subscriptionsEnabled } from '../../../config/subscription-mode';
import {
  toDatabaseTenantScope,
  type AuthenticatedRequestContext as Ctx,
} from '../../../core/tenancy/authenticated-context';
import {
  BspEvidence,
  type Config,
  type Upload,
  type Delivery,
  type Review,
  type Finish,
  type Fence,
  type End,
  type Attempt,
} from '../application/bsp.port';
import { BspStorage, sha } from './bsp-storage';
import {
  checkFence,
  claimReceiver,
  finishPoll,
  observeReceiver,
  renewReceiver,
  resetReceiver,
} from './bsp-receiver';
const bspMath = { addFinancialDecimals, compareDecimals };
type Tx = Prisma.TransactionClient;
interface Owner {
  tenantId: string;
  companyId: string;
}
function decisionRecord(d: {
  id: string;
  commandId: string | null;
  actor: string;
  snapshot: string;
  revisionId: string;
  decision: string;
  reason: string;
  at: Date;
}) {
  return {
    id: d.id,
    commandId: d.commandId,
    actor: d.actor,
    revision: d.revisionId,
    snapshot: d.snapshot,
    decision: d.decision,
    reason: d.reason,
    at: d.at.toISOString(),
  };
}
function reviewConflict(code: string, message: string) {
  return new DomainRuleViolationError({ code, message, statusCode: 409 });
}
function owner(ctx: Ctx): Owner {
  if (!ctx.tenantId || !ctx.companyId || ctx.scopeLevel !== 'company')
    throw new ForbiddenException();
  return { tenantId: ctx.tenantId, companyId: ctx.companyId };
}
function allow(ctx: Ctx, permission: string) {
  owner(ctx);
  if (!ctx.effectivePermissions.has(permission)) throw new ForbiddenException();
}
function relay(ctx: Ctx) {
  allow(ctx, 'airlines.bsp.reconcile');
  if (
    ctx.externalSubject !== process.env.BSP_WORKER_SUBJECT ||
    ctx.companyId !== process.env.BSP_WORKER_COMPANY ||
    ctx.tenantId !== process.env.BSP_WORKER_TENANT ||
    [...ctx.effectivePermissions].some(
      (p) => p !== 'airlines.bsp.reconcile' && p !== 'platform.company.read',
    )
  )
    throw new ForbiddenException();
}
function synthetic(ctx: Ctx) {
  return (
    ['test', 'development'].includes(process.env.NODE_ENV ?? '') &&
    process.env.BSP_SYNTHETIC_COMPANY === ctx.companyId &&
    process.env.BSP_WORKER_TENANT === ctx.tenantId
  );
}
const objectKey = (o: Owner, d: string) => [o.tenantId, o.companyId, d].join('/');
const lookup = (o: Owner) => ({ tenantId_companyId: o });
const current = (tx: Tx, o: Owner) => tx.bspFeed.findUnique({ where: lookup(o) });
function cost(ctx: Ctx) {
  allow(ctx, 'travel.ticketing.read');
  allow(ctx, 'travel.ticketing.cost');
}
@Injectable()
export class BspRepository extends BspEvidence {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly storage: BspStorage,
  ) {
    super();
  }
  private run<T>(ctx: Ctx, fn: (tx: Tx, o: Owner) => Promise<T>, lock = false) {
    const o = owner(ctx);
    return this.db.runInTenantTransaction(toDatabaseTenantScope(ctx), async (tx) => {
      if (lock)
        await tx.$queryRaw(
          Prisma.sql`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${'bsp:' + o.tenantId + ':' + o.companyId},0))`,
        );
      return fn(tx, o);
    });
  }
  async overview(ctx: Ctx): Promise<BspOverview> {
    if (!ctx.effectivePermissions.has('platform.company.update'))
      allow(ctx, 'airlines.bsp.reconcile');
    return this.run(ctx, async (tx, o) => {
      // A scoped Prisma transaction owns one PostgreSQL client. Finish each
      // query before starting the next on that connection.
      const f = await current(tx, o);
      const attempts = await tx.bspAttempt.findMany({
        where: o,
        orderBy: { at: 'desc' },
        take: 100,
      });
      const revisions = await tx.bspRevision.findMany({
        where: o,
        orderBy: { at: 'desc' },
        take: 100,
      });
      const last = await tx.bspAttempt.findFirst({
        where: { ...o, channel: { not: 'settings' } },
        orderBy: { at: 'desc' },
      });
      const success = await tx.bspAttempt.findFirst({
        where: { ...o, status: { in: ['parsed', 'duplicate'] } },
        orderBy: { finishedAt: 'desc' },
      });
      const receiver = await tx.bspReceiverState.findUnique({ where: lookup(o) });
      return {
        config: f ? bspFeedConfig.parse(f.config) : null,
        version: f?.version ?? 0,
        receiver: receiver
          ? {
              failures: receiver.failureCount,
              nextPollAt: receiver.nextPollAt?.toISOString() ?? null,
              pauseReason: receiver.pauseReason,
              leasedUntil: receiver.leaseUntil?.toISOString() ?? null,
            }
          : null,
        lastAttempt: last?.at.toISOString() ?? null,
        lastIntake: success?.finishedAt?.toISOString() ?? null,
        attempts: attempts.map((a) => ({
          id: a.id,
          name: a.revisionId ? a.name : null,
          channel: a.channel,
          status: a.reason ?? a.status,
          at: a.at.toISOString(),
          digest: a.revisionId ? a.digest : null,
        })),
        revisions: revisions.map((r) => ({
          id: r.id,
          document: r.document,
          cycle: r.cycle,
          number: r.number,
          state: 'parsed',
          at: r.at.toISOString(),
        })),
      };
    });
  }
  configure(ctx: Ctx, { version, config }: Config) {
    allow(ctx, 'platform.company.update');
    if (config.parser === 'synthetic-v1' && (!synthetic(ctx) || !isOwnedBspFixture(config)))
      throw new BadRequestException('Synthetic adapter is limited to the designated local company');
    return this.run(
      ctx,
      async (tx, o) => {
        const f = await current(tx, o);
        if ((f?.version ?? 0) !== version) throw new ConflictException('Reload feed settings');
        if (f) {
          const prev = bspFeedConfig.parse(f.config);
          if (
            (['agency', 'publisher', 'feed', 'source'] as const).some((k) => prev[k] !== config[k])
          )
            throw new ConflictException('Feed identity and source mapping are immutable');
        }
        const data = { config, version: version + 1, updatedAt: new Date() };
        await tx.bspFeed.upsert({ where: lookup(o), create: { ...o, ...data }, update: data });
        await resetReceiver(tx, o, data.version, null);
        await tx.bspAttempt.create({
          data: {
            ...o,
            at: new Date(),
            feedVersion: data.version,
            actor: ctx.userId,
            config,
            channel: 'settings',
            status: config.enabled ? 'enabled' : 'disabled',
          },
        });
        return { version: data.version };
      },
      true,
    );
  }
  async retry(ctx: Ctx) {
    allow(ctx, 'airlines.bsp.reconcile');
    return this.run(
      ctx,
      async (tx, o) => {
        const f = await current(tx, o);
        if (!f || !bspFeedConfig.parse(f.config).enabled)
          throw new ConflictException('Enable the configured feed first');
        await tx.bspAttempt.updateMany({
          where: { ...o, status: 'quarantined', reason: 'missing-predecessor' },
          data: { status: 'awaiting-parse', reason: null, nextCheck: null, finishedAt: null },
        });
        const retry = await tx.bspAttempt.create({
          data: {
            ...o,
            at: new Date(),
            feedVersion: f.version,
            actor: ctx.userId,
            config: bspFeedConfig.parse(f.config),
            channel: 'settings',
            status: 'retry-requested',
          },
          select: { id: true },
        });
        await resetReceiver(tx, o, f.version, retry.id);
        return retry;
      },
      true,
    );
  }
  claim(ctx: Ctx) {
    relay(ctx);
    return this.run(ctx, claimReceiver, true);
  }
  renew(ctx: Ctx, input: Fence) {
    relay(ctx);
    return this.run(ctx, (tx, o) => renewReceiver(tx, o, input), true);
  }
  endPoll(ctx: Ctx, input: End) {
    relay(ctx);
    return this.run(ctx, (tx, o) => finishPoll(tx, o, input), true);
  }
  control(ctx: Ctx) {
    relay(ctx);
    return this.run(ctx, async (tx, o) => {
      const f = await current(tx, o),
        retry = await tx.bspAttempt.findFirst({
          where: { ...o, status: 'retry-requested' },
          orderBy: { at: 'desc' },
        });
      return {
        config: f ? bspFeedConfig.parse(f.config) : null,
        version: f?.version ?? 0,
        retry: retry?.id ?? null,
      };
    });
  }
  observe(ctx: Ctx, a: Attempt) {
    relay(ctx);
    return this.run(
      ctx,
      async (tx, o) => {
        const f = await current(tx, o);
        if (f?.version !== a.version || !bspFeedConfig.parse(f.config).enabled)
          throw new ConflictException();
        const config = bspFeedConfig.parse(f.config);
        const stopped = await observeReceiver(tx, o, a, config, a.outcome, a.name);
        if (stopped)
          await tx.bspAttempt.create({
            data: {
              ...o,
              config,
              actor: ctx.userId,
              channel: 'sftp',
              feedVersion: f.version,
              at: new Date(),
              status: 'retry-required',
            },
          });
        return tx.bspAttempt.create({
          data: {
            ...o,
            channel: 'sftp',
            config: bspFeedConfig.parse(f.config),
            feedVersion: f.version,
            actor: ctx.userId,
            at: new Date(),
            name: a.name,
            status: a.outcome,
          },
          select: { id: true },
        });
      },
      true,
    );
  }
  async intake(ctx: Ctx, input: Upload | Delivery, channel: 'manual' | 'sftp') {
    if (channel === 'sftp') relay(ctx);
    else allow(ctx, 'airlines.bsp.reconcile');
    const bytes = Buffer.from(input.bytes, 'base64'),
      digest = sha(bytes);
    if (!bytes.length || bytes.length > BSP_MAX_BYTES)
      throw new BadRequestException('Invalid evidence size');
    const o = owner(ctx),
      entry = await this.run(
        ctx,
        async (tx, o) => {
          const f = await current(tx, o);
          if (f?.version !== input.version) throw new ConflictException('Reload feed settings');
          const config = bspFeedConfig.parse(f.config);
          if (channel === 'sftp' && !config.enabled) throw new ConflictException('Feed disabled');
          const marker = 'marker' in input ? input.marker : null,
            modified = 'modified' in input ? input.modified : null;
          if (marker !== null && digest !== marker)
            throw new BadRequestException('Completion digest mismatch');
          if (channel === 'sftp') {
            if (!('leaseId' in input)) throw new ConflictException('Missing receiver lease');
            await checkFence(tx, o, input);
            const prior = await tx.bspAttempt.findFirst({
              where: {
                ...o,
                channel,
                feedVersion: f.version,
                name: input.name,
                digest,
                modified,
                marker,
                status: { not: 'storage-pending' },
              },
              orderBy: { at: 'desc' },
            });
            if (prior) return { id: prior.id, stored: true };
          }
          if (subscriptionsEnabled) {
            const [state] = await tx.$queryRaw<{ paused: boolean }[]>(
              Prisma.sql`SELECT platform.subscription_uploads_paused() AS paused`,
            );
            if (state?.paused !== false)
              throw new ConflictException(
                'New BSP uploads are paused for this agency. Contact your administrator.',
              );
          }
          const row = await tx.bspAttempt.create({
            data: {
              ...o,
              at: new Date(),
              actor: ctx.userId,
              config,
              feedVersion: f.version,
              channel,
              name: input.name,
              size: bytes.length,
              digest,
              modified,
              marker,
              status: 'storage-pending',
            },
          });
          return { id: row.id, stored: false };
        },
        true,
      );
    if (!entry.stored) {
      await this.storage.put(objectKey(o, digest), digest, bytes);
      await this.promote(
        ctx,
        entry.id,
        digest,
        bytes.length,
        'leaseId' in input ? input : undefined,
      );
    }
    return { attempt: entry.id, digest };
  }
  private promote(ctx: Ctx, id: string, digest: string, size: number, fence?: Fence) {
    return this.run(
      ctx,
      async (tx, o) => {
        if (fence) await checkFence(tx, o, fence);
        await tx.bspRaw.createMany({
          data: { ...o, digest, size, createdAt: new Date() },
          skipDuplicates: true,
        });
        await tx.bspAttempt.updateMany({
          where: { ...o, id, digest, status: 'storage-pending' },
          data: { status: 'awaiting-parse' },
        });
      },
      true,
    );
  }
  private defer(ctx: Ctx, id: string) {
    return this.run(ctx, (tx, o) =>
      tx.bspAttempt.updateMany({
        where: { ...o, id, status: { in: ['awaiting-parse', 'storage-pending'] } },
        data: { nextCheck: new Date(Date.now() + 60000) },
      }),
    );
  }
  async work(ctx: Ctx) {
    relay(ctx);
    const o = owner(ctx);
    const list = await this.run(ctx, (tx, o) =>
      tx.bspAttempt.findMany({
        where: {
          ...o,
          status: 'awaiting-parse',
          OR: [{ nextCheck: null }, { nextCheck: { lte: new Date() } }],
        },
        orderBy: [{ at: 'asc' }, { id: 'asc' }],
        take: 1,
      }),
    );
    // Recover objects written before an acknowledgement. Missing objects remain reserved for redelivery.
    if (!list.length) {
      const rows = await this.run(ctx, (tx, o) =>
        tx.bspAttempt.findMany({
          where: {
            ...o,
            status: 'storage-pending',
            OR: [{ nextCheck: null }, { nextCheck: { lte: new Date() } }],
          },
          orderBy: { at: 'asc' },
          take: 8,
        }),
      );
      for (const row of rows) {
        if (!row.digest) continue;
        try {
          const bytes = await this.storage.get(objectKey(o, row.digest), row.digest);
          await this.promote(ctx, row.id, row.digest, bytes.length);
        } catch {
          await this.defer(ctx, row.id);
          continue;
        }
      }
      return null;
    }
    const a = list[0];
    if (!a?.digest) return null;
    let bytes: Buffer;
    try {
      bytes = await this.storage.get(objectKey(o, a.digest), a.digest);
    } catch {
      await this.defer(ctx, a.id);
      return null;
    }
    const config = bspFeedConfig.parse(a.config);
    return {
      attempt: a.id,
      digest: a.digest,
      bytes: bytes.toString('base64'),
      config,
      complete:
        a.channel === 'manual' || (config.completion === 'sha256-marker' && a.marker === a.digest),
    };
  }
  async finish(ctx: Ctx, input: Finish) {
    relay(ctx);
    const attempt = await this.run(ctx, (tx, o) =>
      tx.bspAttempt.findFirst({
        where: { ...o, id: input.attempt, digest: input.digest },
      }),
    );
    if (!attempt) throw new NotFoundException();
    const terminal = (a: typeof attempt) => ({
      status: a.status,
      reason: a.reason,
      revisionId: a.revisionId,
    });
    if (attempt.status !== 'awaiting-parse') return terminal(attempt);
    const bytes = await this.storage.get(objectKey(owner(ctx), input.digest), input.digest);
    const config = bspFeedConfig.parse(attempt.config);
    const complete =
      attempt.channel === 'manual' ||
      (config.completion === 'sha256-marker' && attempt.marker === input.digest);
    const result = classifyBsp(bytes, config, synthetic(ctx), complete, bspMath);
    return this.run(
      ctx,
      async (tx, o) => {
        const a = await tx.bspAttempt.findFirst({
          where: { ...o, id: input.attempt, digest: input.digest },
        });
        if (!a) throw new NotFoundException();
        if (a.status !== 'awaiting-parse') return terminal(a);
        const end = (
          status: string,
          reason: string | null = null,
          revisionId: string | null = null,
        ) =>
          tx.bspAttempt.update({
            where: { id: a.id },
            data: { status, reason, revisionId, finishedAt: new Date() },
            select: { status: true, reason: true, revisionId: true },
          });
        if (result.state === 'quarantined')
          return end(
            result.reason === 'pending-completion' ? 'pending-verification' : 'quarantined',
            result.reason,
          );
        const s = result.statement;
        const canonical = sha(JSON.stringify(s)),
          identity = { ...o, cycle: s.cycle, document: s.document };
        const prior = await tx.bspRevision.findFirst({
          where: { ...identity, number: s.revision },
        });
        if (prior)
          return prior.canonical === canonical
            ? end('duplicate', null, prior.id)
            : end('quarantined', 'conflicting-revision');
        const head = await tx.bspRevision.findFirst({
          where: identity,
          orderBy: { number: 'desc' },
        });
        if ((head?.number ?? 0) + 1 !== s.revision)
          return end('quarantined', 'missing-predecessor');
        const overlaps = await tx.$queryRaw<{ event: string }[]>(
          Prisma.sql`SELECT DISTINCT row->>'event' AS event FROM (SELECT DISTINCT ON (cycle,document) statement FROM integration.bsp_revisions WHERE tenant_id=${o.tenantId}::uuid AND company_id=${o.companyId}::uuid AND (cycle,document)<>(${s.cycle},${s.document}) ORDER BY cycle,document,number DESC) h CROSS JOIN LATERAL jsonb_array_elements(h.statement->'rows') row JOIN jsonb_array_elements(${JSON.stringify(s.rows)}::jsonb) incoming ON row->>'event'=incoming->>'event' WHERE row<>incoming LIMIT 1`,
        );
        if (overlaps.length) return end('quarantined', 'overlap-conflict');
        const r = await tx.bspRevision.create({
          data: {
            ...identity,
            number: s.revision,
            canonical,
            rawDigest: input.digest,
            statement: s,
            previous: head?.id,
            preparer: a.actor,
            at: new Date(),
          },
        });
        return end('parsed', null, r.id);
      },
      true,
    );
  }
  private async snapshot(tx: Tx, o: Owner, ctx: Ctx, id: string) {
    cost(ctx);
    const r = await tx.bspRevision.findFirst({ where: { ...o, id } });
    if (!r) throw new NotFoundException();
    const f = await current(tx, o);
    if (!f) throw new NotFoundException();
    const source = bspFeedConfig.parse(f.config).source,
      s = bspDocument.parse(r.statement);
    const head = await tx.bspRevision.findFirstOrThrow({
      where: { ...o, cycle: r.cycle, document: r.document },
      orderBy: { number: 'desc' },
    });
    const validation = validateBspStatement(s, bspMath);
    const [db] =
      validation.state === 'parsed'
        ? await tx.$queryRaw<{ result: unknown }[]>(
            Prisma.sql`SELECT travel.ticket_compare(${ctx.externalSubject},'rows',${s.periodFrom}::date,${s.periodTo}::date,${source}) AS result`,
          )
        : [];
    const rows = db ? ticketCompareDatabaseSchema.parse(db.result).rows : [];
    const comparisons = await tx.$queryRaw<
      {
        row_index: number;
        candidates: number[];
        book: string | null;
        difference: string | null;
        outcome: string;
      }[]
    >(
      Prisma.sql`SELECT * FROM integration.compare_bsp_sale_rows(${JSON.stringify(s.rows)}::jsonb,${JSON.stringify(rows)}::jsonb) ORDER BY row_index`,
    );
    const matches = comparisons.map((comparison) => {
      const row = s.rows[comparison.row_index - 1];
      const candidates = comparison.candidates.map((position) => rows[position - 1]);
      if (!row || candidates.some((candidate) => !candidate))
        throw new Error('BSP comparison references a missing row');
      const ticket = candidates.length === 1 ? candidates[0] : undefined;
      return bspMatch.parse({
        event: row.event,
        kind: row.kind,
        ticket: row.ticket,
        amount: row.amount,
        currency: row.currency,
        book: comparison.book,
        difference: comparison.difference,
        sourceId: ticket?.id ?? null,
        sourceVersion: candidates.length ? sha(JSON.stringify(candidates)) : null,
        outcome: comparison.outcome,
      });
    });
    const assigned = new Map<string, BspMatch[]>();
    for (const m of matches) {
      if (!m.sourceId) continue;
      const group = assigned.get(m.sourceId) ?? [];
      group.push(m);
      assigned.set(m.sourceId, group);
    }
    const coverage: BspDetail['coverage'] = [];
    for (const [sourceId, claims] of assigned) {
      if (claims.length < 2) continue;
      const source = rows.find((t) => t.id === sourceId);
      if (!source) throw new Error('Missing assigned source');
      const amounts: Record<string, string> = {};
      for (const claim of claims) {
        amounts[claim.currency] = addFinancialDecimals(
          amounts[claim.currency] ?? '0',
          claim.amount,
        ).toFixed(4);
      }
      coverage.push({
        sourceId,
        events: claims.map((m) => m.event).sort(),
        currency: source.currency,
        cost: source.cost,
        claims: amounts,
      });
    }
    coverage.sort((a, b) => a.sourceId.localeCompare(b.sourceId));
    const issue = validation.state === 'quarantined' ? validation.reason : null;
    const snapshot = sha(
      JSON.stringify([
        o,
        source,
        'synthetic-v1',
        'original-ticket-cost-v2',
        issue,
        coverage,
        r.rawDigest,
        r.canonical,
        head.id,
        matches,
      ]),
    );
    const ds = await tx.bspDecision.findMany({
      where: { ...o, revisionId: id },
      orderBy: [{ at: 'asc' }, { id: 'asc' }],
    });
    const detail: BspDetail = {
      id,
      document: r.document,
      number: r.number,
      previous: r.previous,
      snapshot,
      current: head.id === id,
      matches,
      validation: issue,
      coverage,
      decisions: ds.map((d) => ({
        ...decisionRecord(d),
        stale: d.snapshot !== snapshot || head.id !== id,
      })),
    };
    return { r, detail };
  }
  detail(ctx: Ctx, id: string) {
    allow(ctx, 'airlines.bsp.reconcile');
    return this.run(ctx, async (tx, o) => (await this.snapshot(tx, o, ctx, id)).detail);
  }
  review(ctx: Ctx, input: Review) {
    allow(ctx, 'airlines.bsp.approve');
    return this.run(
      ctx,
      async (tx, o) => {
        cost(ctx);
        const previous = await tx.bspDecision.findFirst({
          where: { ...o, actor: ctx.userId, commandId: input.commandId },
        });
        if (previous) {
          if (
            previous.revisionId !== input.revision ||
            previous.snapshot !== input.snapshot ||
            previous.decision !== input.decision ||
            previous.reason !== input.reason
          )
            throw reviewConflict(
              'BSP_REVIEW_COMMAND_CONFLICT',
              'This review command was used with different details',
            );
          return {
            outcome: 'replayed',
            record: decisionRecord(previous),
          } satisfies BspReviewResult;
        }
        const { r, detail } = await this.snapshot(tx, o, ctx, input.revision);
        if (r.preparer === ctx.userId)
          throw new ForbiddenException('Independent reviewer required');
        if (!detail.current || detail.snapshot !== input.snapshot)
          throw reviewConflict(
            'BSP_REVIEW_STALE',
            'The evidence or ticket source changed. Inspect the refreshed statement.',
          );
        if (input.decision === 'accept') {
          if (detail.validation)
            throw reviewConflict(
              'BSP_INVALID_STATEMENT',
              'The stored statement failed its controls',
            );
          if (detail.coverage.length)
            throw reviewConflict(
              'BSP_SOURCE_COVERAGE_CONFLICT',
              'Distinct claims reuse a whole-ticket source occurrence',
            );
          if (detail.matches.some((m) => m.outcome !== 'matched'))
            throw reviewConflict('BSP_REVIEW_DIFFERENCES', 'Flag differences for investigation');
        }
        const d = await tx.bspDecision.create({
          data: {
            ...o,
            revisionId: r.id,
            actor: ctx.userId,
            snapshot: detail.snapshot,
            commandId: input.commandId,
            decision: input.decision,
            reason: input.reason,
            at: new Date(),
          },
        });
        return { outcome: 'recorded', record: decisionRecord(d) } satisfies BspReviewResult;
      },
      true,
    );
  }
  async raw(ctx: Ctx, id: string) {
    allow(ctx, 'airlines.bsp.reconcile');
    cost(ctx);
    const o = owner(ctx),
      r = await this.run(ctx, (tx, o) => tx.bspRevision.findFirst({ where: { ...o, id } }));
    if (!r || !synthetic(ctx)) throw new NotFoundException();
    const bytes = await this.storage.get(objectKey(o, r.rawDigest), r.rawDigest);
    const original = decodeBspOriginal(bytes),
      statement = bspDocument.parse(r.statement);
    if (
      original.agency !== statement.agency ||
      original.publisher !== statement.publisher ||
      original.feed !== statement.feed ||
      original.document !== statement.document ||
      original.cycle !== statement.cycle ||
      original.revision !== statement.revision
    )
      throw new ForbiddenException();
    return { bytes: bytes.toString('base64'), digest: r.rawDigest };
  }
}
