import { z } from 'zod';
export const PasswordResetRequestSchema = z.strictObject({
  origin: z
    .url()
    .max(250)
    .refine((value) => new URL(value).origin === value),
});
export type PasswordResetRequest = z.infer<typeof PasswordResetRequestSchema>;
