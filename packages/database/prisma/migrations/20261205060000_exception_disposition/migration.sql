BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='30s';

CREATE OR REPLACE FUNCTION business.exception_row(c business.exception_cases)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog
AS $$
  SELECT jsonb_build_object(
    'id',c.id,'reference',c.reference,'title',c.title,'category',c.category,'sourceType',c.source_type,
    'sourceId',c.source_id,'sourceRevision',c.source_revision,'sourcePath',c.source_path,
    'department',c.department,'severity',(ARRAY['critical','high','medium','low'])[c.priority],
    'status',c.status,'disposition',c.disposition,'sourceCondition',c.source_condition,'assigneeId',c.assignee_id,
    'assigneeName',c.assignee_name,'detectedAt',c.detected_at,'lastObservedAt',c.last_observed_at,
    'sourceDueDate',c.source_due_date,'deadline',c.deadline,'snoozedUntil',c.snoozed_until,
    'amount',c.amount,'currency',c.currency,'recommendedAction',c.recommended_action,'version',c.version
  )
$$;

-- These helpers are private to the authorized read functions. The caller must first
-- apply exception_visible, including the source grants and current owner/provider scope.
CREATE FUNCTION business.exception_source_metadata(item business.exception_cases,subject text,grants text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog
AS $$
DECLARE
  prior_gate text:=coalesce(current_setting('app.journal_gateway',true),'');
  source_uuid uuid;
  statement_uuid uuid;
  document_reference text;
  exact_document uuid;
  path text:=item.source_path;
  link_kind text:=CASE WHEN item.source_path IS NOT NULL THEN 'workspace' END;
BEGIN
  IF pg_input_is_valid(item.source_id,'uuid') THEN source_uuid:=item.source_id::uuid; END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  CASE item.rule
    WHEN 'customer-debt-due','supplier-debt-due' THEN
      -- Report-only users can open the party statement and see the document number.
      -- Exact document navigation also requires the document's own read permission.
      SELECT d.document_number,CASE WHEN 'travel.ticketing.read'=ANY(grants)
          AND travel.ticket_visible(d,subject,'travel.ticketing.supervise_sales'=ANY(grants),
            'travel.ticketing.approve'=ANY(grants),'travel.ticketing.post'=ANY(grants)) THEN d.id END
      INTO document_reference,exact_document
      FROM finance.ticket_open_items o
      JOIN travel.ticket_documents d
        ON (d.tenant_id,d.company_id,d.id)=(o.tenant_id,o.company_id,o.document_id)
      WHERE (o.tenant_id,o.company_id,o.id)=(item.tenant_id,item.company_id,source_uuid);
      IF exact_document IS NOT NULL THEN
        path:='/ticketing/'||exact_document;
        link_kind:='record';
      END IF;
    WHEN 'ticket-approval','ticket-withdrawn','receipt-draft-stale','supplier-draft-review' THEN
      SELECT d.document_number INTO document_reference FROM travel.ticket_documents d
      WHERE (d.tenant_id,d.company_id,d.id)=(item.tenant_id,item.company_id,source_uuid);
      link_kind:='record';
    WHEN 'journal-approval','journal-rejected','journal-posting-recovery' THEN
      SELECT j.journal_number INTO document_reference
      FROM accounting.journal_workflows w LEFT JOIN accounting.journal_entries j
        ON (j.tenant_id,j.company_id,j.id)=(w.tenant_id,w.company_id,w.posted_journal_id)
      WHERE (w.tenant_id,w.company_id,w.id)=(item.tenant_id,item.company_id,source_uuid);
      link_kind:='record';
    WHEN 'refund-draft' THEN
      link_kind:='record';
    WHEN 'cheque-deposit-due' THEN
      SELECT nullif(e.voucher_reference,'') INTO document_reference FROM finance.cheque_entries e
      WHERE (e.tenant_id,e.company_id,e.id)=(item.tenant_id,item.company_id,source_uuid);
    WHEN 'bsp-sale-variance' THEN
      IF pg_input_is_valid(split_part(item.source_revision,':',1),'uuid') THEN
        statement_uuid:=split_part(item.source_revision,':',1)::uuid;
      END IF;
      SELECT r.document||' · revision '||r.number INTO document_reference FROM integration.bsp_revisions r
      WHERE (r.tenant_id,r.company_id,r.id)=(item.tenant_id,item.company_id,statement_uuid);
    WHEN 'bsp-receiver-paused' THEN
      SELECT 'Configuration version '||r.config_version INTO document_reference FROM integration.bsp_receiver_states r
      WHERE (r.tenant_id,r.company_id,r.id)=(item.tenant_id,item.company_id,source_uuid);
    WHEN 'iur-verified-unlinked' THEN
      -- Provider locators remain protected by the source workspace.
      link_kind:='record';
    WHEN 'control-reconciliation' THEN
      -- The detector already captured the authorized account code in this case.
      IF starts_with(item.description,item.title||' · ') THEN
        document_reference:=substr(item.description,length(item.title)+4);
      END IF;
    ELSE NULL;
  END CASE;
  PERFORM set_config('app.journal_gateway',prior_gate,true);
  RETURN jsonb_build_object('sourceReference',nullif(btrim(document_reference),''),
    'sourcePath',path,'sourceLinkKind',CASE WHEN path IS NOT NULL THEN link_kind END);
END
$$;

CREATE FUNCTION business.exception_display_row(item business.exception_cases,subject text,grants text[])
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog
AS $$
DECLARE
  reassignment boolean:=item.assignee_id IS NOT NULL AND item.resolved_at IS NULL
    AND business.exception_staff_name(item,item.assignee_id) IS NULL;
BEGIN
  RETURN business.exception_row(item)||business.exception_source_metadata(item,subject,grants)
    ||jsonb_build_object('reassignmentRequired',reassignment,
      'assigneeName',CASE WHEN NOT reassignment THEN item.assignee_name END);
END
$$;

REVOKE ALL ON FUNCTION business.exception_source_metadata(business.exception_cases,text,text[]),
  business.exception_display_row(business.exception_cases,text,text[]) FROM PUBLIC,erp_app_runtime;

CREATE OR REPLACE FUNCTION business.exception_filtered(subject text,grants text[],criteria jsonb)
RETURNS SETOF business.exception_cases LANGUAGE sql SET search_path=pg_catalog
AS $$
  SELECT c.* FROM business.exception_cases c
  WHERE (c.tenant_id,c.company_id)=(platform.current_tenant_id(),platform.current_company_id())
    AND CASE coalesce(criteria->>'view','all')
      WHEN 'my' THEN c.assignee_id=platform.current_actor_id() AND c.resolved_at IS NULL
      WHEN 'unassigned' THEN c.resolved_at IS NULL AND (
        c.assignee_id IS NULL OR business.exception_staff_name(c,c.assignee_id) IS NULL)
      WHEN 'verification' THEN c.status='awaiting_verification'
      WHEN 'snoozed' THEN c.snoozed_until>statement_timestamp() AND c.resolved_at IS NULL
      WHEN 'resolved' THEN c.resolved_at IS NOT NULL
      ELSE true
    END
    AND (criteria->>'category' IS NULL OR criteria->>'category'=c.category)
    AND (criteria->>'severity' IS NULL OR criteria->>'severity'=(ARRAY['critical','high','medium','low'])[c.priority])
    AND (coalesce(criteria->>'openOnly','false')<>'true' OR c.resolved_at IS NULL)
    AND (criteria->>'disposition' IS NULL OR c.disposition=criteria->>'disposition')
    AND (coalesce(criteria->>'resolvedToday','false')<>'true' OR c.disposition='verified')
    AND (coalesce(criteria->>'closedToday','false')<>'true'
      AND coalesce(criteria->>'resolvedToday','false')<>'true' OR (
      (c.resolved_at AT TIME ZONE (SELECT business.exception_zone(platform.current_tenant_id(),platform.current_company_id())))::date =
        (SELECT business.exception_day(platform.current_tenant_id(),platform.current_company_id()))))
    AND (coalesce(criteria->>'overdue','false')<>'true' OR (
      c.resolved_at IS NULL AND c.deadline<statement_timestamp() AND
      (c.snoozed_until IS NULL OR c.snoozed_until<=statement_timestamp())))
    AND CASE WHEN business.exception_visible(c,subject,grants) THEN
      criteria->>'search' IS NULL OR
      strpos(lower(concat_ws(' ',c.title,c.reference,c.department,c.source_id,c.status,
        CASE c.disposition WHEN 'verified' THEN 'verified closure'
          WHEN 'accepted_risk' THEN 'accepted risk' WHEN 'cancelled' THEN 'cancelled case' END,
        CASE c.source_condition WHEN 'active' THEN 'active source requiring follow-up'
          WHEN 'unavailable' THEN 'source unavailable' WHEN 'cleared' THEN 'source cleared' END)),
        lower(criteria->>'search'))>0 OR
      strpos(lower(business.exception_source_metadata(c,subject,grants)->>'sourceReference'),
        lower(criteria->>'search'))>0
      ELSE false END
  ORDER BY
    CASE WHEN criteria->>'sort'='priority' AND criteria->>'direction'='desc' THEN c.priority END ASC,
    CASE WHEN criteria->>'sort'='priority' AND criteria->>'direction'='asc' THEN c.priority END DESC,
    CASE WHEN criteria->>'sort'='deadline' AND criteria->>'direction'='asc' THEN c.deadline END ASC NULLS LAST,
    CASE WHEN criteria->>'sort'='deadline' AND criteria->>'direction'='desc' THEN c.deadline END DESC NULLS LAST,
    CASE WHEN criteria->>'sort'='detected' AND criteria->>'direction'='asc' THEN c.detected_at END ASC,
    c.detected_at DESC,c.id
$$;

CREATE OR REPLACE FUNCTION business.exception_page(subject text,criteria jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  grants text[] := business.exception_authorize(subject,'operations.exceptions.read');
  page_index integer := greatest(1,least(1000000,coalesce((criteria->>'page')::int,1)));
  page_size integer := greatest(1,least(100,coalesce((criteria->>'pageSize')::int,25)));
BEGIN
  RETURN (
    WITH matches AS MATERIALIZED (
      SELECT x AS exception_case,row_number() OVER () AS sort_position
      FROM business.exception_filtered(subject,grants,criteria) x
    ), windowed AS (
      SELECT exception_case,sort_position FROM matches ORDER BY sort_position
      LIMIT page_size OFFSET ((page_index-1)*page_size)
    )
    SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(
      business.exception_display_row(w.exception_case,subject,grants) ORDER BY w.sort_position) FROM windowed w),'[]'::jsonb),
      'total',(SELECT count(*) FROM matches),'page',page_index,'pageSize',page_size)
  );
