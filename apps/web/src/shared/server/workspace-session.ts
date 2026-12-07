import { cache } from 'react';
import { currentSession } from './session';

// A single verification per server render. Client boundaries only need the generation.
export const readWorkspaceSession = cache(
  async (): Promise<{ generation: string } | null | 'unavailable'> => {
    try {
      const session = await currentSession();
      return session ? { generation: session.generation } : null;
    } catch {
      return 'unavailable';
    }
  },
);
