# Phase 05 full reversals

```mermaid
flowchart LR
    O[Immutable original journal] --> R[Independent approval and reason]
    R --> P[Select new open reversal period]
    P --> L[Copy linked effects and swap sides]
    L --> X[Post separate journal, audit and outbox]
    O --> X
```

A full reversal uses the same legal company and journal branch as its original. The reversal date cannot predate the original accounting date. A different stable source event and the approved reason identify the correction. The original journal stays unchanged. Each reversal line links to its original and preserves transaction amount, currency, historical rate record and provenance, mapping snapshot, dimensions and subledger evidence. Base debit and credit swap exactly using the original rounding context. The new journal retains the current applicable policy reference and new period and number.

A unique index permits one full reversal per original. The engine rejects reversing an existing reversal. Historical accounts must still be active and postable on the new accounting date. If they are inactive, non-postable or outside their effective dates, the engine returns `REVERSAL_ACCOUNT_REMEDIATION_REQUIRED` before allocating a number or recording evidence. The reversal service has no restoration operation. An authorised finance user may use established audited account maintenance where the company permits reactivation and the Phase 04A guards allow it. If that cannot restore the original account’s eligibility, the reversal remains blocked pending a separately approved corrective workflow. There is no alternate balancing account or general use of inactive accounts. Partial reversal, credit notes, opening balances and automatic replacement chains belong to their separately approved workflows.
