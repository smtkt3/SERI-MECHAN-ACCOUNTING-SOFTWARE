-- Reject forbidden receipt economics before offering a review. The final
-- receipt_edit_guard remains authoritative and still records posted losses.
BEGIN;
SET LOCAL lock_timeout='4s';
DO $upgrade$
DECLARE
  src text := replace(pg_get_functiondef('travel.receipt_control(text,text,text,jsonb,text)'::regprocedure),chr(13),'');
  marker text := $anchor$ IF action_name='preview' THEN RETURN jsonb_build_object('id',w.id,'status','preview','effect',effect); END IF;$anchor$;
BEGIN
  IF array_length(string_to_array(src,marker),1) IS DISTINCT FROM 2
     OR strpos(src,'travel.check_receipt_policy(')>0
  THEN RAISE EXCEPTION 'Unexpected receipt control definition'; END IF;
  EXECUTE replace(src,marker,$body$ -- This is the original maker on preview, submission and final execution.
 PERFORM travel.check_receipt_policy(t,c,actor,nxt,prev);
$body$||marker);
END $upgrade$;
COMMIT;
