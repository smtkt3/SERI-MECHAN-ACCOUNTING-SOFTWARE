# Phase 01 / 01B / 01C — Implementation Plan, Toolchain Record & Approved Roadmap

> **Project:** Enterprise Travel Accounting ERP (Seri Mechan Travel Sdn. Bhd. -> Multi-Tenant SaaS Platform)
> **Current Stage:** Phase 01C — Final Infrastructure Verification & Foundation Approval
> **Date:** 28 November 2026
> **Primary Business Reference:** _Enterprise Travel Accounting ERP — Master Blueprint V2_ (73 pages, 28 November 2026, Management Approval Draft)

---

## 1. Executive Scope & Objective

Phases 01, 01A, and 01B establish, independently verify, and harden the production-grade multi-tenant backend foundation, permanent governance, 12-schema PostgreSQL namespace plan, transaction safety primitives, security controls, worker lifecycle, and testing/CI infrastructure **before** implementing database tables, authentication flows, accounting engines, or frontend screens.

---

## 2. Stage A — Verified Host Toolchain & Dependency Decisions

| Tool / Component          | Verified Version                   | Status               | Notes                                                                                                                                                                                                                   |
| ------------------------- | ---------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operating System          | Windows                            | Verified             | Workspace: `c:\Users\smtkt\Desktop\Seri Mechan Accounting`                                                                                                                                                              |
| Git                       | `2.54.0.windows.1`                 | Verified             | Initialised on `main`; commits held pending user authorisation                                                                                                                                                          |
| Node.js                   | `v24.18.0`                         | Verified LTS         | Node 24 (Krypton) Maintenance LTS through 2028-04-30; Node 26 (Lithium) Active LTS through 2029-04-30. `.nvmrc` / `.node-version` = `24.18.0`, `engines.node` = `>=24.18.0 <27`.                                        |
| pnpm                      | `12.21.0`                          | Verified             | `packageManager: "pnpm@12.21.0"`, supply-chain allowlist enforced (`@scarf/scarf` blocked).                                                                                                                             |
| TypeScript                | `6.0.3`                            | Verified             | Strict mode; `7.0.2` intentionally deferred (`@nestjs/swagger` & `typescript-eslint` peer constraint `<6.1.0`).                                                                                                         |
| Prisma                    | `7.10.1`                           | Verified             | GA `multiSchema` + `@prisma/adapter-pg`; `8.0.0-rc.36` rejected as RC.                                                                                                                                                  |
| Docker / PostgreSQL Local | Docker `29.9.3` / Compose `v5.7.1` | Verified (Phase 01C) | Linux container runtime (`x86_64`, 12 CPUs, ~5.67 GiB RAM, 185.9 GB free). Verified live `postgres:17-alpine`, `redis:7-alpine`, Testcontainers integration tests, and Linux Alpine API/Worker production image builds. |

---

## 3. Master Blueprint V2 Conflict Reconciliation

1. **Technology Stack Override:** Blueprint V2 technical chapters (pp. 34, 58, 64, 71) referenced C# / ASP.NET Core / EF Core / AWS RDS / S3 / SQS (and earlier conceptual discussions referenced Neon). All such technical proposals are **formally superseded** by **Node.js LTS, TypeScript strict, NestJS 12 + Fastify 5, Supabase PostgreSQL (12 logical schemas), Prisma 7 + Native SQL, Decimal.js, Supabase Auth & Storage, Redis + BullMQ, Railway/equivalent, and Cloudflare**.
2. **Phased Delivery Alignment (Corrected per Phase 01B Section 15):** Blueprint V2's broad "Phase 1 — foundation" (p. 65) is decomposed into controlled, verifiable architecture gates so Phase 02 never attempts to build database architecture, authentication, COA, and the double-entry engine simultaneously.

---

## 4. Approved Multi-Phase Roadmap (Authoritative Sequence)

