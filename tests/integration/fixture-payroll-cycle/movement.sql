SELECT :'movement'::jsonb||jsonb_build_object('operationId',gen_random_uuid()) AS request \gset
SELECT business.payroll_access(:'s0','aal2','sample','advance',null,:'request')->>'id' AS movement_id \gset
SELECT 1/((business.payroll_access(:'s0','aal2','sample','advance',null,:'request')->>'id')=:'movement_id')::int;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u1';
SELECT row->>'digest' AS d FROM jsonb_array_elements(business.payroll_access(:'s1','aal2','sample','read',null,'{"tab":"advances"}')->'advanceRows') row WHERE row->>'id'=:'movement_id' \gset
SELECT business.payroll_access(:'s1','aal2','sample','advance-review',:'movement_id',jsonb_build_object('operationId',gen_random_uuid(),'digest',:'d','decision','approve'))->>'state';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u2';
SELECT business.payroll_access(:'s2','aal2','sample','advance-release',:'movement_id',jsonb_build_object('operationId',gen_random_uuid(),'digest',:'d','backdateReason','Isolated September payroll demonstration'))->>'state';
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL app.current_actor_id=:'u0';
