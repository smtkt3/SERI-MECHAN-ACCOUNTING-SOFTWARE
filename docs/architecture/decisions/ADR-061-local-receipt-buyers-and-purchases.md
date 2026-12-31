# ADR-061 · Local receipt customers and ancillary purchases

The owner requested these workflows on the MY and BD test installations. This extends ADR-059 and ADR-060. Hosted rollout and any changes to finance approval policy remain out of scope.

## Customer reassignment

A posted sale remains under its original number. The maker selects an active customer, confirms payment ownership, supplies evidence and submits a correction for independent approval. Retained credit is the part of the existing collections that stays with the original party. The remainder follows the corrected sale. The preview binds the existing allocations, account mappings, receipt version and financial effect. A change to those inputs invalidates the preview.

The journal reverses the original customer charge and moves the applicable payment credit between the appropriate receivable controls. It leaves cash, banks, sales and supplier accounts unchanged. Original vouchers and the posted journal remain intact. A dated adjustment reduces applied allocations, starting with the latest payment, and exposes a retained customer credit. This workflow does not authorize a cash payout. Existing refund, period and maker restrictions apply. Payment splits across customers and other corrections are reviewed separately.

## Ancillary purchases and company cards

Blank purchase source follows the ticket supplier. An explicit source stays with the ancillary through ticket source changes. The purchase target is resolved within the company against the approved supplier mapping or an eligible credit card liability. The original ticket price includes services. The payable is split by purchase source so the cost is recognized once. Independent supplier items remain payable through the supplier workflow. A paid independent item cannot be reduced through a simple cost edit.

A card account is a current liability with normal credit balance, eligible for posting and outside control accounts. Use a label only. The existing Payment Voucher debits the liability for a bill payment. The source statement uses posted account activity and requires ledger and cost access. A confirmed card ancillary recovery debits the original card through the refund workflow. The customer refund and card recovery remain separate.

## Rehearsal

Use only socket-only disposable PostgreSQL restores. Run receipt-purchases.sql with local_review=on, and receipt-card-refund.sql against a synthetic policy fixture whose previous effective date is earlier than the test day. Both roll back. The browser test uses --ancillaries --multi --buyer-transfer with the disposable container and intercepts financial commands.
