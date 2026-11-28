import { Injectable, type PipeTransform } from '@nestjs/common';
import type { ProblemFieldError } from '@erp/contracts';
import type { ZodType } from 'zod';
import { DomainRuleViolationError } from '../errors/domain.exception';

@Injectable()
export class ZodValidationPipe<TOutput> implements PipeTransform<unknown, TOutput> {
  constructor(private readonly schema: ZodType<TOutput>) {}

  transform(value: unknown): TOutput {
    const result = this.schema.safeParse(value);
    if (result.success) {
      return result.data;
    }

    const fieldErrors: ProblemFieldError[] = result.error.issues.map((issue) => ({
      field: issue.path.length > 0 ? issue.path.join('.') : 'body',
      code: issue.code.toUpperCase(),
      message: issue.message,
    }));

    throw new DomainRuleViolationError({
      message: 'One or more request fields failed schema validation.',
      code: 'VALIDATION_ERROR',
      slug: 'validation-error',
      statusCode: 422,
      fieldErrors,
    });
  }
}
