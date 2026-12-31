# ADR-069 — Owner choices for all 14 approval categories

Accepted for local MY and BD by explicit owner instruction following the proposal for safe defaults, recorded direct decisions and optional notifications. This extends ADR-045 and ADR-066 in Custom mode only.

The company owner can set personal rules for refunds and supplier payment corrections. Both inherit independent review until explicitly changed. Keep Standard and Strict behaviour and all existing limits on roles, company, branches and reviewer independence. A direct decision requires an eligible maker with posting authority, an active owner, an explicit effective rule and the verified journal amount within both limits. It must never create a fictitious reviewer. Preserve exact approval evidence on existing requests and fail closed on stale submissions.

Record the original actor, source, time, kind, decision and amount for direct transactions. Optional owner notifications are informational and confer no authority. Use existing approval surfaces and tenant isolation. Keep corrections linked, amounts bounded, histories immutable, periods protected and journals balanced. Replay consumes no extra capacity. Verify on isolated PostgreSQL copies. No subscriber or hosted changes.
