# Register of Risks, Assumptions, Open Questions & Policy Gates

> **Governance Rule:** Unresolved accounting policies, statutory interpretations, and external integration entitlements MUST NOT be invented or hardcoded by engineers or AI sessions. Provider-neutral database infrastructure (Phase 02) is **NOT** blocked by accounting/tax policies that only affect later posting, payroll, or production activation phases.

---

## 1. Assumptions Register

| ID         | Assumption                                                                                                                                         | Impact if False                                                                                           | Verification Owner        | Target Gate              |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------ |
| **ASM-01** | Seri Mechan Travel Sdn. Bhd. is a Malaysian `Sdn. Bhd.` with `MYR` initial base currency and `Asia/Kuala_Lumpur` operational timezone.             | Base currency/timezone defaults adjusted before Phase 04/06 opening balances.                             | Finance Director          | Phase 04                 |
| **ASM-02** | Initial production deployment serves Seri Mechan Travel (single tenant, 1–few legal companies), scaling later to multi-tenant SaaS.                | Multi-tenant SaaS schema is built from Day 1; commercial billing stays in Phase 13 unless pulled forward. | Product Owner / Directors | Phase 03                 |
| **ASM-03** | Isolated Dev, Staging, and Production Supabase projects (Singapore `ap-southeast-1` with PITR on Production) will be provisioned ahead of Staging. | Free tier lacks PITR/compute capacity for production RPO/RTO targets.                                     | DevOps / Engineering Lead | Pre-Staging              |
| **ASM-04** | Docker Desktop (or CI Linux PostgreSQL) is operational for local real-PostgreSQL RLS, migration replay, and Linux container builds.                | Verified operational in Phase 01C / Phase 02 (Docker `29.9.3`, PostgreSQL 17, Redis 7).                   | Engineering Lead          | **Verified (Ph 01C–02)** |
| **ASM-05** | Phase 01/01B operates cleanly without paid Redis or remote Supabase connectivity; BullMQ processors activate in Phase 05+/08+.                     | None for Phase 01B; managed Redis required before active worker deployment.                               | Engineering Lead          | Phase 05+                |

---

## 2. Open Questions Register

| ID        | Open Question                                                                                                                                              | Area                    | Owner                                      | Needed By              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------ | ---------------------- |
| **OQ-01** | Does Seri Mechan Travel Sdn. Bhd. qualify for and elect **MPERS** or **MFRS**?                                                                             | Accounting              | External Accountant / Financial Controller | Phase 04–05            |
| **OQ-02** | What is Seri Mechan Travel's financial year-end date and planned cutover date from legacy software?                                                        | Accounting / Migration  | Financial Controller                       | Phase 04 / Pre-Cutover |
| **OQ-03** | Which travel products (IATA flights, LCC/direct, hotels, tour packages, visas, transport) are **Agent (net)** vs **Principal (gross)**?                    | Revenue & e-Invoice     | Financial Controller & Tax Adviser         | Phase 05 / Phase 08    |
| **OQ-04** | What exact rounding method (`ROUND_HALF_UP` vs `ROUND_HALF_EVEN`) is approved for MYR and foreign-currency journal lines?                                  | Financial Math          | Financial Controller                       | Phase 05               |
| **OQ-05** | Which legacy accounting system is currently used and what historical depth must be migrated vs archived read-only?                                         | Migration               | Finance Team                               | Pre-Production         |
| **OQ-06** | What are the exact maker-checker monetary approval thresholds (journals, payments, credit overrides, refunds, disposals)?                                  | Internal Controls       | Directors / Finance Controller             | Phase 03–06            |
| **OQ-07** | Does the company operate foreign-currency bank accounts, foreign-currency B2B wallets, or foreign subsidiaries?                                            | Multi-Currency          | Financial Controller                       | Phase 04               |
| **OQ-08** | What is the company's LHDN e-Invoice mandatory wave, SST registration status, and HRD Corp headcount applicability?                                        | Malaysian Tax & Payroll | Licensed Tax Agent / HR Lead               | Phase 11–12            |
| **OQ-09** | What are the confirmed Sabre PCC, IATA/BSPlink accreditation, direct airline, Malaysian bank, and payment gateway entitlements?                            | Integrations            | Operations & IT                            | Phase 08–10            |
| **OQ-10** | Should container/CI Node.js runtime advance from verified `v24.18.0` (Maintenance LTS, EOL Apr 2028) to `v26.x` (Active LTS, EOL Apr 2029) before Staging? | Platform / DevOps       | Principal Architect                        | Pre-Staging            |

