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


-- Included services must reconcile in the original sale without issuing tickets.
\if :{?short_recovery}
\set recovery 85
\else
\set recovery 100
\endif
\if :{?paid}
\set bank_part 1015
\set before_due 0
\set after_due 0
\set payout 160
\else
\set bank_part 300
\set before_due 715
\set after_due 555
\set payout 0
\endif
SELECT jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
 'draft',jsonb_build_object('kind','sale','customerId',:'customer','branchId',:'branch','sourceId',:'source',
    'accountingDate',:'today','businessDate',:'today','travelDate',(:'today'::date+1),'currency',:'ccy','pnr','ANC123',
    'sector','KUL/DAC/KUL','purchaseSource','Test supplier','settlement','supplier_credit','issuedByStaff','Rehearsal',
    'bookingType','FIT','customerPhone','+60123456789','lines',
    '[{"passenger":"Service Example","ticketNumber":"9991000000001","carrier":"MH","issuer":"999","category":"adult",
       "sell":"1215","cost":"945","supplierTax":"0","ancillaries":[
       {"service":"Baggage","details":"20 kg","reference":"QA-EMD-001","sell":"150","cost":"100","agencyFee":"10"},
       {"service":"Seat","details":"8C","sell":"55","cost":"45","agencyFee":"0"}]}]'::jsonb),
 'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
   jsonb_build_object('accountId',:'bank','method','bank','amount',:'bank_part','currency',:'ccy','valueDate',:'today','reference','Test only'),
   jsonb_build_object('accountId',:'cash','method','cash','amount','200','currency',:'ccy','valueDate',:'today')))) AS booking \gset
