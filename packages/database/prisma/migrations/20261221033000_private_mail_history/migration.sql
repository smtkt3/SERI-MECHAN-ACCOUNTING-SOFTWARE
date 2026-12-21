BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Private operator mail belongs to a server-bound installation, never a caller-selected
-- tenant. No company, contact, invitation, session or provider credential is copied here.
CREATE TABLE integration.mail_dispatches (
 id uuid PRIMARY KEY, installation uuid NOT NULL,
 portal text NOT NULL CHECK(portal IN ('MY','BD','ADMIN')),
 reference_hash char(64) NOT NULL CHECK(reference_hash ~ '^[0-9a-f]{64}$'),
 parent_id uuid,
 category varchar(40) NOT NULL, company varchar(80) NOT NULL,
 recipient varchar(320) NOT NULL, subject varchar(220) NOT NULL,
 sent_at timestamptz(3) NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(installation,id), UNIQUE(installation,reference_hash),
 CONSTRAINT dispatch_parent FOREIGN KEY(installation,parent_id)
 REFERENCES integration.mail_dispatches(installation,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX mail_dispatches_recent ON integration.mail_dispatches(installation,sent_at DESC,id DESC);
CREATE TABLE integration.mail_outcomes (
 id uuid PRIMARY KEY, installation uuid NOT NULL, dispatch_id uuid NOT NULL,
 event_key char(64) NOT NULL CHECK(event_key ~ '^[0-9a-f]{64}$'),
 provider_id varchar(180),
 status text NOT NULL CHECK(status IN ('Pending','Sent','Delivered','Bounced','Failed','Unknown','Awaiting use','Replaced','Expired','Link opened','Activated','Password changed','Revoked','Unavailable')),
 reason varchar(120), occurred_at timestamptz(3) NOT NULL,
 recorded_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(installation,event_key),
 CONSTRAINT outcome_dispatch FOREIGN KEY(installation,dispatch_id)
 REFERENCES integration.mail_dispatches(installation,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX mail_provider_match ON integration.mail_outcomes(installation,provider_id);
CREATE INDEX mail_outcomes_recent ON integration.mail_outcomes(installation,dispatch_id,occurred_at DESC,id DESC);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['mail_dispatches','mail_outcomes'] LOOP
  EXECUTE format('ALTER TABLE integration.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE integration.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON integration.%I FROM PUBLIC,erp_app_runtime',t);
  EXECUTE format('CREATE POLICY private_mail ON integration.%I TO erp_app_runtime USING
    (installation=nullif(current_setting(''app.mail_installation'',true),'''')::uuid)
    WITH CHECK (installation=nullif(current_setting(''app.mail_installation'',true),'''')::uuid)',t);
  EXECUTE format('GRANT SELECT, INSERT ON integration.%I TO erp_app_runtime',t);
 END LOOP;
END $$;
COMMIT;
