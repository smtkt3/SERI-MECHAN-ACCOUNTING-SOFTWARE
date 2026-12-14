-- ADR-036. Deploying the functions never activates a company. The restricted installer
-- records an owner mandate in the existing append-only registry, under the company lock.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION accounting.owner_posting_policy(t uuid, c uuid, day date)
RETURNS uuid LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  WITH latest AS (
    SELECT r.* FROM config.voucher_posting_rules r
    JOIN platform.companies co ON (co.tenant_id,co.id)=(r.tenant_id,r.company_id)
    WHERE (r.tenant_id,r.company_id)=(t,c) AND accounting.journal_company_scope(t,c)
      AND co.status='active' AND r.installed_at<=clock_timestamp()
      AND r.effective_from<=(transaction_timestamp() AT TIME ZONE co.timezone)::date
    ORDER BY r.installed_at DESC,r.id DESC LIMIT 1
  )
  SELECT v.id
    FROM latest r JOIN config.accounting_policy_versions v
      ON (v.tenant_id,v.company_id,v.id)=(t,c,r.policy_version_id)
    JOIN config.company_financial_profiles f
      ON (f.tenant_id,f.company_id,f.id)=(t,c,v.profile_id)
    JOIN platform.companies co ON (co.tenant_id,co.id)=(t,c)
    WHERE r.authority_ref='owner-managed-v1:'||platform.current_actor_id()::text
      AND r.kinds @> ARRAY['contra','payment','receive','journal']::text[]
      AND r.kinds <@ ARRAY['contra','payment','receive','journal']::text[]
      AND cardinality(r.roles)=1 AND r.accounts='{}'::jsonb
      AND v.policy_payload#>>'{ownerManagedPostingV1,ownerId}'=platform.current_actor_id()::text
      AND v.policy_payload#>>'{ownerManagedPostingV1,role}'=r.roles[1]
      AND v.approved_by_user_id=platform.current_actor_id() AND v.approved_at IS NOT NULL
      AND f.approved_by_user_id=v.approved_by_user_id AND f.approved_at IS NOT NULL
      AND v.created_by_user_id<>v.approved_by_user_id
      AND f.configuration_status='approved' AND v.status='approved'
      AND v.policy_version=f.current_policy_version AND v.policy_payload=f.policy_payload
      AND f.professional_approval_status='unapproved'
      AND f.professional_approval_ref IS NULL AND v.professional_approval_ref IS NULL
      AND f.financial_year_end_month IS NOT NULL AND f.financial_year_end_day IS NOT NULL
      AND v.base_currency_code=co.base_currency AND v.reporting_currency_code=co.base_currency
      AND f.reporting_currency_code=co.base_currency AND f.monetary_rounding_mode=v.monetary_rounding_mode
      AND v.principal_vs_agent_policy=f.principal_vs_agent_policy
      AND v.principal_vs_agent_policy='principal_gross'
      AND v.effective_from=r.effective_from AND day>=v.effective_from
      AND v.effective_to>=greatest(day,(transaction_timestamp() AT TIME ZONE co.timezone)::date)
$$;
REVOKE ALL ON FUNCTION accounting.owner_posting_policy(uuid,uuid,date) FROM PUBLIC,erp_app_runtime;

-- New, explicitly submitted customer receipts and supplier payments reuse ticket_prepare,
-- allocation locks, the existing post block and the immutable ticket revision.
ALTER TABLE travel.ticket_documents DROP CONSTRAINT ck_ticket_document_posting_authority,
  ADD CONSTRAINT ck_ticket_document_posting_authority CHECK (
    ((status IN ('approved','posting','posted')) =
      ((approved_by IS NOT NULL OR direct_posting) AND executor_id IS NOT NULL
        AND authorization_id IS NOT NULL AND expires_at IS NOT NULL))
    AND (NOT direct_posting OR (
      status IN ('posting','posted') AND approved_by IS NULL AND executor_id = prepared_by
      AND ((kind='sale' AND document_number IS NOT NULL AND document_number ~ '^TR-[0-9]{4}-[0-9]+$')
        OR (kind IN ('receipt','supplier_payment') AND (status='posting' OR
          (document_number IS NOT NULL AND document_number LIKE
            CASE kind WHEN 'receipt' THEN 'RV-%' ELSE 'SP-%' END))))
    ))
  );

