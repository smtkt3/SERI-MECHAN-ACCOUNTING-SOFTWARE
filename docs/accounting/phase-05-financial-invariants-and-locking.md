# Phase 05 financial invariants and locking

## Configuration resolution

```mermaid
flowchart TD
    C[Active legal company and approved financial profile] --> P[Effective approved or superseded historical policy]
    P --> Y[Open fiscal year and open ordinary period]
    Y --> A[Account, posting and control mappings]
    A --> D[Owned active dimensions and permitted currencies]
    D --> F[Approved historical FX and explicit rounding]
    F --> B[Exact positive and strictly balanced effects]
```

The engine uses the effective policy's rounding mode and the base currency's minor-unit scale. It accepts same-currency rate one and resolves foreign rates from the latest eligible approved observation at the accounting date. Multiple currency pairs use one rate-selection snapshot. The conversion rounds once after multiplying, with half-even and half-up independently computed with Decimal.js and PostgreSQL exact numeric values. Excess transaction precision, overflow, rounded-zero effects and imbalance are rejected. A residual requires its own explicitly approved accounting line. There is no automatic suspense or rounding adjustment.

The first journal sets the profile lock and account first-use flags in the posting transaction. Account classification, code, normal balance, hierarchy and structural reporting fields are protected afterward. Future authorised descriptions and deactivation remain possible under the existing account and mapping controls. Historical policy, FX, account and dimension references remain available through the ledger.

## Lock order and transaction

```mermaid
flowchart LR
    Scope[Verified company READ COMMITTED] --> Calendar[Shared calendar advisory gate]
    Calendar --> COA[Exclusive COA advisory gate]
    COA --> Replay[Idempotency and approval evidence]
    Replay --> Policy[Company share and profile update lock]
    Policy --> Period[Policy, year and period share locks]
    Period --> Inputs[Read and pin selected configuration]
    Inputs --> Number[Lock and allocate rendered namespace counter]
    Number --> Commit[Journal, audit, outbox and deferred balance check]
```

```mermaid
sequenceDiagram
    participant B as Trusted backend
    participant A as NestJS posting service
    participant P as PostgreSQL gateway
    B->>A: Verified context and approved command
    A->>P: Begin scoped transaction and resolve duplicates
    P->>P: Resolve configuration under canonical locks
    P->>P: Calculate and write journal, audit and outbox
    P-->>A: Exact persisted receipt
    A->>A: Independently recalculate and verify
    A->>P: Commit
    P->>P: Deferred aggregate and evidence check
    P-->>B: Committed result via service
```

Migration 09's statement triggers acquire calendar and COA writer locks before target rows. Posting never upgrades the COA advisory gate. The chosen exclusive gate serialises posts within a company even after first use. Unrelated companies use independent gates. Posting pins the profile before policy, consistent with the approval writer, and takes row locks that conflict with non-key configuration changes. Four-second gateway lock waits are bounded. A definitely aborted transaction requires validation of the same command and approval before retry. A connection failure around commit first requires authoritative reconciliation.

Only open ordinary periods are supported. Soft locks, adjustment-period overrides and closing-pending years fail closed until the approved financial close and override workflows exist.
