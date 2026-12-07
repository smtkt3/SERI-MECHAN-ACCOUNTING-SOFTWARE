BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='60s';

CREATE OR REPLACE FUNCTION accounting.assert_cash_voucher_accounts(t uuid,c uuid,lines jsonb,cash_side text)
RETURNS void LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(lines) AS l(item)
    WHERE NOT EXISTS (
      SELECT 1 FROM accounting.accounts a JOIN platform.companies co
        ON (co.tenant_id,co.id)=(a.tenant_id,a.company_id)
      WHERE (a.tenant_id,a.company_id,a.id)=(t,c,coalesce(item->>'accountId',item#>>'{target,accountId}')::uuid)
        AND item->>'currency'=co.base_currency AND item->>'classification'=a.classification::text
        AND a.status='active' AND a.is_posting_account AND NOT a.is_control_account
        AND (a.currency_code IS NULL OR a.currency_code=co.base_currency)
        AND CASE WHEN item->>'direction'=cash_side THEN accounting.contra_account_eligible(a,co.base_currency)
          ELSE NOT coalesce(a.account_subtype IN ('cash_in_hand','petty_cash','bank_account'),false) END
    )
  ) THEN RAISE EXCEPTION '%', CASE cash_side WHEN 'debit' THEN
    'RECEIVE_VOUCHER_ACCOUNT_INELIGIBLE' ELSE 'PAYMENT_VOUCHER_ACCOUNT_INELIGIBLE' END USING ERRCODE='23514'; END IF;
END $$;

REVOKE ALL ON FUNCTION accounting.assert_cash_voucher_accounts(uuid,uuid,jsonb,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION accounting.assert_payment_voucher_accounts(t uuid,c uuid,lines jsonb)
RETURNS void LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT accounting.assert_cash_voucher_accounts(t,c,lines,'credit')
$$;

ALTER FUNCTION accounting.guard_payment_voucher_revision() RENAME TO guard_cash_voucher_revision;
ALTER TRIGGER guard_payment_voucher_revision ON accounting.journal_workflow_revisions RENAME TO guard_cash_voucher_revision;
CREATE OR REPLACE FUNCTION accounting.guard_cash_voucher_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  lines jsonb := coalesce(NEW.draft->'lines','[]'::jsonb);
  voucher_kind text := NEW.draft->>'voucherKind';
  cash_side text;
  party_field text;
  opposite_party_field text;
BEGIN
  IF voucher_kind IS NULL OR voucher_kind NOT IN ('payment','receive') THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(lines) AS l(item) WHERE item ?| ARRAY['payer','payee'])
      THEN RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  cash_side := CASE voucher_kind WHEN 'receive' THEN 'debit' ELSE 'credit' END;
  party_field := CASE voucher_kind WHEN 'receive' THEN 'payer' ELSE 'payee' END;
  opposite_party_field := CASE voucher_kind WHEN 'receive' THEN 'payee' ELSE 'payer' END;
  IF NEW.draft->>'accountingDate' IS NULL OR NEW.draft->>'businessDate' IS DISTINCT FROM NEW.draft->>'accountingDate'
    OR NEW.draft->>'description' IS NULL OR NEW.draft ? 'branchId'
    OR jsonb_array_length(lines)<2
    OR (SELECT count(*) FROM jsonb_array_elements(lines) AS l(item) WHERE item->>'direction'=cash_side)<>1
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(lines) AS l(item)
      WHERE item - ARRAY['accountId','direction','currency','amount','classification','description',party_field] <> '{}'::jsonb
        OR item ? opposite_party_field
        OR (item->>'direction'<>cash_side) IS DISTINCT FROM (item ? party_field)
    )
    OR (SELECT sum(CASE WHEN item->>'direction'='debit' THEN (item->>'amount')::numeric ELSE -(item->>'amount')::numeric END)
        FROM jsonb_array_elements(lines) AS l(item))<>0
  THEN RAISE EXCEPTION '%', CASE voucher_kind WHEN 'receive' THEN 'INVALID_RECEIVE_VOUCHER'
    ELSE 'INVALID_PAYMENT_VOUCHER' END USING ERRCODE='23514'; END IF;
  PERFORM accounting.assert_cash_voucher_accounts(NEW.tenant_id,NEW.company_id,lines,cash_side);
  RETURN NEW;
