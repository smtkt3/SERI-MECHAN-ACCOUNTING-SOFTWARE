// Execute from the repository root on an isolated, prebuilt Linux runner.
// No remote destinations, live credentials, uploads, SSH or container pruning.
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function checkEnvironment(env) {
  for (const [key, value] of Object.entries(env)) {
    if (
      value &&
      /^(?:.*DATABASE_URL|PGHOST|PGSERVICE|PGPASSWORD|DOCKER_HOST|DOCKER_CONTEXT|TESTCONTAINERS_.*OVERRIDE|DOTENV_CONFIG_PATH|NODE_PATH|NODE_OPTIONS|SM_SCALE_.*|SM_ADMIN_GATE|SUPABASE_.*|ERP_.*|PLATFORM_TEST_.*)$/i.test(
        key,
      )
    )
      throw Error('Use a clean dedicated runner without ' + key);
  }
}

export function workerProfile(host) {
  assert.equal(host.platform, 'linux', 'Requires a dedicated Linux host');
  assert.match(host.socket, /^unix:\/\/\/(?:var\/run|run)\/docker\.sock$/);
  assert.equal(host.active, '', 'Use an idle Docker host. Existing containers are never stopped.');
  assert.ok(
    Number.isSafeInteger(host.cpu) && host.cpu >= 16 && host.memory >= 30 * 1024 ** 3,
    'This dedicated profile reserves 16 CPUs and expects a 32 GiB class host',
  );
  return {
    MY: { db: '0-3', api: '8-9', generator: '12' },
    BD: { db: '4-7', api: '10-11', generator: '13' },
  };
}
export function preflight(docker) {
  checkEnvironment(process.env);
  assert.equal(process.platform, 'linux', 'Requires a dedicated Linux host');
  const socket = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}');
  assert.ok(
    ['unix:///var/run/docker.sock', 'unix:///run/docker.sock'].includes(socket),
    'Local Linux Docker engine required',
  );
  const [cpu, memory] = docker('info', '--format', '{{.NCPU}}|{{.MemTotal}}')
    .split('|')
    .map(Number);
  const profile = workerProfile({
    platform: process.platform,
    cpu,
    memory,
    socket,
    active: docker('ps', '-q'),
  });
  assert.ok(
    existsSync('apps/api/dist/core/database/fair-admission.js'),
    'Build the workspace API first',
  );
  const images = Object.fromEntries(
    [
      'postgres:17.12-alpine',
      'postgres:17-alpine',
      'grafana/k6:1.4.2',
      'sm-scale-api:rehearsal',
    ].map((tag) => [tag, docker('image', 'inspect', '--format', '{{.Id}}', tag)]),
  );
  for (const digest of Object.values(images)) assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  const lock = createHash('sha256').update(readFileSync('pnpm-lock.yaml')).digest('hex');
  process.stdout.write(
    'QA ' + JSON.stringify({ cpu, memory, profile, images, lock, node: process.version }) + '\n',
  );
  return profile;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.ok(
    process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === '--check'),
    'Only --check is supported',
  );
  checkEnvironment(process.env);
  assert.equal(process.platform, 'linux', 'Requires a dedicated Linux host');
  const docker = (...args) =>
    execFileSync('docker', args, {
      encoding: 'utf8',
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  if (process.argv.includes('--check')) preflight(docker);
  else {
    const result = spawnSync(
      process.execPath,
      [
        'tests/performance/local-money-load.mjs',
        '--scale',
        '--fresh',
        '--peak',
        '--mixed',
        '--with-admin',
        '--dedicated',
      ],
      { stdio: 'inherit' },
    );
    process.exitCode = result.status ?? 1;
  }
}
