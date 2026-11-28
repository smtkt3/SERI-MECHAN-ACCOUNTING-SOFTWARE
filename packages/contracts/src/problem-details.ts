import { z } from 'zod';

export const ProblemFieldErrorSchema = z.object({
  field: z.string().min(1),
  code: z.string().min(1),
  message: z.string().min(1),
});

export type ProblemFieldError = z.infer<typeof ProblemFieldErrorSchema>;

export const ProblemDetailsSchema = z.object({
  type: z.url(),
  title: z.string().min(1),
  status: z.number().int().min(400).max(599),
  detail: z.string().min(1),
  instance: z.string().min(1),
  correlationId: z.string().min(1),
  timestamp: z.iso.datetime(),
  code: z.string().min(1),
  errors: z.array(ProblemFieldErrorSchema).optional(),
});

export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;

export const PROBLEM_BASE_URI = 'https://erp.serimechan.com/problems';

export interface CreateProblemDetailsInput {
  slug: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  correlationId: string;
  code: string;
  errors?: ProblemFieldError[];
}

export function createProblemDetails(input: CreateProblemDetailsInput): ProblemDetails {
  return {
    type: `${PROBLEM_BASE_URI}/${input.slug}`,
    title: input.title,
    status: input.status,
    detail: input.detail,
    instance: input.instance,
    correlationId: input.correlationId,
    timestamp: new Date().toISOString(),
    code: input.code,
    ...(input.errors && input.errors.length > 0 ? { errors: input.errors } : {}),
  };
}
