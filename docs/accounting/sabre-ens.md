# Sabre PCC notifications

The Sabre ENS PNR-change subscription covers the configured owning PCC. The ERP accepts a notification from that subscription, verifies the issued document through Sabre getBooking, and displays it under **Ticketing → Receipt → New Sabre sales to review**. The source channel can be the Sabre terminal or an application working with bookings in that PCC. Confirm coverage by testing a normal issuance from each channel and comparing the results with the agency report. Some connected applications may issue under a different owning or issuing PCC.

The hosted ERP can receive ENS without the office desktop. Use the existing desktop feed as a comparison during a pilot. Verify that the same customer code is present on the Sabre PNR as a DK or in another confirmed customer-reference field exposed by an enabled read API. The desktop feed can contain local data absent from the API. [Read-only IUR inspection](./sabre-iur.md)

The callback acknowledges each delivery after it is durably queued. The independent worker checks the internal queue approximately every 2.5 seconds when idle and makes a Sabre request only for a due notification. The Receipt page refreshes the review queue while open. Repeated notifications and repeated evidence for the same issued ticket group produce one review item. Unticketed bookings stay out of the Receipt list. Developer Hub shows the last delivery time and processing counts.

## Customer mapping

Use Sabre `agencyCustomerNumber` as the agency customer reference. An active Master Entry code must resolve to exactly one direct customer or agent in the legal company. Enable `SABRE_MATCH_DK_TO_PARTY_CODE=true` when Master Entry uses the exact Sabre DK value as the code. Use `SABRE_ENS_PARTY_CODE_MAP` for exact aliases when the codes differ. The JSON maps the Sabre reference to the Master Entry code as a string, preserving leading zeroes. The customer category comes from Master Entry and the matched party is preselected in New Receipt. Missing or ambiguous matches stay in review.

The authorised live CERT booking returned one issued ticket and one accounting item with `formOfPaymentType: Cash`, without `agencyCustomerNumber`. Cash is Sabre's recorded form of payment for that accounting item. It does not identify the billed customer or agent or establish that the ERP received funds. Developer Hub permits the documented payment-type value in the redacted response and excludes free-text accounting lines and card data. Staff review pricing and settlement before saving the receipt and use the separate collection workflow for a verified payment.

## Enable an existing subscription

1. Check **My Agency Orders** in Sabre Central for **Event Notification Services**. For an agency running its own receiver, the product is **ENS Full**. Check the monitored owning PCC, monitoring API IPCC and CERT availability. An ordering user with a completed Sabre APIs order can request ENS through Marketplace. It is a paid add-on. In PCC Configuration, choose **PNR Change** for creation and updates, with individual delivery to the receiver. [Sabre product listing](https://central.sabre.com/marketplace/samProductDetails?sku=ens) · [Agency ordering guide, section 3](https://static.marketplace.sabre.com/documents/QuickReferenceGuide-SabreAPIsandENSorderingforAgents.pdf)
2. Use a dedicated Supabase Auth identity with company-scoped `travel.ticketing.read` and `travel.ticketing.draft`. Pin its verified subject, subscriber PCC and subscription UUID through `SABRE_ENS_ACTOR_SUBJECT`, `SABRE_ENS_SUBSCRIBER_PCC` and `SABRE_ENS_SUBSCRIPTION_ID` on the API. Configure the existing `SABRE_*` connection for the same environment, legal company and owning PCC.
3. Load `SABRE_ENS_RELAY` as server-only JSON on the web receiver and worker. The fields are `apiOrigin`, `authOrigin`, `publishableKey`, `email`, `password`, `tenantId` and `companyId`. Use the dedicated relay identity and fixed HTTPS origins. Run the worker in its existing active mode.
4. Generate a random 32-byte hexadecimal `SABRE_ENS_CALLBACK_TOKEN` and place it in the hosted web process secret store. Register `https://<workspace>/api/sabre/ens/<token>` as Event Sync on port 443. Keep the callback token out of access logs, traces and analytics. Configure TLS termination and rate limits for the callback. The ERP intake still requires the verified Supabase relay identity, subscription UUID and PCC.
5. Validate the HTTPS callback in CERT, then measure one real issuance per intended sales channel. Record the delivery-to-verification timing and reconciliation coverage before relying on production. CERT observations can be previewed. Receipt draft actions require the existing production connection and accounting permissions.

### First hosted pilot

Sabre delivers pilot notifications directly to the hosted ERP. The web receiver needs a stable public HTTPS address on port 443. Run the web receiver, private API and active worker on an always-on host, with Redis for the worker and the pilot's Supabase database and Auth. The repository has Dockerfiles for all three applications. The [staging proposal](../architecture/phase-07a-application-staging-proposal.md) describes the single web replica and private TLS connection to the API. This pilot also needs the worker and local migration history through Migration 20. Confirm the hosting account and budget before provisioning. Apply the repository's backup and isolated restore procedure before upgrading an existing hosted database.

For each issuing channel, reconcile a direct-customer ticket and an agent ticket with the agency's sales report. Record the issuance time, arrival in Developer Hub, appearance in Receipt, and the billed party selected from Master Entry. Check that a missing customer code goes to review, a repeated delivery produces one review item, and an unticketed PNR stays out of Receipt. Reconcile any EMDs, reissues, voids and refunds that the old application handles separately before retiring that feed. This workflow currently verifies original ticket sales.

## Local verification

```powershell
pnpm exec turbo run build --filter=@erp/api... --filter=@erp/worker... --filter=@erp/web...
$env:ERP_TEST_SABRE_ENS = '1'
$env:ERP_DEMO_PORT = '3437'
pnpm --filter @erp/web test:e2e workspace.ticketing.spec.ts --grep 'Sabre PCC notification'
```

The focused Playwright test passed on 30 November 2026 against the production application build, disposable PostgreSQL, synthetic Auth and simulated Sabre. It exercised the SOAP callback, worker, duplicate suppression, direct and agent customer matching, unknown-customer review and preselection in New Receipt. A separate local timing run showed the first verified review row about 5.5 seconds after submission. Live delivery time and channel coverage still require a Sabre pilot.
