import { z } from 'zod';
import { sabreEnvShape } from './sabre';

export const APP_ENVIRONMENTS = ['development', 'test', 'staging', 'production'] as const;
export type AppEnvironment = (typeof APP_ENVIRONMENTS)[number];

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const WORKER_MODES = ['standby', 'active', 'smoke'] as const;
export type WorkerMode = (typeof WORKER_MODES)[number];

export type TrustProxySetting = boolean | number | string | string[];

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres', 'postgres-test']);

const emptyToUndefined = (value: unknown): unknown => {
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return value;
};

const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());
const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());

const optionalBooleanFromEnv = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
    if (normalized === 'false' || normalized === '0') {
      return false;
    }
  }
  return value;
}, z.boolean().optional());

const booleanFromEnv = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === '') {
      return defaultValue;
    }
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1') {
        return true;
      }
      if (normalized === 'false' || normalized === '0') {
        return false;
      }
    }
    return value;
  }, z.boolean());

const postgresUrlSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .refine(
      (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
      'Must be a valid PostgreSQL connection string (postgres:// or postgresql://)',
    )
    .optional(),
);

const redisUrlSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .refine(
      (val) => val.startsWith('redis://') || val.startsWith('rediss://'),
      'Must be a valid Redis connection string (redis:// or rediss://)',
    )
    .optional(),
);

const corsOriginsSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) {
      return [];
    }
    if (Array.isArray(value)) {
      return value as unknown[];
    }
    if (typeof value === 'string') {
      return value
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0);
    }
    return value;
  },
  z.array(z.string().min(1)),
);

/**
 * Parses TRUST_PROXY safely (MED-03):
 * - 'false' (default): do not trust X-Forwarded-* headers.
 * - positive integer string (e.g. '1', '2'): trust exact number of reverse proxy hops.
 * - comma-separated CIDR/IP/keyword allowlist (e.g. 'loopback' or '127.0.0.1,10.0.0.0/8').
 * - 'true' (unrestricted trust) is explicitly parsed so superRefine can reject it.
 */
const trustProxySchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null || value === '') {
      return false;
    }
    if (typeof value === 'boolean' || typeof value === 'number') {
      return value;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      const lower = trimmed.toLowerCase();
      if (lower === 'false') {
        return false;
      }
      if (lower === 'true') {
        return true;
      }
      if (/^[1-9]\d*$/.test(trimmed)) {
        return Number.parseInt(trimmed, 10);
      }
      const entries = trimmed
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      if (entries.length === 1) {
        return entries[0];
      }
      return entries;
    }
    return value;
  },
  z.union([
    z.boolean(),
    z.number().int().min(1).max(10),
    z.string().min(1),
    z.array(z.string().min(1)),
  ]),
);

function isLocalPostgresHost(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const rawHost = parsed.hostname.toLowerCase();
    const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
    return LOCAL_HOSTS.has(host);
  } catch {
    return false;
  }
}