END
$$;

CREATE OR REPLACE FUNCTION business.exception_export(subject text,criteria jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE grants text[] := business.exception_authorize(subject,'operations.exceptions.export');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(business.exception_display_row(x.exception_case,subject,grants) ORDER BY x.sort_position),'[]'::jsonb)
    FROM (
      SELECT c AS exception_case,row_number() OVER () AS sort_position
      FROM business.exception_filtered(subject,grants,criteria) c
    ) x);
END
$$;

CREATE OR REPLACE FUNCTION business.exception_allowed(c business.exception_cases,grants text[])
RETURNS text[] LANGUAGE sql STABLE SET search_path=pg_catalog
AS $$
  WITH rights AS (
    SELECT
      'operations.exceptions.work'=ANY(grants) AS work,
      'operations.exceptions.assign'=ANY(grants) AS assign,
      'operations.exceptions.verify'=ANY(grants) AS verify,
      c.assignee_id=platform.current_actor_id() AS own,
      c.resolved_at IS NULL AS active
  )
  SELECT array_remove(ARRAY[
    CASE WHEN active AND assign THEN 'assign' END,
    CASE WHEN active AND work AND c.assignee_id IS NULL AND c.status='open' THEN 'claim' END,
    CASE WHEN work AND own AND c.status='assigned' THEN 'start' END,
    CASE WHEN active AND work AND (own OR assign OR verify) THEN 'comment' END,
    CASE WHEN work AND own AND c.priority<>1 AND c.status IN ('assigned','in_progress') THEN 'snooze' END,
    CASE WHEN work AND own AND (c.status IN ('assigned','in_progress') OR (
      c.status='awaiting_verification' AND c.source_condition='active'
      AND c.verification_requested_by IS NULL)) THEN 'request_verification' END,
    CASE WHEN verify AND c.status='awaiting_verification'
      AND c.verification_requested_by IS DISTINCT FROM platform.current_actor_id() THEN 'resolve' END,
    CASE WHEN verify AND c.status='awaiting_verification' AND c.priority<>1
      AND c.source_condition='active' AND c.verification_requested_by IS NOT NULL
      AND c.verification_requested_by<>platform.current_actor_id() THEN 'accept_risk' END,
    CASE WHEN verify AND NOT active THEN 'reopen' END,
    CASE WHEN verify AND active AND c.source_condition='cleared' THEN 'cancel' END
  ],NULL) FROM rights
