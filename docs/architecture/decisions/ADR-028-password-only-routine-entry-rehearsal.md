# ADR-028 — Password-only routine entry during the HQ rehearsal

**Status** Approved by the owner on 7 December 2026 for the named HQ rehearsal.

## Decision

Allow authorised staff testing Seri Mechan Travel HQ to use their username and password to create and edit ordinary agent, customer, carrier, sector, route, source and hotel directory details. Keep ticket drafts available under their existing permissions. Apply the exception to the named rehearsal company for seven days from activation and restore the ordinary assurance policy automatically at expiry.

An agent can be saved with its required directory fields. Private profiles, credit terms and limits, pricing, tax, ledger mappings and deactivation keep their existing assurance requirements. A password-only edit must preserve any existing protected values. Financial posting, refund approval, staff access management and account recovery follow the existing security policy. Existing enrolled factors continue to work.

## Verification

Exercise the actual form and API with a password-only rehearsal staff account. Verify creation, editing, retry and permission denial. Verify that another company, an expired rehearsal, and attempts to change protected fields follow the ordinary rules. Check that no ledger entry is produced. Use disposable records for acceptance and preserve the read-only client demo.
