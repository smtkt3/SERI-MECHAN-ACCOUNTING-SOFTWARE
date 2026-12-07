BEGIN READ ONLY;
SELECT current_database() AS database,
       (SELECT count(*) FROM platform.companies) AS companies,
       (SELECT count(*) FROM platform.branches) AS branches,
       (SELECT count(*) FROM accounting.financial_years) AS financial_years,
       (SELECT count(*) FROM accounting.accounting_periods WHERE status='draft') AS draft_periods,
       (SELECT count(*) FROM accounting.accounting_periods WHERE status='open') AS open_periods,
       (SELECT count(*) FROM config.accounting_policy_versions WHERE status='approved') AS approved_policies,
       (SELECT count(*) FROM config.ticket_refund_rule_drafts) AS refund_draft_revisions,
       (SELECT count(*) FROM travel.ticket_documents) AS ticket_documents,
       (SELECT count(*) FROM travel.issued_ticket_occurrences) AS issued_tickets,
       (SELECT count(*) FROM travel.ticket_parties) AS agents_and_customers,
       (SELECT count(*) FROM travel.ticket_master_entries) AS travel_master_records,
       (SELECT count(*) FROM accounting.accounts) AS accounts,
       (SELECT count(*) FROM assets.asset_register_revisions) AS asset_revisions,
       (SELECT count(*) FROM accounting.journal_entries) AS journal_entries,
       (SELECT count(*) FROM accounting.journal_lines) AS journal_lines;
COMMIT;