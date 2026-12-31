# ADR-066 — Company owners, staff seats and approval authority

Requested for local implementation on 29 December 2026. This decision extends ADR-036, ADR-038, ADR-041 and ADR-045. Activation on a hosted database requires separate authorization.

A subscription has one company owner. Resolve the activated identity from the subscription's verified provider binding. The operator and ordinary company administrators never inherit ownership. Protect that person's active memberships and assignments. Ownership succession needs authenticated consent, an eligible successor, a version check and audit history. Keep the former owner's person and transaction history. Existing standalone companies have no subscription cap. Never pick their owner from a role or grant powers based on a name in a request.

One named owner is included in addition to the staff allowance. Serialize invitation, membership activation, restoration and plan changes against the subscription. Count a person once, reserve capacity for valid invitations and release expired reservations. Staff still require independent company, branch, section and workflow permissions.

Owner policy can allow direct posting, conditional limits or independent review. Staff inherit separate per-workflow limits. Direct authorization is a distinct recorded decision tied to the company, maker, version and exact journal effect. It never represents an independent review. No self-approval, invented approval, blanket permission, implicit migration of prior requests or change to posted records. Under strict review the original maker cannot review. Keep existing guards on unconfigured companies, independent statutory and payroll configuration, closed periods, exact amounts, backdating, transaction retries, credit and balanced journals. A workflow without an eligible execution path must remain unposted.

Test within disposable PostgreSQL companies, including missing scope, concurrent capacity, controller permissions, reviewer eligibility, retries and journal integrity. No customer, staff or ledger fixtures in connected companies.
