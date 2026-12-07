import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyRuntimeImages } from './owned-image-smoke.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const [mode, destinationArg] = process.argv.slice(2);
if (!['build', 'smoke'].includes(mode) || !destinationArg)
  throw Error('Usage: node tests/release/production-images.mjs build|smoke EVIDENCE_DIRECTORY');
const destination = resolve(destinationArg);
mkdirSync(destination, { recursive: true });
const services = ['api', 'worker', 'web'];
const files = [];
const hash = (b) => createHash('sha256').update(b).digest('hex');
const skip = new Set([
  'node_modules',
  'dist',
  '.next',
  '.turbo',
  'generated',
  'test',
  'tests',
  'e2e',
  'coverage',
  'test-results',
  'playwright-report',
]);
function add(key) {
  const absolute = resolve(root, key);
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    if (
      skip.has(entry.name) ||
      entry.name.startsWith('.env') ||
      entry.name.startsWith('.tmp-') ||
      /(?:\.tsbuildinfo|\.pem|\.key|\.log)$/.test(entry.name) ||
      entry.name === 'next-env.d.ts'
    )
      continue;
    const name = key + '/' + entry.name;
    if (entry.isDirectory()) add(name);
    else if (entry.isFile()) files.push(name);
  }
}
for (const key of ['apps', 'packages', 'infrastructure/docker']) add(key);
files.push(
  '.dockerignore',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
  'tsconfig.json',
  'turbo.json',
);
files.sort();
const currentInputs = files.map((file) => ({
  file,
  sha256: hash(readFileSync(resolve(root, file))),
}));
const manifest =
  mode === 'smoke'
    ? JSON.parse(readFileSync(resolve(destination, 'production-inputs.json'), 'utf8'))
    : currentInputs;
const migration = manifest.filter((row) =>
  /^packages\/database\/prisma\/migrations\/[^/]+\/migration\.sql$/.test(row.file),
);
const sourceDigest = hash(JSON.stringify(manifest)),
  migrationDigest = hash(JSON.stringify(migration));
const labelPrefix = 'org.serimechan.erp.';
const labels = {
  [labelPrefix + 'production-input.sha256']: sourceDigest,
  [labelPrefix + 'migrations.sha256']: migrationDigest,
};
const tags = Object.fromEntries(
  services.map((s) => [s, 'seri-debug09-' + s + ':' + sourceDigest.slice(0, 16)]),
);
const outcome = {
  runId: randomUUID(),
  phase: mode,
  start: new Date().toISOString(),
  sourceDigest,
  currentInputs: hash(JSON.stringify(currentInputs)),
  migrationDigest,
  labels,
  tags,
  services: {},
  passed: false,
};
const tempBase = resolve(tmpdir()),
  temp = mkdtempSync(resolve(tempBase, 'erp-image-proof-'));
function checkedTempCleanup() {
  const path = resolve(temp);
  if (dirname(path) !== tempBase || !relative(tempBase, path).startsWith('erp-image-proof-'))
    throw Error('Unexpected fixture path');
  rmSync(path, { recursive: true, force: true });
}
try {
  writeFileSync(resolve(destination, 'production-inputs.json'), JSON.stringify(manifest, null, 2));
  writeFileSync(
    resolve(destination, 'production-migrations.json'),
    JSON.stringify(migration, null, 2),
  );
  if (mode === 'build') {
    for (const row of manifest) {
      const copy = resolve(temp, row.file);
      mkdirSync(dirname(copy), { recursive: true });
      cpSync(resolve(root, row.file), copy);
      assert.equal(hash(readFileSync(copy)), row.sha256);
    }
    for (const service of services) {
      const log = resolve(destination, 'docker-build-' + service + '-' + outcome.runId + '.log'),
        fd = openSync(log, 'w');
      const args = [
        'build',
        '--progress=plain',
        '--file',
        'infrastructure/docker/' + service + '.Dockerfile',
        ...Object.entries(labels).flatMap(([k, v]) => ['--label', k + '=' + v]),
        '--tag',
        tags[service],
        '.',
      ];
      let build;
      try {
        build = spawnSync('docker', args, {
          cwd: temp,
          stdio: ['ignore', fd, fd],
          windowsHide: true,
        });
      } finally {
        closeSync(fd);
      }
      outcome.services[service] = {
        command: ['docker', ...args],
        code: build.status,
        logSha256: hash(readFileSync(log)),
      };
      assert.equal(
        build.status,
        0,
        service + ' image build failed; see the corresponding Docker build log',
      );
      const image = spawnSync(
        'docker',
        ['image', 'inspect', tags[service], '--format', '{{.Id}}'],
        { encoding: 'utf8', windowsHide: true },
      );
      assert.equal(image.status, 0);
      outcome.services[service].id = image.stdout.trim();
    }
  } else {
    outcome.services = await verifyRuntimeImages({ root, temp, tags, labels, migration, hash });
  }
  outcome.passed = true;
} catch (error) {
  outcome.failure = String(error.message).split('\n')[0].slice(0, 220);
  throw error;
} finally {
  outcome.end = new Date().toISOString();
  writeFileSync(
    resolve(destination, mode + '-' + outcome.runId + '.json'),
    JSON.stringify(outcome, null, 2),
  );
  checkedTempCleanup();
}
process.stdout.write(mode + ' completed for ' + sourceDigest + '\n');
