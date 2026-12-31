import {
  staffChatResponseSchema,
  type StaffChatRequest,
  type StaffChatResponse,
} from '@erp/contracts';
import type { Column } from '../../shared/activity-chart';
import type { WorkspaceScope } from '@/entities/workspace';
import { erp } from '@/shared/api';

// The shell supplies a scoped transport. Each channel owns its own inputs and
// history. A future assistant gets only the question deliberately sent to it.
export interface ChatChannel<Kind extends string, Command extends { channel: Kind }, Result> {
  readonly kind: Kind;
  exchange(command: Command, signal: AbortSignal): Promise<Result>;
}
export type SeriAiChannel = ChatChannel<
  'seri-ai',
  { channel: 'seri-ai'; question: string },
  {
    answer: string;
    bars?: Column[];
    chartTitle?: string;
    sources: readonly { label: string; report: string }[];
  }
>;
export type StaffChannel = ChatChannel<'staff', StaffChatRequest, StaffChatResponse>;
export function staffChannel({
  generation,
  scope,
}: Pick<WorkspaceScope, 'generation' | 'scope'>): StaffChannel {
  return {
    kind: 'staff',
    async exchange(body, signal) {
      const result = await erp<unknown>(
        generation,
        'operations/chat',
        scope,
        {},
        { method: 'POST', body, signal },
      );
      return staffChatResponseSchema.parse(result);
    },
  };
}
