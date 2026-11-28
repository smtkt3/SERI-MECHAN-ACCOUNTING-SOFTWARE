# Enterprise Architecture Diagrams (Mermaid)

> All 13 required architecture diagrams for the Enterprise Travel Accounting ERP (Phase 01 Foundation through Target Enterprise Scale).

---

## 1. Complete Enterprise Ecosystem

```mermaid
flowchart TD
    subgraph ExternalSources["External & Operational Event Sources"]
        Manual["Finance & Operations Users"]
        Flyseri["Flyseri B2C / OTA Platform"]
        Sabre["Sabre GDS Feeds"]
        BSP["IATA BSP / BSPlink Files"]
        Airlines["Direct Airline APIs / Statements"]
        Banks["Banks & Payment Gateways"]
        LHDN["LHDN MyInvois & Statutory Bodies"]
    end

    subgraph Edge["Edge & Web Delivery (Future Frontend Phase)"]
        CF["Cloudflare DNS / WAF / CDN"]
        Web["Next.js App Router Desktop Workspace"]
        Mobile["React Native / Expo Director App"]
    end

    subgraph CorePlatform["Enterprise Travel Accounting ERP Backend"]
        API["NestJS 12 + Fastify 5 Modular Monolith API"]
        Engine["Central Double-Entry Accounting Engine (Phase 02)"]
        Outbox["PostgreSQL Transactional Outbox"]
        Worker["Independent NestJS Background Worker + Worker Threads"]
    end

    subgraph ManagedData["Managed Platform & Data Services"]
        SupaAuth["Supabase Auth (OIDC / JWKS / MFA)"]
        SupaDB["Supabase PostgreSQL (Authoritative Ledger + RLS)"]
        SupaStore["Supabase Storage (Private Evidence Buckets)"]
        Redis["Redis + BullMQ (Queues / Non-Authoritative Cache)"]
        Obs["Pino + OpenTelemetry + Future Sentry"]
    end

    Manual --> CF
    CF --> Web
    CF --> Mobile
    Web --> API
    Mobile --> API
    Web -. "Auth Session" .-> SupaAuth
    API -- "Verify JWKS JWT" --> SupaAuth

    Flyseri --> API
    Sabre --> Worker
    BSP --> Worker
    Airlines --> Worker
    Banks --> Worker
    Worker --> LHDN

    API --> Engine
    Engine --> SupaDB
    Engine --> Outbox
    Outbox --> Redis
    Redis --> Worker
    Worker --> SupaDB
    API --> SupaStore
    Worker --> SupaStore
    API --> Obs
    Worker --> Obs
```

---

## 2. Backend Architecture (Modular Monolith + Clean/DDD Layers)

```mermaid
flowchart TB
    Client["HTTP Client / API Consumer"] --> Fastify["Fastify 5 HTTP Adapter"]
    Fastify --> Security["Helmet + Strict CORS + Rate Limit + Correlation ID"]
    Security --> Versioning["URI Versioning (/api/v1) + Global ProblemDetails Filter"]

    subgraph Module["Business Module (e.g. apps/api/src/modules/<module>)"]
        Presentation["Presentation Layer\n(Thin Controllers, Zod Validation, Guards, OpenAPI)"]
        Application["Application Layer\n(Use Cases, Commands/Queries, AuthZ Scope, TX Coordination)"]
        Domain["Domain Layer\n(Entities, Value Objects, Financial Invariants, Domain Events)\nNO NestJS / Prisma / HTTP Imports"]
        Infrastructure["Infrastructure Layer\n(Prisma Repositories, Native SQL, Supabase, Outbox, Queues)"]
    end

    Versioning --> Presentation
    Presentation --> Application
    Application --> Domain
    Application --> Infrastructure
    Infrastructure --> Domain
    Infrastructure --> PG["PostgreSQL (Supabase)"]
```

---

## 3. Monorepo Dependency Hierarchy

