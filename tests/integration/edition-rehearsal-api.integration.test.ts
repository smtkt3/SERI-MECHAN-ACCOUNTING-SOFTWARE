import { randomUUID as id } from 'node:crypto';
import {
  TENANT_ID_HEADER,
  platformDefaults,
  editionRehearsalOverviewSchema,
  subscriptionResultSchema,
} from '@erp/contracts';
import { withTenantTransaction } from '@erp/database';
import { it, expect, vi } from 'vitest';
import { startEditionApi, startEditionRehearsal } from './edition-rehearsal-fixture';

const url = '/api/v1/subscriptions';

it('serves the isolated operator through signed JWT, NestJS, Prisma and PostgreSQL with one local invite per business', async () => {
  const fixture = await startEditionRehearsal();
  const { operator, operatorSubject } = fixture;
  try {
    const ownerSubject = id();
    const invitations: string[] = [];
    const { api, token } = await startEditionApi(fixture, (payload) => {
      const email = 'demo-bd-admin@subscriber.serimechan.localhost';
      expect(payload).toEqual({ type: 'invite', email });
      invitations.push(email);
      return Response.json({ email, id: ownerSubject, hashed_token: id() });
    });
    try {
      const headers = {
        authorization: 'Bearer ' + (await token(operatorSubject, 'aal2')),
        [TENANT_ID_HEADER]: operator.tenantId,
      };
      const request = (command: Record<string, unknown>, requestId: string = id()) =>
        api.inject({
          method: 'POST',
          url,
          headers,
          payload: { requestId, command },
        });
      const inspect = async () => {
        const response = await api.inject({ method: 'GET', url, headers });
        expect(response.statusCode).toBe(200);
        const body = response.json<unknown>();
        expect(body).toMatchObject({
          rehearsal: true,
          delivery: { mode: 'local', signIn: 'https://localhost:54897/sign-in' },
        });
        return editionRehearsalOverviewSchema.parse(body);
      };
      const denied = await api.inject({
        method: 'GET',
        url,
        headers: { ...headers, authorization: 'Bearer ' + (await token(operatorSubject, 'aal1')) },
      });
      expect(denied.statusCode).toBe(403);
      expect((await api.inject({ method: 'GET', url: '/api/v1/me', headers })).statusCode).toBe(
        403,
      );
      const initial = await inspect();
      expect(initial.businesses).toEqual([]);
      const dates = await fixture.migrate.query(
        "SELECT (statement_timestamp() AT TIME ZONE 'Asia/Dhaka')::date::text AS bd",
      );
      expect(initial.dhakaToday).toBe(dates.rows[0]?.bd);
      expect(
        (
          await request({
            action: 'plan',
            version: 0,
            name: 'Test',
            monthly: '10.00',
            yearly: '100.00',
            seats: 3,
            branches: 2,
          })
        ).statusCode,
      ).toBe(200);
      const cmd = {
        action: 'create',
        edition: 'BD',
        name: 'Synthetic Dhaka',
        code: 'demo-bd',
        owner: 'Owner',
        email: 'demo-bd@example.invalid',
        registration: '',
        address: '',
        phone: '',
        trial: false,
        start: initial.dhakaToday,
        end: '2099-12-31',
        plan: 'Test',
        price: '10.00',
        cycle: 'Monthly',
        seats: 3,
        branches: 2,
      };
      const invalid = await request({ ...cmd, email: 'blocked@example.com' });
      expect(invalid.statusCode).toBe(422);
      expect(invitations).toEqual([]);
      const keyId = id();
      const response = await request(cmd, keyId);
      expect(response.statusCode).toBe(200);
      const result = subscriptionResultSchema.parse(response.json<unknown>());
      expect(result.invitation?.status).toBe('local');
      const replay = await request(cmd, keyId);
      expect(replay.statusCode).toBe(200);
      expect(replay.json<unknown>()).toMatchObject({ id: result.id, replay: true });
      expect(invitations).toEqual(['demo-bd-admin@subscriber.serimechan.localhost']);
      const current = (await inspect()).businesses[0];
      if (!current) throw new Error('Subscriber missing after creation');
      expect(current).toMatchObject({
        id: result.id,
        edition: 'BD',
        linked: true,
        status: 'Active',
        version: 2,
      });
      const subscriberHeaders = {
        authorization: 'Bearer ' + (await token(ownerSubject, 'aal2')),
        [TENANT_ID_HEADER]: current.id,
      };
      expect(
        (await api.inject({ method: 'GET', url, headers: subscriberHeaders })).statusCode,
      ).toBe(403);
      const capacity = {
        action: 'capacity',
        id: current.id,
        version: current.version,
        storageMiB: 14305,
        seats: 10,
        branches: 2,
        uploadsPaused: true,
        staffPaused: false,
        reason: 'Synthetic capacity request',
      };
      expect((await request({ ...capacity, price: '0.00' })).statusCode).toBe(422);
      expect((await request(capacity)).statusCode).toBe(200);
      expect((await request(capacity)).statusCode).toBe(409);
      const readings = await request({
        action: 'browse',
        query: {
          view: 'usage',
          target: current.id,
          search: '',
          filter: 'Paused controls',
          page: 1,
        },
      });
      expect(readings.statusCode).toBe(200);
      const updated = editionRehearsalOverviewSchema.parse(readings.json<unknown>()).businesses[0];
      expect(updated).toMatchObject({
        version: 3,
        price: '10.00',
        seats: 10,
        branches: 2,
        storageMiB: 14305,
        usage: { uploadsPaused: true, staffPaused: false },
      });
      const suspended = await request({
        action: 'suspend',
        id: current.id,
        version: updated?.version,
        reason: 'Synthetic rehearsal',
      });
      expect(suspended.statusCode).toBe(200);
      expect((await inspect()).businesses[0]?.status).toBe('Suspended');
      const blocked = await withTenantTransaction(
        fixture.app,
        { scopeLevel: 'tenant', tenantId: current.id },
        (db) => db.query('SELECT platform.subscription_access() AS state'),
      );
      expect(blocked.rows).toEqual([{ state: 'blocked' }]);
      const preferences = {
        ...platformDefaults,
        email: { ...platformDefaults.email, autoInvite: false },
        subscriptions: { ...platformDefaults.subscriptions, trialDays: 21 },
      };
      const change = { action: 'settings', version: 0, preferences, reason: 'Test settings' };
      expect(
        (await request({ ...change, preferences: { ...preferences, spoof: true } })).statusCode,
      ).toBe(422);
      expect((await request(change)).statusCode).toBe(200);
      expect((await request(change)).statusCode).toBe(409);
      const settings = await request({
        action: 'browse',
        query: { view: 'settings', filter: 'All', page: 1, search: '' },
      });
      expect(settings.statusCode).toBe(200);
      expect(editionRehearsalOverviewSchema.parse(settings.json<unknown>())).toMatchObject({
        settingsVersion: 1,
        preferences,
        revisions: [{ version: 1, reason: 'Test settings', preferences }],
        businesses: [{ id: current.id, status: 'Suspended', price: '10.00' }],
      });
      const invitationCount = invitations.length;
      const manual = await request({
        ...cmd,
        code: 'manual-agency',
        email: 'manual@example.invalid',
      });
      expect(manual.statusCode).toBe(200);
      expect(subscriptionResultSchema.parse(manual.json<unknown>()).manualInvite).toBe(true);
      expect(invitations).toHaveLength(invitationCount);
    } finally {
      await api.close();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await fixture.close();
  }
}, 180_000);
