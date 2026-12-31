BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

CREATE TABLE business.staff_messages (
  id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  tenant_id uuid NOT NULL, company_id uuid NOT NULL, branch_id uuid,
  sender_id uuid NOT NULL, recipient_id uuid NOT NULL, client_id uuid NOT NULL,
  body varchar(2000) NOT NULL CHECK (length(btrim(body))>0),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(), read_at timestamptz,
  UNIQUE (tenant_id,company_id,sender_id,client_id),
  CHECK (sender_id<>recipient_id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,branch_id) REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,sender_id) REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,recipient_id) REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT
);
CREATE INDEX staff_inbox ON business.staff_messages(tenant_id,company_id,recipient_id,sender_id,branch_id,sequence DESC);
CREATE INDEX staff_outbox ON business.staff_messages(tenant_id,company_id,sender_id,recipient_id,branch_id,sequence DESC);
CREATE INDEX staff_unread ON business.staff_messages(tenant_id,company_id,recipient_id,sender_id,branch_id) WHERE read_at IS NULL;

CREATE TABLE business.staff_presence (
  id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
  tenant_id uuid NOT NULL, company_id uuid NOT NULL, user_id uuid NOT NULL,
  active_at timestamptz NOT NULL, typing_to uuid, typing_branch uuid, typing_until timestamptz,
  UNIQUE (tenant_id,company_id,user_id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,user_id) REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,typing_to) REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,typing_branch) REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT
);
ALTER TABLE business.staff_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.staff_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE business.staff_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.staff_presence FORCE ROW LEVEL SECURITY;
REVOKE ALL ON business.staff_messages,business.staff_presence FROM PUBLIC,erp_app_runtime;
REVOKE ALL ON SEQUENCE business.staff_messages_sequence_seq FROM PUBLIC,erp_app_runtime;

CREATE POLICY chat_participants ON business.staff_messages FOR SELECT TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id)
   AND platform.current_actor_id() IN (sender_id,recipient_id));
CREATE POLICY chat_author ON business.staff_messages FOR INSERT TO erp_migrator
 WITH CHECK (accounting.journal_company_scope(tenant_id,company_id)
   AND platform.current_actor_id()=sender_id AND read_at IS NULL);
CREATE POLICY chat_recipient ON business.staff_messages FOR UPDATE TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id()=recipient_id)
 WITH CHECK (accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id()=recipient_id);
CREATE POLICY chat_presence_read ON business.staff_presence FOR SELECT TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id() IS NOT NULL);
CREATE POLICY chat_presence_self ON business.staff_presence FOR ALL TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id()=user_id)
 WITH CHECK (accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id()=user_id);

-- The directory must also honour a recipient's latest section grant, even
-- when the sender has no staff administration privileges. No runtime grant.
CREATE POLICY chat_member_access ON platform.company_access_revisions FOR SELECT TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id)
   AND platform.current_actor_id() IS NOT NULL
   AND current_setting('app.staff_directory',true)='on');

CREATE FUNCTION business.staff_chat(subject text,args jsonb)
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
 previous business.staff_messages%ROWTYPE;
BEGIN
 IF platform.current_scope_level() IS DISTINCT FROM 'company' OR t IS NULL OR c IS NULL OR actor IS NULL
   OR args->>'channel' IS DISTINCT FROM 'staff' OR coalesce(args->>'action','') NOT IN ('sync','send')
   OR (sending AND (peer IS NULL OR args->>'clientId' IS NULL OR length(btrim(coalesce(args->>'text',''))) NOT BETWEEN 1 AND 2000))
   OR (peer IS NULL AND (typing OR ack IS NOT NULL OR boundary IS NOT NULL))
   OR view_id='00000000-0000-0000-0000-000000000000'::uuid THEN RETURN NULL; END IF;

 -- The existing company permission resolver reads the active company through
 -- its gateway policy. Restore the caller's setting before any chat operations.
 PERFORM set_config('app.journal_gateway','on',true);
 permitted:=accounting.workflow_actor_has(t,c,actor,subject,'platform.company.read');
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
   'branchName',b.code,'canSend',e.policy IS NULL OR e.policy->'sections'->'/chat' ? 'create'))
 INTO directory FROM eligible e LEFT JOIN platform.branches b ON (b.tenant_id,b.company_id,b.id)=(t,c,e.bid)
 WHERE e.policy->'branchIds' IS NULL OR e.policy->'branchIds' ? e.bid::text;
 PERFORM set_config('app.staff_directory',coalesce(prev_directory,''),true);
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(prev_tenant,''),true);

 SELECT entry INTO mine FROM jsonb_array_elements(directory) entry WHERE entry->>'peer'=actor::text LIMIT 1;
 IF mine IS NULL OR ((sending OR typing) AND (mine->>'canSend') IS DISTINCT FROM 'true')
   OR (peer IS NOT NULL AND (peer=actor OR NOT directory @> jsonb_build_array(jsonb_build_object('peer',peer,'branchId',room)))) THEN RETURN NULL; END IF;

 -- Serialize each pair's sends. A client nonce belongs to exactly one
 -- payload, so a lost HTTP response can be retried without double delivery.
 IF sending THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(c::text||least(actor,peer)::text||greatest(actor,peer)::text,0));
   INSERT INTO business.staff_messages(tenant_id,company_id,branch_id,sender_id,recipient_id,client_id,body)
   VALUES(t,c,room,actor,peer,(args->>'clientId')::uuid,args->>'text')
   ON CONFLICT (tenant_id,company_id,sender_id,client_id) DO NOTHING;
   IF NOT FOUND THEN
     SELECT * INTO previous FROM business.staff_messages m
       WHERE (m.tenant_id,m.company_id,m.sender_id,m.client_id)=(t,c,actor,(args->>'clientId')::uuid);
     IF NOT FOUND OR previous.recipient_id<>peer OR previous.branch_id IS DISTINCT FROM room OR previous.body<>args->>'text' THEN
       RETURN 'false'::jsonb;
     END IF;
   END IF;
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

 SELECT coalesce(jsonb_agg((entry-'canSend')||jsonb_build_object(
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

 IF peer IS NOT NULL THEN
   WITH page AS (SELECT m.* FROM business.staff_messages m
      WHERE (m.tenant_id,m.company_id)=(t,c) AND m.branch_id IS NOT DISTINCT FROM room
       AND (m.sender_id,m.recipient_id) IN ((peer,actor),(actor,peer))
       AND (boundary IS NULL OR m.sequence<boundary)
      ORDER BY m.sequence DESC LIMIT 51),
    visible AS (SELECT * FROM page ORDER BY sequence DESC LIMIT 50)
   SELECT coalesce(jsonb_agg(jsonb_build_object('sequence',sequence::text,'text',body,'sentAt',sent_at,
     'mine',sender_id=actor,'read',read_at IS NOT NULL) ORDER BY sequence),'[]'),(SELECT count(*)>50 FROM page)
    INTO messages,more FROM visible;
 END IF;
 RETURN jsonb_build_object('channel','staff','contacts',contacts,'messages',messages,'more',more);
END $$;
REVOKE ALL ON FUNCTION business.staff_chat(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.staff_chat(text,jsonb) TO erp_app_runtime;
COMMIT;
