BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE accounting.posting_authorizations DROP CONSTRAINT ck_posting_authorization_issuer,
  ADD CONSTRAINT ck_posting_authorization_issuer CHECK (
    (approved_by_id IS NOT NULL AND ticket_sale_policy_id IS NULL)
    OR (approved_by_id IS NULL AND ticket_sale_policy_id IS NOT NULL
        AND executor_id IS NOT NULL AND executor_id = prepared_by_id
        AND effect_hash IS NOT NULL AND expires_at IS NOT NULL
        AND evidence_ref ~ '^ticket-(sale|collection)-policy:[a-f0-9]{64}$')
  );

ALTER TABLE travel.ticket_documents DROP CONSTRAINT ck_ticket_document_posting_authority,
  ADD CONSTRAINT ck_ticket_document_posting_authority CHECK (
    ((status IN ('approved','posting','posted')) =
      ((approved_by IS NOT NULL OR direct_posting) AND executor_id IS NOT NULL
        AND authorization_id IS NOT NULL AND expires_at IS NOT NULL))
    AND (NOT direct_posting OR (
      status IN ('posting','posted') AND approved_by IS NULL AND executor_id = prepared_by
      AND ((kind = 'sale' AND document_number IS NOT NULL AND document_number ~ '^TR-[0-9]{4}-[0-9]+$')
        OR (kind = 'receipt' AND plan_sale_id IS NOT NULL
          AND (status = 'posting' OR document_number LIKE 'RV-%')))
    ))
  );

CREATE TABLE config.ticket_collection_approvals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  policy_version_id uuid NOT NULL,
  approved_by_id uuid NOT NULL,
  approved_subject text NOT NULL,
  approved_assurance text NOT NULL CHECK (approved_assurance = 'aal2'),
  approved_at timestamptz(6) NOT NULL DEFAULT now(),
  enabled boolean NOT NULL,
  reason varchar(500) NOT NULL CHECK (length(btrim(reason)) >= 5),
  operation_id uuid NOT NULL,
  CONSTRAINT ticket_collection_approval_policy_fk FOREIGN KEY (tenant_id,company_id,policy_version_id)
    REFERENCES config.accounting_policy_versions(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT ticket_collection_approval_operation_key UNIQUE (tenant_id,company_id,operation_id)
);
CREATE INDEX ticket_collection_approval_latest
  ON config.ticket_collection_approvals(tenant_id,company_id,policy_version_id,approved_at DESC,id DESC);
ALTER TABLE config.ticket_collection_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.ticket_collection_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY ticket_collection_approval_read ON config.ticket_collection_approvals FOR SELECT TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY ticket_collection_approval_append ON config.ticket_collection_approvals FOR INSERT TO erp_migrator
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id) AND approved_by_id=platform.current_actor_id());
REVOKE ALL ON TABLE config.ticket_collection_approvals FROM PUBLIC,erp_app_runtime;

