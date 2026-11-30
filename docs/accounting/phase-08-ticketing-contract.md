# Phase 08 ticketing and collections contract

An Agent is the billed B2B customer. Direct customers also retain a debtor record. Passenger, entering actor, salesperson, actual payer, carrier, ticket issuer, purchase source, supplier and settlement reference are separate. The first contract records issued tickets and manual collections. It supports base-currency agency collection against one supplier-credit arrangement per sale.

The business gateway issues the normal accounting approval receipt after an independent AAL2 checker confirms the exact frozen revision and resolved effect. The nominated preparer or checker must have current ticketing and ledger posting authority and use AAL2. The gateway commits source records, allocations and final status in the transaction that calls the central engine. A receipt authorises a source post only while the gateway's uncommitted posting state exists. Generic reversal of these sources is denied.

Lock order is calendar shared gate, exclusive COA gate, source document, customer and ordered open-item rows, then the engine's configuration and sequence locks. The company gate serialises credit decisions, competing allocations and ticket occurrence checks. Idempotency binds action, document and canonical input. The operation enquiry waits on the same company gate before reporting the committed outcome or absence.

Company policy must explicitly authorise the versioned ticketing contract. This release uses separately configured selling and supplier-cost components with supplier-document tax included in the recorded cost. The policy explicitly governs the treatment. There is no new statutory tax calculation. Genuine company approval and explicit mapping are required. Local synthetic configuration is disposable.

## HTTP and state

Master Entry uses `GET /masters?kind=route|source|carrier|sector` with optional `search`, and `POST /masters` with a scoped operation UUID. `GET /masters/operations/:id` reconciles a creation attempt for its original actor. Adding a reference requires master-management permission and AAL2. Agents reuse the existing party contract. A route carries a sector. Ticket drafts may send route and source reference IDs, in which case the server copies the scoped names and route sector into the immutable revision. Free-text fields keep earlier drafts and clients compatible. These references add classification only. They do not change prices, accounts, or approval rules.

All routes below are relative to `/api/v1/travel/ticketing` and require an authenticated company scope. The server uses the resolved company, current membership and current permissions on every request. Report scope comes from the session. Machine-readable errors follow the application's Problem Details contract.

| Routes                                                                             | Purpose                                                                                                               |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `GET /lookups`, `POST /parties`, `PATCH /parties/:id`, `POST /parties/:id/disable` | Search customers and suppliers, view account and terms details, manage master data                                    |
| `GET /documents`, `GET /documents/:id`, `POST /documents`, `PATCH /documents/:id`  | Search the register, load a sale or voucher, save or revise a draft                                                   |
| `POST /documents/:id/{check,submit,approve,post,cancel}`                           | Resolve and check effects, freeze a revision, approve an independent review, finalise, or cancel an unposted document |
| `GET /operations/:id`, `GET /open-items/:id`                                       | Reconcile the caller's recorded operation or obtain eligible items for one billed customer                            |
| `GET /reports/{dashboard,receivables,payables}`, `GET /statements/:id`             | Read a dated snapshot, ranked balances or a customer or supplier statement                                            |

Writes use a UUID operation ID. Document transitions include the expected version. Approval also sends the checked digest and the executor choice. Check can preview a draft. Submit freezes the revision. An independent checker checks the submitted revision and the approval at AAL2 binds that revision and the evaluated effects. Finalise posts with the chosen eligible preparer or checker at AAL2. A replay of the same canonical request returns the same outcome. If the response is uncertain, reconcile its original ID. A confirmed absent result permits retry with that same ID and payload. Draft, submitted, approved and cancelled records never contribute to balances or activity. Cancel applies before posting. Journal reversals for these two business sources are rejected at the existing workflow and ledger boundaries. Manual journal reversals keep their existing contract.

Permissions separate master read/manage, draft/collect, approval, posting, cost and reporting. Cost permission gates sale write/review, supplier amount and tax fields in sale enquiry, the source journal, and GL views that would expose restricted amounts. The reporting permission grants company-level payable aggregates and supplier statements. A restricted requester gets an explicit denial instead of a partial GL or trial balance. The migration adds permission definitions without assigning them to existing roles.

## Journal and allocation calculations

| Effect                    | Basis                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Sale debit                | Sum of positive selling amounts to the billed customer's B2B receivable or direct trade receivable control                                 |
| Sale credit               | Same selling total to the approved ticket sales account                                                                                    |
| Supplier debit and credit | Sum of supplier cost, inclusive of the separately entered supplier-document tax component, to the approved cost and trade payable accounts |
| Receipt debits            | Positive payment rows to their configured cash and bank accounts                                                                           |
| Receipt credits           | Allocated amount to each affected item’s historical receivable control                                                                     |