---

## 3. Technical Risks Register

| ID          | Risk                                                                                        | Likelihood | Impact   | Mitigation Strategy                                                                                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------- | ---------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **RISK-01** | **Cross-Tenant Data Leakage** via missing `WHERE tenant_id` or pooled connection bleed.     | Medium     | Critical | `AsyncLocalStorage` + transaction-scoped `SET LOCAL` (`withTenantTransaction` / `executeUnifiedPrismaTenantTransaction`) + PostgreSQL `FORCE ROW LEVEL SECURITY` + `NOBYPASSRLS` role + real-PG isolation tests.       |
| **RISK-02** | **Floating-Point Precision Drift** if JS `number` is used for money/rates.                  | Medium     | Critical | `@erp/financial-math` (`Decimal.js`), canonical decimal-string schemas in `@erp/contracts` (no `-0` or scientific notation), PostgreSQL `NUMERIC(p,s)`, strict review & unit invariants.                               |
| **RISK-03** | **Double Liability Recognition** between GDS/OTA ticket import and IATA BSP billing import. | High       | High     | Independent ticket lifecycle keys + BSP 3-way match reconciles against already-recognised BSP payable.                                                                                                                 |
| **RISK-04** | **Race Conditions on Wallet, Credit Limit, or Period Close.**                               | Medium     | Critical | PostgreSQL ACID TX + `SELECT ... FOR UPDATE` + unique idempotency keys + real-PG concurrency tests (Phase 05–08).                                                                                                      |
| **RISK-05** | **Uncertain Database `COMMIT` Outcome** on mid-commit network drop.                         | Low        | Critical | `UncertainTransactionCommitError` (`commitUncertain: true`) in `@erp/database`; callers prohibited from blind auto-retry without idempotency lookup in PostgreSQL.                                                     |
| **RISK-06** | **Node.js Event-Loop Blocking** during BSP imports, reconciliations, or PDF/Excel exports.  | High       | High     | Offload to `apps/worker` (BullMQ) + Node.js Worker Threads; event-loop delay monitor foundation in `@erp/observability`.                                                                                               |
| **RISK-07** | **Supavisor Pool / Idle Reset Crashes.**                                                    | Medium     | High     | Dual URLs (`:6543` runtime vs `:5432` migrations), mandatory `pool.on('error')`, bounded statement/query timeouts, `client.release(true)` on broken sockets.                                                           |
| **RISK-08** | **Hosted Supabase Provisioning & Remote Migration Pending Authorisation.**                  | Low        | Medium   | Local PostgreSQL 17 3-role migrations, RLS, and restore verified in Phase 02; hosted `travel-accounting-erp-dev` runbook prepared in `docs/database/supabase-provisioning-runbook.md` awaiting explicit authorisation. |
| **RISK-09** | **Unauthorised Exposure via Supabase PostgREST Data API.**                                  | Medium     | Critical | All 12 ERP schemas sit outside `public`, excluded from PostgREST exposed schemas, with zero grants to `anon`/`authenticated`.                                                                                          |
| **RISK-10** | **PDPA / Companies Act s245 Evidence Gaps.**                                                | Medium     | High     | Private Supabase Storage + SHA-256 checksums + 7-year retention/legal holds + Pino redaction covering TIN, EPF, SOCSO, EIS, PCB, NRIC, passport, bank, salary, and `req.body`.                                         |

