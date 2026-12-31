import 'server-only';
import { headers } from 'next/headers';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { currentSession, isCurrentSession } from '../../src/shared/server/session';
import { workspaceFetch } from '../../src/shared/server/local-read-limit';
import { webSettings } from '../../src/shared/server/settings';
import {
  companyLocaleSchema,
  dhakaStaffOperation,
  dashboardSalesInsightsSchema,
  ticketIssuanceSummarySchema,
  ticketMasterQuerySchema,
  ticketReportQuerySchema,
  masterDetailsSchema,
} from '@erp/contracts';
import type { Kind } from './edition';
import type { Capabilities } from '../../src/entities/workspace';
import { problem } from '../../src/shared/api-error';
import { accessPolicySchema, workspaceAuthenticatorStateSchema } from '@erp/contracts';

export const tenant = '019b4a00-0faa-7000-8000-000000004868';
export const company = '019b4a00-0faa-7000-8001-000000004868';
const scope = { 'x-tenant-id': tenant, 'x-company-id': company };
const ticket = 'travel/ticketing/';
export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: string,
    public issue?: z.output<typeof problem>,
  ) {
    super('Bangladesh workspace request failed');
  }
}
export async function checkLocal(write = false) {
  const h = await headers(),
    host = h.get('host');
  const settings = webSettings();
  if (
    !settings.synthetic ||
    settings.app !== 'http://127.0.0.1:4868' ||
    settings.api !== 'https://127.0.0.1:54887' ||
    settings.auth !== settings.api ||
    !process.env.BD_RELAY ||
    (host !== 'localhost:4868' && host !== '127.0.0.1:4868') ||
    (write && h.get('origin') !== 'http://' + host)
  )
    throw new ApiFailure(403, 'ORIGIN');
}
type Session = NonNullable<Awaited<ReturnType<typeof currentSession>>>;
export async function request(
  session: Session,
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' = 'GET',
  body?: unknown,
  records: boolean | 'tenant-role' = false,
  viewBranch?: string,
  startup = false,
): Promise<unknown> {
  if (!(await isCurrentSession(session))) throw new ApiFailure(401, 'EXPIRED');
  if (records === 'tenant-role' && !dhakaStaffOperation(method, path, body))
    throw new ApiFailure(403, 'BD_OPERATION_UNAVAILABLE');
  const settings = webSettings();
  const res = await workspaceFetch(
    settings.api + '/api/v1/' + path,
    {
      method,
      cache: 'no-store',
      // A cold membership query can use the 15s SQL deadline. Leave room for one safe read recovery.
      signal: AbortSignal.timeout(startup && method === 'GET' ? 28000 : 23000),
      redirect: 'error',
      headers: {
        'x-private-relay': z.string().min(32).parse(process.env.BD_RELAY),
        ...(records === true && viewBranch && { 'x-workspace-branch': z.uuid().parse(viewBranch) }),
        ...(records && { 'x-bd-mode': 'records' }),
        'x-correlation-id': randomUUID(),
        authorization: 'Bearer ' + session.token,
        ...(path === 'me/companies'
          ? {}
          : records === 'tenant-role'
            ? { 'x-tenant-id': tenant }
            : scope),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    },
    settings.synthetic,
    () => isCurrentSession(session),
    startup,
  );
  if (!(await isCurrentSession(session))) throw new ApiFailure(401, 'EXPIRED');
  if (!res.ok) {
    const issue = problem.safeParse(await res.json().catch(() => null)).data;
    throw new ApiFailure(res.status, issue?.code ?? 'FAILED', issue);
  }
  if (res.status === 204 || res.status === 205) return null;
  return res.json().catch(() => {
    throw new ApiFailure(502, 'INVALID_SERVICE_RESPONSE');
  });
}

const companySchema = z.object({
  id: z.literal(company),
  tenantId: z.literal(tenant),
  baseCurrency: z.literal('BDT'),
  status: z.literal('active'),
  legalName: z.string(),
  code: z.string(),
});
interface Workspace {
  session: Session;
  capabilities: Capabilities;
  company: z.output<typeof companySchema>;
  verified: boolean;
  canEdit: boolean;
}
export async function workspace(generation?: string): Promise<Workspace | null> {
  await checkLocal(generation !== undefined);
  const session = await currentSession();
  if (!session) return null;
  if (generation !== undefined && generation !== session.generation)
    throw new ApiFailure(401, 'EXPIRED');
  return workspaceForSession(session);
}

// Called only with an authenticated session from the current server request.
// Always resolve the user's company and permissions against the private API.
export async function workspaceForSession(session: Session): Promise<Workspace | null> {
  // A server-owned development binding plus live membership, never a currency or hostname alone.
  const [membership, permissions] = await Promise.all([
    request(session, 'me/companies', 'GET', undefined, false, undefined, true),
    request(session, 'me/permissions', 'GET', undefined, false, undefined, true),
  ]);
  // An empty membership list is a denial, not an outage. The single active
  // Bangladesh company must still match the server binding exactly.
  if (z.object({ items: z.tuple([]) }).safeParse(membership).success) return null;
  const companies = z.object({ items: z.tuple([companySchema]) }).parse(membership);
  const caps = z
    .object({
      permissions: z.array(z.string()),
      mfaLevel: z.enum(['unknown', 'aal1', 'aal2']),
      roles: z.array(z.string()),
      activeScope: z.object({
        companyId: z.literal(company),
        tenantId: z.literal(tenant),
        scopeLevel: z.literal('company'),
        branchId: z.null(),
      }),
      companyLocale: companyLocaleSchema,
      authenticator: workspaceAuthenticatorStateSchema.optional(),
      branchView: z
        .object({
          id: z.uuid().nullable(),
          companyWide: z.boolean(),
          choices: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string() })),
        })
        .optional(),
      sectionAccess: z
        .object({
          version: z.int().nonnegative(),
          branchKey: z.string().optional(),
          branchIds: z.array(z.uuid()).optional(),
          receiptCollection: z.boolean().optional(),
        })
        .loose()
        .transform(({ version, branchKey, branchIds, receiptCollection, ...policy }) => ({
          version,
          branchKey,
          branchIds,
          receiptCollection,
          ...accessPolicySchema.parse(policy),
        }))
        .optional(),
    })
    .parse(permissions);
  if (caps.companyLocale.edition !== 'BD') throw new ApiFailure(403, 'EDITION_ACCESS_DENIED');
  if (!(await isCurrentSession(session))) throw new ApiFailure(401, 'EXPIRED');
  return {
    session,
    capabilities: caps,
    company: companies.items[0],
    verified: caps.mfaLevel === 'aal2',
    canEdit: caps.permissions.includes('travel.master.manage'),
  };
}
const decimal = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const balance = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  balance: decimal,
  overdue: decimal,
});
const summary = z.object({ amount: decimal, count: z.int().nonnegative() });
const dashboardSchema = z.object({
  companyId: z.literal(company),
  currency: z.literal('BDT'),
  asOf: z.iso.date(),
  salesInsights: dashboardSalesInsightsSchema,
  sales: summary,
  collections: summary,
  customerReceivables: decimal,
  outstandingPayables: decimal,
  receivables: z.array(balance),
  payables: z.array(balance),
});
export type Dashboard = z.output<typeof dashboardSchema>;
export async function report(session: Session, date: string) {
  const params = ticketReportQuerySchema.parse({
    asOf: date,
    from: date.slice(0, 4) + '-01-01',
    to: date,
  });
  const result = dashboardSchema.parse(
    await request(session, ticket + 'reports/dashboard?' + new URLSearchParams(params).toString()),
  );
  if (result.asOf !== date) throw new ApiFailure(502, 'DATE');
  return result;
}
export async function issuance(session: Session, date: string) {
  const result = ticketIssuanceSummarySchema.parse(
    await request(session, ticket + 'reports/ticket-issuance?date=' + z.iso.date().parse(date)),
  );
  if (result.date !== date) throw new ApiFailure(502, 'DATE');
  return result;
}
const entry = z.object({ id: z.uuid(), code: z.string(), name: z.string(), active: z.boolean() });
const party = entry.extend({
  kind: z.enum(['agent', 'direct']),
  phone: z.string().nullable(),
  termsDays: z.int(),
  creditLimit: decimal.nullable(),
  outstanding: decimal,
});
const master = entry.extend({
  kind: z.enum(['carrier', 'sector', 'route', 'hotel']),
  details: masterDetailsSchema,
  version: z.int(),
  sector: z.string().nullable(),
});
export type DirectoryRow = z.output<typeof party> | z.output<typeof master>;
async function masters(session: Session, kind: Kind, search?: string, after?: string) {
  const params = ticketMasterQuerySchema.parse({
    kind,
    ...(search !== undefined && { search, includeInactive: 'true' }),
    ...(after && { after }),
  });
  return z
    .array(master)
    .parse(await request(session, ticket + 'masters?' + new URLSearchParams(params).toString()));
}
export async function directory(
  session: Session,
  kind: Kind,
  search: string,
  after?: string,
): Promise<DirectoryRow[]> {
  if (kind === 'agent' || kind === 'direct') {
    const data = z
      .object({ currency: z.literal('BDT'), customers: z.array(party) })
      .parse(
        await request(session, ticket + 'lookups?' + new URLSearchParams({ search }).toString()),
      );
    return data.customers.filter((item) => item.kind === kind);
  }
  return masters(session, kind, search, after);
}
export async function routeChoices(session: Session) {
  const [sectors, carriers] = await Promise.all([
    masters(session, 'sector'),
    masters(session, 'carrier'),
  ]);
  return { sectors, carriers };
}
export async function save(
  session: Session,
  endpoint: 'masters' | 'parties',
  id: string | undefined,
  command: object,
) {
  const path = ticket + endpoint + (endpoint === 'parties' && id ? '/' + z.uuid().parse(id) : '');
  return z
    .object({ id: z.uuid() })
    .parse(await request(session, path, id ? 'PATCH' : 'POST', command));
}
const listSchema = z.object({
  companyId: z.literal(company),
  currency: z.literal('BDT'),
  asOf: z.iso.date(),
  items: z.array(balance),
  nextCursor: z.string().nullable(),
});
export type DuePage = z.output<typeof listSchema>;
export async function dueList(
  session: Session,
  date: string,
  side: 'payables' | 'receivables',
  cursor?: string,
) {
  const params = ticketReportQuerySchema.parse({
    asOf: date,
    from: date.slice(0, 4) + '-01-01',
    to: date,
    ...(cursor && { cursor }),
  });
  const list = listSchema.parse(
    await request(
      session,
      ticket + 'reports/' + side + '?' + new URLSearchParams(params).toString(),
    ),
  );
  if (list.asOf !== date) throw new ApiFailure(502, 'DATE');
  return list;
}
