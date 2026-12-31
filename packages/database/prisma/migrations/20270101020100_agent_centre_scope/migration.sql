-- Match business.control_access. Establish the transaction-local company read
-- context before resolving staff permissions, including on a fresh connection.
DO $patch$
DECLARE original text:=pg_get_functiondef('travel.agent_centre(text,jsonb)'::regprocedure);
 patched text;
BEGIN
 patched:=replace(original,$before$OR platform.operating_branch() IS NOT NULL
 OR NOT coalesce(accounting.workflow_actor_has$before$,
 $after$OR platform.operating_branch() IS NOT NULL
 THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF NOT coalesce(accounting.workflow_actor_has$after$);
 IF patched=original THEN RAISE EXCEPTION 'Unexpected agent scope checks'; END IF;
 original:=patched;
 patched:=replace(original,$before$PERFORM set_config('app.journal_gateway','on',true);
 SELECT timezone,$before$,$after$SELECT timezone,$after$);
 IF patched=original THEN RAISE EXCEPTION 'Unexpected agent membership checks'; END IF;
 EXECUTE patched;
END $patch$;
