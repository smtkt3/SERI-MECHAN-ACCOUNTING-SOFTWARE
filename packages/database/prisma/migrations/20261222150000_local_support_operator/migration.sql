BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

-- ADR-056. Neither the login nor its EXECUTE grant is created by migrations.
-- session_user is the authenticated database login, never an app-supplied setting.
CREATE POLICY desk_cases_read ON business.support_cases FOR SELECT TO erp_migrator
 USING (session_user='erp_local_support');
CREATE POLICY desk_cases_update ON business.support_cases FOR UPDATE TO erp_migrator
 USING (session_user='erp_local_support') WITH CHECK (session_user='erp_local_support');

CREATE FUNCTION business.local_support(operator_id uuid,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 op text:=cmd->>'mode'; rid uuid:=(cmd->>'requestId')::uuid;
 ticket uuid:=(cmd->>'ticket')::uuid; item business.support_cases%ROWTYPE;
 target text:=cmd->>'status'; msg text:=btrim(cmd->>'body');
 event jsonb; old jsonb; result jsonb;
BEGIN
 IF session_user<>'erp_local_support' OR operator_id IS NULL OR op IS NULL
   OR op NOT IN ('list','reply','note','status') THEN RETURN NULL; END IF;
 IF op<>'list' THEN
   IF ticket IS NULL OR rid IS NULL THEN RETURN NULL; END IF;
   IF op='status' THEN
     IF target IS NULL OR target NOT IN ('Open','In progress','Waiting for staff','Resolved','Closed') THEN RETURN NULL; END IF;
     msg:='Status changed to '||target;
   ELSIF coalesce(length(msg),0) NOT BETWEEN 1 AND 2000 THEN RETURN NULL;
   END IF;
   SELECT * INTO item FROM business.support_cases s WHERE s.id=ticket FOR UPDATE;
   IF NOT FOUND THEN RETURN NULL; END IF;
   event:=jsonb_build_object('from','Support','actor',operator_id,'rid',rid,'mode',op,'body',msg);
   SELECT p INTO old FROM jsonb_array_elements(item.history||item.internal_notes) p WHERE p->>'rid'=rid::text LIMIT 1;
   IF FOUND THEN
     IF NOT (old @> event) THEN RETURN 'false'::jsonb; END IF;
   ELSIF op='note' THEN
     IF jsonb_array_length(item.internal_notes)>=200 THEN RETURN 'false'::jsonb; END IF;
     UPDATE business.support_cases SET internal_notes=internal_notes||jsonb_build_array(event||jsonb_build_object('at',clock_timestamp()))
       WHERE id=ticket;
   ELSE
     IF (item.status IN ('Closed','Resolved') AND op='reply') OR jsonb_array_length(item.history)>=200
        THEN RETURN 'false'::jsonb; END IF;
     UPDATE business.support_cases
       SET status=CASE WHEN op='reply' THEN 'Waiting for staff' ELSE target END,
       updated_at=clock_timestamp(),history=history||jsonb_build_array(event||jsonb_build_object('at',clock_timestamp()))
       WHERE id=ticket;
   END IF;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'id',v.id,'code','SUP-'||to_char(v.created_at,'YYYY')||'-'||lpad(v.serial_no::text,greatest(6,length(v.serial_no::text)),'0'),
  'title',v.title,'status',v.status,'priority',v.priority,'updatedAt',v.updated_at,
  'posts',(SELECT jsonb_agg(jsonb_build_object('from',e->>'from','at',e->>'at','body',e->>'body') ORDER BY idx)
    FROM jsonb_array_elements(v.history) WITH ORDINALITY p(e,idx)),
  'notes',(SELECT coalesce(jsonb_agg(jsonb_build_object('at',e->>'at','body',e->>'body') ORDER BY idx),'[]')
    FROM jsonb_array_elements(v.internal_notes) WITH ORDINALITY p(e,idx))
  ) ORDER BY v.updated_at DESC),'[]') INTO result
 FROM (SELECT * FROM business.support_cases ORDER BY updated_at DESC,id LIMIT 50) v;
 RETURN jsonb_build_object('connected',true,'cases',result);
END $$;
REVOKE ALL ON FUNCTION business.local_support(uuid,jsonb) FROM PUBLIC,erp_app_runtime;
COMMIT;
