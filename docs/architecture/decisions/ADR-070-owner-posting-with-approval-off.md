# ADR-070 — Company owner posting with Approval OFF

Accepted for local MY and BD following the owner's explicit instruction to post all 14 matrix transactions with routing off. Extends ADR-066 and ADR-069. The public label is Approval OFF. The stored mode remains `standard`.

Only the current, verified company owner making their own eligible refund or supplier payment correction receives the new direct path. Staff retain existing permissions and independent review for these two categories. Keep Custom and Strict decisions, active approval requests, branch, period, account, posted-source, separation, amount, assurance and replay checks. An owner decision is never an independent approval.

Show the financial effect and require confirmation of the saved version, kind, amount and reason. Reject stale intent. Reuse the locked central posting gateway, immutable decision evidence and approval archive. Never convert an existing request to a direct posting. Preserve linked correction entries. Separate workflows outside the 14 categories retain their controls.

Verify on isolated restores with actual journals, compare both original books before and after the local upgrade, and test the owner previews without changing the active modes.
