-- ADR-058. No login or access grant is installed by the migration.
BEGIN;
CREATE TABLE business.seri_history (
 id uuid PRIMARY KEY,
 portal text NOT NULL CHECK(portal IN ('MY','BD','ADMIN')),
 namespace text NOT NULL CHECK(namespace ~ '^[a-f0-9]{64}$'),
 chat uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 payload text CHECK(octet_length(payload) BETWEEN 40 AND 2000000),
 UNIQUE(portal,namespace,chat)
);
ALTER TABLE business.seri_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.seri_history FORCE ROW LEVEL SECURITY;
REVOKE ALL ON business.seri_history FROM PUBLIC,erp_app_runtime;
CREATE POLICY seri_history_partition ON business.seri_history FOR ALL TO erp_migrator
USING (session_user::text='erp_history_'||lower(portal) AND namespace=current_setting('app.seri_namespace',true))
WITH CHECK (session_user::text='erp_history_'||lower(portal) AND namespace=current_setting('app.seri_namespace',true));

CREATE FUNCTION business.local_history(ns text, op text, target uuid, expected integer, sealed text, rowid uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 site text:=CASE session_user WHEN 'erp_history_my' THEN 'MY' WHEN 'erp_history_bd' THEN 'BD' WHEN 'erp_history_admin' THEN 'ADMIN' END;
 result jsonb;
BEGIN
 IF site IS NULL OR ns IS NULL OR ns !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'History unavailable'; END IF;
 PERFORM set_config('app.seri_namespace',ns,true);
 IF op IN ('list','read') THEN
  SELECT coalesce(jsonb_agg(row_to_json(r) ORDER BY r.chat),'[]'::jsonb) INTO result
   FROM (SELECT chat,revision,payload FROM business.seri_history
    WHERE namespace=ns AND portal=site AND payload IS NOT NULL AND
    (CASE WHEN op='read' THEN chat=target ELSE target IS NULL OR chat>target END)
    ORDER BY chat LIMIT 16) r;
  RETURN result;
 END IF;
 IF op IS NULL OR op NOT IN ('write','erase') OR expected IS NULL OR target IS NULL
    OR expected<0 OR (op='write')<>(sealed IS NOT NULL) THEN RAISE EXCEPTION 'Invalid operation'; END IF;
 IF expected=0 AND op='write' THEN
   INSERT INTO business.seri_history(id,portal,namespace,chat,revision,payload)
    VALUES(rowid,site,ns,target,1,sealed) ON CONFLICT DO NOTHING;
 ELSE
   UPDATE business.seri_history SET revision=expected+1,payload=sealed
    WHERE portal=site AND namespace=ns AND chat=target AND revision=expected AND payload IS NOT NULL;
 END IF;
 RETURN to_jsonb(FOUND);
END $$;
REVOKE ALL ON FUNCTION business.local_history(text,text,uuid,integer,text,uuid) FROM PUBLIC,erp_app_runtime;
COMMIT;
