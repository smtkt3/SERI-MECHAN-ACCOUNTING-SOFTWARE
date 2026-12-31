# ADR-071 — Staff posting with Approval OFF

Accepted for local MY and BD by explicit company-owner instruction on 30 December 2026. Extends ADR-066, ADR-069 and ADR-070. No hosted installation or real role change is authorized.

Approval OFF is a routing decision. For the 14 matrix categories the owner and a staff maker with the required company, branch, section, role and transaction rights can post directly. Keep the approved posting policies and executor checks. A staff member may use the company's approved collection and payment mappings only when eligible for the active voucher rule. Never use an owner's identity, approval, or private policy exception as a staff credential. No permission is granted by disabling review.

Require a fresh, explicit confirmation of financial effect and reason for direct refunds and supplier payment corrections. Retain the original approval snapshots, separation for active reviews, period locks, assurance, exact amounts, replay checks, and all independent workflows outside the matrix.

Record the actual maker, journal, timestamp, policy, reason and notification decision. The owner can subscribe to in-app notices for selected staff posting categories without activating review or setting up reviewers. Version these choices separately from Custom routing. Owner changes do not transfer alerts or expose another owner's preferences. Rehearse both roles and denied paths on isolated PostgreSQL restores.
