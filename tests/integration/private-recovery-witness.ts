import type { PoolClient } from 'pg';
import { expect } from 'vitest';
import { checksum, type RawMetadata } from './private-recovery-archive';

export const privateBucket = 'erp-financial-evidence-private';
export async function rawMetadata(db: PoolClient) {
  return (
    await db.query<RawMetadata>(
      `SELECT '/storage/v1/object/' || $1 || '/bsp/' || tenant_id || '/' || company_id || '/' || digest AS path,
      digest, size FROM integration.bsp_raw_objects ORDER BY tenant_id, company_id, digest`,
      [privateBucket],
    )
  ).rows;
}

export async function recoveryWitness(db: PoolClient, operation: string) {
  const balances = (
    await db.query(
      `SELECT tenant_id,company_id,sum(base_debit)::text AS debit,sum(base_credit)::text AS credit
     FROM accounting.journal_lines GROUP BY tenant_id,company_id ORDER BY tenant_id,company_id`,
    )
  ).rows;
  const allocations = (
    await db.query(
      `SELECT 'receipt' AS kind,a.document_id,a.item_id,a.amount::text,i.document_id AS source,
      d.journal_id,j.authorization_id,a.tenant_id,a.company_id
      FROM finance.ticket_receipt_allocations a
      JOIN finance.ticket_open_items i ON (a.tenant_id,a.company_id,a.item_id)=(i.tenant_id,i.company_id,i.id)
      JOIN travel.ticket_documents d ON (a.tenant_id,a.company_id,a.document_id)=(d.tenant_id,d.company_id,d.id)
      JOIN accounting.journal_entries j ON (d.tenant_id,d.company_id,d.journal_id)=(j.tenant_id,j.company_id,j.id)
    UNION ALL SELECT 'supplier',a.document_id,a.item_id,a.amount::text,i.document_id,d.journal_id,j.authorization_id,a.tenant_id,a.company_id
      FROM finance.ticket_supplier_allocations a
      JOIN finance.ticket_open_items i ON (a.tenant_id,a.company_id,a.item_id)=(i.tenant_id,i.company_id,i.id)
      JOIN travel.ticket_documents d ON (a.tenant_id,a.company_id,a.document_id)=(d.tenant_id,d.company_id,d.id)
      JOIN accounting.journal_entries j ON (d.tenant_id,d.company_id,d.journal_id)=(j.tenant_id,j.company_id,j.id)
      ORDER BY kind,document_id,item_id`,
    )
  ).rows;
  const committed = (
    await db.query(
      `SELECT e.operation_id,e.action,e.actor_id,e.document_id,d.status,d.prepared_by,d.prepared_subject,d.approved_by,d.journal_id,j.authorization_id,
     p.id AS posting_event_id FROM audit.ticketing_events e
     JOIN travel.ticket_documents d ON (e.tenant_id,e.company_id,e.document_id)=(d.tenant_id,d.company_id,d.id)
     JOIN accounting.journal_entries j ON (d.tenant_id,d.company_id,d.journal_id)=(j.tenant_id,j.company_id,j.id)
     JOIN audit.financial_posting_events p ON (p.tenant_id,p.company_id,p.journal_id)=(j.tenant_id,j.company_id,j.id)
     WHERE e.operation_id=$1`,
      [operation],
    )
  ).rows;
  const roles = (
    await db.query(
      `SELECT rolname,rolsuper,rolcreaterole,rolcreatedb,rolinherit,rolcanlogin,rolreplication,rolbypassrls
     FROM pg_roles WHERE rolname IN ('erp_migrator','erp_app_runtime','anon','authenticated') ORDER BY rolname`,
    )
  ).rows;
  const memberships = (
    await db.query(
      `SELECT parent.rolname AS parent,member.rolname AS member,m.admin_option,m.inherit_option,m.set_option
     FROM pg_auth_members m JOIN pg_roles parent ON m.roleid=parent.oid JOIN pg_roles member ON m.member=member.oid
     WHERE member.rolname IN ('erp_migrator','erp_app_runtime','anon','authenticated') ORDER BY parent,member`,
    )
  ).rows;
  const dbGrants = (
    await db.query(
      `SELECT rolname,has_database_privilege(oid,current_database(),'CONNECT') AS connect,
    has_database_privilege(oid,current_database(),'CREATE') AS create,has_database_privilege(oid,current_database(),'TEMP') AS temp
    FROM pg_roles WHERE rolname IN ('erp_migrator','erp_app_runtime','anon','authenticated') ORDER BY rolname`,
    )
  ).rows;
  const columnGrants = (
    await db.query(
      `SELECT table_schema,table_name,column_name,grantee,privilege_type,is_grantable FROM information_schema.column_privileges WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1,2,3,4,5,6`,
    )
  ).rows;
  const defaultGrants = (
    await db.query(
      `SELECT pg_get_userbyid(d.defaclrole) AS owner,coalesce(n.nspname,'') AS schema,d.defaclobjtype AS type,a.grantee::regrole::text AS grantee,a.privilege_type,a.is_grantable FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace CROSS JOIN LATERAL aclexplode(d.defaclacl) a ORDER BY 1,2,3,4,5,6`,
    )
  ).rows;
  return {
    balances,
    allocations,
    committed,
    roles,
    memberships,
    dbGrants,
    columnGrantsSha256: checksum(JSON.stringify(columnGrants)),
    defaultGrants,
  };
}

