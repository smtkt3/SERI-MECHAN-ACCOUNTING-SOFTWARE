import { describe, expect, it } from 'vitest';
import type { Capabilities } from '../../entities/workspace';
import { commandAssured } from './command-assurance';

const caps: Capabilities = {
  activeScope: {
    tenantId: 'tenant',
    companyId: 'company',
    branchId: null,
    scopeLevel: 'company',
  },
  mfaLevel: 'aal1',
  roles: [],
  permissions: [],
};
const passwordOnly: Capabilities = {
  ...caps,
  authenticator: {
    mode: 'off',
    version: 1,
    installationAdministrator: false,
    verifyDraftPeriods: false,
  },
};

describe('workspace command verification', () => {
  it('keeps ordinary MY saves and the protected workspace policy separate', () => {
    const generation = 'company.1';
    expect(commandAssured({ generation, caps })).toBe(true);
    expect(commandAssured({ generation, caps }, true)).toBe(false);
    expect(commandAssured({ generation, caps: passwordOnly }, true)).toBe(true);
  });
  it('requires verification for private records without an explicit test binding', () => {
    const generation = 'records.company';
    expect(commandAssured({ generation, caps })).toBe(false);
    expect(commandAssured({ generation, caps: passwordOnly })).toBe(false);
    expect(commandAssured({ generation, caps: passwordOnly }, true)).toBe(false);
    const verified = { generation, caps: { ...caps, mfaLevel: 'aal2' as const } };
    expect(commandAssured(verified)).toBe(true);
    expect(commandAssured(verified, true)).toBe(true);
  });
  it('allows local records at password assurance only when the verified policy is Off', () => {
    const generation = 'records.company';
    for (const mode of ['on', 'selected', 'off'] as const) {
      const policy = {
        localTransactionTest: true as const,
        version: 1,
        verifyDraftPeriods: mode === 'on',
        installationAdministrator: false,
        mode,
      };
      const current = { ...caps, authenticator: policy };
      expect(commandAssured({ generation, caps: current })).toBe(mode === 'off');
      expect(commandAssured({ generation, caps: current }, true)).toBe(mode === 'off');
      expect(commandAssured({ generation, caps: { ...current, mfaLevel: 'unknown' } })).toBe(false);
    }
  });
  it('does not treat a walkthrough as a private records session', () => {
    expect(commandAssured({ generation: 'walkthrough.records.company', caps })).toBe(true);
  });
});
