BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='60s';

ALTER TABLE accounting.posting_authorizations
  ALTER COLUMN approved_by_id DROP NOT NULL,
  ADD COLUMN ticket_sale_policy_id uuid,
  ADD CONSTRAINT fk_posting_authorization_ticket_sale_policy
    FOREIGN KEY (tenant_id,company_id,ticket_sale_policy_id)
    REFERENCES config.accounting_policy_versions(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT ck_posting_authorization_issuer CHECK (
    (approved_by_id IS NOT NULL AND ticket_sale_policy_id IS NULL)
    OR (approved_by_id IS NULL AND ticket_sale_policy_id IS NOT NULL AND executor_id=prepared_by_id
        AND executor_id IS NOT NULL AND effect_hash IS NOT NULL AND expires_at IS NOT NULL
        AND evidence_ref ~ '^ticket-sale-policy:[a-f0-9]{64}$')
  );

-- The existing anonymous constraint varies in name by PostgreSQL naming history.
DO $migration$
DECLARE old_constraint name;
BEGIN
  SELECT conname INTO STRICT old_constraint FROM pg_constraint
    WHERE conrelid='travel.ticket_documents'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%approved_by IS NOT NULL%authorization_id IS NOT NULL%expires_at IS NOT NULL%';
  EXECUTE format('ALTER TABLE travel.ticket_documents DROP CONSTRAINT %I', old_constraint);
END $migration$;

ALTER TABLE travel.ticket_documents
  ADD COLUMN direct_posting boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT ck_ticket_document_posting_authority CHECK (
    ((status IN ('approved','posting','posted')) =
      ((approved_by IS NOT NULL OR direct_posting) AND executor_id IS NOT NULL
        AND authorization_id IS NOT NULL AND expires_at IS NOT NULL))
    AND (NOT direct_posting OR (status IN ('posting','posted') AND kind='sale'
      AND approved_by IS NULL AND executor_id=prepared_by AND document_number IS NOT NULL
      AND document_number ~ '^TR-[0-9]{4}-[0-9]+$'))
  );

-- One-time approval uses the existing versioned, independently approved financial configuration.
-- The restricted service can issue only against the current approved version and a listed source.
CREATE FUNCTION accounting.confirmed_sale_policy(t uuid,c uuid,actor uuid,subject text,draft jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  p config.accounting_policy_versions%ROWTYPE;
  terms jsonb;
  day date := (draft->>'accountingDate')::date;
  today date;
  source_id uuid := (draft->>'sourceId')::uuid;
  branch_id uuid := (draft->>'branchId')::uuid;
  supplier_id uuid;
  reference text;
  claims jsonb;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS DISTINCT FROM platform.current_actor_id()
    OR accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft') IS NOT TRUE
    OR accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost') IS NOT TRUE THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;

  -- Companies that have never approved a direct sale policy retain the previous entry flow.
  IF NOT EXISTS (SELECT 1 FROM config.accounting_policy_versions v WHERE (v.tenant_id,v.company_id)=(t,c)
      AND v.status IN ('approved','superseded') AND v.policy_payload ? 'ticketDirectSaleV1') THEN
    RETURN NULL;
  END IF;

  SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date INTO STRICT today
    FROM platform.companies co WHERE (co.tenant_id,co.id)=(t,c);

  SELECT v.* INTO p FROM config.accounting_policy_versions v
    JOIN config.company_financial_profiles f
      ON (f.tenant_id,f.company_id,f.id)=(v.tenant_id,v.company_id,v.profile_id)
    WHERE (v.tenant_id,v.company_id)=(t,c) AND v.status='approved'
      AND f.configuration_status='approved' AND f.professional_approval_status='approved'
      AND v.approved_at IS NOT NULL AND v.approved_by_user_id IS NOT NULL
      AND v.approved_by_user_id<>v.created_by_user_id AND nullif(btrim(v.professional_approval_ref),'') IS NOT NULL
      AND v.effective_from<=least(today,day) AND (v.effective_to IS NULL OR v.effective_to>=greatest(today,day));
  terms := p.policy_payload->'ticketDirectSaleV1';
  IF p.id IS NULL OR terms->'enabled' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'TICKET_DIRECT_POLICY_INACTIVE' USING ERRCODE='23514';
  END IF;
  IF day<today AND accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.backdate') IS NOT TRUE THEN
    RAISE EXCEPTION 'JOURNAL_BACKDATE_PERMISSION_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF jsonb_typeof(terms->'branchIds') IS DISTINCT FROM 'array' OR branch_id IS NULL
    OR (terms->'branchIds' ? branch_id::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'TICKET_DIRECT_BRANCH_NOT_ENABLED' USING ERRCODE='23514';
  END IF;
  claims := platform.resolve_user_memberships('supabase',subject);
  IF jsonb_typeof(terms->'roleCodes') IS DISTINCT FROM 'array' OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(claims->'roleAssignments') a
    WHERE a->>'tenantId'=t::text AND a->>'status'='active'
      AND (terms->'roleCodes' ? (a->>'roleCode'))
      AND a->'permissions' ? 'travel.ticketing.draft' AND a->'permissions' ? 'travel.ticketing.cost'
      AND (a->>'scopeLevel'='tenant' OR (a->>'scopeLevel'='company' AND a->>'companyId'=c::text
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'companyMemberships') m
          WHERE m->>'tenantId'=t::text AND m->>'companyId'=c::text
            AND m->>'membershipStatus'='active' AND m->>'companyStatus'='active')))
  ) THEN RAISE EXCEPTION 'TICKET_DIRECT_ROLE_NOT_ENABLED' USING ERRCODE='42501'; END IF;

  IF source_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM travel.ticket_master_entries s
    WHERE (s.tenant_id,s.company_id,s.id,s.kind,s.active)=(t,c,source_id,'source',true) FOR SHARE
  ) OR coalesce(terms->'sources'->(source_id::text)->>'supplierId','')
    !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR terms->'sources'->(source_id::text)->>'reference' IS DISTINCT FROM 'confirmed_ticket_digest_v1'
  THEN RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514'; END IF;
  supplier_id := (terms->'sources'->(source_id::text)->>'supplierId')::uuid;
  IF NOT EXISTS (SELECT 1 FROM travel.ticket_parties s
    WHERE (s.tenant_id,s.company_id,s.id,s.kind,s.active)=(t,c,supplier_id,'supplier',true) FOR SHARE
  ) THEN RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514'; END IF;
  IF nullif(btrim(draft->>'pnr'),'') IS NULL THEN
    RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514';
  END IF;
  reference := accounting.journal_effect_digest(jsonb_build_array(source_id,upper(btrim(draft->>'pnr')),
    (SELECT jsonb_agg(jsonb_build_array(line->>'issuer',line->>'ticketNumber') ORDER BY line->>'issuer',line->>'ticketNumber')
      FROM jsonb_array_elements(draft->'lines') line)));
  RETURN jsonb_build_object('policyId',p.id,'supplierId',supplier_id,'reference',reference);
