import { IncomingMessage } from 'node:http';
import fastifyCors from '@fastify/cors';
import fastifyHelmet from '@fastify/helmet';
import fastifyRateLimit, { normalizeIP } from '@fastify/rate-limit';
import { VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { loadEnvConfig, parseEnv, type AppEnvConfig } from '@erp/config';
import {
  BRANCH_ID_HEADER,
  COMPANY_ID_HEADER,
  CORRELATION_ID_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  TENANT_ID_HEADER,
} from '@erp/contracts';
import { runWithCorrelationContext, sanitizeOrGenerateCorrelationId } from '@erp/observability';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { RuntimeMetrics } from './core/runtime-metrics';
import type { AuthenticatedFastifyRequest } from './core/tenancy/authenticated-context';
import { GlobalProblemDetailsFilter } from './common/filters/global-problem-details.filter';
import { RequestTimingInterceptor } from './common/interceptors/request-timing.interceptor';
import { ApiConfigService } from './config/api-config.service';

export interface CreateApiAppOptions {
  readonly envOverrides?: Record<string, unknown>;
}

const SWAGGER_DOCS_CSP =
  "default-src 'self'; base-uri 'self'; font-src 'self' https: data:; form-action 'self'; frame-ancestors 'none'; img-src 'self' data: validator.swagger.io; object-src 'none'; script-src 'self' 'unsafe-inline'; script-src-attr 'none'; style-src 'self' 'unsafe-inline'";

/**
 * Bootstraps the NestJS 12 + Fastify 5 API application with hardened Phase 01B controls:
 * - Validated environment configuration (single parse feeding Fastify adapter & Nest DI).
 * - Unified correlation ID across Fastify `req.id`, AsyncLocalStorage, Pino logs, and HTTP headers (MED-05).
 * - Strict global Helmet CSP (NO global 'unsafe-inline'); Swagger-only CSP scoped strictly to /api/docs (HIGH-04).
 * - Bounded proxy trust (`TRUST_PROXY` validated; unrestricted `true` prohibited) & health-liveness rate-limit exemption (MED-03).
 * - Explicit Fastify connection/request/keep-alive timeouts (LOW-03).
 */
export async function createApiApplication(
  options?: CreateApiAppOptions,
): Promise<NestFastifyApplication> {
  const validatedEnv: AppEnvConfig = options?.envOverrides
    ? parseEnv(options.envOverrides)
    : loadEnvConfig();

  const rawTrustProxy = validatedEnv.TRUST_PROXY;
  const trustProxy =
    typeof rawTrustProxy === 'number'
      ? (_address: string, hop: number): boolean => hop < rawTrustProxy
      : rawTrustProxy;

  const adapter = new FastifyAdapter({
    trustProxy,
    bodyLimit: 1_048_576, // 1 MiB strict JSON ceiling; large documents upload via signed Storage URLs
    connectionTimeout: validatedEnv.HTTP_CONNECTION_TIMEOUT_MS,
    requestTimeout: validatedEnv.HTTP_REQUEST_TIMEOUT_MS,
    keepAliveTimeout: validatedEnv.HTTP_KEEP_ALIVE_TIMEOUT_MS,
    genReqId: (req: IncomingMessage): string => {
      const rawHeader = req.headers[CORRELATION_ID_HEADER];
      return sanitizeOrGenerateCorrelationId(Array.isArray(rawHeader) ? rawHeader[0] : rawHeader);
    },
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(validatedEnv),
    adapter,
    { bufferLogs: true },
  );

  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();

  const config = app.get(ApiConfigService);
  const fastifyInstance = app.getHttpAdapter().getInstance();
  const metrics = app.get(RuntimeMetrics);
  fastifyInstance.addHook('onResponse', (request, reply, done) => {
    const ctx = (request as AuthenticatedFastifyRequest).authContext;
    const template = request.routeOptions.url;
    if (ctx && template)
      metrics.request(
        ctx,
        request.method,
        template,
        reply.statusCode,
        reply.elapsedTime,
        request.id,
      );
    done();
  });

  // Propagate the unified Fastify request ID in AsyncLocalStorage across the full request lifecycle
  fastifyInstance.addHook('onRequest', (request, reply, done) => {
    const correlationId = request.id;
    void reply.header(CORRELATION_ID_HEADER, correlationId);
    runWithCorrelationContext({ correlationId }, () => {
      done();
    });
  });

  // Strict global security headers — NEVER weaken global CSP for Swagger UI (HIGH-04)
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'"],
      },
    },
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });

  // Scope Swagger UI inline script/style CSP exception strictly to /api/docs routes when enabled
  if (config.swaggerEnabled) {
    fastifyInstance.addHook('onSend', (request, reply, payload, done) => {
      if (request.url === '/api/docs' || request.url.startsWith('/api/docs/')) {
        void reply.header('content-security-policy', SWAGGER_DOCS_CSP);
      }
      done(null, payload);
    });
  }

  const allowedOrigins = new Set(config.corsAllowedOrigins);
  await app.register(fastifyCors, {
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      if (allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'authorization',
      'content-type',
      CORRELATION_ID_HEADER,
      IDEMPOTENCY_KEY_HEADER,
      TENANT_ID_HEADER,
      COMPANY_ID_HEADER,
      BRANCH_ID_HEADER,
    ],
    exposedHeaders: [CORRELATION_ID_HEADER],
    credentials: true,
    maxAge: 600,
  });

  await app.register(fastifyRateLimit, {
    max: config.rateLimitMax,
    timeWindow: config.rateLimitWindowMs,
    // Many workspace reads share one proxy address. Keep the original per-IP
    // command budget independent of page loads and probes. Only registered
    // route families can select a read bucket, never IDs, headers or queries.
    keyGenerator: (request) => {
      const ip = normalizeIP(request.ip);
      const family =
        request.method === 'GET' &&
        /^\/api\/v1\/(me|companies|travel|accounting|business|operations|assets|health)(?:\/|$)/.exec(
          request.routeOptions.url ?? '',
        )?.[1];
      return family ? ip + '|read|' + family : ip;
    },
    // Exempt lightweight zero-DB liveness probes from general API rate limits (MED-03)
    allowList: (request) =>
      request.url === '/api/v1/health/live' || request.url.startsWith('/api/v1/health/live?'),
  });

  // Once the request body has arrived, allow an active handler the bounded
  // request budget. The shorter idle connection limit can otherwise cut off
  // a journal response while the database is still completing the transaction.
  fastifyInstance.addHook('preHandler', (request, _reply, done) => {
    if (request.raw instanceof IncomingMessage)
      request.raw.setTimeout(validatedEnv.HTTP_REQUEST_TIMEOUT_MS);
    done();
  });

  app.setGlobalPrefix('api');
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });

  app.useGlobalFilters(new GlobalProblemDetailsFilter(config.isHardenedEnv));
  app.useGlobalInterceptors(new RequestTimingInterceptor());

  if (config.swaggerEnabled) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Enterprise Travel Accounting ERP API')
      .setDescription(
        'Phase 01B Enterprise Backend Foundation (NestJS 12 + Fastify 5) for Seri Mechan Travel Sdn. Bhd. and multi-tenant Malaysian travel agency SaaS operations.',
      )
      .setVersion('0.1.0')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Supabase Auth access JWT (verified via JWKS in Phase 03 IAM)',
        },
        'supabase-jwt',
      )
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document, {
      jsonDocumentUrl: 'api/docs-json',
    });
  }

  return app;
}