| Phase         | Scope                                                      | Primary Gate / Exit Criteria                                                                                                                                                                                                          |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 01**  | Enterprise Architecture & Backend Foundation               | Monorepo, NestJS+Fastify API, Worker, Contracts, Observability, 24 ADRs, Governance                                                                                                                                                   |
| **Phase 01A** | Independent Architecture Verification & Quality Gate       | Independent audit, adversarial probes, risk-classified remediation findings                                                                                                                                                           |
| **Phase 01B** | Remediation & Final Foundation Verification                | All HIGH/MEDIUM/LOW remediations, 12-schema Prisma config, AST architecture tests, hardened Docker/SQL/TX/security                                                                                                                    |
| **Phase 01C** | Final Infrastructure Verification & Foundation Approval    | Live Docker Linux image builds (`HIGH-02`), live `init-roles.sql` & privilege checks (`HIGH-01`), real PostgreSQL 17 RLS & unified Prisma+SQL integration tests (`HIGH-07`), live API/Worker container & local Redis verification     |
| **Phase 02**  | **Supabase PostgreSQL Database Architecture**              | 12 logical schemas migration, base entity/RLS architecture, `erp_app_runtime` vs `erp_migrator` least-privilege grants, real-PostgreSQL RLS isolation tests                                                                           |
| **Phase 03**  | **Authentication, Tenants, Companies & Permissions**       | Supabase Auth JWKS (`jose`) guard, Tenant/Company/Branch/Department modules, RBAC/SoD policy engine (`packages/permissions`), Private Storage signed URLs                                                                             |
| **Phase 04**  | **Financial Configuration & Chart of Accounts**            | Financial years, accounting periods (soft/hard lock), currencies & historical FX rates, document numbering sequences, Chart of Accounts, versioned posting rules                                                                      |
| **Phase 05**  | **Central Double-Entry Accounting Engine**                 | `@erp/financial-math` (`Decimal.js`), `@erp/accounting-engine` single posting gateway, atomic balance/period-lock/idempotency/outbox commits, posted immutability triggers                                                            |
| **Phase 06**  | **General Ledger & Journal Management**                    | Manual/recurring/reversal/adjustment journals, opening balances, native-SQL General Ledger, Trial Balance, Adjusted TB, FX revaluation runs, append-only audit trail UI/API                                                           |
| **Phase 07**  | **Enterprise Frontend Design System**                      | `apps/web` Next.js App Router (Feature-Sliced Architecture: `app`, `widgets`, `features`, `entities`, `shared`), `packages/ui`, design tokens, high-density virtualised grids, Transaction Passport drawer, keyboard-first accounting |
| **Phase 08**  | **Travel Sales & Customer Operations**                     | B2B agent onboarding/wallet/credit governance, B2C/Flyseri OTA ingestion, walk-in/cashier shifts, ticket lifecycle (issue/void/reissue/refund/chargeback), hotels/visas/tours                                                         |
| **Phase 09**  | **IATA BSP & Direct Airline Finance**                      | BSPlink file import & 3-way match, BSP remittance schedules & bank guarantees, ADM/ACM disputes, direct airline deposits/settlements, airline commissions & overrides                                                                 |
| **Phase 10**  | **Treasury, AR/AP & Reconciliation**                       | AR/AP subledgers, payment vouchers/batches (dual control), multi-currency banking, gateway clearing, automated 1:1/1:N/N:1 reconciliation engine                                                                                      |
| **Phase 11**  | **Operations ERP, Payroll & Capital**                      | Procurement (PR/PO/GRN), operating expenses & claims, rental/leases, Malaysian Payroll & statutory remittances (EPF/SOCSO/EIS/PCB/HRD Corp), inventory & travel allotments, fixed assets, investments, loans & director accounts      |
| **Phase 12**  | **Malaysian Tax Compliance, Audit Centre & Consolidation** | LHDN MyInvois lifecycle (sandbox-validated), SST-02, corporate tax/CP204/WHT, month/year-end close centre, scoped External Auditor Workspace, Year-End Audit Pack (Folders A–G), multi-company consolidation                          |
| **Phase 13**  | **Financial Intelligence & SaaS Commercialisation**        | Budgets vs actual, cash flow forecasting & stress tests, profitability/leakage radar, read-only cited AI, SaaS tenant onboarding/billing, Expo Director Mobile App (`apps/mobile`), 1M–10M+ k6 benchmarks & PITR drills               |