$$;

CREATE OR REPLACE FUNCTION business.exception_detail(subject text,requested uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  grants text[] := business.exception_authorize(subject,'operations.exceptions.read');
  c business.exception_cases;
  assignees jsonb := '[]'::jsonb;
  row_dto jsonb;
BEGIN
  SELECT * INTO c FROM business.exception_cases x
  WHERE (x.tenant_id,x.company_id,x.id)=(platform.current_tenant_id(),platform.current_company_id(),requested);
  IF NOT FOUND OR NOT business.exception_visible(c,subject,grants) THEN
    RAISE EXCEPTION 'EXCEPTION_NOT_FOUND' USING ERRCODE='P0002';
  END IF;
  IF 'operations.exceptions.assign'=ANY(grants) AND c.resolved_at IS NULL THEN
    assignees:=business.exception_eligible_staff(c);
  END IF;
  row_dto:=business.exception_display_row(c,subject,grants);
  RETURN row_dto||jsonb_build_object(
    'description',c.description,'allowedActions',business.exception_allowed(c,grants),
    'assignees',assignees,'expected',c.expected_amount,'observed',c.observed_amount,
    'evidenceKind',CASE c.rule WHEN 'customer-debt-due' THEN 'customer_debt'
      WHEN 'supplier-debt-due' THEN 'supplier_debt' WHEN 'bsp-sale-variance' THEN 'bsp_sale' END,
    'difference',CASE WHEN c.expected_amount IS NOT NULL AND c.observed_amount IS NOT NULL THEN c.amount END,
    'activity',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'action',a.action,
      'at',a.happened_at,'actorName',a.actor_name,'note',a.note) ORDER BY a.happened_at,a.id),'[]'::jsonb)
      FROM business.exception_activity a WHERE (a.tenant_id,a.company_id,a.case_id)=(c.tenant_id,c.company_id,c.id))
  );
