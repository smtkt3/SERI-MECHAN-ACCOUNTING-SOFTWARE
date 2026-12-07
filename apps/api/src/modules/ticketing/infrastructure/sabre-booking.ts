import { z } from 'zod';
import type { SabreBooking, SabreDocument } from '@erp/contracts';

type ObjectRecord = Record<string, unknown>;
export const object = (value: unknown): ObjectRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as ObjectRecord)
    : {};
const array = (value: unknown, max: number): unknown[] =>
  Array.isArray(value) ? (value.slice(0, max) as unknown[]) : [];
const rows = (value: unknown, max: number) => array(value, max).map(object);
const safeDate = z.iso.date();
const string = (v: unknown, shape: RegExp) => (typeof v === 'string' && shape.test(v) ? v : null);
const ident = /^[A-Za-z0-9_.-]{1,70}$/;
const airport = /^[A-Z]{3}$/;
const pcc = /^[A-Z0-9]{3,4}$/;
const carrier = /^[A-Z0-9]{2,3}$/;
const money = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/;
const number = /^[0-9]{13}$/;
const time = /^[0-2]\d:[0-5]\d(?::[0-5]\d)?(?:[+-]\d\d:\d\d|Z)?$/;
const status = /^[A-Za-z0-9 _./-]{1,45}$/;
const name = /^[\p{L}\p{M} .'’/-]{1,85}$/u;
const customerNumber = /^[0-9A-Z]{6}(?:[1-9A-Z*]|[0-9A-Z]{4})?$/;
const civilDate = (v: unknown) => safeDate.safeParse(v).data ?? null;
const offset = (v: unknown) =>
  typeof v === 'string' && /^[1-9]\d{0,2}$/.test(v) ? Number(v) - 1 : null;

export function providerCode(response: ObjectRecord) {
  const candidate = object(rows(response.errors, 1)[0]);
  return (
    string(
      candidate.code ?? response.errorCode ?? response.code ?? response.error,
      /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/,
    )?.toUpperCase() ?? null
  );
}

function eventType(ticketStatus: string | null, related: string | null): SabreDocument['event'] {
  if (related || /VOID|RFND|REFUND|EXCH|REISSUE/i.test(ticketStatus ?? '')) return 'adjustment';
  return ticketStatus === 'Issued' ? 'issued' : 'unknown';
}

function mapDocument(
  item: ObjectRecord,
  kind: SabreDocument['kind'],
  travelerIndex: number | null,
  flights: ReadonlyMap<string, SabreBooking['flights'][number]>,
): SabreDocument | null {
  const ticket = string(item.number, number);
  if (!ticket) return null;
  const price = item.isBundledTicket === true ? {} : object(item.payment);
  const commission = object(item.commission);
  const state = string(item.ticketStatusName, status);
  const related = string(item.originalTicketNumber, number);
  return {
    number: ticket,
    kind,
    travelerIndex,
    issuingPcc: string(item.ticketingPcc, pcc),
    issuingStaff: null,
    agencyIata: string(item.agencyIataNumber, /^\d{5,12}$/),
    issueDate: civilDate(item.date),
    carrier: string(item.airlineCode, carrier),
    status: state,
    event: eventType(state, related),
    relatedNumber: related,
    currency: string(price.currencyCode, airport),
    baseFare: string(price.subtotal, money),
    taxes: string(price.taxes, money),
    total: string(price.total, money),
    commission: string(commission.commissionAmount, money),
    commissionCurrency: string(commission.currencyCode, airport),
    taxBreakdown: [],
    coupons: rows(item.allCoupons ?? item.flightCoupons, 100).map((coupon) => {
      const itemId = string(coupon.itemId, ident);
      const flight = itemId ? flights.get(itemId) : undefined;
      return {
        sequence: itemId,
        status: string(coupon.couponStatus, status),
        carrier: flight?.marketingCarrier ?? null,
        flight: flight?.flightNumber ?? null,
        origin: flight?.origin ?? null,
        destination: flight?.destination ?? null,
      };
    }),
  };
}

export function normaliseBooking(body: ObjectRecord): SabreBooking | null {
  const locator = string(body.bookingId, /^[A-Za-z0-9_-]{3,70}$/);
  if (!locator) return null;
  const warnings: string[] = [];
  const observedTravelers = rows(body.travelers, 150);
  const observedTickets = rows(body.flightTickets, 250);
  if (
    [body.travelers, body.flights].some((value) => Array.isArray(value) && value.length > 150) ||
    (Array.isArray(body.flightTickets) && body.flightTickets.length > 250)
  )
    warnings.push('RESPONSE_LIMIT');
  if (Array.isArray(body.errors) && body.errors.length) warnings.push('PROVIDER_PARTIAL');
  if (Array.isArray(body.warnings) && body.warnings.length) warnings.push('PROVIDER_WARNING');
  const travelers = observedTravelers.map((traveler, index) => {
    const parts = [traveler.givenName, traveler.surname].map((part) => string(part, name));
    return {
      index,
      association: string(traveler.nameAssociationId, ident),
      name: parts.every(Boolean) ? parts.join(' ') : null,
      type: string(traveler.passengerCode, /^[A-Z0-9]{3}$/),
      customerReference: null,
    };
  });
  const flights = rows(body.flights, 150).map((flight, index) => ({
    index,
    itemId: string(flight.itemId, ident),
    origin: string(flight.fromAirportCode, airport),
    destination: string(flight.toAirportCode, airport),
    departureDate: civilDate(flight.departureDate),
    arrivalDate: civilDate(flight.arrivalDate),
    departureTime: string(flight.departureTime, time),
    arrivalTime: string(flight.arrivalTime, time),
    marketingCarrier: string(flight.airlineCode, carrier),
    operatingCarrier: string(flight.operatingAirlineCode, carrier),
    flightNumber: string(flight.flightNumber, /^[A-Z0-9]{1,8}$/),
    bookingClass: string(flight.bookingClass, /^[A-Z0-9]{1,3}$/),
    airlineLocator: string(flight.confirmationId, /^[A-Z0-9]{5,35}$/),
    content: string(flight.sourceType, ident),
  }));
  const sourceTypes = new Set(flights.map((flight) => flight.content?.toUpperCase()));
  const content =
    sourceTypes.size > 1
      ? 'MIXED'
      : sourceTypes.has('ATPCO')
        ? 'ATPCO'
        : sourceTypes.has('NDC')
          ? 'NDC'
          : 'UNKNOWN';
  const flightById = new Map<string, SabreBooking['flights'][number]>();
  for (const flight of flights) {
    if (!flight.itemId) continue;
    if (flightById.has(flight.itemId)) warnings.push('DUPLICATE_FLIGHT_REFERENCE');
    else flightById.set(flight.itemId, flight);
  }
  const emdTravelers = new Map<string, number | null>();
  observedTravelers.forEach((traveler, index) => {
    for (const extra of rows(traveler.ancillaries, 250)) {
      const issuedNumber = string(extra.electronicMiscellaneousDocumentNumber, number);
      if (!issuedNumber) continue;
      if (emdTravelers.has(issuedNumber) && emdTravelers.get(issuedNumber) !== index) {
        emdTravelers.set(issuedNumber, null);
      } else emdTravelers.set(issuedNumber, index);
    }
  });
  const documents = observedTickets.flatMap((item) => {
    const emdOwner = typeof item.number === 'string' ? emdTravelers.get(item.number) : undefined;
    const kind = emdOwner !== undefined || item.documentType === 'EMD' ? 'EMD' : 'TICKET';
    const index = offset(item.travelerIndex);
    const matchedOwner =
      index !== null && travelers[index] && (emdOwner === undefined || index === emdOwner);
    const mapped = mapDocument(item, kind, matchedOwner ? index : null, flightById);
    return mapped ? [mapped] : [];
  });
  if (documents.length !== observedTickets.length) warnings.push('INVALID_DOCUMENT_NUMBER');
  const observedNumbers = new Set(documents.map((doc) => doc.number));
  for (const [issuedNumber, index] of emdTravelers) {
    if (observedNumbers.has(issuedNumber)) continue;
    if (documents.length >= 250) {
      warnings.push('RESPONSE_LIMIT');
      break;
    }
    const unresolved = mapDocument({ number: issuedNumber }, 'EMD', index, flightById);
    if (unresolved) documents.push(unresolved);
  }
  if (observedTravelers.some((item) => Array.isArray(item.ancillaries) && item.ancillaries.length))
    warnings.push('ANCILLARIES_PRESENT');
  return {
    locator,
    bookingPcc: string(object(body.creationDetails).userWorkPcc, pcc),
    agencyCustomerNumber: string(body.agencyCustomerNumber, customerNumber),
    ticketed: typeof body.isTicketed === 'boolean' ? body.isTicketed : null,
    content,
    travelers,
    flights,
    documents,
    warnings: [...new Set(warnings)],
  };
}

const secureResponseFields = new Map<string, readonly string[]>([
  [
    'root',
    [
      'bookingId',
      'isTicketed',
      'creationDetails',
      'travelers',
      'flights',
      'flightTickets',
      'accountingItems',
      'errors',
      'warnings',
      'code',
      'errorCode',
      'error',
    ],
  ],
  ['creationDetails', ['userWorkPcc']],
  ['travelers', ['passengerCode']],
  [
    'flights',
    [
      'fromAirportCode',
      'itemId',
      'toAirportCode',
      'departureDate',
      'arrivalDate',
      'departureTime',
      'arrivalTime',
      'airlineCode',
      'operatingAirlineCode',
      'flightNumber',
      'bookingClass',
      'confirmationId',
      'sourceType',
    ],
  ],
  [
    'flightTickets',
    [
      'number',
      'documentType',
      'ticketStatusName',
      'ticketingPcc',
      'agencyIataNumber',
      'travelerIndex',
      'date',
      'airlineCode',
      'isBundledTicket',
      'originalTicketNumber',
      'payment',
      'commission',
      'flightCoupons',
      'allCoupons',
    ],
  ],
  ['payment', ['currencyCode', 'subtotal', 'taxes', 'total']],
  ['accountingItems', ['formOfPaymentType']],
  ['commission', ['commissionAmount', 'currencyCode', 'commissionPercentage']],
  ['flightCoupons', ['itemId', 'couponStatus']],
  ['allCoupons', ['itemId', 'couponStatus']],
  ['errors', ['code', 'errorCode']],
  ['warnings', ['code']],
]);
const maskedFields = new Set([
  'nameAssociationId',
  'customerNumber',
  'agencyCustomerNumber',
  'givenName',
  'middleName',
  'surname',
  'bookingSignature',
  'payments',
  'formsOfPayment',
  'cardNumber',
  'identityDocuments',
  'contactInfo',
  'email',
  'emails',
  'phone',
  'phones',
  'address',
  'addresses',
  'birthDate',
  'remarks',
  'message',
  'description',
  'request',
  'creationUserSine',
  'security',
  'access_token',
  'refresh_token',
  'authorization',
  'password',
]);
const scalarShapes: Readonly<Record<string, RegExp>> = {
  bookingId: /^[A-Za-z0-9_-]{3,70}$/,
  number,
  originalTicketNumber: number,
  ticketingPcc: pcc,
  userWorkPcc: pcc,
  fromAirportCode: airport,
  toAirportCode: airport,
  currencyCode: airport,
  total: money,
  subtotal: money,
  taxes: money,
  commissionAmount: money,
  commissionPercentage: money,
  airlineCode: carrier,
  operatingAirlineCode: carrier,
  code: ident,
  error: ident,
  errorCode: ident,
  formOfPaymentType: /^(?:Cash|Check|Check or Cash|Payment Card|Masked Payment Card|Unknown)$/,
};

function redactNode(value: unknown, key: string, depth: number): unknown {
  if (depth > 10 || maskedFields.has(key)) return '[redacted]';
  if (Array.isArray(value))
    return secureResponseFields.has(key)
      ? array(value, 250).map((item) => redactNode(item, key, depth + 1))
      : '[redacted]';
  if (secureResponseFields.has(key) && (value === null || typeof value !== 'object'))
    return '[redacted]';
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string')
    return string(value, scalarShapes[key] ?? /^[A-Za-z0-9_: .+-]{1,48}$/) ?? '[redacted]';
  const entries = Object.entries(object(value));
  const picked = entries.filter(
    ([field]) => secureResponseFields.get(key)?.includes(field) === true || maskedFields.has(field),
  );
  return {
    ...Object.fromEntries(
      picked.map(([field, child]) => [field, redactNode(child, field, depth + 1)]),
    ),
    ...(picked.length < entries.length && { _otherFieldsRedacted: entries.length - picked.length }),
  };
}

export const redactSabreResponse = (body: unknown) => redactNode(object(body), 'root', 0);
