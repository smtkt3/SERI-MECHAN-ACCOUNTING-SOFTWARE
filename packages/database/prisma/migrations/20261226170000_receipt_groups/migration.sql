-- Store the name on the same versioned receipt as bookingType. Historical
-- unnamed groups remain readable. Corrections use the existing audited gateway.
BEGIN;
CREATE FUNCTION pg_temp.group_patch(fn regproc, needle text, replacement text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE def text:=pg_get_functiondef(fn);
BEGIN
 IF array_length(string_to_array(def,needle),1) IS DISTINCT FROM 2 THEN
   RAISE EXCEPTION 'Unexpected group receipt anchor in %',fn;
 END IF;
 EXECUTE replace(def,needle,replacement);
END $$;

SELECT pg_temp.group_patch('travel.ticketing_write',
 $a$IF draft ? 'bookingType' AND NOT EXISTS$a$,
 $b$IF (draft->>'bookingType'='GROUP' AND action_name='create' AND NOT draft ? 'groupName')
       OR (draft ? 'groupName' AND (draft->>'bookingType' IS DISTINCT FROM 'GROUP'
          OR jsonb_typeof(draft->'groupName')<>'string'
          OR length(btrim(draft->>'groupName')) NOT BETWEEN 1 AND 80
          OR draft->>'groupName' ~ '[[:cntrl:]]|^[[:space:]]*$')) THEN
        RAISE EXCEPTION 'Invalid group name' USING ERRCODE='22023';
      END IF;
      IF draft ? 'bookingType' AND NOT EXISTS$b$);
SELECT pg_temp.group_patch('travel.correct_receipt',
 $a$'secondaryPhone','bookingType','route'$a$,
 $b$'secondaryPhone','bookingType','groupName','route'$b$);
SELECT pg_temp.group_patch('travel.correct_receipt',
 $a$OR nxt-allowed IS DISTINCT FROM prev-allowed$a$,
 $b$OR (nxt->>'bookingType'='GROUP' AND NOT nxt ? 'groupName'
           AND (prev ? 'groupName' OR prev->>'bookingType' IS DISTINCT FROM 'GROUP'))
     OR (nxt ? 'groupName' AND (nxt->>'bookingType' IS DISTINCT FROM 'GROUP'
        OR jsonb_typeof(nxt->'groupName')<>'string'
        OR length(btrim(nxt->>'groupName')) NOT BETWEEN 1 AND 80
        OR nxt->>'groupName' ~ '[[:cntrl:]]|^[[:space:]]*$'))
     OR nxt-allowed IS DISTINCT FROM prev-allowed$b$);
SELECT pg_temp.group_patch('travel.receipt_diff',
 $a$(9,'bookingType','Booking type')$a$,
 $b$(9,'bookingType','Booking type'),(10,'groupName','Group name')$b$);
SELECT pg_temp.group_patch('travel.sale_receipt_register',
 $a$AND (filters->>'bookingType' IS NULL$a$,
 $b$AND (filters->>'groupName' IS NULL OR strpos(lower(r.draft->>'groupName'),lower(filters->>'groupName'))>0)
       AND (filters->>'bookingType' IS NULL$b$);
SELECT pg_temp.group_patch('travel.sale_receipt_register',
 $a$'bookingType',p.draft->>'bookingType'$a$,
 $b$'bookingType',p.draft->>'bookingType','groupName',p.draft->>'groupName'$b$);

-- One net customer credit per posted refund (settlement children excluded).
-- Profit is commercial sale margin after credits and supplier recovery. Only
-- provide it to users already authorised for both cost and ledger access.
SELECT pg_temp.group_patch('reporting.flown_statement',
 $a$), observations AS ($a$,
 $b$), group_credits AS (
  SELECT f.sale_id,sum((f.breakdown->>'netCredit')::numeric) credit,
   sum((f.breakdown->>'supplierCredit')::numeric) recovered
  FROM travel.ticket_refund_revisions f JOIN sales s ON s.id=f.sale_id
  WHERE (f.tenant_id,f.company_id,f.status)=(t,c,'posted') AND (f.draft->>'entryDate')::date<=d
   AND s.draft->>'bookingType'='GROUP' AND f.draft#>>'{pricing,plan,parentId}' IS NULL
  GROUP BY f.sale_id
 ), observations AS ($b$);
SELECT pg_temp.group_patch('reporting.flown_statement',
 $a$LEFT JOIN payouts pay ON pay.document_id=s.id$a$,
 $b$LEFT JOIN group_credits gc ON gc.sale_id=s.id
 LEFT JOIN payouts pay ON pay.document_id=s.id$b$);
SELECT pg_temp.group_patch('reporting.flown_statement',
 $a$'booking',coalesce(s.draft->>'bookingType','')$a$,
 $b$'booking',coalesce(s.draft->>'bookingType',''),'groupName',coalesce(s.draft->>'groupName',''),
  'refundCredit',CASE WHEN i.id=s.id THEN coalesce(gc.credit,0)::text END,
  'margin',CASE WHEN has_cost AND i.id=s.id AND s.draft->>'bookingType'='GROUP' THEN
    ((SELECT sum((line->>'sell')::numeric-(line->>'cost')::numeric)
      FROM jsonb_array_elements(s.draft->'lines') line)-coalesce(gc.credit,0)+coalesce(gc.recovered,0))::text END$b$);
COMMIT;
