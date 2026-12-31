-- psql, disposable copies of the two enrolled local workspaces only.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_setting('listen_addresses') <> '' OR current_database() NOT IN ('seri_bd_development','erp_phase07_browser')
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
  WHERE EXISTS(SELECT 1 FROM config.local_receipt_corrections k WHERE k.tenant_id=m.tenant_id AND k.company_id=m.company_id) AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'travel.ticketing.post') AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.journal.post') limit 1 \gset
SELECT account_id as bank FROM config.ticketing_cash_accounts WHERE method='bank' LIMIT 1 \gset
SELECT account_id as cash FROM config.ticketing_cash_accounts WHERE method='cash' LIMIT 1 \gset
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
\quit 1
\endif
SELECT travel.ticket_issuance_summary(:'sub',current_date,null)->>'total' AS issued_before \gset
-- The synthetic tickets below supply explicit prices. Restore the profile at ROLLBACK.
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS manual_option \gset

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
    'lines',(SELECT jsonb_agg(jsonb_build_object('passenger','Passenger '||n,'ticketNumber',(9991000000000+n)::text,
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
-- Exercise the FIT passenger limit independently of the group-only name field.
SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking'::jsonb #- '{draft,groupName}','{draft,bookingType}','"FIT"'));
SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking','{draft,sector}','"KUL/DAC"'));
SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking','{draft,branchId}',to_jsonb(gen_random_uuid())));
SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking','{draft,pnr}','"TOOLONG"'));
SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking','{draft,lines,0,ticketNumber}','"12345678901234"'));
SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking','{draft,lines,1,ticketNumber}','"9991000000001"'));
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
 AND (SELECT count(*) FROM accounting.journal_entries)=:'initial'::int+2
 AND NOT EXISTS (SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)) AS matched \gset
\if :matched
\echo Group receipt, reporting, contacts, split, outstanding, replay and ledger passed
\else
\quit 1
\endif
ROLLBACK;