END $$;
REVOKE ALL ON FUNCTION accounting.confirmed_sale_policy(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION accounting.issue_confirmed_sale_authority(
  w travel.ticket_documents,subject text,draft jsonb,prepared jsonb,issued_at timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  rule jsonb := accounting.confirmed_sale_policy(w.tenant_id,w.company_id,w.prepared_by,subject,draft);
  authority uuid := accounting.journal_uuid_v7();
BEGIN
  IF rule IS NULL OR w.kind IS DISTINCT FROM 'sale' OR w.status IS DISTINCT FROM 'draft'
    OR w.revision IS DISTINCT FROM 1 OR w.document_number IS NULL
    OR draft->>'supplierId' IS DISTINCT FROM rule->>'supplierId'
    OR draft->>'settlementReference' IS DISTINCT FROM 'TS-'||(rule->>'reference')
    OR prepared#>>'{effect,policyVersionId}' IS DISTINCT FROM rule->>'policyId' THEN
    RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501';
  END IF;
  INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,executor_id,
    ticket_sale_policy_id,evidence_ref,request_hash,effect_hash,approved_at,expires_at)
  VALUES (authority,w.tenant_id,w.company_id,w.prepared_by,w.prepared_by,(rule->>'policyId')::uuid,
    'ticket-sale-policy:'||(rule->>'reference'),accounting.journal_request_hash(prepared->'command'),
    prepared->>'effectHash',issued_at,issued_at+interval '1 minute');
  RETURN authority;
END $$;
REVOKE ALL ON FUNCTION accounting.issue_confirmed_sale_authority(travel.ticket_documents,text,jsonb,jsonb,timestamptz)
  FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION accounting.assert_confirmed_sale_authority(subject text,command jsonb,a accounting.posting_authorizations)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  w travel.ticket_documents%ROWTYPE;
  draft jsonb;
  rule jsonb;
BEGIN
  IF command->>'kind' IS DISTINCT FROM 'post' OR command->>'sourceModule' IS DISTINCT FROM 'travel_ticketing'
    OR command->>'sourceDocumentType' IS DISTINCT FROM 'ticket_sale'
    OR a.approved_by_id IS NOT NULL OR a.prepared_by_id IS DISTINCT FROM platform.current_actor_id()
    OR a.executor_id IS DISTINCT FROM a.prepared_by_id
    OR a.request_hash IS DISTINCT FROM accounting.journal_request_hash(command)
    OR a.approved_at>clock_timestamp() OR a.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO w FROM travel.ticket_documents
    WHERE (tenant_id,company_id,id)=(a.tenant_id,a.company_id,(command->>'sourceDocumentId')::uuid);
  IF NOT FOUND OR w.status<>'posting' OR NOT w.direct_posting OR w.authorization_id IS DISTINCT FROM a.id
    OR w.prepared_by IS DISTINCT FROM a.prepared_by_id OR w.prepared_subject IS DISTINCT FROM subject
    OR w.executor_id IS DISTINCT FROM a.executor_id OR w.id::text IS DISTINCT FROM command->>'sourceEventId'
    OR command->>'idempotencyKey' IS DISTINCT FROM 'travel-ticketing:'||w.id
    OR w.revision<>1 OR w.revision::text IS DISTINCT FROM command->>'sourceEventVersion'
    OR w.accounting_date IS DISTINCT FROM (command->>'accountingDate')::date
  THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;

  SELECT r.draft INTO STRICT draft FROM travel.ticket_revisions r
    WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(w.tenant_id,w.company_id,w.id,w.revision);
  rule := accounting.confirmed_sale_policy(w.tenant_id,w.company_id,w.prepared_by,subject,draft);
  IF rule IS NULL OR (rule->>'policyId')::uuid IS DISTINCT FROM a.ticket_sale_policy_id
    OR a.evidence_ref IS DISTINCT FROM 'ticket-sale-policy:'||(rule->>'reference')
    OR draft->>'supplierId' IS DISTINCT FROM rule->>'supplierId'
    OR draft->>'settlementReference' IS DISTINCT FROM 'TS-'||(rule->>'reference')
    OR draft->>'branchId' IS DISTINCT FROM command->>'branchId'
  THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)
  FROM PUBLIC,erp_app_runtime;