END $$;

CREATE INDEX receive_voucher_revisions_idx
  ON accounting.journal_workflow_revisions (tenant_id,company_id,workflow_id DESC,revision)
  WHERE draft->>'voucherKind'='receive';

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
    OR (draft ? 'voucherKind' AND NOT coalesce(draft->>'voucherKind' IN ('contra','payment','receive'),false))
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
        'profitCentreId','salesChannelId','productLineId','projectId','sourceLineId','description','payee','payer'] <> '{}'::jsonb
      OR jsonb_typeof(item->'amount') IS DISTINCT FROM 'string'
      OR (item->>'amount') !~ '^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$' OR (item->>'amount')::numeric<=0
      OR NOT coalesce(item->>'currency' ~ '^[A-Z]{3}$',false)
      OR NOT coalesce(item->>'direction' IN ('debit','credit'),false)
      OR NOT coalesce(item->>'classification' IN ('asset','liability','equity','income','expense'),false)
      OR (item ? 'payee' AND (jsonb_typeof(item->'payee')<>'string' OR length(btrim(item->>'payee')) NOT BETWEEN 1 AND 160))
      OR (item ? 'payer' AND (jsonb_typeof(item->'payer')<>'string' OR length(btrim(item->>'payer')) NOT BETWEEN 1 AND 160))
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
      SELECT coalesce(jsonb_agg((item - ARRAY['accountId','amount','payee','payer']) ||
        jsonb_build_object('target',jsonb_build_object('kind','account','accountId',(item->>'accountId')::uuid),
          'amount',((item->>'amount')::numeric(20,4))::text) ORDER BY seq),'[]'::jsonb)
      FROM jsonb_array_elements(draft->'lines') WITH ORDINALITY AS l(item,seq)
    ));
  END IF;
  RETURN jsonb_strip_nulls(body || jsonb_build_object('accountingDate',draft->>'accountingDate',
    'kind',w.kind,'sourceModule','manual_journal','sourceDocumentType',CASE draft->>'voucherKind' WHEN 'contra' THEN 'contra_voucher' WHEN 'payment' THEN 'payment_voucher' WHEN 'receive' THEN 'receive_voucher' ELSE 'journal_workflow' END,'sourceDocumentId',w.id,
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
      ELSIF command->>'sourceModule'='manual_journal' AND command->>'sourceDocumentType'='payment_voucher' THEN
        PERFORM accounting.assert_payment_voucher_accounts(platform.current_tenant_id(),platform.current_company_id(),command->'lines');
      ELSIF command->>'sourceModule'='manual_journal' AND command->>'sourceDocumentType'='receive_voucher' THEN
        PERFORM accounting.assert_cash_voucher_accounts(platform.current_tenant_id(),platform.current_company_id(),command->'lines','debit');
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
  ELSIF maker.draft->>'voucherKind'='payment' THEN
    PERFORM accounting.assert_payment_voucher_accounts(w.tenant_id,w.company_id,maker.draft->'lines');
  ELSIF maker.draft->>'voucherKind'='receive' THEN
    PERFORM accounting.assert_cash_voucher_accounts(w.tenant_id,w.company_id,maker.draft->'lines','debit');
  END IF;
  IF issuer.actor_id IS DISTINCT FROM receipt.approved_by_id OR maker.prepared_by_id IS DISTINCT FROM receipt.prepared_by_id
    OR NOT accounting.workflow_actor_has(w.tenant_id,w.company_id,issuer.actor_id,issuer.actor_subject,'accounting.journal.approve')
    OR NOT accounting.workflow_actor_has(w.tenant_id,w.company_id,maker.prepared_by_id,maker.prepared_subject,'accounting.journal.create')
    THEN RAISE EXCEPTION 'WORKFLOW_APPROVAL_INELIGIBLE' USING ERRCODE='42501';
  END IF;
END
$$;

COMMIT;

