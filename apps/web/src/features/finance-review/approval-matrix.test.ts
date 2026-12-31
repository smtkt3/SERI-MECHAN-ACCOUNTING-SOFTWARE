import { describe, it, expect } from 'vitest';
import {
  routingSaveSchema,
  paymentApprovalSaveSchema,
  paymentApprovalKinds,
  type PaymentApprovalSettings,
  type ApprovalMember,
  type PaymentApprovalRule,
} from '@erp/contracts';
import { resolveApproval, simulate, assignRule, applyTemplate, personal } from './staff-decision';

const policy: PaymentApprovalSettings = { revision: 1, currency: 'MYR', rules: [], staff: [] };
const member: ApprovalMember = {
  id: '01937000-0000-7000-8001-000000000001',
  name: 'Test',
  roles: ['desk'],
  branches: [],
  direct: ['sale'],
  submit: ['sale', 'refund'],
};
const sale: PaymentApprovalRule = {
  kind: 'sale',
  primaryId: member.id,
  fallbackId: null,
  secondFrom: null,
  secondId: null,
  emailEnabled: true,
  escalateAfterHours: 24,
};
describe('Approval Matrix previews', () => {
  it('validates personal notification choices for every type and rejects recipient injection', () => {
    const profile = {
      action: 'notification_rules',
      staffId: member.id,
      expectedRevision: 0,
      expectedAlertVersion: 0,
    };
    for (const kind of paymentApprovalKinds) {
      const rule = { inbox: true, email: 'daily', minimum: '250.00' };
      const command = { ...profile, choices: { [kind]: rule } };
      expect(paymentApprovalSaveSchema.safeParse(command).success).toBe(true);
      for (const change of [
        { minimum: '-10' },
        { minimum: '1.999' },
        { minimum: 5 },
        { email: 'sms' },
        { recipient: 'wrong@example.test' },
      ]) {
        expect(
          paymentApprovalSaveSchema.safeParse({
            ...profile,
            choices: { [kind]: { ...rule, ...change } },
          }).success,
        ).toBe(false);
      }
    }
  });
  it('shows all fourteen OFF decisions for eligible staff and owners and keeps Custom and Strict separate', () => {
    const review = { owner: { mode: 'review' }, staff: { mode: 'review' } } as const;
    const company: PaymentApprovalSettings = {
      ...policy,
      ownership: {
        userId: member.id,
        isOwner: true,
        configured: true,
        name: member.name,
        active: 1,
        reserved: 0,
        seats: null,
        version: 1,
        subscribed: false,
        policy: {
          payment: review,
          contra: review,
          journal: review,
          supplier_payment: review,
          supplier_bill: review,
          receive: review,
          receipt: review,
          sale: review,
        },
        candidates: [],
        transfer: null,
        changes: [],
      },
    };
    const eligible = {
      ...member,
      submit: [...paymentApprovalKinds],
      direct: [...paymentApprovalKinds],
    };
    expect(paymentApprovalKinds).toHaveLength(14);
    for (const kind of paymentApprovalKinds) {
      const row = { ...sale, kind };
      expect(resolveApproval(company, eligible, '', row, 'standard')).toBe('Direct');
      expect(resolveApproval(company, { ...eligible, direct: [] }, '', row, 'standard')).not.toBe(
        'Direct',
      );
      expect(resolveApproval(company, eligible, '', row, 'strict')).not.toBe('Direct');
      const staff = { ...eligible, id: 'staff' };
      expect(resolveApproval(company, staff, '', row, 'standard')).toBe('Direct');
      expect(resolveApproval(company, { ...staff, offDirect: [] }, '', row, 'standard')).toBe(
        'Draft only',
      );
      if (kind === 'refund' || kind === 'supplier_correction') {
        expect(resolveApproval(company, staff, '', row, 'custom')).toBe('Review');
        expect(resolveApproval(company, staff, '', row, 'strict')).toBe('Mandatory review');
      }
    }
  });
  it('accepts selected OFF alerts without reviewer configuration and rejects mixed instructions', () => {
    const save = {
      action: 'off_alerts',
      expectedRevision: 0,
      expectedAlertVersion: 1,
      kinds: ['refund'],
    };
    expect(paymentApprovalSaveSchema.safeParse(save).success).toBe(true);
    expect(paymentApprovalSaveSchema.safeParse({ ...save, kinds: [] }).success).toBe(true);
    expect(paymentApprovalSaveSchema.safeParse({ ...save, enabled: true }).success).toBe(false);
    expect(
      paymentApprovalSaveSchema.safeParse({ ...save, kinds: ['refund', 'refund'] }).success,
    ).toBe(false);
    expect(paymentApprovalSaveSchema.safeParse({ ...save, kinds: ['unsupported'] }).success).toBe(
      false,
    );
  });
  it('never adds missing rights or removes mandatory checks', () => {
    for (const mode of ['standard', 'custom', 'strict'] as const) {
      expect(resolveApproval(policy, member, '', { ...sale, kind: 'journal' }, mode)).toBe(
        'No access',
      );
      expect(resolveApproval(policy, member, '', { ...sale, kind: 'refund' }, mode)).toBe(
        mode === 'standard' ? 'Draft only' : mode === 'custom' ? 'Review' : 'Mandatory review',
      );
    }
    expect(resolveApproval(policy, member, '', sale, 'standard')).toBe('Direct');
    expect(resolveApproval(policy, member, '', sale, 'strict')).toBe('Review');
  });
  it('applies the narrowest matching Custom restriction', () => {
    const rule: PaymentApprovalRule = {
      ...sale,
      restrictions: [
        { target: 'staff', targetId: member.id, limit: '50.00' },
        { target: 'role', targetId: 'desk', limit: '25.00' },
        { target: 'branch', targetId: 'A', limit: null },
      ],
    };
    expect(resolveApproval(policy, member, 'B', rule, 'custom')).toContain('25.00');
    expect(resolveApproval(policy, member, 'A', rule, 'custom')).toBe('Review');
    expect(resolveApproval(policy, member, '', rule, 'custom')).toBe('Review');
    expect(resolveApproval(policy, member, 'A', rule, 'standard')).toBe('Direct');
    const typing = {
      ...sale,
      restrictions: [{ target: 'staff' as const, targetId: member.id, limit: '2.' }],
    };
    expect(resolveApproval(policy, member, 'B', typing, 'custom')).toBe('Check limit');
  });
  it('requires all fourteen distinct assignments and valid limits', () => {
    expect(paymentApprovalKinds).toHaveLength(14);
    const rules = paymentApprovalKinds.map((kind) => ({ ...sale, kind }));
    const cmd = { expectedRevision: 1, enabled: true, mode: 'strict', rules };
    expect(routingSaveSchema.safeParse(cmd).success).toBe(true);
    expect(routingSaveSchema.safeParse({ ...cmd, rules: [...rules.slice(1), sale] }).success).toBe(
      false,
    );
    expect(
      routingSaveSchema.safeParse({
        ...cmd,
        rules: rules.map((r) => ({
          ...r,
          restrictions: [{ target: 'staff', targetId: member.id, limit: '-1' }],
        })),
      }).success,
    ).toBe(false);
  });
});

