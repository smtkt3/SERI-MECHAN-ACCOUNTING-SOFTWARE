-- Loaded inside receipt-permissions.mjs's guarded BEGIN/ROLLBACK on a socket-only restore.
\if :{?receipt_permissions_rehearsal}
\else
\quit 1
\endif
SET LOCAL jit=off;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='45s';
SELECT l.tenant_id AS t,l.company_id AS c,m.user_id AS actor,i.subject AS sub,
 v.policy_payload#>>'{ticketDirectSaleV1,branchIds,0}' AS branch
 FROM config.local_ticket_source_policies l JOIN config.accounting_policy_versions v ON v.id=l.policy_id
 JOIN platform.company_memberships m ON (m.tenant_id,m.company_id)=(l.tenant_id,l.company_id)
 JOIN platform.external_identities i ON i.user_id=m.user_id
 WHERE v.status='approved' AND m.status='active' AND m.user_id=platform.company_owner(l.tenant_id,l.company_id)
 AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'identity.role.assign')
 ORDER BY m.user_id LIMIT 1 \gset
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';

-- Same separate synthetic identity and temporary role as staff-off-setup.psql.
SELECT a.user_id AS maker,i.subject AS staff_sub FROM platform.role_assignments a
 JOIN platform.external_identities i ON i.user_id=a.user_id
 JOIN platform.company_memberships m ON (m.tenant_id,m.company_id,m.user_id)=(a.tenant_id,a.company_id,a.user_id)
 WHERE a.company_id=:'c' AND a.status='active' AND m.status='active'
 AND travel.receipt_reviewer(:'t',:'c',a.user_id,i.subject,:'actor','{}',0)
 ORDER BY (accounting.workflow_actor_has(:'t',:'c',a.user_id,i.subject,'accounting.journal.approve')) DESC,a.user_id LIMIT 1 \gset
INSERT INTO platform.branch_memberships(id,tenant_id,company_id,branch_id,company_membership_id,user_id,updated_at)
 SELECT gen_random_uuid(),tenant_id,company_id,:'branch',id,user_id,now()
 FROM platform.company_memberships WHERE (tenant_id,company_id,user_id)=(:'t',:'c',:'maker') ON CONFLICT DO NOTHING;
INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,assigned_by_user_id,updated_at)
 SELECT gen_random_uuid(),a.tenant_id,:'maker',a.role_id,'tenant',:'actor',now()
 FROM platform.role_assignments a JOIN platform.roles r ON r.id=a.role_id
 WHERE a.user_id=:'actor' AND a.tenant_id=:'t' AND a.scope_level='tenant'
 AND r.code IN ('workspace_demo_administrator','bd_workspace_administrator') AND a.status='active'
 AND NOT EXISTS (SELECT FROM platform.role_assignments r2 WHERE r2.tenant_id=:'t'
   AND r2.role_id=a.role_id AND r2.user_id=:'maker' AND r2.status='active');

