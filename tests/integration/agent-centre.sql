-- Disposable socket-only fixture. The shared setup wraps everything in a rollback transaction.
\ir receipt-setup.psql
RESET ROLE;
-- Undo only the fixture's simulated branch assignment in this disposable database.
DELETE FROM platform.branch_memberships WHERE user_id=:'actor' AND company_id=:'c' AND branch_id=:'branch';
INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,updated_at)
 VALUES(:'qa_role',:'t','qa_agent_reviewer','Test agent reviewer','company',false,now());
INSERT INTO platform.role_permissions(role_id,permission_id) SELECT :'qa_role',id FROM platform.permissions
 WHERE code IN ('travel.master.read','travel.reporting.read','travel.ticketing.read','accounting.account.read','accounting.ledger.read','travel.ticketing.approve') AND is_implemented;
INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,assigned_by_user_id,updated_at)
 VALUES(gen_random_uuid(),:'t',:'reviewer',:'qa_role','company',:'c',:'actor',now());
CREATE FUNCTION pg_temp.assert_ok(b boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF b IS DISTINCT FROM true THEN RAISE EXCEPTION '%',msg; END IF; END $$;
SET LOCAL ROLE erp_app_runtime;
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS manual_option \gset
SELECT travel.ticketing_write(:'sub','aal2','test','party-create',null,jsonb_build_object(
 'operationId',gen_random_uuid(),'kind','agent','code','AGENTQA','name','Synthetic agency','termsDays',0,'creditLimit','10000'))->>'id' AS ag \gset
SELECT jsonb_build_object('agent',:'ag','source',:'ag','note','Synthetic check') AS args,
 jsonb_set(:'booking'::jsonb #- '{collectionPlan}','{draft,customerId}',to_jsonb(:'ag'::text)) AS doc \gset
-- Independent requests must not depend on earlier operations in the same transaction.
SET LOCAL app.journal_gateway='off';
SELECT pg_temp.assert_ok(travel.agent_centre(:'sub',jsonb_build_object('action','list','agent',:'ag'))->>'agent'=:'ag','Fresh agent read failed');
SET LOCAL app.journal_gateway='off';
SELECT travel.agent_centre(:'sub',:'args'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'action','agent-rule','version',0,'rule','suspended'));
CREATE FUNCTION pg_temp.held(s text,d jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.ticketing_write(s,'aal2','agent','create',null,d);
 RAISE EXCEPTION 'Hold did not block';
EXCEPTION WHEN check_violation THEN IF SQLERRM<>'TICKET_AGENT_HOLD' THEN RAISE; END IF;
END $$;
SELECT pg_temp.held(:'sub',:'doc');
SELECT :'args'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'action','agent-request','version',1,'ceiling','2500') AS req \gset
SELECT travel.agent_centre(:'sub',:'req');
SELECT travel.agent_centre(:'sub',:'req');
SELECT :'args'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'action','agent-approve','version',2) AS approval \gset
CREATE FUNCTION pg_temp.deny(s text,d jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.agent_centre(s,d);
 RAISE EXCEPTION 'Expected rejection';
EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'CONTROL_DENIED' THEN RAISE; END IF;
END $$;
SELECT pg_temp.deny(:'sub',:'approval');
SELECT pg_temp.deny(:'sub',jsonb_build_object('action','list','agent',:'customer'));
SET LOCAL app.current_actor_id=:'reviewer';
SELECT pg_temp.assert_ok(length(travel.agent_centre(:'checker',jsonb_build_object('agent',:'ag','action','list'))#>>'{request,staff}')>0,'Missing request staff');
SELECT travel.agent_centre(:'checker',:'approval');
SET LOCAL app.current_actor_id=:'actor';
SELECT travel.ticketing_write(:'sub','aal2','agent','create',null,:'doc')->>'id' AS sale \gset
SELECT travel.ticketing_write(:'sub','aal2','agent','create',null,:'doc')->>'id' AS replay \gset
SELECT travel.agent_centre(:'sub',jsonb_build_object('agent',:'ag','action','list')) AS current_state \gset
SELECT pg_temp.assert_ok(:'sale'=:'replay' AND (:'current_state'::jsonb->>'sales')::numeric=2500 AND (:'current_state'::jsonb->>'profit')::numeric=500 AND :'current_state'::jsonb->>'request' IS NULL AND :'current_state'::jsonb->>'version'='4','Posted sale, gross margin or single-use approval failed');
SELECT business.control_access(:'sub','collections',jsonb_build_object('operationId',gen_random_uuid(),'action','follow','version',0,'note','Test reminder','source',:'sale','party',:'ag','staff',:'actor','due',:'today','promisedOn',:'today'::date+1,'promise','450','balance','2500','escalate',false));
SELECT pg_temp.assert_ok(EXISTS(SELECT FROM jsonb_array_elements(business.control_access(:'sub','collections','{"action":"list"}')->'rows') r
 WHERE r->>'party'=:'ag' AND (r->>'promisedOn')::date=:'today'::date+1 AND r->>'task' IS NOT NULL),'Reminder not scheduled');
SELECT jsonb_set(jsonb_set(jsonb_set(jsonb_set(:'doc'::jsonb #- '{draft,extraBookings}','{operationId}',to_jsonb(gen_random_uuid())),
'{draft,pnr}','"AGT222"'),'{draft,lines}',jsonb_build_array(:'doc'::jsonb#>'{draft,lines,0}')),'{draft,lines,0,ticketNumber}','"9991234567891"') AS next_sale \gset
-- The consumed exception cannot authorize another receipt. Also reject an amount over a new ceiling.
SELECT pg_temp.held(:'sub',:'next_sale');
SELECT travel.agent_centre(:'sub',:'args'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'action','agent-request','version',4,'ceiling','999.99'));
SET LOCAL app.current_actor_id=:'reviewer';
SELECT travel.agent_centre(:'checker',:'args'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'action','agent-approve','version',5));
SET LOCAL app.current_actor_id=:'actor';
SELECT pg_temp.held(:'sub',:'next_sale');
SELECT travel.agent_centre(:'sub',:'args'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'action','agent-cancel','version',6));
SELECT travel.agent_centre(:'sub',:'args'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'action','agent-request','version',7,'ceiling','1000'));
SET LOCAL app.current_actor_id=:'reviewer';
SELECT travel.agent_centre(:'checker',:'args'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'action','agent-decline','version',8));
SET LOCAL app.current_actor_id=:'actor';
SELECT pg_temp.assert_ok(travel.agent_centre(:'sub',jsonb_build_object('agent',:'ag','action','list'))->>'request' IS NULL,'Declined exception still available');
SELECT travel.agent_centre(:'sub',:'args'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'action','agent-rule','version',9,'rule','open'));
SELECT travel.ticketing_write(:'sub','aal2','agent','create',null,:'next_sale')->>'id' AS second \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'postVoucher',true,'draft',jsonb_build_object(
 'kind','receipt','customerId',:'ag','accountingDate',:'today','businessDate',:'today','currency',:'ccy',
 'payments',jsonb_build_array(
 jsonb_build_object('accountId',:'cash','method','cash','amount','900','currency',:'ccy','valueDate',:'today'),
 jsonb_build_object('accountId',:'bank','method','bank','amount','2000','reference','Agent transfer','currency',:'ccy','valueDate',:'today')),
 'allocations',jsonb_build_array(jsonb_build_object('itemId',:'sale','amount','2500'),jsonb_build_object('itemId',:'second','amount','400')))) AS payment \gset
