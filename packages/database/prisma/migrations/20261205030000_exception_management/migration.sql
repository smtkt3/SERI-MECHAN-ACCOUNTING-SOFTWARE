BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '90s';

INSERT INTO platform.permissions
  (id, code, module, scope_level, sensitivity, requires_mfa, requires_sod, is_implemented, description)
VALUES
  ('01937000-0000-7100-8000-000000000431','operations.exceptions.read','operations','company','medium',false,false,true,'Read source-authorized exception cases and counts'),
  ('01937000-0000-7100-8000-000000000432','operations.exceptions.work','operations','company','medium',false,false,true,'Claim and investigate source-authorized cases'),
  ('01937000-0000-7100-8000-000000000433','operations.exceptions.assign','operations','company','high',true,false,true,'Assign exception cases to eligible company staff'),
  ('01937000-0000-7100-8000-000000000434','operations.exceptions.verify','operations','company','high',true,false,true,'Verify and record exception dispositions'),
  ('01937000-0000-7100-8000-000000000435','operations.exceptions.configure','operations','company','high',true,false,true,'Configure bounded operational follow-up policy'),
  ('01937000-0000-7100-8000-000000000436','operations.exceptions.scan','operations','company','medium',false,false,true,'Refresh authorized exception sources'),
  ('01937000-0000-7100-8000-000000000437','operations.exceptions.export','operations','company','high',false,false,true,'Export the complete authorized exception result');

CREATE TABLE business.exception_cases (
  id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  branch_id uuid,
  reference text NOT NULL,
  rule text NOT NULL CHECK (rule ~ '^[a-z][a-z0-9_-]{0,63}$'),
  rule_version integer NOT NULL DEFAULT 1 CHECK (rule_version > 0),
  source_type text NOT NULL CHECK (source_type ~ '^[a-z][a-z0-9_-]{0,63}$'),
  source_id text NOT NULL CHECK (length(source_id) BETWEEN 1 AND 365),
  source_revision text,
  source_path text CHECK (length(source_path)<=300 AND source_path ~ '^/[a-zA-Z0-9][a-zA-Z0-9_/?=.&%-]*$'),
  source_permissions text[] NOT NULL CHECK (cardinality(source_permissions) BETWEEN 1 AND 8),
  source_owner_id uuid REFERENCES platform.users(id) ON DELETE RESTRICT,
  cross_owner_permission text,
  category text NOT NULL CHECK (category ~ '^[a-z][a-z0-9_-]{0,63}$'),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 220),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 700),
  department text NOT NULL CHECK (length(department) BETWEEN 1 AND 100),
  priority smallint NOT NULL CHECK (priority BETWEEN 1 AND 4),
  status text NOT NULL DEFAULT 'open' CHECK (
    status IN ('open','assigned','in_progress','awaiting_verification','resolved','cancelled')),
  source_condition text NOT NULL CHECK (source_condition IN ('active','cleared','unavailable')),
  amount text CHECK (amount ~ '^-?(0|[1-9][0-9]*)([.][0-9]+)?$' AND length(amount)<=80),
  expected_amount text CHECK (expected_amount ~ '^-?(0|[1-9][0-9]*)([.][0-9]+)?$' AND length(expected_amount)<=80),
  observed_amount text CHECK (observed_amount ~ '^-?(0|[1-9][0-9]*)([.][0-9]+)?$' AND length(observed_amount)<=80),
  currency text CHECK (currency ~ '^[A-Z]{3}$'),
  recommended_action text NOT NULL CHECK (length(recommended_action) BETWEEN 1 AND 400),
  source_due_date date,
  deadline timestamptz,
  snoozed_until timestamptz,
  detected_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  last_observed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  resolved_at timestamptz,
  disposition text CHECK (disposition IN ('verified','accepted_risk','cancelled')),
  assignee_id uuid,
  assignee_name text,
  created_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
  modified_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CONSTRAINT exception_case_company FOREIGN KEY (tenant_id, company_id)
    REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT exception_case_branch FOREIGN KEY (tenant_id, company_id, branch_id)
    REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT,
  CONSTRAINT exception_case_assignee FOREIGN KEY (tenant_id, company_id, assignee_id)
    REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,company_id,id),
  UNIQUE (tenant_id,company_id,reference),
  UNIQUE (tenant_id,company_id,rule,source_id),
  CHECK ((assignee_id IS NULL) = (assignee_name IS NULL)),
  CHECK ((status IN ('resolved','cancelled')) = (resolved_at IS NOT NULL))
);
CREATE INDEX exception_cases_detected ON business.exception_cases(tenant_id,company_id,detected_at DESC,id);
CREATE INDEX exception_cases_task ON business.exception_cases(tenant_id,company_id,status,deadline,id);
CREATE INDEX exception_cases_assignee ON business.exception_cases(tenant_id,company_id,assignee_id,status);
CREATE INDEX exception_cases_priority ON business.exception_cases(tenant_id,company_id,priority,status,id);
CREATE INDEX exception_cases_category ON business.exception_cases(tenant_id,company_id,category,status);

