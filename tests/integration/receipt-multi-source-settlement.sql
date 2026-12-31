-- Run only on network-disabled disposable restores of the two local profiles.
-- Use the pre-installation snapshots or a restore where the active policy began before today.
-- This test appends a new synthetic policy version for the current local business date.
-- The approval subjects, permissions, refund terms and review thresholds are test-only.
\set ON_ERROR_STOP on
\set VERBOSITY default
BEGIN;
SET LOCAL jit=off;
CREATE TEMP TABLE original_entries ON COMMIT DROP AS SELECT id FROM accounting.journal_entries;
DO $$BEGIN
 IF current_setting('listen_addresses')<>'' OR current_database() NOT IN ('seri_bd_development','erp_phase07_browser')
 THEN RAISE EXCEPTION 'Use a disposable socket-only local copy'; END IF;
END $$;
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
  WHERE s.active AND (NOT :'bd'::boolean OR s.code='BD-TEST-SOURCE')
    AND EXISTS(SELECT 1 FROM config.local_receipt_corrections k WHERE k.tenant_id=m.tenant_id AND k.company_id=m.company_id) AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'travel.ticketing.post') AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.journal.post') limit 1 \gset
SELECT account_id as bank FROM config.ticketing_cash_accounts WHERE method='bank' LIMIT 1 \gset
SELECT account_id as cash FROM config.ticketing_cash_accounts WHERE method='cash' LIMIT 1 \gset
SELECT v.id AS basis,v.profile_id AS profile,v.policy_payload AS original FROM config.accounting_policy_versions v WHERE v.company_id=:'c' AND v.status='approved' AND v.effective_to IS NULL \gset
SELECT gen_random_uuid() AS policy,gen_random_uuid() AS qa_role \gset
SELECT CASE WHEN :'bd'::boolean THEN 'bd_voucher_reviewer' ELSE 'finance_controller' END AS reviewer_role \gset
SELECT a.user_id AS reviewer,i.subject AS checker FROM platform.role_assignments a JOIN platform.roles r ON r.id=a.role_id
 JOIN platform.external_identities i ON i.user_id=a.user_id WHERE a.company_id=:'c' AND a.status='active' AND r.code=:'reviewer_role' AND a.user_id<>:'actor' ORDER BY a.user_id LIMIT 1 \gset
SELECT a.user_id AS reviewer2,i.subject AS checker2 FROM platform.role_assignments a JOIN platform.roles r ON r.id=a.role_id
 JOIN platform.external_identities i ON i.user_id=a.user_id WHERE a.company_id=:'c' AND a.status='active' AND r.code=:'reviewer_role' AND a.user_id NOT IN (:'actor',:'reviewer') ORDER BY a.user_id LIMIT 1 \gset
INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,updated_at)
 VALUES(:'qa_role',:'t','qa_multi_reviewer','Rehearsal ticket reviewer','company',false,now());
INSERT INTO platform.role_permissions(role_id,permission_id) SELECT :'qa_role',id FROM platform.permissions
 WHERE code IN ('travel.ticketing.read','travel.ticketing.approve','travel.ticketing.cost','travel.ticketing.post',
 'accounting.ledger.read','travel.ticketing.refund_company_sources','travel.ticketing.pay_company_items','accounting.journal.approve') AND is_implemented;
INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,assigned_by_user_id,updated_at)
 SELECT gen_random_uuid(),:'t',id,:'qa_role','company',:'c',:'actor',now() FROM platform.users WHERE id IN (:'reviewer',:'reviewer2');
-- The local profiles have no approved refund terms. Version the synthetic basis only in this rollback.
SELECT :'original'::jsonb AS payload \gset
SELECT :'bd'::boolean AND NOT EXISTS (
  SELECT FROM travel.ticket_master_entries s
  JOIN config.accounting_policy_versions v ON v.company_id=s.company_id AND v.status='approved'
  WHERE s.company_id=:'c' AND s.kind='source' AND s.active AND s.id<>:'source'
    AND v.policy_payload#>'{ticketDirectSaleV1,sources}' ? s.id::text
) AS needs_source \gset
\if :needs_source
\if :{?second_source}
-- Allow the runner to supply the newly installed pair when replaying the earlier snapshot.
\else
SELECT gen_random_uuid() AS second_supplier,gen_random_uuid() AS second_source \gset
\endif
INSERT INTO travel.ticket_parties(id,tenant_id,company_id,kind,code,name,terms_days)
VALUES(:'second_supplier',:'t',:'c','supplier','BD-TEST-SUPPLIER-2','Test · Dhaka ticket supplier 2',0);
INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,details,created_by,correlation,operation_id,fingerprint)
VALUES (:'second_source',:'t',:'c','source','BD-TEST-SOURCE-2','Test · Dhaka ticket source 2',jsonb_build_object('supplierId',:'second_supplier'),:'actor','multi-booking',gen_random_uuid(),repeat('a',64));

