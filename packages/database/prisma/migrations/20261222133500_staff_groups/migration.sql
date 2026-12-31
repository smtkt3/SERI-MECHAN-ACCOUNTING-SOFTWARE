BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

-- A group has a fixed audience. A change of audience needs a new group, so
-- a new participant never inherits another conversation's private history.
CREATE TABLE business.staff_rooms (
 id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,branch_id uuid,
 creator uuid NOT NULL,client_id uuid NOT NULL,name varchar(64) NOT NULL,
 members uuid[] NOT NULL CHECK (cardinality(members) BETWEEN 2 AND 100 AND creator=ANY(members)),
 announcement boolean NOT NULL,
 receipts jsonb NOT NULL DEFAULT '{}',
 UNIQUE(tenant_id,company_id,id), UNIQUE(tenant_id,company_id,creator,client_id),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,creator) REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,branch_id) REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT
);
ALTER TABLE business.staff_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.staff_rooms FORCE ROW LEVEL SECURITY;
REVOKE ALL ON business.staff_rooms FROM PUBLIC,erp_app_runtime;
CREATE POLICY room_member ON business.staff_rooms FOR ALL TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id()=ANY(members))
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id()=ANY(members));

ALTER TABLE business.staff_messages
 ALTER COLUMN recipient_id DROP NOT NULL,
 ADD COLUMN room_id uuid,
 ADD COLUMN reply_to bigint,
 ADD COLUMN media jsonb CHECK (octet_length(media::text)<=420000),
 ADD COLUMN reactions jsonb NOT NULL DEFAULT '{}',
 ADD CONSTRAINT staff_destination CHECK ((recipient_id IS NULL)<>(room_id IS NULL)),
 ADD FOREIGN KEY(tenant_id,company_id,room_id) REFERENCES business.staff_rooms(tenant_id,company_id,id) ON DELETE RESTRICT;
CREATE INDEX staff_room_feed ON business.staff_messages(tenant_id,company_id,room_id,sequence DESC);
CREATE POLICY room_participants ON business.staff_messages FOR SELECT TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id) AND EXISTS(SELECT FROM business.staff_rooms r WHERE r.id=room_id));
CREATE POLICY message_reactions ON business.staff_messages FOR UPDATE TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id) AND (sender_id=platform.current_actor_id()
 OR EXISTS(SELECT FROM business.staff_rooms r WHERE r.id=room_id)));