CREATE TABLE business.exception_activity (
  id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  case_id uuid NOT NULL,
  action text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_-]{0,63}$'),
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
  actor_name text,
  note text CHECK (length(note) <= 2000),
  previous jsonb,
  next jsonb,
  happened_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (tenant_id,company_id,case_id) REFERENCES business.exception_cases(tenant_id,company_id,id)
    ON DELETE RESTRICT
);
CREATE INDEX exception_activity_case ON business.exception_activity(tenant_id,company_id,case_id,happened_at,id);

CREATE TABLE business.exception_scans (
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
  cursor_key text,
  observed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  last_success_at timestamptz,
  available boolean NOT NULL,
  evaluation_cursor text,
  PRIMARY KEY (tenant_id,company_id,actor_id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE business.exception_policy_settings (
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  version integer NOT NULL CHECK (version>1),
  follow_up_days integer CHECK (follow_up_days BETWEEN 1 AND 365),
  upcoming_days integer NOT NULL CHECK (upcoming_days BETWEEN 1 AND 365),
  long_running_days integer NOT NULL CHECK (long_running_days BETWEEN 1 AND 365),
  reminders_enabled boolean NOT NULL,
  modified_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
  modified_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (tenant_id,company_id,version),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE business.exception_reminders (
  id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  case_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_-]{0,63}$'),
  condition_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (tenant_id,company_id,case_id) REFERENCES business.exception_cases(tenant_id,company_id,id)
    ON DELETE RESTRICT,
  CONSTRAINT exception_reminders_deduplicated UNIQUE (tenant_id,company_id,case_id,kind,condition_key)
);

DO $$
DECLARE relation regclass;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'business.exception_cases'::regclass,
    'business.exception_activity'::regclass,
    'business.exception_scans'::regclass,
    'business.exception_policy_settings'::regclass,
    'business.exception_reminders'::regclass
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY exception_company_scope ON %s TO erp_migrator
      USING (accounting.journal_company_scope(tenant_id, company_id))
      WITH CHECK (accounting.journal_company_scope(tenant_id, company_id))',relation);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, erp_app_runtime', relation);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE %s FROM anon',relation);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
      EXECUTE format('REVOKE ALL ON TABLE %s FROM authenticated',relation);
    END IF;
  END LOOP;
END
$$;

CREATE FUNCTION business.exception_prevent_history_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'EXCEPTION_HISTORY_IMMUTABLE' USING ERRCODE='55000';
END
$$;

CREATE TRIGGER exception_activity_immutable BEFORE UPDATE OR DELETE ON business.exception_activity
  FOR EACH ROW EXECUTE FUNCTION business.exception_prevent_history_mutation();
CREATE TRIGGER exception_activity_no_truncate BEFORE TRUNCATE ON business.exception_activity
  FOR EACH STATEMENT EXECUTE FUNCTION business.exception_prevent_history_mutation();
CREATE TRIGGER exception_policy_immutable BEFORE UPDATE OR DELETE ON business.exception_policy_settings
  FOR EACH ROW EXECUTE FUNCTION business.exception_prevent_history_mutation();
CREATE TRIGGER exception_policy_no_truncate BEFORE TRUNCATE ON business.exception_policy_settings
  FOR EACH STATEMENT EXECUTE FUNCTION business.exception_prevent_history_mutation();

-- Internal callers only. The JWT-verified subject and transaction-bound actor
-- are revalidated against live membership for each public gateway.
CREATE FUNCTION business.exception_authorize(subject text, permission text)
RETURNS text[] LANGUAGE plpgsql SET search_path=pg_catalog
AS $$
DECLARE
  tenant uuid := platform.current_tenant_id();
  company uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  claims jsonb;
  grants text[];
BEGIN
  IF NOT accounting.journal_company_scope(tenant,company) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'EXCEPTION_SCOPE_REQUIRED' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  claims := platform.resolve_user_memberships('supabase',subject);
  IF claims->'user'->>'id' IS DISTINCT FROM actor::text
    OR claims->'user'->>'status' IS DISTINCT FROM 'active'
    OR claims->'user'->>'identityStatus' IS DISTINCT FROM 'active'
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'tenantMemberships') m
      WHERE m->>'tenantId'=tenant::text AND m->>'membershipStatus'='active' AND m->>'tenantStatus'='active')
    OR NOT EXISTS (SELECT 1 FROM platform.companies
      WHERE (tenant_id,id)=(tenant,company) AND status='active') THEN
    RAISE EXCEPTION 'EXCEPTION_ACCESS_DENIED' USING ERRCODE='42501';
  END IF;
  SELECT coalesce(array_agg(DISTINCT perm),ARRAY[]::text[]) INTO grants
  FROM jsonb_array_elements(claims->'roleAssignments') r
  CROSS JOIN LATERAL jsonb_array_elements_text(r->'permissions') perm
  WHERE r->>'tenantId'=tenant::text AND r->>'status'='active'
    AND (r->>'scopeLevel'='tenant' OR (
      r->>'scopeLevel'='company' AND r->>'companyId'=company::text
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'companyMemberships') m
        WHERE m->>'tenantId'=tenant::text AND m->>'companyId'=company::text
        AND m->>'membershipStatus'='active' AND m->>'companyStatus'='active')
    ));
  IF NOT ARRAY['operations.exceptions.read',permission] <@ grants THEN
    RAISE EXCEPTION 'EXCEPTION_ACCESS_DENIED' USING ERRCODE='42501';
  END IF;
  RETURN grants;
