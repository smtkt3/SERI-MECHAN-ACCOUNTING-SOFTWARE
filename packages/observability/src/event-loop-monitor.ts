import { monitorEventLoopDelay } from 'node:perf_hooks';

export interface EventLoopLagSnapshot {
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
}

export interface EventLoopMonitorHandle {
  snapshot(): EventLoopLagSnapshot;
  reset(): void;
  stop(): void;
}

const NS_PER_MS = 1_000_000;

function toMs(ns: number): number {
  if (!Number.isFinite(ns) || ns < 0) {
    return 0;
  }
  return Math.round((ns / NS_PER_MS) * 100) / 100;
}

/**
 * Non-blocking Node.js event-loop delay monitor foundation (LOW-02).
 * Enables future OpenTelemetry metrics / operational health telemetry without
 * blocking the main event loop.
 */
export function createEventLoopMonitor(resolutionMs = 20): EventLoopMonitorHandle {
  const histogram = monitorEventLoopDelay({ resolution: resolutionMs });
  histogram.enable();

  return {
    snapshot: () => ({
      p50Ms: toMs(histogram.percentile(50)),
      p95Ms: toMs(histogram.percentile(95)),
      p99Ms: toMs(histogram.percentile(99)),
      maxMs: toMs(histogram.max),
    }),
    reset: () => {
      histogram.reset();
    },
    stop: () => {
      histogram.disable();
    },
  };
}
