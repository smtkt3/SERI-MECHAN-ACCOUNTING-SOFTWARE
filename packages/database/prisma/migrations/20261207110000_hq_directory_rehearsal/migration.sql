BEGIN;

-- ADR-028. Installation alone does not start the rehearsal. An owner activates it once.
CREATE TABLE config.hq_directory_rehearsal (
  tenant_id uuid NOT NULL,
  company_id uuid PRIMARY KEY,
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX one_directory_rehearsal ON config.hq_directory_rehearsal ((true));
REVOKE ALL ON config.hq_directory_rehearsal FROM PUBLIC,erp_app_runtime;
ALTER TABLE config.hq_directory_rehearsal ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.hq_directory_rehearsal FORCE ROW LEVEL SECURITY;
CREATE POLICY rehearsal_company ON config.hq_directory_rehearsal TO erp_migrator
  USING (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id())
  WITH CHECK (platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id());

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
  routine boolean := mode IN ('routine-status','routine-save','routine-operation');
  deadline timestamptz;
  party_event audit.ticketing_events%ROWTYPE;
  party_id_saved uuid;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF mode IS NULL OR mode NOT IN ('create','list','operation','edit','sector-check','routine-status','routine-save','routine-operation')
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
  IF routine THEN
    SELECT activated_at + interval '168 hours' INTO deadline FROM config.hq_directory_rehearsal
      WHERE (tenant_id,company_id)=(t,c) AND activated_at<=clock_timestamp();
    IF mode='routine-status' THEN
      RETURN jsonb_build_object('expiresAt',CASE WHEN deadline>clock_timestamp() THEN deadline END);
    END IF;
    IF aal NOT IN ('aal1','aal2') OR aal IS NULL OR
      deadline IS NULL OR (mode='routine-save' AND deadline<=clock_timestamp()) THEN
      RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
    END IF;
  ELSIF aal IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF operation IS NULL OR current_setting('transaction_isolation')<>'read committed'
    OR coalesce(length(btrim(correlation_id)),0) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514';
  END IF;
  PERFORM accounting.lock_journal_company(t,c,mode NOT IN ('operation','routine-operation'));
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF routine THEN
    IF mode='routine-save' AND deadline<=clock_timestamp() THEN
      RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
    END IF;
    SELECT * INTO party_event FROM audit.ticketing_events WHERE
      (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,operation);
    IF mode='routine-operation' AND party_event.party_id IS NOT NULL THEN
      RETURN jsonb_build_object('outcome','committed','id',party_event.party_id);
    END IF;
    IF mode='routine-operation' THEN
      mode := 'operation';
    ELSE
      IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR
        (input - ARRAY['operationId','id','expectedVersion','kind','code','name','details','sector','phone'])<>'{}'::jsonb THEN
        RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514';
      END IF;
      IF entry_kind IN ('agent','direct') THEN
        IF (input - ARRAY['operationId','id','kind','code','name','phone'])<>'{}'::jsonb
          OR coalesce(entry_code,'') !~ '^[A-Z0-9][A-Z0-9._-]{0,39}$'
          OR coalesce(length(btrim(input->>'name')),0) NOT BETWEEN 1 AND 140
          OR length(input->>'phone')>35 THEN RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514'; END IF;
        hash := encode(sha256(convert_to('routine-party:'||(input-'operationId')::text,'UTF8')),'hex');
        IF party_event.id IS NOT NULL THEN
          IF party_event.fingerprint IS DISTINCT FROM hash THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
          RETURN jsonb_build_object('id',party_event.party_id);
        END IF;
        IF EXISTS (SELECT 1 FROM travel.ticket_master_changes WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,operation)) THEN
          RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505';
        END IF;
        IF input ? 'id' THEN
          UPDATE travel.ticket_parties SET name=btrim(input->>'name'),code=entry_code,phone=input->>'phone'
            WHERE (tenant_id,company_id,id,kind)=(t,c,(input->>'id')::uuid,entry_kind) AND active RETURNING id INTO party_id_saved;
          IF party_id_saved IS NULL THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
        ELSE
          -- No credit can be authorised through a password-only directory creation.
          INSERT INTO travel.ticket_parties(id,tenant_id,company_id,kind,code,name,terms_days,credit_limit,phone)
            VALUES(accounting.journal_uuid_v7(),t,c,entry_kind,entry_code,btrim(input->>'name'),0,0,input->>'phone') RETURNING id INTO party_id_saved;
        END IF;
        PERFORM travel.ticket_bump(t,c);
        INSERT INTO audit.ticketing_events(id,tenant_id,company_id,party_id,actor_id,action,correlation,operation_id,fingerprint)
          VALUES(accounting.journal_uuid_v7(),t,c,party_id_saved,actor,CASE WHEN input ? 'id' THEN 'party-edit' ELSE 'party-create' END,correlation_id,operation,hash);
        RETURN jsonb_build_object('id',party_id_saved);
      END IF;
      IF party_event.id IS NOT NULL THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
      IF jsonb_typeof(entry_details) IS DISTINCT FROM 'object' OR
        (entry_details - ARRAY['fullName','phone','email','fax','website','address','sectorId','carrierId','flightType'])<>'{}'::jsonb OR
        input ? 'phone' OR (input ? 'id')<>(input ? 'expectedVersion') THEN
        RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514';
      END IF;
      mode := CASE WHEN input ? 'id' THEN 'edit' ELSE 'create' END;
    END IF;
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
  IF routine AND mode='edit' THEN
    is_active := entry.active;
    entry_details := entry_details || (entry.details - ARRAY['fullName','phone','email','fax','website','address','sectorId','carrierId','flightType']);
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

COMMIT;