END
$$;

CREATE FUNCTION business.exception_staff(t uuid,c uuid,member uuid,required text[])
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog
AS $$
DECLARE
  saved_tenant text := current_setting('app.internal_privileged_tenant_id',true);
  saved_user text := current_setting('app.current_auth_user_id',true);
  candidate text;
  grants text[];
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR member IS NULL THEN RETURN NULL; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
  PERFORM set_config('app.current_auth_user_id',member::text,true);
  SELECT u.display_name INTO candidate
  FROM platform.users u
  JOIN platform.tenant_memberships m ON (m.tenant_id,m.user_id)=(t,u.id) AND m.status='active'
  JOIN platform.company_memberships cm ON (cm.tenant_id,cm.company_id,cm.user_id)=(t,c,u.id)
    AND cm.tenant_membership_id=m.id AND cm.status='active'
  WHERE u.id=member AND u.status='active';
  IF candidate IS NOT NULL AND cardinality(required)>0 THEN
    SELECT coalesce(array_agg(DISTINCT p.code),ARRAY[]::text[]) INTO grants
    FROM platform.role_assignments a JOIN platform.roles r ON r.id=a.role_id AND r.status='active'
    JOIN platform.role_permissions rp ON rp.role_id=r.id
    JOIN platform.permissions p ON p.id=rp.permission_id
    WHERE (a.tenant_id,a.user_id)=(t,member) AND a.status='active'
      AND (a.scope_level='tenant' OR (a.scope_level='company' AND a.company_id=c))
      AND NOT (r.code='external_auditor' AND 'operations.exceptions.work'=ANY(required));
    IF NOT required <@ grants THEN candidate:=NULL; END IF;
  END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(saved_tenant,''),true);
  PERFORM set_config('app.current_auth_user_id',coalesce(saved_user,''),true);
  RETURN candidate;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(saved_tenant,''),true);
  PERFORM set_config('app.current_auth_user_id',coalesce(saved_user,''),true);
  RAISE;
END
$$;

CREATE FUNCTION business.exception_visible(c business.exception_cases,subject text,grants text[])
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog
AS $$
BEGIN
  IF NOT accounting.journal_company_scope(c.tenant_id,c.company_id)
    OR NOT c.source_permissions <@ grants
    OR (c.source_owner_id IS NOT NULL AND c.source_owner_id<>platform.current_actor_id()
      AND (c.cross_owner_permission IS NULL OR NOT c.cross_owner_permission=ANY(grants))) THEN
    RETURN false;
  END IF;
  RETURN business.exception_source_visible(subject,c.rule,c.source_id) IS TRUE;
END
$$;

CREATE FUNCTION business.exception_row(c business.exception_cases)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog
AS $$
  SELECT jsonb_build_object(
    'id',c.id,'reference',c.reference,'title',c.title,'category',c.category,'sourceType',c.source_type,
    'sourceId',c.source_id,'sourceRevision',c.source_revision,'sourcePath',c.source_path,
    'department',c.department,'severity',(ARRAY['critical','high','medium','low'])[c.priority],
    'status',c.status,'sourceCondition',c.source_condition,'assigneeId',c.assignee_id,
    'assigneeName',c.assignee_name,'detectedAt',c.detected_at,'lastObservedAt',c.last_observed_at,
    'sourceDueDate',c.source_due_date,'deadline',c.deadline,'snoozedUntil',c.snoozed_until,
    'amount',c.amount,'currency',c.currency,'recommendedAction',c.recommended_action,'version',c.version
  )
$$;

