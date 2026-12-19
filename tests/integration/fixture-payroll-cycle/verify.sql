@report \gset stage_
SELECT 'LEDGER|'||:'period'||'|'||:'unpaid'||'|'|| ((:stage_salary)-(:old_salary))||'|'||((:stage_contributions)-(:old_contributions))
 ||'|'||((:stage_liquid)-(:old_liquid))||'|'||((:stage_outstanding)-(:old_outstanding))||'|'||((:stage_dr)-(:old_dr))||'|'||((:stage_cr)-(:old_cr))
 ||'|'||((:stage_cb)-(:old_cb))||'|'||((:stage_cb_in)-(:old_cb_in))||'|'||((:stage_wages_due)-(:old_wages_due))||'|'||((:stage_deductions_due)-(:old_deductions_due))
;
WITH
expected AS (SELECT (1400+5480*:step)*:factor-(:net+580*:factor)*:unpaid AS disbursed,
 (1600+11360*:step)*:factor-(:net+580*:factor)*:unpaid AS turnover)
SELECT 1/coalesce(((:stage_salary)-(:old_salary)=(5600*:step+100)*:factor AND (:stage_contributions)-(:old_contributions)=280*:step*:factor
 AND (:stage_outstanding)-(:old_outstanding)=:left_due AND (:stage_wages_due)-(:old_wages_due)=:unpaid*:net AND (:stage_deductions_due)-(:old_deductions_due)=:unpaid*580*:factor
 AND (:stage_cb)-(:old_cb)=disbursed AND (:stage_rp)-(:old_rp)=disbursed AND (:stage_cb_in)-(:old_cb_in)=100*:factor AND (:stage_rp_in)-(:old_rp_in)=100*:factor
 AND (:stage_flow)-(:old_flow)=100*:factor-disbursed AND (:stage_liquid)-(:old_liquid)=100*:factor-disbursed
 AND (:stage_inc)-(:old_inc)=100*:factor AND (:stage_op)-(:old_op)=-disbursed AND (:stage_difference)=0 AND (:stage_position_diff)=0 AND (:stage_unknown)=:old_unknown
 AND (:stage_dr)-(:old_dr)=turnover AND (:stage_cr)-(:old_cr)=turnover)::int,0) FROM expected;
