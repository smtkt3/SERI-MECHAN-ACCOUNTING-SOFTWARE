BEGIN;
SET LOCAL lock_timeout = '8s';

ALTER TABLE travel.ticket_master_entries
  ADD COLUMN active boolean NOT NULL DEFAULT true,
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN details jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT ticket_master_scope_id UNIQUE (tenant_id,company_id,id);

DROP TRIGGER ticket_master_immutable ON travel.ticket_master_entries;
CREATE TRIGGER ticket_master_no_delete BEFORE DELETE ON travel.ticket_master_entries
  FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();

CREATE TABLE travel.ticket_master_changes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  version integer NOT NULL,
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  operation_id uuid NOT NULL,
  fingerprint varchar(64) NOT NULL,
  correlation varchar(128) NOT NULL,
  detail jsonb NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT ticket_master_change_version UNIQUE (tenant_id,company_id,entry_id,version),
  CONSTRAINT ticket_master_change_operation UNIQUE (tenant_id,company_id,actor_id,operation_id),
  CONSTRAINT ticket_master_change_entry FOREIGN KEY (tenant_id,company_id,entry_id)
    REFERENCES travel.ticket_master_entries(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
ALTER TABLE travel.ticket_master_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.ticket_master_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY ticket_master_changes_scope ON travel.ticket_master_changes TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id))
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
CREATE TRIGGER ticket_master_change_immutable BEFORE UPDATE OR DELETE ON travel.ticket_master_changes
  FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();
CREATE TRIGGER ticket_master_change_no_truncate BEFORE TRUNCATE ON travel.ticket_master_changes
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();
REVOKE ALL ON travel.ticket_master_changes FROM PUBLIC,erp_app_runtime;

CREATE OR REPLACE FUNCTION travel.ticket_master(subject text,aal text,correlation_id text,mode text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  entry_kind text := input->>'kind';
  entry_code text := upper(btrim(input->>'code'));
  query_text text := lower(btrim(input->>'search'));
  operation uuid := (input->>'operationId')::uuid;
  entry_details jsonb := coalesce(input->'details','{}'::jsonb);
  sector_name text := btrim(input->>'sector');
  is_active boolean := coalesce((input->>'active')::boolean,true);
  hash text;
  entry travel.ticket_master_entries%ROWTYPE;
  prior travel.ticket_master_changes%ROWTYPE;
  previous jsonb;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF mode IS NULL OR mode NOT IN ('create','list','operation','edit','sector-check')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,
      CASE WHEN mode='list' THEN 'travel.master.read' ELSE 'travel.master.manage' END) THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF mode='sector-check' THEN
    IF aal IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
    RETURN to_jsonb(EXISTS (SELECT 1 FROM travel.ticket_master_entries
      WHERE (tenant_id,company_id,id,kind)=(t,c,(input->>'id')::uuid,'sector')));
  END IF;
  IF mode='list' THEN
    RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'kind',m.kind,'code',m.code,
      'name',m.name,'sector',m.sector,'active',m.active,'version',m.version,
      'details', CASE WHEN accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
        THEN m.details ELSE m.details - 'costPrice' END) ORDER BY m.code),'[]'::jsonb)
      FROM (SELECT * FROM travel.ticket_master_entries
        WHERE (tenant_id,company_id,kind)=(t,c,entry_kind)
          AND (input->>'includeInactive'='true' OR active)
          AND (input->>'after' IS NULL OR code>input->>'after')
          AND (nullif(query_text,'') IS NULL OR strpos(lower(code||' '||name),query_text)>0)
        ORDER BY code LIMIT CASE WHEN input->>'includeInactive'='true' THEN 51 ELSE 250 END) m);
  END IF;
  IF aal IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
  IF operation IS NULL OR current_setting('transaction_isolation')<>'read committed'
    OR coalesce(length(btrim(correlation_id)),0) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514';
  END IF;
  PERFORM accounting.lock_journal_company(t,c,mode<>'operation');
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  hash := encode(sha256(convert_to((input-'operationId')::text,'UTF8')),'hex');
  SELECT * INTO prior FROM travel.ticket_master_changes
    WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,operation);
  IF FOUND THEN
    IF mode='operation' THEN RETURN jsonb_build_object('outcome','committed','id',prior.entry_id); END IF;
    IF prior.fingerprint<>hash THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('id',prior.entry_id,'replayed',true);
  END IF;
  SELECT * INTO entry FROM travel.ticket_master_entries
    WHERE (tenant_id,company_id,created_by,operation_id)=(t,c,actor,operation);
  IF mode='operation' THEN
    RETURN CASE WHEN FOUND THEN jsonb_build_object('outcome','committed','id',entry.id)
      ELSE jsonb_build_object('outcome','absent') END;
  END IF;
  IF entry.id IS NOT NULL THEN
    IF entry.fingerprint<>hash THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('id',entry.id,'replayed',true);
  END IF;
  IF entry_kind IS NULL OR entry_kind NOT IN ('carrier','route','sector','source','hotel')
    OR coalesce(length(entry_code),0) NOT BETWEEN 1 AND 40 OR entry_code !~ '^[A-Z0-9][A-Z0-9/._-]*$'
    OR coalesce(length(btrim(input->>'name')),0) NOT BETWEEN 1 AND 80
    OR (entry_kind='route' AND coalesce(length(sector_name),0) NOT BETWEEN 1 AND 80)
    OR (entry_kind<>'route' AND sector_name IS NOT NULL)
    OR EXISTS (SELECT 1 FROM jsonb_object_keys(entry_details) AS fields(field) WHERE field NOT IN (
      SELECT unnest(CASE entry_kind
        WHEN 'route' THEN ARRAY['sectorId','carrierId','costPrice','sellPrice','taxAmount']
        WHEN 'sector' THEN ARRAY['taxPercent','flightType']
        WHEN 'carrier' THEN ARRAY['fullName']
        WHEN 'source' THEN ARRAY['accountId']
        ELSE ARRAY['phone','email','fax','website','address'] END)
    )) THEN RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514'; END IF;

  IF mode='edit' THEN
    SELECT * INTO entry FROM travel.ticket_master_entries
      WHERE (tenant_id,company_id,id,kind,code)=(t,c,(input->>'id')::uuid,entry_kind,entry_code) FOR UPDATE;
    IF NOT FOUND OR entry.version IS DISTINCT FROM (input->>'expectedVersion')::integer THEN
      RAISE EXCEPTION 'MASTER_ENTRY_CHANGED' USING ERRCODE='40001';
    END IF;
    previous := jsonb_build_object('name',entry.name,'sector',entry.sector,'active',entry.active,'details',entry.details);
  END IF;
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost') THEN
    IF entry_details ? 'costPrice' THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
    IF entry.details ? 'costPrice' THEN
      entry_details := entry_details || jsonb_build_object('costPrice',entry.details->'costPrice');
    END IF;
  END IF;
  IF entry_details ? 'sectorId' THEN
    SELECT name INTO sector_name FROM travel.ticket_master_entries
      WHERE (tenant_id,company_id,id,kind)=(t,c,(entry_details->>'sectorId')::uuid,'sector') AND (active OR NOT is_active);
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  END IF;
  IF entry_details ? 'carrierId' AND NOT EXISTS (SELECT 1 FROM travel.ticket_master_entries
    WHERE (tenant_id,company_id,id,kind)=(t,c,(entry_details->>'carrierId')::uuid,'carrier') AND (active OR NOT is_active)) THEN
    RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514';
  END IF;
  IF is_active AND entry_details ? 'accountId' AND NOT EXISTS (SELECT 1 FROM accounting.accounts
    WHERE (tenant_id,company_id,id)=(t,c,(entry_details->>'accountId')::uuid) AND status='active' AND is_posting_account) THEN
    RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514';
  END IF;
  IF mode='create' THEN
    INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,sector,created_by,correlation,operation_id,fingerprint,active,details)
      VALUES(accounting.journal_uuid_v7(),t,c,entry_kind,entry_code,btrim(input->>'name'),sector_name,actor,
        correlation_id,operation,hash,is_active,entry_details)
      ON CONFLICT ON CONSTRAINT ticket_master_company_kind_code_key DO NOTHING RETURNING * INTO entry;
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_CODE_EXISTS' USING ERRCODE='23505'; END IF;
  ELSE
    UPDATE travel.ticket_master_entries SET name=btrim(input->>'name'),sector=sector_name,active=is_active,
      details=entry_details,version=entry.version+1 WHERE id=entry.id RETURNING * INTO entry;
  END IF;
  INSERT INTO travel.ticket_master_changes(id,tenant_id,company_id,entry_id,version,actor_id,operation_id,fingerprint,correlation,detail)
    VALUES(accounting.journal_uuid_v7(),t,c,entry.id,entry.version,actor,operation,hash,correlation_id,
      jsonb_build_object('before',previous,'after',jsonb_build_object('name',entry.name,'sector',entry.sector,
        'active',entry.active,'details',entry.details)));
  RETURN jsonb_build_object('id',entry.id);
