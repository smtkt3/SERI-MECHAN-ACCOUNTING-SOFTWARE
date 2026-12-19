SELECT to_char(date '2026-09-01'+(:step-1)*interval '1 month','YYYY-MM') AS period,
 (CASE WHEN :step=1 THEN 5700 ELSE 5600 END)*:factor AS gross,
 (CASE WHEN :step=1 THEN 700 ELSE 400 END)*:factor AS deduction,
 (CASE WHEN :step=1 THEN 4700 ELSE 4900 END)*:factor AS net, (3-:step)*400*:factor AS left_due \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'period',:'period','accountingDate',:'today','adjustments',jsonb_build_array(
 jsonb_build_object('code','DEMO-01','certified',:'sample_rules'::jsonb,'bonus',(CASE WHEN :step=1 THEN 100*:factor ELSE 0 END)::text,'reference','Sample bonus'),
 jsonb_build_object('code','DEMO-02','certified',:'sample_rules'::jsonb))) AS req \gset
SELECT business.payroll_access(:'s0','aal2','sample','preview',null,:'req') AS snap \gset
SELECT 1/(((:'snap'::jsonb#>>'{totals,gross}')::numeric=:gross AND (:'snap'::jsonb#>>'{totals,net}')::numeric=:net
 AND (:'snap'::jsonb#>>'{totals,advances}')::numeric=:deduction AND (:'snap'::jsonb#>>'{totals,employeeContributions}')::numeric=300*:factor
 AND (:'snap'::jsonb#>>'{totals,employerContributions}')::numeric=280*:factor)::int);
SELECT :'req'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'previewDigest',:'snap'::jsonb->>'digest') AS submit_request \gset
SELECT business.payroll_access(:'s0','aal2','sample','submit',null,:'submit_request')->>'id' AS run \gset
SELECT 1/(business.payroll_access(:'s0','aal2','sample','submit',null,:'submit_request')->>'id'=:'run')::int;
SELECT 1/((business.payroll_access(:'s0','aal2','sample','read',null,'{"tab":"overview"}')#>>'{summary,advances}')::numeric=:left_due+:deduction)::int;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u1';
SELECT business.payroll_access(:'s1','aal2','sample','review',:'run',jsonb_build_object('operationId',gen_random_uuid(),'digest',:'snap'::jsonb->>'digest','decision','approve'))->>'state';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u0';
SELECT business.payroll_access(:'s0','aal2','sample','read',null,'{"tab":"overview"}')->'summary' AS summary \gset
SELECT 1/(((:'summary'::jsonb->>'salary')::numeric=:net AND (:'summary'::jsonb->>'statutory')::numeric=580*:factor
 AND (:'summary'::jsonb->>'advances')::numeric=:left_due)::int);
\set unpaid 1
-- @measure
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u2';
-- Each transfer runs as a separate command. The gateway validates deferred
-- journal constraints before returning, just like separate API calls.
SELECT format($cmd$SET CONSTRAINTS ALL DEFERRED;
 SELECT 1/((business.payroll_access(%L,'aal2','sample','release',%L,%L)->>'journalId' IS NOT NULL)::int);$cmd$,
 :'s2',:'run', jsonb_build_object('operationId',gen_random_uuid(),'date',:'today',
 'amount',d->>'amount','code',d->>'code','reference','SAMPLE-'||:'period'||'-'||(d->>'code'))::text)
 FROM jsonb_array_elements(:'snap'::jsonb->'dues') d \gexec
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u0';
SELECT business.payroll_access(:'s0','aal2','sample','read',null,'{"tab":"overview"}')->'summary' AS summary \gset
SELECT 1/(((:'summary'::jsonb->>'salary')::numeric=0 AND (:'summary'::jsonb->>'statutory')::numeric=0
 AND (:'summary'::jsonb->>'advances')::numeric=:left_due)::int);
SELECT business.payroll_access(:'s0','aal2','sample','detail',:'run','{}') AS detail \gset
SELECT 1/((jsonb_array_length(:'detail'::jsonb->'payments')=jsonb_array_length(:'rules'::jsonb)+1
 AND jsonb_array_length(:'detail'::jsonb->'slips')=2 AND :'detail'::jsonb->>'state'='posted'
 AND (SELECT sum((s->>'net')::numeric) FROM jsonb_array_elements(:'detail'::jsonb->'slips') s)=:net)::int);
SELECT 'DETAIL|'||jsonb_build_object('edition',:'edition','period',:'period','outstanding',:'left_due','gross',:'gross','net',:'net','recovery',:'deduction',
 'people',(SELECT jsonb_agg(jsonb_build_object('code',s->>'code','name',s->>'name','basic',s->>'basic','allowance',s->>'allowance',
 'overtime',s->>'overtime','bonus',s->>'bonus','gross',s->>'gross','deducted',s->>'employeeContributions','employer',s->>'employerContributions',
 'recovered',s->>'advances','net',s->>'net') ORDER BY s->>'code') FROM jsonb_array_elements(:'detail'::jsonb->'slips') s),
 'payments',(SELECT jsonb_agg(jsonb_build_object('code',s->>'code','amount',s->>'amount') ORDER BY s->>'code') FROM jsonb_array_elements(:'detail'::jsonb->'payments') s))::text;
\set unpaid 0
SELECT 'CHECK|'||:'edition'||'|'||:'period'||'|'||:'gross'||'|'||:'deduction'||'|'||:'net'||'|'||:'left_due';
-- @measure
