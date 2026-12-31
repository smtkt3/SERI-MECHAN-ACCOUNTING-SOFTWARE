BEGIN;
SET LOCAL lock_timeout='4s';
-- The migrator's membership RLS needs the verified, fixed profile principal as well as its actor.
DO $brief$
DECLARE
 source text:=pg_get_functiondef('reporting.local_brief()'::regprocedure);
 pattern text:=$find$PERFORM set_config('app.current_tenant_id'$find$;
BEGIN
 IF array_length(string_to_array(source,pattern),1) IS DISTINCT FROM 2 THEN
   RAISE EXCEPTION 'Unexpected local brief definition';
 END IF;
 EXECUTE replace(source,pattern,$set$PERFORM set_config('app.current_auth_user_id',actor::text,true),set_config('app.current_tenant_id'$set$);
END $brief$;
COMMIT;
