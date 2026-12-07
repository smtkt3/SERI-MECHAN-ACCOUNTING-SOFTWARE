# Sabre ticket imports

## Local workflow

Open **Ticketing → Sabre Imports** or choose **Import from Sabre** on **New Receipt**. Fetch a Sabre PNR or order reference and inspect the issued documents. A fetch records an immutable observation with its environment, access PCC, reference, retrieval time, mapping version and diagnostic ID. A refresh records a new observation. The receipt editor takes its ticket identities from the observation and requires staff to confirm the billed customer, supplier, source and route and enter the accounting amounts.

Enable `SABRE_MATCH_DK_TO_PARTY_CODE=true` only for a company whose approved DK numbers are its existing Master Entry agent or direct-customer codes. The rule suggests a billed customer only when exactly one active party in the company matches the supplied DK. Missing or ambiguous DK values leave the selection empty. Staff confirm the suggestion or select a customer explicitly. The source DK, rule version and final party and master selections are stored with the original claims.

Use **Link Existing Sale** when the complete ticket group and booking reference match a saved manual sale. Unticketed bookings, incomplete responses, foreign currencies, unsupported content and later adjustment observations are retained for review.

An optional PCC notification subscription can initiate the same ticket verification from Sabre. It presents confirmed tickets in the Receipt review list and resolves configured Master Entry customer codes. [Sabre ENS setup](./sabre-ens.md)

**Developer Hub** is the last sidebar link for staff who can prepare sales and see costs. It shows a redacted view of the upstream business response using the provider's field names. Auth responses, credentials, payment instruments, identity documents, contact data, raw error text and unrecognised fields are removed or masked before persistence. The SHA-256 digest represents the original provider response bytes.

## Setup and coverage

Load the backend settings through the deployment secret provider using the [blank Sabre settings](../../.env.example). The current process accepts one connection UUID and one legal company UUID. A branch binding requires an active membership in the configured branch as well as company ticketing access. The transport operates in the authenticated login PCC using the public standard gateway. Set the allowlist to include that PCC. Other access PCCs need a documented provider operation and independent scope verification.

For CERT, confirm the login PCC/iPCC, assigned API EPR and enabled REST authentication profile. REST v2 uses the documented AA EPR identity. REST v3 requires a separate application Client ID and Client Secret. Load the CERT API password through the backend secret provider. The printer identifier stays outside authentication. Give every rotation a new **SABRE_CREDENTIAL_VERSION** and restart the connection process. Obtain an already-issued CERT booking reference for a read-only service check. Production needs separate credentials, legal ownership binding and service entitlements.

| Capability                                                       | Current coverage                                                                                                                                                                              |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| REST v2 and v3 authentication                                    | Both modes have local contract tests. OAuth v3 returned HTTP 200 in CERT using the provisioned Flyseri application/EPR profile.                                                               |
| REST getBooking v1                                               | Known booking references. Sends only the confirmation ID and captures document evidence supplied by the response.                                                                             |
| Failed and partial reads                                         | Captures error classification, the redacted body when available, and retrieval time.                                                                                                          |
| SOAP SessionCreate, GetReservation, ticket coupon and EMD detail | Configuration validates the declared profile fields. Account-enabled versions, request schemas, session constraints and service access require confirmation before enabling these operations. |
| Direct document-number retrieval                                 | Needs the enabled agency document contract. EMD and ticket observations included in the supported booking response remain separate.                                                           |
| Automatic PCC discovery                                          | Unverified. Requires the enabled agency report contract, date and transaction-type semantics, paging and reconciliation against an independent daily report.                                  |
| Live Sabre CERT                                                  | OAuth v3 and getBooking v1 returned HTTP 200 for one already-issued booking. The adapter verified one issued ticket, its passenger association, currency, amount and issuing PCC.             |
| Live Sabre production                                            | Requires an approved production connection, secure credentials and a previously issued test reference.                                                                                        |

The current accounting import requires confirmed original ATPCO ticket evidence. Issuing PCC must match the configured PCC and currency must match the legal company base currency. Ownership exceptions, NDC, mixed content, exchanges, refunds and voids remain in review. CERT permits preview and service verification. Financial draft creation and linking require a production connection and the existing sales and cost grants.

## Booking v1 field mapping