CREATE FUNCTION pg_temp.must(ok boolean,step text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Receipt permissions check failed at %',step; END IF;
END $$;
CREATE FUNCTION pg_temp.no_access(sub text,mode text,request jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.receipt_permissions(sub,'aal2','qa',mode,request);
 RAISE EXCEPTION 'Staff unexpectedly allowed %',mode;
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
CREATE FUNCTION pg_temp.verify_policy(draft jsonb,expected text DEFAULT NULL,prior jsonb DEFAULT NULL)
 RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.check_receipt_policy(platform.current_tenant_id(),platform.current_company_id(),
   platform.current_actor_id(),draft,prior);
 IF expected IS NOT NULL THEN RAISE EXCEPTION 'Receipt unexpectedly allowed, expected %',expected; END IF;
EXCEPTION WHEN check_violation THEN
 IF SQLERRM IS DISTINCT FROM expected THEN RAISE; END IF;
END $$;
CREATE FUNCTION pg_temp.rule(subject text,user_id uuid,mode text,days_back int DEFAULT 0,days_ahead int DEFAULT 0,
 first_day date DEFAULT NULL,last_day date DEFAULT NULL,grants jsonb DEFAULT '[]')
 RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE target jsonb:=jsonb_build_object('userId',user_id); prev jsonb; saved jsonb; body jsonb;
BEGIN
 prev:=travel.receipt_permissions(subject,'aal2','qa','read',target);
 body:=target||jsonb_build_object('operationId',gen_random_uuid(),'version',prev->'version','mode',mode,
  'pastDays',days_back,'futureDays',days_ahead,'from',first_day,'to',last_day,'losses',grants);
 saved:=travel.receipt_permissions(subject,'aal2','qa','save',body);
 PERFORM pg_temp.must((saved->>'version')::int=(prev->>'version')::int+1 AND saved->>'mode'=mode,
   'saved mode and version');
 IF mode='today' THEN
  PERFORM pg_temp.must(travel.receipt_permissions(subject,'aal2','qa','save',body)->>'version'=saved->>'version',
   'configuration retry increments version only once');
  BEGIN
   PERFORM travel.receipt_permissions(subject,'aal2','qa','save',body||'{"mode":"full"}');
   RAISE EXCEPTION 'Operation id reused for different policy';
  EXCEPTION WHEN unique_violation THEN
   IF SQLERRM<>'RECEIPT_PERMISSION_CONFLICT' THEN RAISE; END IF;
  END;
  BEGIN
   PERFORM travel.receipt_permissions(subject,'aal2','qa','save',body||jsonb_build_object('operationId',gen_random_uuid()));
   RAISE EXCEPTION 'Concurrent outdated save accepted';
  EXCEPTION WHEN unique_violation THEN
   IF SQLERRM<>'RECEIPT_PERMISSION_CONFLICT' THEN RAISE; END IF;
  END;
  BEGIN
   PERFORM travel.receipt_permissions(subject,'aal2','qa','save',body||jsonb_build_object('operationId',gen_random_uuid(),
    'version',saved->'version','mode','range','from',current_date,'to',current_date-1));
   RAISE EXCEPTION 'Inverted date range accepted';
  EXCEPTION WHEN check_violation THEN
   IF SQLERRM<>'RECEIPT_PERMISSION_INVALID' THEN RAISE; END IF;
  END;
 END IF;
 RETURN saved;
END $$;
SELECT jsonb_build_object('kind','sale','accountingDate',current_date,'businessDate',current_date,'travelDate',current_date+1,
 'bookingType','FIT','lines',jsonb_build_array(jsonb_build_object('category','adult','cost','8','sell','10','supplierTax','0'))) AS example \gset
SELECT :'example'::jsonb||jsonb_build_object('accountingDate',current_date-1,'businessDate',current_date-1) AS past,
 :'example'::jsonb||jsonb_build_object('accountingDate',current_date+1,'businessDate',current_date+1) AS future \gset
SET LOCAL ROLE erp_app_runtime;
SELECT travel.receipt_permissions(:'sub','aal2','qa','self','{}') AS owner \gset
SELECT pg_temp.must(:'actor'<>:'maker' AND :'sub'<>:'staff_sub' AND (:'owner'::jsonb->>'owner')::boolean
 AND (:'owner'::jsonb->>'today')::date=current_date,'distinct owner and local day');
SELECT pg_temp.rule(:'sub',:'maker','today') AS today_only \gset
SET LOCAL app.current_actor_id=:'maker';
SELECT travel.receipt_permissions(:'staff_sub','aal2','qa','self','{}') AS staff \gset
SELECT pg_temp.must(:'staff'::jsonb->>'owner'='false' AND :'staff'::jsonb->>'mode'='today'
 AND (:'staff'::jsonb->>'today')::date=current_date,'staff today only');
SELECT pg_temp.no_access(:'staff_sub','read',jsonb_build_object('userId',:'actor'));
SELECT pg_temp.no_access(:'staff_sub','save',jsonb_build_object('userId',:'maker','operationId',gen_random_uuid(),
 'version',:'today_only'::jsonb->'version','mode','full','pastDays',0,'futureDays',0,'losses','[]'::jsonb));
RESET ROLE;
SELECT pg_temp.verify_policy(:'example');
SELECT pg_temp.verify_policy(:'past','RECEIPT_ENTRY_DATE');
-- Historic details can be corrected on the original day. Moving the entry outside the user's window is denied.
SELECT pg_temp.verify_policy(:'past'::jsonb||'{"notes":"Corrected passenger spelling"}',NULL,:'past');
SELECT pg_temp.verify_policy(:'future','RECEIPT_ENTRY_DATE',:'past');
SET LOCAL app.current_actor_id=:'actor';
SELECT pg_temp.verify_policy(:'past');
SELECT pg_temp.verify_policy(:'future');
SET LOCAL app.current_actor_id=:'maker';
SELECT pg_temp.verify_policy(:'future','RECEIPT_ENTRY_DATE');

SET LOCAL app.current_actor_id=:'actor';
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.rule(:'sub',:'maker','limited',2,1) AS limited \gset
SET LOCAL app.current_actor_id=:'maker';
RESET ROLE;
SELECT pg_temp.verify_policy(:'example'::jsonb||jsonb_build_object('accountingDate',current_date-2,'businessDate',current_date-2));
SELECT pg_temp.verify_policy(:'future');
SELECT pg_temp.verify_policy(:'example'::jsonb||jsonb_build_object('accountingDate',current_date-3,'businessDate',current_date-3),'RECEIPT_ENTRY_DATE');
SELECT pg_temp.verify_policy(:'example'::jsonb||jsonb_build_object('accountingDate',current_date+2,'businessDate',current_date+2),'RECEIPT_ENTRY_DATE');

SET LOCAL app.current_actor_id=:'actor';
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.rule(:'sub',:'maker','range',0,0,current_date-1,current_date) AS ranged \gset
SET LOCAL app.current_actor_id=:'maker';
RESET ROLE;
SELECT pg_temp.verify_policy(:'past');
SELECT pg_temp.verify_policy(:'example');
SELECT pg_temp.verify_policy(:'future','RECEIPT_ENTRY_DATE');
SELECT pg_temp.verify_policy(:'example'::jsonb||jsonb_build_object('accountingDate',current_date-2,'businessDate',current_date-2),'RECEIPT_ENTRY_DATE');
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.rule(:'sub',:'maker','full') AS unrestricted \gset
SELECT pg_temp.must(jsonb_array_length(:'unrestricted'::jsonb->'history')>=3 AND
 travel.receipt_permissions(:'sub','aal2','qa','self','{}')->>'mode'=:'owner'::jsonb->>'mode','history and unchanged owner mode');
SET LOCAL app.current_actor_id=:'maker';
RESET ROLE;
SELECT pg_temp.verify_policy(:'past');
SELECT pg_temp.verify_policy(:'future');
SELECT pg_temp.must((SELECT count(*)=:'initial'::int FROM accounting.journal_entries),'dates do not generate postings');
-- NEXT PHASE
-- Counts apply to all issued rows on the receipt. A second source cannot reset the limit.
CREATE FUNCTION pg_temp.tickets(n int,price text DEFAULT '10',split boolean DEFAULT false)
 RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_agg(jsonb_build_object('passenger','QA passenger '||i,'ticketNumber',(9991000600000+i)::text,
   'carrier','MH','issuer','999','category','adult','sell',price,'cost','10','supplierTax','0')
   || CASE WHEN split THEN jsonb_build_object('bookingIndex',i%2) ELSE '{}'::jsonb END ORDER BY i)
 FROM generate_series(1,n) i
$$;
SELECT :'example'::jsonb||jsonb_build_object('sourceId',gen_random_uuid(),
 'extraBookings',jsonb_build_array(jsonb_build_object('sourceId',gen_random_uuid()))) AS two_sources \gset
SELECT pg_temp.verify_policy(:'example'::jsonb||jsonb_build_object('lines',pg_temp.tickets(9)));
SELECT pg_temp.verify_policy(:'example'::jsonb||jsonb_build_object('lines',pg_temp.tickets(10)),'RECEIPT_TICKET_LIMIT');
SELECT pg_temp.verify_policy(:'two_sources'::jsonb||jsonb_build_object('lines',pg_temp.tickets(10,'10',true)),'RECEIPT_TICKET_LIMIT');
SELECT :'two_sources'::jsonb||jsonb_build_object('bookingType','GROUP','groupName','QA tour') AS grp \gset
SELECT pg_temp.verify_policy(:'grp'::jsonb||jsonb_build_object('lines',pg_temp.tickets(250,'10',true)));
SELECT pg_temp.verify_policy(:'grp'::jsonb||jsonb_build_object('lines',pg_temp.tickets(251,'10',true)),'RECEIPT_TICKET_LIMIT');
SELECT pg_temp.verify_policy(:'example'::jsonb||jsonb_build_object('lines',
 jsonb_set(pg_temp.tickets(2),'{1,ticketNumber}','"9991000600001"')),'RECEIPT_NUMBER_REPEAT');
-- NEXT PHASE
-- Use the real runtime gateway in addition to direct boundary checks.
SET LOCAL app.current_actor_id=:'actor';
SELECT id AS bank FROM accounting.accounts WHERE company_id=:'c' AND code='1111' \gset
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_write(:'sub','aal2','qa','party-create',NULL,jsonb_build_object('operationId',gen_random_uuid(),
 'kind','supplier','code','QARPSUP','name','QA loss supplier','termsDays',0,'autoCreatePayable',true))->>'id' AS supplier \gset
SELECT travel.ticket_master(:'sub','aal2','qa','create',jsonb_build_object('operationId',gen_random_uuid(),
 'kind','source','code','QA-RP','name','QA loss source','active',true,'details',jsonb_build_object('supplierId',:'supplier')))->>'id' AS source \gset
SELECT travel.ticket_master(:'sub','aal2','qa','create',jsonb_build_object('operationId',gen_random_uuid(),
 'kind','source','code','QA-RP2','name','QA other source','active',true,'details',jsonb_build_object('supplierId',:'supplier')))->>'id' AS other \gset
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS pricing \gset
SET LOCAL app.operating_branch=:'branch';
SELECT travel.ticketing_write(:'sub','aal2','qa','party-create',NULL,jsonb_build_object('operationId',gen_random_uuid(),
 'kind','direct','code','QARPBUY','name','QA receipt buyer','active',true,'termsDays',0,'phone','01700000000'))->>'id' AS buyer \gset
SET LOCAL app.operating_branch='';
SELECT jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
 'draft',jsonb_build_object('kind','sale','customerId',:'buyer','branchId',:'branch','sourceId',:'source',
  'accountingDate',:'today','businessDate',:'today','travelDate',current_date+1,'currency',:'ccy','pnr','QRP250',
  'sector','KUL/DAC/KUL','purchaseSource','QA loss source','settlement','supplier_credit','issuedByStaff','QA operator',
  'bookingType','GROUP','groupName','QA winter tour','customerPhone',
  CASE WHEN :'bd'::boolean THEN '+8801700000000' ELSE '+601700000000' END,
  'lines',pg_temp.tickets(250,'9')),
 'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
   jsonb_build_object('accountId',:'bank','method','bank','amount','2250.0000','currency',:'ccy','valueDate',:'today','reference','QA-RP-DEPOSIT')))) AS booking \gset
