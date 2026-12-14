-- ADR-035. No company is enabled by this migration. Revoke by appending an empty kinds array.
BEGIN;
CREATE TABLE config.voucher_posting_rules (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL, policy_version_id uuid NOT NULL,
  effective_from date NOT NULL, installed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  roles text[] NOT NULL, kinds text[] NOT NULL, accounts jsonb NOT NULL,
  authority_ref text NOT NULL CHECK (btrim(authority_ref)<>''),
  CHECK (kinds <@ ARRAY['contra','payment','receive','journal','hotel','incentive']::text[]),
  CHECK (jsonb_typeof(accounts)='object'),
  CONSTRAINT voucher_rule_scope UNIQUE(tenant_id,company_id,id),
  CONSTRAINT voucher_rule_version FOREIGN KEY (tenant_id,company_id,policy_version_id)
    REFERENCES config.accounting_policy_versions(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX voucher_rule_active ON config.voucher_posting_rules(tenant_id,company_id,installed_at DESC,id DESC);
ALTER TABLE config.voucher_posting_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.voucher_posting_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY voucher_rule_scope ON config.voucher_posting_rules TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id))
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
REVOKE ALL ON config.voucher_posting_rules FROM PUBLIC,erp_app_runtime;
CREATE FUNCTION config.reject_voucher_rule_change() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'VOUCHER_POLICY_IMMUTABLE' USING ERRCODE='23514'; END $$;
REVOKE ALL ON FUNCTION config.reject_voucher_rule_change() FROM PUBLIC;
CREATE TRIGGER voucher_rule_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON config.voucher_posting_rules
  FOR EACH STATEMENT EXECUTE FUNCTION config.reject_voucher_rule_change();

ALTER TABLE accounting.posting_authorizations
  ADD COLUMN voucher_rule_id uuid,
  ADD COLUMN voucher_operation_id uuid,
  ADD COLUMN voucher_request_hash varchar(64),
  ADD COLUMN voucher_invoice_id uuid,
  ADD COLUMN voucher_kind text,
  ADD CONSTRAINT voucher_authority_rule FOREIGN KEY(tenant_id,company_id,voucher_rule_id)
    REFERENCES config.voucher_posting_rules(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT voucher_operation UNIQUE(tenant_id,company_id,prepared_by_id,voucher_operation_id),
  ADD CONSTRAINT voucher_invoice_once UNIQUE(tenant_id,company_id,voucher_invoice_id),
  DROP CONSTRAINT ck_posting_authorization_issuer,
  ADD CONSTRAINT ck_posting_authorization_issuer CHECK (
   (voucher_rule_id IS NULL AND voucher_operation_id IS NULL AND voucher_request_hash IS NULL
    AND voucher_kind IS NULL AND voucher_invoice_id IS NULL AND (
     (approved_by_id IS NOT NULL AND ticket_sale_policy_id IS NULL) OR
     (approved_by_id IS NULL AND ticket_sale_policy_id IS NOT NULL AND executor_id IS NOT NULL
      AND executor_id=prepared_by_id AND effect_hash IS NOT NULL AND expires_at IS NOT NULL
      AND evidence_ref ~ '^ticket-(sale|collection)-policy:[a-f0-9]{64}$')))
   OR (voucher_rule_id IS NOT NULL AND approved_by_id IS NULL AND ticket_sale_policy_id IS NULL
    AND voucher_operation_id IS NOT NULL AND voucher_request_hash IS NOT NULL AND voucher_request_hash ~ '^[a-f0-9]{64}$'
    AND voucher_kind IS NOT NULL AND voucher_kind IN ('contra','payment','receive','journal','hotel','incentive')
    AND (voucher_kind IN ('hotel','incentive'))=(voucher_invoice_id IS NOT NULL)
    AND executor_id IS NOT NULL AND executor_id=prepared_by_id AND effect_hash IS NOT NULL AND expires_at IS NOT NULL
    AND evidence_ref ~ '^voucher-policy:[a-f0-9]{64}$')
  );

CREATE FUNCTION accounting.active_voucher_rule(subject text,day date)
RETURNS config.voucher_posting_rules LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
  today date; rule config.voucher_posting_rules%ROWTYPE;
BEGIN
  IF accounting.journal_company_scope(t,c) IS NOT TRUE OR day IS NULL
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.post')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read')
    THEN RETURN NULL; END IF;
  SELECT (clock_timestamp() AT TIME ZONE timezone)::date INTO today FROM platform.companies WHERE (tenant_id,id)=(t,c);
  SELECT * INTO rule FROM config.voucher_posting_rules
    WHERE (tenant_id,company_id)=(t,c) AND effective_from<=today AND installed_at<=clock_timestamp()
    ORDER BY installed_at DESC,id DESC LIMIT 1;
  IF rule.id IS NULL OR day<rule.effective_from OR NOT EXISTS (
    SELECT 1 FROM config.accounting_policy_versions v JOIN config.company_financial_profiles f
    ON (f.tenant_id,f.company_id,f.id)=(v.tenant_id,v.company_id,v.profile_id)
    WHERE (v.tenant_id,v.company_id,v.id)=(t,c,rule.policy_version_id)
      AND v.status='approved' AND f.configuration_status='approved' AND f.professional_approval_status='approved'
      AND v.approved_at IS NOT NULL AND v.approved_by_user_id<>v.created_by_user_id
      AND v.approved_by_user_id<>actor AND nullif(btrim(v.professional_approval_ref),'') IS NOT NULL
      AND v.effective_from<=least(today,day) AND (v.effective_to IS NULL OR v.effective_to>=greatest(today,day)))
    OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(platform.resolve_user_memberships('supabase',subject)->'roleAssignments') x(a)
      WHERE a->>'tenantId'=t::text AND a->>'status'='active' AND a->>'roleCode'=ANY(rule.roles)
        AND (a->>'scopeLevel'='tenant' OR (a->>'scopeLevel'='company' AND a->>'companyId'=c::text)))
    THEN RETURN NULL; END IF;
  RETURN rule;
