# Phase 05 accounting engine architecture

The ledger lives in PostgreSQL. Committed journal lines are the sole financial source of truth. The framework-independent package validates the command, normalises its decimal strings and independently recalculates the persisted effects before commit. The NestJS application service owns the verified identity and permission boundary. Its private Prisma adapter and the database gateway share one interactive transaction.

```mermaid
flowchart LR
    Event[Validated backend business event] --> Rules[Module-owned approved accounting rule]
    Rules --> Posting[JournalPostingService]
    Approval[Independent approval receipt] --> Posting
    Posting --> Domain[Exact posting command and arithmetic]
    Posting --> Gateway[Scoped PostgreSQL gateway]
    Gateway --> Ledger[Immutable journal and lines]
    Gateway --> Evidence[Financial audit and outbox]
```

```mermaid
erDiagram
    POSTING_AUTHORIZATION ||--o| JOURNAL_ENTRY : authorizes
    JOURNAL_ENTRY ||--|{ JOURNAL_LINE : contains
    JOURNAL_ENTRY ||--|| FINANCIAL_POSTING_EVENT : finalizes
    JOURNAL_ENTRY ||--|| OUTBOX_EVENT : records
    JOURNAL_ENTRY o|--o| JOURNAL_ENTRY : reverses
    JOURNAL_LINE o|--o| JOURNAL_LINE : reverses
    ACCOUNT ||--o{ JOURNAL_LINE : receives
    POLICY_VERSION ||--o{ JOURNAL_ENTRY : governs
    ACCOUNTING_PERIOD ||--o{ JOURNAL_ENTRY : contains
    EXCHANGE_RATE o|--o{ JOURNAL_LINE : supplies
```

The journal header holds scope, business and accounting dates, policy, period and numbering versions, source event, actor and approval. Lines hold transaction and base effects, FX provenance, account classification, mapping versions, dimensions and original-line links. Scoped FKs preserve ownership. The approval, ledger, counter, audit and outbox tables use forced RLS. Runtime has scoped reads on the ledger and financial audit and execution on the two checked gateway functions. It has no ledger-table write grants and no direct approval, counter or outbox access.

## Future module integration

```mermaid
flowchart TB
    GL[GL and journal management] --> C[Trusted posting contract]
    Travel[Travel, B2C, walk-in, refunds and exchanges] --> C
    Airlines[BSP, direct airlines, ADM and ACM] --> C
    Treasury[B2B wallets, AR, AP, banking and reconciliation] --> C
    Operations[Procurement, payroll, inventory, fixed assets and rentals] --> C
    Compliance[Investments, financing, tax and MyInvois] --> C
    C --> E[Single accounting engine]
    E --> J[Immutable journal]
    E --> O[Outbox for independent worker]
```

- GL will use linked corrections and immutable read models. Opening balances and recurring journals belong to later workflows.
- B2B and B2C modules retain authoritative operational payment and wallet events. Wallet credits and pre-fulfilment payments remain liabilities.
- Travel supplies separate recognition, refund and exchange events. Each event has its own identity and independently approved principal or agent treatment.
- BSP and direct-airline modules bind separate payables. Remittances, settlements, ADM and ACM each carry a distinct financial event and subledger reference.
- AR, AP, banking and reconciliation supply approved allocation, settlement or adjustment events and their subledger evidence.
- Procurement, payroll, inventory, fixed assets and rentals own their operational calculations, evidence and approval policies.
- Investments, financing, tax and MyInvois own their authorisation, classification and statutory decisions. A failed external filing never reverses a journal implicitly.

## Transactional outbox

```mermaid
flowchart LR
    Tx[One database transaction] --> Journal[Journal and evidence]
    Tx --> Outbox[Versioned event with event ID and payload hash]
    Outbox -. future relay .-> Worker[Existing worker and BullMQ]
    Worker -. at-least-once delivery .-> Consumer[Consumer deduplicates event ID]
```

The event is `accounting.journal.posted.v1` or `accounting.journal.reversed.v1`. The minimal payload holds ledger and reversal IDs. The envelope joins the source identity from its journal. Its payload hash uses UTF-8 PostgreSQL JSONB canonical text. The event row, payload, fingerprint, and existing lifecycle columns are all immutable. A future relay can use separate mutable delivery records keyed by event ID and destination. The delivery role may lock eligible delivery records with `FOR UPDATE SKIP LOCKED` and manage leases, attempts, retry scheduling and acknowledgement there. The event row remains immutable and the consumer deduplicates by event ID. A crash after delivery can still cause redelivery. Phase 05 has no dispatcher. An outbox record exists only for a committed financial effect.
