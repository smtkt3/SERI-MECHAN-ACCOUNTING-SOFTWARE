# Company trade debt reconciliation

Customer AR comprises posting trade, B2B-agent and corporate receivable assets. The receivables impairment account is a separately identified valuation. Supplier AP comprises trade supplier payables. IATA BSP, direct airline settlement, customer advances, agent wallets, deposits, taxes, payroll, related-party and refund accounts have separate purposes. The ticket management measure includes positive open items of the billed external party. Its sum includes the cash customer only when an actual billed item exists.

Membership uses company COA subtype, scoped trade-purpose mappings, original open-item control and historical journal-line mapping links through the cutoff. Multiple purposes on one side yield one account. Conflicting sides or classifications require owner review. The current COA has no effective-dated subtype history. Posting locks account structure. Current mappings supply evidence of purpose, never a substitute for an item's recorded control. Closing is positive debit for AR and positive credit for AP. Valuation adjustments, net credit balances and unsupported journal sources keep their signs.

The book is explained by ticket items on their own original account, plus any other verified source balance, plus a signed residual. The current implementation has no verified second party/open-item adapter. Only a journal linked to a posted ticket document enters the ticket journal check. Other journals are grouped by their source and document type. The difference is evaluated both per account and by source; amounts from different accounts cannot cancel an exception. No party, terms, age, collectibility or settlement capacity is inferred from a journal residual. Company catalogue and brought-forward completeness remain unverified. The legacy complete flag denotes configured, numerically matched recorded sides only. Independently scoped statements use the numerical state of their own side.

Management Total Balance includes recorded cash plus identified ticket AR. Net After Payables deducts identified ticket AP. Book amounts explain and qualify those components; they are never added to them. Unknown scope or cash access withholds dependent company-wide conclusions. The ticket operational source prohibits overallocations and unallocated receipts. No new advance, credit-note, refund, valuation or historical allocation workflow is implied.

The following fixed expectations precede the new synthetic upgrade assertions. The posted sale is 150 with supplier cost 100. A receipt of 50, supplier payment of 60 and subsequent correction of 25 have separate dates. Two non-default corporate receivable accounts carry an earlier-year debit of 100 and credit of 100. An additional trade liability has a later debit of 40.

| Cutoff                        | Supported AR | Supported AP | Unexplained AR by account | Unexplained AP | Book AR | Book AP |
| ----------------------------- | -----------: | -----------: | ------------------------- | -------------: | ------: | ------: |
| Sale posted                   |          150 |          100 | +100 and −100             |              0 |     150 |     100 |
| Receipt then supplier payment |          100 |           40 | +100 and −100             |              0 |     100 |      40 |
| Correction posted             |          100 |           65 | +100 and −100             |              0 |     100 |      65 |
| Extra supplier debit          |          100 |           65 | +100 and −100             |            −40 |     100 |      25 |

Synthetic bookkeeping uses accepted journals and dated ticket settlements. Reconciliation never creates a posting. A withheld value is distinct from an authorized zero. Ageing uses stored item due dates, separating future due, due today, 1–30, 31–60, over 60 days and unknown. Dates absent on non-attributed GL never receive an invented bucket.
