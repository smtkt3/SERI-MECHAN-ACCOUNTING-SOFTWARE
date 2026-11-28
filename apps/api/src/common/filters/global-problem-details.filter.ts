import {
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import {
  CORRELATION_ID_HEADER,
  createProblemDetails,
  PROBLEM_MEDIA_TYPE,
  type ProblemFieldError,
} from '@erp/contracts';
import { getCurrentCorrelationId, sanitizeOrGenerateCorrelationId } from '@erp/observability';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { DomainRuleViolationError } from '../errors/domain.exception';

@Catch()
export class GlobalProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalProblemDetailsFilter.name);

  constructor(private readonly isProduction: boolean) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<FastifyRequest>();
    const reply = ctx.getResponse<FastifyReply>();

    const correlationId =
      getCurrentCorrelationId() ??
      sanitizeOrGenerateCorrelationId(request.headers[CORRELATION_ID_HEADER]);

    const instance = request.url;

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let title = 'Internal Server Error';
    let slug = 'internal-server-error';
    let code = 'INTERNAL_SERVER_ERROR';
    let detail = 'An unexpected internal error occurred. Contact support with the correlation ID.';
    let errors: ProblemFieldError[] | undefined;

    if (exception instanceof DomainRuleViolationError) {
      status = exception.statusCode;
      title = 'Business Rule Validation Failed';
      slug = exception.slug;
      code = exception.code;
      detail = exception.message;
      errors = exception.fieldErrors;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();
      title = HttpStatus[status]?.replaceAll('_', ' ') ?? 'HTTP Error';
      slug = title.toLowerCase().replaceAll(/\s+/g, '-');
      code = HttpStatus[status] ?? `HTTP_${String(status)}`;

      if (typeof response === 'string') {
        detail = response;
      } else {
        const record = response as { message?: unknown };
        if (typeof record.message === 'string') {
          detail = record.message;
        } else if (Array.isArray(record.message)) {
          detail = record.message.map(String).join('; ');
        } else {
          detail = exception.message;
        }
      }
    } else if (
      typeof exception === 'object' &&
      exception !== null &&
      'statusCode' in exception &&
      typeof (exception as { statusCode?: unknown }).statusCode === 'number'
    ) {
      const fastifyErr = exception as { statusCode: number; message?: string; code?: string };
      status = fastifyErr.statusCode;
      title = HttpStatus[status]?.replaceAll('_', ' ') ?? 'Request Error';
      slug = title.toLowerCase().replaceAll(/\s+/g, '-');
      code = fastifyErr.code ?? `HTTP_${String(status)}`;
      detail = fastifyErr.message ?? 'Request could not be processed.';
    } else {
      const errMessage = exception instanceof Error ? exception.message : 'Unknown error';
      this.logger.error(
        {
          correlationId,
          method: request.method,
          url: instance,
          errorName: exception instanceof Error ? exception.name : 'UnknownError',
          errorMessage: errMessage,
        },
        'Unhandled application exception',
      );
      if (!this.isProduction && exception instanceof Error) {
        detail = exception.message;
      }
    }

    const problem = createProblemDetails({
      slug,
      title,
      status,
      detail,
      instance,
      correlationId,
      code,
      errors,
    });

    void reply
      .status(status)
      .header(CORRELATION_ID_HEADER, correlationId)
      .header('content-type', PROBLEM_MEDIA_TYPE)
      .send(problem);
  }
}