```mermaid
flowchart TD
    API["apps/api\n(NestJS 12 + Fastify 5)"]
    Worker["apps/worker\n(NestJS Independent Worker)"]
    WebFuture["apps/web\n(Reserved: Next.js Phase 03+)"]
    MobileFuture["apps/mobile\n(Reserved: Expo Phase 07)"]

    DB["packages/database\n(@erp/database: Prisma 7 + pg + Tenant Context)"]
    Obs["packages/observability\n(@erp/observability: Pino + Redaction + OTel)"]
    Config["packages/config\n(@erp/config: Zod Env Validation)"]
    Contracts["packages/contracts\n(@erp/contracts: ProblemDetails, Money, Auth, Storage, Jobs)"]

    MathFuture["packages/financial-math\n(Reserved: Decimal.js Phase 02)"]
    EngineFuture["packages/accounting-engine\n(Reserved: Double-Entry Core Phase 02)"]

    API --> DB
    API --> Obs
    API --> Config
    API --> Contracts

    Worker --> DB
    Worker --> Obs
    Worker --> Config
    Worker --> Contracts

    DB --> Config
    DB --> Contracts
    Obs --> Config
    Obs --> Contracts

    API -. "Phase 02+" .-> EngineFuture
    EngineFuture -. "Phase 02+" .-> MathFuture
    EngineFuture -. "Phase 02+" .-> DB
    WebFuture -. "Phase 03+" .-> Contracts
    MobileFuture -. "Phase 07" .-> Contracts
```

---

## 4. Business Module Boundaries (31 Modules & Central Accounting Engine)

```mermaid
flowchart LR
    subgraph IdentityOrg["Foundation & Governance (01-06, 30-31)"]
        M01["01 IAM & RBAC"]
        M02["02 Tenants"]
        M03["03 Companies"]
        M04["04 Branches & 05 Depts"]
        M06["06 Financial Config"]
        M30["30 Approvals (SoD)"]
        M31["31 System Admin"]
    end

    subgraph DomainModules["Operational Subledger Modules"]
        Travel["08 Customers\n09 Travel Operations\n10 IATA & Airlines"]
        Treasury["11 AR & 12 AP\n13 Banking & Cash\n14 Reconciliation"]
        Ops["15 Procurement & 16 Expenses\n17 Payroll & HR\n18 Inventory & Allotments"]
        Capital["19 Fixed Assets\n20 Property & Rental\n21 Investments & Loans\n22 Tax & MyInvois"]
    end

    Engine["07 GENERAL ACCOUNTING\n(Single Authoritative Posting Engine)\nBalanced Journals + Period Lock + Immutable GL"]

    subgraph InsightAudit["Reporting, Audit & Platform Services"]
        M23["23 Budgets"]
        M24["24 Financial Reporting (100 Reports)"]
        M25["25 Financial Intelligence (Read-Only AI)"]
        M26["26 Audit & Closing Centre"]
        M27["27 Documents (Supabase Storage)"]
        M28["28 External Integrations (Inbox/Outbox)"]
        M29["29 Notifications"]
    end

    IdentityOrg --> Engine
    Travel -- "Posting Commands Only" --> Engine
    Treasury -- "Posting Commands Only" --> Engine
    Ops -- "Posting Commands Only" --> Engine
    Capital -- "Posting Commands Only" --> Engine

    Engine -- "Immutable GL + Outbox Events" --> InsightAudit
    M28 -- "Validated Domain Commands" --> DomainModules
    M27 -. "Evidence Hash & URI" .-> Engine
```

---

## 5. Multi-Tenant & Multi-Company Hierarchy

```mermaid
flowchart TD
    Platform["SaaS Platform Root"]
    Platform --> T1["Tenant 1: Seri Mechan Group"]
    Platform --> T2["Tenant N: Commercial Travel Agency"]

    T1 --> C1A["Legal Company A\nSeri Mechan Travel Sdn. Bhd.\n(Own COA, Fiscal Years, MYR, Tax, GL, Subledgers)"]
    T1 --> C1B["Legal Company B\nSubsidiary / Related Entity\n(Own COA, Fiscal Years, Currency, Tax, GL)"]

    C1A --> B1A1["Branch A1 (HQ Kuala Lumpur)"]
    C1A --> B1A2["Branch A2 (Regional Office)"]
    B1A1 --> D1["Dept: Ticketing / Corporate / Finance / HR"]

    C1B --> B1B1["Branch B1"]

    T2 --> C2A["Legal Company C\n(Strictly Isolated via Tenant + Company Scope + PG RLS)"]

    C1A -. "Consolidation Layer\n(Read-Only Eliminations)" .-> GroupRep["Group Consolidated Statements\n(Never Alters Local Legal Books)"]
    C1B -. "Consolidation Layer\n(Read-Only Eliminations)" .-> GroupRep
```

