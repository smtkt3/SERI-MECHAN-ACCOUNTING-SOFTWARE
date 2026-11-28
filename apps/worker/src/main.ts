import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadEnvConfig } from '@erp/config';
import { WorkerAppModule } from './worker-app.module';

async function bootstrapWorker(): Promise<void> {
  const isSmokeFlag = process.argv.includes('--smoke');
  const baseEnv = loadEnvConfig();
  const effectiveEnv = isSmokeFlag ? { ...baseEnv, WORKER_MODE: 'smoke' as const } : baseEnv;

  const app = await NestFactory.createApplicationContext(WorkerAppModule.register(effectiveEnv), {
    logger: ['error', 'warn'],
  });

  app.enableShutdownHooks();

  if (effectiveEnv.WORKER_MODE === 'smoke') {
    await app.close();
    process.exit(0);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stderr.write(`Received ${signal}; shutting down worker gracefully...\n`);
    try {
      await app.close();
      process.exit(0);
    } catch (error: unknown) {
      const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
      process.stderr.write(`Worker shutdown error: ${message}\n`);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

void bootstrapWorker().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`Fatal Worker startup error: ${message}\n`);
  process.exit(1);
});