CREATE FUNCTION business.exception_policy_value(t uuid,c uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog
AS $$
  SELECT coalesce((
    SELECT jsonb_build_object('version',p.version,'followUpDays',p.follow_up_days,
      'upcomingDays',p.upcoming_days,'longRunningDays',p.long_running_days,
      'remindersEnabled',p.reminders_enabled)
    FROM business.exception_policy_settings p
    WHERE (p.tenant_id,p.company_id)=(t,c) ORDER BY p.version DESC LIMIT 1
  ),jsonb_build_object('version',1,'followUpDays',NULL,'upcomingDays',3,'longRunningDays',7,'remindersEnabled',true))
$$;

CREATE FUNCTION business.exception_zone(t uuid,c uuid)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog
AS $$
  SELECT coalesce((SELECT z.name FROM platform.companies co JOIN pg_timezone_names z ON z.name=co.timezone
    WHERE (co.tenant_id,co.id)=(t,c)), 'UTC')
$$;

CREATE FUNCTION business.exception_day(t uuid,c uuid)
RETURNS date LANGUAGE sql STABLE SET search_path=pg_catalog
AS $$
  SELECT (statement_timestamp() AT TIME ZONE business.exception_zone(t,c))::date
$$;

ALTER TABLE business.exception_cases ADD COLUMN verification_requested_by uuid
  REFERENCES platform.users(id) ON DELETE RESTRICT;

CREATE FUNCTION business.exception_staff_requirements(c business.exception_cases,member uuid)
RETURNS text[] LANGUAGE sql STABLE SET search_path=pg_catalog
AS $$
  SELECT c.source_permissions || ARRAY['operations.exceptions.read','operations.exceptions.work']
    || CASE WHEN c.source_owner_id IS NULL OR c.source_owner_id=member THEN ARRAY[]::text[]
      ELSE ARRAY[coalesce(c.cross_owner_permission,'')]
      END
$$;

CREATE FUNCTION business.exception_staff_name(c business.exception_cases,member uuid)
RETURNS text LANGUAGE sql SET search_path=pg_catalog
AS $$
  SELECT CASE
    WHEN c.rule IN ('sabre-verified-unlinked','sabre-processing-failed','iur-verified-unlinked')
      AND member IS DISTINCT FROM platform.current_actor_id() THEN NULL
    WHEN c.rule='ticket-approval' AND NOT EXISTS (
      SELECT 1 FROM travel.ticket_documents d
      WHERE (d.tenant_id,d.company_id,d.id::text)=(c.tenant_id,c.company_id,c.source_id)
        AND (d.prepared_by=member OR d.status='submitted' OR d.approved_by=member)) THEN NULL
    WHEN c.rule='journal-approval' AND NOT EXISTS (
      SELECT 1 FROM accounting.journal_workflows w
      JOIN accounting.journal_workflow_revisions r
        ON (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(w.tenant_id,w.company_id,w.id,1)
      LEFT JOIN accounting.posting_authorizations a
        ON (a.tenant_id,a.company_id,a.id)=(w.tenant_id,w.company_id,w.authorization_id)
      WHERE (w.tenant_id,w.company_id,w.id::text)=(c.tenant_id,c.company_id,c.source_id)
        AND (r.prepared_by_id=member OR w.status='submitted' OR a.approved_by_id=member OR EXISTS (
          SELECT 1 FROM audit.journal_workflow_events e
          WHERE (e.tenant_id,e.company_id,e.workflow_id,e.actor_id)
            =(w.tenant_id,w.company_id,w.id,member) AND e.action IN ('approve','reject')))) THEN NULL
    ELSE business.exception_staff(c.tenant_id,c.company_id,member,business.exception_staff_requirements(c,member))
  END
$$;

CREATE FUNCTION business.exception_filtered(subject text,grants text[],criteria jsonb)
RETURNS SETOF business.exception_cases LANGUAGE sql SET search_path=pg_catalog
AS $$
  SELECT c.* FROM business.exception_cases c
  WHERE (c.tenant_id,c.company_id)=(platform.current_tenant_id(),platform.current_company_id())
    AND business.exception_visible(c,subject,grants)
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
    AND (coalesce(criteria->>'resolvedToday','false')<>'true' OR (
      c.status='resolved' AND (c.resolved_at AT TIME ZONE (SELECT business.exception_zone(platform.current_tenant_id(),platform.current_company_id())))::date =
        (SELECT business.exception_day(platform.current_tenant_id(),platform.current_company_id()))))
    AND (coalesce(criteria->>'overdue','false')<>'true' OR (
      c.resolved_at IS NULL AND c.deadline<statement_timestamp() AND
      (c.snoozed_until IS NULL OR c.snoozed_until<=statement_timestamp())))
    AND (criteria->>'search' IS NULL OR strpos(lower(concat_ws(' ',c.title,c.reference,c.department,c.source_id)),lower(criteria->>'search'))>0)
  ORDER BY
    CASE WHEN criteria->>'sort'='priority' AND criteria->>'direction'='desc' THEN c.priority END ASC,
    CASE WHEN criteria->>'sort'='priority' AND criteria->>'direction'='asc' THEN c.priority END DESC,
    CASE WHEN criteria->>'sort'='deadline' AND criteria->>'direction'='asc' THEN c.deadline END ASC NULLS LAST,
    CASE WHEN criteria->>'sort'='deadline' AND criteria->>'direction'='desc' THEN c.deadline END DESC NULLS LAST,
    CASE WHEN criteria->>'sort'='detected' AND criteria->>'direction'='asc' THEN c.detected_at END ASC,
    c.detected_at DESC,c.id
$$;

CREATE FUNCTION business.exception_page(subject text,criteria jsonb)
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
      business.exception_row(w.exception_case) ORDER BY w.sort_position) FROM windowed w),'[]'::jsonb),
      'total',(SELECT count(*) FROM matches),'page',page_index,'pageSize',page_size)
  );
