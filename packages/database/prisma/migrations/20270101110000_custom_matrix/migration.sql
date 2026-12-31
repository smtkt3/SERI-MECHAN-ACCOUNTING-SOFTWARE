-- ADR-045/066. Explicit, versioned owner decisions. No new posting rights.
ALTER TABLE config.payment_approval_versions ADD COLUMN templates jsonb NOT NULL DEFAULT '[]';

-- An append-only projection of actual postings, shared across the maker's branches.
-- No runtime table grants. A cancelled request or replay cannot consume capacity.
CREATE TABLE audit.approval_usage (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, journal_id uuid NOT NULL,
 maker uuid NOT NULL, kind text NOT NULL, local_day date NOT NULL,
 amount numeric(36,4) NOT NULL CHECK(amount>0),
 PRIMARY KEY(tenant_id,company_id,journal_id),
 CONSTRAINT usage_journal_fk FOREIGN KEY(tenant_id,company_id,journal_id)
   REFERENCES accounting.journal_entries(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX usage_staff_day ON audit.approval_usage(tenant_id,company_id,local_day,maker,kind);
ALTER TABLE audit.approval_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.approval_usage FORCE ROW LEVEL SECURITY;
REVOKE ALL ON audit.approval_usage FROM PUBLIC,erp_app_runtime;
CREATE POLICY usage_read ON audit.approval_usage FOR SELECT USING(accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY usage_post ON audit.approval_usage FOR INSERT WITH CHECK(accounting.journal_company_scope(tenant_id,company_id));

CREATE FUNCTION finance.matrix_day() RETURNS date LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT (clock_timestamp() AT TIME ZONE timezone)::date FROM platform.companies
  WHERE (tenant_id,id)=(platform.current_tenant_id(),platform.current_company_id())
$$;

CREATE FUNCTION finance.valid_staff_decision(d jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT (jsonb_typeof(d)='object' AND d->>'mode' IN ('direct','review','limit')
  AND d-ARRAY['mode','limit','dailyLimit']='{}'
  AND (d?'limit')=(d->>'mode'='limit')
  AND (d->>'mode'<>'review' OR NOT d?'dailyLimit')
  AND NOT EXISTS (SELECT FROM jsonb_each(d) x WHERE key<>'mode' AND
   (jsonb_typeof(value)<>'string' OR value#>>'{}' !~ '^(0|[1-9][0-9]{0,15})([.][0-9]{1,4})?$' OR value#>>'{}' !~ '[1-9]'))) IS TRUE
$$;

CREATE FUNCTION finance.validate_staff_matrix(settings jsonb, directory jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE r jsonb; row_data jsonb; tpl jsonb; catalog jsonb:=coalesce(settings->'templates','[]');
BEGIN
 IF jsonb_typeof(catalog)<>'array' OR jsonb_array_length(catalog)>30 OR
  (SELECT count(DISTINCT lower(btrim(v->>'name'))) FROM jsonb_array_elements(catalog) v)<>jsonb_array_length(catalog)
 THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
 FOR tpl IN SELECT value FROM jsonb_array_elements(catalog) LOOP
  IF jsonb_typeof(tpl->'name') IS DISTINCT FROM 'string' OR length(btrim(tpl->>'name')) NOT BETWEEN 1 AND 48
    OR jsonb_typeof(tpl->'decisions') IS DISTINCT FROM 'object' OR tpl->'decisions'='{}'
    OR EXISTS (SELECT FROM jsonb_each(tpl->'decisions') x WHERE key NOT IN
      ('payment','contra','journal','supplier_payment','supplier_bill','sale','receipt','receive','advance','apply','ancillary','reissue')
      OR NOT finance.valid_staff_decision(value))
  THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
 END LOOP;
 FOR r IN SELECT value FROM jsonb_array_elements(settings->'rules') LOOP
  IF NOT r?'staffRules' THEN CONTINUE; END IF;
  IF jsonb_typeof(r->'staffRules')<>'array' OR jsonb_array_length(r->'staffRules')>500 OR
    (r->>'kind' IN ('supplier_correction','refund') AND r->'staffRules'<>'[]') OR
    (SELECT count(DISTINCT x->>'staffId') FROM jsonb_array_elements(r->'staffRules') x)<>jsonb_array_length(r->'staffRules')
  THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
  FOR row_data IN SELECT value FROM jsonb_array_elements(r->'staffRules') LOOP
   IF NOT finance.valid_staff_decision(row_data->'decision')
    OR NOT EXISTS(SELECT FROM jsonb_array_elements(directory) x WHERE x->>'id'=row_data->>'staffId')
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_INVALID' USING ERRCODE='23514'; END IF;
  END LOOP;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION finance.matrix_gate(h platform.company_owner_history, maker uuid, category text, branches jsonb)
 RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE cfg config.payment_approval_versions; gate jsonb; restriction jsonb; route jsonb;
 k text:=CASE WHEN category IN ('hotel','incentive') THEN 'supplier_bill' ELSE category END;
 remaining numeric; today date;
BEGIN
 SELECT * INTO cfg FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(platform.current_tenant_id(),platform.current_company_id())
 ORDER BY revision DESC LIMIT 1;
 IF k IN ('refund','supplier_correction') THEN RETURN '{"mode":"review"}'; END IF;
 IF NOT coalesce(cfg.enabled,false) THEN RETURN '{"mode":"direct"}'; END IF;
 IF cfg.strict_review THEN RETURN '{"mode":"review"}'; END IF;
 SELECT r INTO route FROM jsonb_array_elements(cfg.rules) r WHERE r->>'kind'=k;
 SELECT a->'decision' INTO gate FROM jsonb_array_elements(route->'staffRules') a WHERE a->>'staffId'=maker::text;
 -- Explicit decisions replace the staff default. Existing restrictions are hard ceilings.
 gate:=coalesce(gate,finance.posting_gate(h,maker,k),CASE WHEN k IN ('receipt','receive','sale','advance','apply','ancillary','reissue')
   THEN '{"mode":"direct"}'::jsonb ELSE '{"mode":"review"}'::jsonb END);
 IF gate->>'mode'='review' THEN RETURN gate; END IF;
 IF gate?'dailyLimit' THEN
   today:=finance.matrix_day();
   IF today IS NULL THEN RAISE insufficient_privilege; END IF;
   SELECT (gate->>'dailyLimit')::numeric-coalesce(sum(u.amount),0) INTO remaining FROM audit.approval_usage u
    WHERE (u.tenant_id,u.company_id,u.local_day,u.maker,u.kind)=(cfg.tenant_id,cfg.company_id,today,matrix_gate.maker,k);
   IF remaining<=0 THEN RETURN '{"mode":"review"}'; END IF;
   gate:=jsonb_build_object('mode','limit','limit',least(remaining,(gate->>'limit')::numeric)::text);
 END IF;
 FOR restriction IN SELECT a FROM jsonb_array_elements(route->'restrictions') a LOOP
  IF finance.reviewer_match(cfg.tenant_id,cfg.company_id,maker,restriction,branches) OR
    (restriction->>'target'='branch' AND coalesce(jsonb_array_length(branches),0)=0) THEN
   IF restriction->>'limit' IS NULL THEN RETURN '{"mode":"review"}'; END IF;
   IF gate->>'mode'='direct' OR (gate->>'limit')::numeric>(restriction->>'limit')::numeric THEN
     gate:=jsonb_build_object('mode','limit','limit',restriction->>'limit');
   END IF;
  END IF;
 END LOOP;
 RETURN gate;
END $$;
ALTER FUNCTION finance.needs_review(text,numeric,jsonb) VOLATILE;
ALTER FUNCTION finance.has_direct_voucher(accounting.journal_workflows) VOLATILE;

-- Run under the existing exclusive company posting lock. The two detail triggers
-- identify service and credit subtypes from the business record, never a label.
CREATE FUNCTION finance.record_matrix_usage() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=NEW.tenant_id; c uuid:=NEW.company_id; j accounting.journal_entries; a accounting.posting_authorizations;
 k text; total numeric; branches jsonb; today date; picked text; reviewed boolean;
BEGIN
 IF NEW.journal_id IS NULL THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='receipt_edits' THEN
   k:=NEW.ticket_service->>'kind';
   IF k IS NULL OR k NOT IN ('ancillary','reissue') THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='party_credits' THEN
   k:=NEW.kind;
   IF k NOT IN ('advance','apply') THEN RETURN NEW; END IF;
 END IF;
 SELECT * INTO STRICT j FROM accounting.journal_entries WHERE (tenant_id,company_id,id)=(t,c,NEW.journal_id);
 SELECT * INTO STRICT a FROM accounting.posting_authorizations WHERE (tenant_id,company_id,id)=(t,c,j.authorization_id);
 IF k IS NULL THEN
   IF j.source_document_type IN ('party_credit','receipt_adjustment') OR j.reverses_id IS NOT NULL THEN RETURN NEW; END IF;
   k:=CASE WHEN a.voucher_kind IN ('hotel','incentive') OR a.voucher_invoice_id IS NOT NULL THEN 'supplier_bill'
     WHEN a.voucher_kind IS NOT NULL THEN a.voucher_kind
     WHEN j.source_document_type='ticket_sale' THEN 'sale'
     WHEN j.source_document_type='receipt_voucher' THEN 'receipt'
     WHEN j.source_document_type='ticket_refund' THEN 'refund'
     WHEN j.source_document_type IN ('supplier_correction','supplier_payment') THEN j.source_document_type
     WHEN j.source_document_type='payment_voucher' THEN 'payment'
     WHEN j.source_document_type='receive_voucher' THEN 'receive'
     WHEN j.source_document_type='contra_voucher' THEN 'contra'
     WHEN j.source_document_type='journal_workflow' THEN 'journal' END;
   IF k IS NULL THEN RETURN NEW; END IF;
   IF a.approved_by_id IS NOT NULL AND k IN ('payment','contra','receive','journal') THEN
    SELECT q.kind INTO picked FROM finance.payment_approval_requests q WHERE (q.tenant_id,q.company_id,q.state,q.digest)=(t,c,'approved',a.effect_hash)
      AND q.source_id::text=j.source_document_id::text AND q.kind IN ('payment','contra','receive','journal','supplier_bill');
    k:=coalesce(picked,k);
   END IF;
 END IF;
 SELECT sum(l.base_debit),coalesce(jsonb_agg(DISTINCT l.branch_id) FILTER(WHERE l.branch_id IS NOT NULL),'[]')
  INTO total,branches FROM accounting.journal_lines l WHERE (l.tenant_id,l.company_id,l.journal_id)=(t,c,j.id);
 IF j.branch_id IS NOT NULL THEN branches:=branches||jsonb_build_array(j.branch_id); END IF;
 SELECT (j.posted_at AT TIME ZONE timezone)::date INTO STRICT today FROM platform.companies WHERE (tenant_id,id)=(t,c);
 reviewed:=a.approved_by_id IS NOT NULL AND a.approved_by_id<>a.prepared_by_id;
 IF NOT reviewed AND finance.approval_mode()='custom' AND
    (a.prepared_by_id IS DISTINCT FROM platform.current_actor_id() OR finance.needs_review(k,total,branches))
 THEN RAISE EXCEPTION 'PAYMENT_FINAL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 INSERT INTO audit.approval_usage(tenant_id,company_id,journal_id,maker,kind,local_day,amount)
 VALUES(t,c,j.id,a.prepared_by_id,k,today,total);
 RETURN NEW;
END $$;
CREATE TRIGGER matrix_post AFTER INSERT ON audit.financial_posting_events FOR EACH ROW EXECUTE FUNCTION finance.record_matrix_usage();
CREATE TRIGGER matrix_service AFTER INSERT ON travel.receipt_edits FOR EACH ROW EXECUTE FUNCTION finance.record_matrix_usage();
CREATE TRIGGER matrix_credit AFTER INSERT ON finance.party_credits FOR EACH ROW EXECUTE FUNCTION finance.record_matrix_usage();

REVOKE ALL ON FUNCTION finance.matrix_day(),finance.record_matrix_usage(),finance.validate_staff_matrix(jsonb,jsonb),
 finance.valid_staff_decision(jsonb) FROM PUBLIC,erp_app_runtime;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='approval_settings';
 IF strpos(src,$old$ OR rule ? 'restrictions'$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$ OR rule ? 'restrictions'$old$,$new$$new$);
 IF strpos(src,$old$   FOR rule IN SELECT value FROM jsonb_array_elements(input->'rules') LOOP$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$   FOR rule IN SELECT value FROM jsonb_array_elements(input->'rules') LOOP$old$,$new$   PERFORM finance.validate_staff_matrix(input,finance.approval_targets(t,c,actor)->'staff');
   FOR rule IN SELECT value FROM jsonb_array_elements(input->'rules') LOOP$new$);
 IF strpos(src,$old$saved_by,enabled,strict_review)$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$saved_by,enabled,strict_review)$old$,$new$saved_by,enabled,strict_review,templates)$new$);
 IF strpos(src,$old$chosen='strict') RETURNING *$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$chosen='strict') RETURNING *$old$,$new$chosen='strict',coalesce(input->'templates',cfg.templates,'[]')) RETURNING *$new$);
 IF strpos(src,$old$'targets',finance.approval_targets(t,c,actor),$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$'targets',finance.approval_targets(t,c,actor),$old$,$new$'targets',finance.approval_targets(t,c,actor),
 'templates',CASE WHEN actor=platform.company_owner(t,c) THEN coalesce(cfg.templates,'[]') ELSE '[]'::jsonb END,
 'usageDay',finance.matrix_day(),
 'usage',CASE WHEN actor=platform.company_owner(t,c) THEN coalesce((
  SELECT jsonb_agg(jsonb_build_object('staffId',s.maker,'kind',s.kind,'amount',s.total::text)) FROM (
    SELECT u.maker,u.kind,sum(u.amount) total FROM audit.approval_usage u WHERE (u.tenant_id,u.company_id)=(t,c)
      AND u.local_day=(SELECT finance.matrix_day()) GROUP BY u.maker,u.kind) s),'[]') ELSE '[]'::jsonb END,$new$);
 IF strpos(src,$old$'rules',coalesce(cfg.rules,'[]'::jsonb)$old$)=0 THEN RAISE EXCEPTION 'Unexpected approval_settings definition'; END IF;
 src:=replace(src,$old$'rules',coalesce(cfg.rules,'[]'::jsonb)$old$,$new$'rules',CASE WHEN actor=platform.company_owner(t,c) THEN coalesce(cfg.rules,'[]'::jsonb) ELSE coalesce((SELECT jsonb_agg(v-'staffRules') FROM jsonb_array_elements(cfg.rules) v),'[]') END$new$);
 EXECUTE src;
END $upgrade$;

-- Bind consolidated requests to their verified branch.

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='platform'::regnamespace AND proname='stamp_record_branch';
 IF strpos(src,$old$  IF f='journal' THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected stamp_record_branch definition'; END IF;
 src:=replace(src,$old$  IF f='journal' THEN$old$,$new$  -- A company-wide maker can submit a branch-specific approval. Bind only
  -- the single branch resolved by the server, retaining all existing scope checks.
  IF f='request' AND TG_TABLE_SCHEMA='finance' AND TG_TABLE_NAME='payment_approval_requests'
     AND jsonb_array_length(row_data#>'{snapshot,branches}')=1 THEN
    stated:=(row_data#>>'{snapshot,branches,0}')::uuid;
    IF stated IS NOT NULL AND NOT EXISTS(SELECT FROM platform.branches b
      WHERE (b.tenant_id,b.company_id,b.id,b.status)=(NEW.tenant_id,NEW.company_id,stated,'active'))
    THEN RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
  END IF;
  IF f='journal' THEN$new$);
 IF strpos(src,$old$  IF existing IS NULL THEN$old$)=0 THEN RAISE EXCEPTION 'Unexpected stamp_record_branch definition'; END IF;
 src:=replace(src,$old$  IF existing IS NULL THEN$old$,$new$  -- A verified, branch-specific ticket sale and its one-use posting proof
  -- share a branch. Never reassign an existing authorization or tag unrelated workflows.
  IF f='journal' AND TG_TABLE_SCHEMA='accounting' AND TG_TABLE_NAME='journal_entries'
    AND row_data->>'source_document_type'='ticket_sale' AND stated=target AND op IS NULL THEN
    INSERT INTO platform.record_branches(tenant_id,company_id,family,record_id,branch_id)
    SELECT NEW.tenant_id,NEW.company_id,'authorization',a.id,target
    FROM accounting.posting_authorizations a
    JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id,d.authorization_id) =
       (a.tenant_id,a.company_id,(row_data->>'source_document_id')::uuid,a.id)
    JOIN platform.record_branches rb ON (rb.tenant_id,rb.company_id,rb.family,rb.record_id,rb.branch_id)=
       (d.tenant_id,d.company_id,'ticket',d.id,target)
    WHERE (a.tenant_id,a.company_id,a.id)=(NEW.tenant_id,NEW.company_id,(row_data->>'authorization_id')::uuid)
      AND d.kind='sale' AND a.ticket_sale_policy_id IS NOT NULL AND a.evidence_ref LIKE 'ticket-sale-policy:%'
    ON CONFLICT DO NOTHING;
  END IF;
  IF existing IS NULL THEN$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='_review_route_payment_approval';
 IF strpos(src,$old$ OR (prepared IS NOT NULL AND NOT cfg.strict_review)$old$)=0 THEN RAISE EXCEPTION 'Unexpected _review_route_payment_approval definition'; END IF;
 src:=replace(src,$old$ OR (prepared IS NOT NULL AND NOT cfg.strict_review)$old$,$new$$new$);
 IF strpos(src,$old$route:=route||jsonb_build_object('primaryId'$old$)=0 THEN RAISE EXCEPTION 'Unexpected _review_route_payment_approval definition'; END IF;
 src:=replace(src,$old$route:=route||jsonb_build_object('primaryId'$old$,$new$route:=(route-'staffRules')||jsonb_build_object('primaryId'$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='execute_strict_operation';
 IF strpos(src,$old$finance.approval_mode() IS DISTINCT FROM 'strict'$old$)=0 THEN RAISE EXCEPTION 'Unexpected execute_strict_operation definition'; END IF;
 src:=replace(src,$old$finance.approval_mode() IS DISTINCT FROM 'strict'$old$,$new$NOT finance.payment_approval_active()$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='assert_ticket_posting';
 IF strpos(src,$old$finance.approval_mode() IS DISTINCT FROM 'strict'$old$)=0 THEN RAISE EXCEPTION 'Unexpected assert_ticket_posting definition'; END IF;
 src:=replace(src,$old$finance.approval_mode() IS DISTINCT FROM 'strict'$old$,$new$NOT finance.payment_approval_active()$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='_review_credit_event';
 IF strpos(src,$old$finance.approval_mode() IS DISTINCT FROM 'strict'$old$)=0 THEN RAISE EXCEPTION 'Unexpected _review_credit_event definition'; END IF;
 src:=replace(src,$old$finance.approval_mode() IS DISTINCT FROM 'strict'$old$,$new$NOT finance.payment_approval_active()$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='reviewed_sale';
 IF strpos(src,$old$finance.approval_mode()='strict'$old$)=0 THEN RAISE EXCEPTION 'Unexpected reviewed_sale definition'; END IF;
 src:=replace(src,$old$finance.approval_mode()='strict'$old$,$new$finance.payment_approval_active()$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='_review_receipt_edit_allowed';
 IF strpos(src,$old$finance.approval_mode()='strict'$old$)=0 THEN RAISE EXCEPTION 'Unexpected _review_receipt_edit_allowed definition'; END IF;
 src:=replace(src,$old$finance.approval_mode()='strict'$old$,$new$finance.payment_approval_active()$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='decide_payment_approval';
 IF strpos(src,$old$finance.approval_mode()='strict'$old$)=0 THEN RAISE EXCEPTION 'Unexpected decide_payment_approval definition'; END IF;
 src:=replace(src,$old$finance.approval_mode()='strict'$old$,$new$finance.payment_approval_active()$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='_review_post_ticket_service';
 IF strpos(src,$old$reviewing IS DISTINCT FROM (finance.approval_mode()='strict')$old$)=0 THEN RAISE EXCEPTION 'Unexpected _review_post_ticket_service definition'; END IF;
 src:=replace(src,$old$reviewing IS DISTINCT FROM (finance.approval_mode()='strict')$old$,$new$(reviewing AND NOT finance.payment_approval_active()) OR (NOT reviewing AND finance.approval_mode()='strict')$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='submit_strict_operation';
 IF strpos(src,$old$finance.approval_mode() IS DISTINCT FROM 'strict'$old$)=0 THEN RAISE EXCEPTION 'Unexpected submit_strict_operation definition'; END IF;
 src:=replace(src,$old$finance.approval_mode() IS DISTINCT FROM 'strict'$old$,$new$NOT finance.payment_approval_active()$new$);
 IF strpos(src,$old$   PERFORM finance._review_route_payment_approval(category$old$)=0 THEN RAISE EXCEPTION 'Unexpected submit_strict_operation definition'; END IF;
 src:=replace(src,$old$   PERFORM finance._review_route_payment_approval(category$old$,$new$   -- A Custom preview is disposable. Only the server-resolved total can take the direct path.
   IF NOT finance.needs_review(category,(preview->>'amount')::numeric,preview->'branches') THEN RETURN NULL; END IF;
   PERFORM finance._review_route_payment_approval(category$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='finance'::regnamespace AND proname='credit_command';
 IF strpos(src,$old$finance.approval_mode()='strict'$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_command definition'; END IF;
 src:=replace(src,$old$finance.approval_mode()='strict'$old$,$new$finance.payment_approval_active()$new$);
 IF strpos(src,$old$  ELSE result:=finance.credit_event(sub,aal,corr,args); END IF;$old$)=0 THEN RAISE EXCEPTION 'Unexpected credit_command definition'; END IF;
 src:=replace(src,$old$  ELSE result:=finance.credit_event(sub,aal,corr,args); END IF;$old$,$new$  END IF;
  IF result IS NULL THEN result:=finance.credit_event(sub,aal,corr,args); END IF;$new$);
 EXECUTE src;
END $upgrade$;

DO $upgrade$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT src FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='ticketing_write';
 IF strpos(src,$old$finance.approval_mode()='strict'$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$finance.approval_mode()='strict'$old$,$new$finance.payment_approval_active()$new$);
 IF strpos(src,$old$finance.approval_mode() IS DISTINCT FROM 'strict'$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$finance.approval_mode() IS DISTINCT FROM 'strict'$old$,$new$NOT finance.payment_approval_active()$new$);
 IF strpos(src,$old$      RETURN finance.submit_strict_operation(subject,aal,correlation,requested,input,fingerprint);$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$      RETURN finance.submit_strict_operation(subject,aal,correlation,requested,input,fingerprint);$old$,$new$      prepared:=finance.submit_strict_operation(subject,aal,correlation,requested,input,fingerprint);
      IF prepared IS NOT NULL THEN RETURN prepared; END IF;$new$);
 IF strpos(src,$old$      OR (input ? 'collectionPlan' AND finance.needs_review('receipt',$old$)=0 THEN RAISE EXCEPTION 'Unexpected ticketing_write definition'; END IF;
 src:=replace(src,$old$      OR (input ? 'collectionPlan' AND finance.needs_review('receipt',$old$,$new$      OR (input ? 'applyCredit' AND finance.needs_review('apply',travel.ticket_amount(input->>'applyCredit'),jsonb_build_array(draft->>'branchId')))
      OR (input ? 'collectionPlan' AND finance.needs_review('receipt',$new$);
 EXECUTE src;
END $upgrade$;
