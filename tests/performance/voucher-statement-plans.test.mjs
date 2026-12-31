import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function migration(name) {
  return readFileSync(
    new URL(
      '../../packages/database/prisma/migrations/' + name + '/migration.sql',
      import.meta.url,
    ),
    'utf8',
  ).replaceAll('\r\n', '\n');
}

const current = migration('20270101081000_voucher_statement_plans');
const gateway = migration('20261129050100_phase05_posting_integrity_and_gateway');
const workflow = migration('20261129060000_phase06_manual_workflow_ledger');

describe('voucher statement plans', () => {
  for (const [name, source] of [
    ['journal_company_scope', gateway],
    ['workflow_actor_has', workflow],
    ['journal_effect_projection', workflow],
    ['journal_uuid_v7', gateway],
  ]) {
    it('retains the original query and execution attributes of ' + name, () => {
      const start = source.indexOf('CREATE FUNCTION accounting.' + name + '(');
      expect(start).toBeGreaterThanOrEqual(0);
      const end = source.indexOf('\n$$;', start);
      expect(end).toBeGreaterThan(start);
      const [header, query] = source.slice(start, end).split('AS $$\n');
      const definition = header
        .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
        .replace('LANGUAGE sql', 'LANGUAGE plpgsql');
      expect(current).toContain(
        definition + 'AS $$\nBEGIN\n  RETURN (\n' + query.replace(/;$/, '') + '\n  );\nEND;\n$$;',
      );
    });
  }
  it('does not change access privileges or add additional functions', () => {
    expect(current.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(4);
    expect(current).not.toMatch(/\b(?:GRANT|REVOKE|ALTER|DROP|SECURITY DEFINER)\b/i);
  });
});

describe('live membership query', () => {
  const previous = migration('20261128110000_phase03a_iam_security_hardening');
  const latest = migration('20270101101500_live_membership_query');
  const signature = 'CREATE OR REPLACE FUNCTION "platform"."resolve_user_memberships"(';
  const body = previous.slice(previous.indexOf(signature));
  const beginQuery = body.indexOf("  SELECT jsonb_build_object(\n    'user', v_user_json,");
  const afterQuery = body.indexOf('  ) INTO v_result;', beginQuery);

  it('retains provider, user status, execution mode, rollback cleanup and existing privileges', () => {
    expect(beginQuery).toBeGreaterThan(0);
    expect(afterQuery).toBeGreaterThan(beginQuery);
    expect(latest).toContain(body.slice(0, beginQuery));
    expect(latest).toContain(body.slice(afterQuery, body.indexOf('\n$$;', afterQuery) + 4));
    expect(latest).not.toMatch(/\b(GRANT|REVOKE|ALTER|DROP)\b/i);
  });

  it('reuses joins only for the same actor, company ownership and active tenant rows', () => {
    expect(latest).toContain('WHERE tm."user_id" = v_user_id');
    expect(latest).toContain('tm."id" = cm."tenant_membership_id"');
    expect(latest).toContain('cm."id" = bm."company_membership_id"');
    expect(latest).toContain('cm."user_id" = bm."user_id"');
    expect(latest).toContain('cm."company_id" = bm."company_id"');
    expect(latest).toContain('cm."tenant_id" = bm."tenant_id"');
    expect(latest).toContain('tm."user_id" = ra."user_id"');
    expect(latest).toContain('tm."tenant_id" = ra."tenant_id"');
    expect(latest.match(/tm\.tenant_status = 'active'/g)).toHaveLength(2);
    expect(latest).toContain('WHERE rp."role_id" = r."id"');
    expect(latest).toContain(
      body
        .slice(
          body.indexOf('      JOIN "platform"."roles" r ON r."id" = ra."role_id"', beginQuery),
          afterQuery,
        )
        .replace('t."status"', 'tm.tenant_status'),
    );
  });
});
