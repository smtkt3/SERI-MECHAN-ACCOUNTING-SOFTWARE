import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createApiApplication } from './app.factory';
import { ApiConfigService } from './config/api-config.service';

async function bootstrap(): Promise<void> {
  const app = await createApiApplication();
  const config = app.get(ApiConfigService);
  const logger = new Logger('Bootstrap');

  await app.listen(config.port, config.host);
  const url = await app.getUrl();

  logger.log(
    {
      url,
      adapter: 'fastify',
      environment: config.nodeEnv,
      swaggerUrl: config.swaggerEnabled ? `${url}/api/docs` : 'disabled',
    },
    'Enterprise Travel Accounting ERP API started',
  );
}

void bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`Fatal API startup error: ${message}\n`);
  process.exit(1);
});
