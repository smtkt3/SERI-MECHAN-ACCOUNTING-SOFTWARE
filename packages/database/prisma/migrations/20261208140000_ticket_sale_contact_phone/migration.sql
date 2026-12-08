BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '30s';

-- Keep the contact with the receipt revision and apply the existing contact permission.
DO $migration$
DECLARE
  target regprocedure;
  definition text;
  original text;
  revised text;
BEGIN
  FOR target, original, revised IN VALUES
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure,
   $old$    IF record_receipt THEN
      draft := draft || jsonb_build_object('settlementReference','');
    END IF;$old$,
   $new$    IF record_receipt THEN
      draft := draft || jsonb_build_object('settlementReference','');
    END IF;
    IF document_kind='sale' THEN
      IF draft ? 'customerPhone' THEN
        IF accounting.workflow_actor_has(t,c,actor,subject,'travel.master.read') IS NOT TRUE THEN
          RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
        END IF;
        IF jsonb_typeof(draft->'customerPhone')<>'null' AND (
            jsonb_typeof(draft->'customerPhone')<>'string'
            OR length(draft->>'customerPhone')>35
            OR draft->>'customerPhone' !~ '^\+?[0-9(). -]+$'
            OR length(regexp_replace(draft->>'customerPhone','[^0-9]','','g')) NOT BETWEEN 7 AND 15
          ) THEN
          RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514';
        END IF;
      ELSIF action_name='revise' AND w.customer_id=(draft->>'customerId')::uuid THEN
        draft := draft || coalesce((
          SELECT jsonb_build_object('customerPhone',r.draft->'customerPhone')
          FROM travel.ticket_revisions r
          WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision)
            AND r.draft ? 'customerPhone'
        ),'{}'::jsonb);
      END IF;
    END IF;$new$),
  ('travel.ticketing_read(text,text,text,uuid,jsonb)'::regprocedure,
   $old$  RETURN result;$old$,
   $new$  IF view_name='document' AND accounting.workflow_actor_has(
      platform.current_tenant_id(),platform.current_company_id(),platform.current_actor_id(),
      subject,'travel.master.read') IS NOT TRUE THEN
    result := result #- '{draft,customerPhone}';
  END IF;
  RETURN result;$new$),
  ('travel.sale_receipt_register(text,jsonb)'::regprocedure,
   $old$          regexp_replace(coalesce(p.phone,''),'[^0-9]','','g'),regexp_replace(filters->>'phone','[^0-9]','','g'))>0)$old$,
   $new$          regexp_replace(coalesce(CASE WHEN r.draft ? 'customerPhone' THEN r.draft->>'customerPhone' ELSE p.phone END,''),'[^0-9]','','g'),
          regexp_replace(filters->>'phone','[^0-9]','','g'))>0)$new$),
  ('travel.sale_receipt_register(text,jsonb)'::regprocedure,
   $old$      SELECT d AS document,r.draft,p.name,p.phone$old$,
   $new$      SELECT d AS document,r.draft,p.name,
        CASE WHEN r.draft ? 'customerPhone' THEN r.draft->>'customerPhone' ELSE p.phone END AS phone$new$)
  LOOP
    definition := pg_get_functiondef(target);
    IF strpos(definition,original)=0 OR
       strpos(substr(definition,strpos(definition,original)+length(original)),original)>0 THEN
      RAISE EXCEPTION 'Unexpected receipt contact function definition for %',target;
    END IF;
    EXECUTE replace(definition,original,revised);
  END LOOP;
END $migration$;

COMMIT;
