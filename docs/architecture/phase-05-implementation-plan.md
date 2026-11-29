# Phase 05 implementation plan

The starting implementation is `d273c62bf337240ec057cdf523c6e82e78b6a4bf`. The hosted documentation checkpoint is `2a866f75c7aac5bd7c55a875a0a4fce173549378`. The development database stays at the verified nine-migration baseline while Phase 05 is implemented and tested locally.

1. Introduce the journal, approval receipt, sequence counter, audit and outbox models with composite ownership keys. Preserve Migrations 01–09.
2. Close direct runtime mutation of the new tables. Route posting and full reversal through a schema-qualified, scope-checked PostgreSQL gateway with forced RLS.
3. Build the framework-independent command and exact arithmetic in `@erp/accounting-engine`. Export a NestJS service for trusted backend modules and keep its SQL adapter private.
4. Require independent approval evidence bound to the exact accounting command. Use disposable synthetic approvals for testing. The future business approval workflow will issue production receipts.
5. Exercise PostgreSQL constraints, configuration locks, immutable evidence, durable reconciliation and rollback in a fresh local database. Preserve earlier regression and migration safety coverage.
6. Record the exact migration checksums, remaining limitations and a separate hosted backup, restore and deployment plan. Hosted migration and the final local checkpoint await review.