---

## 5. Condensed 13-Phase Architecture Roadmap ↔ Granular 30-Prompt Implementation Crosswalk

To prevent roadmap ambiguity between architectural phase milestones (13 macro phases) and granular build prompts (30 sequential implementation prompts across the full ERP lifecycle), all documents adhere to the following explicit mapping:

| Architecture Phase | Granular Prompt Range    | Primary Delivery Slice Breakdown                                                                                                                                             |
| ------------------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 01–01C**   | **Prompt 01 (01/A/B/C)** | Enterprise architecture, backend foundation, independent audit, remediation, and live Docker/PostgreSQL/Redis verification (Completed)                                       |
| **Phase 02**       | **Prompt 02**            | Supabase PostgreSQL 12-schema baseline, core constraints, RLS policies, and least-privilege schema grants                                                                    |
| **Phase 03**       | **Prompts 03–04**        | P03: Supabase Auth JWKS & IAM/RBAC/SoD engine; P04: Tenants, Companies, Branches, Departments, Approvals & Private Document Storage                                          |
| **Phase 04**       | **Prompts 05–06**        | P05: Financial years, accounting periods, currencies, FX rates & sequences; P06: Chart of Accounts, control accounts & versioned posting rules                               |
| **Phase 05**       | **Prompt 07**            | Central Double-Entry Accounting Engine (`@erp/financial-math` + `@erp/accounting-engine`), atomic posting, period locks & transactional outbox                               |
| **Phase 06**       | **Prompts 08–09**        | P08: Manual/recurring/reversal/adjustment/opening journals & accruals/prepayments; P09: Native-SQL General Ledger, Trial Balance, FX revaluation & audit trail queries       |
| **Phase 07**       | **Prompts 10–11**        | P10: Next.js App Router FSD shell (`apps/web`) & `packages/ui` design system; P11: Accounting core UI (COA, journals, Transaction Passport, TB/GL)                           |
| **Phase 08**       | **Prompts 12–15**        | P12: B2B agents, KYC, wallets & credit; P13: B2C/Flyseri OTA & walk-in cashier shifts; P14: Flight ticket lifecycle/voids/exchanges; P15: Refunds, chargebacks & tours       |
| **Phase 09**       | **Prompts 16–18**        | P16: IATA BSP billing imports & 3-way match; P17: BSP remittances, bank guarantees & ADM/ACM disputes; P18: Direct airline deposits/settlements & commissions/overrides      |
| **Phase 10**       | **Prompts 19–21**        | P19: Accounts Receivable & credit impairment; P20: Accounts Payable & dual-control payment batches; P21: Multi-currency banking, gateway clearing, petty cash & recon engine |
| **Phase 11**       | **Prompts 22–25**        | P22: Procurement & operating expenses; P23: Malaysian Payroll & statutory remittances; P24: Inventory & travel allotments; P25: Fixed assets, property/leases & financing    |
| **Phase 12**       | **Prompts 26–28**        | P26: LHDN MyInvois lifecycle & tourism FAQ rules; P27: SST-02, corporate tax/CP204/WHT; P28: Month/year-end close centre, External Auditor Workspace & Year-End Audit Pack   |
| **Phase 13**       | **Prompts 29–30**        | P29: Budgets, 100-report catalogue, consolidation & financial intelligence/AI; P30: SaaS billing, Expo Director Mobile App, k6 scale benchmarks & PITR disaster drills       |
