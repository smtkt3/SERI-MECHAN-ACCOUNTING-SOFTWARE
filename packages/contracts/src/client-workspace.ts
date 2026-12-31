import { z } from 'zod';

// The API chooses the destination from a deployment allowlist. Browser commands never carry URLs or credentials.
export const clientConnector = z.enum(['booking', 'payment']);
export const clientFeatures = z
  .strictObject({
    whiteLabel: z.boolean().optional(),
    summary: z.boolean(),
    csv: z.boolean(),
    referenceLabel: z
      .string()
      .trim()
      .min(2)
      .max(32)
      .regex(/^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u),
    booking: z.boolean(),
    payment: z.boolean(),
  })
  .refine((x) => !x.csv || x.summary, 'Enable the service summary before CSV exports.');
export type ClientFeatures = z.infer<typeof clientFeatures>;
export const defaultClientFeatures: ClientFeatures = {
  summary: false,
  csv: false,
  referenceLabel: 'Reference',
  booking: false,
  payment: false,
};
const sample = z.strictObject({
  kind: clientConnector,
  reference: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/),
  status: z.enum(['confirmed', 'cancelled', 'pending', 'settled', 'declined']),
});
export const clientLookupResult = sample.refine(
  (x) =>
    x.status === 'pending' ||
    (x.kind === 'booking' ? ['confirmed', 'cancelled'] : ['settled', 'declined']).includes(
      x.status,
    ),
);
const connector = z.strictObject({
  kind: clientConnector,
  checks: z.int().nonnegative(),
  uses: z.int().nonnegative(),
  errors: z.int().nonnegative(),
  last: z.enum(['untested', 'passed', 'failed']),
  configured: z.boolean(),
});
const scope = z.enum(['configuration', 'connections']);
const minutes = z.union([z.literal(15), z.literal(30), z.literal(60)]);
const revision = z.int().nonnegative();
const support = z.strictObject({
  id: z.uuid(),
  operator: z.uuid(),
  scope,
  minutes,
  reason: z.string().min(8).max(160),
  status: z.enum(['pending', 'active', 'revoked', 'declined', 'expired']),
  until: z.string(),
});
const change = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('read') }),
  z.strictObject({ type: z.literal('save'), settings: clientFeatures }),
  z.strictObject({ type: z.literal('simulate'), kind: clientConnector }),
  z.strictObject({ type: z.literal('discard') }),
  z.strictObject({ type: z.literal('submit') }),
  z.strictObject({ type: z.literal('publish') }),
  z.strictObject({
    type: z.literal('suspend'),
    feature: z.enum(['booking', 'payment', 'summary', 'csv', 'whiteLabel']),
  }),
  z.strictObject({
    type: z.literal('request'),
    scope,
    minutes,
    reason: z
      .string()
      .trim()
      .min(8)
      .max(160)
      .regex(/^[^\r\n]+$/),
  }),
  z.strictObject({ type: z.literal('inspect'), id: z.uuid() }),
  z.strictObject({ type: z.literal('revoke'), id: z.uuid() }),
  z.strictObject({ type: z.literal('review'), accept: z.boolean(), id: z.uuid() }),
  z.strictObject({ type: z.literal('consent'), accept: z.boolean(), id: z.uuid() }),
  z.strictObject({ type: z.literal('test'), kind: clientConnector }),
  z.strictObject({
    type: z.literal('lookup'),
    kind: clientConnector,
    reference: sample.shape.reference,
  }),
  z.strictObject({ type: z.literal('export') }),
]);
export type ClientChange = z.infer<typeof change>;
export const clientRequest = z.strictObject({
  id: z.uuid(),
  requestId: z.uuid(),
  version: revision,
  change,
});
export type ClientRequest = z.infer<typeof clientRequest>;
export const clientWorkspace = z.strictObject({
  id: z.uuid(),
  version: revision,
  active: z.boolean(),
  plan: z.string(),
  currency: z.string(),
  seats: z.int(),
  branches: z.int(),
  live: clientFeatures,
  sandbox: z
    .strictObject({
      id: z.uuid(),
      settings: clientFeatures,
      state: z.enum(['draft', 'review', 'approved', 'declined']),
      tested: z.array(clientConnector),
      created: z.string(),
      until: z.string(),
    })
    .nullable(),
  support: support.nullable(),
  connectors: z.array(connector),
  history: z.array(
    z.strictObject({
      time: z.string(),
      actor: z.uuid(),
      side: z.enum(['operator', 'owner']),
      action: z.string(),
      detail: z.string(),
    }),
  ),
  diagnostics: z
    .strictObject({
      scope,
      until: z.string(),
      items: z.array(z.strictObject({ label: z.string(), value: z.string() })),
    })
    .optional(),
  result: clientLookupResult.optional(),
  notice: z.string().optional(),
});
export type ClientWorkspace = z.infer<typeof clientWorkspace>;
