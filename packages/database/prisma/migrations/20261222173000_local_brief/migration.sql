BEGIN;
SET LOCAL lock_timeout='4s';
-- ADR-057. Local demo profiles only. Neither the login nor a grant is installed here.
CREATE FUNCTION reporting.local_brief() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 bd boolean:=current_database()='seri_bd_development';
 t uuid; c uuid; actor uuid; zone text; brief_ccy text; day_key date;
 result jsonb;
BEGIN
 IF session_user<>'erp_local_brief' OR current_database() NOT IN ('seri_bd_development','erp_phase07_browser')
 THEN RETURN NULL; END IF;
 IF bd THEN
  t:='019b4a00-0faa-7000-8000-000000004868'; c:='019b4a00-0faa-7000-8001-000000004868';
  actor:='01a27879-cd56-7d88-a751-72f70245168e'; zone:='Asia/Dhaka'; brief_ccy:='BDT';
 ELSE
  t:='01937000-0000-7000-8000-000000000001'; c:='01937000-0000-7000-8001-000000000001';
  actor:='15ff7d23-0373-4d3e-8838-f58884e5a3fa'; zone:='Asia/Kuala_Lumpur'; brief_ccy:='MYR';
 END IF;
 PERFORM set_config('app.current_tenant_id',t::text,true),set_config('app.current_company_id',c::text,true),
         set_config('app.current_actor_id',actor::text,true),set_config('app.current_branch_id','',true),
         set_config('app.current_scope_level','company',true);
 IF NOT EXISTS (
   SELECT FROM platform.companies co
   JOIN platform.tenants ten ON ten.id=co.tenant_id
   JOIN platform.tenant_memberships tm ON tm.tenant_id=ten.id AND tm.user_id=actor
   JOIN platform.company_memberships cm ON (cm.tenant_id,cm.company_id,cm.tenant_membership_id,cm.user_id)=(t,c,tm.id,actor)
   JOIN platform.users u ON u.id=actor
   WHERE (co.tenant_id,co.id,co.base_currency,co.timezone)=(t,c,brief_ccy,zone)
   AND co.legal_name=CASE WHEN bd THEN 'Dhaka Travel Desk' ELSE 'Alpha Travel Malaysia Sdn. Bhd. (Synthetic)' END
   AND co.status='active' AND ten.status='active' AND u.status='active' AND tm.status='active' AND cm.status='active'
 ) OR EXISTS (SELECT FROM platform.branch_memberships WHERE (tenant_id,company_id,user_id)=(t,c,actor) AND status='active')
 OR NOT EXISTS (
  SELECT FROM platform.role_assignments a JOIN platform.roles r ON r.id=a.role_id
  JOIN platform.role_permissions rp ON rp.role_id=r.id JOIN platform.permissions p ON p.id=rp.permission_id
  WHERE (a.tenant_id,a.user_id)=(t,actor) AND a.status='active' AND r.status='active'
   AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp()) AND a.scope_level='tenant'
   AND r.code=CASE WHEN bd THEN 'bd_workspace_administrator' ELSE 'workspace_demo_administrator' END
   AND p.code='travel.reporting.read' AND p.is_implemented
 ) OR NOT EXISTS (
  SELECT FROM platform.role_assignments a JOIN platform.roles r ON r.id=a.role_id
  WHERE (a.tenant_id,a.company_id,a.user_id)=(t,c,actor) AND a.status='active' AND r.status='active'
   AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp()) AND a.scope_level='company' AND r.code='company_admin'
 ) THEN RETURN NULL; END IF;
 -- Morning covers the last completed local day. Evening includes today through now.
 day_key:=(statement_timestamp() AT TIME ZONE zone)::date -
  CASE WHEN (statement_timestamp() AT TIME ZONE zone)::time < time '18:00' THEN 1 ELSE 0 END;
 SELECT jsonb_build_object('day',day_key,'currency',brief_ccy,'tickets',count(*),
    'customers',count(DISTINCT p.id) FILTER (WHERE p.kind='direct'),
    'agents',count(DISTINCT p.id) FILTER (WHERE p.kind='agent'),
    'sales',coalesce(sum((line.value->>'sell')::numeric),0)::text) INTO result
 FROM travel.current_tickets() d JOIN travel.current_ticket_revisions r
   ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,d.id,d.revision)
 JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,d.customer_id)
 CROSS JOIN LATERAL jsonb_array_elements(r.draft->'lines') line(value)
 WHERE (d.tenant_id,d.company_id,d.status,d.kind,d.accounting_date)=(t,c,'posted','sale',day_key);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION reporting.local_brief() FROM PUBLIC,erp_app_runtime;
COMMIT;