describe('Custom staff decisions', () => {
  const other = '01937000-0000-7000-8001-000000000002';
  const third = '01937000-0000-7000-8001-000000000003';
  const company: PaymentApprovalSettings = {
    ...policy,
    staff: [
      { id: other, name: 'Primary', journal: true, ticket: true, bill: true },
      { id: third, name: 'Second', journal: true, ticket: true, bill: true },
    ],
    usage: [{ staffId: member.id, kind: 'sale', amount: '99.9900' }],
  };
  const rule = assignRule(
    { ...sale, fallbackId: other, secondFrom: '0.02', secondId: third },
    member.id,
    { mode: 'limit', limit: '30.00', dailyLimit: '100.00' },
  );
  it('counts exact remaining headroom and routes to independent reviewers', () => {
    expect(simulate(company, member, '', rule, '0.01')).toContain('Direct');
    expect(simulate(company, member, '', rule, '0.02')).toContain('Primary → Second');
    expect(simulate(company, member, '', rule, '0.0101')).toContain('Primary ·');
    expect(simulate(company, member, '', rule, '1e2')).toContain('valid amount');
    expect(simulate(company, { ...member, id: other }, '', rule, '80')).toContain('Direct');
    expect(
      simulate(
        company,
        member,
        '',
        { ...rule, restrictions: [{ target: 'role', targetId: 'desk', limit: null }] },
        '0.01',
      ),
    ).toContain('Review required');
    expect(resolveApproval(company, member, '', rule, 'standard')).toBe('Direct');
    expect(resolveApproval(company, member, '', rule, 'strict')).toBe('Review');
  });
  it('keeps default reviews, permissions and separately copied decisions intact', () => {
    const rows = paymentApprovalKinds.map((kind) => ({ ...sale, kind }));
    const copy = applyTemplate(rows, member, {
      name: 'Test',
      decisions: {
        sale: { mode: 'review' },
        journal: { mode: 'direct' },
        refund: { mode: 'direct' },
      },
    });
    expect(copy.filter((r) => personal(r, member.id)).map((r) => r.kind)).toEqual(['sale']);
    expect(rows.some((r) => personal(r, member.id))).toBe(false);
    expect(
      simulate(
        company,
        member,
        '',
        assignRule(rule, member.id, { mode: 'direct', dailyLimit: '99.99' }),
        '1',
      ),
    ).toContain('Daily limit reached');
  });
  it('lets eligible staff use every Custom row and preserves independent defaults', () => {
    const eligible = {
      ...member,
      submit: [...paymentApprovalKinds],
      direct: [...paymentApprovalKinds],
    };
    for (const kind of paymentApprovalKinds) {
      const r = { ...sale, kind };
      const override = assignRule(r, eligible.id, { mode: 'limit', limit: '5', dailyLimit: '7' });
      expect(simulate(policy, eligible, '', override, '5')).toContain('Direct');
      expect(simulate(policy, eligible, '', override, '5.01')).toContain('Review required');
      if (kind === 'refund' || kind === 'supplier_correction') {
        expect(resolveApproval(policy, eligible, '', r, 'custom')).toBe('Review');
        expect(resolveApproval(policy, eligible, '', override, 'standard')).toBe('Direct');
        expect(resolveApproval(policy, eligible, '', override, 'strict')).toBe('Mandatory review');
      }
    }
  });
  it('validates all categories, duplicate assignments and decimal boundaries', () => {
    const command = {
      expectedRevision: 0,
      enabled: false,
      mode: 'standard',
      templates: [
        {
          name: 'Desk',
          decisions: {
            sale: { mode: 'review' },
            refund: { mode: 'direct' },
            supplier_correction: { mode: 'review' },
          },
        },
      ],
    };
    const send = (kind: string, staffRules: unknown) =>
      routingSaveSchema.safeParse({
        ...command,
        rules: paymentApprovalKinds.map((k) => ({
          ...sale,
          kind: k,
          staffRules: k === kind ? staffRules : undefined,
        })),
      }).success;
    expect(send('sale', rule.staffRules)).toBe(true);
    for (const kind of ['refund', 'supplier_correction'])
      expect(send(kind, rule.staffRules)).toBe(true);
    expect(send('sale', rule.staffRules?.concat(rule.staffRules))).toBe(false);
    for (const dailyLimit of ['0', '10000000000000000', '-5', '1.23456', '2e3', 13])
      expect(
        send('advance', [{ staffId: member.id, decision: { mode: 'direct', dailyLimit } }]),
      ).toBe(false);
  });
});
