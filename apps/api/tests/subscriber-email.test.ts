import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { sendSupabaseInvite } from '../src/modules/platform/infrastructure/supabase-invitation';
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
  function fixture(
    replay = false,
    version = 1,
    mode: 'resend' | 'pending' | 'supabase' = 'resend',
  ) {
    const subject = randomUUID();
    const mock = vi
      .fn<SubscriptionPort['send']>()
      .mockResolvedValue({ status: 'accepted', recipient: contact.recipient });
    const invite = vi
      .fn<SubscriptionPort['invite']>()
      .mockResolvedValue({ token: contact.token, subject });
    const native = vi
      .fn<SubscriptionPort['inviteByEmail']>()
      .mockResolvedValue({ status: 'accepted', subject });
    const verifyOwner = vi.fn<SubscriptionPort['verifyOwner']>();
    const recoverOwner = vi.fn<SubscriptionPort['recoverOwner']>();
    const repository: SubscriptionPort = {
      workspace: vi.fn(),
      portal: vi.fn(),
      verifyOwner,
      recoverOwner,
      inviteByEmail: native,
      delivery:
        mode === 'supabase'
          ? { mode, signIn: 'http://127.0.0.1:54877/sign-in' }
          : { mode, signIn: origin + '/sign-in' },
      send: mock,
      invite,
      execute: async (_ctx, request, uid) => {
        if (request?.command.action === 'create') return { id, replay };
        if (!request || request.command.action === 'browse')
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
      verifyOwner,
      recoverOwner,
      subject,
      ctx,
      service,
      run: (request = req) => service.run(ctx as AuthenticatedRequestContext, request),
      native,
      mock,
      invite,
      execute,
    };
  }
  it('keeps owner commands unavailable to delegates and requires AAL2 after enrollment', async () => {
    const f = fixture(false, 1, 'supabase');
    const admin = f.ctx as AuthenticatedRequestContext;
    const delegate = {
      ...admin,
      isPlatformAdmin: false,
      roleCodes: ['console_delegate'],
      memberships: {
        user: {
          id: randomUUID(),
          displayName: 'Test delegate',
          primaryEmail: command.email,
          locale: 'en',
          timezone: 'Asia/Kuala_Lumpur',
          status: 'active',
          isPlatformAdmin: false,
          identityStatus: 'active',
        },
        tenantMemberships: [],
        companyMemberships: [],
        branchMemberships: [],
        roleAssignments: [],
      },
    } satisfies AuthenticatedRequestContext;
    const panel: SubscriptionRequest = {
      requestId: randomUUID(),
      command: { action: 'operatorPanel', page: 1, search: '' },
    };
    const basic = { ...delegate, mfaLevel: 'aal1' as const };
    expect(f.service.eligibility(basic)).toEqual({ eligible: true });
    await expect(f.service.delegated(basic, panel)).rejects.toThrow();
    await expect(f.service.delegated(admin, panel)).rejects.toThrow();
    await expect(f.service.run(delegate, panel)).rejects.toThrow();
    await expect(f.service.delegated(delegate, req)).rejects.toThrow();
    await expect(
      f.service.delegated(delegate, {
        requestId: randomUUID(),
        command: { action: 'teamInvite', role: 'Auditor', name: 'User', email: command.email },
      }),
    ).rejects.toThrow();
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.native).not.toHaveBeenCalled();
  });
  it('only links a newly accepted team invitation and never retries a recorded result', async () => {
    const f = fixture(false, 1, 'supabase');
    const invitation: SubscriptionRequest = {
      requestId: randomUUID(),
      command: { action: 'teamInvite', email: command.email, name: 'User', role: 'Auditor' },
    };
    f.execute
      .mockResolvedValueOnce({ email: command.email })
      .mockResolvedValueOnce({ id })
      .mockResolvedValueOnce({ replay: true, id });
    await expect(f.run(invitation)).resolves.toMatchObject({ invitation: { status: 'accepted' } });
    expect(f.execute.mock.calls[1]?.[2]).toBe(f.subject);
    await expect(f.run(invitation)).resolves.toMatchObject({ replay: true });
    expect(f.native).toHaveBeenCalledTimes(1);
    expect(
      subscriptionRequestSchema.safeParse({
        ...invitation,
        command: { ...invitation.command, role: 'Owner' },
      }).success,
    ).toBe(false);
  });
  it('rejects BD in the normal service even if the transport validator is skipped', async () => {
    const svc = fixture();
    await expect(
      svc.run({ ...req, command: { ...command, action: 'create', edition: 'BD' } }),
    ).rejects.toThrow();
    expect(svc.execute).not.toHaveBeenCalled();
    expect(svc.invite).not.toHaveBeenCalled();
  });
  it('uses the Supabase invite endpoint with only the saved address and fixed local redirect', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id, email: command.email, access_token: 'ignored' }))
      .mockResolvedValueOnce(Response.json({ id, email: 'different@example.org' }))
      .mockResolvedValueOnce(
        Response.json({ error_code: 'email_address_not_authorized' }, { status: 403 }),
      )
      .mockResolvedValueOnce(Response.json({ error_code: 'email_exists' }, { status: 422 }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockRejectedValueOnce(new Error('timeout'));
    const attempt = () => sendSupabaseInvite('test-only', command.email, request);
    expect(await attempt()).toEqual({ status: 'accepted', subject: id });
    expect(await attempt()).toEqual({ status: 'unknown' });
    for (const reason of ['team-only', 'registered', 'rate-limit']) {
      expect(await attempt()).toEqual({ status: 'failed', reason });
    }
    expect(await attempt()).toEqual({ status: 'unknown' });
    expect(request).toHaveBeenCalledTimes(6);
    for (const [target, req] of request.mock.calls) {
      const url = new URL(target instanceof Request ? target.url : target);
      expect(url.origin + url.pathname).toBe(
        'https://puwoukgphqxbwalfsseq.supabase.co/auth/v1/invite',
      );
      expect(url.searchParams.get('redirect_to')).toBe('http://127.0.0.1:54877/reset-password');
      expect(req?.body).toBe(JSON.stringify({ email: command.email }));
      expect(req?.redirect).toBe('error');
    }
  });
  it('links only the verified owner after creation and never returns a setup secret', async () => {
    const f = fixture(false, 1, 'supabase');
    expect(await f.run()).toEqual({
      id,
      invitation: { status: 'accepted', recipient: command.email },
    });
    expect(f.native).toHaveBeenCalledExactlyOnceWith(command.email);
    expect(f.mock).not.toHaveBeenCalled();
    expect(f.invite).not.toHaveBeenCalled();
    expect(f.execute.mock.calls.at(-2)?.[2]).toBeTruthy();
    expect(f.execute.mock.calls.at(-1)?.[1]?.command).toEqual({
      action: 'deliveryResult',
      id,
      outcome: 'inviteAccepted',
    });
    for (const stale of [fixture(true, 1, 'supabase'), fixture(false, 2, 'supabase')]) {
      await stale.run();
      expect(stale.native).not.toHaveBeenCalled();
    }
    const failed = fixture(false, 1, 'supabase');
    failed.native.mockResolvedValueOnce({ status: 'failed', reason: 'team-only' });
    expect(await failed.run()).toEqual({
      id,
      invitation: { status: 'failed', reason: 'team-only' },
    });
    expect(failed.execute.mock.calls.some((args) => args[2])).toBe(false);
    expect(failed.execute.mock.calls.at(-1)?.[1]?.command).toEqual({
      action: 'deliveryResult',
      id,
      outcome: 'inviteFailed',
    });
    const other = fixture(false, 1, 'supabase');
    await expect(
      other.run({ ...req, command: { ...command, action: 'create', code: 'second' } }),
    ).rejects.toThrow();
    expect(other.native).not.toHaveBeenCalled();
  });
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
  it('limits recovery to the verified linked identity and suppresses duplicate sends', async () => {
    const f = fixture(false, 1, 'supabase');
    const request: SubscriptionRequest = {
      requestId: randomUUID(),
      command: { action: 'reset', id, version: 1, reason: 'Requested by owner' },
    };
    const saved = { id, subject: f.subject, email: command.email };
    f.execute
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce({ id }) // Delivery result recorded before the retry
      .mockResolvedValueOnce({ id, replay: true });
    vi.mocked(f.verifyOwner).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    vi.mocked(f.recoverOwner).mockResolvedValue({
      status: 'accepted',
      recipient: command.email,
    });
    await expect(f.run(request)).rejects.toThrow(/not confirmed/);
    expect(f.recoverOwner).not.toHaveBeenCalled();
    const retry = { ...request, requestId: randomUUID() };
    expect(await f.run(retry)).toEqual({
      id,
      invitation: { status: 'accepted', recipient: command.email },
    });
    expect(f.execute.mock.calls.at(-1)?.[1]?.command).toEqual({
      action: 'deliveryResult',
      id,
      outcome: 'resetAccepted',
    });
    expect(await f.run(retry)).toEqual({ id, replay: true });
    expect(f.recoverOwner).toHaveBeenCalledExactlyOnceWith(command.email);
    expect(
      subscriptionRequestSchema.safeParse({
        ...retry,
        command: { ...request.command, email: 'other@example.invalid' },
      }).success,
    ).toBe(false);
  });
  it('requires a confirmed address for the same subject before applying a change', async () => {
    const f = fixture(false, 1, 'supabase');
    const request: SubscriptionRequest = {
      requestId: randomUUID(),
      command: { action: 'syncEmail', id, version: 1 },
    };
    f.execute
      .mockResolvedValueOnce({ subject: f.subject, email: command.email })
      .mockResolvedValueOnce({ id });
    vi.mocked(f.verifyOwner).mockResolvedValueOnce(true);
    expect(await f.run(request)).toEqual({ id });
    expect(f.verifyOwner).toHaveBeenCalledExactlyOnceWith(f.subject, command.email);
    expect(f.execute.mock.calls[1]?.[2]).toEqual(f.subject);
    const unauthenticated = fixture(false, 1, 'supabase');
    Object.assign(unauthenticated.ctx, { mfaLevel: 'aal1' });
    await expect(unauthenticated.run(request)).rejects.toThrow(/verification required/);
    expect(unauthenticated.execute).not.toHaveBeenCalled();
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
