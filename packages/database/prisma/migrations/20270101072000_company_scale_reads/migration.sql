-- A verified subject resolves memberships before any tenant has been selected.
CREATE INDEX idx_role_assignments_user_status ON platform.role_assignments(user_id,status,tenant_id);
-- Reconciliation and voucher history find a workflow by its scoped authorization.
CREATE INDEX idx_workflow_scope_authorization ON accounting.journal_workflows(tenant_id,company_id,authorization_id);
