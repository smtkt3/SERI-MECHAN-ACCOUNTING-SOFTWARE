BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '30s';

-- Retain the previous marker columns for existing backups. Legacy success
-- timestamps describe a batch, so they cannot certify a completed sweep.
ALTER TABLE business.exception_scans
  ADD COLUMN coverage_scope text,
  ADD COLUMN coverage jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN sweep_started_at timestamptz,
  ADD CONSTRAINT exception_scan_coverage_object CHECK (jsonb_typeof(coverage)='object');

CREATE FUNCTION business.exception_coverage_scope(subject text,grants text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $$
  WITH sources AS (
    SELECT business.exception_provider_subject_scope(subject) AS provider,
      (SELECT jsonb_build_array(f.id,f.version) FROM integration.bsp_feeds f
        WHERE (f.tenant_id,f.company_id)=(platform.current_tenant_id(),platform.current_company_id())) AS bsp,
      (SELECT jsonb_agg(b->>'branchId' ORDER BY b->>'branchId')
        FROM jsonb_array_elements(platform.resolve_user_memberships('supabase',subject)->'branchMemberships') b
        WHERE (b->>'tenantId',b->>'companyId',b->>'branchStatus',b->>'membershipStatus')
          =(platform.current_tenant_id()::text,platform.current_company_id()::text,'active','active')) AS branches
  )
  SELECT jsonb_build_object(
    'signature',encode(sha256(convert_to(jsonb_build_array(
      (SELECT array_agg(p ORDER BY p COLLATE "C") FROM unnest(grants) p),provider,bsp,branches
    )::text,'UTF8')),'hex'),
    'sabre',provider#>>'{sabre,connectionId}' IS NOT NULL,
    'iur',provider#>>'{iur,pcc}' IS NOT NULL,
    'bsp',bsp IS NOT NULL)
  FROM sources
$$;

CREATE FUNCTION business.exception_detector_configured(rule text,scope jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog
AS $$
  SELECT CASE
    WHEN rule IN ('sabre-verified-unlinked','sabre-processing-failed') THEN (scope->>'sabre')::boolean
    WHEN rule='iur-verified-unlinked' THEN (scope->>'iur')::boolean
    WHEN rule IN ('bsp-receiver-paused','bsp-sale-variance','bsp-ingestion-quarantined') THEN (scope->>'bsp')::boolean
    ELSE true END
$$;

CREATE FUNCTION business.exception_coverage_note(diagnostics jsonb,kind text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog
AS $$
  SELECT diagnostics || jsonb_build_object(kind,coalesce((diagnostics->>kind)::integer,0)+1)
$$;

-- A BSP head can still contain the original event while the matching
-- projection rejects its evidence. Neither situation verifies clearance.
CREATE FUNCTION business.exception_missing_evidence(rule text,source_key text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $$
BEGIN
  IF rule='bsp-sale-variance' AND EXISTS (
    SELECT 1
    FROM (
      SELECT DISTINCT ON (r.cycle,r.document) r.statement
      FROM integration.bsp_revisions r
      WHERE (r.tenant_id,r.company_id)=(platform.current_tenant_id(),platform.current_company_id())
      ORDER BY r.cycle,r.document,r.number DESC
    ) head
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(head.statement->'rows')='array'
      THEN head.statement->'rows' ELSE '[]'::jsonb END) item
    WHERE encode(sha256(convert_to(item->>'event','UTF8')),'hex')=source_key
  ) THEN
    RETURN 'invalid_evidence';
  END IF;
  RETURN 'missing';
END
$$;

CREATE OR REPLACE FUNCTION business.exception_detector_status_bound(subject text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $$
  WITH context AS MATERIALIZED (
    SELECT platform.current_tenant_id() AS t,platform.current_company_id() AS c,
      platform.current_actor_id() AS actor,business.exception_authorize(subject,'operations.exceptions.read') AS grants
  ), scope AS MATERIALIZED (
    SELECT x.*,business.exception_coverage_scope(subject,x.grants) AS config,business.exception_zone(x.t,x.c) AS zone
    FROM context x
  ), permitted AS (
    SELECT d.rule,d.label,s.config,s.zone,m.coverage->d.rule AS progress
    FROM scope s
    CROSS JOIN business.exception_definitions() d
    LEFT JOIN business.exception_scans m
      ON (m.tenant_id,m.company_id,m.actor_id,m.coverage_scope)=(s.t,s.c,s.actor,s.config->>'signature')
    WHERE d.permissions <@ s.grants
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('key',rule,'label',label,
    'state',CASE
      WHEN NOT business.exception_detector_configured(rule,config) THEN 'unavailable'
      WHEN progress IS NULL THEN 'not_scanned'
      WHEN progress->>'state'='current' AND (
        (progress->>'lastSuccessStartedAt')::timestamptz <= statement_timestamp()-interval '30 minutes'
        OR ((progress->>'lastSuccessStartedAt')::timestamptz AT TIME ZONE zone)::date
           < (statement_timestamp() AT TIME ZONE zone)::date
      ) THEN 'stale'
      ELSE progress->>'state' END,
    'lastSuccessAt',progress->'lastSuccessAt','observedAt',progress->'observedAt'
  ) ORDER BY rule),'[]'::jsonb)
  FROM permitted
$$;

-- For an already recorded ENS issuance, disappearance of eligible issuance
-- evidence is not equivalent to establishing a posted, linked sale.
CREATE OR REPLACE FUNCTION business.exception_candidates(
  subject text,requested_rule text DEFAULT NULL,requested_source text DEFAULT NULL,after_source text DEFAULT NULL
) RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $$
DECLARE
  previous_gate text:=coalesce(current_setting('app.journal_gateway',true),'');
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  IF requested_rule='sabre-verified-unlinked' AND requested_source IS NOT NULL THEN
    RETURN QUERY
    SELECT CASE WHEN candidate->>'condition'='cleared' AND NOT EXISTS (
      SELECT 1 FROM integration.sabre_ens_events e
      JOIN integration.sabre_observations o
        ON (o.tenant_id,o.company_id,o.id)=(e.tenant_id,e.company_id,e.observation_id)
      WHERE (e.tenant_id,e.company_id,e.id)=(platform.current_tenant_id(),
        platform.current_company_id(),(candidate->>'sourceId')::uuid)
        AND e.status='confirmed' AND e.evidence IS NOT NULL
        AND o.auth_verified AND o.kind='booking'
        AND business.exception_ens_sale_linked(o)
    ) THEN candidate||jsonb_build_object('condition','unavailable') ELSE candidate END
    FROM business.exception_candidates_bound(subject,requested_rule,requested_source,after_source) candidate;
  ELSE
    RETURN QUERY SELECT business.exception_candidates_bound(subject,requested_rule,requested_source,after_source);
  END IF;
  PERFORM set_config('app.journal_gateway',previous_gate,true);
END
$$;

CREATE OR REPLACE FUNCTION business.exception_scan(subject text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  grants text[]:=business.exception_authorize(subject,'operations.exceptions.scan');
  t uuid:=platform.current_tenant_id();
  c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id();
  settings jsonb:=business.exception_policy_value(t,c);
  today date:=business.exception_day(t,c);
  zone text:=business.exception_zone(t,c);
  scope jsonb;
  marker business.exception_scans;
  coverage_now jsonb;
  scan_started timestamptz;
  detector record;
  progress jsonb;
  diagnostics jsonb;
  candidate_cursor text;
  evaluation_cursor text;
  candidates_done boolean;
  evaluations_done boolean;
  candidate jsonb;
  exact_case business.exception_cases;
  source_visible boolean;
  reason text;
  phase text;
  scanned integer:=0;
  start_scanned integer;
  evaluated integer:=0;
  more boolean;
  any_failure boolean;
  any_observation boolean;
  scan_state text;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('exception-scan:'||t::text||':'||c::text,0)) THEN
    RETURN jsonb_build_object('processed',0,'more',true,'unavailable',false,'state','busy');
  END IF;

  scope:=business.exception_coverage_scope(subject,grants);
  SELECT * INTO marker FROM business.exception_scans x
    WHERE (x.tenant_id,x.company_id,x.actor_id)=(t,c,actor);
  coverage_now:=coalesce(marker.coverage,'{}'::jsonb);
  scan_started:=marker.sweep_started_at;
  IF marker.coverage_scope IS DISTINCT FROM scope->>'signature' THEN
    coverage_now:='{}'::jsonb;
    scan_started:=NULL;
  END IF;

  IF scan_started IS NULL OR (scan_started AT TIME ZONE zone)::date<>today THEN
    scan_started:=statement_timestamp();
    SELECT coalesce(jsonb_object_agg(d.rule,jsonb_build_object(
      'state',CASE WHEN business.exception_detector_configured(d.rule,scope) THEN 'incomplete' ELSE 'unavailable' END,
      'lastSuccessAt',previous.progress->'lastSuccessAt',
      'lastSuccessStartedAt',previous.progress->'lastSuccessStartedAt',
      'observedAt',previous.progress->'observedAt'
    )),'{}'::jsonb) INTO coverage_now
    FROM business.exception_definitions() d
    CROSS JOIN LATERAL (SELECT coverage_now->d.rule AS progress) previous
    WHERE d.permissions <@ grants;
  END IF;

  FOR detector IN
    SELECT item.key AS rule,item.value AS progress
    FROM jsonb_each(coverage_now) item
    WHERE item.value->>'state'='incomplete'
    ORDER BY item.key COLLATE "C"
  LOOP
    EXIT WHEN scanned>=100 AND evaluated>=30;
    progress:=detector.progress;
    diagnostics:=coalesce(progress->'diagnostics','{}'::jsonb);
    candidate_cursor:=progress->>'candidateCursor';
    evaluation_cursor:=progress->>'evaluationCursor';
    candidates_done:=coalesce((progress->>'candidatesDone')::boolean,false);
    evaluations_done:=coalesce((progress->>'evaluationsDone')::boolean,false);
    phase:='incomplete';
    IF (candidates_done OR scanned>=100) AND (evaluations_done OR evaluated>=30) THEN CONTINUE; END IF;

    IF NOT candidates_done AND scanned<100 THEN
      start_scanned:=scanned;
      BEGIN
        candidates_done:=true;
        FOR candidate IN
          SELECT result FROM business.exception_candidates(subject,detector.rule,NULL,candidate_cursor) result
          LIMIT (101-scanned)
        LOOP
          IF scanned>=100 THEN
            candidates_done:=false;
            EXIT;
          END IF;
          reason:=NULL;
          BEGIN
            IF NOT business.exception_observe(subject,candidate,NULL,NULL,settings) THEN
              reason:='invalid_evidence';
            END IF;
          EXCEPTION WHEN query_canceled OR OTHERS THEN
            reason:=CASE WHEN SQLSTATE LIKE '22%' OR SQLSTATE LIKE '23%' THEN 'invalid_evidence' ELSE 'source_unavailable' END;
          END;
          IF reason IS NOT NULL THEN
            diagnostics:=business.exception_coverage_note(diagnostics,reason);
          END IF;
          scanned:=scanned+1;
          candidate_cursor:=(candidate->>'rule')||':'||(candidate->>'sourceId');
        END LOOP;
      EXCEPTION WHEN query_canceled OR OTHERS THEN
        -- Roll back this detector's enumeration, leaving other detectors intact.
        scanned:=start_scanned;
        phase:='failed';
        diagnostics:=business.exception_coverage_note(diagnostics,
          CASE WHEN SQLSTATE LIKE '22%' THEN 'invalid_evidence' ELSE 'source_unavailable' END);
      END;
    END IF;

    IF phase<>'failed' AND NOT evaluations_done AND evaluated<30 THEN
      evaluations_done:=true;
      FOR exact_case IN
        SELECT x.* FROM business.exception_cases x
        WHERE (x.tenant_id,x.company_id,x.rule)=(t,c,detector.rule)
          AND x.source_permissions <@ grants
          AND (x.source_owner_id IS NULL OR x.source_owner_id=actor OR x.cross_owner_permission=ANY(grants))
          AND x.last_observed_at<scan_started
          AND (evaluation_cursor IS NULL OR x.source_id COLLATE "C">evaluation_cursor COLLATE "C")
        ORDER BY x.source_id COLLATE "C"
        LIMIT (31-evaluated)
      LOOP
        IF evaluated>=30 THEN
          evaluations_done:=false;
          EXIT;
        END IF;
        source_visible:=false;
        reason:=NULL;
        BEGIN
          source_visible:=business.exception_source_visible(subject,exact_case.rule,exact_case.source_id) IS TRUE;
          IF NOT source_visible THEN
            reason:='restricted';
          ELSE
            SELECT result INTO candidate
              FROM business.exception_candidates(subject,exact_case.rule,exact_case.source_id,NULL) result LIMIT 1;
            IF candidate IS NULL THEN
              reason:=business.exception_missing_evidence(exact_case.rule,exact_case.source_id);
            ELSIF candidate->>'condition'='unavailable' THEN
              reason:='source_unavailable';
            ELSIF NOT business.exception_observe(subject,candidate,exact_case.rule,exact_case.source_id,settings) THEN
              reason:='invalid_evidence';
            ELSIF candidate->>'condition'='cleared' THEN
              reason:='verified_cleared';
            END IF;
          END IF;
        EXCEPTION WHEN query_canceled OR OTHERS THEN
          reason:=CASE WHEN SQLSTATE LIKE '22%' OR SQLSTATE LIKE '23%' THEN 'invalid_evidence' ELSE 'source_unavailable' END;
        END;
        IF reason IS NOT NULL THEN
          diagnostics:=business.exception_coverage_note(diagnostics,reason);
          IF source_visible AND reason IN ('source_unavailable','missing','invalid_evidence') THEN
            PERFORM business.exception_observe(subject,NULL,exact_case.rule,exact_case.source_id,settings);
          END IF;
        END IF;
        evaluated:=evaluated+1;
        evaluation_cursor:=exact_case.source_id;
      END LOOP;
    END IF;

    IF phase<>'failed' AND candidates_done AND evaluations_done THEN
      phase:=CASE WHEN diagnostics ?| ARRAY['source_unavailable','missing','invalid_evidence'] THEN 'partial' ELSE 'current' END;
    END IF;
    progress:=progress||jsonb_build_object(
      'state',phase,'observedAt',statement_timestamp(),
      'candidateCursor',candidate_cursor,'evaluationCursor',evaluation_cursor,
      'candidatesDone',candidates_done,'evaluationsDone',evaluations_done,'diagnostics',diagnostics
    );
    IF phase='current' THEN
      progress:=progress||jsonb_build_object('lastSuccessAt',statement_timestamp(),'lastSuccessStartedAt',scan_started);
    END IF;
    coverage_now:=jsonb_set(coverage_now,ARRAY[detector.rule],progress);
  END LOOP;

  INSERT INTO business.exception_reminders(tenant_id,company_id,case_id,kind,condition_key)
  SELECT t,c,x.id,r.kind,r.condition_key FROM business.exception_cases x
  CROSS JOIN LATERAL business.exception_due_reminders(ROW(x.*)::business.exception_cases,settings,today) r
  WHERE (x.tenant_id,x.company_id)=(t,c) AND business.exception_visible(x,subject,grants)
    AND NOT EXISTS(SELECT 1 FROM business.exception_reminders existing
      WHERE (existing.tenant_id,existing.company_id,existing.case_id,existing.kind,existing.condition_key)
        =(t,c,x.id,r.kind,r.condition_key))
  ORDER BY x.priority,x.detected_at,x.id,r.kind LIMIT 100
  ON CONFLICT(tenant_id,company_id,case_id,kind,condition_key) DO NOTHING;

  SELECT coalesce(bool_or(item.value->>'state'='incomplete'),false),
    coalesce(bool_or(item.value->>'state' IN ('failed','partial')
      OR item.value->'diagnostics' ?| ARRAY['source_unavailable','missing','invalid_evidence']),false),
    coalesce(bool_or(item.value->>'state' IN ('current','partial')),false)
  INTO more,any_failure,any_observation
  FROM jsonb_each(coverage_now) item;
  scan_state:=CASE
    WHEN any_failure AND NOT (more OR any_observation) THEN 'failed'
    WHEN any_failure THEN 'partial'
    WHEN more THEN 'incomplete'
    ELSE 'complete' END;

  INSERT INTO business.exception_scans AS x
    (tenant_id,company_id,actor_id,observed_at,available,coverage_scope,coverage,sweep_started_at,last_success_at)
  VALUES(t,c,actor,statement_timestamp(),NOT any_failure,scope->>'signature',coverage_now,
    CASE WHEN more THEN scan_started END,CASE WHEN scan_state='complete' THEN statement_timestamp() END)
  ON CONFLICT (tenant_id,company_id,actor_id) DO UPDATE SET
    cursor_key=NULL,evaluation_cursor=NULL,observed_at=excluded.observed_at,available=excluded.available,
    coverage_scope=excluded.coverage_scope,coverage=excluded.coverage,sweep_started_at=excluded.sweep_started_at,
    last_success_at=CASE WHEN x.coverage_scope=excluded.coverage_scope
      THEN coalesce(excluded.last_success_at,x.last_success_at) ELSE excluded.last_success_at END;
  RETURN jsonb_build_object('processed',scanned+evaluated,'more',more,'unavailable',any_failure,'state',scan_state);
END
$$;

DO $$
DECLARE
  routine regprocedure;
  role_name text;
BEGIN
  FOREACH routine IN ARRAY ARRAY[
    'business.exception_coverage_scope(text,text[])'::regprocedure,
    'business.exception_detector_configured(text,jsonb)'::regprocedure,
    'business.exception_coverage_note(jsonb,text)'::regprocedure,
    'business.exception_missing_evidence(text,text)'::regprocedure
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, erp_app_runtime',routine);
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',routine,role_name);
      END IF;
    END LOOP;
  END LOOP;
END
$$;

COMMIT;