DO $issuers$
DECLARE check_def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT check_def FROM pg_constraint
    WHERE conrelid='accounting.posting_authorizations'::regclass AND conname='ck_posting_authorization_issuer';
  IF strpos(check_def,'ticket-(sale|collection)-policy:')=0 THEN RAISE EXCEPTION 'Unexpected issuer constraint'; END IF;
  ALTER TABLE accounting.posting_authorizations DROP CONSTRAINT ck_posting_authorization_issuer;
  EXECUTE 'ALTER TABLE accounting.posting_authorizations ADD CONSTRAINT ck_posting_authorization_issuer '||
    replace(check_def,'ticket-(sale|collection)-policy:','ticket-(sale|collection|voucher)-policy:');
END $issuers$;

CREATE FUNCTION accounting.owner_ticket_kinds(subject text,day date,rule config.voucher_posting_rules)
RETURNS text[] LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id(); kinds text[]:='{}';
BEGIN
  IF rule.authority_ref IS DISTINCT FROM 'owner-managed-v1:'||actor::text OR actor IS NULL
    OR (rule.tenant_id,rule.company_id) IS DISTINCT FROM (t,c)
    OR travel.ticket_nominated(t,c,actor,subject,day) IS NOT TRUE
    OR accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') IS NOT TRUE
  THEN RETURN kinds; END IF;
  IF 'receive'=ANY(rule.kinds) AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.collect') THEN
    kinds:=array_append(kinds,'receipt');
  END IF;
  IF 'payment'=ANY(rule.kinds) AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.pay')
    AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost') THEN
    kinds:=array_append(kinds,'supplier_payment');
  END IF;
  RETURN kinds;
END $$;
REVOKE ALL ON FUNCTION accounting.owner_ticket_kinds(text,date,config.voucher_posting_rules) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION accounting.owner_ticket_evidence(w travel.ticket_documents,subject text,draft jsonb,policy_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE rule config.voucher_posting_rules%ROWTYPE;
BEGIN
  rule:=accounting.active_voucher_rule(subject,w.accounting_date);
  IF rule.id IS NULL OR rule.policy_version_id IS DISTINCT FROM policy_id
    OR w.prepared_by IS DISTINCT FROM platform.current_actor_id() OR w.prepared_subject IS DISTINCT FROM subject
    OR w.revision<>1 OR w.kind IS DISTINCT FROM draft->>'kind'
    OR (w.kind=ANY(accounting.owner_ticket_kinds(subject,w.accounting_date,rule))) IS NOT TRUE
    OR platform.workspace_assurance_satisfied(current_setting('app.verified_aal',true)) IS NOT TRUE
    OR travel.ticket_sources_allowed(w.tenant_id,w.company_id,w.prepared_by,subject,draft) IS NOT TRUE
  THEN RAISE EXCEPTION 'VOUCHER_POLICY_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  RETURN 'ticket-voucher-policy:'||accounting.journal_effect_digest(jsonb_build_array(
    rule.id,policy_id,w.tenant_id,w.company_id,w.prepared_by,w.kind,w.id,w.revision,draft));
END $$;
REVOKE ALL ON FUNCTION accounting.owner_ticket_evidence(travel.ticket_documents,text,jsonb,uuid) FROM PUBLIC,erp_app_runtime;

