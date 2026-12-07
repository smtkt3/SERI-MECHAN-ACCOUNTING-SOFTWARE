BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE TABLE travel.party_profiles (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  party_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  event_id uuid NOT NULL REFERENCES audit.ticketing_events(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  sealed text NOT NULL CHECK (length(sealed) BETWEEN 30 AND 16000),
  CONSTRAINT party_profile_scope UNIQUE (tenant_id,company_id,party_id),
  CONSTRAINT party_profile_party FOREIGN KEY (tenant_id,company_id,party_id)
    REFERENCES travel.ticket_parties(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
ALTER TABLE travel.party_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.party_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY party_profile_scope ON travel.party_profiles TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id))
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
REVOKE ALL ON travel.party_profiles FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.party_profile(subject text,aal text,party uuid,operation uuid,expected integer,envelope text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  prior travel.party_profiles%ROWTYPE;
  event uuid;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL
     OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF aal IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM travel.ticket_parties WHERE (tenant_id,company_id,id)=(t,c,party)
    AND kind IN ('agent','direct')) THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;

  SELECT * INTO prior FROM travel.party_profiles WHERE (tenant_id,company_id,party_id)=(t,c,party);
  IF operation IS NULL THEN
    RETURN jsonb_build_object('version',coalesce(prior.version,0),'sealed',prior.sealed);
  END IF;
  IF current_setting('transaction_isolation')<>'read committed' OR envelope IS NULL THEN
    RAISE EXCEPTION 'TICKET_MASTER_INVALID' USING ERRCODE='23514';
  END IF;
  -- The canonical party command takes the company lock and writes its audited operation first.
  SELECT e.id INTO event FROM audit.ticketing_events e WHERE (e.tenant_id,e.company_id,e.party_id)=(t,c,party)
    AND e.action IN ('party-create','party-edit') ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM audit.ticketing_events e WHERE e.id=event
    AND (e.actor_id,e.operation_id)=(actor,operation)) OR prior.event_id=event THEN
    RETURN jsonb_build_object('version',coalesce(prior.version,0));
  END IF;
  IF coalesce(prior.version,0) IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'MASTER_ENTRY_CHANGED' USING ERRCODE='40001';
  END IF;
  INSERT INTO travel.party_profiles AS p (id,tenant_id,company_id,party_id,version,event_id,sealed)
    VALUES(accounting.journal_uuid_v7(),t,c,party,1,event,envelope)
    ON CONFLICT ON CONSTRAINT party_profile_scope DO UPDATE
    SET version=p.version+1,event_id=excluded.event_id,sealed=excluded.sealed
    RETURNING * INTO prior;
  RETURN jsonb_build_object('version',prior.version);
END $$;
REVOKE ALL ON FUNCTION travel.party_profile(text,text,uuid,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.party_profile(text,text,uuid,uuid,integer,text) TO erp_app_runtime;
COMMIT;
