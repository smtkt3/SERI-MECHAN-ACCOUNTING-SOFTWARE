BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

-- Reserve a business receipt number under the existing company command lock.
-- The reserved namespace has a different stem from ledger numbering policies.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure);
  original text;
  revised text;
BEGIN
  FOR original, revised IN VALUES
  ($old$  original travel.ticket_documents%ROWTYPE;
BEGIN$old$,
   $new$  original travel.ticket_documents%ROWTYPE;
  record_receipt boolean := action_name='create' AND coalesce(input->'recordReceipt'='true'::jsonb,false);
  receipt_year text;
  receipt_number bigint;
BEGIN$new$),
  ($old$  IF document_kind IS NULL OR document_kind NOT IN ('sale','receipt','supplier_payment','supplier_correction') THEN$old$,
   $new$  IF document_kind IS NULL OR document_kind NOT IN ('sale','receipt','supplier_payment','supplier_correction')
    OR (record_receipt AND document_kind<>'sale') THEN$new$),
  ($old$      'journalId',CASE WHEN action_name='post' THEN w.journal_id END,'replayed',true));$old$,
   $new$      'journalId',CASE WHEN action_name='post' THEN w.journal_id END,
      'documentNumber',CASE WHEN record_receipt THEN w.document_number END,'replayed',true));$new$),
  ($old$  IF action_name IN ('create','revise') THEN
    draft := input->'draft';$old$,
   $new$  IF action_name IN ('create','revise') THEN
    draft := input->'draft';
    IF record_receipt THEN
      draft := draft || jsonb_build_object('settlementReference','');
    END IF;$new$),
  ($old$      NOT (draft ? 'supplierId') AND EXISTS ($old$,
   $new$      NOT (draft ? 'supplierId') AND (record_receipt OR EXISTS ($new$),
  ($old$          AND accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage')
      )
    ) AND NOT EXISTS (SELECT 1 FROM travel.ticket_parties p WHERE$old$,
   $new$          AND accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage')
      ))
    ) AND NOT EXISTS (SELECT 1 FROM travel.ticket_parties p WHERE$new$),
  ($old$        RETURNING * INTO w;
    ELSE
      IF w.status<>'draft' OR w.prepared_by<>actor THEN$old$,
   $new$        RETURNING * INTO w;
      IF record_receipt THEN
        receipt_year := to_char(w.accounting_date,'YYYY');
        INSERT INTO accounting.document_number_counters AS counter (tenant_id,company_id,namespace,last_value)
          VALUES (t,c,'travel:sale-receipt:'||receipt_year,1)
          ON CONFLICT ON CONSTRAINT document_number_counters_pkey
          DO UPDATE SET last_value=counter.last_value+1 RETURNING last_value INTO receipt_number;
        UPDATE travel.ticket_documents SET document_number='TR-'||receipt_year||'-'||
            lpad(receipt_number::text,greatest(6,length(receipt_number::text)),'0')
          WHERE (tenant_id,company_id,id)=(t,c,w.id) RETURNING * INTO w;
      END IF;
    ELSE
      IF w.status<>'draft' OR w.prepared_by<>actor THEN$new$),
  ($old$          document_number=(CASE WHEN document_kind='supplier_correction' THEN 'SC-' WHEN document_kind='supplier_payment' THEN 'SP-' WHEN document_kind='sale' THEN 'TS-' ELSE 'RV-' END)||(receipt->>'journalNumber'),$old$,
   $new$          document_number=coalesce(w.document_number,(CASE WHEN document_kind='supplier_correction' THEN 'SC-' WHEN document_kind='supplier_payment' THEN 'SP-' WHEN document_kind='sale' THEN 'TS-' ELSE 'RV-' END)||(receipt->>'journalNumber')),$new$),
  ($old$    'receipt',receipt,'command',CASE WHEN receipt IS NOT NULL THEN command END));$old$,
   $new$    'documentNumber',CASE WHEN record_receipt THEN w.document_number END,
    'receipt',receipt,'command',CASE WHEN receipt IS NOT NULL THEN command END));$new$)
  LOOP
    IF strpos(definition, original)=0 OR
      strpos(substr(definition,strpos(definition,original)+length(original)),original)>0 THEN
      RAISE EXCEPTION 'Unexpected ticket receipt gateway definition';
    END IF;
    definition := replace(definition,original,revised);
  END LOOP;
  EXECUTE definition;
END $migration$;

COMMIT;