SELECT jsonb_set(:'original'::jsonb,ARRAY['ticketDirectSaleV1','sources',:'second_source'],jsonb_build_object('supplierId',:'second_supplier','reference','confirmed_ticket_digest_v1')) AS payload \gset
\endif
INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,is_control_account,updated_at)
 SELECT gen_random_uuid(),:'t',:'c',code,label,'income','operating_revenue','credit',true,false,now()
 FROM (VALUES ('4981','QA fee'),('4982','QA penalty recovery')) a(code,label);
SELECT id AS fee FROM accounting.accounts WHERE company_id=:'c' AND code='4981' \gset
SELECT id AS recovery FROM accounting.accounts WHERE company_id=:'c' AND code='4982' \gset
SELECT effective_from<current_date AS can_version FROM config.accounting_policy_versions WHERE id=:'basis' \gset
\if :can_version
\else
DO $BEGIN RAISE EXCEPTION 'The rehearsal needs an earlier policy start date. Restore a prior snapshot.';END$;
\endif
UPDATE config.accounting_policy_versions SET status='superseded',effective_to=current_date-1,updated_at=now() WHERE id=:'basis' AND effective_from<current_date;
INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at,policy_payload)
 SELECT :'policy',tenant_id,company_id,profile_id,policy_version+1,'approved',current_date,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,now(),'QA-MULTI-REFUND',now(),
 :'payload'::jsonb||jsonb_build_object('ticketRefundV1',jsonb_build_object('recognition','evidenced_base_currency_settlement','taxTreatment','no_separate_tax_adjustment','approvalReference','ISOLATED-TEST','feeAccountId',:'fee','penaltyRecoveryAccountId',:'recovery'))
 FROM config.accounting_policy_versions WHERE id=:'basis' AND status='superseded';
UPDATE config.company_financial_profiles f SET policy_payload=v.policy_payload,current_policy_version=v.policy_version,version=f.version+1,updated_at=now()
 FROM config.accounting_policy_versions v WHERE f.id=v.profile_id AND v.id=:'policy';
INSERT INTO config.voucher_posting_rules(id,tenant_id,company_id,policy_version_id,effective_from,roles,kinds,accounts,authority_ref)
 SELECT gen_random_uuid(),tenant_id,company_id,:'policy',current_date,roles,kinds,accounts,authority_ref FROM config.voucher_posting_rules
 WHERE policy_version_id=:'basis' AND authority_ref='owner-managed-v1:'||:'actor' ORDER BY installed_at DESC LIMIT 1;
SELECT coalesce((SELECT s.id FROM travel.ticket_master_entries s join config.accounting_policy_versions v on v.company_id=s.company_id and v.status='approved'
  WHERE s.company_id=:'c' AND s.kind='source' AND s.active AND v.policy_payload#>'{ticketDirectSaleV1,sources}' ? s.id::text AND s.id<>:'source' LIMIT 1),:'source') AS other \gset
SAVEPOINT branch_probe;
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
SELECT travel.ticketing_read(:'sub','aal2','lookups',null,'{}') AS directory \gset
SELECT jsonb_array_length(:'directory'::jsonb->'branches')=1 AND :'directory'::jsonb#>>'{branches,0,id}'=:'branch' AS assigned \gset
\if :assigned
\echo Staff lookup contains only assigned branch
\else
DO $BEGIN RAISE EXCEPTION 'Incorrect branch';END$;
\endif

\if :{?check_pricing}
-- The Commission & Tax Statement is company-only. Confirm the branch
-- restriction and undo just the simulated assignment before that test.
DO $guard$ BEGIN
 IF platform.operating_branch() IS NULL THEN RAISE EXCEPTION 'Expected branch scope'; END IF;
END $guard$;
ROLLBACK TO SAVEPOINT branch_probe;
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
\endif
RELEASE SAVEPOINT branch_probe;
\if :{?check_custom}
-- This fixture restricts the BD owner to a branch. Give the second matrix
-- identity membership in that same test branch so the directory includes it.
RESET ROLE;
INSERT INTO platform.branch_memberships(id,tenant_id,company_id,branch_id,company_membership_id,user_id,updated_at)
 SELECT gen_random_uuid(),tenant_id,company_id,:'branch',id,user_id,now()
 FROM platform.company_memberships WHERE (tenant_id,company_id,user_id)=(:'t',:'c',:'reviewer')
 ON CONFLICT DO NOTHING;
SET LOCAL ROLE erp_app_runtime;
-- Create the walk-in at its issuing branch. The maker returns to the
-- consolidated view before submission. The checker retains branch scope.
SET LOCAL app.operating_branch=:'branch';
\endif

select travel.ticketing_write(:'sub','aal2','create-check','party-create',null,jsonb_build_object('operationId',gen_random_uuid(),
  'kind','direct','code','SVCFIXTURE','name','Service Example','termsDays',0,'phone','01700000000'))->>'id' as customer \gset
\if :{?check_custom}
SET LOCAL app.operating_branch='';
\endif

SELECT finance.approval_settings(:'sub','aal2',jsonb_build_object('expectedRevision',0,'enabled',true,'rules',
  jsonb_agg(jsonb_build_object('kind',k,'primaryId',:'reviewer','fallbackId',:'actor',
    'secondId',:'reviewer2','secondFrom','1.00','escalateAfterHours',24,'emailEnabled',false))))->>'revision'
 FROM unnest(ARRAY['payment','contra','journal','supplier_payment','supplier_correction','refund','supplier_bill']) k;

SELECT jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
  'draft', jsonb_build_object('kind','sale','customerId',:'customer','branchId',:'branch','sourceId',:'source',
    'accountingDate',:'today','businessDate',:'today','travelDate',(:'today'::date+1),'currency',:'ccy','pnr','GRP123',
    'sector','KUL/DAC/KUL','purchaseSource','Test supplier','settlement','supplier_credit','issuedByStaff','Group tester',
    'bookingType','GROUP','groupName','Winter tour','customerPhone','+60123456789','secondaryPhone','+8801712345678',
    'extraBookings',jsonb_build_array(jsonb_build_object('sourceId',:'other','sector','DAC/KUL','pnr','TRP222','travelDate',(:'today'::date+10),'purchaseSource','Other')),
    'lines',(SELECT jsonb_agg(jsonb_build_object('passenger','Passenger '||n,'bookingIndex',CASE WHEN n=1 THEN 0 ELSE 1 END,'ticketNumber',(9991000000000+n)::text,
      'carrier','MH','issuer','999','category','adult','sell',(ARRAY['1000','900','600'])[n],'cost',(ARRAY['800','700','500'])[n],'supplierTax','0') ORDER BY n) FROM generate_series(1,3)n)),
  'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
      jsonb_build_object('accountId',:'bank','method','bank','amount','1850.0000','currency',:'ccy','valueDate',:'today','reference','Test only'),
      jsonb_build_object('accountId',:'cash','method','cash','amount','400.0000','currency',:'ccy','valueDate',:'today')))) AS booking \gset

