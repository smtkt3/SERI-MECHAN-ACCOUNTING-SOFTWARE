BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

CREATE FUNCTION accounting.contra_account_eligible(a accounting.accounts, base_ccy text)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT coalesce(a.status = 'active' AND a.classification = 'asset' AND a.normal_balance = 'debit'
    AND a.is_posting_account AND NOT a.is_control_account AND NOT a.is_contra
    AND a.account_subtype IN ('cash_in_hand','petty_cash','bank_account')
    AND (a.currency_code IS NULL OR a.currency_code = base_ccy), false)
$$;
REVOKE ALL ON FUNCTION accounting.contra_account_eligible(accounting.accounts,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounting.contra_account_eligible(accounting.accounts,text) TO erp_app_runtime;

CREATE FUNCTION accounting.assert_contra_accounts(t uuid, c uuid, lines jsonb)
RETURNS void LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(lines) AS l(item)
    WHERE NOT EXISTS (
      SELECT 1 FROM accounting.accounts a JOIN platform.companies co
        ON (co.tenant_id,co.id)=(a.tenant_id,a.company_id)
      WHERE (a.tenant_id,a.company_id,a.id)=(t,c,coalesce(item->>'accountId',item#>>'{target,accountId}')::uuid)
        AND item->>'classification'='asset' AND item->>'currency'=co.base_currency
        AND accounting.contra_account_eligible(a,co.base_currency)
    )
  ) THEN RAISE EXCEPTION 'CONTRA_ACCOUNT_INELIGIBLE' USING ERRCODE='23514'; END IF;
END
$$;
REVOKE ALL ON FUNCTION accounting.assert_contra_accounts(uuid,uuid,jsonb) FROM PUBLIC;

-- Voucher type belongs to the immutable revision and cannot be changed through a general journal edit.
CREATE FUNCTION accounting.guard_contra_voucher_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  prior_kind text;
BEGIN
  IF NEW.revision > 1 THEN
    SELECT draft->>'voucherKind' INTO STRICT prior_kind FROM accounting.journal_workflow_revisions
      WHERE (tenant_id,company_id,workflow_id,revision)=(NEW.tenant_id,NEW.company_id,NEW.workflow_id,NEW.revision-1);
    IF prior_kind IS DISTINCT FROM NEW.draft->>'voucherKind' THEN
      RAISE EXCEPTION 'CONTRA_VOUCHER_KIND_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.draft->>'voucherKind' IS DISTINCT FROM 'contra' THEN RETURN NEW; END IF;

  IF NEW.draft->>'accountingDate' IS NULL OR NEW.draft->>'businessDate' IS DISTINCT FROM NEW.draft->>'accountingDate'
    OR NEW.draft->>'description' IS NULL OR NEW.draft ? 'branchId'
    OR jsonb_array_length(NEW.draft->'lines') < 2
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(NEW.draft->'lines') AS l(item)
      WHERE item - ARRAY['accountId','direction','currency','amount','classification','description'] <> '{}'::jsonb
    )
    OR (SELECT sum(CASE WHEN item->>'direction'='debit' THEN (item->>'amount')::numeric
                        ELSE -(item->>'amount')::numeric END)
      FROM jsonb_array_elements(NEW.draft->'lines') AS l(item)) <> 0
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(NEW.draft->'lines') AS l(item)
      GROUP BY (item->>'accountId')::uuid HAVING count(DISTINCT item->>'direction') > 1
    )
  THEN RAISE EXCEPTION 'INVALID_CONTRA_VOUCHER' USING ERRCODE='23514'; END IF;
  PERFORM accounting.assert_contra_accounts(NEW.tenant_id,NEW.company_id,NEW.draft->'lines');
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION accounting.guard_contra_voucher_revision() FROM PUBLIC;
CREATE TRIGGER guard_contra_voucher_revision BEFORE INSERT ON accounting.journal_workflow_revisions
  FOR EACH ROW EXECUTE FUNCTION accounting.guard_contra_voucher_revision();


CREATE OR REPLACE FUNCTION accounting.validate_manual_draft(draft jsonb, reversal boolean)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  item jsonb;
  disputed text;
