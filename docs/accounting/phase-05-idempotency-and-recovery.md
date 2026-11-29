# Phase 05 idempotency and recovery

```mermaid
flowchart TD
    Start[Authorised posting command] --> Find{Committed scoped key?}
    Find -- same fingerprint, approval and actor --> Replay[Return stored journal]
    Find -- different payload --> Conflict[Reject key conflict]
    Find -- absent --> Source{Existing financial event?}
    Source -- yes --> Duplicate[Reject duplicate event]
    Source -- no --> Write[Validate and post atomically]
    Write -- uncertain response --> Read[Read authoritative state under the same company gate]
    Read -- matching result --> Replay
    Read -- absent or unreadable --> Hold[Keep same identity and reconcile before any retry]
```

The immutable journal itself is the idempotency receipt. Separate unique indexes protect the company-scoped idempotency key, the company and source-module event identity, and the journal number. A source event ID names a business occurrence. Increasing the event format version cannot create another journal for that occurrence. The SHA-256 fingerprint covers canonical JSONB input after exact amount and identifier normalisation. The approval ID and idempotency key are checked separately. Request transport correlation does not change the financial intent.

Retries recheck authorisation and look for the committed outcome before checking current period, mapping or approval expiry. A reconciled matching journal returns its original financial amounts and number. A known abort leaves no committed journal, audit, outbox, number or first-use effect. The service does not execute another write after an uncertain commit. Reconciliation waits on the same company gate and reports the committed receipt or absence. If the outcome remains unresolved, preserve the original source occurrence, key and approval and repeat only the reconciliation read. A retry can proceed once a successfully authorised read against the authoritative writer takes the same company gate, waits for the prior transaction to finish, and returns null with neither a matching journal nor a source-event collision. Revalidate the still-usable receipt and submit the same canonical command and key. An expired receipt or changed resolved effect requires fresh independent approval after confirmed absence. A rejected read, timeout, unavailable writer or existing conflicting source event cannot prove absence.

## Numbering

The engine reads the latest active effective journal numbering policy, preferring an exact branch policy over company fallback. The rendered stem includes the configured prefix and separator, branch code where requested, fiscal-year code for yearly resets and an explicit year-month for monthly resets. This adds reset tokens to journal allocation where needed to distinguish recurring namespaces. Existing Phase 04 previews remain non-consuming policy samples. The recorded counter is company- and stem-scoped across policy replacements. The independent unique full number prevents collisions even if two rendered patterns overlap. A collision or exhausted sequence fails closed and rolls back the counter increment. There is no claim of legally gapless numbering.
