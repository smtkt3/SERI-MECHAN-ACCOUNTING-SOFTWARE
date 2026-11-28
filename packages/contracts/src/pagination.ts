import { z } from 'zod';

export const SortDirectionSchema = z.enum(['asc', 'desc']).default('desc');
export type SortDirection = z.infer<typeof SortDirectionSchema>;

export const CursorPaginationQuerySchema = z.object({
  cursor: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type CursorPaginationQuery = z.infer<typeof CursorPaginationQuerySchema>;

export const OffsetPaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type OffsetPaginationQuery = z.infer<typeof OffsetPaginationQuerySchema>;

export interface CursorPaginatedResult<TItem> {
  readonly items: readonly TItem[];
  readonly pageInfo: {
    readonly limit: number;
    readonly hasMore: boolean;
    readonly nextCursor: string | null;
  };
}
