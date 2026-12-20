WITH p AS (@pl), b AS (@bs), cash AS (@cash), rp AS (@rp), fin AS (@fin), trial AS (@tb), movements AS (@flowDetail), balances AS (@cashDetail)
SELECT (SELECT coalesce(sum((x->>'closing')::numeric),0) FROM p,jsonb_array_elements(p.items) x WHERE x->>'accountId'=:'expense') AS salary,
 (SELECT coalesce(sum((x->>'closing')::numeric),0) FROM p,jsonb_array_elements(p.items) x WHERE x->>'accountId'=:'employer') AS contributions,
 (SELECT coalesce(sum((x->>'closing')::numeric),0) FROM b,jsonb_array_elements(b.items) x WHERE x->>'accountId' IN (:'bank',:'cash')) AS liquid,
 (SELECT coalesce(sum((x->>'closing')::numeric),0) FROM b,jsonb_array_elements(b.items) x WHERE x->>'accountId'=:'asset') AS outstanding,
 (SELECT coalesce(-sum((x->>'closing')::numeric),0) FROM b,jsonb_array_elements(b.items) x WHERE x->>'accountId'=:'liability') AS wages_due,
 (SELECT coalesce(-sum((x->>'closing')::numeric),0) FROM b,jsonb_array_elements(b.items) x WHERE x->>'accountId'=:'statutory') AS deductions_due,
 (cash.totals->>'paid')::numeric AS cb, (rp.totals->>'paid')::numeric AS rp,
 (cash.totals->>'received')::numeric AS cb_in, (rp.totals->>'received')::numeric AS rp_in,
 coalesce((fin.current#>>'{movements,operatingPayments}')::numeric,0) AS op,
 coalesce((fin.current#>>'{movements,operatingReceipts}')::numeric,0) AS inc,
 (fin.current->>'cashClosing')::numeric AS flow, (fin.current->>'cashDifference')::numeric AS difference,
 (fin.current->>'positionDifference')::numeric AS position_diff, (fin.current->>'unclassifiedCount')::numeric AS unknown,
 (trial.totals->>'periodDebit')::numeric AS dr,(trial.totals->>'periodCredit')::numeric AS cr
, 1/coalesce(((movements.activity->>'total')::numeric=coalesce((fin.current#>>'{movements,operatingPayments}')::numeric,0)
   AND (balances.activity->>'total')::numeric=(fin.current->>'cashClosing')::numeric
   AND ((movements.activity->>'count')::int>50 OR (movements.activity->>'total')::numeric=coalesce((select sum((x->>'amount')::numeric) from jsonb_array_elements(movements.activity->'rows') x),0)))::int,0) AS details_match
FROM cash,rp,fin,trial,movements,balances