END
$$;

CREATE FUNCTION business.exception_export(subject text,criteria jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE grants text[] := business.exception_authorize(subject,'operations.exceptions.export');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(business.exception_row(x.exception_case) ORDER BY x.sort_position),'[]'::jsonb)
    FROM (
      SELECT c AS exception_case,row_number() OVER () AS sort_position
      FROM business.exception_filtered(subject,grants,criteria) c
    ) x);
END
$$;

CREATE FUNCTION business.exception_allowed(c business.exception_cases,grants text[])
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
    CASE WHEN work AND own AND c.status IN ('assigned','in_progress') THEN 'request_verification' END,
    CASE WHEN verify AND c.status='awaiting_verification'
      AND c.verification_requested_by IS DISTINCT FROM platform.current_actor_id() THEN 'resolve' END,
    CASE WHEN verify AND c.status='awaiting_verification' AND c.priority<>1
      AND c.verification_requested_by IS DISTINCT FROM platform.current_actor_id() THEN 'accept_risk' END,
    CASE WHEN verify AND NOT active THEN 'reopen' END,
    CASE WHEN verify AND active AND c.source_condition='cleared' THEN 'cancel' END
  ],NULL) FROM rights
$$;

CREATE FUNCTION business.exception_eligible_staff(c business.exception_cases)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog
AS $$
DECLARE
  saved text := current_setting('app.internal_privileged_tenant_id',true);
  members uuid[];
BEGIN
  PERFORM set_config('app.internal_privileged_tenant_id',c.tenant_id::text,true);
  SELECT array_agg(m.user_id) INTO members
  FROM platform.company_memberships m
  WHERE (m.tenant_id,m.company_id)=(c.tenant_id,c.company_id) AND m.status='active';
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(saved,''),true);
  RETURN (
    WITH eligible AS MATERIALIZED (
      SELECT member AS id,business.exception_staff_name(c,member) AS name FROM unnest(members) member
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY lower(name),id),'[]'::jsonb)
      FROM eligible WHERE name IS NOT NULL
  );
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(saved,''),true);
  RAISE;
END
$$;

CREATE FUNCTION business.exception_detail(subject text,requested uuid)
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
  row_dto:=business.exception_row(c);
  IF c.assignee_id IS NOT NULL AND c.resolved_at IS NULL
    AND business.exception_staff_name(c,c.assignee_id) IS NULL THEN
    row_dto:=row_dto||jsonb_build_object('assigneeName','Reassignment required');
  END IF;
  RETURN row_dto||jsonb_build_object(
    'description',c.description,'allowedActions',business.exception_allowed(c,grants),
    'assignees',assignees,'disposition',c.disposition,'expected',c.expected_amount,'observed',c.observed_amount,
    'difference',CASE WHEN c.expected_amount IS NOT NULL AND c.observed_amount IS NOT NULL THEN c.amount END,
    'activity',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'action',a.action,
      'at',a.happened_at,'actorName',a.actor_name,'note',a.note) ORDER BY a.happened_at,a.id),'[]'::jsonb)
      FROM business.exception_activity a WHERE (a.tenant_id,a.company_id,a.case_id)=(c.tenant_id,c.company_id,c.id))
  );
END
$$;

CREATE FUNCTION business.exception_record_activity(
  before_case business.exception_cases,after_case business.exception_cases,
  event_code text,reason text,subject text)
RETURNS void LANGUAGE sql SET search_path=pg_catalog
AS $$
  INSERT INTO business.exception_activity(tenant_id,company_id,case_id,actor_id,actor_name,action,note,previous,next)
  VALUES(after_case.tenant_id,after_case.company_id,after_case.id,platform.current_actor_id(),
    platform.resolve_user_memberships('supabase',subject)->'user'->>'displayName',event_code,reason,
    CASE WHEN before_case.id IS NOT NULL THEN business.exception_row(before_case) END,
    business.exception_row(after_case))
$$;

CREATE FUNCTION business.exception_edit(subject text,requested uuid,command jsonb,assurance text)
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

CREATE FUNCTION business.exception_policy(subject text,command jsonb,assurance text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  t uuid:=platform.current_tenant_id();
  c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id();
  previous jsonb;
BEGIN
  PERFORM business.exception_authorize(subject,
    CASE WHEN command IS NULL THEN 'operations.exceptions.read' ELSE 'operations.exceptions.configure' END);
  IF command IS NULL THEN RETURN business.exception_policy_value(t,c); END IF;
  IF assurance IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'EXCEPTION_MFA_REQUIRED' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('exception-policy:'||t::text||':'||c::text,0));
  previous:=business.exception_policy_value(t,c);
  IF (command->>'expectedVersion')::int IS DISTINCT FROM (previous->>'version')::int THEN
    RAISE EXCEPTION 'EXCEPTION_VERSION_CHANGED' USING ERRCODE='P0001';
  END IF;
  INSERT INTO business.exception_policy_settings
    (tenant_id,company_id,version,follow_up_days,upcoming_days,long_running_days,reminders_enabled,modified_by)
  VALUES(t,c,(previous->>'version')::int+1,(command->>'followUpDays')::int,(command->>'upcomingDays')::int,
    (command->>'longRunningDays')::int,(command->>'remindersEnabled')::boolean,actor);
  RETURN business.exception_policy_value(t,c);
