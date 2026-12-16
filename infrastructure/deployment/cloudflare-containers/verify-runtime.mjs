// Reject stale releases that silently ignore the required environment switches.
// This offline packaging check does not replace the behavioral staging rehearsal.
import { existsSync, globSync, readFileSync } from 'node:fs';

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
if (
  !contains('api/dist/**/*.js', ['ERP_COMPANY_EDITION', 'platform.company_editions']) ||
  !contains('web/apps/web/.next/server/**/*.js', [
    'ERP_WEB_SESSION_STORE',
    'ERP_WEB_SESSION_REDIS_URL',
    'ERP_WEB_SESSION_ENCRYPTION_KEY',
  ])
) {
  throw new Error('Rebuild the API with edition checks and the web app with shared sessions.');
}