---

## 4. Accounting & Statutory Policy Decision Register (Classified by Gate — Section 14)

> **Important:** Provider-neutral database infrastructure work (Phase 02) is designed to remain flexible and configurable so it is **not** needlessly blocked by posting or statutory decisions that only take effect in Phases 04–12 or production activation.

### Gate A — Required Before Database Design (Phase 02)

_Only structural/schema-level confirmations; business-rule values remain configurable in tables:_

| ID          | Decision Area                                | What Must Be Confirmed for Phase 02                                                                                                                                                                                                   | Status                                            |
| ----------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **POL-00A** | 12 Logical Schemas & Multi-Company Isolation | Approved 12 logical schemas (`platform`..`config`), multi-company hierarchy, and composite tenant-aware FK structure.                                                                                                                 | **Approved (Phase 01B)**                          |
| **POL-00B** | Base Precision Column Scales                 | Confirm PostgreSQL column precision ceilings (`NUMERIC(20,4)` money, `NUMERIC(20,6)` unit prices, `NUMERIC(20,10)` FX rates, `NUMERIC(10,6)` tax/rates, `NUMERIC(18,6)` quantities) are sufficient across all anticipated currencies. | **Proposed — Confirm before Phase 02 DDL freeze** |

### Gate B — Required Before Financial Config & Accounting Engine Implementation (Phases 04–05)

| ID         | Policy Area                           | Decision Required from Qualified Malaysian Accountant                                                                                                                                  | Blocking Phase      |
| ---------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| **POL-01** | MPERS vs MFRS Framework               | Formal framework election for Seri Mechan Travel Sdn. Bhd. and framework-transition rules.                                                                                             | Phase 04–05         |
| **POL-02** | Chart of Accounts & Control Accounts  | Approval of legal-entity COA numbering (`1000–8999`), statutory FS mappings, and control-account direct-posting rules.                                                                 | Phase 04            |
| **POL-04** | Monetary Rounding & FX Rate Policy    | Approved rounding rule (`ROUND_HALF_UP` vs `ROUND_HALF_EVEN`), official FX rate source (BNM vs bank settlement), and closing revaluation treatment (auto-reversing vs carrying-value). | Phase 05            |
| **POL-11** | Financial Period Reopening & Year-End | Financial year-end date (`OQ-02`), soft-lock vs hard-lock rules, and controlled post-close reopening vs next-period adjustment policy.                                                 | Phase 04–06         |
| **POL-12** | Approval Thresholds & SoD Matrix      | Monetary thresholds and dual-approval matrix for manual journals, adjustments, payments, credit overrides, refunds, and disposals (`OQ-06`).                                           | Phase 03 & Phase 06 |

### Gate C — Required Before Operational Business Module Implementation (Phases 08–12)

| ID         | Policy Area                                 | Decision Required                                                                                                                                                 | Blocking Phase |
| ---------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| **POL-03** | Principal vs Agent & Revenue Milestones     | Contract-by-contract Principal vs Agent classification and exact recognition milestones (ticketing, departure, hotel check-in, visa submission).                  | Phase 08       |
| **POL-05** | AR Impairment & Bad Debt Write-Off          | Approved impairment model (MFRS 9 ECL matrix vs MPERS incurred loss) and write-off approval workflow.                                                             | Phase 10       |
| **POL-06** | ADM / ACM Provisions & Recovery             | Policy for disputed ADM provisions, recoverable agent recharges, and prior-period ACM credits.                                                                    | Phase 09       |
| **POL-07** | Airline Commissions, Overrides & Incentives | Measurability/earned criteria for accruing volume overrides vs off-ledger contingent tracking, and clawback accounting.                                           | Phase 09       |
| **POL-08** | Leases & Rental Accounting                  | Operating lease expense (MPERS) vs Right-of-Use asset & lease liability (MFRS 16) thresholds and discount rate policy.                                            | Phase 11       |
| **POL-09** | Inventory Valuation & Travel Allotments     | Costing formula (FIFO vs Weighted Average) for physical stock; asset/prepayment classification and spoilage impairment for seat/hotel allotments.                 | Phase 11       |
| **POL-10** | Fixed Assets & Investments Measurement      | Capitalisation threshold (RM), useful lives & depreciation methods, revaluation rules, and financial instrument classification (cost/amortised cost/FVTPL/FVOCI). | Phase 11       |

