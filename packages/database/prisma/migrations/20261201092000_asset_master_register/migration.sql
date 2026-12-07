BEGIN;
SET LOCAL lock_timeout = '8s';

CREATE TABLE assets.asset_register_revisions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  version integer NOT NULL CHECK (version>0),
  name varchar(140) NOT NULL CHECK (length(btrim(name))>0),
  purchase_date date NOT NULL,
  cost numeric(20,4) NOT NULL CHECK (cost>0),
  currency char(3) NOT NULL REFERENCES config.currencies(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  depreciation_percent numeric(10,6) NOT NULL CHECK (depreciation_percent BETWEEN 0 AND 100),
  debit_account_id uuid NOT NULL,
  credit_account_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','archived')),
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  operation_id uuid NOT NULL,
  fingerprint varchar(64) NOT NULL,
  correlation_id varchar(128) NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CHECK (debit_account_id<>credit_account_id),
  CONSTRAINT asset_register_version UNIQUE (tenant_id,company_id,asset_id,version),
  CONSTRAINT asset_register_operation UNIQUE (tenant_id,company_id,actor_id,operation_id),
  CONSTRAINT asset_register_company FOREIGN KEY (tenant_id,company_id)
    REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_register_debit FOREIGN KEY (tenant_id,company_id,debit_account_id)
    REFERENCES accounting.accounts(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT asset_register_credit FOREIGN KEY (tenant_id,company_id,credit_account_id)
    REFERENCES accounting.accounts(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
ALTER TABLE assets.asset_register_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE assets.asset_register_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY asset_register_scope ON assets.asset_register_revisions TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id))
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
CREATE TRIGGER asset_register_immutable BEFORE UPDATE OR DELETE ON assets.asset_register_revisions
  FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();
CREATE TRIGGER asset_register_no_truncate BEFORE TRUNCATE ON assets.asset_register_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();
REVOKE ALL ON assets.asset_register_revisions FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION assets.asset_draft_register(subject text,aal text,correlation text,mode text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog SET lock_timeout='4s' SET DateStyle='ISO, YMD' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  op uuid := (input->>'operationId')::uuid;
  doc uuid := (input->>'id')::uuid;
  day date := (input->>'purchaseDate')::date;
  amount numeric := (input->>'cost')::numeric;
  debit uuid := (input->>'debitAccountId')::uuid;
  credit uuid := (input->>'creditAccountId')::uuid;
  hash text;
  base_code text;
  minor_units integer;
  prior assets.asset_register_revisions%ROWTYPE;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read') THEN
    RETURN jsonb_build_object('error','INSUFFICIENT_PERMISSIONS');
  END IF;
  IF mode='list' THEN
    RETURN (
      WITH current_rows AS (
        SELECT DISTINCT ON (asset_id) *
        FROM assets.asset_register_revisions
        WHERE (tenant_id,company_id)=(t,c) AND (input->>'cursor' IS NULL OR asset_id<(input->>'cursor')::uuid)
        ORDER BY asset_id DESC,version DESC
      ), page AS (
        SELECT r.*,d.code||' · '||d.name AS debit_name,cr.code||' · '||cr.name AS credit_name
        FROM current_rows r
        JOIN accounting.accounts d ON (d.tenant_id,d.company_id,d.id)=(t,c,r.debit_account_id)
        JOIN accounting.accounts cr ON (cr.tenant_id,cr.company_id,cr.id)=(t,c,r.credit_account_id)
        WHERE (input->>'status' IS NULL OR r.status=input->>'status')
          AND (input->>'from' IS NULL OR r.purchase_date>=(input->>'from')::date)
          AND (input->>'to' IS NULL OR r.purchase_date<=(input->>'to')::date)
          AND strpos(lower(r.name||' '||r.asset_id),coalesce(lower(input->>'search'),''))>0
        ORDER BY r.asset_id DESC LIMIT 51
      )
      SELECT jsonb_build_object('nextCursor', CASE WHEN (SELECT count(*) FROM page)>50 THEN
        (SELECT asset_id FROM page ORDER BY asset_id DESC OFFSET 49 LIMIT 1) END,
        'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id',asset_id,'version',version,'name',name,
          'purchaseDate',purchase_date,'cost',cost::text,'currency',currency,'status',status,
          'depreciationPercent',depreciation_percent::text,'debitAccountId',debit_account_id,
          'creditAccountId',credit_account_id,'debitAccountName',debit_name,'creditAccountName',credit_name)
          ORDER BY asset_id DESC),'[]'::jsonb) FROM (SELECT * FROM page ORDER BY asset_id DESC LIMIT 50) i))
    );
  END IF;
  IF mode='operation' THEN
    SELECT * INTO prior FROM assets.asset_register_revisions
      WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,op);
    RETURN CASE WHEN FOUND THEN jsonb_build_object('outcome','committed','id',prior.asset_id)
      ELSE jsonb_build_object('outcome','absent') END;
  END IF;
  IF mode IS DISTINCT FROM 'save' OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create') THEN
    RETURN jsonb_build_object('error','INSUFFICIENT_PERMISSIONS');
  END IF;
  IF aal IS DISTINCT FROM 'aal2' THEN RETURN jsonb_build_object('error','MFA_ASSURANCE_REQUIRED'); END IF;
  PERFORM accounting.lock_journal_company(t,c,true);
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create') OR
    NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read') THEN
    RETURN jsonb_build_object('error','INSUFFICIENT_PERMISSIONS');
  END IF;
  hash := encode(sha256(convert_to((input-'operationId')::text,'UTF8')),'hex');
  SELECT * INTO prior FROM assets.asset_register_revisions WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,op);
  IF FOUND THEN
    RETURN CASE WHEN prior.fingerprint=hash THEN jsonb_build_object('id',prior.asset_id,'version',prior.version)
      ELSE jsonb_build_object('error','TICKET_OPERATION_MISMATCH') END;
  END IF;
  IF doc IS NOT NULL THEN
    SELECT * INTO prior FROM assets.asset_register_revisions WHERE (tenant_id,company_id,asset_id)=(t,c,doc)
      ORDER BY version DESC LIMIT 1;
    IF NOT FOUND OR prior.version IS DISTINCT FROM (input->>'expectedVersion')::int THEN
      RETURN jsonb_build_object('error','MASTER_ENTRY_CHANGED');
    END IF;
  END IF;
  SELECT co.base_currency,cur.minor_unit_scale INTO STRICT base_code,minor_units
  FROM platform.companies co JOIN config.currencies cur ON cur.code=co.base_currency WHERE (co.tenant_id,co.id)=(t,c);
  IF amount<=0 OR amount IS DISTINCT FROM trunc(amount,minor_units) THEN
    RETURN jsonb_build_object('error','INVALID_TRANSACTION_CURRENCY_PRECISION');
  END IF;
  IF EXISTS (SELECT 1 FROM (VALUES(debit,true),(credit,false)) AS ref(account_id,is_debit) WHERE NOT EXISTS (
    SELECT 1 FROM accounting.accounts a WHERE (a.tenant_id,a.company_id,a.id)=(t,c,ref.account_id)
      AND a.status='active' AND a.is_posting_account AND NOT a.is_control_account
      AND (NOT ref.is_debit OR a.classification='asset')
      AND (a.currency_code IS NULL OR a.currency_code=base_code)
      AND (a.effective_from IS NULL OR a.effective_from<=day)
      AND (a.effective_to IS NULL OR a.effective_to>=day)
  )) THEN RETURN jsonb_build_object('error','ASSET_ACCOUNT'); END IF;
  INSERT INTO assets.asset_register_revisions (id,tenant_id,company_id,asset_id,version,name,purchase_date,cost,currency,
    depreciation_percent,debit_account_id,credit_account_id,status,actor_id,operation_id,fingerprint,correlation_id)
  VALUES (accounting.journal_uuid_v7(),t,c,coalesce(doc,accounting.journal_uuid_v7()),coalesce(prior.version,0)+1,
    btrim(input->>'name'),day,amount,base_code,(input->>'depreciationPercent')::numeric,debit,credit,input->>'status',
    actor,op,hash,correlation) RETURNING * INTO prior;
  RETURN jsonb_build_object('id',prior.asset_id,'version',prior.version);
END $$;
REVOKE ALL ON FUNCTION assets.asset_draft_register(text,text,text,text,jsonb) FROM PUBLIC;
GRANT USAGE ON SCHEMA assets TO erp_app_runtime;
GRANT EXECUTE ON FUNCTION assets.asset_draft_register(text,text,text,text,jsonb) TO erp_app_runtime;
COMMIT;
