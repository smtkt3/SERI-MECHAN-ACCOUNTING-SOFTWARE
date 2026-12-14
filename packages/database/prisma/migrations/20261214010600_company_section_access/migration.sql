-- Restrictive per-company staff profiles. A missing profile leaves existing roles intact.
BEGIN;
CREATE TABLE platform.company_access_revisions (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, user_id uuid NOT NULL, changed_by uuid NOT NULL,
 version integer NOT NULL CHECK (version>0),
 policy jsonb CHECK (jsonb_typeof(policy)='object'),
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT access_revision_unique UNIQUE(tenant_id,company_id,user_id,version),
 CONSTRAINT access_revision_member FOREIGN KEY(tenant_id,company_id,user_id)
   REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CONSTRAINT access_revision_actor FOREIGN KEY(tenant_id,company_id,changed_by)
   REFERENCES platform.company_memberships(tenant_id,company_id,user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK (user_id<>changed_by)
);
ALTER TABLE platform.company_access_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.company_access_revisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform.company_access_revisions FROM PUBLIC,erp_app_runtime;
GRANT SELECT, INSERT ON platform.company_access_revisions TO erp_app_runtime;
CREATE POLICY scoped_access_history ON platform.company_access_revisions FOR SELECT
 USING (tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id()
 AND platform.current_scope_level() IN ('company','branch') AND platform.current_actor_id() IS NOT NULL
 AND (user_id=platform.current_actor_id() OR (platform.current_scope_level()='company' AND EXISTS (
   SELECT 1 FROM platform.role_assignments r JOIN platform.role_permissions p ON p.role_id=r.role_id
   JOIN platform.permissions perm ON perm.id=p.permission_id
   WHERE r.user_id=platform.current_actor_id() AND r.tenant_id=platform.current_tenant_id()
   AND r.status='active' AND (r.scope_level='tenant' OR r.scope_level='company' AND r.company_id=platform.current_company_id())
   AND perm.code='identity.role.assign'))));
CREATE POLICY scoped_access_update ON platform.company_access_revisions FOR INSERT
 WITH CHECK (tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id()
 AND platform.current_scope_level()='company' AND changed_by=platform.current_actor_id() AND EXISTS (
   SELECT 1 FROM platform.role_assignments r JOIN platform.role_permissions p ON p.role_id=r.role_id
   JOIN platform.permissions perm ON perm.id=p.permission_id
   WHERE r.user_id=platform.current_actor_id() AND r.tenant_id=platform.current_tenant_id()
   AND r.status='active' AND (r.scope_level='tenant' OR r.scope_level='company' AND r.company_id=platform.current_company_id())
   AND perm.code='identity.role.assign'));
-- Bind shared detail URLs to the stored document type and scope, never a browser hint.
CREATE FUNCTION platform.section_record_keys(family text, ids uuid[])
RETURNS TABLE(id uuid,kind text,own boolean,assigned boolean,in_branch boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); u uuid:=platform.current_actor_id();
BEGIN
 IF platform.current_scope_level()<>'company' OR t IS NULL OR c IS NULL OR u IS NULL OR cardinality(ids)>2000 THEN RETURN; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF family='workflow' THEN
   RETURN QUERY SELECT w.id,coalesce(r.draft->>'voucherKind','journal'),r.prepared_by_id=u,false,false
     FROM accounting.journal_workflows w JOIN accounting.journal_workflow_revisions r
     ON (w.tenant_id,w.company_id,w.id,w.revision)=(r.tenant_id,r.company_id,r.workflow_id,r.revision)
     WHERE w.tenant_id=t AND w.company_id=c AND w.id=ANY(ids);
 ELSIF family='invoice' THEN
   RETURN QUERY SELECT v.document_id,v.kind::text,v.actor_id=u,false,false
     FROM travel.commercial_voucher_revisions v WHERE v.tenant_id=t AND v.company_id=c AND v.revision=1 AND v.document_id=ANY(ids);
 ELSIF family='ticket' THEN
   RETURN QUERY SELECT d.id,d.kind::text,d.prepared_by=u,d.executor_id=u,EXISTS (
     SELECT 1 FROM platform.branch_memberships b WHERE b.tenant_id=t AND b.company_id=c AND b.user_id=u AND b.status='active'
     AND b.branch_id::text=r.draft->>'branchId')
     FROM travel.ticket_documents d JOIN travel.ticket_revisions r ON
     (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
     WHERE d.tenant_id=t AND d.company_id=c AND d.id=ANY(ids);
 ELSIF family='calendar' THEN
   RETURN QUERY SELECT e.id,e.kind::text,e.creator_id=u,e.assignee_id=u,false FROM business.calendar_entries e
     WHERE e.tenant_id=t AND e.company_id=c AND e.id=ANY(ids);
 ELSIF family='party' THEN
   RETURN QUERY SELECT p.id,p.kind::text,false,false,false FROM travel.ticket_parties p
     WHERE p.tenant_id=t AND p.company_id=c AND p.id=ANY(ids);
 ELSIF family='master' THEN
   RETURN QUERY SELECT p.id,p.kind::text,false,false,false FROM travel.ticket_master_entries p
     WHERE p.tenant_id=t AND p.company_id=c AND p.id=ANY(ids);
 END IF;
END $$;
REVOKE ALL ON FUNCTION platform.section_record_keys(text,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.section_record_keys(text,uuid[]) TO erp_app_runtime;
COMMIT;
