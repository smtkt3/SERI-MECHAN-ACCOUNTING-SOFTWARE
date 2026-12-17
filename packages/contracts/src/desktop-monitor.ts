import { z } from 'zod';

const stamp = z.iso.datetime();
export const backupListingSchema = z.object({
  backups: z
    .array(
      z.object({
        status: z.string().min(1).max(50),
        inserted_at: z.iso.datetime({ offset: true }),
      }),
    )
    .max(5000)
    .nullable()
    .transform((jobs) => jobs ?? []),
  pitr_enabled: z.boolean(),
  physical_backup_data: z
    .object({
      earliest_physical_backup_date_unix: z.int().nullish(),
      latest_physical_backup_date_unix: z.int().nullish(),
    })
    .nullish(),
});
export const providerCheckSchema = z.strictObject({
  checkedAt: stamp,
  status: z.enum(['available', 'empty', 'failed', 'pending', 'unavailable']),
  completed: z.int().min(0).max(5000),
  latest: stamp.nullable(),
  pitr: z.boolean().nullable(),
  windowStart: stamp.nullable(),
  windowEnd: stamp.nullable(),
});
export type ProviderCheck = z.infer<typeof providerCheckSchema>;
export const monitorSnapshotSchema = z.strictObject({
  started: stamp,
  heartbeat: stamp,
  siteMs: z.int().nonnegative().nullable(),
  provider: providerCheckSchema.nullable(),
  changes: z
    .array(
      z.strictObject({
        at: stamp,
        service: z.enum(['Subscriber site', 'Supabase backups']),
        status: z.enum(['available', 'empty', 'failed', 'pending', 'unavailable']),
      }),
    )
    .max(30),
});
export type MonitorSnapshot = z.infer<typeof monitorSnapshotSchema>;
export const monitorEnvelopeSchema = z.strictObject({
  run: z.uuid(),
  snapshot: monitorSnapshotSchema,
});
export const heartbeatMaxAge = 90000;
export const backupPollInterval = 30 * 60 * 1000;
export const backupMaxAge = backupPollInterval + heartbeatMaxAge;
