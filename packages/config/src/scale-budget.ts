// Local planning and preflight. Never allocates infrastructure or changes a plan.
import { z } from 'zod';
const connections = z.int().min(1).max(10000);
const processes = z.int().min(1).max(128);
const pool = z.int().min(1).max(100);
const workload = z.strictObject({ replicas: processes, pool });
const profile = z.strictObject({
  maxConnections: connections,
  reserved: connections,
  workers: workload,
  admin: workload,
  api: z.strictObject({ replicas: processes, pool, ceiling: processes }),
  web: z.strictObject({ replicas: processes, sharedSessions: z.boolean() }),
});
export function scaleBudget(input: unknown) {
  const { maxConnections, reserved, workers, admin, api, web } = profile.parse(input);
  if (web.replicas > 1 && !web.sharedSessions)
    throw Error('Configure shared sessions before starting another web instance.');
  const fixed = reserved + workers.pool * workers.replicas + admin.pool * admin.replicas;
  const ceiling = Math.min(api.ceiling, Math.floor((maxConnections - fixed) / api.pool));
  if (ceiling < api.replicas) throw Error('The replica count exceeds the database budget.');
  return {
    ceiling,
    spare: maxConnections - fixed - api.pool * api.replicas,
    apiSlots: api.replicas * Math.max(1, Math.floor(api.pool / 2)),
  };
}
// Evaluate only sustained windows. Never scale through database saturation.
export function recommendation(input: unknown, samples: unknown) {
  const config = profile.parse(input);
  const { ceiling } = scaleBudget(config);
  const windows = z
    .array(
      z.strictObject({
        waiting: z.int().nonnegative(),
        dbBusy: z.int().min(0).max(100),
        cpu: z.int().min(0).max(100),
        errors: z.int().nonnegative(),
      }),
    )
    .max(10)
    .parse(samples);
  if (windows.length < 3) return 'collect';
  if (windows.slice(-3).some((w) => w.dbBusy >= 80 || w.errors > 0)) return 'investigate';
  if (windows.slice(-3).every((w) => w.waiting > 0 || w.cpu >= 75))
    return config.api.replicas >= ceiling ? 'at-limit' : 'add-one';
  if (
    windows.length === 10 &&
    config.api.replicas > 1 &&
    windows.every((w) => !w.waiting && !w.errors && w.cpu < 30)
  )
    return 'drain-one';
  return 'hold';
}