END $$;
REVOKE ALL ON FUNCTION accounting.active_voucher_rule(text,date) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION accounting.direct_voucher_options(subject text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
  today date; rule config.voucher_posting_rules%ROWTYPE;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  SELECT (clock_timestamp() AT TIME ZONE timezone)::date INTO today FROM platform.companies WHERE (tenant_id,id)=(t,c);
  rule:=accounting.active_voucher_rule(subject,today);
  IF rule.id IS NULL THEN RETURN '{"kinds":[]}'::jsonb; END IF;
  IF NOT accounting.workflow_actor_has(t,c,platform.current_actor_id(),subject,'travel.ticketing.cost')
     OR NOT accounting.workflow_actor_has(t,c,platform.current_actor_id(),subject,'travel.ticketing.draft') THEN
    RETURN jsonb_build_object('kinds',array_remove(array_remove(rule.kinds,'hotel'),'incentive'));
  END IF;
  RETURN jsonb_build_object('kinds',rule.kinds,'accounts',rule.accounts);
END $$;
REVOKE ALL ON FUNCTION accounting.direct_voucher_options(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounting.direct_voucher_options(text) TO erp_app_runtime;

-- Resolve the source from the immutable submitted invoice. Never infer accounts by their display names.
CREATE FUNCTION accounting.invoice_journal(confirmed jsonb, accounts jsonb, backdate_reason text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  invoice jsonb:=confirmed->'draft'; hotel boolean:=invoice->>'kind'='hotel';
  label text; amount numeric; side text; class text; aid uuid; lines jsonb:='[]';
  description text:=left(confirmed->>'number'||' · '||(confirmed->>'title'),500);
BEGIN
  IF hotel AND ((invoice ? 'sellingAccountId' AND invoice->>'sellingAccountId' IS DISTINCT FROM accounts->>'hotelIncome')
      OR (invoice ? 'costAccountId' AND invoice->>'costAccountId' IS DISTINCT FROM accounts->>'hotelCost'))
    THEN RAISE EXCEPTION 'VOUCHER_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
  FOR label, amount, side, class IN SELECT * FROM (VALUES
    (CASE WHEN hotel THEN 'hotelReceivable' ELSE 'incentiveReceivable' END,(confirmed#>>'{totals,net}')::numeric,'debit','asset'),
    (CASE WHEN hotel THEN 'hotelIncome' ELSE 'incentiveIncome' END,(confirmed#>>'{totals,gross}')::numeric,'credit','income'),
    ('incentiveTax',(confirmed#>>'{totals,tax}')::numeric,'credit','liability'),
    ('hotelCost',(invoice->>'costAmount')::numeric,'debit','expense'),
    ('hotelPayable',(invoice->>'costAmount')::numeric,'credit','liability')
  ) AS allocation(name,value,direction,classification) WHERE value>0 LOOP
    aid:=(accounts->>label)::uuid;
    IF NOT EXISTS (SELECT 1 FROM accounting.accounts a WHERE (a.tenant_id,a.company_id,a.id)=
         (platform.current_tenant_id(),platform.current_company_id(),aid)
       AND a.classification::text=class AND a.status='active' AND a.is_posting_account AND NOT a.is_control_account
       AND coalesce(a.account_subtype::text,'') NOT IN ('cash_in_hand','bank_account'))
      THEN RAISE EXCEPTION 'VOUCHER_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
    lines:=lines||jsonb_build_array(jsonb_build_object('accountId',aid,'classification',class,
       'direction',side,'currency',confirmed->>'currency','amount',amount::numeric(20,4)::text,'description',description));
  END LOOP;
  RETURN jsonb_strip_nulls(jsonb_build_object('accountingDate',invoice->>'entryDate','businessDate',invoice->>'entryDate',
    'description',description,'lines',lines,'backdateReason',backdate_reason));
END $$;
REVOKE ALL ON FUNCTION accounting.invoice_journal(jsonb,jsonb,text) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION accounting.voucher_authority_evidence(a accounting.posting_authorizations,w uuid)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT 'voucher-policy:'||accounting.journal_effect_digest(jsonb_build_array(
  a.tenant_id,a.company_id,a.prepared_by_id,a.voucher_rule_id,a.voucher_operation_id,a.voucher_request_hash,
  a.voucher_kind,a.voucher_invoice_id,w,a.request_hash,a.effect_hash))
$$;
REVOKE ALL ON FUNCTION accounting.voucher_authority_evidence(accounting.posting_authorizations,uuid) FROM PUBLIC,erp_app_runtime;

-- Bind the policy issuer to this exact revision. The central gateway still validates the actor,
-- effect digest, expiry, open period, account eligibility, posting evidence and the outbox.
CREATE FUNCTION accounting.assert_voucher_authority(cmd jsonb, a accounting.posting_authorizations,
  w accounting.journal_workflows, maker accounting.journal_workflow_revisions)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE rule config.voucher_posting_rules%ROWTYPE;
BEGIN
  rule:=accounting.active_voucher_rule(maker.prepared_subject,(cmd->>'accountingDate')::date);
  IF rule.id IS DISTINCT FROM a.voucher_rule_id OR NOT (a.voucher_kind=ANY(rule.kinds))
    OR maker.prepared_by_id IS DISTINCT FROM a.prepared_by_id OR w.kind<>'post' OR w.revision<>1
    OR cmd IS DISTINCT FROM accounting.manual_journal_command(w,maker.draft)
    OR a.evidence_ref IS DISTINCT FROM accounting.voucher_authority_evidence(a,w.id)
    OR coalesce(maker.draft->>'voucherKind','journal')<>(CASE WHEN a.voucher_invoice_id IS NULL THEN a.voucher_kind ELSE 'journal' END)
    THEN RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION accounting.assert_voucher_authority(jsonb,accounting.posting_authorizations,accounting.journal_workflows,accounting.journal_workflow_revisions) FROM PUBLIC,erp_app_runtime;

DO $migration$
DECLARE def text; patch record;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    ('accounting.post_journal(text,text,jsonb)'::regprocedure,
      $old$WHEN direct_sale THEN ticket_sale_policy_id IS NOT NULL ELSE approved_by_id<>prepared_by_id$old$,
      $new$WHEN direct_sale THEN ticket_sale_policy_id IS NOT NULL
        WHEN voucher_rule_id IS NOT NULL THEN command->>'sourceModule'='manual_journal' AND command->>'kind'='post'
        ELSE approved_by_id<>prepared_by_id$new$),
    ('accounting.workflow_receipt_check(jsonb,accounting.posting_authorizations,text)'::regprocedure,
      $old$  IF issuer.actor_id IS DISTINCT FROM receipt.approved_by_id$old$,
      $new$  IF receipt.voucher_rule_id IS NOT NULL THEN
    PERFORM accounting.assert_voucher_authority(command,receipt,w,maker);
    RETURN;
  END IF;
  IF issuer.actor_id IS DISTINCT FROM receipt.approved_by_id$new$)
  ) x(signature,old_text,new_text) LOOP
    def:=pg_get_functiondef(patch.signature);
    IF strpos(def,patch.old_text)=0 THEN RAISE EXCEPTION 'VOUCHER_GATEWAY_VERSION_MISMATCH'; END IF;
    EXECUTE replace(def,patch.old_text,patch.new_text);
  END LOOP;
END $migration$;

-- Enrich only rows the existing commercial register has already scoped to the operator.
CREATE FUNCTION travel.voucher_posted_summary(t uuid,c uuid,summary jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT summary || coalesce((
    SELECT jsonb_build_object('workflowId',j.source_document_id,'status','posted','journalNumber',j.journal_number)
    FROM accounting.posting_authorizations a JOIN accounting.journal_entries j
      ON (j.tenant_id,j.company_id,j.authorization_id)=(a.tenant_id,a.company_id,a.id)
     WHERE (a.tenant_id,a.company_id,a.voucher_invoice_id)=(t,c,(summary->>'id')::uuid)
  ),'{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION travel.voucher_posted_summary(uuid,uuid,jsonb) FROM PUBLIC,erp_app_runtime;
DO $migration$
DECLARE def text; patch record;
BEGIN
  def:=pg_get_functiondef('travel.commercial_voucher(text,text,text,jsonb)'::regprocedure);
  FOR patch IN SELECT * FROM (VALUES
    ($old$document_id,summary,r.draft AS latest_draft$old$,
     $new$document_id,travel.voucher_posted_summary(t,c,r.summary) AS summary,r.draft AS latest_draft$new$),
    ($old$RETURN (SELECT summary||jsonb_build_object('draft',r.draft)$old$,
     $new$RETURN (SELECT travel.voucher_posted_summary(t,c,r.summary)||jsonb_build_object('draft',r.draft)$new$),
    ($old$RETURN replay.summary||jsonb_build_object('draft',replay.draft);$old$,
     $new$RETURN travel.voucher_posted_summary(t,c,replay.summary)||jsonb_build_object('draft',replay.draft);$new$),
    ($old$IF doc IS NULL THEN doc:=accounting.journal_uuid_v7(); seq:=1;$old$,
     $new$IF EXISTS (SELECT 1 FROM accounting.posting_authorizations a
      WHERE (a.tenant_id,a.company_id,a.voucher_invoice_id)=(t,c,doc)) THEN
      RAISE EXCEPTION 'COMMERCIAL_VOUCHER_POSTED' USING ERRCODE='23514'; END IF;
  IF doc IS NULL THEN doc:=accounting.journal_uuid_v7(); seq:=1;$new$)
  ) x(old_text,new_text) LOOP
    IF strpos(def,patch.old_text)=0 THEN RAISE EXCEPTION 'VOUCHER_REGISTER_VERSION_MISMATCH %',patch.old_text; END IF;
    def:=replace(def,patch.old_text,patch.new_text);
  END LOOP;
  EXECUTE def;
END $migration$;

CREATE FUNCTION accounting.submit_confirmed_voucher(subject text,aal text,correlation text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
  t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
  op uuid:=(input->>'operationId')::uuid;
  request_hash_value text:=accounting.journal_effect_digest(input-'checkOnly');
  draft jsonb:=input->'draft'; invoice jsonb:=input->'invoice'; saved jsonb;
  kind_value text; day date; wf uuid; command jsonb; receipt jsonb; created jsonb;
  rule config.voucher_posting_rules%ROWTYPE; w accounting.journal_workflows%ROWTYPE;
  a accounting.posting_authorizations%ROWTYPE; effect record;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  PERFORM set_config('app.verified_aal',aal,true);
  PERFORM accounting.assert_journal_actor(subject,false);
  IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
  IF op IS NULL OR (draft IS NULL)=(invoice IS NULL)
    OR input-ARRAY['operationId','draft','invoice','checkOnly','backdateReason']<>'{}'::jsonb
    THEN RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514'; END IF;
  PERFORM accounting.lock_journal_company(t,c,true);
  PERFORM pg_advisory_xact_lock(hashtextextended('direct-voucher:'||t||':'||c||':'||actor||':'||op,0));
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read')
    OR (invoice IS NOT NULL AND (NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')
      OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
      OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read')))
    THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;

  SELECT * INTO a FROM accounting.posting_authorizations
    WHERE (tenant_id,company_id,prepared_by_id,voucher_operation_id)=(t,c,actor,op);
  IF FOUND THEN
    IF a.voucher_request_hash IS DISTINCT FROM request_hash_value
      THEN RAISE EXCEPTION 'WORKFLOW_IDEMPOTENCY_MISMATCH' USING ERRCODE='23505'; END IF;
    SELECT * INTO STRICT w FROM accounting.journal_workflows
      WHERE (tenant_id,company_id,authorization_id)=(t,c,a.id) AND status='posted';
    SELECT r.draft INTO STRICT draft FROM accounting.journal_workflow_revisions r
      WHERE (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(t,c,w.id,1);
    command:=accounting.manual_journal_command(w,draft);
    receipt:=accounting.journal_receipt(t,c,w.posted_journal_id,true);
  ELSE
    IF (input->>'checkOnly')::boolean THEN
      RAISE EXCEPTION 'VOUCHER_POSTING_ABSENT' USING ERRCODE='23514'; END IF;
    IF invoice IS NOT NULL THEN
      kind_value:=invoice->>'kind'; day:=(invoice->>'entryDate')::date;
      IF kind_value IS NULL OR kind_value NOT IN ('hotel','incentive') THEN
        RAISE EXCEPTION 'COMMERCIAL_VOUCHER_INVALID' USING ERRCODE='23514'; END IF;
    ELSE
      kind_value:=coalesce(draft->>'voucherKind','journal'); day:=(draft->>'accountingDate')::date;
      IF kind_value NOT IN ('journal','contra','payment','receive') OR draft->>'businessDate' IS NULL OR day IS NULL THEN
        RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514'; END IF;
    END IF;
    rule:=accounting.active_voucher_rule(subject,day);
    IF rule.id IS NULL OR NOT (kind_value=ANY(rule.kinds))
      THEN RAISE EXCEPTION 'VOUCHER_POLICY_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    IF invoice IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('commercial-voucher:'||t||':'||c,0));
      IF EXISTS(SELECT 1 FROM travel.commercial_voucher_revisions r
        WHERE (r.tenant_id,r.company_id,r.actor_id,r.operation_id)=(t,c,actor,op))
        THEN RAISE EXCEPTION 'WORKFLOW_IDEMPOTENCY_MISMATCH' USING ERRCODE='23505'; END IF;
      saved:=travel.commercial_voucher(subject,correlation,'save',jsonb_build_object('operationId',op,'draft',invoice));
      draft:=accounting.invoice_journal(saved,rule.accounts,input->>'backdateReason');
    END IF;

    IF EXISTS (SELECT 1 FROM audit.journal_workflow_events e
      WHERE (e.tenant_id,e.company_id,e.actor_id,e.operation_id)=(t,c,actor,op))
      THEN RAISE EXCEPTION 'WORKFLOW_IDEMPOTENCY_MISMATCH' USING ERRCODE='23505'; END IF;
    created:=accounting.manage_journal_workflow(subject,aal,correlation,'create',NULL,
      jsonb_build_object('operationId',op,'draft',draft));
    wf:=(created#>>'{workflow,id}')::uuid;
    PERFORM accounting.manage_journal_workflow(subject,aal,correlation,'submit',wf,
      jsonb_build_object('operationId',accounting.journal_uuid_v7(),'expectedVersion',1));
    SELECT * INTO STRICT w FROM accounting.journal_workflows WHERE (tenant_id,company_id,id)=(t,c,wf) AND status='submitted';
    command:=accounting.manual_journal_command(w,draft);
    SELECT * INTO STRICT effect FROM accounting.review_journal_effect(command);
    IF effect.issue IS NOT NULL THEN RAISE EXCEPTION '%',effect.issue USING ERRCODE='23514'; END IF;
    IF effect.effect->>'policyVersionId' IS DISTINCT FROM rule.policy_version_id::text
      THEN RAISE EXCEPTION 'VOUCHER_POLICY_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    a.id:=accounting.journal_uuid_v7(); a.tenant_id:=t; a.company_id:=c; a.prepared_by_id:=actor;
    a.voucher_operation_id:=op; a.voucher_rule_id:=rule.id; a.voucher_request_hash:=request_hash_value;
    a.voucher_kind:=kind_value; a.voucher_invoice_id:=(saved->>'id')::uuid;
    a.request_hash:=accounting.journal_request_hash(command); a.effect_hash:=effect.effect_hash;
    INSERT INTO accounting.posting_authorizations
      (id,tenant_id,company_id,prepared_by_id,executor_id,voucher_operation_id,voucher_rule_id,
       voucher_request_hash,voucher_kind,voucher_invoice_id,evidence_ref,request_hash,effect_hash,approved_at,expires_at)
    VALUES(a.id,t,c,actor,actor,op,rule.id,request_hash_value,kind_value,a.voucher_invoice_id,
      accounting.voucher_authority_evidence(a,w.id),a.request_hash,a.effect_hash,clock_timestamp(),clock_timestamp()+interval '1 minute');
    UPDATE accounting.journal_workflows SET status='approved',authorization_id=a.id,version=version+1
      WHERE (tenant_id,company_id,id)=(t,c,wf) RETURNING * INTO w;
    INSERT INTO audit.journal_workflow_events
      (id,tenant_id,company_id,workflow_id,revision,version,actor_id,actor_subject,action,correlation_id,authorization_id)
    VALUES(accounting.journal_uuid_v7(),t,c,w.id,1,w.version,actor,subject,'policy_authorized',correlation,a.id);
    UPDATE accounting.journal_workflows SET status='posting',version=version+1
      WHERE (tenant_id,company_id,id)=(t,c,wf) RETURNING * INTO w;
    command:=accounting.manual_journal_command(w,draft);
    receipt:=accounting.post_journal(subject,correlation,command);
  END IF;
  RETURN jsonb_build_object('command',command,'receipt',receipt,'result',jsonb_strip_nulls(jsonb_build_object(
    'workflowId',w.id,'journalId',receipt->>'journalId','journalNumber',receipt->>'journalNumber','invoiceId',a.voucher_invoice_id)));
END $$;
REVOKE ALL ON FUNCTION accounting.submit_confirmed_voucher(text,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounting.submit_confirmed_voucher(text,text,text,jsonb) TO erp_app_runtime;
COMMIT;
