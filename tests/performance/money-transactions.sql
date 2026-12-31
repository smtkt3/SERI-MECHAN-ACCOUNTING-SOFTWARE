-- pgbench variables are numeric only. The runner binds the two local scopes.
-- Stage 3 deliberately issues the same two operations from several clients.
\set step :step + 1
\if :step = 1
-- Transaction-local errors must not terminate the other requests in this run.
-- A timeout counts as a failure. Never issue a second attempt.
CREATE FUNCTION pg_temp.load_one(sub text, corr text, cmd jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER AS $test$
DECLARE result uuid;
BEGIN
  result := (accounting.submit_confirmed_voucher(sub,'aal2',corr,cmd)#>>'{result,journalId}')::uuid;
  IF result IS NULL THEN RAISE EXCEPTION 'Missing journal'; END IF;
  RETURN result;
EXCEPTION WHEN lock_not_available THEN
  RAISE WARNING 'VOUCHER_LOCK_TIMEOUT %',corr;
  RETURN NULL;
END
$test$;
\endif
\set operator :client_id
\if :stage = 3
  \set operator :client_id % 2
\endif
\set paying (:operator + :step) % 2
BEGIN;
\if :stage = 4
-- Comparison experiment only. Model two independent dispatch slots ahead of
-- the posting gateway. These private, two-integer test locks are separate from
-- the engine's company locks. Keep all twelve connections and count queue time.
SELECT pg_advisory_xact_lock(59870265, :client_id % 2);
\endif
SET LOCAL statement_timeout='15s';
SET LOCAL TIME ZONE '__ZONE__';
SET LOCAL app.current_tenant_id='__TENANT__';
SET LOCAL app.current_company_id='__COMPANY__';
SET LOCAL app.current_scope_level='company';
SELECT set_config('app.current_actor_id', platform.resolve_user_memberships('supabase',
   '019b4a00-1234-7000-a001-'||lpad(:operator::text,12,'0'))#>>'{user,id}',true);
WITH input AS (
  SELECT CASE WHEN :paying=1 THEN 'payment' ELSE 'receive' END AS kind,
    CASE WHEN :paying=1 THEN '5111' ELSE '4111' END AS counter,
    (45.12 + :operator::numeric) AS cash,
    (54.88 + :step * 0.01 + CASE WHEN :paying=1 THEN 0 ELSE 10 END) AS bank
), payload AS (
 SELECT jsonb_build_object(
   'operationId', ('019b4a00-2e34-7000-a002-'||lpad((:stage*1000000 + :operator*1000 + :step)::text,12,'0'))::uuid,
   'draft', jsonb_build_object('accountingDate',current_date,'businessDate',current_date,
    'description','Synthetic voucher volume test','voucherKind',i.kind,
    'lines',jsonb_agg(jsonb_build_object('accountId',a.id,'currency','__CURRENCY__','classification',a.classification::text,
        'amount',(CASE a.code WHEN '1011' THEN cash WHEN '1111' THEN bank ELSE cash+bank END)::numeric(20,4)::text,
        'direction',CASE WHEN (a.code=i.counter)=(:paying=1) THEN 'debit' ELSE 'credit' END) ||
        CASE WHEN a.code=i.counter THEN CASE WHEN :paying=1 THEN '{"payee":"Synthetic payee"}'::jsonb
          ELSE '{"payer":"Synthetic payer"}'::jsonb END ELSE '{"description":"Synthetic funding"}'::jsonb END
        ORDER BY a.code))) AS body
 FROM accounting.accounts a CROSS JOIN input i
 WHERE a.company_id=platform.current_company_id() AND a.tenant_id=platform.current_tenant_id()
   AND a.code IN ('1011','1111',i.counter)
 GROUP BY i.kind HAVING count(*)=3
)
SELECT pg_temp.load_one(
    '019b4a00-1234-7000-a001-'||lpad(:operator::text,12,'0'),
    concat('synthetic-volume-',:stage,'-',:client_id,'-',:step),body) AS posted
FROM payload
\gset
COMMIT;
