import { z } from 'zod';

export const problem = z.object({
  code: z.string().optional(),
  correlationId: z.string().optional(),
  detail: z.string().optional(),
  errors: z
    .array(
      z.object({
        field: z.string().optional(),
        path: z.union([z.string(), z.array(z.union([z.string(), z.number()]))]).optional(),
        message: z.string().optional(),
      }),
    )
    .optional(),
});

export class ApiError extends Error {
  fieldIssuesShown = false;
  constructor(
    readonly status: number,
    readonly code: string,
    readonly correlation?: string,
    readonly issues?: z.output<typeof problem>['errors'],
    readonly detail?: string,
  ) {
    super(code);
  }
}
