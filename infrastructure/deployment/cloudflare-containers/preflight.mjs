// Offline. No environment, secrets, external requests or account CLI calls.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { stagingProject } from './profile.mjs';

process.stdout.write(
  'Private MY staging only. Requires verified synthetic MY company binding, session Redis, database TLS, Access and Supabase Auth checks.\n',
);
process.stdout.write(
  'Excluded: admin, BD, hosted subscriptions, privileged staff invitations, queue processing, public DNS and production traffic.\n',
);
try {
  const template = readFileSync(new URL('./wrangler.template.json', import.meta.url), 'utf8');
  const candidate = JSON.parse(readFileSync(process.argv[2] === '-' ? 0 : process.argv[2], 'utf8'));
  const account = candidate.containers[0].images.base.image.split('/')[1];
  const { ACCESS_ISSUER, ACCESS_AUDIENCE, STAGING_PROJECT, RELEASE } = candidate.vars;
  const team = /^https:\/\/([a-z0-9-]+)\.cloudflareaccess\.com$/.exec(ACCESS_ISSUER)?.[1];
  if (
    !team ||
    !/^[a-f0-9]{32}$/.test(account) ||
    !/^[a-f0-9]{64}$/.test(ACCESS_AUDIENCE) ||
    !/^[a-f0-9]{64}$/.test(RELEASE) ||
    !stagingProject(STAGING_PROJECT)
  )
    throw new Error();
  const expected = JSON.parse(
    template
      .replace('<TEAM>', team)
      .replace('<STAGING_APPLICATION_AUD>', ACCESS_AUDIENCE)
      .replace('<ISOLATED_STAGING_PROJECT>', STAGING_PROJECT)
      .replace('<ACCOUNT_ID>', account)
      .replaceAll('<IMAGE_DIGEST>', RELEASE),
  );
  if (!isDeepStrictEqual(candidate, expected)) throw new Error();
  process.stdout.write(
    'Private configuration shape and matching release digest verified offline. Online checks remain pending.\n',
  );
} catch {
  process.stderr.write(
    'Blocked: supply a rendered private Wrangler JSON file matching the reviewed template with all placeholders resolved and no credentials.\n',
  );
  process.exitCode = 1;
}
