# ADR-038 — Malaysian subscriber administrator

The owner requested the full Malaysian accounting feature set for newly created businesses on 15 December 2026. This local subscription decision follows the business scope of ADR-027. It grants no access to Seri Mechan HQ.

For each new first administrator, retain the company administrator template and supplement it with the 50 explicitly reviewed company permissions in migration 20261215030000. Together these cover the current 73 implemented company or branch permissions. All plans use this set. Pricing, staff and branch limits and the subscription term remain independent. Verify the catalogue and both assignments in the provisioning transaction. Record the role and additional permissions against the operator and target company. A new permission requires review. Sending a replacement invitation never restores a revoked assignment. Existing users and role definitions stay unchanged.

A subscriber has a single tenant membership, its own company and branch and no platform access. The inherited tenant read permission is limited to the member's own tenant. Tenant governance and role-template editing remain separate. Company staff assignment uses normal delegation rules. Keep the subscriber's authenticator, separation of duties, posting policy, fiscal and account prerequisites, private data, integrations and books independent. Do not copy HQ credentials, books, opening balances or owner posting mandates.

Local activation uses the one-time link and a separate accounting sign-in. The contact email is informational. Testing must exercise the one-time activation, company navigation, effective permission set, scope isolation, subscription suspension and restoration using synthetic records.
