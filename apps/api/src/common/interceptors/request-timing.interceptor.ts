import { requestRoute } from '../request-route';
import {
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { CORRELATION_ID_HEADER } from '@erp/contracts';
import { getCurrentCorrelationId } from '@erp/observability';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { type Observable, tap } from 'rxjs';

@Injectable()
export class RequestTimingInterceptor implements NestInterceptor {
  private readonly logger = new Logger(RequestTimingInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const startedAt = performance.now();
    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const correlationId = getCurrentCorrelationId();

    if (correlationId) {
      void reply.header(CORRELATION_ID_HEADER, correlationId);
    }

    return next.handle().pipe(
      tap(() => {
        const durationMs = Math.round((performance.now() - startedAt) * 100) / 100;
        this.logger.debug(
          {
            method: request.method,
            url: requestRoute(request),
            statusCode: reply.statusCode,
            durationMs,
            correlationId,
          },
          'HTTP request completed',
        );
      }),
    );
  }
}
