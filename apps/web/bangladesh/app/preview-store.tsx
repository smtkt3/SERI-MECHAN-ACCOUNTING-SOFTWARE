'use client';
import {
  createContext,
  useContext,
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from 'react';
export type Values = Record<string, string>;
export interface Draft {
  id: string;
  view: string;
  title: string;
  version?: string;
  revision?: number;
  review?: 'draft' | 'submitted';
  fields: Values;
  lines: Values[];
}
interface Store {
  scope: string;
  drafts: Draft[];
}
const PreviewContext = createContext<[Store, Dispatch<SetStateAction<Store>>] | null>(null);
// Browser memory only. A new login generation never sees the previous working copy.
export function WorkingCopies({ children }: { children: ReactNode }) {
  const state = useState<Store>({ scope: '', drafts: [] });
  return <PreviewContext.Provider value={state}>{children}</PreviewContext.Provider>;
}
export function useDrafts(scope: string) {
  const store = useContext(PreviewContext);
  if (!store) throw new Error('Missing preview provider');
  const [state, set] = store;
  const drafts = state.scope === scope ? state.drafts : [];
  function change(id: string, draft?: Draft) {
    set((prev) => {
      const rest = prev.scope === scope ? prev.drafts.filter((d) => d.id !== id) : [];
      return { scope, drafts: draft ? [draft, ...rest] : rest };
    });
  }
  return { drafts, change };
}