-- A finance approver can opt in on an already active version without changing its dates.
-- An explicit decision supersedes the version's default for subsequent submissions.
CREATE FUNCTION config.ticket_collection_authority(t uuid,c uuid,policy_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT CASE WHEN a.id IS NOT NULL THEN CASE WHEN a.enabled THEN a.id::text END
    WHEN v.policy_payload#>'{ticketDirectSaleV1,postCollection}' = 'true'::jsonb THEN v.id::text END
  FROM config.accounting_policy_versions v
  LEFT JOIN LATERAL (
    SELECT id,enabled FROM config.ticket_collection_approvals
    WHERE (tenant_id,company_id,policy_version_id) = (t,c,policy_id)
    ORDER BY approved_at DESC,id DESC LIMIT 1
  ) a ON true
  WHERE (v.tenant_id,v.company_id,v.id) = (t,c,policy_id)
$$;
REVOKE ALL ON FUNCTION config.ticket_collection_authority(uuid,uuid,uuid) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION config.approve_ticket_collection(subject text,aal text,input jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  p config.accounting_policy_versions%ROWTYPE;
  prior config.ticket_collection_approvals%ROWTYPE;
  policy_id uuid := (input->>'policyVersionId')::uuid;
  operation uuid := (input->>'operationId')::uuid;
  decision uuid := accounting.journal_uuid_v7();
  today date;
  enable boolean := (input->>'enabled')::boolean;
  reason text := btrim(input->>'reason');
BEGIN
  IF accounting.journal_company_scope(t,c) IS NOT TRUE
    OR accounting.workflow_actor_has(t,c,actor,subject,'accounting.configuration.read') IS NOT TRUE
  THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE = '42501'; END IF;
  IF aal IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE = '42501'; END IF;

  SELECT a.* INTO prior FROM config.ticket_collection_approvals a
    WHERE (a.tenant_id,a.company_id,a.operation_id) = (t,c,operation);
  IF FOUND THEN
    IF (prior.policy_version_id,prior.enabled,prior.approved_by_id,prior.reason)
      IS DISTINCT FROM (policy_id,enable,actor,reason)
    THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE = '23505'; END IF;
    RETURN prior.id;
  END IF;
  SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date INTO STRICT today
    FROM platform.companies co WHERE (co.tenant_id,co.id) = (t,c);
  SELECT v.* INTO p FROM config.accounting_policy_versions v
    JOIN config.company_financial_profiles f ON (f.tenant_id,f.company_id,f.id) = (v.tenant_id,v.company_id,v.profile_id)
    WHERE (v.tenant_id,v.company_id,v.id) = (t,c,policy_id)
      AND v.status = 'approved' AND v.approved_by_user_id <> v.created_by_user_id
      AND v.approved_at IS NOT NULL AND nullif(btrim(v.professional_approval_ref),'') IS NOT NULL
      AND f.configuration_status='approved' AND f.professional_approval_status='approved'
      AND today BETWEEN v.effective_from AND coalesce(v.effective_to,'infinity'::date)
      AND v.policy_payload#>'{ticketDirectSaleV1,enabled}' = 'true'::jsonb;
  IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_DIRECT_POLICY_INACTIVE' USING ERRCODE = '23514'; END IF;
  IF p.created_by_user_id = actor THEN RAISE EXCEPTION 'JOURNAL_SELF_APPROVAL' USING ERRCODE = '42501'; END IF;
  IF accounting.workflow_actor_has(t,c,actor,subject,'accounting.configuration.approve') IS NOT TRUE
    AND (p.approved_by_user_id IS DISTINCT FROM actor
      OR accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.approve') IS NOT TRUE)
  THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE = '42501'; END IF;

  INSERT INTO config.ticket_collection_approvals(id,tenant_id,company_id,policy_version_id,approved_by_id,
    approved_subject,approved_assurance,approved_at,enabled,reason,operation_id)
  VALUES(decision,t,c,policy_id,actor,subject,aal,clock_timestamp(),enable,reason,operation);
  RETURN decision;
END $$;
REVOKE ALL ON FUNCTION config.approve_ticket_collection(text,text,jsonb) FROM PUBLIC,erp_app_runtime;

-- Validate the originating approval and bind the linked voucher to the exact frozen collection.
CREATE FUNCTION accounting.confirmed_collection_evidence(
  voucher travel.ticket_documents, subject text, draft jsonb, policy_id uuid, branch text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  source travel.ticket_documents%ROWTYPE;
  source_draft jsonb;
  collection jsonb;
  rule jsonb;
  collection_authority text;
  paid numeric;
BEGIN
  IF voucher.kind <> 'receipt' OR voucher.revision <> 1 OR voucher.plan_sale_id IS NULL
    OR voucher.prepared_by IS DISTINCT FROM platform.current_actor_id()
    OR voucher.prepared_subject IS DISTINCT FROM subject
    OR accounting.workflow_actor_has(voucher.tenant_id,voucher.company_id,voucher.prepared_by,subject,'travel.ticketing.collect') IS NOT TRUE
  THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE = '42501'; END IF;

  SELECT s.* INTO source FROM travel.ticket_documents s
  JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id) = (s.tenant_id,s.company_id,s.journal_id)
    AND j.authorization_id = s.authorization_id AND j.policy_version_id = policy_id
  JOIN accounting.posting_authorizations a ON (a.tenant_id,a.company_id,a.id) = (s.tenant_id,s.company_id,s.authorization_id)
    AND a.ticket_sale_policy_id = policy_id AND a.evidence_ref LIKE 'ticket-sale-policy:%'
  WHERE (s.tenant_id,s.company_id,s.id,s.revision) =
    (voucher.tenant_id,voucher.company_id,voucher.plan_sale_id,voucher.plan_revision)
    AND s.kind = 'sale' AND s.status = 'posted' AND s.direct_posting
    AND j.branch_id::text = branch
    AND (s.prepared_by,s.prepared_subject,s.customer_id,s.accounting_date,s.currency) =
      (voucher.prepared_by,subject,voucher.customer_id,voucher.accounting_date,voucher.currency);
  IF NOT FOUND THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE = '42501'; END IF;

  SELECT r.draft,r.collection_plan INTO STRICT source_draft,collection
    FROM travel.ticket_revisions r
    WHERE (r.tenant_id,r.company_id,r.document_id,r.revision) =
      (source.tenant_id,source.company_id,source.id,source.revision);
  rule := accounting.confirmed_sale_policy(source.tenant_id,source.company_id,source.prepared_by,subject,source_draft);
  collection_authority := config.ticket_collection_authority(source.tenant_id,source.company_id,policy_id);
  IF rule->>'policyId' IS DISTINCT FROM policy_id::text OR collection_authority IS NULL
  THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE = '42501'; END IF;

  paid := travel.validate_collection_rows(source.tenant_id,source.company_id,source.currency,source.accounting_date,collection->'payments');
  IF paid > source.amount OR draft->'payments' IS DISTINCT FROM collection->'payments'
    OR draft->>'payer' IS DISTINCT FROM collection->>'payer'
    OR draft->>'customerId' IS DISTINCT FROM source.customer_id::text
    OR draft->>'accountingDate' IS DISTINCT FROM source.accounting_date::text
    OR draft->>'businessDate' IS DISTINCT FROM source_draft->>'businessDate'
    OR draft->>'currency' IS DISTINCT FROM source.currency::text
    OR jsonb_array_length(draft->'allocations') IS DISTINCT FROM 1
    OR draft#>>'{allocations,0,itemId}' IS DISTINCT FROM source.id::text
    OR travel.ticket_amount(draft#>>'{allocations,0,amount}') IS DISTINCT FROM paid
  THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE = '42501'; END IF;

  RETURN 'ticket-collection-policy:' || accounting.journal_effect_digest(jsonb_build_array(
    policy_id,collection_authority,source.id,source.revision,source.journal_id,source.authorization_id,voucher.id,draft));
END $$;
REVOKE ALL ON FUNCTION accounting.confirmed_collection_evidence(travel.ticket_documents,text,jsonb,uuid,text)
  FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.post_confirmed_sale_collection(
  source travel.ticket_documents, subject text, aal text, correlation text, policy_id uuid, sale_draft jsonb, collection jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  t uuid := source.tenant_id;
  c uuid := source.company_id;
  actor uuid := source.prepared_by;
  voucher travel.ticket_documents%ROWTYPE;
  voucher_id uuid;
  authority uuid := accounting.journal_uuid_v7();
  issued_at timestamptz;
  paid numeric;
  draft jsonb;
  prepared jsonb;
  command jsonb;
  evidence text;
  posted jsonb;
BEGIN
  paid := travel.validate_collection_rows(t,c,source.currency,source.accounting_date,collection->'payments');
  draft := jsonb_strip_nulls(jsonb_build_object(
    'kind','receipt','customerId',source.customer_id,'currency',source.currency,
    'accountingDate',source.accounting_date,'businessDate',sale_draft->>'businessDate',
    'backdateReason',sale_draft->>'backdateReason','payer',collection->>'payer','payments',collection->'payments',
    'allocations',jsonb_build_array(jsonb_build_object('itemId',source.id,'amount',paid::numeric(20,4)::text))));

  -- Use the usual voucher creation checks, immutable revision and unique sale-plan link.
  voucher_id := (travel.ticketing_write(subject,aal,correlation,'create',NULL,jsonb_build_object(
    'operationId',accounting.journal_uuid_v7(),'draft',draft,
    'planSource',jsonb_build_object('saleId',source.id,'revision',source.revision,'expectedOutstanding',source.amount)
  ))->>'id')::uuid;
  SELECT * INTO STRICT voucher FROM travel.ticket_documents
    WHERE (tenant_id,company_id,id) = (t,c,voucher_id) FOR UPDATE;
  prepared := travel.ticket_prepare(voucher,draft);
  command := prepared->'command';
  evidence := accounting.confirmed_collection_evidence(voucher,subject,draft,policy_id,command->>'branchId');
  IF voucher.status <> 'draft' OR prepared#>>'{effect,policyVersionId}' IS DISTINCT FROM policy_id::text
  THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE = '42501'; END IF;

  issued_at := clock_timestamp();
  INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,executor_id,
    ticket_sale_policy_id,evidence_ref,request_hash,effect_hash,approved_at,expires_at)
  VALUES (authority,t,c,actor,actor,policy_id,evidence,accounting.journal_request_hash(command),
    prepared->>'effectHash',issued_at,issued_at+interval '1 minute');
  UPDATE travel.ticket_documents SET status='posting',direct_posting=true,authorization_id=authority,
    executor_id=actor,expires_at=issued_at+interval '1 minute'
    WHERE (tenant_id,company_id,id) = (t,c,voucher.id);

  posted := accounting.post_journal(subject,correlation,command||jsonb_build_object('approvalId',authority));
  INSERT INTO finance.ticket_receipt_payments(id,tenant_id,company_id,document_id,line_number,method,
    account_id,currency,amount,value_date,reference)
  SELECT accounting.journal_uuid_v7(),t,c,voucher.id,position,p->>'method',(p->>'accountId')::uuid,
    source.currency,travel.ticket_amount(p->>'amount'),(p->>'valueDate')::date,p->>'reference'
    FROM jsonb_array_elements(draft->'payments') WITH ORDINALITY AS x(p,position);
  INSERT INTO finance.ticket_receipt_allocations(id,tenant_id,company_id,document_id,item_id,accounting_date,amount)
  VALUES(accounting.journal_uuid_v7(),t,c,voucher.id,source.id,voucher.accounting_date,paid);

  UPDATE travel.ticket_documents SET status='posted',version=version+1,
    journal_id=(posted->>'journalId')::uuid,document_number='RV-'||(posted->>'journalNumber'),amount=paid
    WHERE (tenant_id,company_id,id) = (t,c,voucher.id);
  INSERT INTO audit.ticketing_events(id,tenant_id,company_id,document_id,actor_id,action,correlation,operation_id,fingerprint,review)
  VALUES(accounting.journal_uuid_v7(),t,c,voucher.id,actor,'post',correlation,accounting.journal_uuid_v7(),
    accounting.journal_request_hash(command),jsonb_build_object(
      'issuer','accounting.confirmed-sale-collection','policyVersionId',policy_id,'saleId',source.id,
      'authorizationId',authority,'effectHash',prepared->>'effectHash'));
  RETURN voucher.id;
END $$;
REVOKE ALL ON FUNCTION travel.post_confirmed_sale_collection(travel.ticket_documents,text,text,text,uuid,jsonb,jsonb)
  FROM PUBLIC,erp_app_runtime;

DO $migration$
DECLARE definition text;
DECLARE old text;
DECLARE revised text;
DECLARE target regprocedure;
BEGIN
  FOR target, old, revised IN VALUES
  ('accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)'::regprocedure,
    $old$    OR command->>'sourceDocumentType' IS DISTINCT FROM 'ticket_sale'$old$,
    $new$    OR coalesce(command->>'sourceDocumentType','') NOT IN ('ticket_sale','receipt_voucher')$new$),
  ('accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)'::regprocedure,
    $old$  rule := accounting.confirmed_sale_policy(w.tenant_id,w.company_id,w.prepared_by,subject,draft);$old$,
    $new$  IF command->>'sourceDocumentType' = 'receipt_voucher' THEN
    IF a.evidence_ref IS DISTINCT FROM accounting.confirmed_collection_evidence(
      w,subject,draft,a.ticket_sale_policy_id,command->>'branchId')
    THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE = '42501'; END IF;
    RETURN;
  END IF;
  IF w.kind <> 'sale' THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE = '42501'; END IF;
  rule := accounting.confirmed_sale_policy(w.tenant_id,w.company_id,w.prepared_by,subject,draft);$new$),
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
    $old$  IF action_name='receiving-account' THEN$old$,
    $new$  IF action_name='collection-policy' THEN
    RETURN jsonb_build_object('id',config.approve_ticket_collection(subject,aal,input));
  END IF;
  IF action_name='receiving-account' THEN$new$),
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
    $old$        PERFORM travel.ticket_bump(t,c);
  END IF;
  INSERT INTO audit.ticketing_events$old$,
    $new$        IF direct_rule IS NOT NULL AND input ? 'collectionPlan'
          AND config.ticket_collection_authority(t,c,(direct_rule->>'policyId')::uuid) IS NOT NULL THEN
          updated_history := updated_history || jsonb_build_object('collectionVoucherId',
            travel.post_confirmed_sale_collection(w,subject,aal,correlation,(direct_rule->>'policyId')::uuid,draft,input->'collectionPlan'));
        END IF;
        PERFORM travel.ticket_bump(t,c);
  END IF;
  INSERT INTO audit.ticketing_events$new$)
  LOOP
    definition := pg_get_functiondef(target);
    IF (length(definition)-length(replace(definition,old,'')))/length(old) <> 1 THEN
      RAISE EXCEPTION 'Unexpected confirmed collection migration target %',target;
    END IF;
    EXECUTE replace(definition,old,revised);
  END LOOP;
END $migration$;
COMMIT;
