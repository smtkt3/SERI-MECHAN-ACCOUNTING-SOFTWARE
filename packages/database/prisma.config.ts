import 'dotenv/config';
import { defineConfig } from 'prisma/config';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres', 'postgres-test']);

function isLocalHostUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const rawHost = parsed.hostname.toLowerCase();
    const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
    return LOCAL_HOSTS.has(host);
  } catch {
    return false;
  }
}

/**
 * Authoritative Prisma 7 CLI Configuration (Phase 02, ADR-005, ADR-013, ADR-015).
 *
 * - Multi-file schema folder: `prisma/` (`schema.prisma` + `models/*.prisma`).
 * - Controlled migrations strictly target DIRECT_DATABASE_URL (port 5432, non-superuser `erp_migrator`),
 *   NEVER the Supavisor transaction pooler (port 6543).
 * - Optional SHADOW_DATABASE_URL is strictly restricted to disposable local PostgreSQL hosts only
 *   and refuses to target remote Supabase databases.
 * - Runtime application traffic uses DATABASE_URL via @prisma/adapter-pg + pg.Pool (`erp_app_runtime`).
 * - NEVER run `prisma db push` against staging/production or `prisma migrate reset` against shared DBs.
 */
const directUrl =
  process.env.DIRECT_DATABASE_URL ??
  'postgresql://erp_migrator:placeholder@localhost:5432/travel_erp_placeholder';

if (process.env.DIRECT_DATABASE_URL) {
  const parsedDirect = new URL(process.env.DIRECT_DATABASE_URL);
  if (
    parsedDirect.hostname.toLowerCase().endsWith('.pooler.supabase.com') &&
    parsedDirect.port === '6543'
  ) {
    throw new Error(
      'DIRECT_DATABASE_URL must not target the Supabase Supavisor Transaction Pooler (port 6543). Use Direct/Session port 5432.',
    );
  }
}

const rawShadowUrl = process.env.SHADOW_DATABASE_URL?.trim();
const shadowUrl = rawShadowUrl && rawShadowUrl.length > 0 ? rawShadowUrl : undefined;
if (shadowUrl && !isLocalHostUrl(shadowUrl)) {
  throw new Error(
    'SHADOW_DATABASE_URL must target a disposable local PostgreSQL host only. Never target remote Supabase as a shadow database.',
  );
}

export default defineConfig({
  schema: 'prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: directUrl,
    ...(shadowUrl ? { shadowDatabaseUrl: shadowUrl } : {}),
  },
});