---

## 6. Authentication & Authorisation Flow

```mermaid
sequenceDiagram
    actor User as Authenticated User
    participant Client as Web / API Client
    participant SupaAuth as Supabase Auth (OIDC)
    participant API as NestJS Fastify API
    participant JWKS as Cached Supabase JWKS
    participant PG as PostgreSQL (IAM + RLS)

    User->>Client: Sign in (Email/Password + MFA)
    Client->>SupaAuth: Authenticate
    SupaAuth-->>Client: Short-lived Access JWT (ES256/RS256)
    Client->>API: HTTP Request + Authorization: Bearer <JWT> + x-company-id
    API->>JWKS: Fetch/Cache Public Key by kid
    API->>API: Verify Signature, iss, aud, exp, alg (Never trust unverified claims)
    API->>PG: Resolve User Memberships, Permitted Tenant/Company/Branch & Permissions
    alt Scope or Permission Denied
        API-->>Client: 403 Forbidden (RFC 9457 Problem Details + Security Audit Log)
    else Authorised
        API->>API: Bind Request Scope to AsyncLocalStorage
        API->>PG: BEGIN TX -> SET LOCAL app.current_tenant_id & app.current_company_id
        API->>PG: Execute Business Query / Command (RLS Enforced)
        PG-->>API: Result
        API->>PG: COMMIT TX
        API-->>Client: 200/201 Response + x-correlation-id
    end
```

---

## 7. Financial Transaction Flow (Atomic Ledger + Outbox)

```mermaid
sequenceDiagram
    participant Client as Caller / Integration
    participant Ctrl as Thin Presentation Controller
    participant UC as Application Use Case
    participant Engine as Central Accounting Engine
    participant PG as PostgreSQL (Single ACID TX)
    participant Worker as Background Worker

    Client->>Ctrl: POST /api/v1/... (Idempotency-Key + Decimal Strings)
    Ctrl->>Ctrl: Zod Schema Validation + Auth/Scope Guard
    Ctrl->>UC: Execute Command
    UC->>PG: BEGIN TRANSACTION
    UC->>PG: SET LOCAL tenant/company context
    UC->>PG: Check Idempotency Key + Acquire Row Lock (e.g., Wallet / Period)
    UC->>Engine: Build & Validate Balanced Journal (Decimal.js)
    Engine->>Engine: Verify Period Open, Accounts Active, Sum(Dr) == Sum(Cr)
    Engine->>PG: INSERT journal_headers + journal_lines (Immutable)
    Engine->>PG: INSERT financial_audit_events (Append-Only)
    Engine->>PG: INSERT outbox_events (Same TX!)
    UC->>PG: COMMIT TRANSACTION
    PG-->>UC: Committed
    UC-->>Ctrl: Result DTO (Decimal Strings)
    Ctrl-->>Client: 201 Created + x-correlation-id
    Worker->>PG: Poll / Relay Pending Outbox Events to BullMQ
```

---

## 8. Accounting Engine Integration (Single Posting Gateway)

```mermaid
flowchart LR
    M08["Customer Wallet & Deposits"] --> Gateway
    M09["Travel Tickets & Refunds"] --> Gateway
    M10["IATA BSP & Airlines"] --> Gateway
    M11["AR Invoices & Receipts"] --> Gateway
    M12["AP Bills & Payments"] --> Gateway
    M13["Banking & Cash Shifts"] --> Gateway
    M17["Payroll Runs & Remittances"] --> Gateway
    M19["Assets / Stock / Leases / Loans"] --> Gateway
    M22["Tax & SST Adjustments"] --> Gateway

    subgraph Gateway["Central Accounting Engine (Module 07)"]
        V1["1. Period & Lock Validator"]
        V2["2. Posting Rule Version Resolver"]
        V3["3. Decimal.js Precision & FX Translator"]
        V4["4. Double-Entry Balance Invariant (Dr == Cr)"]
        V5["5. Idempotency & Approval Gate"]
        V1 --> V2 --> V3 --> V4 --> V5
    end

    Gateway --> GL["Authoritative PostgreSQL GL Tables\n(journal_headers + journal_lines)"]
    Gateway --> Audit["Append-Only Financial Audit Trail"]
    Gateway --> Outbox["Transactional Outbox"]
```

---

## 9. External System Integrations

