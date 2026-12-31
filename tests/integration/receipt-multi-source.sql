-- psql, disposable copies of the two enrolled local workspaces only.
\set ON_ERROR_STOP on
BEGIN;
SELECT current_database()='seri_bd_development' AS bd \gset
\if :bd
SET LOCAL TIME ZONE 'Asia/Dhaka';
\set ccy BDT
\else
SET LOCAL TIME ZONE 'Asia/Kuala_Lumpur';
\set ccy MYR
\endif
SELECT current_date AS today, count(*) AS initial FROM accounting.journal_entries \gset
SELECT m.tenant_id as t,m.company_id as c,m.user_id as actor,i.subject as sub,
  v.policy_payload#>>'{ticketDirectSaleV1,branchIds,0}' AS branch,s.id AS source FROM platform.company_memberships m
  join platform.external_identities i on m.user_id=i.user_id
  join config.voucher_posting_rules vr on vr.company_id=m.company_id and vr.authority_ref='owner-managed-v1:'||m.user_id::text
  join config.accounting_policy_versions v on v.company_id=m.company_id and v.status='approved'
  join travel.ticket_master_entries s on s.company_id=m.company_id and s.kind='source' and v.policy_payload#>'{ticketDirectSaleV1,sources}' ? s.id::text
  WHERE EXISTS(SELECT 1 FROM config.local_receipt_corrections k WHERE k.tenant_id=m.tenant_id AND k.company_id=m.company_id) AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'travel.ticketing.post') AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.journal.post') limit 1 \gset
SELECT account_id as bank FROM config.ticketing_cash_accounts WHERE method='bank' LIMIT 1 \gset
SELECT account_id as cash FROM config.ticketing_cash_accounts WHERE method='cash' LIMIT 1 \gset
SELECT :'bd'::boolean AND NOT EXISTS (
  SELECT FROM travel.ticket_master_entries s
  JOIN config.accounting_policy_versions v ON v.company_id=s.company_id AND v.status='approved'
  WHERE s.company_id=:'c' AND s.kind='source' AND s.active AND s.id<>:'source'
    AND v.policy_payload#>'{ticketDirectSaleV1,sources}' ? s.id::text
) AS needs_source \gset
\if :needs_source
-- Provision a second test-only supplier in a new version. No original policy payload is changed.
SELECT gen_random_uuid() AS second_supplier,gen_random_uuid() AS second_source \gset
INSERT INTO travel.ticket_parties(id,tenant_id,company_id,kind,code,name,terms_days)
VALUES(:'second_supplier',:'t',:'c','supplier','QA-SECOND','Rehearsal second supplier',7);
INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,created_by,correlation,operation_id,fingerprint)
VALUES (:'second_source',:'t',:'c','source','QA-SECOND','Second QA source',:'actor','multi-booking',gen_random_uuid(),repeat('a',64));
UPDATE config.accounting_policy_versions SET status='superseded',effective_to=current_date-1,updated_at=now() WHERE company_id=:'c' AND status='approved' AND effective_from<current_date;
INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at,policy_payload)
 SELECT gen_random_uuid(),tenant_id,company_id,profile_id,policy_version+1,'approved',current_date,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,now(),professional_approval_ref,now(),jsonb_set(policy_payload,ARRAY['ticketDirectSaleV1','sources',:'second_source'],jsonb_build_object('supplierId',:'second_supplier','reference','confirmed_ticket_digest_v1'))
 FROM config.accounting_policy_versions WHERE company_id=:'c' AND status='superseded' AND effective_to=current_date-1;
UPDATE config.company_financial_profiles f SET policy_payload=v.policy_payload,current_policy_version=v.policy_version,version=f.version+1,updated_at=now()
 FROM config.accounting_policy_versions v WHERE f.id=v.profile_id AND v.company_id=:'c' AND v.status='approved';
