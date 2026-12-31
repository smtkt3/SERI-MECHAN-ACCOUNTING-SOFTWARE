-- Include reservations so the console can distinguish legacy plans that counted the owner.
DO $$
DECLARE body text:=pg_get_functiondef('platform.subscriber_capacity(uuid,uuid,boolean)'::regprocedure);
BEGIN
 body:=replace(body,'staff bigint; branches_used','staff bigint; held_staff bigint; branches_used');
 body:=replace(body,'SELECT m.active+m.reserved INTO staff FROM platform.staff_meter(t,c) m;',
    'SELECT m.active+m.reserved,m.reserved INTO staff,held_staff FROM platform.staff_meter(t,c) m;');
 body:=replace(body,'''staff'',staff,''branches''','''staff'',staff,''reservedSeats'',held_staff,''branches''');
 IF strpos(body,'held_staff bigint;')=0 OR strpos(body,'INTO staff,held_staff')=0 OR strpos(body,'''reservedSeats''')=0 THEN
   RAISE EXCEPTION 'Staff capacity schema changed';
 END IF;
 EXECUTE body;
END $$;