Canonical amounts are decimal strings with up to four fractional digits. The application verifies the approved effects with isolated decimal arithmetic and PostgreSQL persists numeric amounts. Count derives from the frozen ticket rows. An issued ticket occurrence is unique by tenant, company, normalised issuer and exact ticket-number text. PNR and purchase source support enquiry and future matching. One payable records the supplier and settlement reference for the originating sale.

The receipt's payment-row sum must equal its allocation sum. Each allocation belongs to the same customer and is at most the remaining eligible debt. Cash and bank rows carry a value date, method and account. The voucher keeps payment date, recorded timestamp, accounting date, references and optional actual payer separately. A bank row represents a manually recorded collection and awaits any subsequent bank-statement matching. Unapplied excess is rejected. Terms establish due dates, and configured credit limits are rechecked under the company lock at finalisation. This scope has no credit-override authority. Disabling a counterparty prevents new sales and retains enquiry and collection of existing eligible debt.

## Metric sources

Report metadata includes company scope, base currency, balance as-of date, activity dates, inclusion rules, completeness and a version. Reports use one repeatable-read snapshot. The report version covers ledger activity, ticketing writes and relevant mappings. The cursor binds its view, party, scope, dates, position and version. A changed version returns a stale-continuation conflict. Balance views include earlier unpaid items and allocations with accounting dates through the cutoff. Statement pages show dated activity and open items with the same snapshot totals.

| Measure                      | Inclusion and date                                                                                                                                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cash and bank                | Sum committed GL debits less credits on mapped cash/bank accounts through as-of, including openings and historically mapped inactive accounts. Negative bank book balances reduce the total.                                        |
| Customer receivables         | Positive remaining customer open items as of the cutoff, after eligible posted allocations through that date. Compare separately with GL debits less credits for direct and B2B controls, including evidenced historical controls.  |
| Outstanding payables         | Supplier-credit obligations through as-of, reconciled separately to GL credits less debits on the trade payable controls. No supplier settlements are processed in this release. The included payable category is trade payables.   |
| Total Balance                | Cash and bank plus customer receivables.                                                                                                                                                                                            |
| Net After Payables           | Total Balance less outstanding payables. The dashboard toggle changes the label and displayed formula.                                                                                                                              |
| Total Ticket Sales           | Posted sale ticket-row count and selling amount by accounting date within the activity range. Receipt activity leaves these values unchanged.                                                                                       |
| Cash collection activity     | Posted receipt count and total payment amount by accounting date within the activity range, across cash and bank.                                                                                                                   |
| Top receivables and payables | Positive party totals from the same balance population, ordered by amount descending then party UUID ascending. Limits are 100 and 15. View All supplies ranked pages and statement links. Headline totals sum the full population. |
| Due List                     | Positive items due on or before as-of, ordered by due date then item UUID. The dashboard displays the first 50. The overdue amounts in rankings use dates strictly before as-of.                                                    |

Required absent or conflicting mappings produce an incomplete configuration state. Pre-existing control balances with no source-item coverage show the signed GL-minus-subledger difference. Statements and rankings retain their known rows and expose the incomplete reconciliation. Historical book values use stored base carrying amounts. BSP liabilities, customer advances and credits, supplier prepayments, and a separate overdraft payable are outside these measures. A mapped negative bank balance contributes once. Neither GL reconciliation controls nor a carrier copy of a payable are added to the subledger amounts. The dashboard measures management balances; statutory profit, equity and spendable cash have their own definitions.

## Legacy meanings and deferred operations

| Reference                                 | Current treatment                                                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Margin `5`                                | Its unit, basis and rounding remain unresolved.                                                                                                  |
| BDT rate `31.8`                           | Conversion direction, date and accounting use remain unresolved. Base currency is required for this flow.                                        |
| Type `I`                                  | Legacy classification remains unresolved.                                                                                                        |
| Fare, Commission, Net, Tax, Cost and Sell | Legacy component and calculator relationships remain unresolved. Phase 08 uses explicit selling, supplier cost and supplier-document tax values. |
| Baggage, Reissue and Advance              | Legacy inclusions and existing funds remain unresolved. Excess or prior-advance application is outside this receipt contract.                    |
| Tax Invoice                               | Optional retained source reference, with statutory invoicing handled separately.                                                                 |
| Refund                                    | Commercial refund authority and accounting effects remain unresolved.                                                                            |

Later work includes supplier payment, BSP matching/import, airline-collected cards, supplier prepayments, advance application, source reversals, cross-currency collections, refunds, reissues, and GDS/API/file import. This workflow records already issued tickets. It does not interact with airline issuance or ticket servicing.