export async function verifyRestoredScope(
  db: PoolClient,
  tenant: string,
  company: string,
  second: string,
  committed: {
    actor_id: string;
    prepared_subject: string;
    operation_id: string;
    document_id: string;
    journal_id: string;
  },
) {
  await db.query('BEGIN');
  try {
    expect((await db.query('SELECT id FROM integration.bsp_raw_objects')).rowCount).toBe(0);
    await db.query(
      "SELECT set_config('app.current_tenant_id',$1,true),set_config('app.current_company_id',$2,true),set_config('app.current_actor_id',$3,true),set_config('app.current_scope_level','company',true)",
      [tenant, company, committed.actor_id],
    );
    expect(
      (await db.query('SELECT DISTINCT company_id FROM integration.bsp_raw_objects')).rows,
    ).toEqual([{ company_id: company }]);
    const recovered = await db.query(
      "SELECT travel.ticketing_read($1,'aal2','operation',$2::uuid,'{}'::jsonb) AS outcome",
      [committed.prepared_subject, committed.operation_id],
    );
    expect(recovered.rows).toEqual([
      {
        outcome: {
          outcome: 'committed',
          id: committed.document_id,
          journalId: committed.journal_id,
        },
      },
    ]);
    await db.query('SAVEPOINT denied_read');
    await expect(
      db.query('SELECT id FROM finance.ticket_supplier_allocations'),
    ).rejects.toMatchObject({ code: '42501' });
    await db.query('ROLLBACK TO SAVEPOINT denied_read');
    await db.query("SELECT set_config('app.current_company_id',$1,true)", [second]);
    expect(
      (await db.query('SELECT id FROM integration.bsp_raw_objects WHERE company_id=$1', [company]))
        .rowCount,
    ).toBe(0);
    const outside = await db.query(
      "SELECT travel.ticketing_read($1,'aal2','operation',$2::uuid,'{}'::jsonb) AS result",
      [committed.prepared_subject, committed.operation_id],
    );
    expect(outside.rows).toEqual([{ result: { outcome: 'absent' } }]);
    await expect(db.query('SELECT id FROM public._prisma_migrations')).rejects.toMatchObject({
      code: '42501',
    });
  } finally {
    await db.query('ROLLBACK');
  }
  expect((await db.query('SELECT id FROM integration.bsp_raw_objects')).rowCount).toBe(0);
}
