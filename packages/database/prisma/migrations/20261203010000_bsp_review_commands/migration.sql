BEGIN;
ALTER TABLE integration.bsp_decisions ADD COLUMN command_id uuid;
-- Existing history has no recorded caller command identity.
ALTER TABLE integration.bsp_decisions ADD CONSTRAINT bsp_new_decisions_require_command
  CHECK (command_id IS NOT NULL) NOT VALID;
CREATE UNIQUE INDEX bsp_decision_command_key ON integration.bsp_decisions
  (tenant_id, company_id, actor, command_id);
DROP INDEX integration.bsp_decision_replay_key;
COMMIT;
