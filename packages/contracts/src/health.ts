import { z } from 'zod';

export const DEPENDENCY_HEALTH_STATUSES = [
  'up',
  'down',
  'configured',
  'unconfigured',
  'disabled',
] as const;

export const DependencyHealthStatusSchema = z.enum(DEPENDENCY_HEALTH_STATUSES);
export type DependencyHealthStatus = z.infer<typeof DependencyHealthStatusSchema>;

export interface DependencyCheckResult {
  readonly status: DependencyHealthStatus;
  readonly required: boolean;
  readonly latencyMs?: number;
  readonly detail?: string;
}

export interface LivenessResponse {
  readonly status: 'ok';
  readonly service: string;
  readonly version: string;
  readonly environment: string;
  readonly httpAdapter: 'fastify';
  readonly timestamp: string;
  readonly uptimeSeconds: number;
}

export interface ReadinessResponse {
  readonly status: 'ready' | 'not_ready';
  readonly service: string;
  readonly version: string;
  readonly environment: string;
  readonly timestamp: string;
  readonly checks: {
    readonly database: DependencyCheckResult;
    readonly redis: DependencyCheckResult;
    readonly supabaseAuth: DependencyCheckResult;
    readonly supabaseStorage: DependencyCheckResult;
    readonly telemetry: DependencyCheckResult;
  };
}
