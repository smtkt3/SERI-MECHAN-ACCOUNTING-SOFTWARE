import type { AuthenticatedRequestContext as Ctx } from '../../../core/tenancy/authenticated-context';
import type {
  bspConfigCommand,
  bspDelivery,
  bspUpload,
  bspReview,
  bspFinish,
  bspLease,
  bspPollEnd,
  BspClaim,
  bspAttempt,
  BspDetail,
  BspOverview,
  BspFeed,
} from '@erp/contracts';
export type Fence = ReturnType<typeof bspLease.parse>;
export type End = ReturnType<typeof bspPollEnd.parse>;
export type Config = ReturnType<typeof bspConfigCommand.parse>;
export type Delivery = ReturnType<typeof bspDelivery.parse>;
export type Upload = ReturnType<typeof bspUpload.parse>;
export type Review = ReturnType<typeof bspReview.parse>;
export type Finish = ReturnType<typeof bspFinish.parse>;
export type Attempt = ReturnType<typeof bspAttempt.parse>;
export interface Work {
  attempt: string;
  digest: string;
  bytes: string;
  config: BspFeed;
  complete: boolean;
}
export abstract class BspEvidence {
  abstract overview(ctx: Ctx): Promise<BspOverview>;
  abstract configure(ctx: Ctx, input: Config): Promise<unknown>;
  abstract retry(ctx: Ctx): Promise<unknown>;
  abstract intake(ctx: Ctx, input: Upload | Delivery, channel: 'manual' | 'sftp'): Promise<unknown>;
  abstract claim(ctx: Ctx): Promise<BspClaim | null>;
  abstract renew(ctx: Ctx, input: Fence): Promise<unknown>;
  abstract endPoll(ctx: Ctx, input: End): Promise<unknown>;
  abstract control(
    ctx: Ctx,
  ): Promise<{ version: number; config: BspFeed | null; retry: string | null }>;
  abstract observe(ctx: Ctx, input: Attempt): Promise<unknown>;
  abstract work(ctx: Ctx): Promise<Work | null>;
  abstract finish(ctx: Ctx, input: Finish): Promise<unknown>;
  abstract detail(ctx: Ctx, id: string): Promise<BspDetail>;
  abstract review(ctx: Ctx, input: Review): Promise<unknown>;
  abstract raw(ctx: Ctx, id: string): Promise<{ bytes: string; digest: string }>;
}
