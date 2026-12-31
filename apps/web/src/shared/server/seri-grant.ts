import { accessPolicySchema, allowsSection } from '@erp/contracts';
import { z } from 'zod';
const capabilities = z.object({
  permissions: z.array(z.string()),
  sectionAccess: accessPolicySchema
    .safeExtend({
      version: z.int(),
      branchKey: z.string().optional(),
      branchIds: z.array(z.string()).optional(),
      receiptCollection: z.boolean().optional(),
    })
    .optional(),
});
export function hasAssistantAccess(value: unknown) {
  const parsed = capabilities.safeParse(value);
  if (!parsed.success) return false;
  const { permissions, sectionAccess } = parsed.data;
  return (
    permissions.includes('travel.reporting.read') &&
    allowsSection(sectionAccess, '/ticket-dashboard') &&
    allowsSection(sectionAccess, '/chat')
  );
}