CREATE OR REPLACE FUNCTION business.staff_chat(subject text,args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 t uuid:=platform.current_tenant_id();
 c uuid:=platform.current_company_id();
 actor uuid:=platform.current_actor_id();
 view_id uuid:=platform.operating_branch();
 peer uuid:=(args#>>'{target,peer}')::uuid;
 room uuid:=(args#>>'{target,branchId}')::uuid;
 ack bigint:=(args->>'seen')::bigint;
 boundary bigint:=(args->>'before')::bigint;
 sending boolean:=args->>'action'='send';
 typing boolean:=coalesce((args->>'typing')::boolean,false);
 prev_tenant text:=current_setting('app.internal_privileged_tenant_id',true);
 prev_directory text:=current_setting('app.staff_directory',true);
 directory jsonb;
 contacts jsonb;
 messages jsonb:='[]';
 more boolean:=false;
 mine jsonb;
 permitted boolean;
 old_gateway text:=current_setting('app.journal_gateway',true);
 grp business.staff_rooms%ROWTYPE;
 parent business.staff_messages%ROWTYPE;
 selected_seq bigint:=coalesce(args->>'sequence',args->>'reply')::bigint;
 audience uuid[];
 allowed_rooms uuid[];
 can_announce boolean:=false;
 previous business.staff_messages%ROWTYPE;
BEGIN
 IF platform.current_scope_level() IS DISTINCT FROM 'company' OR t IS NULL OR c IS NULL OR actor IS NULL
   OR args->>'channel' IS DISTINCT FROM 'staff' OR coalesce(args->>'action','') NOT IN ('sync','send','room','react','download')
   OR (sending AND (peer IS NULL OR args->>'clientId' IS NULL OR length(btrim(coalesce(args->>'text',''))) NOT BETWEEN 1 AND 2000))
   OR (peer IS NULL AND (typing OR ack IS NOT NULL OR boundary IS NOT NULL))
   OR view_id='00000000-0000-0000-0000-000000000000'::uuid THEN RETURN NULL; END IF;

 -- The existing company permission resolver reads the active company through
 -- its gateway policy. Restore the caller's setting before any chat operations.
 PERFORM set_config('app.journal_gateway','on',true);
 permitted:=accounting.workflow_actor_has(t,c,actor,subject,'platform.company.read');
 IF args->>'action'='room' OR sending THEN
   can_announce:=accounting.workflow_actor_has(t,c,actor,subject,'identity.role.assign') IS TRUE;
 END IF;
 PERFORM set_config('app.journal_gateway',coalesce(old_gateway,''),true);
 IF permitted IS NOT TRUE THEN RETURN NULL; END IF;

 -- Resolve staff and allowed conversation branches on every exchange. No
 -- assignment history means company-wide. Inactive assignments grant nothing.
 PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
 PERFORM set_config('app.staff_directory','on',true);
 WITH members AS MATERIALIZED (
   SELECT cm.user_id uid,ac.policy,
     business.exception_staff(t,c,cm.user_id,ARRAY['platform.company.read']) display_name,
     CASE WHEN count(bm.branch_id)=0 THEN NULL
       ELSE coalesce(array_agg(b.id) FILTER (WHERE b.id IS NOT NULL),'{}'::uuid[]) END branches
   FROM platform.company_memberships cm
   LEFT JOIN LATERAL (
     SELECT ar.policy FROM platform.company_access_revisions ar
     WHERE (ar.tenant_id,ar.company_id,ar.user_id)=(t,c,cm.user_id) ORDER BY version DESC LIMIT 1
   ) ac ON true
   LEFT JOIN platform.branch_memberships bm ON (bm.tenant_id,bm.company_id,bm.user_id)=(t,c,cm.user_id)
   LEFT JOIN platform.branches b ON (b.tenant_id,b.company_id,b.id)=(t,c,bm.branch_id)
     AND bm.status='active' AND b.status='active'
   WHERE (cm.tenant_id,cm.company_id,cm.status)=(t,c,'active')
     AND NOT EXISTS(SELECT 1 FROM platform.role_assignments ra JOIN platform.roles r ON r.id=ra.role_id
       WHERE ra.tenant_id=t AND ra.user_id=cm.user_id AND ra.status='active' AND r.code='external_auditor'
       AND (ra.scope_level='tenant' OR ra.company_id=c))
     AND (ac.policy IS NULL OR (ac.policy->'sections'->'/chat' ? 'view'
       AND coalesce((ac.policy->>'expiresAt')::timestamptz,'infinity')>now()))
   GROUP BY cm.user_id,ac.policy
 ), eligible AS (
   SELECT m.*,slot.bid FROM members m CROSS JOIN LATERAL (
     SELECT view_id bid WHERE view_id IS NOT NULL AND (m.branches IS NULL OR view_id=ANY(m.branches))
     UNION ALL SELECT unnest(coalesce(m.branches,ARRAY[NULL::uuid])) WHERE view_id IS NULL
     UNION ALL SELECT DISTINCT h.branch_id FROM business.staff_messages h
       JOIN platform.branches active ON (active.tenant_id,active.company_id,active.id)=(t,c,h.branch_id)
       WHERE view_id IS NULL AND m.branches IS NULL AND active.status='active'
         AND (h.tenant_id,h.company_id)=(t,c) AND (h.sender_id,h.recipient_id) IN ((actor,m.uid),(m.uid,actor))
   ) slot WHERE m.display_name IS NOT NULL
 )
 SELECT jsonb_agg(jsonb_build_object('peer',e.uid,'name',e.display_name,'branchId',e.bid,
   'branchName',b.code,'canManage',e.policy IS NULL OR e.policy->'sections'->'/chat' ? 'edit','canSend',e.policy IS NULL OR e.policy->'sections'->'/chat' ? 'create'))
 INTO directory FROM eligible e LEFT JOIN platform.branches b ON (b.tenant_id,b.company_id,b.id)=(t,c,e.bid)
 WHERE e.policy->'branchIds' IS NULL OR e.policy->'branchIds' ? e.bid::text;
 PERFORM set_config('app.staff_directory',coalesce(prev_directory,''),true);
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prev_tenant,''),true);

 SELECT entry INTO mine FROM jsonb_array_elements(directory) entry WHERE entry->>'peer'=actor::text LIMIT 1;
 IF mine IS NULL OR ((sending OR typing OR args->>'action' IN ('room','react')) AND (mine->>'canSend') IS DISTINCT FROM 'true')
 THEN RETURN NULL; END IF;

 IF args->>'action'='room' THEN
   room:=(args->>'branchId')::uuid;
   IF NOT (mine->>'canManage')::boolean OR (args->>'announcement'='true' AND NOT can_announce)
    OR (view_id IS NOT NULL AND room IS DISTINCT FROM view_id)
    OR (room IS NOT NULL AND NOT EXISTS (SELECT FROM jsonb_array_elements(directory) d WHERE d->>'branchId'=room::text))
    THEN RETURN NULL; END IF;
   SELECT array_agg(DISTINCT m ORDER BY m) INTO audience FROM (
     SELECT actor m UNION ALL SELECT jsonb_array_elements_text(args->'members')::uuid
   ) v;
   IF cardinality(audience) NOT BETWEEN 2 AND 100 OR EXISTS(
     SELECT FROM unnest(audience) member_id WHERE NOT EXISTS(
       SELECT FROM jsonb_array_elements(directory) d WHERE d->>'peer'=member_id::text
        AND (d->>'branchId' IS NULL OR (d->>'branchId')::uuid=room))
   ) THEN RETURN NULL; END IF;
   INSERT INTO business.staff_rooms(tenant_id,company_id,branch_id,creator,client_id,name,members,announcement)
   VALUES(t,c,room,actor,(args->>'clientId')::uuid,args->>'name',audience,(args->>'announcement')::boolean)
   ON CONFLICT(tenant_id,company_id,creator,client_id) DO NOTHING;
   IF NOT FOUND AND NOT EXISTS (SELECT FROM business.staff_rooms r WHERE (r.tenant_id,r.company_id,r.creator,r.client_id)=(t,c,actor,(args->>'clientId')::uuid)
     AND r.members=audience AND r.name=args->>'name' AND r.announcement=(args->>'announcement')::boolean AND r.branch_id IS NOT DISTINCT FROM room)
   THEN RETURN 'false'::jsonb; END IF;
 END IF;

 -- Only load rooms that still fit the actor's current branch assignment.
 SELECT coalesce(array_agg(r.id),'{}') INTO allowed_rooms FROM business.staff_rooms r
 WHERE (r.tenant_id,r.company_id)=(t,c) AND actor=ANY(r.members)
  AND (view_id IS NULL OR r.branch_id=view_id)
  AND EXISTS(SELECT FROM jsonb_array_elements(directory) d WHERE d->>'peer'=actor::text AND
    (d->>'branchId' IS NULL OR (d->>'branchId')::uuid=r.branch_id))
  AND (r.branch_id IS NULL OR EXISTS(SELECT FROM platform.branches b WHERE (b.tenant_id,b.company_id,b.id,b.status)=(t,c,r.branch_id,'active')));
 IF peer=ANY(allowed_rooms) THEN
   SELECT * INTO grp FROM business.staff_rooms r WHERE r.id=peer AND r.branch_id IS NOT DISTINCT FROM room;
   IF NOT FOUND OR (sending AND grp.announcement AND (actor<>grp.creator OR NOT can_announce)) THEN RETURN NULL; END IF;
   typing:=false;
 ELSIF peer IS NOT NULL AND (peer=actor OR NOT directory @> jsonb_build_array(jsonb_build_object('peer',peer,'branchId',room))) THEN
   RETURN NULL;
 END IF;

 IF selected_seq IS NOT NULL THEN
   SELECT * INTO parent FROM business.staff_messages m
    WHERE (m.tenant_id,m.company_id,m.sequence)=(t,c,selected_seq)
    AND m.branch_id IS NOT DISTINCT FROM room
    AND (m.room_id=grp.id OR (grp.id IS NULL AND (m.sender_id,m.recipient_id) IN ((peer,actor),(actor,peer))));
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF args->>'action'='react' THEN
     UPDATE business.staff_messages SET reactions=CASE WHEN args->>'emoji' IS NULL THEN reactions-actor::text
      ELSE reactions||jsonb_build_object(actor::text,args->>'emoji') END WHERE id=parent.id;
   ELSIF args->>'action'='download' THEN
     IF parent.media IS NULL THEN RETURN NULL; END IF;
     RETURN jsonb_build_object('channel','staff','contacts','[]'::jsonb,'messages','[]'::jsonb,'more',false,'file',parent.media);
   END IF;
 END IF;

 -- Serialize each pair's sends. A client nonce belongs to exactly one
 -- payload, so a lost HTTP response can be retried without double delivery.
 IF sending THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(c::text||coalesce(grp.id::text,least(actor,peer)::text||greatest(actor,peer)::text),0));
   INSERT INTO business.staff_messages(tenant_id,company_id,branch_id,sender_id,recipient_id,client_id,body,room_id,reply_to,media)
   VALUES(t,c,room,actor,CASE WHEN grp.id IS NULL THEN peer END,(args->>'clientId')::uuid,args->>'text',grp.id,selected_seq,args->'file')
   ON CONFLICT (tenant_id,company_id,sender_id,client_id) DO NOTHING;
   IF NOT FOUND THEN
     SELECT * INTO previous FROM business.staff_messages m
       WHERE (m.tenant_id,m.company_id,m.sender_id,m.client_id)=(t,c,actor,(args->>'clientId')::uuid);
     IF NOT FOUND OR coalesce(previous.recipient_id,previous.room_id)<>peer OR previous.reply_to IS DISTINCT FROM selected_seq OR previous.media IS DISTINCT FROM args->'file' OR previous.branch_id IS DISTINCT FROM room OR previous.body<>args->>'text' THEN
       RETURN 'false'::jsonb;
     END IF;
   END IF;
 ELSIF ack IS NOT NULL AND boundary IS NULL AND grp.id IS NOT NULL THEN
   UPDATE business.staff_rooms r SET receipts=r.receipts||jsonb_build_object(actor::text,ack::text)
    WHERE r.id=grp.id AND coalesce((r.receipts->>actor::text)::bigint,0)<ack
      AND EXISTS (SELECT FROM business.staff_messages m WHERE m.sequence=ack AND m.room_id=grp.id);
 ELSIF ack IS NOT NULL AND boundary IS NULL THEN
   UPDATE business.staff_messages m SET read_at=clock_timestamp()
     WHERE (m.tenant_id,m.company_id,m.sender_id,m.recipient_id)=(t,c,peer,actor)
       AND m.branch_id IS NOT DISTINCT FROM room AND m.sequence<=ack AND m.read_at IS NULL
       AND EXISTS (SELECT 1 FROM business.staff_messages s
         WHERE (s.tenant_id,s.company_id,s.sequence)=(t,c,ack)
         AND s.branch_id IS NOT DISTINCT FROM room
         AND (s.sender_id,s.recipient_id) IN ((actor,peer),(peer,actor)));
 END IF;

 INSERT INTO business.staff_presence AS pr (tenant_id,company_id,user_id,active_at,typing_to,typing_branch,typing_until)
 VALUES(t,c,actor,now(),CASE WHEN typing THEN peer END,CASE WHEN typing THEN room END,CASE WHEN typing THEN now()+interval '5 seconds' END)
 ON CONFLICT (tenant_id,company_id,user_id) DO UPDATE SET active_at=now(),typing_to=excluded.typing_to,
   typing_branch=excluded.typing_branch,typing_until=excluded.typing_until
 WHERE pr.active_at<now()-interval '15 seconds' OR typing OR (pr.typing_to=peer AND NOT typing);

 SELECT coalesce(jsonb_agg((entry-'canSend'-'canManage')||jsonb_build_object(
    'online',coalesce(pr.active_at>now()-interval '50 seconds',false),
    'typing',coalesce(pr.typing_to=actor AND pr.typing_branch IS NOT DISTINCT FROM d.bid AND pr.typing_until>now(),false),
    'last',greatest(incoming.sequence,outgoing.sequence)::text,'unread',unread.n)
    ORDER BY greatest(incoming.sequence,outgoing.sequence) DESC NULLS LAST,lower(entry->>'name'),entry->>'branchName',d.uid),'[]')
 INTO contacts FROM jsonb_array_elements(directory) entry
 CROSS JOIN LATERAL (SELECT (entry->>'peer')::uuid uid,(entry->>'branchId')::uuid bid) d
 LEFT JOIN business.staff_presence pr ON (pr.tenant_id,pr.company_id,pr.user_id)=(t,c,d.uid)
 LEFT JOIN LATERAL (SELECT sequence FROM business.staff_messages s WHERE
   (s.tenant_id,s.company_id,s.sender_id,s.recipient_id)=(t,c,d.uid,actor)
   AND s.branch_id IS NOT DISTINCT FROM d.bid ORDER BY sequence DESC LIMIT 1) incoming ON true
 LEFT JOIN LATERAL (SELECT sequence FROM business.staff_messages s WHERE
   (s.tenant_id,s.company_id,s.sender_id,s.recipient_id)=(t,c,actor,d.uid)
   AND s.branch_id IS NOT DISTINCT FROM d.bid ORDER BY sequence DESC LIMIT 1) outgoing ON true
 CROSS JOIN LATERAL (SELECT count(*) n FROM business.staff_messages s WHERE
   (s.tenant_id,s.company_id,s.sender_id,s.recipient_id)=(t,c,d.uid,actor)
   AND s.branch_id IS NOT DISTINCT FROM d.bid AND read_at IS NULL) unread
 WHERE d.uid<>actor;

 SELECT contacts||coalesce(jsonb_agg(jsonb_build_object(
     'peer',r.id,'name',r.name,'branchId',r.branch_id,'branchName',b.code,
     'group',jsonb_build_object('owner',r.creator=actor,'announcement',r.announcement,'members',names.list),
     'typing',false,'online',false,'unread',u.n,'last',recent.sequence::text)
     ORDER BY recent.sequence DESC NULLS LAST,lower(r.name),r.id),'[]') INTO contacts
 FROM business.staff_rooms r
 LEFT JOIN platform.branches b ON b.id=r.branch_id AND (b.tenant_id,b.company_id)=(t,c)
 CROSS JOIN LATERAL (SELECT coalesce(jsonb_agg(DISTINCT d->>'name'),'[]') list FROM jsonb_array_elements(directory) d
   WHERE (d->>'peer')::uuid=ANY(r.members) AND (d->>'branchId' IS NULL OR (d->>'branchId')::uuid=r.branch_id)) names
 LEFT JOIN LATERAL (SELECT m.sequence FROM business.staff_messages m
   WHERE (m.tenant_id,m.company_id,m.room_id)=(t,c,r.id) ORDER BY m.sequence DESC LIMIT 1) recent ON true
 CROSS JOIN LATERAL (SELECT count(*) n FROM business.staff_messages m
   WHERE (m.tenant_id,m.company_id,m.room_id)=(t,c,r.id) AND m.sender_id<>actor AND m.sequence>coalesce((r.receipts->>actor::text)::bigint,0)) u
 WHERE r.id=ANY(allowed_rooms);
 IF peer IS NOT NULL THEN
   WITH page AS (SELECT m.* FROM business.staff_messages m
      WHERE (m.tenant_id,m.company_id)=(t,c) AND m.branch_id IS NOT DISTINCT FROM room
       AND (m.room_id=grp.id OR (grp.id IS NULL AND (m.sender_id,m.recipient_id) IN ((peer,actor),(actor,peer))))
       AND (boundary IS NULL OR m.sequence<boundary)
      ORDER BY m.sequence DESC LIMIT 51),
    visible AS (SELECT * FROM page ORDER BY sequence DESC LIMIT 50)
   SELECT coalesce(jsonb_agg(jsonb_build_object('sequence',sequence::text,'text',body,'sentAt',sent_at,
     'sender',coalesce((SELECT d->>'name' FROM jsonb_array_elements(directory) d WHERE d->>'peer'=visible.sender_id::text LIMIT 1),'Former member'),
     'attachment',media->>'name','reply',(SELECT left(src.body,130) FROM business.staff_messages src WHERE src.sequence=visible.reply_to),
     'reactions',coalesce((SELECT jsonb_agg(jsonb_build_object('emoji',value,'count',n,'mine',own) ORDER BY value) FROM
       (SELECT value,count(*) n,bool_or(key=actor::text) own FROM jsonb_each_text(visible.reactions) GROUP BY value) reactions_summary),'[]'),
     'mine',sender_id=actor,'read',read_at IS NOT NULL OR EXISTS(SELECT FROM jsonb_each_text(grp.receipts) x WHERE x.key<>actor::text AND x.value::bigint>=visible.sequence)) ORDER BY sequence),'[]'),(SELECT count(*)>50 FROM page)
    INTO messages,more FROM visible;
 END IF;
 RETURN jsonb_build_object('channel','staff','contacts',contacts,'messages',messages,'more',more);
END $$;
REVOKE ALL ON FUNCTION business.staff_chat(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.staff_chat(text,jsonb) TO erp_app_runtime;
COMMIT;
