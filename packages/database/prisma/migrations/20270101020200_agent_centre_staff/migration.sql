-- Resolve staff from the same scoped company directory used by collection follow-ups.
-- Never widen direct access to platform.users. Keep the actor ID authoritative.
DO $patch$
DECLARE original text:=pg_get_functiondef('travel.agent_centre(text,jsonb)'::regprocedure);
 patched text;
BEGIN
 patched:=replace(original,$before$(SELECT display_name FROM platform.users WHERE id=a)$before$,
 $after$coalesce((SELECT s.name FROM business.calendar_staff(t,c,a) s WHERE s.id=a),'Staff member')$after$);
 IF patched=original THEN RAISE EXCEPTION 'Unexpected agent request contract'; END IF;
 original:=patched;
 patched:=replace(original,'FROM portion i LEFT JOIN platform.users u ON u.id=i.staff',
 'FROM portion i LEFT JOIN business.calendar_staff(t,c,a) u ON u.id=i.staff');
 IF patched=original THEN RAISE EXCEPTION 'Unexpected agent transaction contract'; END IF;
 original:=patched;
 patched:=replace(original,$before$coalesce(u.display_name,'')$before$,
 $after$coalesce(u.name,CASE WHEN i.staff IS NULL THEN '' ELSE 'Former staff' END)$after$);
 IF patched=original THEN RAISE EXCEPTION 'Unexpected agent staff label'; END IF;
 original:=patched;
 patched:=replace(original,$before$THEN pending:=r.request; END IF;$before$,
 $after$THEN pending:=r.request||jsonb_build_object('staff',coalesce((SELECT s.name FROM business.calendar_staff(t,c,a) s WHERE s.id=(r.request->>'maker')::uuid),'Former staff')); END IF;$after$);
 IF patched=original THEN RAISE EXCEPTION 'Unexpected agent review contract'; END IF;
 EXECUTE patched;
END $patch$;
