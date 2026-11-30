BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE travel.ticket_master_entries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('carrier','route','sector','source')),
  code varchar(40) NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9/._-]*$'),
  name varchar(80) NOT NULL CHECK (length(btrim(name)) > 0),
  sector varchar(80) CHECK (length(btrim(sector)) > 0),
  created_by uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  correlation varchar(128) NOT NULL,
  operation_id uuid NOT NULL,
  fingerprint varchar(64) NOT NULL,
  CONSTRAINT ticket_master_company_kind_code_key UNIQUE (tenant_id,company_id,kind,code),
  CONSTRAINT ticket_master_actor_operation_key UNIQUE (tenant_id,company_id,created_by,operation_id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((kind='route')=(sector IS NOT NULL))
);

ALTER TABLE travel.ticket_master_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.ticket_master_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY ticket_master_owner_scope ON travel.ticket_master_entries TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id))
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
CREATE TRIGGER ticket_master_immutable BEFORE UPDATE OR DELETE ON travel.ticket_master_entries
  FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();
CREATE TRIGGER ticket_master_no_truncate BEFORE TRUNCATE ON travel.ticket_master_entries
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();

CREATE FUNCTION travel.ticket_master(subject text,aal text,correlation_id text,mode text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  entry_kind text := input->>'kind';
  entry_code text := upper(btrim(input->>'code'));
  query_text text := lower(btrim(input->>'search'));
  operation uuid := (input->>'operationId')::uuid;
  hash text;
  entry travel.ticket_master_entries%ROWTYPE;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF mode NOT IN ('create','list','operation') OR mode IS NULL
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,
      CASE WHEN mode='list' THEN 'travel.master.read' ELSE 'travel.master.manage' END) THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF mode='list' THEN
    RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'kind',m.kind,'code',m.code,
      'name',m.name,'sector',m.sector) ORDER BY m.code),'[]'::jsonb)
      FROM (SELECT id,kind,code,name,sector FROM travel.ticket_master_entries
        WHERE (tenant_id,company_id,kind)=(t,c,entry_kind) AND
          (nullif(query_text,'') IS NULL OR strpos(lower(code||' '||name),query_text)>0)
        ORDER BY code LIMIT 250) m);
  END IF;
  IF aal IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF operation IS NULL OR current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514';
  END IF;
  PERFORM accounting.lock_journal_company(t,c,mode='create');
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  SELECT * INTO entry FROM travel.ticket_master_entries
    WHERE (tenant_id,company_id,created_by,operation_id)=(t,c,actor,operation);
  IF mode='operation' THEN
    RETURN CASE WHEN FOUND THEN jsonb_build_object('outcome','committed','id',entry.id)
      ELSE jsonb_build_object('outcome','absent') END;
  END IF;
  hash := encode(sha256(convert_to((input-'operationId')::text,'UTF8')),'hex');
  IF entry.id IS NOT NULL THEN
    IF entry.fingerprint<>hash THEN
      RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505';
    END IF;
    RETURN jsonb_build_object('id',entry.id,'replayed',true);
  END IF;
  IF correlation_id IS NULL OR length(correlation_id) NOT BETWEEN 1 AND 128
    OR entry_kind IS NULL OR entry_kind NOT IN ('carrier','route','sector','source')
    OR coalesce(length(entry_code),0) NOT BETWEEN 1 AND 40
    OR entry_code !~ '^[A-Z0-9][A-Z0-9/._-]*$'
    OR coalesce(length(btrim(input->>'name')),0) NOT BETWEEN 1 AND 80
    OR (entry_kind='route' AND coalesce(length(btrim(input->>'sector')),0) NOT BETWEEN 1 AND 80)
    OR (entry_kind<>'route' AND input->>'sector' IS NOT NULL) THEN
    RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514';
  END IF;
  INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,sector,created_by,correlation,operation_id,fingerprint)
    VALUES(accounting.journal_uuid_v7(),t,c,entry_kind,entry_code,btrim(input->>'name'),btrim(input->>'sector'),
      actor,correlation_id,operation,hash)
    ON CONFLICT ON CONSTRAINT ticket_master_company_kind_code_key DO NOTHING
    RETURNING * INTO entry;
  IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_CODE_EXISTS' USING ERRCODE='23505'; END IF;
  RETURN jsonb_build_object('id',entry.id);
END $$;

CREATE FUNCTION travel.ticket_master_snapshot()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE entry travel.ticket_master_entries%ROWTYPE;
BEGIN
  IF NEW.draft->>'kind' IS DISTINCT FROM 'sale' THEN RETURN NEW; END IF;
  IF NEW.draft->>'routeId' IS NOT NULL THEN
    SELECT * INTO entry FROM travel.ticket_master_entries
      WHERE (tenant_id,company_id,id,kind)=(NEW.tenant_id,NEW.company_id,(NEW.draft->>'routeId')::uuid,'route');
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    NEW.draft := NEW.draft || jsonb_build_object('route',entry.name,'sector',entry.sector);
  END IF;
  IF NEW.draft->>'sourceId' IS NOT NULL THEN
    SELECT * INTO entry FROM travel.ticket_master_entries
      WHERE (tenant_id,company_id,id,kind)=(NEW.tenant_id,NEW.company_id,(NEW.draft->>'sourceId')::uuid,'source');
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    NEW.draft := NEW.draft || jsonb_build_object('purchaseSource',entry.name);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER ticket_master_snapshot BEFORE INSERT ON travel.ticket_revisions
  FOR EACH ROW EXECUTE FUNCTION travel.ticket_master_snapshot();

REVOKE ALL ON travel.ticket_master_entries FROM PUBLIC,erp_app_runtime;
REVOKE ALL ON FUNCTION travel.ticket_master(text,text,text,text,jsonb),travel.ticket_master_snapshot() FROM PUBLIC,erp_app_runtime;
DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=external_role) THEN
      EXECUTE format('REVOKE ALL ON travel.ticket_master_entries FROM %I',external_role);
      EXECUTE format('REVOKE ALL ON FUNCTION travel.ticket_master(text,text,text,text,jsonb),travel.ticket_master_snapshot() FROM %I',external_role);
    END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION travel.ticket_master(text,text,text,text,jsonb) TO erp_app_runtime;
COMMIT;