BEGIN
  IF jsonb_typeof(draft) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
  END IF;
  IF reversal THEN
    IF draft - ARRAY['accountingDate','reason'] <> '{}'::jsonb
      OR draft->>'accountingDate' IS NULL OR draft->>'reason' IS NULL
      OR length(btrim(draft->>'reason')) NOT BETWEEN 10 AND 500 THEN
      RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
    END IF;
  ELSIF draft - ARRAY['accountingDate','businessDate','description','branchId','lines','backdateReason','voucherKind'] <> '{}'::jsonb
    OR (draft ? 'voucherKind' AND draft->>'voucherKind' IS DISTINCT FROM 'contra')
    OR jsonb_typeof(draft->'lines') IS DISTINCT FROM 'array'
    OR jsonb_array_length(draft->'lines') > 250
    OR (draft ? 'description' AND (jsonb_typeof(draft->'description') <> 'string'
      OR length(btrim(draft->>'description')) NOT BETWEEN 1 AND 500))
    OR (draft ? 'backdateReason' AND (jsonb_typeof(draft->'backdateReason') <> 'string'
      OR length(btrim(draft->>'backdateReason')) NOT BETWEEN 10 AND 500)) THEN
    RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
  END IF;
  FOREACH disputed IN ARRAY ARRAY[draft->>'accountingDate',draft->>'businessDate'] LOOP
    IF disputed IS NOT NULL AND (disputed !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR to_char(disputed::date,'YYYY-MM-DD')<>disputed) THEN
      RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF draft->>'branchId' IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM platform.branches WHERE (tenant_id,company_id,id)=(t,c,(draft->>'branchId')::uuid)
  ) THEN
    RAISE EXCEPTION 'INVALID_JOURNAL_DIMENSION' USING ERRCODE='23514';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(coalesce(draft->'lines','[]'::jsonb)) LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object'
      OR item - ARRAY['accountId','direction','currency','amount','classification','branchId','departmentId','costCentreId',
        'profitCentreId','salesChannelId','productLineId','projectId','sourceLineId','description'] <> '{}'::jsonb
      OR jsonb_typeof(item->'amount') IS DISTINCT FROM 'string'
      OR (item->>'amount') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' OR (item->>'amount')::numeric<=0
      OR NOT coalesce(item->>'currency' ~ '^[A-Z]{3}$',false)
      OR NOT coalesce(item->>'direction' IN ('debit','credit'),false)
      OR NOT coalesce(item->>'classification' IN ('asset','liability','equity','income','expense'),false)
      OR length(item->>'description')>500 OR length(item->>'sourceLineId')>128
      THEN RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.accounts WHERE (tenant_id,company_id,id)=(t,c,(item->>'accountId')::uuid)) THEN
      RAISE EXCEPTION 'ACCOUNT_INELIGIBLE' USING ERRCODE='23514';
    END IF;
    IF (item->>'branchId' IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM platform.branches WHERE (tenant_id,company_id,id)=(t,c,(item->>'branchId')::uuid)))
      OR (item->>'departmentId' IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM platform.departments WHERE (tenant_id,company_id,id)=(t,c,(item->>'departmentId')::uuid)))
      OR EXISTS (
        SELECT 1 FROM (VALUES
          ('costCentreId','cost_centre'),('profitCentreId','profit_centre'),
          ('salesChannelId','sales_channel'),('productLineId','product_line'),('projectId','project')
        ) AS tags(input,kind)
        WHERE item->>tags.input IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM config.financial_dimensions d WHERE
          (d.tenant_id,d.company_id,d.id)=(t,c,(item->>tags.input)::uuid) AND d.dimension_type::text=tags.kind)
      ) THEN RAISE EXCEPTION 'INVALID_JOURNAL_DIMENSION' USING ERRCODE='23514';
    END IF;
  END LOOP;
END
$$;