### Gate D — Required Before Production Activation (Go-Live Sign-Off)

| ID          | Statutory / Operational Domain        | Authority / Validation Required Before Production Cutover                                                                                                                         | Status                       |
| ----------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| **STAT-01** | LHDN MyInvois e-Invoice & Tourism FAQ | Verify latest effective guidelines, reliefs, flight consolidation prohibition, self-billed airline commission rules, sandbox validation, and digital certificate/API credentials. | Pending Tax Adviser Sign-Off |
| **STAT-02** | Service Tax (SST) & SST-02            | Confirm SST registration, taxable vs exempt travel supplies, imported services, effective-dated rates, and SST-02 working paper sign-off.                                         | Pending Tax Adviser Sign-Off |
| **STAT-03** | Corporate Income Tax, CP204 & WHT     | Confirm CP204 schedules, non-deductible expense tags, capital allowance classes, and WHT rules for foreign airline/GDS/hotel/software payments.                                   | Pending Tax Adviser Sign-Off |
| **STAT-04** | Malaysian Statutory Payroll Tables    | Verify effective-dated KWSP (EPF), PERKESO (SOCSO & EIS), LHDN PCB/MTD, applicable HRD Corp levy, and EA/Form E/CP8D reconciliation against official calculators.                 | Pending Payroll/Tax Sign-Off |
| **STAT-05** | Companies Act 2016 s245 Retention     | Confirm >= 7-year archival compliance, legal-hold procedures, and WORM off-site backup rehearsal.                                                                                 | Pending Legal/Auditor Review |
| **STAT-06** | PDPA 2010 & 2024 Amendments           | Confirm DPO appointment requirements, 72-hour breach notification runbook, passenger data minimisation, and Supabase cross-border DPA.                                            | Pending Legal Review         |

---

## 5. External Integration Access Requirements

| ID         | Provider / System            | Mode                                         | Artefact / Access Required Before Implementation                                 | Target Phase  |
| ---------- | ---------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------- | ------------- |
| **INT-01** | Flyseri OTA                  | Signed Webhooks + Pull Recon API             | Webhook signing spec, event schema, sandbox access                               | Phase 08      |
| **INT-02** | Payment Gateways             | Signed Webhooks + Settlement CSV/API         | Confirmed provider(s), sandbox keys, payout/MDR/chargeback samples               | Phase 08 / 10 |
| **INT-03** | Malaysian Company Banks      | Read-Only CSV/MT940/CAMT.053                 | Confirmed banks, anonymised statement samples, payment batch specs               | Phase 10      |
| **INT-04** | Sabre GDS                    | Contracted Back-Office Feed (IUR/API)        | Sabre PCC, data rights, issued/void/reissue/refund samples                       | Phase 08–09   |
| **INT-05** | IATA BSP / BSPlink           | Authorised File Import (HOT/Billing/ADM-ACM) | Agency IATA code, BSPlink billing & remittance calendar exports (no assumed API) | Phase 09      |
| **INT-06** | Direct Airlines              | Statement CSV / Approved Partner API         | Carrier list, credit/deposit agreements, monthly statements                      | Phase 09      |
| **INT-07** | LHDN MyInvois                | Official REST API (Sandbox First)            | Taxpayer TIN, MyInvois sandbox client credentials & certificate                  | Phase 12      |
| **INT-08** | OCR & Read-Only AI Providers | Scoped API (Redacted)                        | Vendor selection, PDPA cross-border DPA, zero-training contract                  | Phase 11 / 13 |
