// Reject stale releases that silently ignore the required environment switches.
// This offline packaging check does not replace the behavioral staging rehearsal.
import { existsSync, globSync, readFileSync } from 'node:fs';
import { builtCountry } from './start-country.mjs';

function contains(pattern, markers) {
  const remaining = new Set(markers);
  for (const file of globSync(pattern)) {
    const source = readFileSync(file, 'utf8');
    for (const marker of remaining) if (source.includes(marker)) remaining.delete(marker);
    if (!remaining.size) return true;
  }
  return false;
}

if (
  process.getuid() === 0 ||
  !existsSync('api/dist/main.js') ||
  !existsSync('web/apps/web/server.js')
) {
  throw new Error('Expected non-root combined runtime.');
}
const edition = builtCountry(readFileSync('web/apps/web/server.js', 'utf8'));
// The offline CI smoke check can also inspect the installed edition with no build argument.
if (process.argv[2] !== undefined && edition !== process.argv[2]) {
  throw new Error('APP_EDITION must match the compiled country application.');
}
const scope =
  edition === 'BD'
    ? ['ERP_PRIVATE_STAGING', 'ERP_PRIVATE_TENANT_ID', 'ERP_PRIVATE_COMPANY_ID']
    : [];
if (
  !contains('api/dist/**/*.js', ['ERP_COMPANY_EDITION', 'platform.company_editions', ...scope]) ||
  !contains('web/apps/web/.next/server/**/*.js', [
    ...scope,
    'ERP_WEB_SESSION_STORE',
    'ERP_WEB_SESSION_REDIS_URL',
    'ERP_WEB_SESSION_ENCRYPTION_KEY',
  ])
) {
  throw new Error('Rebuild the API with edition checks and the web app with shared sessions.');
}