\if :{?correct_source}
-- Launch from a posted single-source receipt and correct the last two tickets.
SELECT (:'booking'::jsonb#-'{draft,extraBookings}') ||
 jsonb_build_object('draft',((:'booking'::jsonb->'draft')-'extraBookings')||jsonb_build_object('lines',
 (SELECT jsonb_agg(x-'bookingIndex' ORDER BY n) FROM jsonb_array_elements(:'booking'::jsonb#>'{draft,lines}') WITH ORDINALITY l(x,n)))) AS booking \gset
\endif
\if :{?dedicated_controls}
\ir party-controls-setup.psql
\endif
-- Manual fixtures do not include a versioned calculator snapshot.
\if :{?check_pricing}
\else
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS manual_option \gset
\endif
\if :{?check_pricing}
SELECT jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','calculator',
 'aitBasis',CASE WHEN :'ccy'='BDT' THEN 'commission' ELSE 'off' END,
 'aitRate',CASE WHEN :'ccy'='BDT' THEN '10' ELSE '0' END) AS switch_on \gset
SELECT travel.receipt_pricing(:'sub','aal2','save',:'switch_on') AS prefs \gset
SELECT travel.receipt_pricing(:'sub','aal2','save',:'switch_on')=:'prefs'::jsonb
 AND travel.receipt_pricing(:'sub','aal2','options','{}')=:'prefs'::jsonb AS prefs_ok \gset
\if :prefs_ok
\else
DO $pricing$ BEGIN RAISE EXCEPTION 'Pricing save or replay mismatch'; END $pricing$;
\endif
-- Three different fares. Each has a commissionable base of 500 at a synthetic 10%.
SELECT jsonb_set(:'booking'::jsonb,'{draft,lines}',jsonb_agg(x||jsonb_build_object(
 'supplierTax',((x->>'cost')::numeric-450)::text,
 'pricing',:'prefs'::jsonb||jsonb_build_object('fare',((x->>'cost')::numeric+50)::text,
 'tax',((x->>'cost')::numeric-450)::text,'commissionRate','10','commission','50',
 'ait',CASE WHEN :'ccy'='BDT' THEN '5' ELSE '0' END,
 'aitBase',CASE WHEN :'ccy'='BDT' THEN '50' ELSE '0' END)) ORDER BY n)) AS booking
 FROM jsonb_array_elements(:'booking'::jsonb#>'{draft,lines}') WITH ORDINALITY l(x,n) \gset
\endif
\if :{?check_route_fees}
\ir route-fees.psql
\endif
\if :{?check_strict}
\ir strict-ticket.psql
\endif
SELECT travel.ticketing_write(:'sub','aal2','qa-multi','create',null,:'booking')->>'id' AS sale \gset
\if :{?check_operations}
\ir strict-operations.psql
\endif
\if :{?check_pricing}
SELECT jsonb_build_object('from',:'today','to',:'today','branch',:'branch') AS pricing_dates \gset
SELECT travel.receipt_pricing(:'sub','aal2','statement',:'pricing_dates') AS priced \gset
SELECT count(*)=3 AND sum((r->>'sell')::numeric)=2500 AND sum((r->>'cost')::numeric)=2000
 AND sum((r->>'ticketTax')::numeric)=650 AND sum((r#>>'{pricing,commission}')::numeric)=150
 AND sum((r#>>'{pricing,ait}')::numeric)=CASE WHEN :'ccy'='BDT' THEN 15 ELSE 0 END
 AND count(distinct r->>'journal')=1 AS price_ok
 FROM jsonb_array_elements(:'priced'::jsonb->'rows') r WHERE r->>'id'=:'sale' \gset
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',(:'prefs'::jsonb->>'version')::int,
 'mode','manual','aitRate','0','aitBasis','off')) AS switched \gset
SELECT travel.receipt_pricing(:'sub','aal2','statement',:'pricing_dates')=:'priced'::jsonb
 AND :'switched'::jsonb->>'mode'='manual' AND :'price_ok'::boolean AS stable \gset
\if :stable
\echo Pricing switch, commission, ticket tax and AIT reconciled
\else
DO $pricing$ BEGIN RAISE EXCEPTION 'Incorrect calculator totals or changed history'; END $pricing$;
\endif
\endif
\if :{?correct_source}
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT document_number AS original_number,journal_id AS original_journal FROM travel.ticket_documents WHERE id=:'sale' \gset
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT jsonb_build_object('operationId',gen_random_uuid(),'saleId',:'sale','expectedVersion',
 travel.ticketing_read(:'sub','aal2','document',:'sale','{}')#>'{document,version}','reason','Correct the provider for tickets two and three',
 'change',jsonb_build_object('kind','batch','changes',jsonb_build_array(
  jsonb_build_object('kind','source','sourceId',:'other','line',1),
  jsonb_build_object('kind','source','sourceId',:'other','line',2)))) AS fix \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,:'fix'::jsonb||'{"action":"preview"}') AS preview \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,:'fix'::jsonb||
 jsonb_build_object('action','submit','digest',:'preview'::jsonb#>>'{effect,digest}'))->>'status' AS state \gset
RESET ROLE;
SELECT id AS req FROM travel.receipt_control_events WHERE document_id=:'sale' AND action='pending' AND payload->>'required'='2' \gset
SELECT :'state'='pending' AND jsonb_array_length(:'preview'::jsonb#>'{effect,fields}')=2 AND
 (SELECT count(*)=1 AND sum(amount)=2000 FROM finance.current_ticket_open_items WHERE document_id=:'sale' AND kind='payable') AS held \gset
\if :held
\echo Two reassigned tickets pending with original ledger intact
\else
DO $$BEGIN RAISE EXCEPTION 'Unapproved update';END$$;
\endif
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_actor_id=:'reviewer';
SELECT travel.ticketing_write(:'checker','aal2','qa','receipt-control',null,jsonb_build_object(
 'action','decide','operationId',gen_random_uuid(),'decision','approve','requestId',:'req'))->>'status' AS first_state \gset
SET LOCAL app.current_actor_id=:'reviewer2';
SELECT travel.ticketing_write(:'checker2','aal2','qa','receipt-control',null,jsonb_build_object(
 'action','decide','operationId',gen_random_uuid(),'decision','approve','requestId',:'req'))->>'status' AS second_state \gset
SET LOCAL app.current_actor_id=:'actor';
SELECT jsonb_build_object('action','decide','operationId',gen_random_uuid(),'decision','post','requestId',:'req') AS post \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,:'post') AS result \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','receipt-control',null,:'post') AS replay \gset
RESET ROLE;
SELECT :'first_state'='pending' AND :'second_state'='approved' AND :'result'::jsonb->>'status'='posted'
 AND :'replay'::jsonb->>'journalId'=:'result'::jsonb->>'journalId'
 AND EXISTS(SELECT FROM travel.ticket_documents WHERE id=:'sale' AND journal_id=:'original_journal' AND document_number=:'original_number')
 AND (SELECT count(*)=2 AND bool_and(subledger_type='ticket_supplier') AND sum(base_debit)=1200 AND sum(base_credit)=1200
  FROM accounting.journal_lines WHERE journal_id=(:'result'::jsonb->>'journalId')::uuid)
 AND (SELECT count(*)=1 FROM travel.receipt_edits WHERE document_id=:'sale' AND draft#>>'{extraBookings,0,sourceId}'=:'other'
   AND draft#>>'{extraBookings,0,pnr}'='GRP123' AND previous_draft->'extraBookings' IS NULL) AS source_ok \gset
\if :source_ok
\echo Supplier transfer 1200 approved twice, posted once with original journal and receipt number
\else
DO $$BEGIN RAISE EXCEPTION 'Source correction failed';END$$;
\endif
-- Later settlement checks count journals after this independent adjustment.
SELECT :'initial'::int+1 AS initial \gset
\endif
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT party_id AS sup1,id AS ap1,control_account_id AS primary_control FROM finance.ticket_open_items WHERE document_id=:'sale' AND kind='payable' AND booking_index=0 \gset
SELECT party_id AS sup2,id AS ap2,control_account_id AS ap_control FROM finance.ticket_open_items WHERE document_id=:'sale' AND kind='payable' AND booking_index=1 \gset
SELECT document_number AS num FROM travel.ticket_documents WHERE id=:'sale' AND status='posted' \gset
\if :{?correct_source}
-- The correction case starts with one supplier. Its transfer is checked above.
\else
-- A balanced entry can still use the wrong drawer or the wrong payable.
-- Assert the split against the fixture, including individual AP open items.
SELECT (
 sum(l.base_debit) FILTER (WHERE l.account_id=:'cash')=400
 AND sum(l.base_debit) FILTER (WHERE l.account_id=:'bank')=1850
 AND sum(l.base_credit) FILTER (WHERE l.account_id=(:'original'::jsonb#>>'{ticketingV1,revenueAccountId}')::uuid)=2500
 AND sum(l.base_debit) FILTER (WHERE l.account_id=(:'original'::jsonb#>>'{ticketingV1,costAccountId}')::uuid)=2000
 AND sum(l.base_credit) FILTER (WHERE l.account_id=:'primary_control' AND l.subledger_id=:'ap1')=800
 AND sum(l.base_credit) FILTER (WHERE l.account_id=:'ap_control' AND l.subledger_id=:'ap2')=1200
 AND sum(l.base_debit)=6750 AND sum(l.base_credit)=6750
) IS TRUE AS split_correct FROM accounting.journal_lines l
 WHERE NOT EXISTS (SELECT FROM original_entries e WHERE e.id=l.journal_id) \gset
\if :split_correct
\echo Cash, bank, revenue, expense and both supplier items verified
\else
DO $$BEGIN RAISE EXCEPTION 'Unexpected ledger mapping for two-source ticket sale';END$$;
\endif
\endif
SELECT :'sup1'<>:'sup2' AND (SELECT count(*) FROM accounting.journal_entries)=:'initial'::int+2 AS ok \gset
\if :ok
\echo Two sources, separate suppliers, split collection and original posting passed
\else
DO $$BEGIN RAISE EXCEPTION 'Incorrect sale';END$$;
\endif
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;

\if :{?check_group}
SAVEPOINT check_name;
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS before_group \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'correctReceipt',true,'expectedVersion',:'before_group'::jsonb#>'{document,version}',
 'customerName',:'before_group'::jsonb#>>'{document,customer}','reason','Correct group spelling',
 'draft',jsonb_set(:'before_group'::jsonb->'draft','{groupName}','"Winter tour 25"')) AS rename_group \gset
SELECT travel.ticketing_write(:'sub','aal2','qa-group','correct-receipt',:'sale',:'rename_group')->>'id' AS changed_group \gset
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS after_group,
 travel.sale_receipt_register(:'sub','{"groupName":"TOUR 25"}') AS group_list \gset
SELECT :'before_group'::jsonb#>>'{draft,groupName}'='Winter tour'
 AND :'after_group'::jsonb#>>'{draft,groupName}'='Winter tour 25'
 AND :'before_group'::jsonb#>>'{document,documentNumber}'=:'after_group'::jsonb#>>'{document,documentNumber}'
 AND :'before_group'::jsonb#>>'{document,journalId}'=:'after_group'::jsonb#>>'{document,journalId}'
 AND :'after_group'::jsonb#>>'{receiptEdit,changes,0,fields,0,label}'='Group name'
 AND :'group_list'::jsonb#>>'{items,0,groupName}'='Winter tour 25'
 AND :'group_list'::jsonb#>>'{items,0,id}'=:'sale'
 AND NOT EXISTS (SELECT FROM jsonb_array_elements(travel.sale_receipt_register(:'sub','{"groupName":"missing-test-group"}')->'items') i WHERE i->>'id'=:'sale')
 AS group_ok \gset
\if :group_ok
\echo Group name, correction history and register passed
\else
DO $BEGIN RAISE EXCEPTION 'Group check failed';END$;
\endif
ROLLBACK TO check_name;
\endif
-- Read journal lines, customer and supplier open items, and the independent dashboard control totals.
RESET ROLE;
CREATE FUNCTION pg_temp.verify_balances(doc uuid,receipt text,due numeric,a numeric,b numeric)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();
 i record; expectation numeric; actual numeric; gl numeric; rec jsonb; checked integer:=0;
BEGIN
 IF NOT EXISTS(SELECT FROM travel.ticket_documents WHERE id=doc AND status='posted' AND document_number=receipt) THEN
   RAISE EXCEPTION 'Receipt changed'; END IF;
 FOR i IN SELECT k.id,k.kind,k.booking_index,k.control_account_id,v.amount FROM finance.ticket_open_items k JOIN finance.current_ticket_open_items v USING(id,tenant_id,company_id)
  WHERE k.document_id=doc LOOP
   expectation:=CASE WHEN i.kind='receivable' THEN due WHEN i.booking_index=0 THEN a ELSE b END;
   actual:=travel.ticket_remaining(t,c,i.id,i.amount,current_date);
   SELECT sum(CASE WHEN i.kind='receivable' THEN base_debit-base_credit ELSE base_credit-base_debit END)
    INTO gl FROM accounting.journal_lines WHERE subledger_id=i.id::text AND account_id=i.control_account_id;
   IF actual IS DISTINCT FROM expectation OR gl IS DISTINCT FROM expectation THEN
     RAISE EXCEPTION 'Unreconciled % %: balance %, ledger %, expected %',i.kind,i.booking_index,actual,gl,expectation; END IF;
   checked:=checked+1;
 END LOOP;
 rec:=travel.ticket_dashboard(t,c,current_date,current_date,current_date,true)->'reconciliation';
 IF checked<>3 OR (rec->>'arDifference')::numeric IS DISTINCT FROM 0 OR (rec->>'apDifference')::numeric IS DISTINCT FROM 0
 OR EXISTS(SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit))
 THEN RAISE EXCEPTION 'Subledgers or journals unbalanced %',rec; END IF;
 RETURN format('GL agrees. Due %s, payable 1 %s, payable 2 %s',due,a,b);
END $$;
SELECT pg_temp.verify_balances(:'sale',:'num',250,800,1200);
SET LOCAL ROLE erp_app_runtime;

CREATE FUNCTION pg_temp.refund_ticket(maker text,receipt uuid,line int,gross text,credit text,penalty text,fee text,
  bearer text,payout text,treasury uuid,control uuid,draft_only boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE created uuid;
BEGIN
 created:=(travel.ticket_refund(maker,'aal2','rehearsal','save',NULL,
  jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object(
  'saleId',receipt,'entryDate',current_date,'tickets',jsonb_build_array(line),'action','applied','raNumber','SYNTHETIC-'||line,
  'supplier',jsonb_build_object('date',current_date,'amount',credit,'accountId',control),
  'customer',jsonb_build_object('date',current_date,'amount',payout,'accountId',treasury),
  'pricing',jsonb_build_object('lines',jsonb_build_array(jsonb_build_object('line',line,'gross',gross,'supplierCredit',credit)),
    'airlinePenalty',penalty,'penaltyBearer',bearer,'agencyFee',fee,'payoutReference','QA-REFUND-'||line))))->>'id')::uuid;
 IF NOT draft_only THEN
   PERFORM travel.ticket_refund(maker,'aal2','rehearsal','submit',created,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1));
 END IF;
 RETURN created;
END $$;
CREATE FUNCTION pg_temp.pay_supplier(maker text,party uuid,item uuid,amount text,ccy text,bank uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE created uuid;
BEGIN
 created:=(travel.ticketing_write(maker,'aal2','rehearsal','create',null,jsonb_build_object('operationId',gen_random_uuid(),
 'draft',jsonb_build_object('kind','supplier_payment','supplierId',party,'accountingDate',current_date,'businessDate',current_date,'currency',ccy,
 'payments',jsonb_build_array(jsonb_build_object('method','bank','accountId',bank,'reference','QA supplier payment','currency',ccy,'valueDate',current_date,'amount',amount)),
 'allocations',jsonb_build_array(jsonb_build_object('itemId',item,'amount',amount))))) ->>'id')::uuid;
 PERFORM travel.ticketing_write(maker,'aal2','rehearsal','submit',created,jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1));
 RETURN created;
END $$;

-- Use the same scoped approval inbox and decision command as the API.
CREATE FUNCTION pg_temp.review_task(subject text,source uuid,initial_state text,expected_state text)
 RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE task uuid; view_data jsonb; payload jsonb; result jsonb; replay jsonb;
BEGIN
 SELECT (x->>'id')::uuid INTO STRICT task FROM jsonb_array_elements(
  finance.payment_approval_inbox(subject,NULL)->'items') x WHERE x->>'sourceId'=source::text;
 view_data:=finance.payment_approval_inbox(subject,task);
 IF view_data->>'state' IS DISTINCT FROM initial_state OR view_data->>'journalId' IS NOT NULL THEN
   RAISE EXCEPTION 'Unexpected initial approval state %',view_data->>'state'; END IF;
 payload:=jsonb_build_object('operationId',gen_random_uuid(),'decision','approve','expectedVersion',view_data->'version','digest',view_data->>'digest');
 IF expected_state='denied' THEN
   BEGIN
    PERFORM finance.decide_payment_approval(subject,'aal2','self-review',task,payload);
    RAISE EXCEPTION 'Self approval accepted';
   EXCEPTION WHEN insufficient_privilege THEN RETURN NULL; END;
 END IF;
 IF view_data->>'needsDecision' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Wrong reviewer'; END IF;
 BEGIN
   PERFORM finance.decide_payment_approval(subject,'missing','unverified',task,payload);
   RAISE EXCEPTION 'Unverified approval accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 result:=finance.decide_payment_approval(subject,'aal2','qa-approval',task,payload);
 IF result->>'state' IS DISTINCT FROM expected_state OR (result->>'journalId' IS NOT NULL)<>(expected_state='posted') THEN
    RAISE EXCEPTION 'Approval % failed at %: %',view_data->>'kind', result->>'state',result->>'reason'; END IF;
 replay:=finance.decide_payment_approval(subject,'aal2','qa-replay',task,payload);
 IF (replay->>'state',replay->>'journalId') IS DISTINCT FROM (result->>'state',result->>'journalId')
 THEN RAISE EXCEPTION 'Duplicate approval changed the posting';END IF;
 RETURN (result->>'journalId')::uuid;
END $$;
\if :{?check_all14}
\set target_kind refund
\set direct_refund 1
\if :{?check_off}
\ir owner-off.psql
\endif
\ir direct-matrix.psql
\endif
SELECT pg_temp.refund_ticket(:'sub',:'sale',2,'400','280','50','20','customer','80',:'cash',:'ap_control') as part \gset

\set case_name part
\set request_id :part
\set previous 2
\ir receipt-settlement-approval.psql
\set part_journal :request_id_journal

RESET ROLE;
SELECT pg_temp.verify_balances(:'sale',:'num',0,800,920);
SET LOCAL ROLE erp_app_runtime;

SELECT pg_temp.refund_ticket(:'sub',:'sale',3,'600','450','50','25','agency','575',:'bank',:'ap_control') as full_ticket \gset

\set case_name full_ticket
\set request_id :full_ticket
\set previous 3
\ir receipt-settlement-approval.psql
\set full_ticket_journal :request_id_journal


RESET ROLE;
SELECT pg_temp.verify_balances(:'sale',:'num',0,800,470);
SET LOCAL ROLE erp_app_runtime;
\if :{?check_custom}
-- Unlike a sale, a supplier payment has no selected branch in its draft.
-- Select the issuing branch for the branch reviewer's settlement workflow.
SET LOCAL app.operating_branch=:'branch';
\endif
SELECT pg_temp.pay_supplier(:'sub',:'sup2',:'ap2','470',:'ccy',:'bank') AS pay_b \gset

\set case_name pay_b
\set request_id :pay_b
\set previous 4
\ir receipt-settlement-approval.psql
\set pay_b_journal :request_id_journal


RESET ROLE;
SELECT pg_temp.verify_balances(:'sale',:'num',0,800,0);
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.pay_supplier(:'sub',:'sup1',:'ap1','800',:'ccy',:'bank') AS pay_a \gset

\set case_name pay_a
\set request_id :pay_a
\set previous 5
\ir receipt-settlement-approval.psql
\set pay_a_journal :request_id_journal
\if :{?check_custom}
SET LOCAL app.operating_branch='';
\endif

RESET ROLE;
SELECT pg_temp.verify_balances(:'sale',:'num',0,0,0);
SET LOCAL ROLE erp_app_runtime;

RESET ROLE;
SELECT sum(l.base_credit) FILTER(WHERE l.account_id=:'cash')=80 AND sum(l.base_credit) FILTER(WHERE l.account_id=:'bank')=1845
 AND sum(l.base_credit) FILTER(WHERE l.account_id=:'fee')=45 AND sum(l.base_credit) FILTER(WHERE l.account_id=:'recovery')=50
 AND sum(l.base_credit) FILTER(WHERE l.subledger_id=:'sale')=250
 AND sum(l.base_debit) FILTER(WHERE l.subledger_id=:'ap2' AND journal_id IN (:'part_journal',:'full_ticket_journal'))=730
 AND sum(l.base_credit) FILTER(WHERE l.account_id=:'bank' AND journal_id=:'full_ticket_journal')=575
 AND sum(l.base_credit) FILTER(WHERE l.account_id=:'bank' AND journal_id=:'pay_a_journal')=800
 AND sum(l.base_credit) FILTER(WHERE l.account_id=:'bank' AND journal_id=:'pay_b_journal')=470 AS amounts
 FROM accounting.journal_lines l WHERE l.journal_id IN (:'part_journal',:'full_ticket_journal',:'pay_b_journal',:'pay_a_journal') \gset
\if :amounts
\if :{?check_customer_centre}
\ir customer-centre-balance.psql
\endif
\if :{?check_supplier_centre}
\ir supplier-centre-balance.psql
\endif
\echo Due credit 250, cash 80, bank 575, fees 45, penalty recovery 50, supplier payments 470 and 800 verified
\else
DO $$BEGIN RAISE EXCEPTION 'Allocations incorrect';END$$;
\endif
SET LOCAL ROLE erp_app_runtime;

SELECT jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
  'draft', jsonb_build_object('kind','sale','customerId',:'customer','branchId',:'branch','sourceId',:'source',
    'accountingDate',:'today','businessDate',:'today','travelDate',(:'today'::date+1),'currency',:'ccy','pnr','ZZZ789',
    'sector','KUL/DAC/KUL','purchaseSource','Test supplier','settlement','supplier_credit','issuedByStaff','Group tester',
    'bookingType','GROUP','groupName','Winter tour','customerPhone','+60123456789','secondaryPhone','+8801712345678',
    'extraBookings',jsonb_build_array(jsonb_build_object('sourceId',:'other','sector','DAC/KUL','pnr','BBB562','travelDate',(:'today'::date+10),'purchaseSource','Other')),
    'lines',(SELECT jsonb_agg(jsonb_build_object('passenger','Passenger '||n,'bookingIndex',CASE WHEN n=1 THEN 0 ELSE 1 END,'ticketNumber',(9992000000000+n)::text,
      'carrier','MH','issuer','999','category','adult','sell',(ARRAY['100','200'])[n],'cost',(ARRAY['80','160'])[n],'supplierTax','0') ORDER BY n) FROM generate_series(1,2)n)),
  'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
      jsonb_build_object('accountId',:'bank','method','bank','amount','200.0000','currency',:'ccy','valueDate',:'today','reference','Test only'),
      jsonb_build_object('accountId',:'cash','method','cash','amount','100.0000','currency',:'ccy','valueDate',:'today')))) AS booking \gset
SELECT travel.ticketing_write(:'sub','aal2','qa-multi','create',null,:'booking')->>'id' AS sale \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT party_id AS sup1,id AS ap1,control_account_id AS primary_control FROM finance.ticket_open_items WHERE document_id=:'sale' AND kind='payable' AND booking_index=0 \gset
SELECT party_id AS sup2,id AS ap2,control_account_id AS ap_control FROM finance.ticket_open_items WHERE document_id=:'sale' AND kind='payable' AND booking_index=1 \gset
SELECT document_number AS num FROM travel.ticket_documents WHERE id=:'sale' AND status='posted' \gset
SELECT :'sup1'<>:'sup2' AND (SELECT count(*) FROM accounting.journal_entries)=:'initial'::int+8 AS ok \gset
\if :ok
\echo Two sources, separate suppliers, split collection and original posting passed
\else
DO $$BEGIN RAISE EXCEPTION 'Incorrect sale';END$$;
\endif
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;

RESET ROLE;
SELECT pg_temp.verify_balances(:'sale',:'num',0,80,160);
SET LOCAL ROLE erp_app_runtime;

SELECT pg_temp.refund_ticket(:'sub',:'sale',1,'100','80','0','0','customer','100',:'cash',:'primary_control') as whole_a \gset

\set case_name whole_a
\set request_id :whole_a
\set previous 8
\ir receipt-settlement-approval.psql
\set whole_a_journal :request_id_journal

RESET ROLE;
SELECT pg_temp.verify_balances(:'sale',:'num',0,0,160);
SET LOCAL ROLE erp_app_runtime;

SELECT pg_temp.refund_ticket(:'sub',:'sale',2,'200','160','0','0','agency','200',:'bank',:'ap_control') as whole_b \gset

\set case_name whole_b
\set request_id :whole_b
\set previous 9
\ir receipt-settlement-approval.psql
\set whole_b_journal :request_id_journal

RESET ROLE;
SELECT pg_temp.verify_balances(:'sale',:'num',0,0,0);
SET LOCAL ROLE erp_app_runtime;

RESET ROLE;
SELECT sum(l.base_credit) FILTER(WHERE l.account_id=:'bank')=200 AND sum(l.base_credit) FILTER(WHERE l.account_id=:'cash')=100
 AND sum(l.base_credit) FILTER(WHERE l.account_id=(:'original'::jsonb#>>'{ticketingV1,costAccountId}')::uuid)=240
 AND sum(l.base_debit) FILTER(WHERE l.account_id=(:'original'::jsonb#>>'{ticketingV1,revenueAccountId}')::uuid)=300 AS cleared
 FROM accounting.journal_lines l WHERE l.journal_id IN (:'whole_a_journal',:'whole_b_journal') \gset
\if :cleared
\if :{?check_customer_centre}
\ir customer-centre-balance.psql
\endif
\if :{?check_supplier_centre}
\ir supplier-centre-balance.psql
\endif
\echo All tickets refunded, original receipt, 300 customer payout, 240 supplier credit, balances zero
\else
DO $$BEGIN RAISE EXCEPTION 'Full refund postings incorrect';END$$;
\endif
SET CONSTRAINTS ALL IMMEDIATE;

ROLLBACK;
