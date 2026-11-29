'use client';
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { erp } from '@/shared/api';
import type { WorkspaceScope } from './workspace';

type Scoped = WorkspaceScope & {
  dirty: (value: boolean) => void;
};
const CompanyContext = createContext<Scoped | null>(null);
export function CompanySession({
  value,
  children,
}: {
  value: WorkspaceScope;
  children: ReactNode;
}) {
  const unsaved = useRef(false);
  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => {
      if (!unsaved.current) return;
      event.preventDefault();
    };
    window.addEventListener('beforeunload', leave);
    return () => {
      window.removeEventListener('beforeunload', leave);
    };
  }, []);
  return (
    <CompanyContext.Provider
      value={{
        ...value,
        dirty: (state) => {
          unsaved.current = state;
        },
      }}
    >
      {children}
    </CompanyContext.Provider>
  );
}
export function useCompany() {
  const value = useContext(CompanyContext);
  if (!value) throw new Error('Company context is required');
  return value;
}
export function useCompanyQuery<T>(
  path: string,
  parameters: Record<string, string> = {},
  enabled = true,
) {
  const { generation, profile, scope } = useCompany();
  return useQuery({
    queryKey: [
      'company',
      profile.id,
      generation,
      scope.tenantId,
      scope.companyId,
      path,
      parameters,
    ],
    queryFn: ({ signal }) => erp<T>(generation, path, scope, parameters, { signal }),
    enabled,
  });
}
