import { z } from 'zod';

export const sabreKeys = [
  'SABRE_ENABLED',
  'SABRE_CONNECTION_ID',
  'SABRE_COMPANY_ID',
  'SABRE_BRANCH_ID',
  'SABRE_ENVIRONMENT',
  'SABRE_ENDPOINT_PROFILE',
  'SABRE_AUTH_PCC',
  'SABRE_ALLOWED_TARGET_PCCS_JSON',
  'SABRE_EPR',
  'SABRE_API_PASSWORD',
  'SABRE_REST_AUTH_MODE',
  'SABRE_REST_DOMAIN',
  'SABRE_REST_BASE_URL',
  'SABRE_SOAP_AUTH_MODE',
  'SABRE_SOAP_DOMAIN',
  'SABRE_SOAP_CPA_ID',
  'SABRE_SOAP_ENDPOINT',
  'SABRE_APPLICATION_CLIENT_ID',
  'SABRE_APPLICATION_CLIENT_SECRET',
  'SABRE_CUSTOMER_APP_ID',
  'SABRE_MATCH_DK_TO_PARTY_CODE',
  'SABRE_CREDENTIAL_VERSION',
] as const;
type Key = (typeof sabreKeys)[number];
const rawValue = z.string().optional();
export const sabreEnvShape = Object.fromEntries(sabreKeys.map((key) => [key, rawValue])) as Record<
  Key,
  typeof rawValue
>;
export const sabreEndpoints = {
  CERT: {
    rest: 'https://api.cert.platform.sabre.com',
    soap: 'https://webservices.cert.platform.sabre.com',
  },
  PROD: { rest: 'https://api.platform.sabre.com', soap: 'https://webservices.platform.sabre.com' },
} as const;

const pcc = z.string().regex(/^[A-Z0-9]{4}$/);
const value = z.string().min(1).max(1024);
const blank = (v: unknown) => (v === '' ? undefined : v);
const enabledFlag = z.enum(['false', 'true']).default('false');
const targets = z
  .string()
  .transform((v, ctx): unknown => {
    try {
      return JSON.parse(v) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Expected a JSON PCC array.' });
      return z.NEVER;
    }
  })
  .pipe(
    z
      .array(pcc)
      .min(1)
      .max(30)
      .refine((items) => new Set(items).size === items.length),
  );

const connectionSchema = z
  .object({
    SABRE_CONNECTION_ID: z.uuid(),
    SABRE_COMPANY_ID: z.uuid(),
    SABRE_BRANCH_ID: z.preprocess(blank, z.uuid().optional()),
    SABRE_ENVIRONMENT: z.enum(['CERT', 'PROD']),
    SABRE_ENDPOINT_PROFILE: z.enum(['PUBLIC_STANDARD', 'PROVISIONED']).default('PUBLIC_STANDARD'),
    SABRE_AUTH_PCC: pcc,
    SABRE_ALLOWED_TARGET_PCCS_JSON: targets,
    SABRE_EPR: z.string().regex(/^[A-Za-z0-9]{1,30}$/),
    SABRE_API_PASSWORD: value,
    SABRE_REST_AUTH_MODE: z
      .enum(['DISABLED', 'OAUTH_V2_EPR', 'OAUTH_V3_APPLICATION_EPR'])
      .default('DISABLED'),
    SABRE_REST_DOMAIN: z.preprocess(blank, value.optional()),
    SABRE_REST_BASE_URL: z.preprocess(blank, value.optional()),
    SABRE_SOAP_AUTH_MODE: z.enum(['DISABLED', 'SESSION_V1', 'SESSION_V2']).default('DISABLED'),
    SABRE_SOAP_DOMAIN: z.preprocess(blank, value.optional()),
    SABRE_SOAP_CPA_ID: z.preprocess(blank, value.optional()),
    SABRE_SOAP_ENDPOINT: z.preprocess(blank, value.optional()),
    SABRE_APPLICATION_CLIENT_ID: z.preprocess(blank, value.optional()),
    SABRE_APPLICATION_CLIENT_SECRET: z.preprocess(blank, value.optional()),
    SABRE_CUSTOMER_APP_ID: z.preprocess(blank, value.optional()),
    SABRE_MATCH_DK_TO_PARTY_CODE: enabledFlag.transform((flag) => flag === 'true'),
    SABRE_CREDENTIAL_VERSION: z.preprocess(
      blank,
      z
        .string()
        .regex(/^[A-Za-z0-9_.-]{1,40}$/)
        .default('1'),
    ),
  })
  .superRefine((c, ctx) => {
    const flag = (key: Key) => {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: 'Missing or unsupported connection setting.',
      });
    };
    const endpoint = sabreEndpoints[c.SABRE_ENVIRONMENT];
    if (c.SABRE_ENDPOINT_PROFILE !== 'PUBLIC_STANDARD') flag('SABRE_ENDPOINT_PROFILE');
    if (c.SABRE_REST_BASE_URL && c.SABRE_REST_BASE_URL !== endpoint.rest)
      flag('SABRE_REST_BASE_URL');
    if (c.SABRE_SOAP_ENDPOINT && c.SABRE_SOAP_ENDPOINT !== endpoint.soap)
      flag('SABRE_SOAP_ENDPOINT');
    if (c.SABRE_REST_AUTH_MODE !== 'DISABLED' && c.SABRE_REST_DOMAIN !== 'AA')
      flag('SABRE_REST_DOMAIN');
    if (c.SABRE_SOAP_AUTH_MODE !== 'DISABLED') {
      if (!c.SABRE_SOAP_DOMAIN) flag('SABRE_SOAP_DOMAIN');
      if (c.SABRE_SOAP_CPA_ID !== c.SABRE_AUTH_PCC) flag('SABRE_SOAP_CPA_ID');
    }
    if (c.SABRE_REST_AUTH_MODE === 'DISABLED' && c.SABRE_SOAP_AUTH_MODE === 'DISABLED')
      flag('SABRE_REST_AUTH_MODE');
    if (
      c.SABRE_REST_AUTH_MODE === 'OAUTH_V3_APPLICATION_EPR' ||
      c.SABRE_SOAP_AUTH_MODE === 'SESSION_V2'
    ) {
      if (!c.SABRE_APPLICATION_CLIENT_ID || c.SABRE_APPLICATION_CLIENT_ID.includes(':'))
        flag('SABRE_APPLICATION_CLIENT_ID');
      if (!c.SABRE_APPLICATION_CLIENT_SECRET) flag('SABRE_APPLICATION_CLIENT_SECRET');
    }
    if (!c.SABRE_ALLOWED_TARGET_PCCS_JSON.includes(c.SABRE_AUTH_PCC))
      flag('SABRE_ALLOWED_TARGET_PCCS_JSON');
  });

export type SabreConnection = z.output<typeof connectionSchema>;
export function parseSabreConnection(raw: Partial<Record<Key, string | undefined>>) {
  const enabled = enabledFlag.safeParse(raw.SABRE_ENABLED);
  if (!enabled.success) return { state: 'invalid', fields: ['SABRE_ENABLED'] } as const;
  if (enabled.data === 'false') return { state: 'disabled' } as const;
  const parsed = connectionSchema.safeParse(raw);
  if (!parsed.success)
    return {
      state: 'invalid',
      fields: [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))],
    } as const;
  return { state: 'configured', connection: parsed.data } as const;
}