```mermaid
flowchart LR
    subgraph Inbound["Inbound Sources (Verified & Idempotent)"]
        Flyseri["Flyseri OTA\n(Signed Webhooks)"]
        Sabre["Sabre GDS\n(Contracted Feeds)"]
        BSPlink["IATA BSP / BSPlink\n(Authorised Files + SHA-256)"]
        Carrier["Direct Airlines\n(APIs / Statements)"]
        PGW["Payment Gateways\n(Webhooks + Payout CSVs)"]
        BankFeed["Malaysian Banks\n(CSV / Authorised Feeds)"]
    end

    subgraph Ingestion["Integration Gateway (Module 28)"]
        Verify["Signature / Schema / Hash Check"]
        Inbox["integration_inbox_events\n(Unique Source + Event + Version)"]
        Quarantine["Quarantine & Exception Queue"]
        DLQ["Dead-Letter Queue + Manual Replay"]
    end

    subgraph Core["ERP Core & Worker"]
        Modules["Owning Business Modules -> Accounting Engine"]
        Outbox["outbox_events -> BullMQ Worker"]
    end

    subgraph Outbound["Outbound Services (Sandbox-First)"]
        MyInvois["LHDN MyInvois API\n(Submit + Validation Polling)"]
        OCR["Document OCR Service\n(Draft Extraction Only)"]
        AI["Read-Only AI Service\n(Cited IDs, Redacted PII)"]
    end

    Flyseri --> Verify
    Sabre --> Verify
    BSPlink --> Verify
    Carrier --> Verify
    PGW --> Verify
    BankFeed --> Verify

    Verify -- "Valid" --> Inbox --> Modules
    Verify -- "Invalid" --> Quarantine
    Modules --> Outbox
    Outbox -- "Retry Exhausted" --> DLQ
    Outbox --> MyInvois
    Outbox --> OCR
    Modules -. "Read-Only Redacted Query" .-> AI
```

---

## 10. Database Access Architecture (Supabase PostgreSQL + Prisma 7 + Native SQL)

```mermaid
flowchart TD
    subgraph RuntimeApps["Runtime Workloads (Least-Privilege App Role — RLS Enforced)"]
        API["apps/api (NestJS + Fastify)"]
        Worker["apps/worker (NestJS Worker)"]
    end

    subgraph Migrations["Controlled CI/CD Migrations (Dedicated Migration Role)"]
        CLI["Prisma Migrate CLI\n(prisma.config.ts -> DIRECT_DATABASE_URL)"]
    end

    subgraph DataAccess["@erp/database Package"]
        Prisma["Prisma Client 7 + @prisma/adapter-pg\n(Master Data, Entities, CRUD TX)"]
        NativeSQL["Parameterised pg Native SQL\n(GL, TB, Ageing, Consolidation, Bulk)"]
        TenantCtx["Transaction Context\n(BEGIN -> SET LOCAL tenant/company)"]
    end

    subgraph SupabasePG["Supabase Managed PostgreSQL"]
        TxPool["Supavisor Transaction Pooler\n(Port 6543, IPv4/IPv6, ?pgbouncer=true)"]
        SessPool["Supavisor Session Pooler\n(Port 5432, IPv4/IPv6 Fallback)"]
        Direct["Direct PostgreSQL Endpoint\n(Port 5432, IPv6 / Dedicated IPv4)"]
        PGCore["PostgreSQL Engine\n(NUMERIC, Constraints, RLS, PITR)"]
        PostgREST["Supabase Public Data API\n(Financial Tables Revoked / Blocked)"]
    end

    API --> DataAccess
    Worker --> DataAccess
    Prisma --> TenantCtx
    NativeSQL --> TenantCtx
    TenantCtx -- "TLS Verified" --> TxPool --> PGCore
    CLI -- "TLS Verified" --> Direct --> PGCore
    CLI -. "IPv4-Only CI Fallback" .-> SessPool --> PGCore
    PostgREST -. "DENIED for Financial Schemas" .-x PGCore
```

---

## 11. Background Worker Architecture (Outbox + BullMQ + Worker Threads)

