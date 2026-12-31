import { Prisma } from '@erp/database';

// Read-only projection for an already scoped journal j. Keep the original source
// and all narratives intact. Never join revisions into the accounting totals.
export const transactionKind = Prisma.sql`CASE
  WHEN j.reverses_id IS NOT NULL THEN 'reversal'
  WHEN j.source_module='manual_journal' AND j.source_document_type='journal_workflow' THEN
    coalesce((SELECT CASE
      WHEN EXISTS (SELECT FROM jsonb_array_elements(r.draft->'lines') line
        WHERE line->>'description' ~ '^ACCR/[a-f0-9-]{36}/[0-9]+$') THEN 'expense_accrual'
      WHEN r.draft->>'voucherKind' IN ('receive','payment','contra') THEN r.draft->>'voucherKind'
      ELSE 'journal' END
      FROM accounting.journal_workflows w
      JOIN accounting.journal_workflow_revisions r ON
        (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(w.tenant_id,w.company_id,w.id,w.revision)
      WHERE (w.tenant_id,w.company_id,w.id,w.posted_journal_id)=(j.tenant_id,j.company_id,
          CASE WHEN j.source_document_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN j.source_document_id::uuid END,j.id)),
      'journal')
  WHEN j.source_module='travel_ticketing' AND j.source_document_type='receipt_adjustment' THEN
    CASE WHEN j.description LIKE 'Ancillary %' THEN 'ancillary'
         WHEN j.description LIKE 'Reissue %' THEN 'reissue'
         ELSE 'receipt_adjustment' END
  WHEN j.source_module='travel_ticketing' AND j.source_document_type='party_credit' THEN
    CASE split_part(j.description, ' · ', 1) WHEN 'Advance received' THEN 'advance_received'
      WHEN 'Credit return' THEN 'credit_return' WHEN 'Credit application' THEN 'credit_application'
      ELSE 'party_credit' END
  ELSE j.source_document_type END`;
