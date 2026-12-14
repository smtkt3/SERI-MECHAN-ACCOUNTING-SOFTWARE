'use client';

import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { refreshAuthorization } from '@/entities/company-queries';

import { useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { OffsetPaginatedResult } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import { ApiError, erp, type ApiScope } from '@/shared/api';
import { Failure, Notice } from '@/shared/ui';

export function useAccessAction() {
  const workspace = useCompany();
  const { generation, scope, caps, refreshAfterChange } = workspace;
  const query = useQueryClient();
  const busy = useRef(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<unknown>();
  const [mfa, setMfa] = useState(false);
  const [notice, setNotice] = useState('');

  async function submit<T>(
    path: string,
    data: object,
    method = 'POST',
    requestScope: ApiScope = scope,
  ) {
    if (busy.current) return undefined;
    if (!workspaceAssuranceSatisfied(caps)) {
      setMfa(true);
      return undefined;
    }
    setError(undefined);
    setNotice('');
    setWorking(true);
    busy.current = true;
    try {
      const result = await erp<T>(generation, path, requestScope, {}, { method, body: data });
      await refreshAfterChange(path, false, requestScope);
      return result;
    } catch (cause) {
      setError(cause);
      if (!(cause instanceof ApiError) || cause.status >= 500) {
        await refreshAfterChange(path, false, requestScope);
        setNotice('Check the latest records before trying this action again.');
      }
      return undefined;
    } finally {
      setWorking(false);
      busy.current = false;
    }
  }

  return {
    submit,
    working,
    setNotice,
    feedback: (
      <>
        {Boolean(error) && <Failure error={error} />}
        {notice && <Notice title={notice} />}
        {mfa && (
          <Authenticator
            generation={generation}
            onClose={() => {
              setMfa(false);
            }}
            onVerified={async () => {
              await refreshAuthorization(query, workspace, { tenantId: scope.tenantId });
              setMfa(false);
              setNotice('Authenticator verified. Review and confirm the action.');
            }}
          />
        )}
      </>
    ),
  };
}

export function AccessTable({
  title,
  columns,
  children,
}: {
  title: string;
  columns: readonly string[];
  children: ReactNode;
}) {
  return (
    <div className="table-region access-grid" role="region" aria-label={title} tabIndex={0}>
      <table aria-label={title}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function AccessPages({
  pagination,
  onPage,
}: {
  pagination: OffsetPaginatedResult<unknown>['pagination'] | undefined;
  onPage: (page: number) => void;
}) {
  if (!pagination || pagination.totalPages <= 1) return null;
  const { page, totalPages } = pagination;
  return (
    <div className="ticket-action-row">
      <Button
        type="button"
        variant="outline"
        disabled={page <= 1}
        onClick={() => {
          onPage(page - 1);
        }}
      >
        Previous
      </Button>
      <span>
        Page {page} of {totalPages}
      </span>
      <Button
        type="button"
        variant="outline"
        disabled={page >= totalPages}
        onClick={() => {
          onPage(page + 1);
        }}
      >
        Next
      </Button>
    </div>
  );
}
