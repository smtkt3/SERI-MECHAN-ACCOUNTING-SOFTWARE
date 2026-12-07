import { z } from 'zod';
import { ticketSaleDraftSchema } from './ticketing';

const id = z.uuid();
const pcc = z.string().regex(/^[A-Z0-9]{4}$/);
const documentNumber = z.string().regex(/^[0-9]{13}$/);
const reference = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{3,70}$/);
const cents = z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const date = z.iso.date();
const code = z.string().regex(/^[A-Z0-9_.-]{1,64}$/);
const environment = z.enum(['CERT', 'PROD']);

export const sabreLookupSchema = z
  .strictObject({
    connectionId: id,
    pcc,
    kind: z.enum(['booking', 'document']),
    reference,
  })
  .refine((v) => v.kind !== 'document' || documentNumber.safeParse(v.reference).success, {
    path: ['reference'],
    error: 'Enter the 13-digit ticket or EMD number.',
  });
export const sabreListQuerySchema = z
  .strictObject({
    from: date.optional(),
    to: date.optional(),
    reference: reference.optional(),
    status: z.enum(['observed', 'failed']).optional(),
    cursor: id.optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    path: ['to'],
    error: 'End date must follow start date.',
  });
export const sabreObservationIdSchema = z.strictObject({ id });
export const sabreLinkSchema = z.strictObject({ documentId: id });
export const sabreDraftSchema = z.strictObject({ operationId: id, draft: ticketSaleDraftSchema });

export const sabreEnsDeliverySchema = z.strictObject({
  messageId: z.string().regex(/^[A-Za-z0-9_.:/-]{1,160}$/),
  subscriptionId: id,
  subscriberPcc: pcc,
  ownerPcc: pcc,
  references: z
    .array(z.string().regex(/^[A-Z0-9]{6}$/))
    .min(1)
    .max(20)
    .refine((items) => new Set(items).size === items.length),
});
export type SabreEnsDelivery = z.output<typeof sabreEnsDeliverySchema>;

export const sabreEnsPartySchema = z.strictObject({
  id,
  code: z.string(),
  name: z.string(),
  kind: z.enum(['direct', 'agent']),
});

export const sabreEnsQueueSchema = z.object({
  enabled: z.boolean(),
  pending: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  lastReceivedAt: z.iso.datetime({ offset: true }).nullable(),
  items: z
    .array(
      z.strictObject({
        observationId: id,
        reference,
        receivedAt: z.iso.datetime({ offset: true }),
        customer: sabreEnsPartySchema.nullable(),
      }),
    )
    .max(20),
});
export type SabreEnsQueue = z.output<typeof sabreEnsQueueSchema>;

const relayOrigin = z.url().refine((input) => {
  const url = new URL(input);
  return (
    input === url.origin &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))
  );
});
export const sabreEnsRelaySchema = z.strictObject({
  apiOrigin: relayOrigin,
  authOrigin: relayOrigin,
  publishableKey: z.string().min(10).max(1024),
  email: z.email(),
  password: z.string().min(12).max(1024),
  tenantId: id,
  companyId: id,
});

