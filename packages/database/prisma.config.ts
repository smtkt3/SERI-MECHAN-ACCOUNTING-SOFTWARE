import 'dotenv/config';
import { defineConfig } from 'prisma/config';

/**
 * Authoritative Prisma 7 CLI Configuration (ADR-005, ADR-013, ADR-015).
 *
 * - Controlled migrations strictly target DIRECT_DATABASE_URL (port 5432, dedicated migration role),
 *   NEVER the Supavisor transaction pooler (port 6543).
 * - Runtime application traffic uses DATABASE_URL via @prisma/adapter-pg + pg.Pool.
 * - NEVER run `prisma db push` against staging/production or `prisma migrate reset` against shared DBs.
 */
const directUrl =
  process.env.DIRECT_DATABASE_URL ??
  'postgresql://placeholder:placeholder@localhost:5432/travel_erp_placeholder';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: directUrl,
  },
});