SELECT travel.ticketing_write(:'sub','aal2','agent','create',null,:'payment')->>'id' AS voucher \gset
SELECT travel.ticketing_write(:'sub','aal2','agent','create',null,:'payment')->>'id' AS again \gset
SELECT travel.agent_centre(:'sub',jsonb_build_object('agent',:'ag','action','list','activity','collections')) AS receipts \gset
SELECT pg_temp.assert_ok(:'receipts'::jsonb#>>'{entries,0,actor}'=(SELECT s->>'name' FROM jsonb_array_elements(business.control_access(:'sub','collections','{"action":"list"}')->'staff') s WHERE s->>'id'=:'actor'),'Missing staff on voucher');
SELECT pg_temp.assert_ok(:'again'=:'voucher' AND (:'receipts'::jsonb->>'sales')::numeric=3500
 AND (:'receipts'::jsonb->>'received')::numeric=2900 AND jsonb_array_length(:'receipts'::jsonb->'entries')=1,'Centre disagrees with voucher');
SELECT pg_temp.assert_ok(jsonb_array_length(travel.agent_centre(:'sub',jsonb_build_object('agent',:'ag','action','list','activity','history'))->'entries')>=6,'Incomplete audit history');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.assert_ok((SELECT count(*) FROM accounting.journal_entries)=:initial+3 AND
 (SELECT sum(remaining) FROM travel.ticket_open_balances(:'t',:'c',:'today') WHERE party_id=:'ag' AND kind='receivable')=600
 AND (SELECT sum(amount) FROM finance.ticket_receipt_allocations WHERE document_id=:'voucher')=2900
 AND (SELECT sum(base_debit) FROM accounting.journal_lines WHERE journal_id=(SELECT journal_id FROM travel.ticket_documents WHERE id=:'voucher') AND account_id=:'cash')=900
 AND (SELECT sum(base_debit) FROM accounting.journal_lines WHERE journal_id=(SELECT journal_id FROM travel.ticket_documents WHERE id=:'voucher') AND account_id=:'bank')=2000
 AND NOT EXISTS(SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)),'Unbalanced journals, open items or tender split');
\echo :ccy agent credit holds, review, reminder, two sales and split voucher reconciled
ROLLBACK;