DO $migration$
DECLARE target regprocedure; previous_target regprocedure; definition text; original text; revised text;
BEGIN
  FOR target,original,revised IN VALUES
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
   $old$  receipt_year text;$old$,
   $new$  direct_rule jsonb;
  receipt_year text;$new$),
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
   $old$      'journalId',CASE WHEN action_name='post' THEN w.journal_id END,$old$,
   $new$      'journalId',CASE WHEN action_name='post' OR (record_receipt AND w.direct_posting) THEN w.journal_id END,$new$),
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
   $old$    IF record_receipt THEN
      draft := draft || jsonb_build_object('settlementReference','');
    END IF;$old$,
   $new$    IF record_receipt THEN
      direct_rule := accounting.confirmed_sale_policy(t,c,actor,subject,draft);
      IF direct_rule IS NULL THEN
        draft := draft || jsonb_build_object('settlementReference','');
      ELSE
        draft := draft || jsonb_build_object('supplierId',direct_rule->>'supplierId',
          'settlementReference','TS-'||(direct_rule->>'reference'));
      END IF;
    END IF;$new$),
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
   $old$        (SELECT jsonb_object_agg(a.id,a.code||' · '||a.name) FROM jsonb_array_elements(draft->'payments') l JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,(l->>'accountId')::uuid)));$old$,
   $new$        (SELECT jsonb_object_agg(a.id,a.code||' · '||a.name) FROM jsonb_array_elements(draft->'payments') l JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,(l->>'accountId')::uuid)))
      RETURNING travel.ticket_revisions.draft INTO draft;
    IF direct_rule IS NOT NULL THEN
      prepared := travel.ticket_prepare(w,draft);
      command := prepared->'command';
      action_at := clock_timestamp();
      approval_id := accounting.issue_confirmed_sale_authority(w,subject,draft,prepared,action_at);
      updated_history := jsonb_build_object('issuer','accounting.confirmed-ticket-sale',
        'policyVersionId',direct_rule->>'policyId','authorizationId',approval_id,'revision',w.revision,
        'sourceId',draft->>'sourceId','branchId',draft->>'branchId',
        'confirmationDigest',direct_rule->>'reference','effectHash',prepared->>'effectHash');
      UPDATE travel.ticket_documents SET status='posting',direct_posting=true,authorization_id=approval_id,
        executor_id=actor,expires_at=action_at+interval '1 minute'
        WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
    END IF;$new$),
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
   $old$      ELSE
        PERFORM set_config('app.verified_aal',aal,true);
        UPDATE travel.ticket_documents SET status='posting' WHERE (tenant_id,company_id,id)=(t,c,w.id);
        IF document_kind='sale' THEN$old$,
   $new$      END IF;
    END IF;
  END IF;
  IF action_name='post' OR direct_rule IS NOT NULL THEN
    PERFORM set_config('app.verified_aal',aal,true);
    IF direct_rule IS NULL THEN
      UPDATE travel.ticket_documents SET status='posting' WHERE (tenant_id,company_id,id)=(t,c,w.id);
    END IF;
        IF document_kind='sale' THEN$new$),
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
   $old$        PERFORM travel.ticket_bump(t,c);
      END IF;
    END IF;
  END IF;
  INSERT INTO audit.ticketing_events$old$,
   $new$        PERFORM travel.ticket_bump(t,c);
  END IF;
  INSERT INTO audit.ticketing_events$new$),
  ('accounting.post_journal(text,text,jsonb)'::regprocedure,
   $old$  approval accounting.posting_authorizations%ROWTYPE;
  resolved record;$old$,
   $new$  approval accounting.posting_authorizations%ROWTYPE;
  direct_sale boolean;
  resolved record;$new$),
  ('accounting.post_journal(text,text,jsonb)'::regprocedure,
   $old$  PERFORM accounting.assert_journal_actor(subject,is_reversal);
  PERFORM accounting.lock_journal_company(t,c,true);
  PERFORM accounting.assert_journal_actor(subject,is_reversal);$old$,
   $new$  SELECT EXISTS (SELECT 1 FROM accounting.posting_authorizations a
    WHERE (a.tenant_id,a.company_id,a.id)=(t,c,auth_id) AND a.ticket_sale_policy_id IS NOT NULL) INTO direct_sale;
  IF NOT direct_sale THEN PERFORM accounting.assert_journal_actor(subject,is_reversal); END IF;
  PERFORM accounting.lock_journal_company(t,c,true);
  IF NOT direct_sale THEN PERFORM accounting.assert_journal_actor(subject,is_reversal); END IF;$new$),
  ('accounting.post_journal(text,text,jsonb)'::regprocedure,
   $old$  existing := accounting.find_journal_replay(t,c,command,fingerprint);
  IF existing IS NOT NULL THEN
    RETURN accounting.journal_receipt(t,c,existing,true);
  END IF;$old$,
   $new$  IF NOT direct_sale THEN
    existing := accounting.find_journal_replay(t,c,command,fingerprint);
    IF existing IS NOT NULL THEN RETURN accounting.journal_receipt(t,c,existing,true); END IF;
  END IF;$new$),
  ('accounting.post_journal(text,text,jsonb)'::regprocedure,
   $old$      AND coalesce(executor_id,prepared_by_id)=actor AND approved_by_id<>prepared_by_id AND approved_at<=clock_timestamp()$old$,
   $new$      AND coalesce(executor_id,prepared_by_id)=actor AND approved_at<=clock_timestamp()
      AND (CASE WHEN direct_sale THEN ticket_sale_policy_id IS NOT NULL ELSE approved_by_id<>prepared_by_id END)$new$),
  ('accounting.post_journal(text,text,jsonb)'::regprocedure,
   $old$  PERFORM accounting.workflow_receipt_check(command,approval,current_setting('app.verified_aal',true));$old$,
   $new$  IF direct_sale THEN
    PERFORM accounting.assert_confirmed_sale_authority(subject,command,approval);
  ELSE
    PERFORM accounting.workflow_receipt_check(command,approval,current_setting('app.verified_aal',true));
  END IF;$new$),
  ('accounting.post_journal(text,text,jsonb)'::regprocedure,
   $old$  IF command->>'sourceModule'='manual_journal'
    AND approval.effect_hash IS DISTINCT FROM accounting.journal_effect_digest(resolved.resolved_effect) THEN$old$,
   $new$  IF (direct_sale OR command->>'sourceModule'='manual_journal')
    AND approval.effect_hash IS DISTINCT FROM accounting.journal_effect_digest(resolved.resolved_effect) THEN$new$)
  LOOP
    IF previous_target IS DISTINCT FROM target THEN
      IF previous_target IS NOT NULL THEN EXECUTE definition; END IF;
      definition := pg_get_functiondef(target);
      previous_target := target;
    END IF;
    IF strpos(definition,original)=0 OR
       strpos(substr(definition,strpos(definition,original)+length(original)),original)>0 THEN
      RAISE EXCEPTION 'Unexpected direct sale migration target %',target;
    END IF;
    definition := replace(definition,original,revised);
  END LOOP;
  EXECUTE definition;
END $migration$;

COMMIT;