export const sabreTravelerSchema = z.strictObject({
  index: z.number().int().nonnegative(),
  association: z.string().nullable(),
  name: z.string().nullable(),
  type: z.string().nullable(),
  customerReference: z.string().nullable(),
});
export const sabreFlightSchema = z.strictObject({
  index: z.number().int().nonnegative(),
  itemId: z.string().nullable().optional(),
  origin: z.string().nullable(),
  destination: z.string().nullable(),
  departureDate: date.nullable(),
  arrivalDate: date.nullable(),
  departureTime: z.string().nullable(),
  arrivalTime: z.string().nullable(),
  marketingCarrier: z.string().nullable(),
  operatingCarrier: z.string().nullable(),
  flightNumber: z.string().nullable(),
  bookingClass: z.string().nullable(),
  airlineLocator: z.string().nullable(),
  content: z.string().nullable(),
});
export const sabreDocumentSchema = z.strictObject({
  number: documentNumber,
  kind: z.enum(['TICKET', 'EMD', 'UNKNOWN']),
  travelerIndex: z.number().int().nonnegative().nullable(),
  issuingPcc: z
    .string()
    .regex(/^[A-Z0-9]{3,4}$/)
    .nullable(),
  issuingStaff: z.string().nullable(),
  agencyIata: z.string().nullable(),
  issueDate: date.nullable(),
  carrier: z.string().nullable(),
  status: z.string().nullable(),
  event: z.enum(['issued', 'adjustment', 'unknown']),
  relatedNumber: documentNumber.nullable(),
  currency: currency.nullable(),
  baseFare: cents.nullable(),
  taxes: cents.nullable(),
  total: cents.nullable(),
  commission: cents.nullable(),
  commissionCurrency: currency.nullable().optional(),
  taxBreakdown: z
    .array(z.strictObject({ code: z.string(), amount: cents, currency: currency.nullable() }))
    .max(100),
  coupons: z
    .array(
      z.strictObject({
        sequence: z.string().nullable(),
        status: z.string().nullable(),
        carrier: z.string().nullable(),
        flight: z.string().nullable(),
        origin: z.string().nullable(),
        destination: z.string().nullable(),
      }),
    )
    .max(100),
});
export const sabreBookingSchema = z.strictObject({
  locator: reference.nullable(),
  bookingPcc: z
    .string()
    .regex(/^[A-Z0-9]{3,4}$/)
    .nullable(),
  agencyCustomerNumber: z.string().nullable().optional(),
  ticketed: z.boolean().nullable(),
  content: z.enum(['ATPCO', 'NDC', 'MIXED', 'UNKNOWN']),
  travelers: z.array(sabreTravelerSchema).max(150),
  flights: z.array(sabreFlightSchema).max(150),
  documents: z.array(sabreDocumentSchema).max(250),
  warnings: z.array(code).max(50),
});
export const sabreErrorCodeSchema = z.enum([
  'SABRE_AUTH_FAILED',
  'SABRE_ACCESS_DENIED',
  'SABRE_NOT_FOUND',
  'SABRE_RATE_LIMITED',
  'SABRE_TIMEOUT',
  'SABRE_UNAVAILABLE',
  'SABRE_PARTIAL',
  'SABRE_RESPONSE_UNRECOGNISED',
]);
export const sabreObservationSchema = z.strictObject({
  id,
  reference,
  kind: z.enum(['booking', 'document']),
  pcc,
  environment,
  fetchedAt: z.iso.datetime({ offset: true }),
  digest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  error: sabreErrorCodeSchema.nullable(),
  providerCode: code.nullable(),
  service: z.enum(['getBooking', 'agencyDocument']),
  mappingVersion: z.string(),
  booking: sabreBookingSchema.nullable(),
  linkedSaleId: id.nullable(),
});
export const sabreCandidateSchema = z.strictObject({
  id,
  documentNumber: z.string().nullable(),
  status: z.string(),
  pnr: z.string(),
  exact: z.boolean(),
});
export const sabreDetailSchema = sabreObservationSchema.extend({
  ensCustomer: sabreEnsPartySchema.nullable().optional(),
  candidates: z.array(sabreCandidateSchema).max(20),
  suggestedCustomerId: id.nullable(),
  readyForDraft: z.boolean(),
  canApply: z.boolean(),
  review: z.array(code),
  draftLines: z
    .array(
      z.strictObject({
        ticketNumber: documentNumber,
        issuer: z.string(),
        passenger: z.string(),
        category: z.enum(['adult', 'child', 'infant']),
        carrier: z.string(),
        flight: z.string().optional(),
      }),
    )
    .max(60),
});
export const sabreCapabilitiesSchema = z.object({
  configuration: z.enum(['disabled', 'invalid', 'configured']),
  missingFields: z.array(z.string()),
  connection: z
    .object({
      id,
      environment,
      pcc,
      branchId: id.nullable(),
      restMode: z.string(),
      soapMode: z.string(),
    })
    .nullable(),
  services: z.array(
    z.object({
      name: z.string(),
      state: z.enum(['configured', 'unverified', 'verified', 'unsupported', 'unavailable']),
      checkedAt: z.iso.datetime({ offset: true }).nullable(),
      detail: z.string(),
    }),
  ),
});
export const sabreConfigurationStatusSchema = z.strictObject({
  environment: environment.nullable(),
});
export const sabreIndexSchema = z.object({
  capabilities: sabreCapabilitiesSchema,
  items: z.array(sabreObservationSchema).max(30),
  nextCursor: id.nullable(),
});
export const sabreDiagnosticsSchema = z.object({
  observation: sabreObservationSchema,
  response: z.unknown(),
});

export type SabreLookup = z.output<typeof sabreLookupSchema>;
export type SabreListQuery = z.output<typeof sabreListQuerySchema>;
export type SabreDraftCommand = z.output<typeof sabreDraftSchema>;
export type SabreBooking = z.output<typeof sabreBookingSchema>;
export type SabreDocument = z.output<typeof sabreDocumentSchema>;
export type SabreErrorCode = z.output<typeof sabreErrorCodeSchema>;
export type SabreObservation = z.output<typeof sabreObservationSchema>;
export type SabreDetail = z.output<typeof sabreDetailSchema>;
export type SabreCapabilities = z.output<typeof sabreCapabilitiesSchema>;
export type SabreConfigurationStatus = z.output<typeof sabreConfigurationStatusSchema>;
export type SabreIndex = z.output<typeof sabreIndexSchema>;
export type SabreDiagnostics = z.output<typeof sabreDiagnosticsSchema>;