CREATE OR REPLACE FUNCTION accounting.manual_journal_command(w accounting.journal_workflows, draft jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  body jsonb;
  original_branch uuid;
BEGIN
  IF w.kind='reverse' THEN
    SELECT branch_id INTO STRICT original_branch FROM accounting.journal_entries
      WHERE (tenant_id,company_id,id)=(w.tenant_id,w.company_id,w.original_journal_id);
    body := jsonb_build_object('reversesId',w.original_journal_id,'reason',draft->>'reason',
      'branchId',original_branch,'businessDate',draft->>'accountingDate','description',draft->>'reason');
  ELSE
    body := (draft - ARRAY['lines','voucherKind']) || jsonb_build_object('lines',(
      SELECT coalesce(jsonb_agg((item - ARRAY['accountId','amount']) ||
        jsonb_build_object('target',jsonb_build_object('kind','account','accountId',(item->>'accountId')::uuid),
          'amount',((item->>'amount')::numeric(20,4))::text) ORDER BY seq),'[]'::jsonb)
      FROM jsonb_array_elements(draft->'lines') WITH ORDINALITY AS l(item,seq)
    ));
  END IF;
  RETURN jsonb_strip_nulls(body || jsonb_build_object('accountingDate',draft->>'accountingDate',
    'kind',w.kind,'sourceModule','manual_journal','sourceDocumentType',CASE WHEN draft->>'voucherKind'='contra' THEN 'contra_voucher' ELSE 'journal_workflow' END,'sourceDocumentId',w.id,
    'sourceEventId',w.id,'sourceEventVersion',1,'idempotencyKey','manual:'||w.id,
    'approvalId',coalesce(w.authorization_id,w.id)));
END
$$;

CREATE OR REPLACE FUNCTION accounting.review_journal_effect(command jsonb)
RETURNS TABLE (effect_hash text, effect jsonb, issue text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  locked_effect jsonb;
BEGIN
  IF command->>'accountingDate' IS NULL OR command->>'businessDate' IS NULL OR command->>'description' IS NULL
     OR (command->>'kind'='post' AND jsonb_array_length(command->'lines') < 2) THEN
    issue := 'INCOMPLETE_JOURNAL_DRAFT';
  ELSE
    BEGIN
      IF command->>'sourceModule'='manual_journal' AND command->>'sourceDocumentType'='contra_voucher' THEN
        PERFORM accounting.assert_contra_accounts(platform.current_tenant_id(),platform.current_company_id(),command->'lines');
      END IF;
      SELECT x.resolved_effect INTO STRICT locked_effect FROM accounting.resolve_journal_effect(command,accounting.journal_uuid_v7()) x;
      effect_hash := accounting.journal_effect_digest(locked_effect);
      effect := jsonb_set(locked_effect || jsonb_build_object('businessDate',command->>'businessDate'),'{lines}',(
        SELECT jsonb_agg(value || jsonb_build_object(
          'transaction_amount',value->>'transaction_amount','applied_rate',value->>'applied_rate',
          'base_debit',value->>'base_debit','base_credit',value->>'base_credit') ORDER BY position)
        FROM jsonb_array_elements(locked_effect->'lines') WITH ORDINALITY AS l(value,position)
      ));
    EXCEPTION WHEN check_violation OR unique_violation THEN
      GET STACKED DIAGNOSTICS issue = MESSAGE_TEXT;
      IF issue !~ '^[A-Z][A-Z_]+$' THEN RAISE; END IF;
    END;
  END IF;
  RETURN NEXT;
END
$$;

CREATE OR REPLACE FUNCTION accounting.workflow_receipt_check(command jsonb, receipt accounting.posting_authorizations, aal text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  w accounting.journal_workflows%ROWTYPE;
  issuer audit.journal_workflow_events%ROWTYPE;
  maker accounting.journal_workflow_revisions%ROWTYPE;
BEGIN
  IF command->>'sourceModule'='travel_ticketing' THEN
    PERFORM travel.assert_ticket_posting(command,receipt,aal);
    RETURN;
  END IF;
  IF command->>'sourceModule' <> 'manual_journal' THEN
    IF receipt.executor_id IS NOT NULL THEN
      RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501';
    END IF;
    RETURN;
  END IF;
  IF aal IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO w FROM accounting.journal_workflows
    WHERE (tenant_id,company_id,id)=(receipt.tenant_id,receipt.company_id,(command->>'sourceEventId')::uuid)
    FOR UPDATE;
  IF NOT FOUND OR w.status<>'posting' OR w.authorization_id IS DISTINCT FROM receipt.id
    OR w.id::text<>command->>'sourceDocumentId' OR w.kind<>command->>'kind'
    OR w.original_journal_id IS DISTINCT FROM (command->>'reversesId')::uuid THEN
    RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501';
  END IF;
  SELECT * INTO issuer FROM audit.journal_workflow_events
    WHERE (tenant_id,company_id,workflow_id,revision,authorization_id)=(w.tenant_id,w.company_id,w.id,w.revision,receipt.id)
      AND action='approve';
  SELECT * INTO maker FROM accounting.journal_workflow_revisions
    WHERE (tenant_id,company_id,workflow_id,revision)=(w.tenant_id,w.company_id,w.id,w.revision);
  IF maker.draft->>'voucherKind'='contra' THEN
    PERFORM accounting.assert_contra_accounts(w.tenant_id,w.company_id,maker.draft->'lines');
  END IF;
  IF issuer.actor_id IS DISTINCT FROM receipt.approved_by_id OR maker.prepared_by_id IS DISTINCT FROM receipt.prepared_by_id
    OR NOT accounting.workflow_actor_has(w.tenant_id,w.company_id,issuer.actor_id,issuer.actor_subject,'accounting.journal.approve')
    OR NOT accounting.workflow_actor_has(w.tenant_id,w.company_id,maker.prepared_by_id,maker.prepared_subject,'accounting.journal.create')
    THEN RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501';
  END IF;
END
$$;

COMMIT;

