import { randomUUID } from 'node:crypto';

// Applied only inside the isolated browser/demo PostgreSQL fixture.
export async function configureTicketingFixture(admin, tenant, company, start) {
  const ids = {};
  for (const [key, code, name, classification, subgroup, normal, control] of [
    ['cash', '1011', 'Ticket cash desk', 'asset', 'current_asset', 'debit', false],
    ['bank', '1111', 'Ticket settlement bank', 'asset', 'current_asset', 'debit', false],
    ['agent', '1211', 'B2B agent control', 'asset', 'current_asset', 'debit', true],
    ['direct', '1212', 'Direct customer control', 'asset', 'current_asset', 'debit', true],
    [
      'payable',
      '2111',
      'Ticket supplier control',
      'liability',
      'current_liability',
      'credit',
      true,
    ],
    ['revenue', '4111', 'Ticket selling income', 'income', 'operating_revenue', 'credit', false],
    ['cost', '5111', 'Ticket supplier cost', 'expense', 'operating_expense', 'debit', false],
    [
      'equity',
      '3111',
      'Synthetic opening equity',
      'equity',
      'share_capital_reserves',
      'credit',
      false,
    ],
  ]) {
    const id = randomUUID();
    await admin.query(
      'INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,is_control_account,account_subtype,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10,now())',
      [
        id,
        tenant,
        company,
        code,
        name,
        classification,
        subgroup,
        normal,
        control,
        key === 'cash' ? 'cash_in_hand' : key === 'bank' ? 'bank_account' : null,
      ],
    );
    ids[key] = id;
  }
  for (const [key, purpose] of [
    ['agent', 'b2b_agent_receivables'],
    ['direct', 'trade_receivables'],
    ['payable', 'trade_payables'],
  ]) {
    await admin.query(
      'INSERT INTO accounting.control_account_mappings(id,tenant_id,company_id,purpose,account_id,updated_at) VALUES($1,$2,$3,$4,$5,now())',
      [randomUUID(), tenant, company, purpose, ids[key]],
    );
  }
  for (const method of ['cash', 'bank']) {
    await admin.query(
      'INSERT INTO config.ticketing_cash_accounts(id,tenant_id,company_id,account_id,method,effective_from) VALUES($1,$2,$3,$4,$5,$6)',
      [randomUUID(), tenant, company, ids[method], method, start],
    );
  }
  await admin.query(
    'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT r.id,p.id FROM platform.roles r CROSS JOIN platform.permissions p WHERE r.is_system AND ((r.code IN ($1,$2) AND (p.code=ANY($3::text[]) OR p.code LIKE $4 OR p.code=$5)) OR (r.code=$6 AND p.code IN ($7,$8,$9))) ON CONFLICT DO NOTHING',
    [
      'senior_accountant',
      'finance_controller',
      [
        'travel.ticketing.read',
        'travel.ticketing.draft',
        'travel.ticketing.collect',
        'travel.ticketing.pay',
        'travel.ticketing.correct',
        'travel.ticketing.approve',
        'travel.ticketing.post',
        'travel.ticketing.cost',
      ],
      'travel.master.%',
      'travel.reporting.read',
      'external_auditor',
      'travel.reporting.read',
      'travel.ticketing.read',
      'travel.master.read',
    ],
  );
  for (const [kind, code, name, terms, limit] of [
    ['agent', 'DEMO-AGENT', 'Meridian Travel Agency (Synthetic)', 30, '25000'],
    ['direct', 'DEMO-DIRECT', 'Direct Customer (Synthetic)', 0, null],
    ['supplier', 'DEMO-SOURCE', 'Orbit Ticket Supply (Synthetic)', 15, null],
  ]) {
    await admin.query(
      'INSERT INTO travel.ticket_parties(id,tenant_id,company_id,kind,code,name,terms_days,credit_limit) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [randomUUID(), tenant, company, kind, code, name, terms, limit],
    );
  }
  return {
    ...(process.env.ERP_TEST_REFUND_POSTING === '1' &&
      process.env.ERP_TEST_REFUND_POLICY_SETTINGS !== '1' && {
        ticketRefundV1: {
          recognition: 'evidenced_base_currency_settlement',
          taxTreatment: 'no_separate_tax_adjustment',
          approvalReference: 'Disposable two-branch rehearsal only',
          feeAccountId: ids.revenue,
          penaltyRecoveryAccountId: ids.revenue,
        },
      }),
    ticketingV1: {
      recognition: 'principal_gross',
      taxTreatment: 'supplier_document_inclusive',
      revenueAccountId: ids.revenue,
      costAccountId: ids.cost,
    },
  };
}