CREATE FUNCTION pg_temp.check_result(ok boolean,test text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF ok IS NOT TRUE THEN RAISE EXCEPTION 'Failed %',test; END IF;
 RAISE NOTICE 'Passed %',test;
END $$;
CREATE FUNCTION pg_temp.must_reject(sub text, doc jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM travel.ticketing_write(sub,'aal2','receipt-negative','create',null,doc);
  RAISE EXCEPTION 'Invalid ticket accepted';
EXCEPTION WHEN check_violation OR insufficient_privilege OR unique_violation THEN RETURN;
END $$;

SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking','{draft,lines,0,cost}','"145"'));
SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking','{draft,lines,0,ancillaries,1,reference}','"qa-emd-001"'));
SELECT pg_temp.must_reject(:'sub',jsonb_set(:'booking','{draft,lines,0,ancillaries,1,sell}','"-1"'));
SELECT travel.ticketing_write(:'sub','aal2','service-sale','create',null,:'booking')->>'id' AS sale \gset
SELECT travel.ticketing_write(:'sub','aal2','service-sale','create',null,:'booking')->>'id' AS replay \gset
SELECT pg_temp.must_reject(:'sub',jsonb_set(jsonb_set(:'booking','{operationId}',to_jsonb(gen_random_uuid())),'{draft,lines,0,ticketNumber}','"9991000000002"'));
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d,
 travel.ticket_refund(:'sub','aal2','svc','source',:'sale','{}') AS src \gset
SELECT pg_temp.check_result(:'sale'=:'replay' AND :'d'::jsonb#>>'{document,status}'='posted'
 AND (:'d'::jsonb#>>'{document,amount}')::numeric=1215 AND (:'d'::jsonb#>>'{document,supplierAmount}')::numeric=945
 AND (:'d'::jsonb#>>'{saleItem,remaining}')::numeric=:before_due AND (:'d'::jsonb#>>'{receiptEdit,collected}')::numeric=:bank_part+200
 AND (:'src'::jsonb#>>'{tickets,0,grossRemaining}')::numeric=1000
 AND (:'src'::jsonb#>>'{tickets,0,supplierRemaining}')::numeric=800
 AND jsonb_array_length(:'src'::jsonb->'tickets')=1,'same receipt, one ticket, split payment, due and protected fare');
SELECT jsonb_build_object('from',:'today','to',:'today','receiptNumber',:'src'::jsonb->>'number') AS filters \gset
SELECT pg_temp.check_result((SELECT count(*)=6 AND bool_and(total=70) FROM (
 SELECT grp,sum((a->>'profit')::numeric) AS total
 FROM unnest(ARRAY['Service','Agent','Staff','Booking type','Branch','Airline']) grp
 CROSS JOIN LATERAL jsonb_array_elements(travel.sale_receipt_register(:'sub',:'filters'::jsonb||jsonb_build_object('ancillaryGroup',grp))->'ancillaryReport') a
 GROUP BY grp) results),'all six service breakdowns');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.check_result((SELECT sum(base_debit)=2160 AND sum(base_credit)=2160 FROM accounting.journal_lines
 WHERE journal_id=(:'d'::jsonb#>>'{document,journalId}')::uuid) AND (SELECT count(*) FROM accounting.journal_entries)=:'initial'::int+2,
 'sale and collection journals');
-- The split must reach the exact receiving accounts, even for a walk-in.
SELECT pg_temp.check_result((SELECT count(DISTINCT v.id)=1
 AND sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'cash')=200
 AND sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'bank')=:bank_part
 AND sum(l.base_debit-l.base_credit)=0
 FROM finance.ticket_receipt_allocations a JOIN travel.ticket_documents v ON v.id=a.document_id
 JOIN accounting.journal_lines l ON l.journal_id=v.journal_id
 WHERE a.item_id=(:'d'::jsonb#>>'{saleItem,id}')::uuid AND v.status='posted'),
 'cash drawer and bank separately reconciled to posted ledger');
-- Rehearsal-only refund policy and a distinct reviewer. Supersede the fixture
-- policy without altering its historical payload. No role survives rollback.
SELECT v.id AS oldid,gen_random_uuid() AS roleid,m.user_id AS checker,i.subject AS reviewer
 FROM config.accounting_policy_versions v JOIN platform.company_memberships m ON m.company_id=v.company_id
 JOIN platform.external_identities i ON i.user_id=m.user_id AND i.provider='supabase'
 JOIN platform.role_assignments ra ON ra.company_id=v.company_id AND ra.user_id=m.user_id AND ra.status='active'
 JOIN platform.roles r ON r.id=ra.role_id AND r.code='approving_officer'
 WHERE v.company_id=:'c' AND v.status='approved' AND m.user_id<>:'actor' LIMIT 1 \gset
INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,status,updated_at)
 VALUES(:'roleid',:'t','test_ancillary_approval','Disposable refund reviewer','company',false,'active',now());
INSERT INTO platform.role_permissions(role_id,permission_id)
 SELECT :'roleid',id FROM platform.permissions WHERE code IN
 ('travel.ticketing.read','travel.ticketing.cost','travel.ticketing.post','travel.ticketing.approve','travel.ticketing.refund_company_sources','accounting.journal.post');
INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,assigned_by_user_id,updated_at)
 VALUES(gen_random_uuid(),:'t',:'checker',:'roleid','company',:'c','active',:'actor',now());
UPDATE config.accounting_policy_versions SET status='superseded',effective_to=current_date-1 WHERE id=:'oldid';
INSERT INTO config.accounting_policy_versions
 SELECT (jsonb_populate_record(v,jsonb_build_object('id',gen_random_uuid(),'status','approved','policy_version',v.policy_version+100,
  'effective_from',current_date,'effective_to',null,'created_by_user_id',:'actor','approved_by_user_id',:'checker',
  'policy_payload',policy_payload||jsonb_build_object('ticketRefundV1',jsonb_build_object(
   'recognition','evidenced_base_currency_settlement','taxTreatment','no_separate_tax_adjustment','approvalReference','Disposable QA',
   'feeAccountId',policy_payload#>>'{ticketingV1,revenueAccountId}','penaltyRecoveryAccountId',policy_payload#>>'{ticketingV1,revenueAccountId}'))))).*
 FROM config.accounting_policy_versions v WHERE id=:'oldid';
-- Read policy metadata with the fixture setup role. Exercise every refund
-- command (including denied submissions) as the restricted application role.
SELECT finance.approval_mode()='standard' AND platform.company_owner(:'t',:'c')=:'actor' AS owner_direct \gset
SET LOCAL ROLE erp_app_runtime;
SELECT jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object('saleId',:'sale','entryDate',:'today',
 'action','applied','tickets','[1]'::jsonb,'raNumber','QA-EMD-001',
 'pricing',jsonb_build_object('payoutReference','QA-REF-PAY','ancillaryIndex',1,'airlinePenalty','0','agencyFee','0',
   'lines',jsonb_build_array(jsonb_build_object('line',1,'gross','160','supplierCredit',:'recovery'))),
 'supplier',jsonb_build_object('date',:'today','amount',:'recovery','accountId',:'src'::jsonb->>'supplierControlAccount'),
 'customer',jsonb_build_object('date',:'today','accountId',:'cash','amount',:'payout'))) AS refund \gset
CREATE FUNCTION pg_temp.reject_credit(sub text, body jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.ticket_refund(sub,'aal2','qa','save',null,body);
 RAISE EXCEPTION 'Unexpected credit';
EXCEPTION WHEN check_violation OR unique_violation THEN RETURN;
END $$;
SELECT pg_temp.reject_credit(:'sub',jsonb_set(:'refund','{draft,pricing,ancillaryIndex}','2'));
SELECT pg_temp.reject_credit(:'sub',jsonb_set(:'refund'::jsonb#-'{draft,pricing,ancillaryIndex}','{draft,pricing,lines,0,gross}','"1215"'));
SELECT travel.ticket_refund(:'sub','aal2','qa','save',null,:'refund')->>'id' AS rid \gset
-- A company owner in Approval OFF must explicitly confirm the full refund
-- amount (including any offset against debt), even for ancillary-only credits.
\if :owner_direct
SELECT jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1,
 'ownerConfirmation',jsonb_build_object('kind','refund','amount','160.00','reason','Synthetic ancillary credit')) AS post \gset
CREATE FUNCTION pg_temp.must_confirm(subject text, refund_id uuid, payload jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.ticket_refund(subject,'aal2','qa','submit',refund_id,payload);
 RAISE EXCEPTION 'Unconfirmed owner refund accepted';
EXCEPTION WHEN check_violation THEN
 IF SQLERRM <> 'OWNER_POST_CONFIRMATION_REQUIRED' THEN RAISE; END IF;
END $$;
SELECT pg_temp.must_confirm(:'sub',:'rid',:'post'::jsonb-'ownerConfirmation');
SELECT pg_temp.must_confirm(:'sub',:'rid',jsonb_set(:'post','{ownerConfirmation,amount}','"0.01"'));
SELECT travel.ticket_refund(:'sub','aal2','qa','submit',:'rid',:'post')->>'journalId' AS credit \gset
SELECT travel.ticket_refund(:'sub','aal2','qa','submit',:'rid',:'post')->>'journalId' AS retried \gset
SELECT pg_temp.check_result(finance.approval_archive(:'sub',NULL,NULL,false,'direct')#>>'{items,0,decisionReason}'='Synthetic ancillary credit',
 'owner confirmation audit');
\else
SELECT travel.ticket_refund(:'sub','aal2','qa','submit',:'rid',jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1));
SET LOCAL app.current_actor_id=:'checker';
SELECT travel.ticket_refund(:'reviewer','aal2','qa','approve',:'rid',jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',2));
SELECT jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',3) AS post \gset
SELECT travel.ticket_refund(:'reviewer','aal2','qa','post',:'rid',:'post')->>'journalId' AS credit \gset
SELECT travel.ticket_refund(:'reviewer','aal2','qa','post',:'rid',:'post')->>'journalId' AS retried \gset
\endif
-- Run deferred checks as the posting officer before changing actor.
SET CONSTRAINTS ALL IMMEDIATE;
SET LOCAL app.current_actor_id=:'actor';
SELECT pg_temp.reject_credit(:'sub',jsonb_set(:'refund','{operationId}',to_jsonb(gen_random_uuid())));
SELECT travel.ticket_refund(:'sub','aal2','svc','source',:'sale','{}') AS after,
 travel.sale_receipt_register(:'sub',:'filters'::jsonb||'{"ancillaryGroup":"Service"}'::jsonb) AS reg \gset
-- The receipt view looks up refund history by number, then matches the exact sale ID.
SELECT pg_temp.check_result(EXISTS (
  SELECT FROM jsonb_array_elements(travel.ticket_refund(:'sub','aal2','qa','list',null,
    jsonb_build_object('search',:'src'::jsonb->>'number'))->'items') f
  WHERE f->>'status'='posted' AND f->>'id'=:'rid' AND f#>>'{draft,saleId}'=:'sale'
    AND (f#>>'{breakdown,dueOffset}')::numeric=160-:payout
    AND (f#>>'{breakdown,payout}')::numeric=:payout
), 'posted refund and correct allocation in the same receipt history');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS dash \gset
SELECT pg_temp.check_result(:'retried'=:'credit' AND (:'after'::jsonb->>'due')::numeric=:after_due
 AND (:'after'::jsonb#>>'{tickets,0,supplierRemaining}')::numeric=800
 AND (:'reg'::jsonb#>>'{items,0,collected}')::numeric=:bank_part+200
 AND (:'reg'::jsonb#>>'{items,0,outstanding}')::numeric=:after_due
 AND (SELECT (breakdown->>'payout')::numeric=:payout AND (breakdown->>'dueOffset')::numeric=160-:payout FROM travel.ticket_refund_revisions WHERE journal_id=:'credit')
 AND :'after'::jsonb#>>'{tickets,0,ancillaries,0,refunded}'='true'
 AND :'after'::jsonb#>>'{tickets,0,ancillaries,1,refunded}'='false'
 AND (:'after'::jsonb#>>'{tickets,0,grossRemaining}')::numeric=1000
 AND (SELECT sum((a->>'profit')::numeric)=:recovery-90 FROM jsonb_array_elements(:'reg'::jsonb->'ancillaryReport') a)
 AND (SELECT count(*) FROM accounting.journal_entries)=:'initial'::int+3
 AND (SELECT sum(base_debit)=160+:recovery AND sum(base_credit)=160+:recovery FROM accounting.journal_lines WHERE journal_id=:'credit')
 AND (:'dash'::jsonb#>>'{reconciliation,arDifference}')::numeric=0 AND (:'dash'::jsonb#>>'{reconciliation,apDifference}')::numeric=0
 AND NOT EXISTS (SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)),
 'independent ancillary refund, replay, flight intact, margin, AR, AP and balanced GL');
ROLLBACK;