\endif
SELECT coalesce((SELECT s.id FROM travel.ticket_master_entries s join config.accounting_policy_versions v on v.company_id=s.company_id and v.status='approved'
  WHERE s.company_id=:'c' AND s.kind='source' AND s.active AND v.policy_payload#>'{ticketDirectSaleV1,sources}' ? s.id::text AND s.id<>:'source' LIMIT 1),:'source') AS other \gset
-- Bind the disposable operator to the issuing branch. This also exercises the
-- same branch restriction that applies to a staff member outside company view.
INSERT INTO platform.branch_memberships(id,tenant_id,company_id,branch_id,company_membership_id,user_id,updated_at)
  SELECT gen_random_uuid(),tenant_id,company_id,:'branch',id,user_id,now()
  FROM platform.company_memberships WHERE (tenant_id,company_id,user_id)=(:'t',:'c',:'actor')
  ON CONFLICT DO NOTHING;
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
-- The fixture supplies manual amounts, independent of the restored owner's preference.
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS manual_option \gset
SELECT travel.ticketing_read(:'sub','aal2','lookups',null,'{}') AS directory \gset
SELECT jsonb_array_length(:'directory'::jsonb->'branches')=1 AND :'directory'::jsonb#>>'{branches,0,id}'=:'branch' AS assigned \gset
\if :assigned
\echo Staff lookup contains only assigned branch
\else
\quit 1
\endif
SELECT travel.ticket_issuance_summary(:'sub',current_date,null)->>'total' AS issued_before \gset

select travel.ticketing_write(:'sub','aal2','create-check','party-create',null,jsonb_build_object('operationId',gen_random_uuid(),
  'kind','direct','code','SVCFIXTURE','name','Service Example','termsDays',0,'phone','01700000000'))->>'id' as customer \gset

-- Run entirely inside an isolated, rollback-only test transaction.
SELECT travel.cash_customer_matches(:'sub', CASE WHEN :'bd'::boolean THEN '+8801700000000' ELSE '+601700000000' END, 'phone')
    ->'items' @> jsonb_build_array(jsonb_build_object('id',:'customer')) AS correct_market \gset
\if :correct_market
\echo Local and international phone keys match
\else
\quit 1
\endif

SELECT jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
  'draft', jsonb_build_object('kind','sale','customerId',:'customer','branchId',:'branch','sourceId',:'source',
    'accountingDate',:'today','businessDate',:'today','travelDate',(:'today'::date+1),'currency',:'ccy','pnr','GRP123',
    'sector','KUL/DAC/KUL','purchaseSource','Test supplier','settlement','supplier_credit','issuedByStaff','Group tester',
    'bookingType','GROUP','groupName','Winter tour','customerPhone','+60123456789','secondaryPhone','+8801712345678',
    'extraBookings',jsonb_build_array(jsonb_build_object('sourceId',:'other','sector','DAC/KUL','pnr','TRP222','travelDate',(:'today'::date+10),'purchaseSource','Other')),
    'lines',(SELECT jsonb_agg(jsonb_build_object('passenger','Passenger '||n,'bookingIndex',CASE WHEN n<=100 THEN 0 ELSE 1 END,'ticketNumber',(9991000000000+n)::text,
      'carrier','MH','issuer','999','category','adult','sell','10','cost','8','supplierTax','0') ORDER BY n) FROM generate_series(1,250)n)),
  'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
      jsonb_build_object('accountId',:'bank','method','bank','amount','600.0000','currency',:'ccy','valueDate',:'today','reference','Test only'),
      jsonb_build_object('accountId',:'cash','method','cash','amount','400.0000','currency',:'ccy','valueDate',:'today')))) AS booking \gset