END $$;

CREATE OR REPLACE FUNCTION travel.ticket_master_snapshot()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  entry travel.ticket_master_entries%ROWTYPE;
  previous jsonb;
BEGIN
  IF NEW.draft->>'kind' IS DISTINCT FROM 'sale' THEN RETURN NEW; END IF;
  IF NEW.revision>1 THEN
    SELECT draft INTO previous FROM travel.ticket_revisions WHERE
      (tenant_id,company_id,document_id,revision)=(NEW.tenant_id,NEW.company_id,NEW.document_id,NEW.revision-1);
  END IF;
  IF NEW.draft->>'routeId' IS NOT NULL THEN
    SELECT * INTO entry FROM travel.ticket_master_entries
      WHERE (tenant_id,company_id,id,kind)=(NEW.tenant_id,NEW.company_id,(NEW.draft->>'routeId')::uuid,'route');
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    IF NEW.draft->>'routeId'=previous->>'routeId' THEN
      NEW.draft := NEW.draft || jsonb_build_object('route',previous->>'route','sector',previous->>'sector');
    ELSIF entry.active THEN
      NEW.draft := NEW.draft || jsonb_build_object('route',entry.name,'sector',entry.sector);
    ELSE RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.draft->>'sourceId' IS NOT NULL THEN
    SELECT * INTO entry FROM travel.ticket_master_entries
      WHERE (tenant_id,company_id,id,kind)=(NEW.tenant_id,NEW.company_id,(NEW.draft->>'sourceId')::uuid,'source');
    IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    IF NEW.draft->>'sourceId'=previous->>'sourceId' THEN
      NEW.draft := NEW.draft || jsonb_build_object('purchaseSource',previous->>'purchaseSource');
    ELSIF entry.active THEN
      NEW.draft := NEW.draft || jsonb_build_object('purchaseSource',entry.name);
    ELSE RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
COMMIT;