-- Keep the independently reviewed path intact. The role, subject, branch, source,
-- permission and exact command checks run in the original functions in both modes.
DO $migration$
DECLARE patch record; def text; fn text;
BEGIN
  FOR fn IN SELECT unnest(ARRAY['accounting.confirmed_sale_policy(uuid,uuid,uuid,text,jsonb)',
    'accounting.active_voucher_rule(text,date)','accounting.resolve_journal_effect(jsonb,uuid)',
    'accounting.post_journal(text,text,jsonb)','accounting.direct_voucher_options(text)',
    'accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)',
    'travel.ticketing_write(text,text,text,text,uuid,jsonb)']) LOOP
    def:=replace(pg_get_functiondef(fn::regprocedure),E'\r\n',E'\n');
    FOR patch IN SELECT * FROM (VALUES
    ('accounting.direct_voucher_options(text)',
      $old$IF NOT accounting.workflow_actor_has(t,c,platform.current_actor_id(),subject,'travel.ticketing.cost')$old$,
      $new$rule.kinds:=rule.kinds||accounting.owner_ticket_kinds(subject,today,rule);
  IF NOT accounting.workflow_actor_has(t,c,platform.current_actor_id(),subject,'travel.ticketing.cost')$new$),
    ('accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)',
      $old$NOT IN ('ticket_sale','receipt_voucher')$old$,
      $new$NOT IN ('ticket_sale','receipt_voucher','supplier_payment')$new$),
    ('accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)',
      $old$IF command->>'sourceDocumentType' = 'receipt_voucher' THEN$old$,
      $new$IF a.evidence_ref LIKE 'ticket-voucher-policy:%' THEN
    IF command->>'sourceDocumentType' IS DISTINCT FROM
          (CASE w.kind WHEN 'receipt' THEN 'receipt_voucher' WHEN 'supplier_payment' THEN 'supplier_payment' END)
      OR a.evidence_ref IS DISTINCT FROM accounting.owner_ticket_evidence(w,subject,draft,a.ticket_sale_policy_id)
    THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
    RETURN;
  END IF;
  IF command->>'sourceDocumentType' = 'receipt_voucher' THEN$new$),
    ('travel.ticketing_write(text,text,text,text,uuid,jsonb)',
      $old$direct_rule jsonb;$old$,
      $new$direct_rule jsonb;
  owner_voucher boolean := coalesce(input->'postVoucher'='true'::jsonb,false);
  owner_evidence text;$new$),
    ('travel.ticketing_write(text,text,text,text,uuid,jsonb)',
      $old$IF document_kind IS NULL OR document_kind NOT IN$old$,
      $new$IF owner_voucher THEN
    IF action_name IS DISTINCT FROM 'create' OR document_kind NOT IN ('receipt','supplier_payment')
      OR input-ARRAY['operationId','postVoucher','draft','planSource']<>'{}'::jsonb
      OR (document_kind='supplier_payment' AND input ? 'planSource')
    THEN RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514'; END IF;
    IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE THEN
      RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
    END IF;
  END IF;
  IF document_kind IS NULL OR document_kind NOT IN$new$),
    ('travel.ticketing_write(text,text,text,text,uuid,jsonb)',
      $old$OR (record_receipt AND w.direct_posting) THEN w.journal_id END$old$,
      $new$OR ((record_receipt OR owner_voucher) AND w.direct_posting) THEN w.journal_id END$new$),
    ('travel.ticketing_write(text,text,text,text,uuid,jsonb)',
      $old$IF direct_rule IS NOT NULL THEN
      prepared := travel.ticket_prepare(w,draft);$old$,
      $new$IF owner_voucher THEN
      PERFORM set_config('app.verified_aal',aal,true);
      direct_rule:=jsonb_build_object('policyId',(accounting.active_voucher_rule(subject,w.accounting_date)).policy_version_id);
      owner_evidence:=accounting.owner_ticket_evidence(w,subject,draft,(direct_rule->>'policyId')::uuid);
      prepared:=travel.ticket_prepare(w,draft);
      command:=prepared->'command';
      IF prepared#>>'{effect,policyVersionId}' IS DISTINCT FROM direct_rule->>'policyId'
      THEN RAISE EXCEPTION 'VOUCHER_POLICY_UNAVAILABLE' USING ERRCODE='23514'; END IF;
      action_at:=clock_timestamp();
      approval_id:=accounting.journal_uuid_v7();
      INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,executor_id,
        ticket_sale_policy_id,evidence_ref,request_hash,effect_hash,approved_at,expires_at)
      VALUES(approval_id,t,c,actor,actor,(direct_rule->>'policyId')::uuid,owner_evidence,
        accounting.journal_request_hash(command),prepared->>'effectHash',action_at,action_at+interval '1 minute');
      updated_history:=jsonb_build_object('issuer','accounting.owner-ticket-voucher',
        'policyVersionId',direct_rule->>'policyId','authorizationId',approval_id,'revision',w.revision,
        'effectHash',prepared->>'effectHash');
      UPDATE travel.ticket_documents SET status='posting',direct_posting=true,authorization_id=approval_id,
        executor_id=actor,expires_at=action_at+interval '1 minute'
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
    ELSIF direct_rule IS NOT NULL THEN
      prepared := travel.ticket_prepare(w,draft);$new$),
    ('accounting.confirmed_sale_policy(uuid,uuid,uuid,text,jsonb)',
      $old$AND f.configuration_status='approved' AND f.professional_approval_status='approved'
      AND v.approved_at IS NOT NULL AND v.approved_by_user_id IS NOT NULL
      AND v.approved_by_user_id<>v.created_by_user_id AND nullif(btrim(v.professional_approval_ref),'') IS NOT NULL$old$,
      $new$AND ((f.configuration_status='approved' AND f.professional_approval_status='approved'
      AND v.approved_at IS NOT NULL AND v.approved_by_user_id IS NOT NULL
      AND v.approved_by_user_id<>v.created_by_user_id AND nullif(btrim(v.professional_approval_ref),'') IS NOT NULL)
      OR (v.id=accounting.owner_posting_policy(t,c,day)
        AND v.policy_payload#>'{ticketDirectSaleV1,roleCodes}'=jsonb_build_array(v.policy_payload#>>'{ownerManagedPostingV1,role}')
        AND v.policy_payload#>'{ticketDirectSaleV1,postCollection}'='true'::jsonb))$new$),
    ('accounting.active_voucher_rule(text,date)',
      $old$AND v.status='approved' AND f.configuration_status='approved' AND f.professional_approval_status='approved'
      AND v.approved_at IS NOT NULL AND v.approved_by_user_id<>v.created_by_user_id
      AND v.approved_by_user_id<>actor AND nullif(btrim(v.professional_approval_ref),'') IS NOT NULL$old$,
      $new$AND ((v.status='approved' AND f.configuration_status='approved' AND f.professional_approval_status='approved'
      AND v.approved_at IS NOT NULL AND v.approved_by_user_id<>v.created_by_user_id
      AND v.approved_by_user_id<>actor AND nullif(btrim(v.professional_approval_ref),'') IS NOT NULL)
      OR v.id=accounting.owner_posting_policy(t,c,day))$new$),
    ('accounting.resolve_journal_effect(jsonb,uuid)',
      $old$profile config.company_financial_profiles%ROWTYPE;$old$,
      $new$profile config.company_financial_profiles%ROWTYPE;
  owner_policy uuid;$new$),
    ('accounting.resolve_journal_effect(jsonb,uuid)',
      $old$IF NOT FOUND OR profile.configuration_status <> 'approved'$old$,
      $new$IF FOUND AND profile.policy_payload ? 'ownerManagedPostingV1'
    AND command->>'kind'='post' AND (
      (command->>'sourceModule'='travel_ticketing' AND command->>'sourceDocumentType' IN ('ticket_sale','receipt_voucher','supplier_payment'))
      OR (command->>'sourceModule'='manual_journal' AND command->>'sourceDocumentType' IN
        ('contra_voucher','payment_voucher','receive_voucher','journal_workflow')))
    AND NOT EXISTS (SELECT FROM jsonb_array_elements(command->'lines') line
                    WHERE line->>'currency' IS DISTINCT FROM company.base_currency::text)
  THEN
    owner_policy := accounting.owner_posting_policy(t,c,day);
  END IF;
  IF NOT FOUND OR (owner_policy IS NULL AND (profile.configuration_status <> 'approved'$new$),
    ('accounting.resolve_journal_effect(jsonb,uuid)',
      $old$OR profile.fx_rate_policy='unconfigured' OR profile.principal_vs_agent_policy='unconfigured'$old$,
      $new$OR profile.fx_rate_policy='unconfigured' OR profile.principal_vs_agent_policy='unconfigured'))$new$),
    ('accounting.resolve_journal_effect(jsonb,uuid)',
      $old$IF NOT FOUND OR policy.base_currency_code <> company.base_currency OR policy.accounting_framework='unconfigured'$old$,
      $new$IF NOT FOUND OR policy.base_currency_code <> company.base_currency
    OR (owner_policy IS NOT NULL AND policy.id IS DISTINCT FROM owner_policy)
    OR (owner_policy IS NULL AND (policy.accounting_framework='unconfigured'$new$),
    ('accounting.resolve_journal_effect(jsonb,uuid)',
      $old$OR policy.approved_at IS NULL OR policy.approved_by_user_id IS NULL$old$,
      $new$OR policy.approved_at IS NULL OR policy.approved_by_user_id IS NULL))$new$),
    ('accounting.post_journal(text,text,jsonb)',
      $old$SELECT * INTO STRICT resolved FROM accounting.resolve_journal_effect(command,j);$old$,
      $new$SELECT * INTO STRICT resolved FROM accounting.resolve_journal_effect(command,j);
  -- Review can resolve a preview before an authority exists. Commit additionally
  -- requires the exact direct sale/collection or voucher proof already checked above.
  IF EXISTS (SELECT 1 FROM config.accounting_policy_versions v
      WHERE (v.tenant_id,v.company_id,v.id)=(t,c,resolved.resolved_policy_id)
        AND v.policy_payload ? 'ownerManagedPostingV1') THEN
    IF accounting.owner_posting_policy(t,c,(command->>'accountingDate')::date)
         IS DISTINCT FROM resolved.resolved_policy_id
      OR (approval.ticket_sale_policy_id IS DISTINCT FROM resolved.resolved_policy_id
        AND approval.voucher_rule_id IS NULL)
      OR approval.approved_by_id IS NOT NULL OR approval.voucher_invoice_id IS NOT NULL
    THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
  END IF;$new$)
  ) AS changes(signature,original,replacement)
    WHERE signature=fn LOOP
    IF array_length(string_to_array(def,patch.original),1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected posting function definition %',patch.signature;
    END IF;
      def:=replace(def,patch.original,patch.replacement);
    END LOOP;
    EXECUTE def;
  END LOOP;
END $migration$;
COMMIT;
