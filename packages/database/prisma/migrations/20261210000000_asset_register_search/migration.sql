BEGIN;

CREATE FUNCTION assets.asset_register_list(t uuid,c uuid,input jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  WITH current_rows AS (
    SELECT DISTINCT ON (asset_id) *
    FROM assets.asset_register_revisions
    WHERE (tenant_id,company_id)=(t,c)
    ORDER BY asset_id,version DESC
  ), filtered AS (
    SELECT r.*,
      CASE input->>'sort' WHEN 'cost' THEN r.cost WHEN 'presentValue' THEN r.cost
        WHEN 'depreciationPercent' THEN r.depreciation_percent END AS numeric_key,
      CASE WHEN input->>'sort'='purchaseDate' THEN r.purchase_date END AS date_key,
      CASE WHEN input->>'sort'='name' THEN lower(r.name) WHEN input->>'sort'='status' THEN r.status END AS text_key,
      CASE WHEN coalesce(input->>'sort','id')='id' THEN r.asset_id END AS id_key
    FROM current_rows r
    WHERE (input->>'status' IS NULL OR r.status=input->>'status')
      AND (input->>'from' IS NULL OR r.purchase_date>=(input->>'from')::date)
      AND (input->>'to' IS NULL OR r.purchase_date<=(input->>'to')::date)
      AND (input->>'purchaseDate' IS NULL OR r.purchase_date=(input->>'purchaseDate')::date)
      AND (input->>'cost' IS NULL OR r.cost=(input->>'cost')::numeric)
      AND (input->>'presentValue' IS NULL OR r.cost=(input->>'presentValue')::numeric)
      AND (input->>'depreciationPercent' IS NULL OR r.depreciation_percent=(input->>'depreciationPercent')::numeric)
      AND strpos(lower(r.name||' '||r.asset_id),coalesce(lower(input->>'search'),''))>0
      AND strpos(r.asset_id::text,coalesce(lower(input->>'assetId'),''))>0
      AND strpos(lower(r.name),coalesce(lower(input->>'name'),''))>0
  ), ranked AS (
    SELECT r.*,row_number() OVER (ORDER BY
      CASE WHEN input->>'direction'='asc' THEN id_key END ASC,
      CASE WHEN input->>'direction'='asc' THEN date_key END ASC,
      CASE WHEN input->>'direction'='asc' THEN text_key END ASC,
      CASE WHEN input->>'direction'='asc' THEN numeric_key END ASC,
      CASE WHEN input->>'direction' IS DISTINCT FROM 'asc' THEN id_key END DESC,
      CASE WHEN input->>'direction' IS DISTINCT FROM 'asc' THEN date_key END DESC,
      CASE WHEN input->>'direction' IS DISTINCT FROM 'asc' THEN text_key END DESC,
      CASE WHEN input->>'direction' IS DISTINCT FROM 'asc' THEN numeric_key END DESC,
      asset_id DESC
    ) AS position
    FROM filtered r
  ), page AS (
    SELECT r.*,d.code||' · '||d.name AS debit_name,cr.code||' · '||cr.name AS credit_name,
      original.actor_id AS entered_by_id
    FROM ranked r
    JOIN assets.asset_register_revisions original
      ON (original.tenant_id,original.company_id,original.asset_id,original.version)=(t,c,r.asset_id,1)
    JOIN accounting.accounts d ON (d.tenant_id,d.company_id,d.id)=(t,c,r.debit_account_id)
    JOIN accounting.accounts cr ON (cr.tenant_id,cr.company_id,cr.id)=(t,c,r.credit_account_id)
    WHERE r.position>coalesce((SELECT position FROM ranked WHERE asset_id=(input->>'cursor')::uuid),0)
    ORDER BY r.position LIMIT 51
  )
  SELECT jsonb_build_object(
    'nextCursor',CASE WHEN (SELECT count(*) FROM page)>50 THEN
      (SELECT asset_id FROM page ORDER BY position OFFSET 49 LIMIT 1) END,
    'items',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id',asset_id,'version',version,'name',name,'purchaseDate',purchase_date,
      'cost',cost::text,'currency',currency,'status',status,'depreciationPercent',depreciation_percent::text,
      'debitAccountId',debit_account_id,'creditAccountId',credit_account_id,
      'debitAccountName',debit_name,'creditAccountName',credit_name,'enteredById',entered_by_id
    ) ORDER BY position) FROM (SELECT * FROM page ORDER BY position LIMIT 50) i),'[]'::jsonb)
  );
$$;
REVOKE ALL ON FUNCTION assets.asset_register_list(uuid,uuid,jsonb) FROM PUBLIC,erp_app_runtime;

-- Extend the read branch only. Keep the installed authorization, write and recovery paths.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('assets.asset_draft_register(text,text,text,text,jsonb)'::regprocedure);
  list_marker constant text := $marker$  IF mode='list' THEN$marker$;
  operation_marker constant text := $marker$  IF mode='operation' THEN$marker$;
  list_start integer := strpos(definition,list_marker);
  operation_start integer := strpos(definition,operation_marker);
BEGIN
  IF list_start=0 OR operation_start<=list_start
    OR strpos(substr(definition,list_start+length(list_marker)),list_marker)>0 THEN
    RAISE EXCEPTION 'Unexpected asset register gateway definition';
  END IF;
  EXECUTE substr(definition,1,list_start-1) ||
    $branch$  IF mode='list' THEN
    RETURN assets.asset_register_list(t,c,input);
  END IF;
$branch$ || substr(definition,operation_start);
END $migration$;

COMMIT;
