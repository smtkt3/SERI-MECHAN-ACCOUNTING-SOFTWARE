import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  deliverInvitation,
  invitationMessage,
  mailSettings,
} from '../src/modules/platform/infrastructure/subscriber-email';
import {
  SubscriptionService,
  type SubscriptionPort,
} from '../src/modules/platform/application/subscription.service';
import { AuthorizationPolicyService } from '../src/core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../src/core/tenancy/authenticated-context';
import { subscriptionRequestSchema, type SubscriptionRequest } from '@erp/contracts';

const origin = 'https://subscriber-test.up.railway.app';
const settings = { origin, from: 'accounts@notify.example.org', key: 're_' + randomUUID() };
const contact = {
  recipient: 'owner@example.org',
  login: 'example-admin',
  token: randomUUID(),
  requestId: randomUUID(),
};
describe('Malaysian subscriber invitation', () => {
  it('addresses exactly the owner, puts the setup secret only in a URL fragment and never includes a password', () => {
    const mail = invitationMessage(settings, contact);
    expect(mail.to).toEqual([contact.recipient]);
    for (const part of [mail.html, mail.text]) {
      expect(part).toContain(origin + '/reset-password#type=invite');
      expect(part).toContain(origin + '/sign-in');
      expect(part).toContain(contact.login);
      expect(part).toContain(contact.token);
      expect(part).not.toMatch(/localhost|127\.0\.0\.1|:4867|password:\s+[a-z0-9]{8}/i);
    }
    expect(() => invitationMessage(settings, { ...contact, login: '<a>bad</a>' })).toThrow();
  });
  it('rejects local, insecure and caller-selected web origins and the sandbox sender', () => {
    for (const site of [
      'https://localhost:54877',
      'https://127.0.0.1',
      origin + '/next',
      'http://example.org',
      origin + '.example.org',
    ])
      expect(mailSettings.safeParse({ ...settings, origin: site }).success).toBe(false);
    expect(mailSettings.safeParse({ ...settings, from: 'onboarding@resend.dev' }).success).toBe(
      false,
    );
    expect(mailSettings.safeParse(settings).success).toBe(true);
  });
  it('separates provider acceptance from rejection or uncertainty and uses a stable provider request key', async () => {
    const mock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: randomUUID() }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockRejectedValueOnce(new Error('timeout'));
    expect(await deliverInvitation(settings, contact, mock)).toEqual({
      status: 'accepted',
      recipient: contact.recipient,
    });
    expect(await deliverInvitation(settings, contact, mock)).toEqual({ status: 'failed' });
    expect(await deliverInvitation(settings, contact, mock)).toEqual({ status: 'unknown' });
    for (const [target, req] of mock.mock.calls) {
      expect(target).toBe('https://api.resend.com/emails');
      expect(new Headers(req?.headers).get('Idempotency-Key')).toBe(
        'subscriber-invite/' + contact.requestId,
      );
      expect(req?.redirect).toBe('error');
    }
  });
  const id = randomUUID();
  const command = {
    name: 'Example',
    code: 'example',
    email: contact.recipient,
    owner: 'Test',
    registration: '',
    phone: '',
    address: '',
    start: '2026-01-01',
    end: '2026-12-31',
    plan: 'Trial',
    cycle: 'Monthly',
    trial: true,
    price: '0.00',
    seats: 2,
    branches: 1,
  } as const;
  const req: SubscriptionRequest = {
    command: { action: 'create', ...command },
    requestId: randomUUID(),
  };
  function fixture(replay = false, version = 1, mode: 'resend' | 'pending' = 'resend') {
    const subject = randomUUID();
    const mock = vi
      .fn<SubscriptionPort['send']>()
      .mockResolvedValue({ status: 'accepted', recipient: contact.recipient });
    const invite = vi
      .fn<SubscriptionPort['invite']>()
      .mockResolvedValue({ token: contact.token, subject });
    const repository: SubscriptionPort = {
      delivery: { mode, signIn: origin + '/sign-in' },
      send: mock,
      invite,
      execute: async (_ctx, request, uid) => {
        if (request?.command.action === 'create') return { id, replay };
        if (!request)
          return Object.assign(
            {},
            {
              id,
              today: command.start,
              events: [],
              plans: [],
              outstanding: '0',
              monthlyRevenue: '0',
              collected: '0',
              businesses: [
                {
                  ...command,
                  id,
                  version,
                  companyId: randomUUID(),
                  suspended: false,
                  created: command.start,
                  login: contact.login,
                  linked: false,
                  paid: '0',
                  due: '0',
                  status: 'Trial',
                },
              ],
            },
          );
        if (uid === subject) return { id };
        return { login: contact.login };
      },
    };
    const policy = Object.create(
      AuthorizationPolicyService.prototype,
    ) as AuthorizationPolicyService;
    vi.spyOn(policy, 'assertAuthorized').mockImplementation(() => undefined);
    const ctx: Partial<AuthenticatedRequestContext> = {
      mfaLevel: 'aal2',
      isPlatformAdmin: true,
      scopeLevel: 'tenant',
      roleCodes: ['platform_super_admin'],
    };
    const execute = vi.spyOn(repository, 'execute');
    const service = new SubscriptionService(repository, policy);
    return {
      run: () => service.run(ctx as AuthenticatedRequestContext, req),
      mock,
      invite,
      execute,
    };
  }
  it('blocks onboarding before any write while the hosted sender is pending', async () => {
    const { run, execute, mock, invite } = fixture(false, 1, 'pending');
    await expect(run()).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    expect(mock).not.toHaveBeenCalled();
    expect(invite).not.toHaveBeenCalled();
  });
  it('automatically sends after creation without returning the token to the operator', async () => {
    const { run, mock } = fixture();
    const result = await run();
    expect(result).toEqual({
      id,
      invitation: { status: 'accepted', recipient: contact.recipient },
    });
    expect(mock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        recipient: command.email,
        login: contact.login,
        token: contact.token,
      }),
    );
  });
  it('does not send on replay, stale contact or a failed identity link', async () => {
    for (const f of [fixture(true), fixture(false, 2), fixture()]) {
      f.invite.mockRejectedValue(new Error('provider unavailable'));
      const result = await f.run();
      expect(result).toHaveProperty('id', id);
      expect(f.mock).not.toHaveBeenCalled();
    }
    expect(
      subscriptionRequestSchema.safeParse({
        requestId: randomUUID(),
        command: { action: 'invite', id, version: 1, email: 'someoneelse@example.org' },
      }).success,
    ).toBe(false);
  });
});