CREATE FUNCTION pg_temp.must_reject(sub text, doc jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM travel.ticketing_write(sub,'aal2','receipt-negative','create',null,doc);
  RAISE EXCEPTION 'Invalid ticket accepted';
EXCEPTION WHEN check_violation OR insufficient_privilege OR unique_violation THEN RETURN;
END $$;
SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking','{draft,extraBookings,0,sourceId}',to_jsonb(gen_random_uuid())));
SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking','{draft,extraBookings,0,pnr}','"TOOLONG"'));
SELECT travel.ticketing_write(:'sub','aal2','group-sale','create',null,:'booking')->>'id' AS sale \gset
SELECT travel.ticketing_write(:'sub','aal2','group-sale','create',null,:'booking')->>'id' AS replay \gset
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d,
 travel.sale_receipt_register(:'sub','{"bookingType":"GROUP","phone":"8801712345678"}') AS reg,
 travel.ticket_issuance_summary(:'sub',current_date,:'branch','GROUP') AS summary,
 travel.ticket_refund(:'sub','aal2','svc','source',:'sale','{}') AS refundable \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS dash,
 travel.dashboard_sales_insights(:'t',:'c',current_date) AS charts \gset
SELECT :'d'::jsonb#>>'{document,status}', :'d'::jsonb#>>'{draft,route}',:'summary'::jsonb->>'total',
 :'reg'::jsonb->>'total',:'d'::jsonb#>>'{document,amount}',:'d'::jsonb#>>'{saleItem,remaining}',:'dash'::jsonb->'reconciliation';
SELECT :'sale'=:'replay' AND :'d'::jsonb#>>'{document,status}'='posted' AND :'d'::jsonb#>>'{document,documentNumber}' IS NOT NULL
 AND :'d'::jsonb#>>'{draft,route}'='KUL/DAC/KUL-MH'
 AND :'reg'::jsonb#>>'{items,0,id}'=:'sale' AND :'reg'::jsonb#>>'{items,0,bookingType}'='GROUP'
 AND :'reg'::jsonb#>>'{items,0,secondaryPhone}'='+8801712345678'
 AND :'reg'::jsonb->>'total'='1' AND jsonb_array_length(:'reg'::jsonb#>'{items,0,tickets}')=250
 AND :'summary'::jsonb#>>'{bookings,GROUP}'='250' AND :'summary'::jsonb#>>'{staff,0,total}'='250'
 AND jsonb_array_length(:'refundable'::jsonb->'tickets')=250 AND :'charts'::jsonb#>>'{weekly,groupTickets}'='250'
 AND (:'d'::jsonb#>>'{document,amount}')::numeric=2500 AND (:'d'::jsonb#>>'{document,supplierAmount}')::numeric=2000
 AND (:'d'::jsonb#>>'{saleItem,remaining}')::numeric=1500 AND (:'d'::jsonb#>>'{receiptEdit,collected}')::numeric=1000
 AND (:'dash'::jsonb#>>'{reconciliation,arDifference}')::numeric=0 AND (:'dash'::jsonb#>>'{reconciliation,apDifference}')::numeric=0
 AND (SELECT count(*)=2 AND sum(amount)=2000 AND min(amount)=800 AND count(DISTINCT party_id)=2 FROM finance.ticket_open_items WHERE document_id=:'sale' AND kind='payable')
 AND (SELECT count(*)=2 FROM finance.ticket_open_items i JOIN accounting.journal_lines l ON l.subledger_id=i.id::text AND l.base_credit=i.amount WHERE i.document_id=:'sale' AND i.kind='payable')
 AND (SELECT count(*) FROM accounting.journal_entries)=:'initial'::int+2
 AND NOT EXISTS (SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)) AS matched \gset
\if :matched
\echo Multi-booking receipt, reporting, contacts, split, outstanding, replay and ledger passed
\else
\quit 1
\endif
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT :'d'::jsonb#>>'{receiptEdit,canPostChange}' AS allowed,:'d'::jsonb#>>'{document,documentNumber}' AS num \gset
\if :allowed
\else
 DO $$ BEGIN RAISE EXCEPTION 'No service access'; END $$;
\endif
SELECT jsonb_build_object('operationId',gen_random_uuid(),'postChange',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
  'change',jsonb_build_object('kind','ancillary','service','Baggage','reference','SERVICE-QA-1','changeDate',:'today',
     'originalTicket','9991000000101','sell','80.25','cost','50','agencyFee','9.75')) AS extra \gset
SELECT travel.ticketing_write(:'sub','aal2','svc','post-change',:'sale',:'extra') as posted \gset
SELECT travel.ticketing_write(:'sub','aal2','svc','post-change',:'sale',:'extra')=(:'posted'::jsonb-'command'-'receipt') AS service_replay \gset
\if :service_replay
\else
 DO $$ BEGIN RAISE EXCEPTION 'Replay failed'; END $$;
\endif
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'postChange',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
  'change',jsonb_build_object('kind','reissue','linkedTicket','1234567891001','pnr','SVC01','travelDate',:'today'::date+2,
     'changeDate',:'today','originalTicket','9991000000101','fareDifference','100','taxDifference','20','airlinePenalty','15',
     'penaltyBearer','customer','agencyFee','5')) AS exchange \gset
SELECT travel.ticketing_write(:'sub','aal2','svc','post-change',:'sale',:'exchange') AS posted \gset
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS reconciled \gset
SELECT :'reconciled'::jsonb->'reconciliation',:'d'::jsonb#>>'{saleItem,remaining}',string_agg(amount::text,',' order by amount) FROM finance.current_ticket_open_items WHERE document_id=:'sale' AND kind='payable';
SELECT (:'d'::jsonb#>>'{document,documentNumber}')=:'num' AND (:'d'::jsonb#>>'{saleItem,remaining}')::numeric=1730
 AND (SELECT min(amount)=800 AND max(amount)=1385 FROM finance.current_ticket_open_items WHERE document_id=:'sale' AND kind='payable')
 AND (:'reconciled'::jsonb#>>'{reconciliation,arDifference}')::numeric=0 AND (:'reconciled'::jsonb#>>'{reconciliation,apDifference}')::numeric=0 AS ok \gset
\if :ok
\echo Second source ancillary and reissue passed
\else
DO $$ BEGIN RAISE EXCEPTION 'Changes do not reconcile'; END $$;
\endif
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT set_config('qa.sale',:'sale',true) <> '',set_config('qa.maker',:'sub',true)<>'';
CREATE FUNCTION pg_temp.correct(change jsonb, mode text DEFAULT 'submit') RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE maker text:=current_setting('qa.maker'); sale uuid:=current_setting('qa.sale')::uuid;
 d jsonb; payload jsonb; preview jsonb; outcome jsonb; repeat_result jsonb;
BEGIN
 d:=travel.ticketing_read(maker,'aal2','document',sale,'{}');
 IF (d#>>'{receiptEdit,financialCorrections}')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'Not enabled'; END IF;
 payload:=jsonb_build_object('operationId',gen_random_uuid(),'saleId',sale,'expectedVersion',d#>'{document,version}',
   'change',change,'reason','Rehearsal operator correction');
 preview:=travel.ticketing_write(maker,'aal2','qa','receipt-control',null,payload||'{"action":"preview"}');
 IF mode='preview' THEN RETURN preview; END IF;
 payload:=payload||jsonb_build_object('action','submit','duplicateConfirmed',true,'digest',preview#>>'{effect,digest}');
 outcome:=travel.ticketing_write(maker,'aal2','qa','receipt-control',null,payload);
 repeat_result:=travel.ticketing_write(maker,'aal2','qa','receipt-control',null,payload);
 IF repeat_result IS DISTINCT FROM (outcome-'receipt'-'command') THEN RAISE EXCEPTION 'Incorrect replay'; END IF;
 IF travel.ticketing_read(maker,'aal2','operation',(payload->>'operationId')::uuid,'{}')->>'outcome' IS DISTINCT FROM 'committed'
 THEN RAISE EXCEPTION 'Operation recovery failed'; END IF;
 RETURN outcome;
END $$;
SELECT pg_temp.correct('{"kind":"fare","line":102,"sell":"12.00","cost":"9.00"}')->>'status' AS price_status \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS check_dashboard \gset
SELECT :'price_status',:'check_dashboard'::jsonb->'reconciliation',:'d'::jsonb#>>'{draft,extraBookings,0,pnr}';
SELECT :'price_status'='posted' AND :'d'::jsonb#>>'{draft,extraBookings,0,pnr}'='TRP222'
 AND (SELECT min(amount)=800 AND max(amount)=1386 FROM finance.current_ticket_open_items WHERE document_id=:'sale' AND kind='payable')
 AND (:'check_dashboard'::jsonb#>>'{reconciliation,arDifference}')::numeric=0 AND (:'check_dashboard'::jsonb#>>'{reconciliation,apDifference}')::numeric=0 AS corrected \gset
\if :corrected
\echo Price correction posted against the second source
\else
DO $$ BEGIN RAISE EXCEPTION 'Correction does not reconcile'; END $$;
\endif

SELECT party_id AS supplier_b,id AS payable_b,control_account_id AS pay_control FROM finance.ticket_open_items WHERE document_id=:'sale' AND booking_index=1 \gset
SELECT travel.refund_pricing(:'t',:'c',jsonb_build_object('saleId',:'sale','tickets','[103]'::jsonb,'supplier',jsonb_build_object('accountId',:'pay_control'),
 'pricing','{"lines":[{"line":103,"gross":"9","supplierCredit":"7"}],"airlinePenalty":"1","penaltyBearer":"customer","agencyFee":"1"}'::jsonb)) as pricing \gset
SELECT :'pricing'::jsonb->>'supplierOffset'='7.0000' AND :'pricing'::jsonb->>'dueAfter'='1725.0000'
 AND travel.booking_payable(:'t',:'c',:'sale',102)=:'payable_b' AS refund_ok \gset
\if :refund_ok
\echo Refund quote points to the second booking
\else
DO $$ BEGIN RAISE EXCEPTION 'Refund quote failed'; END $$;
\endif
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_write(:'sub','aal2','settle','create',null,jsonb_build_object('operationId',gen_random_uuid(),
 'draft',jsonb_build_object('kind','supplier_payment','supplierId',:'supplier_b','accountingDate',current_date,'businessDate',current_date,'currency',:'ccy',
  'payments',jsonb_build_array(jsonb_build_object('method','bank','accountId',:'bank','reference','QA supplier payment','currency',:'ccy','valueDate',current_date,'amount','10')),
  'allocations',jsonb_build_array(jsonb_build_object('itemId',:'payable_b','amount','10'))))) ->>'id' AS payment_b \gset
RESET ROLE;
SELECT travel.ticket_prepare(d,r.draft) AS prep FROM travel.ticket_documents d JOIN travel.ticket_revisions r ON d.id=r.document_id AND d.revision=r.revision WHERE d.id=:'payment_b' \gset
SELECT strpos(:'prep',:'payable_b')>0 AS linked \gset
\if :linked
\echo Supplier payment verified through journal preparation
\else
DO $$ BEGIN RAISE EXCEPTION 'Settlement linked incorrectly'; END $$;
\endif
SET LOCAL ROLE erp_app_runtime;
INSERT INTO integration.company_print_profiles(id,tenant_id,company_id,created_by,version,profile)
 VALUES(gen_random_uuid(),:'t',:'c',:'actor',1,'{"footer":"Rehearsal"}');
DO $$ BEGIN
 IF (SELECT count(*) FROM integration.company_print_profiles)<>1 THEN RAISE EXCEPTION 'Print insertion'; END IF;
 IF has_table_privilege('erp_app_runtime','integration.company_print_profiles','UPDATE,DELETE') THEN RAISE EXCEPTION 'Print profile mutable'; END IF;
 PERFORM set_config('app.current_company_id',gen_random_uuid()::text,true);
 IF EXISTS (SELECT FROM integration.company_print_profiles) THEN RAISE EXCEPTION 'Print isolation'; END IF;
END $$;
ROLLBACK;
