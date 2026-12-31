'use client';

import type { ExceptionDetail } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { companyPrefix } from '@/entities/company-queries';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ApiError } from '@/shared/api';
import { Failure, Notice } from '@/shared/ui';
import { exceptionPath, exceptionPermission, exceptionRefreshInterval } from './exception-shared';

function LoadingDetail() {
  return (
    <p className="muted" role="status">
      Loading exception details…
    </p>
  );
}

const ExceptionDetails = dynamic(
  () => import('./exception-details').then((module) => module.ExceptionDetails),
  { loading: LoadingDetail },
);

export function ExceptionDetailDrawer({
  id,
  base,
  onClose,
  onSource,
  recheck,
  checking,
  scanText,
}: {
  onSource: () => void;
  recheck?: (() => void) | undefined;
  checking: boolean;
  scanText: string;
  id: string;
  base: string;
  onClose: () => void;
}) {
  const workspace = useCompany();
  const client = useQueryClient();
  const drawer = useRef<HTMLDialogElement>(null);
  const leaving = useRef(false);
  const heading = useId();
  const authorized = workspace.caps.permissions.includes(exceptionPermission);
  const path = exceptionPath + '/' + id;
  const [denied, setDenied] = useState(false);
  const detail = useCompanyQuery<ExceptionDetail>(
    path,
    {},
    authorized && !denied,
    () => exceptionRefreshInterval,
  );
  const accessLost =
    detail.error instanceof ApiError &&
    (detail.error.status === 403 || detail.error.status === 404);

  useLayoutEffect(() => {
    const dialog = drawer.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    if (leaving.current || (!accessLost && !denied)) return;
    const prefix = companyPrefix(workspace);
    void Promise.all([
      client.resetQueries({ queryKey: [...prefix, exceptionPath] }),
      client.resetQueries({ queryKey: [...prefix, exceptionPath + '/summary'] }),
    ]);
  }, [accessLost, client, denied, workspace]);

  useEffect(() => {
    const leave = () => {
      leaving.current = true;
      setDenied(true);
      void client.cancelQueries({ queryKey: [...companyPrefix(workspace), path] });
    };
    window.addEventListener('erp-workspace-leaving', leave);
    window.addEventListener('erp-session-lost', leave);
    return () => {
      window.removeEventListener('erp-workspace-leaving', leave);
      window.removeEventListener('erp-session-lost', leave);
    };
  }, [client, path, workspace]);

  const row = authorized && !denied && !detail.error ? detail.data : undefined;
  return (
    <dialog
      ref={drawer}
      className="native-dialog record-drawer exception-drawer"
      aria-labelledby={heading}
      onClose={onClose}
    >
      <header className="record-drawer-title">
        <div>
          {row && <p className="mono muted">{row.reference}</p>}
          <h2 id={heading}>{row?.title ?? 'Exception detail'}</h2>
        </div>
        <Button
          variant="ghost"
          aria-label="Close exception details"
          onClick={() => {
            drawer.current?.close();
          }}
        >
          <X size={19} aria-hidden="true" />
        </Button>
      </header>
      <div className="record-drawer-body stack">
        {denied || !authorized || accessLost ? (
          <Notice title="Access restricted" tone="error" />
        ) : detail.error ? (
          <Failure error={detail.error} />
        ) : (
          <ExceptionDetails
            row={row}
            onSource={onSource}
            recheck={recheck}
            checking={checking}
            scanText={scanText}
            base={base}
            onDenied={() => {
              setDenied(true);
            }}
          />
        )}
      </div>
    </dialog>
  );
}
