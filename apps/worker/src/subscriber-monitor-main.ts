import 'reflect-metadata';
import { join } from 'node:path';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { NestFactory } from '@nestjs/core';
import { backupPollInterval, monitorEnvelopeSchema, type MonitorSnapshot } from '@erp/contracts';
import { WorkerAppModule } from './worker-app.module';
import { WorkerRuntimeService } from './worker-runtime.service';
import { checkSubscriber, observe, pollProvider } from './subscriber-monitor';

// Separate desktop entry point. No database, mail, live job queues or .env loading.
async function runDesktopMonitor() {
  const run = process.env.ERP_MONITOR_RUN;
  const local = process.env.LOCALAPPDATA;
  if (!local || !run || !/^[a-f0-9-]{36}$/.test(run) || process.platform !== 'win32')
    throw Error('Desktop profile required');
  const directory = join(local, 'Seri Mechan Accounting', 'Subscriber CLI');
  const active = async () => {
    if ((await readFile(join(directory, 'monitor-run'), 'utf8')).trim() !== run) return false;
    const pid = (await readFile(join(directory, 'console.pid'), 'utf8')).trim();
    if (!/^[1-9]\d{0,9}$/.test(pid)) return false;
    try {
      process.kill(Number.parseInt(pid, 10), 0);
      return true;
    } catch {
      return false;
    }
  };
  if (!(await active())) return;
  const app = await NestFactory.createApplicationContext(
    WorkerAppModule.registerFromRawEnv({
      NODE_ENV: 'development',
      WORKER_MODE: 'standby',
      HOST: '127.0.0.1',
      WORKER_HEALTH_PORT: 0,
      LOG_LEVEL: 'silent',
    }),
    { logger: false },
  );
  const runtime = app.get(WorkerRuntimeService);
  const started = new Date().toISOString();
  const snapshot: MonitorSnapshot = {
    started,
    heartbeat: started,
    provider: null,
    siteMs: null,
    changes: [],
  };
  const output = join(directory, 'monitor.json');
  const stage = join(directory, run + '.tmp');
  try {
    while (await active()) {
      const summary = runtime.getSummary();
      if (summary.status !== 'standby' || summary.databaseConfigured || summary.redisConfigured)
        break;
      const prior = snapshot.provider;
      const refresh =
        !prior ||
        Date.now() - Date.parse(prior.checkedAt) >=
          (prior.status === 'unavailable' ? 5 * 60000 : backupPollInterval);
      const [site, provider] = await Promise.all([
        checkSubscriber(),
        refresh ? pollProvider(directory) : prior,
      ]);
      observe(snapshot, site, provider, new Date());
      if (!(await active())) break;
      await writeFile(stage, JSON.stringify(monitorEnvelopeSchema.parse({ run, snapshot })), {
        mode: 0o600,
      });
      await rename(stage, output);
      await delay(30000);
    }
  } finally {
    await app.close();
  }
}

void runDesktopMonitor().catch(() => {
  process.stderr.write('Desktop monitoring stopped. Check the local worker and profile.\n');
  process.exitCode = 1;
});