END
$$;

ALTER TABLE business.exception_cases ADD COLUMN recurrence integer NOT NULL DEFAULT 1 CHECK (recurrence>0);

CREATE FUNCTION business.exception_due_follow_up(t uuid,c uuid,days integer)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path=pg_catalog
AS $$
  SELECT (business.exception_day(t,c)+days+time '17:00') AT TIME ZONE coalesce(
    (SELECT z.name FROM platform.companies co JOIN pg_timezone_names z ON z.name=co.timezone
      WHERE (co.tenant_id,co.id)=(t,c)), 'UTC')
$$;

CREATE FUNCTION business.exception_observe(subject text,candidate jsonb,probe_rule text,probe_source text,policy jsonb)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog
AS $$
DECLARE
  t uuid:=platform.current_tenant_id();
  c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id();
  current_case business.exception_cases;
  previous_case business.exception_cases;
  condition_now text:=coalesce(candidate->>'condition','unavailable');
  rule_key text:=coalesce(candidate->>'rule',probe_rule);
  source_key text:=coalesce(candidate->>'sourceId',probe_source);
  source_permissions text[];
  new_id uuid;
  event_code text;
  recurrence boolean;
BEGIN
  IF condition_now NOT IN ('active','cleared','unavailable') OR rule_key IS NULL OR source_key IS NULL THEN
    RETURN false;
  END IF;
  IF candidate IS NOT NULL AND (probe_rule IS NOT NULL OR probe_source IS NOT NULL)
    AND (rule_key,source_key) IS DISTINCT FROM (probe_rule,probe_source) THEN RETURN false; END IF;
  SELECT * INTO current_case FROM business.exception_cases x
    WHERE (x.tenant_id,x.company_id,x.rule,x.source_id)=(t,c,rule_key,source_key)
    FOR UPDATE;
  previous_case:=current_case;

  IF condition_now='active' THEN
    SELECT array_agg(x) INTO source_permissions
      FROM jsonb_array_elements_text(candidate->'sourcePermissions') x;
    IF current_case.id IS NULL THEN
      new_id:=accounting.journal_uuid_v7();
      INSERT INTO business.exception_cases(
        id,tenant_id,company_id,branch_id,reference,rule,source_type,source_id,source_revision,source_path,
        source_permissions,source_owner_id,cross_owner_permission,category,title,description,department,priority,
        source_condition,amount,expected_amount,observed_amount,currency,recommended_action,source_due_date,deadline,
        created_by,modified_by)
      VALUES(
        new_id,t,c,(candidate->>'branchId')::uuid,'EX-'||upper(right(replace(new_id::text,'-',''),16)),
        rule_key,regexp_replace(lower(candidate->>'sourceModule'),'[^a-z0-9]+','-','g'),source_key,candidate->>'sourceRevision',candidate->>'href',
        source_permissions,(candidate->>'ownerId')::uuid,candidate->>'crossOwnerPermission',
        candidate->>'category',candidate->>'title',
        coalesce(candidate->>'description',concat_ws(' · ',candidate->>'title',candidate->>'reference')),
        candidate->>'department',array_position(ARRAY['critical','high','medium','low'],candidate->>'severity'),
        condition_now,candidate->>'amount',candidate->>'expectedAmount',candidate->>'observedAmount',candidate->>'currency',
        candidate->>'recommendation',(candidate->>'sourceDueOn')::date,
        business.exception_due_follow_up(t,c,(policy->>'followUpDays')::int),actor,actor)
      RETURNING * INTO current_case;
      PERFORM business.exception_record_activity(previous_case,current_case,'detected',NULL,subject);
      RETURN true;
    END IF;

    recurrence:=current_case.resolved_at IS NOT NULL AND (
      current_case.source_condition='cleared' OR current_case.source_revision IS DISTINCT FROM candidate->>'sourceRevision');
    current_case.source_condition:=condition_now;
    current_case.source_revision:=candidate->>'sourceRevision';
    current_case.source_path:=candidate->>'href';
    current_case.branch_id:=(candidate->>'branchId')::uuid;
    current_case.source_permissions:=source_permissions;
    current_case.source_owner_id:=(candidate->>'ownerId')::uuid;
    current_case.cross_owner_permission:=candidate->>'crossOwnerPermission';
    current_case.title:=candidate->>'title';
    current_case.description:=coalesce(candidate->>'description',concat_ws(' · ',candidate->>'title',candidate->>'reference'));
    current_case.priority:=array_position(ARRAY['critical','high','medium','low'],candidate->>'severity');
    current_case.amount:=candidate->>'amount';
    current_case.expected_amount:=candidate->>'expectedAmount';
    current_case.observed_amount:=candidate->>'observedAmount';
    current_case.currency:=candidate->>'currency';
    current_case.recommended_action:=candidate->>'recommendation';
    current_case.source_due_date:=(candidate->>'sourceDueOn')::date;
    IF recurrence THEN
      current_case.status:='open';
      current_case.resolved_at:=NULL;
      current_case.disposition:=NULL;
      current_case.assignee_id:=NULL;
      current_case.assignee_name:=NULL;
      current_case.verification_requested_by:=NULL;
      current_case.snoozed_until:=NULL;
      current_case.deadline:=business.exception_due_follow_up(t,c,(policy->>'followUpDays')::int);
      current_case.recurrence:=current_case.recurrence+1;
    END IF;
  ELSIF current_case.id IS NOT NULL THEN
    current_case.source_condition:=condition_now;
    IF condition_now='cleared' THEN
      current_case.amount:=coalesce(candidate->>'amount',current_case.amount);
      current_case.expected_amount:=coalesce(candidate->>'expectedAmount',current_case.expected_amount);
      current_case.observed_amount:=coalesce(candidate->>'observedAmount',current_case.observed_amount);
      current_case.currency:=coalesce(candidate->>'currency',current_case.currency);
      current_case.source_revision:=coalesce(candidate->>'sourceRevision',current_case.source_revision);
      IF current_case.resolved_at IS NULL THEN
        current_case.status:='awaiting_verification';
        current_case.snoozed_until:=NULL;
      END IF;
    END IF;
  ELSE
    RETURN false;
  END IF;

  IF current_case IS DISTINCT FROM previous_case THEN
    event_code:=CASE
      WHEN recurrence THEN 'source_recurred'
      WHEN current_case.source_condition='unavailable' THEN 'source_unavailable'
      WHEN current_case.source_condition='cleared' THEN 'source_cleared'
      ELSE 'source_changed' END;
    current_case.version:=previous_case.version+1;
    current_case.modified_by:=actor;
  END IF;
  IF condition_now IN ('active','cleared') THEN current_case.last_observed_at:=statement_timestamp(); END IF;

  UPDATE business.exception_cases x SET title=current_case.title,description=current_case.description,
    source_revision=current_case.source_revision,source_path=current_case.source_path,branch_id=current_case.branch_id,
    source_permissions=current_case.source_permissions,source_owner_id=current_case.source_owner_id,
    cross_owner_permission=current_case.cross_owner_permission,source_condition=current_case.source_condition,
    status=current_case.status,assignee_id=current_case.assignee_id,assignee_name=current_case.assignee_name,
    priority=current_case.priority,amount=current_case.amount,currency=current_case.currency,
    expected_amount=current_case.expected_amount,observed_amount=current_case.observed_amount,
    recommended_action=current_case.recommended_action,source_due_date=current_case.source_due_date,
    deadline=current_case.deadline,snoozed_until=current_case.snoozed_until,
    last_observed_at=current_case.last_observed_at,resolved_at=current_case.resolved_at,
    disposition=current_case.disposition,verification_requested_by=current_case.verification_requested_by,
    recurrence=current_case.recurrence,modified_by=current_case.modified_by,version=current_case.version
  WHERE (x.tenant_id,x.company_id,x.id)=(current_case.tenant_id,current_case.company_id,current_case.id)
  RETURNING x.* INTO current_case;
  IF event_code IS NOT NULL THEN
    PERFORM business.exception_record_activity(previous_case,current_case,event_code,NULL,subject);
  END IF;
  RETURN true;
