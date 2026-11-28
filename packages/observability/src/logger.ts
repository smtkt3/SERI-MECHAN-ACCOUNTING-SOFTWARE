import type { AppEnvConfig } from '@erp/config';
import pino, { type Logger, type LoggerOptions } from 'pino';
import { getCorrelationContext } from './correlation-context';
import { LOG_REDACT_CENSOR, LOG_REDACT_PATHS } from './redaction';

export interface CreatePinoOptionsInput {
  readonly serviceName: string;
  readonly environment: AppEnvConfig['NODE_ENV'];
  readonly level: AppEnvConfig['LOG_LEVEL'];
  readonly pretty: boolean;
}

export function createPinoLoggerOptions(input: CreatePinoOptionsInput): LoggerOptions {
  const enablePretty = input.pretty && input.environment === 'development';

  return {
    name: input.serviceName,
    level: input.environment === 'test' ? 'silent' : input.level,
    timestamp: pino.stdTimeFunctions.isoTime,
    base: {
      service: input.serviceName,
      env: input.environment,
    },
    redact: {
      paths: [...LOG_REDACT_PATHS],
      censor: LOG_REDACT_CENSOR,
    },
    mixin() {
      const ctx = getCorrelationContext();
      if (!ctx) {
        return {};
      }
      return {
        correlationId: ctx.correlationId,
        ...(ctx.tenantId ? { tenantId: ctx.tenantId } : {}),
        ...(ctx.companyId ? { companyId: ctx.companyId } : {}),
        ...(ctx.actorId ? { actorId: ctx.actorId } : {}),
      };
    },
    ...(enablePretty
      ? {
          transport: {
            target: 'pino-pretty',
            options: {
              colorize: true,
              singleLine: true,
              translateTime: 'SYS:standard',
            },
          },
        }
      : {}),
  };
}

export function createStructuredLogger(input: CreatePinoOptionsInput): Logger {
  return pino(createPinoLoggerOptions(input));
}
