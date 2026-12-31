BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

CREATE TABLE business.support_cases (
 id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
 serial_no bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, branch_id uuid, author_id uuid NOT NULL,
 request_id uuid NOT NULL, title varchar(100) NOT NULL CHECK(length(btrim(title))>0),
 priority text NOT NULL CHECK(priority IN ('Normal','High','Urgent')),
 status text NOT NULL DEFAULT 'Open' CHECK(status IN ('Open','In progress','Waiting for staff','Resolved','Closed')),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 history jsonb NOT NULL DEFAULT '[]', internal_notes jsonb NOT NULL DEFAULT '[]',
 UNIQUE(tenant_id,company_id,author_id,request_id),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,branch_id) REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,author_id) REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON DELETE RESTRICT
);
ALTER TABLE business.support_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.support_cases FORCE ROW LEVEL SECURITY;
REVOKE ALL ON business.support_cases FROM PUBLIC,erp_app_runtime;
REVOKE ALL ON SEQUENCE business.support_cases_serial_no_seq FROM PUBLIC,erp_app_runtime;
CREATE INDEX staff_cases ON business.support_cases(tenant_id,company_id,author_id,branch_id,updated_at DESC);
CREATE POLICY staff_cases ON business.support_cases FOR ALL TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id) AND author_id=platform.current_actor_id()
   AND branch_id IS NOT DISTINCT FROM platform.operating_branch())
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id) AND author_id=platform.current_actor_id()
   AND branch_id IS NOT DISTINCT FROM platform.operating_branch());

-- Scope and directory checks are the same for the two chat destinations.
-- The operator never gets the directory, membership keys or private messages.
CREATE FUNCTION business.staff_help(subject text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();
 a uuid:=platform.current_actor_id(); b uuid:=platform.operating_branch();
 op text:=cmd->>'mode'; rid uuid:=(cmd->>'requestId')::uuid;
 item business.support_cases%ROWTYPE;
 msg text:=case op when 'close' then 'Closed by staff' when 'reopen' then 'Reopened by staff' else cmd->>'body' end;
 result jsonb;
BEGIN
 IF op IS NULL OR op NOT IN ('list','open','reply','close','reopen')
   OR business.staff_chat(subject,'{"channel":"staff","action":"sync"}') IS NULL THEN RETURN NULL; END IF;
 IF op<>'list' THEN
   IF rid IS NULL OR length(btrim(coalesce(msg,''))) NOT BETWEEN 1 AND 2000 THEN RETURN NULL; END IF;
   IF op='open' THEN
     INSERT INTO business.support_cases(tenant_id,company_id,branch_id,author_id,request_id,title,priority)
     VALUES(t,c,b,a,rid,cmd->>'title',cmd->>'priority') ON CONFLICT DO NOTHING;
   END IF;
   SELECT * INTO item FROM business.support_cases s WHERE (s.tenant_id,s.company_id,s.author_id)=(t,c,a)
    AND s.branch_id IS NOT DISTINCT FROM b
    AND (CASE WHEN op='open' THEN s.request_id=rid ELSE s.id=(cmd->>'ticket')::uuid END) FOR UPDATE;
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF item.history @> jsonb_build_array(jsonb_build_object('rid',rid)) THEN
     IF NOT (item.history @> jsonb_build_array(jsonb_build_object('rid',rid,'body',msg,'mode',op))) OR
       (op='open' AND (item.title<>cmd->>'title' OR item.priority<>cmd->>'priority')) THEN RETURN 'false'::jsonb; END IF;
   ELSE
     IF (jsonb_array_length(item.history) >= 200 AND op<>'close') OR (item.status IN ('Closed','Resolved') AND op NOT IN ('reopen','close')) OR
       (op='reopen' AND item.status NOT IN ('Closed','Resolved')) OR (op='close' AND item.status='Closed') THEN RETURN 'false'::jsonb; END IF;
     UPDATE business.support_cases SET status=CASE WHEN op='close' THEN 'Closed' ELSE 'Open' END,updated_at=clock_timestamp(),
       history=history||jsonb_build_array(jsonb_build_object('from','Staff','rid',rid,'mode',op,'body',msg,'at',clock_timestamp()))
      WHERE id=item.id;
   END IF;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'title',v.title,'status',v.status,'priority',v.priority,
   'updatedAt',v.updated_at,'code','SUP-'||to_char(v.created_at,'YYYY')||'-'||lpad(v.serial_no::text,greatest(6,length(v.serial_no::text)),'0'),
   'posts',(SELECT jsonb_agg(jsonb_build_object('from',e->>'from','at',e->>'at','body',e->>'body') ORDER BY idx)
    FROM jsonb_array_elements(v.history) WITH ORDINALITY p(e,idx))) ORDER BY v.updated_at DESC),'[]') INTO result
 FROM (SELECT * FROM business.support_cases s WHERE (s.tenant_id,s.company_id,s.author_id)=(t,c,a)
   AND branch_id IS NOT DISTINCT FROM b ORDER BY updated_at DESC LIMIT 50) v;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION business.staff_help(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.staff_help(text,jsonb) TO erp_app_runtime;
COMMIT;