CREATE FUNCTION pg_temp.refuse(sub text,body jsonb,expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.ticketing_write(sub,'aal2','qa','create',NULL,body);
 RAISE EXCEPTION 'Posting unexpectedly succeeded, expected %',expected;
EXCEPTION WHEN check_violation THEN
 IF SQLERRM IS DISTINCT FROM expected THEN RAISE; END IF;
END $$;
-- A positive margin on one passenger cannot conceal the loss on another.
SELECT jsonb_set(:'booking'::jsonb->'draft','{lines}',jsonb_set(pg_temp.tickets(2,'9'),'{1,sell}','"15"')) AS mixed \gset
SELECT pg_temp.refuse(:'sub',:'booking','RECEIPT_BELOW_COST');
SET LOCAL app.current_actor_id=:'maker';
SELECT pg_temp.refuse(:'staff_sub',jsonb_set(:'booking','{draft,lines}',pg_temp.tickets(251)),'RECEIPT_TICKET_LIMIT');
SELECT pg_temp.refuse(:'staff_sub',:'booking','RECEIPT_BELOW_COST');
RESET ROLE;
SELECT pg_temp.verify_policy(:'mixed','RECEIPT_BELOW_COST');
SELECT pg_temp.verify_policy(jsonb_set(:'booking'::jsonb->'draft','{lines}',pg_temp.tickets(1)));
SELECT pg_temp.must((SELECT count(*)=:'initial'::int FROM accounting.journal_entries),'denials created no journals');
-- NEXT PHASE
-- The owner can permit only a specific named staff member and source. Inclusive date windows
-- of 365 days are valid. 366 days, duplicates and bogus source IDs are invalid.
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL ROLE erp_app_runtime;
CREATE FUNCTION pg_temp.bad_grant(subject text,staff uuid,grants jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.rule(subject,staff,'full',0,0,NULL,NULL,grants);
 RAISE EXCEPTION 'Invalid loss grant accepted';
EXCEPTION WHEN check_violation THEN
 IF SQLERRM<>'RECEIPT_PERMISSION_INVALID' THEN RAISE; END IF;
END $$;
SELECT jsonb_build_array(jsonb_build_object('sourceId',:'source','from',current_date,'to',current_date+364,
 'maxAmount','250.0000','maxPercent','10.0000')) AS limits \gset
SELECT pg_temp.bad_grant(:'sub',:'maker',jsonb_set(:'limits','{0,to}',to_jsonb(current_date+365)));
SELECT pg_temp.bad_grant(:'sub',:'maker',jsonb_set(:'limits','{0,sourceId}',to_jsonb(gen_random_uuid())));
SELECT pg_temp.bad_grant(:'sub',:'maker',:'limits'::jsonb||:'limits'::jsonb);
SELECT pg_temp.rule(:'sub',:'maker','full',0,0,NULL,NULL,:'limits') AS granted \gset
SELECT pg_temp.must(:'granted'::jsonb->'losses'=:'limits'::jsonb AND :'granted'::jsonb#>>'{history,0,lossCount}'='1'
 AND EXISTS(SELECT FROM jsonb_array_elements(:'granted'::jsonb->'sources') x WHERE x->>'id'=:'source'),
 'specific source in grant and audit trail');
SELECT pg_temp.refuse(:'sub',:'booking','RECEIPT_BELOW_COST');
SET LOCAL app.current_actor_id=:'maker';
SELECT pg_temp.must(travel.receipt_permissions(:'staff_sub','aal2','qa','self','{}')->'losses'=:'limits'::jsonb,
 'staff access reflects new grant');
RESET ROLE;
SELECT :'booking'::jsonb->'draft' AS draft \gset
SELECT pg_temp.verify_policy(:'draft');
SELECT pg_temp.verify_policy(jsonb_set(:'draft','{sourceId}',to_jsonb(:'other'::uuid)),'RECEIPT_BELOW_COST');
SELECT pg_temp.verify_policy(jsonb_set(:'draft','{lines}',pg_temp.tickets(1,'8.99')),'RECEIPT_BELOW_COST');
SELECT pg_temp.verify_policy(jsonb_set(:'draft','{lines}',pg_temp.tickets(250,'18')));
SELECT pg_temp.verify_policy(:'draft'::jsonb||jsonb_build_object('lines',jsonb_build_array(
 (:'draft'::jsonb#>'{lines,0}')||'{"sell":"2749.00","cost":"3000.00"}'::jsonb)),'RECEIPT_BELOW_COST');
-- A second source with the same supplier must be permitted separately.
SELECT pg_temp.verify_policy(:'draft'::jsonb||jsonb_build_object('lines',pg_temp.tickets(2,'9',true),
 'extraBookings',jsonb_build_array(jsonb_build_object('sourceId',:'other'))),'RECEIPT_BELOW_COST');
SELECT pg_temp.verify_policy(:'draft'::jsonb||jsonb_build_object('accountingDate',current_date-1,
 'businessDate',current_date-1),'RECEIPT_BELOW_COST');
SELECT pg_temp.verify_policy(:'draft'::jsonb||jsonb_build_object('accountingDate',current_date+365,
 'businessDate',current_date+365),'RECEIPT_BELOW_COST');
SELECT pg_temp.must((SELECT count(*)=:'initial'::int FROM accounting.journal_entries),'exceptions did not post anything');
-- Revocation and expiry are checked at posting, including backdated sales.
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.rule(:'sub',:'maker','full') AS revoked \gset
SET LOCAL app.current_actor_id=:'maker';
SELECT pg_temp.refuse(:'staff_sub',:'booking','RECEIPT_BELOW_COST');
SET LOCAL app.current_actor_id=:'actor';
SELECT pg_temp.rule(:'sub',:'maker','full',0,0,NULL,NULL,
 jsonb_set(jsonb_set(:'limits','{0,from}',to_jsonb(current_date-2)),'{0,to}',to_jsonb(current_date-1))) AS expired \gset
RESET ROLE;
SET LOCAL app.current_actor_id=:'maker';
SELECT pg_temp.verify_policy(:'draft'::jsonb||jsonb_build_object('accountingDate',current_date-1),'RECEIPT_BELOW_COST');
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.rule(:'sub',:'maker','full',0,0,NULL,NULL,:'limits') AS renewed \gset
RESET ROLE;
-- NEXT PHASE
SET LOCAL app.current_actor_id=:'actor';
SELECT jsonb_build_object('from',current_date,'to',current_date) AS period \gset
SELECT coalesce((travel.dashboard_sales_insights(:'t',:'c',current_date)#>>'{weekly,groupTickets}')::int,0) AS chart_before \gset
-- Take deltas so pre-existing transactions can never satisfy the expected movement.
CREATE TEMP VIEW receipt_reports WITH (security_invoker=true) AS
WITH p AS (@report(profit-loss)), b AS (@report(balance-sheet)), cb AS (@report(cash-book)),
  rp AS (@report(receipts-and-payments)), f AS (@report(statements)), tb AS (@report(trial))
SELECT (SELECT coalesce(sum((x->>'closing')::numeric),0) FROM p,jsonb_array_elements(p.items) x) AS pl,
  (SELECT coalesce(jsonb_object_agg(x->>'accountId',x->>'closing'),'{}') FROM b,jsonb_array_elements(b.items) x) AS bs,
  (cb.totals->>'received')::numeric AS received, (cb.totals->>'paid')::numeric AS paid,
  (rp.totals->>'received')::numeric AS rp_in, (rp.totals->>'paid')::numeric AS rp_out,
  (f.current->>'cashClosing')::numeric AS flow, (f.current->>'cashDifference')::numeric AS flow_diff,
  (f.current->>'positionDifference')::numeric AS bs_diff,
  (tb.totals->>'periodDebit')::numeric AS dr,(tb.totals->>'periodCredit')::numeric AS cr
FROM cb,rp,f,tb;
GRANT SELECT ON pg_temp.receipt_reports TO erp_app_runtime;
SET LOCAL ROLE erp_app_runtime;
SELECT v.* FROM pg_temp.receipt_reports v \gset old_
SELECT pg_temp.must(:'old_dr'::numeric=:'old_cr'::numeric
  AND :'old_flow_diff'::numeric=0 AND :'old_bs_diff'::numeric=0,'opening trial balance and financial statements');
SELECT travel.receipt_permissions(:'sub','aal2','qa','report',:'period') AS loss_before,
 travel.ticket_issuance_summary(:'sub',current_date,:'branch','GROUP') AS summary_before \gset
SET LOCAL app.current_actor_id=:'maker';
SELECT pg_temp.no_access(:'staff_sub','report',:'period');
SELECT travel.ticketing_write(:'staff_sub','aal2','qa','create',NULL,:'booking') AS issued \gset
SELECT :'issued'::jsonb->>'id' AS sale \gset
SELECT pg_temp.must(travel.ticketing_write(:'staff_sub','aal2','qa','create',NULL,:'booking')->>'id'=:'sale',
 'staff sale replay');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET LOCAL app.current_actor_id=:'actor';
SELECT id AS ar FROM finance.current_ticket_open_items WHERE document_id=:'sale' AND company_id=:'c'
 AND kind='receivable' AND party_id=:'buyer' AND amount=2250 \gset
SELECT id AS bill,control_account_id AS payable FROM finance.current_ticket_open_items WHERE document_id=:'sale'
 AND company_id=:'c' AND kind='payable' AND party_id=:'supplier' AND amount=2500 \gset
SELECT pg_temp.must((SELECT count(*)=:'initial'::int+2 FROM accounting.journal_entries)
 AND NOT EXISTS(SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit))
 AND (SELECT sum(base_debit)=2250 AND sum(base_credit)=2250 FROM accounting.journal_lines
   WHERE subledger_id=:'ar' AND subledger_type='ticket_customer')
 AND (SELECT sum(base_credit)=2500 AND sum(base_debit)=0 FROM accounting.journal_lines
   WHERE account_id=:'payable' AND subledger_id=:'bill' AND subledger_type='ticket_supplier')
 AND (SELECT sum(amount)=2250 FROM finance.dated_ticket_allocations WHERE item_id=:'ar'),
 'two balanced journals, customer receipts, supplier liability and allocation');
SELECT travel.ticket_statement(:'t',:'c',:'buyer',current_date,current_date,current_date,NULL) AS customer,
 travel.ticket_statement(:'t',:'c',:'supplier',current_date,current_date,current_date,NULL) AS vendor,
 travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true)->'reconciliation' AS controls,
 travel.dashboard_sales_insights(:'t',:'c',current_date)#>>'{weekly,groupTickets}' AS chart_after \gset
SELECT pg_temp.must((:'customer'::jsonb->>'activityCredit')::numeric=2250 AND (:'customer'::jsonb->>'activityDebit')::numeric=2250
 AND (:'customer'::jsonb#>>'{party,balance}')::numeric=0 AND (:'vendor'::jsonb->>'activityCredit')::numeric=2500
 AND (:'vendor'::jsonb#>>'{party,balance}')::numeric=2500 AND (:'controls'::jsonb->>'arDifference')::numeric=0
 AND (:'controls'::jsonb->>'apDifference')::numeric=0 AND :'chart_after'::int-:'chart_before'::int=250,
 'customer and supplier statements, dashboard ticket counts and control balances');
SET LOCAL ROLE erp_app_runtime;
SELECT travel.receipt_permissions(:'sub','aal2','qa','report',:'period') AS loss_after,
 travel.ticket_issuance_summary(:'sub',current_date,:'branch','GROUP') AS summary_after,
 travel.sale_receipt_register(:'sub',jsonb_build_object('customerId',:'buyer')) AS history,
 travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS doc,
 travel.supplier_centre(:'sub',jsonb_build_object('action','list','supplier',:'supplier')) AS centre \gset
SELECT pg_temp.must((:'loss_after'::jsonb->>'unread')::int=(:'loss_before'::jsonb->>'unread')::int+1
 AND (SELECT count(*)=1 AND bool_and(x->>'sourceId'=:'source' AND x->>'userId'=:'maker'
   AND (x->>'loss')::numeric=250 AND (x->>'tickets')::int=250 AND (x->>'cost')::numeric=2500
   AND (x->>'selling')::numeric=2250 AND x->>'number'=:'doc'::jsonb#>>'{document,documentNumber}')
  FROM jsonb_array_elements(:'loss_after'::jsonb->'items') x WHERE x->>'documentId'=:'sale'),
 'loss report and one owner alert after replay');
SELECT pg_temp.must(:'doc'::jsonb#>>'{document,status}'='posted' AND (:'doc'::jsonb#>>'{saleItem,remaining}')::numeric=0
 AND (:'doc'::jsonb#>>'{receiptEdit,collected}')::numeric=2250 AND (:'centre'::jsonb#>>'{totals,due}')::numeric=2500
 AND (:'summary_after'::jsonb->>'total')::int-(:'summary_before'::jsonb->>'total')::int=250
 AND :'history'::jsonb->>'total'='1' AND :'history'::jsonb#>>'{items,0,id}'=:'sale'
 AND jsonb_array_length(:'history'::jsonb#>'{items,0,tickets}')=250
 AND (:'history'::jsonb#>>'{items,0,cost}')::numeric=2500 AND (:'history'::jsonb#>>'{items,0,selling}')::numeric=2250
 AND (:'history'::jsonb#>>'{items,0,collected}')::numeric=2250 AND (:'history'::jsonb#>>'{items,0,outstanding}')::numeric=0,
 'posted receipt, history, amount, customer balance, supplier due and issuance summary');
SELECT pg_temp.must(dr=cr AND dr-:'old_dr'::numeric=7000 AND flow_diff=0 AND bs_diff=0 AND pl-:'old_pl'::numeric=250
 AND (bs->>:'payable')::numeric=-2500 AND (bs->>:'bank')::numeric-coalesce((:'old_bs'::jsonb->>:'bank')::numeric,0)=2250
 AND received-:'old_received'::numeric=2250 AND paid=:'old_paid'::numeric
 AND rp_in-:'old_rp_in'::numeric=2250 AND rp_out=:'old_rp_out'::numeric AND flow-:'old_flow'::numeric=2250,
 'trial balance, P&L, balance sheet, cash book, receipts and payments, cash flow') FROM pg_temp.receipt_reports;

-- Acknowledgement affects only the owner's inbox, never the debit, credit or report.
SELECT jsonb_build_object('ids',jsonb_agg(x->>'id')) AS acknowledgements
 FROM jsonb_array_elements(:'loss_after'::jsonb->'items') x WHERE x->>'documentId'=:'sale' \gset
SELECT pg_temp.must((travel.receipt_permissions(:'sub','aal2','qa','report','{}')->>'eligible')::boolean
 AND (:'loss_after'::jsonb->>'total')::int=(:'loss_before'::jsonb->>'total')::int+1
 AND (:'loss_after'::jsonb->>'loss')::numeric-(:'loss_before'::jsonb->>'loss')::numeric=250,
 'owner report count and loss totals');
SET LOCAL app.current_actor_id=:'maker';
SELECT pg_temp.no_access(:'staff_sub','ack',:'acknowledgements');
SET LOCAL app.current_actor_id=:'actor';
SELECT pg_temp.must(travel.receipt_permissions(:'sub','aal2','qa','ack',:'acknowledgements')->>'unread'=:'loss_before'::jsonb->>'unread','read one');
SELECT pg_temp.must(travel.receipt_permissions(:'sub','aal2','qa','ack',:'acknowledgements')->>'unread'=:'loss_before'::jsonb->>'unread','ack replay');
SELECT pg_temp.must(travel.receipt_permissions(:'sub','aal2','qa','report',:'period')->>'total'=:'loss_after'::jsonb->>'total','marked read still reported');
