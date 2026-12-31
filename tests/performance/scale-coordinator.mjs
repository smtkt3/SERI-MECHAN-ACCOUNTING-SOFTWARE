import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';

// Prepare the admin database before launching the two coordinated k6 waves.
// This is the disposable admin HTTP integration fixture, never the live BFF.
export async function adminWave(stage, log) {
  const nonce = randomUUID();
  const directory = join(tmpdir(), 'sm-admin-' + nonce);
  const proc = spawn(
    process.execPath,
    [
      resolve('node_modules/vitest/vitest.mjs'),
      'run',
      '--config',
      'tests/performance/admin-vitest.config.ts',
    ],
    {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1', CI: 'true', SM_ADMIN_GATE: nonce },
    },
  );
  // Limit diagnostics to stable error categories, never an HTTP body or SQL.
  const causes = new Set();
  const classify = (line) => {
    for (const hint of [
      'ECONNREFUSED',
      'ETIMEDOUT',
      'P2024',
      'P2028',
      'Module not found',
      'Cannot find module',
      'AssertionError',
      'timeout',
      'connection terminated',
      'Error: Failed',
      'connect E',
      'ENOENT',
      'not found',
      'health check',
      'expected 5',
      'expected 4',
    ])
      if (line.includes(hint)) causes.add(hint);
  };
  createInterface({ input: proc.stderr }).on('line', classify);
  let exited = false,
    summary,
    unchanged = false,
    removed = false;
  const done = new Promise((resolveExit) => {
    proc.once('error', () => {
      exited = true;
      resolveExit(-1);
    });
    proc.once('close', (code) => {
      exited = true;
      resolveExit(code);
    });
  });
  const lines = createInterface({ input: proc.stdout });
  lines.on('line', (line) => {
    classify(line);
    const match = line.match(/ADMIN (\{.*\})$/);
    if (!match) return;
    let item;
    try {
      item = JSON.parse(match[1]);
    } catch {
      return;
    }
    if (item.requests) summary = item;
    if (item.unchanged) unchanged = true;
    if (item.removed) removed = true;
    log('ADMIN', { stage, ...item });
  });
  const end = Date.now() + 360000;
  while (!exited && Date.now() < end) {
    if (
      await access(join(directory, 'ready')).then(
        () => true,
        () => false,
      )
    )
      return {
        signal: (at) =>
          writeFile(join(directory, 'start'), String(at), { flag: 'wx', mode: 0o600 }),
        result: async () => {
          const code = await done;
          if (code !== 0) log('ADMIN', { stage, code, causes: [...causes], unchanged, removed });
          return { code, unchanged, removed, summary };
        },
      };
    await delay(250);
  }
  log('ADMIN', { stage, startupExit: await done, causes: [...causes] });
  throw Error('Admin rehearsal exited or could not synchronize. Check the standalone admin test.');
}