| Provider path                                                                                                                                                                                       | Interpretation                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| bookingId, isTicketed                                                                                                                                                                               | Booking reference and booking-level ticket indication. Each sale line needs separate issued-document evidence.                                                                                    |
| creationDetails.userWorkPcc                                                                                                                                                                         | PCC evidence from booking creation details. It remains separate from access PCC and document issuing PCC.                                                                                         |
| agencyCustomerNumber                                                                                                                                                                                | The documented DK reference. An optional exact match against one active Master Entry party produces a customer suggestion.                                                                        |
| travelers[].givenName, surname, passengerCode, nameAssociationId                                                                                                                                    | Passenger name, category and provider name association.                                                                                                                                           |
| flights[].itemId, fromAirportCode, toAirportCode, departureDate, departureTime, arrivalDate, arrivalTime, airlineCode, operatingAirlineCode, flightNumber, bookingClass, confirmationId, sourceType | Itinerary and carrier locator. Preserve civil dates and times. Travel date and ERP accounting date are separate inputs.                                                                           |
| flightTickets[].number, ticketStatusName, date, airlineCode, ticketingPcc, agencyIataNumber, travelerIndex                                                                                          | Full string document number, status, issue date, carrier and issuing PCC. The wire's one-based traveler index is converted to a zero-based association after bounds checking.                     |
| flightTickets[].payment.currencyCode, subtotal, taxes, total, and flightTickets[].isBundledTicket                                                                                                   | Exact issued-document amounts. Bundled and unavailable amounts remain unresolved. Staff enter supplier cost and selling price separately.                                                         |
| flightTickets[].commission.commissionAmount, currencyCode                                                                                                                                           | Commission and its own source currency. It has no automatic accounting effect.                                                                                                                    |
| flightTickets[].allCoupons or flightCoupons, with itemId and couponStatus                                                                                                                           | Preserve status and join the segment through its flight item ID. Adjustment posting requires independent financial evidence.                                                                      |
| travelers[].ancillaries[].electronicMiscellaneousDocumentNumber                                                                                                                                     | Identifies the EMD and its passenger. Amounts come from a matching document in flightTickets when available. An unmatched ancillary reference remains unresolved and separate from ticket totals. |

The wire contract is based on the [official Booking Management collection](https://github.com/SabreOSS/postman-collections/tree/master/Booking-Management), [Sabre REST token credentials](https://developer.sabre.com/guide/rest-apis-token-credentials/rest-apis-token-credentials) and [Sabre token creation](https://developer.sabre.com/guide/get-token/get-token). Supplementary retrieval requires the enabled [agency document contract](https://developer.sabre.com/rest-api/get-travel-agency-document-api/1.0/_attachments/spec.yml) or the applicable SOAP contract.

## Reconciliation and recovery

The company-scoped gateway records immutable observations and original-issuance claims. It resolves an existing claim first and compares the complete ticket group with manual drafts, submitted and approved sales and posted sales. Verified linking requires the ticket group, document prefixes and booking reference to agree. Claim evidence includes issue date, issuing PCC and the operator's company mapping selections.

Draft creation and linking take the same transaction lock as manual ticket writes. The gateway calls the existing ticketing draft command and commits its provenance in the same transaction. A revision guard keeps claimed ticket identities attached to the sale and rejects later competing manual revisions. Refreshes preserve the saved financial revision. Use the existing operation lookup after an uncertain create response and replay the same request only when eligible. Posted sales and independent Receipt Vouchers supply the current dashboard balances.

## Local verification commands

```powershell
pnpm --filter '@erp/api...' build
pnpm --filter @erp/web build
pnpm --filter @erp/api test sabre-client
pnpm test:architecture
$env:ERP_DEMO_PORT = '3425'
pnpm --filter @erp/web test:e2e workspace.ticketing.spec.ts
Remove-Item Env:ERP_DEMO_PORT
$env:ERP_SABRE_FIXTURE = '1'
pnpm --filter @erp/web demo
```

The standard isolated workspace has Sabre disabled. The explicit fixture intercepts all Sabre HTTP calls and supplies synthetic booking and document responses. Use fixture references **SBR123** or **NOTKT1**. Its production-shaped profile exercises accounting safeguards in disposable PostgreSQL.

The final migration replayed on a fresh local PostgreSQL instance and applied to an isolated restore containing five ticket documents and revisions, six journals and three receipt allocations. The upgrade preserved all four data fingerprints and Prisma reported zero drift. The authorised live CERT check used the existing profile from the workspace on port 8443 and performed token creation and booking retrieval. It created no Sabre bookings, tickets or ERP accounting records.