END
$$;

CREATE FUNCTION business.exception_due_reminders(c business.exception_cases,policy jsonb,company_day date)
RETURNS TABLE(kind text,condition_key text) LANGUAGE sql STABLE SET search_path=pg_catalog
AS $$
  SELECT r.kind,c.recurrence::text||':'||r.condition_key
  FROM (VALUES
    ('upcoming_source_due',c.source_due_date::text,c.source_condition='active' AND c.source_due_date BETWEEN company_day
      AND company_day+(policy->>'upcomingDays')::integer),
    ('task_overdue',extract(epoch FROM c.deadline)::text,c.assignee_id IS NOT NULL AND c.deadline<statement_timestamp()),
    ('long_running',c.detected_at::text,c.detected_at<statement_timestamp()
      -make_interval(days=>(policy->>'longRunningDays')::integer)),
    ('snooze_expired',extract(epoch FROM c.snoozed_until)::text,c.snoozed_until<=statement_timestamp()),
    ('unassigned_critical','critical',c.priority=1 AND c.assignee_id IS NULL),
    ('verification_due','verification',c.status='awaiting_verification')
  ) r(kind,condition_key,active)
  WHERE c.resolved_at IS NULL AND (policy->>'remindersEnabled')::boolean
    AND (c.snoozed_until IS NULL OR c.snoozed_until<=statement_timestamp())
    AND r.active AND r.condition_key IS NOT NULL
