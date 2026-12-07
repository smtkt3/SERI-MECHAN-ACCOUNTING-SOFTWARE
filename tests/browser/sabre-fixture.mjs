const document = (number, travelerIndex, other = {}) => ({
  number,
  travelerIndex,
  ticketStatusName: 'Issued',
  date: '2026-01-16',
  ticketingPcc: 'T9ST',
  airlineCode: 'MH',
  agencyIataNumber: '12340000',
  payment: { subtotal: '500.00', taxes: '45.50', total: '545.50', currencyCode: 'MYR' },
  flightCoupons: [{ itemId: '1', couponStatus: 'OPEN' }],
  ...other,
});

function fakeBooking(reference) {
  const ensTicket = new Map([
    ['IUR001', ['0010000012345', 'EN1000']],
    ['ENDIR1', ['0090000019511', 'EN1000']],
    ['ENAGT1', ['0090000019512', 'EN2000']],
    ['ENUNK1', ['0090000019513', null]],
  ]).get(reference);
  if (ensTicket) {
    const [number, customer] = ensTicket;
    const baseline = fakeBooking('SBR123');
    return {
      ...baseline,
      bookingId: reference,
      agencyCustomerNumber: customer,
      travelers: baseline.travelers.slice(0, 1),
      flightTickets: [document(number, 1)],
      accountingItems: [{ formOfPaymentType: 'Cash', text: 'EXCLUDE_ACCOUNTING_TEXT' }],
    };
  }
  const manual = reference === 'MANUAL' || reference === 'ADJUST';
  const unticketed = reference === 'NOTKT1';
  const requestId = reference === 'ADJUST' ? 'MANUAL' : reference;
  const first = manual ? '0090000019001' : '0090000019011';
  const quantity = manual
    ? [document(first, 1)]
    : [
        document(first, 1),
        document('0090000019012', 2),
        document('0090000019013', 2, {
          payment: { total: '65.40', currencyCode: 'MYR' },
        }),
      ];
  if (reference === 'ADJUST')
    quantity[0] = document(first, 1, { ticketStatusName: 'Refunded/Exchanged' });
  if (reference === 'NOAMT1')
    quantity[0] = document(first, 1, {
      isBundledTicket: true,
      payment: { total: '0.0', currencyCode: 'MYR' },
    });
  return {
    bookingId: requestId,
    isTicketed: !unticketed,
    agencyCustomerNumber: reference === 'MAPDK1' ? 'MATCH1' : 'SYN1234',
    creationDetails: { userWorkPcc: 'T9ST', creationUserSine: 'SYNTHETIC_SIGN_IN' },
    travelers: [
      {
        givenName: 'Synthetic',
        surname: 'One',
        passengerCode: 'ADT',
        nameAssociationId: '1',
        identityDocuments: [{ number: 'EXCLUDE_PASSPORT_MARKER' }],
      },
      {
        givenName: 'Synthetic',
        surname: 'Two',
        passengerCode: 'CNN',
        nameAssociationId: '2',
        ...(!manual &&
          !unticketed && {
            ancillaries: [{ electronicMiscellaneousDocumentNumber: '0090000019013' }],
          }),
      },
    ],
    flights: [
      {
        itemId: '1',
        fromAirportCode: 'KUL',
        toAirportCode: 'BKI',
        departureDate: '2026-01-28',
        arrivalDate: '2026-01-28',
        departureTime: '07:00',
        arrivalTime: '09:30',
        airlineCode: 'MH',
        flightNumber: 2600,
        sourceType: 'ATPCO',
      },
    ],
    flightTickets: unticketed ? [] : quantity,
    contactInfo: { email: 'excluded-contact@example.invalid' },
    payments: { formsOfPayment: [{ cardNumber: 'EXCLUDE_CARD_MARKER' }] },
    ...(reference === 'PART99' && {
      errors: [{ code: 'DOWNLINE_INCOMPLETE', message: 'EXCLUDE_FAULT_DETAIL' }],
    }),
  };
}

export function startSabreFixture(companyId) {
  const original = globalThis.fetch;
  const endpoint = 'https://api.platform.sabre.com';
  let tokens = 0;
  const expired = new Set();
  globalThis.fetch = (target, init) => {
    const url = new URL(target instanceof Request ? target.url : target);
    if (!url.hostname.endsWith('.sabre.com')) return original(target, init);
    if (url.origin !== endpoint || init?.redirect !== 'error')
      return Promise.resolve(Response.json({ error: 'FIXTURE_WRONG_ENDPOINT' }, { status: 403 }));
    const headers = new Headers(init.headers);
    if (
      url.pathname === '/v2/auth/token' &&
      init.method === 'POST' &&
      headers.get('authorization')?.startsWith('Basic ') &&
      String(init.body) === 'grant_type=client_credentials'
    ) {
      tokens += 1;
      return Promise.resolve(
        Response.json({
          access_token: 'synthetic-sabre-token-' + String(tokens),
          token_type: 'bearer',
          expires_in: 600,
        }),
      );
    }
    if (
      url.pathname !== '/v1/trip/orders/getBooking' ||
      init.method !== 'POST' ||
      !headers.get('authorization')?.startsWith('Bearer synthetic-sabre-token-')
    )
      return Promise.resolve(
        Response.json({ error: 'FIXTURE_UNEXPECTED_OPERATION' }, { status: 403 }),
      );
    const body = JSON.parse(String(init.body));
    if (Object.keys(body).length !== 1 || typeof body.confirmationId !== 'string')
      return Promise.resolve(
        Response.json({ error: 'FIXTURE_UNEXPECTED_OPTIONS' }, { status: 403 }),
      );
    const reference = body.confirmationId;
    if (reference === 'DENIED')
      return Promise.resolve(
        Response.json(
          { errors: [{ code: 'ACCESS_DENIED', message: 'EXCLUDE_FAULT_DETAIL' }] },
          { status: 403 },
        ),
      );
    if (reference === 'EXPIR1' && !expired.has(reference)) {
      expired.add(reference);
      return Promise.resolve(
        Response.json(
          { error: 'invalid_token' },
          { status: 401, headers: { 'www-authenticate': 'Bearer error="invalid_token"' } },
        ),
      );
    }
    return Promise.resolve(Response.json(fakeBooking(reference)));
  };
  return {
    // Fictional production-shaped profile exercises accounting while every Sabre call is intercepted.
    SABRE_ENABLED: 'true',
    SABRE_CONNECTION_ID: '01937000-0000-7000-8005-000000000099',
    SABRE_COMPANY_ID: companyId,
    SABRE_ENVIRONMENT: 'PROD',
    SABRE_AUTH_PCC: 'T9ST',
    SABRE_ALLOWED_TARGET_PCCS_JSON: '["T9ST"]',
    SABRE_EPR: '000001',
    SABRE_API_PASSWORD: 'local-test-fixture&only+=',
    SABRE_REST_AUTH_MODE: 'OAUTH_V2_EPR',
    SABRE_REST_DOMAIN: 'AA',
    SABRE_MATCH_DK_TO_PARTY_CODE: 'true',
  };
}
