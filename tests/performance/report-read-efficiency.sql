-- Local synthetic Phase 08 fixture only. Supply psql variables tenant, company, actor,
-- subject, from_day, to_day for a synthetic ticket reader with reporting access.
-- Run against the same frozen fixture before and after the migration. Discard the
-- first run, then compare medians of five warm runs (execution time and buffers).
-- EXPLAIN executes only scoped reads. It never emits the financial result rows.
\set ON_ERROR_STOP 1
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='30s';
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'tenant';
SET LOCAL app.current_company_id=:'company';
SET LOCAL app.current_actor_id=:'actor';

\echo Interactive register with snapshot
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
  SELECT travel.sale_receipt_register(:'subject',
    jsonb_build_object('from',:'from_day','to',:'to_day','pageSize',50));

\echo Interactive register without snapshot
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
  SELECT travel.sale_receipt_register(:'subject',
    jsonb_build_object('from',:'from_day','to',:'to_day','pageSize',50,'includeSnapshot',false));

-- Match the planner settings in PrismaTicketingRepository.read.
SET LOCAL enable_nestloop=off;
SET LOCAL jit=off;
\echo Dashboard including sales chart aggregation
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
  SELECT travel.ticketing_read(:'subject','aal1','dashboard',NULL,
    jsonb_build_object('from',:'from_day','to',:'to_day','asOf',:'to_day','includeCash',true));

\echo Receivables with debt coverage
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
  SELECT travel.ticketing_read(:'subject','aal1','receivables',NULL,
    jsonb_build_object('from',:'from_day','to',:'to_day','asOf',:'to_day','includeCash',true));
ROLLBACK;