$$;

CREATE FUNCTION business.exception_summary(subject text)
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
      'resolvedToday',count(*) FILTER (WHERE x.status='resolved' AND
        (x.resolved_at AT TIME ZONE zone)::date=today),
      'reminders',coalesce((SELECT jsonb_agg(jsonb_build_object('type',kind,'count',total) ORDER BY kind)
        FROM recognized_reminders),'[]'::jsonb),
      'detectors',business.exception_detector_status(subject))
    FROM permitted x
  );
END
$$;

CREATE FUNCTION business.exception_scan(subject text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  grants text[]:=business.exception_authorize(subject,'operations.exceptions.scan');
  t uuid:=platform.current_tenant_id();
  c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id();
  settings jsonb:=business.exception_policy_value(t,c);
  today date:=business.exception_day(t,c);
  resume_key text;
  evaluation_key text;
  next_key text;
  latest_evaluation text;
  candidate jsonb;
  exact_case business.exception_cases;
  scanned int:=0;
  evaluated int:=0;
  more_candidates boolean:=false;
  scan_available boolean:=true;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('exception-scan:'||t::text||':'||c::text,0)) THEN
    RETURN jsonb_build_object('processed',0,'more',true,'unavailable',false);
  END IF;
  SELECT cursor_key,evaluation_cursor INTO resume_key,evaluation_key
    FROM business.exception_scans WHERE (tenant_id,company_id,actor_id)=(t,c,actor);
  BEGIN
    FOR candidate IN SELECT result FROM business.exception_candidates(subject,NULL,NULL,resume_key) result LIMIT 101
    LOOP
      IF scanned>=100 THEN more_candidates:=true; EXIT; END IF;
      PERFORM business.exception_observe(subject,candidate,NULL,NULL,settings);
      scanned:=scanned+1;
      next_key:=(candidate->>'rule')||':'||(candidate->>'sourceId');
    END LOOP;

    -- Candidate page omission says nothing about resolution. Probe the source
    -- identity of a small, independent page of previously observed cases.
    FOR exact_case IN
      SELECT x.* FROM business.exception_cases x
      WHERE (x.tenant_id,x.company_id)=(t,c)
        AND x.source_condition<>'cleared' AND x.last_observed_at<statement_timestamp()
        AND (evaluation_key IS NULL OR (x.rule||':'||x.source_id) COLLATE "C" > evaluation_key COLLATE "C")
        AND business.exception_visible(x,subject,grants)
      ORDER BY (x.rule||':'||x.source_id) COLLATE "C"
      LIMIT 31
    LOOP
      IF evaluated>=30 THEN EXIT; END IF;
      candidate:=NULL;
      BEGIN
        SELECT result INTO candidate FROM business.exception_candidates(subject,exact_case.rule,exact_case.source_id,NULL) result LIMIT 1;
      EXCEPTION WHEN OTHERS THEN candidate:=NULL;
      END;
      PERFORM business.exception_observe(subject,candidate,exact_case.rule,exact_case.source_id,settings);
      evaluated:=evaluated+1;
      latest_evaluation:=exact_case.rule||':'||exact_case.source_id;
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
  EXCEPTION WHEN OTHERS THEN
    -- The observation subtransaction rolls back, leaving verified conditions intact.
    scan_available:=false;
    scanned:=0;
    evaluated:=0;
  END;
  INSERT INTO business.exception_scans AS x
    (tenant_id,company_id,actor_id,cursor_key,observed_at,last_success_at,available,evaluation_cursor)
  VALUES(t,c,actor,
    CASE WHEN NOT scan_available THEN resume_key WHEN more_candidates THEN next_key END,
    statement_timestamp(),CASE WHEN scan_available THEN statement_timestamp() END,scan_available,
    CASE WHEN NOT scan_available THEN evaluation_key WHEN evaluated=30 THEN latest_evaluation END)
  ON CONFLICT (tenant_id,company_id,actor_id) DO UPDATE SET
    cursor_key=excluded.cursor_key, observed_at=excluded.observed_at,
    last_success_at=coalesce(excluded.last_success_at,x.last_success_at),available=excluded.available,
    evaluation_cursor=excluded.evaluation_cursor;
  RETURN jsonb_build_object('processed',scanned+evaluated,
    'more',scan_available AND (more_candidates OR evaluated=30),'unavailable',NOT scan_available);
END
$$;

GRANT USAGE ON SCHEMA business TO erp_app_runtime;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT oid::regprocedure AS signature,proname FROM pg_proc
    WHERE pronamespace='business'::regnamespace AND proname LIKE 'exception_%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, erp_app_runtime',f.signature);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon',f.signature);
    END IF;
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated',f.signature);
    END IF;
    IF f.proname IN ('exception_page','exception_export','exception_detail','exception_edit',
      'exception_policy','exception_summary','exception_scan') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO erp_app_runtime',f.signature);
    END IF;
  END LOOP;
END
$$;
COMMIT;
