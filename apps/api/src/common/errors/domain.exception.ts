import type { ProblemFieldError } from '@erp/contracts';

export class DomainRuleViolationError extends Error {
  readonly statusCode: number;
  readonly slug: string;
  readonly code: string;
  readonly fieldErrors?: ProblemFieldError[];

  constructor(params: {
    readonly message: string;
    readonly code: string;
    readonly slug?: string;
    readonly statusCode?: number;
    readonly fieldErrors?: ProblemFieldError[];
  }) {
    super(params.message);
    this.name = 'DomainRuleViolationError';
    this.code = params.code;
    this.slug = params.slug ?? 'domain-rule-violation';
    this.statusCode = params.statusCode ?? 422;
    this.fieldErrors = params.fieldErrors;
  }
}
