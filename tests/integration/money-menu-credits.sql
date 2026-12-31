-- Socket-only disposable restores. The shared fixture opens the rollback transaction.
-- Run with -v local_review=on -v party=direct and again with -v party=agent.
\ir receipt-setup.psql
SELECT :'party'='agent' AS agent_case \gset
\if :agent_case
SELECT travel.ticketing_write(:'sub','aal2','qa','party-create',null,jsonb_build_object(
  'operationId',gen_random_uuid(),'kind','agent','code','QAAGENT','name','Synthetic agency','termsDays',0
))->>'id' AS customer \gset
\endif
SELECT jsonb_build_object('operationId',gen_random_uuid(),'action','advance','partyId',:'customer',
 'branchId',:'branch','reason','Synthetic advance','payments',jsonb_build_array(
 jsonb_build_object('accountId',:'cash','method','cash','amount','150.25','currency',:'ccy','valueDate',:'today'),
 jsonb_build_object('accountId',:'bank','method','bank','amount','249.75','reference','Demo transfer','currency',:'ccy','valueDate',:'today')
 )) AS advance \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',null,:'advance')->>'journalId' AS incoming \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',null,:'advance')->>'journalId' AS replay \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',null,jsonb_build_object(
 'operationId',gen_random_uuid(),'action','request','partyId',:'customer','branchId',:'branch',
 'reason','Synthetic return','rows',jsonb_build_array(
 jsonb_build_object('accountId',:'bank','method','bank','amount','100.00','reference','Demo return')
 )))->>'id' AS request \gset
RESET ROLE;
SELECT count(*)=:initial+1 AS pending FROM accounting.journal_entries \gset
\if :pending
\else
DO $$BEGIN RAISE EXCEPTION 'Credit posted before approval'; END$$;
\endif
SET LOCAL app.current_actor_id=:'reviewer';
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_write(:'checker','aal2','qa','party-credit',null,jsonb_build_object(
 'operationId',gen_random_uuid(),'action','approve','requestId',:'request','version',1)) AS approved \gset
RESET ROLE;
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',null,jsonb_build_object(
 'operationId',gen_random_uuid(),'action','pay','requestId',:'request','version',2))->>'journalId' AS outgoing \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT :'incoming'=:'replay' AND (SELECT count(*) FROM accounting.journal_entries)=:initial+2
 AND sum(base_debit-base_credit) FILTER (WHERE account_id=:'bank')=149.75
 AND sum(base_debit-base_credit) FILTER (WHERE account_id=:'cash')=150.25
 AND sum(base_credit-base_debit) FILTER (WHERE subledger_type='party_credit')=300
 AND NOT EXISTS (SELECT FROM accounting.journal_lines WHERE journal_id IN (:'incoming',:'outgoing')
   GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)) AS balanced
 FROM accounting.journal_lines WHERE journal_id IN (:'incoming',:'outgoing') \gset
\if :balanced
\echo :ccy :party split advance, replay, independent approval and bank return balanced
\else
DO $$BEGIN RAISE EXCEPTION 'Credit return did not reconcile'; END$$;
\endif
ROLLBACK;