export const rawEnvSchema = z
  .object({
    ...sabreEnvShape,
    SABRE_IUR_FEED: z.preprocess(emptyToUndefined, z.string().max(1024).optional()),
    MYINVOIS_SANDBOX_PROFILE: z.preprocess(emptyToUndefined, z.string().max(2048).optional()),
    MASTER_ENTRY_PROFILE_KEY: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^[0-9a-f]{64}$/i)
        .optional(),
    ),
    SABRE_ENS_ACTOR_SUBJECT: z.preprocess(emptyToUndefined, z.uuid().optional()),
    SABRE_ENS_SUBSCRIBER_PCC: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^[A-Z0-9]{4}$/)
        .optional(),
    ),
    SABRE_ENS_SUBSCRIPTION_ID: z.preprocess(emptyToUndefined, z.uuid().optional()),
    SABRE_ENS_PARTY_CODE_MAP: z.preprocess(emptyToUndefined, z.string().max(12000).optional()),
    NODE_ENV: z.enum(APP_ENVIRONMENTS).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    HOST: z.string().min(1).default('0.0.0.0'),
    APP_TIMEZONE: z.string().min(1).default('Asia/Kuala_Lumpur'),
    DEFAULT_BASE_CURRENCY: z
      .string()
      .regex(/^[A-Z]{3}$/, 'Must be an ISO-4217 3-letter uppercase currency code')
      .default('MYR'),

    DATABASE_URL: postgresUrlSchema,
    DIRECT_DATABASE_URL: postgresUrlSchema,
    SHADOW_DATABASE_URL: postgresUrlSchema,
    DATABASE_SSL_ROOT_CERT_PATH: optionalString,
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(5_000),
    DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(15_000),
    DATABASE_QUERY_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(310_000).default(20_000),
    DATABASE_HEALTH_TIMEOUT_MS: z.coerce.number().int().min(500).max(15_000).default(3_000),

    SUPABASE_PROJECT_REF: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^[a-z]{20}$/, 'SUPABASE_PROJECT_REF must be a 20-character lowercase project ref')
        .optional(),
    ),
    SUPABASE_URL: optionalUrl,
    SUPABASE_PUBLISHABLE_KEY: optionalString,
    SUPABASE_SERVICE_ROLE_KEY: optionalString,
    SUPABASE_AUTH_ISSUER: optionalUrl,
    SUPABASE_AUTH_AUDIENCE: z.string().min(1).default('authenticated'),
    SUPABASE_AUTH_JWKS_URL: optionalUrl,
    SUPABASE_AUTH_JWKS_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(15_000).default(5_000),
    SUPABASE_AUTH_CLOCK_TOLERANCE_SEC: z.coerce.number().int().min(0).max(60).default(5),
    MFA_ENFORCEMENT_MODE: z.enum(['enforced', 'advisory']).default('enforced'),
    INVITATION_DELIVERY_MODE: z.preprocess(
      emptyToUndefined,
      z.enum(['local_capture', 'supabase_admin']).optional(),
    ),
    INVITATION_EXPIRY_HOURS: z.coerce.number().int().min(1).max(168).default(72),
    SUPABASE_STORAGE_BUCKET: z.string().min(1).default('erp-financial-evidence-private'),

    REDIS_URL: redisUrlSchema,
    WORKER_MODE: z.enum(WORKER_MODES).default('standby'),
    WORKER_HEALTH_PORT: z.coerce.number().int().min(0).max(65535).default(3002),

    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    LOG_PRETTY: booleanFromEnv(false),
    OTEL_SERVICE_NAME: z.string().min(1).default('travel-erp-api'),
    OTEL_EXPORTER_OTLP_ENDPOINT: optionalUrl,

    CORS_ALLOWED_ORIGINS: corsOriginsSchema,
    SWAGGER_ENABLED: optionalBooleanFromEnv,
    TRUST_PROXY: trustProxySchema,
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(120),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(60_000),
    HTTP_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
    HTTP_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
    HTTP_KEEP_ALIVE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(65_000),
  })
  .superRefine((env, ctx) => {
    const isHardenedEnv = env.NODE_ENV === 'staging' || env.NODE_ENV === 'production';

    if (env.TRUST_PROXY === true) {
      ctx.addIssue({
        code: 'custom',
        path: ['TRUST_PROXY'],
        message:
          'Unrestricted TRUST_PROXY=true is prohibited (prevents X-Forwarded-For spoofing). Use false, a positive hop count (e.g. 1), or explicit proxy CIDRs.',
      });
    }

    if (isHardenedEnv) {
      if (!env.DATABASE_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message: 'DATABASE_URL is mandatory in staging and production environments.',
        });
      }

      if (!env.SUPABASE_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['SUPABASE_URL'],
          message: 'SUPABASE_URL is mandatory in staging and production environments.',
        });
      }

      if (!env.SUPABASE_AUTH_ISSUER) {
        ctx.addIssue({
          code: 'custom',
          path: ['SUPABASE_AUTH_ISSUER'],
          message: 'SUPABASE_AUTH_ISSUER is mandatory in staging and production environments.',
        });
      }

      if (env.MFA_ENFORCEMENT_MODE !== 'enforced') {
        ctx.addIssue({
          code: 'custom',
          path: ['MFA_ENFORCEMENT_MODE'],
          message:
            'MFA_ENFORCEMENT_MODE must remain "enforced" in staging and production environments.',
        });
      }

      if (env.INVITATION_DELIVERY_MODE === 'local_capture') {
        ctx.addIssue({
          code: 'custom',
          path: ['INVITATION_DELIVERY_MODE'],
          message:
            'INVITATION_DELIVERY_MODE="local_capture" test fixture is prohibited in staging and production environments.',
        });
      }

      if (env.SUPABASE_AUTH_JWKS_URL) {
        try {
          const parsedJwks = new URL(env.SUPABASE_AUTH_JWKS_URL);
          if (parsedJwks.protocol !== 'https:') {
            ctx.addIssue({
              code: 'custom',
              path: ['SUPABASE_AUTH_JWKS_URL'],
              message:
                'SUPABASE_AUTH_JWKS_URL must use HTTPS in staging and production environments.',
            });
          }
        } catch {
          // Handled by URL schema validation
        }
      }

      if (env.CORS_ALLOWED_ORIGINS.includes('*')) {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ALLOWED_ORIGINS'],
          message: 'Wildcard "*" CORS origin is prohibited in staging and production.',
        });
      }
    }

    // Enforce TLS verification for ALL non-local database URLs across every environment (MED-02)
    for (const [key, url] of [
      ['DATABASE_URL', env.DATABASE_URL],
      ['DIRECT_DATABASE_URL', env.DIRECT_DATABASE_URL],
    ] as const) {
      if (url && !isLocalPostgresHost(url) && /sslmode=(disable|no-verify)/i.test(url)) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} must not disable TLS certificate verification for non-local databases.`,
        });
      }
    }

    if (env.SHADOW_DATABASE_URL) {
      if (!isLocalPostgresHost(env.SHADOW_DATABASE_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['SHADOW_DATABASE_URL'],
          message:
            'SHADOW_DATABASE_URL must target a disposable local PostgreSQL host only. Never point Prisma shadow database at remote Supabase environments.',
        });
      }
      if (
        /sslmode=(disable|no-verify)/i.test(env.SHADOW_DATABASE_URL) &&
        !isLocalPostgresHost(env.SHADOW_DATABASE_URL)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['SHADOW_DATABASE_URL'],
          message: 'SHADOW_DATABASE_URL must not disable TLS for non-local databases.',
        });
      }
    }

    if (env.DIRECT_DATABASE_URL) {
      try {
        const parsedDirect = new URL(env.DIRECT_DATABASE_URL);
        if (
          parsedDirect.hostname.toLowerCase().endsWith('.pooler.supabase.com') &&
          parsedDirect.port === '6543'
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['DIRECT_DATABASE_URL'],
            message:
              'DIRECT_DATABASE_URL must not target the Supabase Supavisor Transaction Pooler (port 6543). Use Direct/Session port 5432.',
          });
        }
      } catch {
        // Handled by URL validation
      }
    }

    if (env.SUPABASE_PROJECT_REF && env.SUPABASE_URL) {
      try {
        const parsedSupa = new URL(env.SUPABASE_URL);
        if (parsedSupa.hostname.toLowerCase() !== `${env.SUPABASE_PROJECT_REF}.supabase.co`) {
          ctx.addIssue({
            code: 'custom',
            path: ['SUPABASE_URL'],
            message: `SUPABASE_URL host must match declared SUPABASE_PROJECT_REF (${env.SUPABASE_PROJECT_REF}.supabase.co).`,
          });
        }
      } catch {
        // Handled by URL validation
      }
    }

    for (const origin of env.CORS_ALLOWED_ORIGINS) {
      if (origin === '*') {
        continue;
      }
      try {
        const parsed = new URL(origin);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          ctx.addIssue({
            code: 'custom',
            path: ['CORS_ALLOWED_ORIGINS'],
            message: `Invalid CORS origin protocol: ${origin}`,
          });
        }
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ALLOWED_ORIGINS'],
          message: `Invalid CORS origin URL: ${origin}`,
        });
      }
    }
  })
  .transform((env) => {
    const isHardenedEnv = env.NODE_ENV === 'staging' || env.NODE_ENV === 'production';
    return {
      ...env,
      // Secure environment-aware default (HIGH-04): disabled by default in staging & production
      SWAGGER_ENABLED: env.SWAGGER_ENABLED ?? !isHardenedEnv,
      // Local in-memory capture is strictly limited to development/test (Phase 03A Section 6)
      INVITATION_DELIVERY_MODE:
        env.INVITATION_DELIVERY_MODE ?? (isHardenedEnv ? 'supabase_admin' : 'local_capture'),
    };
  });

export type AppEnvConfig = z.output<typeof rawEnvSchema>;

export function parseEnv(input: Record<string, unknown>): AppEnvConfig {
  const result = rawEnvSchema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'ENV'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return result.data;
}

export function redactConnectionUrl(url: string | undefined): string {
  if (!url) {
    return 'unconfigured';
  }
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    const port = parsed.port ? `:${parsed.port}` : '';
    const dbName = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    return `${parsed.protocol}//***:***@${host}${port}${dbName}`;
  } catch {
    return '[redacted-invalid-url]';
  }
}
