import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@erp/database';
import { bspFeedConfig, type BspFeed } from '@erp/contracts';

type Tx = Prisma.TransactionClient;
interface Owner {
  tenantId: string;
  companyId: string;
}
interface Fence {
  version: number;
  leaseId: string;
}
const key = (o: Owner) => ({ tenantId_companyId: o });
const clock = async (tx: Tx) => {
  const [row] = await tx.$queryRaw<{ now: Date }[]>(Prisma.sql`SELECT clock_timestamp() AS now`);
  if (!row) throw Error('Database clock unavailable');
  return row.now;
};
const expires = (now: Date) => new Date(now.getTime() + 30000);
const next = (date: Date, config: BspFeed, failures: number) =>
  new Date(date.getTime() + Math.min(86400000, config.pollSeconds * 1000 * 2 ** failures));
const hardStops = ['auth-failed', 'host-key-failed', 'config-invalid', 'retry-required'];

// Call under the same company advisory lock as BSP configuration, retries and intake.
export async function resetReceiver(
  tx: Tx,
  o: Owner,
  configVersion: number,
  retryId: string | null,
) {
  const data = {
    configVersion,
    retryId,
    failureCount: 0,
    leaseId: null,
    leaseUntil: null,
    nextPollAt: null,
    pauseReason: null,
    cursor: '',
  };
  await tx.bspReceiverState.upsert({ where: key(o), create: { ...o, ...data }, update: data });
}

async function previousReceiver(tx: Tx, o: Owner, version: number, config: BspFeed) {
  // Old releases recorded transport observations but had no durable successful-poll marker.
  // Recover the latest failure streak by connection boundaries; never unlock a recorded stop.
  const retry = await tx.bspAttempt.findFirst({
    where: { ...o, feedVersion: version, status: 'retry-requested' },
    orderBy: [{ at: 'desc' }, { id: 'desc' }],
  });
  const scope = {
    ...o,
    feedVersion: version,
    channel: 'sftp',
    ...(retry ? { at: { gte: retry.at } } : {}),
  };
  const stop = await tx.bspAttempt.findFirst({
    where: { ...scope, status: { in: hardStops } },
    orderBy: [{ at: 'desc' }, { id: 'desc' }],
  });
  // Only an authorized retry or a changed version ends a recorded hard stop, even if a
  // competing legacy process later wrote extra connection observations.
  if (stop)
    return tx.bspReceiverState.create({
      data: {
        ...o,
        configVersion: version,
        retryId: retry?.id ?? null,
        failureCount: stop.status === 'retry-required' ? 3 : 0,
        pauseReason: stop.status,
      },
    });
  const events = await tx.bspAttempt.findMany({
    where: { ...scope, status: { in: ['connected', 'interrupted'] } },
    orderBy: [{ at: 'desc' }, { id: 'desc' }],
    take: 12,
  });
  let failureCount = 0;
  let currentFailed = false;
  // A single unclosed legacy connection is not a success marker.
  const completed = events[0]?.status === 'connected' ? events.slice(1) : events;
  for (const event of completed) {
    if (event.status === 'interrupted') {
      failureCount = Math.min(3, failureCount + 1);
      currentFailed = true;
    } else {
      if (!currentFailed) break;
      currentFailed = false;
    }
  }
  const pauseReason = failureCount >= 3 ? 'retry-required' : null;
  const at = events[0]?.at;
  return tx.bspReceiverState.create({
    data: {
      ...o,
      configVersion: version,
      retryId: retry?.id ?? null,
      failureCount,
      pauseReason,
      nextPollAt: at && !pauseReason ? next(at, config, failureCount) : null,
    },
  });
}

export async function claimReceiver(tx: Tx, o: Owner) {
  const feed = await tx.bspFeed.findUnique({ where: key(o) });
  if (!feed) return null;
  const config = bspFeedConfig.parse(feed.config);
  if (!config.enabled) return null;
  const state =
    (await tx.bspReceiverState.findUnique({ where: key(o) })) ??
    (await previousReceiver(tx, o, feed.version, config));
  const now = await clock(tx);
  if (
    state.configVersion !== feed.version ||
    state.pauseReason ||
    (state.nextPollAt && state.nextPollAt > now) ||
    (state.leaseUntil && state.leaseUntil > now)
  )
    return null;
  const leaseId = randomUUID();
  await tx.bspReceiverState.update({ where: key(o), data: { leaseId, leaseUntil: expires(now) } });
  return { version: feed.version, cursor: state.cursor, config, leaseId };
}

export async function checkFence(tx: Tx, o: Owner, fence: Fence) {
  const state = await tx.bspReceiverState.findUnique({ where: key(o) });
  const now = await clock(tx);
  if (
    state?.configVersion !== fence.version ||
    state.leaseId !== fence.leaseId ||
    !state.leaseUntil ||
    state.leaseUntil <= now
  )
    throw new ConflictException('Receiver lease expired');
  return { state, now };
}

export async function renewReceiver(tx: Tx, o: Owner, fence: Fence) {
  const { now } = await checkFence(tx, o, fence);
  await tx.bspReceiverState.update({ where: key(o), data: { leaseUntil: expires(now) } });
  return { renewed: true };
}

export async function finishPoll(
  tx: Tx,
  o: Owner,
  fence: Fence & { healthy: boolean; cursor: string },
) {
  const { state, now } = await checkFence(tx, o, fence);
  const f = await tx.bspFeed.findUniqueOrThrow({ where: key(o) });
  const failureCount = fence.healthy ? 0 : state.failureCount;
  await tx.bspReceiverState.update({
    where: key(o),
    data: {
      leaseId: null,
      leaseUntil: null,
      cursor: fence.cursor,
      failureCount,
      nextPollAt: next(now, bspFeedConfig.parse(f.config), failureCount),
    },
  });
  return { completed: true };
}

export async function observeReceiver(
  tx: Tx,
  o: Owner,
  fence: Fence,
  config: BspFeed,
  outcome: string,
  name?: string,
) {
  const { state, now } = await checkFence(tx, o, fence);
  if (outcome !== 'interrupted' && !hardStops.includes(outcome)) return false;
  const failures =
    outcome === 'interrupted' ? Math.min(3, state.failureCount + 1) : state.failureCount;
  const pauseReason = hardStops.includes(outcome)
    ? outcome
    : failures >= 3
      ? 'retry-required'
      : null;
  await tx.bspReceiverState.update({
    where: key(o),
    data: {
      leaseId: null,
      leaseUntil: null,
      failureCount: failures,
      pauseReason,
      cursor: name ?? state.cursor,
      nextPollAt: pauseReason ? null : next(now, config, failures),
    },
  });
  return outcome === 'interrupted' && pauseReason === 'retry-required';
}