END
$$;

CREATE OR REPLACE FUNCTION business.exception_edit(subject text,requested uuid,command jsonb,assurance text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  operation text := command->>'action';
  stage_permission text := CASE
    WHEN operation='assign' THEN 'operations.exceptions.assign'
    WHEN operation IN ('resolve','accept_risk','reopen','cancel') THEN 'operations.exceptions.verify'
    ELSE 'operations.exceptions.work' END;
  grants text[] := business.exception_authorize(subject,stage_permission);
  c business.exception_cases;
  previous_case business.exception_cases;
  actor uuid := platform.current_actor_id();
  candidate uuid;
  candidate_name text;
  follow_up timestamptz;
  note_text text := nullif(btrim(command->>'note'),'');
  source_probe jsonb;
  event_code text := operation;
BEGIN
  IF stage_permission IN ('operations.exceptions.assign','operations.exceptions.verify') AND assurance IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'EXCEPTION_MFA_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO c FROM business.exception_cases x
  WHERE (x.tenant_id,x.company_id,x.id)=(platform.current_tenant_id(),platform.current_company_id(),requested)
  FOR UPDATE;
  IF NOT FOUND OR NOT business.exception_visible(c,subject,grants) THEN
    RAISE EXCEPTION 'EXCEPTION_NOT_FOUND' USING ERRCODE='P0002';
  END IF;
  IF (command->>'expectedVersion')::integer IS DISTINCT FROM c.version THEN
    RAISE EXCEPTION 'EXCEPTION_VERSION_CHANGED' USING ERRCODE='P0001';
  END IF;
  IF operation IS NULL OR NOT operation=ANY(business.exception_allowed(c,grants)) THEN
    RAISE EXCEPTION 'EXCEPTION_INVALID_TRANSITION' USING ERRCODE='23514';
  END IF;
  IF operation IN ('comment','snooze','accept_risk','reopen','cancel') AND note_text IS NULL THEN
    RAISE EXCEPTION 'EXCEPTION_REASON_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF operation='accept_risk' AND (length(note_text)<12 OR note_text!~'[[:alnum:]]') THEN
    RAISE EXCEPTION 'EXCEPTION_RISK_REASON_REQUIRED' USING ERRCODE='23514';
  END IF;

  previous_case:=c;
  CASE operation
    WHEN 'assign','claim' THEN
      candidate:=CASE WHEN operation='claim' THEN actor ELSE (command->>'assigneeId')::uuid END;
      candidate_name:=business.exception_staff_name(c,candidate);
      IF candidate_name IS NULL THEN RAISE EXCEPTION 'EXCEPTION_ASSIGNEE_INELIGIBLE' USING ERRCODE='23514'; END IF;
      follow_up:=(command->>'deadline')::timestamptz;
      IF follow_up IS NOT NULL AND (follow_up<=statement_timestamp() OR follow_up>statement_timestamp()+interval '365 days') THEN
        RAISE EXCEPTION 'EXCEPTION_DEADLINE_INVALID' USING ERRCODE='23514';
      END IF;
      c.assignee_id:=candidate;
      c.assignee_name:=candidate_name;
      c.deadline:=CASE WHEN command?'deadline' THEN follow_up ELSE c.deadline END;
      c.snoozed_until:=NULL;
      IF c.status IN ('open','assigned','in_progress') THEN c.status:='assigned'; END IF;
    WHEN 'start' THEN
      c.status:='in_progress';
      c.snoozed_until:=NULL;
    WHEN 'comment' THEN NULL;
    WHEN 'snooze' THEN
      follow_up:=(command->>'snoozedUntil')::timestamptz;
      IF follow_up IS NULL OR follow_up<=statement_timestamp() OR follow_up>statement_timestamp()+interval '90 days' THEN
        RAISE EXCEPTION 'EXCEPTION_SNOOZE_INVALID' USING ERRCODE='23514';
      END IF;
      c.snoozed_until:=follow_up;
    WHEN 'request_verification' THEN
      c.status:='awaiting_verification';
      c.verification_requested_by:=actor;
      c.snoozed_until:=NULL;
    WHEN 'resolve','cancel' THEN
      BEGIN
        SELECT result INTO source_probe FROM business.exception_candidates(subject,c.rule,c.source_id,NULL) result LIMIT 1;
      EXCEPTION WHEN OTHERS THEN
        source_probe:=NULL;
      END;
      IF source_probe->>'condition'='active' THEN
        RAISE EXCEPTION 'EXCEPTION_SOURCE_ACTIVE' USING ERRCODE='23514';
      ELSIF source_probe->>'condition'='cleared' THEN
        c.source_condition:='cleared';
        c.amount:=coalesce(source_probe->>'amount',c.amount);
        c.expected_amount:=coalesce(source_probe->>'expectedAmount',c.expected_amount);
        c.observed_amount:=coalesce(source_probe->>'observedAmount',c.observed_amount);
        c.currency:=coalesce(source_probe->>'currency',c.currency);
        c.source_revision:=coalesce(source_probe->>'sourceRevision',c.source_revision);
        c.last_observed_at:=statement_timestamp();
        c.status:=CASE WHEN operation='cancel' THEN 'cancelled' ELSE 'resolved' END;
        c.resolved_at:=statement_timestamp();
        c.disposition:=CASE WHEN operation='cancel' THEN 'cancelled' ELSE 'verified' END;
        c.snoozed_until:=NULL;
      ELSE
        c.source_condition:='unavailable';
        event_code:='verification_unavailable';
      END IF;
    WHEN 'accept_risk' THEN
      -- The row lock and expectedVersion bind the decision to the inspected case.
      -- Read the authoritative source again under the current reviewer permissions.
      BEGIN
        SELECT result INTO source_probe
        FROM business.exception_candidates(subject,c.rule,c.source_id,NULL) result LIMIT 1;
      EXCEPTION WHEN OTHERS THEN
        source_probe:=NULL;
      END;
      IF source_probe->>'condition' IS NULL OR source_probe->>'condition' NOT IN ('active','cleared')
        OR (source_probe->>'rule',source_probe->>'sourceId') IS DISTINCT FROM (c.rule,c.source_id)
        OR source_probe->>'severity' IS NULL
        OR source_probe->>'severity' NOT IN ('critical','high','medium','low') THEN
        PERFORM business.exception_observe(subject,NULL,c.rule,c.source_id,
          business.exception_policy_value(c.tenant_id,c.company_id));
        RETURN jsonb_build_object('problem','EXCEPTION_RISK_UNAVAILABLE');
      END IF;
      IF source_probe->>'condition'<>'active' OR source_probe->>'severity'='critical' OR
        (source_probe->>'sourceRevision',source_probe->>'href',source_probe->>'title',
          coalesce(source_probe->>'description',concat_ws(' · ',source_probe->>'title',source_probe->>'reference')),
          source_probe->>'severity',source_probe->>'amount',source_probe->>'expectedAmount',
          source_probe->>'observedAmount',source_probe->>'currency',source_probe->>'sourceDueOn',
          source_probe->>'ownerId',source_probe->>'crossOwnerPermission',source_probe->'sourcePermissions',
          source_probe->>'recommendation')
        IS DISTINCT FROM
        (c.source_revision,c.source_path,c.title,c.description,(ARRAY['critical','high','medium','low'])[c.priority],
          c.amount,c.expected_amount,c.observed_amount,c.currency,c.source_due_date::text,c.source_owner_id::text,
          c.cross_owner_permission,to_jsonb(c.source_permissions),c.recommended_action) THEN
        BEGIN
          PERFORM business.exception_observe(subject,source_probe,c.rule,c.source_id,
            business.exception_policy_value(c.tenant_id,c.company_id));
        EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN
          PERFORM business.exception_observe(subject,NULL,c.rule,c.source_id,
            business.exception_policy_value(c.tenant_id,c.company_id));
          RETURN jsonb_build_object('problem','EXCEPTION_RISK_UNAVAILABLE');
        END;
        RETURN jsonb_build_object('problem','EXCEPTION_RISK_CHANGED');
      END IF;
      c.last_observed_at:=statement_timestamp();
      c.status:='resolved';
      c.resolved_at:=statement_timestamp();
      c.disposition:='accepted_risk';
      c.snoozed_until:=NULL;
    WHEN 'reopen' THEN
      c.status:=CASE WHEN c.assignee_id IS NULL THEN 'open' ELSE 'assigned' END;
      c.resolved_at:=NULL;
      c.disposition:=NULL;
      c.verification_requested_by:=NULL;
      c.snoozed_until:=NULL;
  END CASE;
  UPDATE business.exception_cases x SET status=c.status,source_condition=c.source_condition,
    amount=c.amount,expected_amount=c.expected_amount,observed_amount=c.observed_amount,
    currency=c.currency,source_revision=c.source_revision,
    assignee_id=c.assignee_id,assignee_name=c.assignee_name,deadline=c.deadline,snoozed_until=c.snoozed_until,
    last_observed_at=c.last_observed_at,resolved_at=c.resolved_at,disposition=c.disposition,
    verification_requested_by=c.verification_requested_by,modified_by=actor,version=c.version+1
  WHERE (x.tenant_id,x.company_id,x.id)=(c.tenant_id,c.company_id,c.id)
  RETURNING x.* INTO c;
  PERFORM business.exception_record_activity(previous_case,c,event_code,note_text,subject);
  RETURN business.exception_detail(subject,requested);
END
$$;

CREATE OR REPLACE FUNCTION business.exception_summary(subject text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  grants text[]:=business.exception_authorize(subject,'operations.exceptions.read');
  t uuid:=platform.current_tenant_id();
  c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id();
  today date:=business.exception_day(t,c);
  settings jsonb:=business.exception_policy_value(t,c);
  zone text:=business.exception_zone(t,c);
BEGIN
  RETURN (
    WITH permitted AS MATERIALIZED (
      SELECT x.* FROM business.exception_cases x WHERE (x.tenant_id,x.company_id)=(t,c)
        AND business.exception_visible(x,subject,grants)
    ), recognized_reminders AS (
      SELECT r.kind,count(*) AS total FROM permitted x
      CROSS JOIN LATERAL business.exception_due_reminders(ROW(x.*)::business.exception_cases,settings,today) r
      WHERE x.assignee_id=actor OR (x.assignee_id IS NULL AND 'operations.exceptions.assign'=ANY(grants))
        OR (x.status='awaiting_verification' AND 'operations.exceptions.verify'=ANY(grants))
      GROUP BY r.kind
    )
    SELECT jsonb_build_object(
      'open',count(*) FILTER (WHERE x.resolved_at IS NULL),
      'critical',count(*) FILTER (WHERE x.resolved_at IS NULL AND x.priority=1),
      'assignedToMe',count(*) FILTER (WHERE x.resolved_at IS NULL AND x.assignee_id=actor),
      'overdue',count(*) FILTER (WHERE x.resolved_at IS NULL AND x.deadline<statement_timestamp()
        AND (x.snoozed_until IS NULL OR x.snoozed_until<=statement_timestamp())),
      'awaitingVerification',count(*) FILTER (WHERE x.status='awaiting_verification'),
      'resolvedToday',count(*) FILTER (WHERE x.disposition='verified' AND
        (x.resolved_at AT TIME ZONE zone)::date=today),
      'acceptedRiskToday',count(*) FILTER (WHERE x.disposition='accepted_risk' AND
        (x.resolved_at AT TIME ZONE zone)::date=today),
      'cancelledToday',count(*) FILTER (WHERE x.disposition='cancelled' AND
        (x.resolved_at AT TIME ZONE zone)::date=today),
      'reminders',coalesce((SELECT jsonb_agg(jsonb_build_object('type',kind,'count',total) ORDER BY kind)
        FROM recognized_reminders),'[]'::jsonb),
      'detectors',business.exception_detector_status(subject))
    FROM permitted x
  );
END
$$;

COMMIT;