```mermaid
flowchart LR
    API["apps/api\n(Fast HTTP Requests)"] --> PG[("PostgreSQL\nDomain Tables + outbox_events")]
    Relay["Outbox Relay Job\n(FOR UPDATE SKIP LOCKED)"] --> PG
    Relay --> Redis[("Redis + BullMQ\nNamed Queues + Retries + Backoff")]

    subgraph WorkerProc["apps/worker (Independent NestJS Process)"]
        Q_BSP["bsp-imports queue"]
        Q_Recon["reconciliation queue"]
        Q_Reports["financial-reports queue"]
        Q_Tax["einvoice-submissions queue"]
        Q_Payroll["payroll-runs queue"]
        Q_Notify["notifications queue"]
        Threads["Node.js Worker Threads Pool\n(CPU-Intensive PDF/Excel/Parsing)"]
    end

    Redis --> Q_BSP
    Redis --> Q_Recon
    Redis --> Q_Reports
    Redis --> Q_Tax
    Redis --> Q_Payroll
    Redis --> Q_Notify

    Q_BSP --> Threads
    Q_Reports --> Threads
    Q_Recon --> Threads

    WorkerProc --> PG
    WorkerProc --> Storage[("Supabase Storage\nSigned Report Exports")]
    Redis -- "Max Retries Exhausted" --> DLQ["Failed / Dead-Letter Inspection"]
```

---

## 12. Audit Trail Architecture (4-Layer Separation)

```mermaid
flowchart TD
    Request["Authenticated Business Operation\n(x-correlation-id + Actor + Tenant + Company)"]

    Request --> L1["1. Application Logs\n(Pino JSON, Redacted PII/Secrets)\nShort-Term Operational Troubleshooting"]
    Request --> L2["2. Security Audit Logs\n(Auth Failures, RBAC/Role Changes, Break-Glass, Exports)\nSecurity Monitoring & Incident Response"]
    Request --> L3["3. Financial Audit Trail\n(Append-Only PG Table: Actor, Entity, Before/After, Reason, Approval, Correlation ID)\nNo Normal-Role UPDATE/DELETE"]
    Request --> L4["4. Accounting Transaction History\n(Immutable Posted Journals + Reversal Chains + Source Evidence SHA-256)\nAuthoritative General Ledger"]

    L3 --> Archive["Future Tamper-Evident Archive\n(Signed Manifests / Hash Chaining / Immutable Object Storage)"]
    L4 --> Archive
    Archive --> Retention["Malaysian Statutory Retention\n(Companies Act 2016 s245: >= 7 Years + Legal Hold Override)"]
```

---

## 13. Future Production Infrastructure & Scaling Path

```mermaid
flowchart TD
    Users["Agency Finance, Operations, Directors & External Auditors"] --> CF["Cloudflare DNS / WAF / TLS / DDoS"]

    subgraph AppHosting["Managed Container Hosting (Initial: Railway or Equivalent)"]
        LB["HTTPS Load Balancer + Health Probes"]
        API1["API Container 1 (NestJS + Fastify)"]
        API2["API Container N (Horizontally Scaled)"]
        W1["Worker Container 1 (BullMQ + Worker Threads)"]
        W2["Worker Container N (Queue-Scaled)"]
        WebApp["Next.js App Router Web App (Phase 03+)"]
    end

    subgraph ManagedInfra["Managed Platform Services"]
        Supabase["Supabase\n(PostgreSQL + PITR + Auth + Private Storage)"]
        RedisManaged["Managed Redis\n(BullMQ Queues + Non-Authoritative Cache)"]
        ObsStack["OpenTelemetry Collector + Log Drain + Sentry"]
    end

    subgraph ScaleLater["Evidence-Driven Future Scale (Only When Measured Load Requires)"]
        Replica["PostgreSQL Read Replica\n(Reporting Snapshots Only — Never Final Balances)"]
        Partition["Time / Tenant Table Partitioning"]
        Analytics["Dedicated Analytics Engine (e.g. ClickHouse)"]
    end

    CF --> WebApp
    CF --> LB
    WebApp --> LB
    LB --> API1
    LB --> API2
    API1 --> Supabase
    API2 --> Supabase
    API1 --> RedisManaged
    API2 --> RedisManaged
    RedisManaged --> W1
    RedisManaged --> W2
    W1 --> Supabase
    W2 --> Supabase
    API1 --> ObsStack
    W1 --> ObsStack
    Supabase -. "Future Scale Trigger" .-> Replica
    Supabase -. "Future Scale Trigger" .-> Partition
    Replica -. "Future Scale Trigger" .-> Analytics
```
