'use client';
import { currentFormSubmission, unmatchedSchemaMessage } from '@/shared/form-validation';

import { useEffect, useState, useRef, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { refreshAuthorization } from '@/entities/company-queries';
import {
  servicePath,
  transactionAssured,
  serviceTemplateSchema,
  serviceInvoiceSchema,
  serviceActivitySchema,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import { erp } from '@/shared/api';
import { Failure, Notice } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { exact } from '@/shared/format';

export function formText(data: FormData, key: string) {
  const entry = data.get(key);
  return typeof entry === 'string' ? entry : '';
}

export function amount(value: string) {
  const [whole = '', fraction = ''] = value.split('.');
  return exact(
    /[^0]/.test(fraction.slice(2)) ? value : whole + '.' + fraction.padEnd(2, '0').slice(0, 2),
  );
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
export function LinkButton({
  href,
  primary,
  children,
}: {
  href: string;
  primary?: boolean;
  children: ReactNode;
}) {
  return (
    <Button asChild variant={primary ? 'primary' : 'outline'}>
      <WorkspaceLink href={href}>{children}</WorkspaceLink>
    </Button>
  );
}
const validators = {
  template: serviceTemplateSchema,
  invoice: serviceInvoiceSchema,
  activity: serviceActivitySchema,
};
export function useServiceSave() {
  const workspace = useCompany();
  const { caps, generation, scope, refreshAfterChange, dirty } = workspace;
  const client = useQueryClient();
  const router = useRouter();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [verify, setVerify] = useState(false);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState<unknown>();
  const pending = useRef<{ key: string; operationId: string } | null>(null);
  useEffect(
    () => () => {
      dirty(false);
    },
    [dirty],
  );
  async function save(kind: keyof typeof validators, body: object, href?: (id: string) => string) {
    if (running.current) return;
    setFailure(null);
    setNotice('');
    const key = JSON.stringify([kind, body]);
    if (pending.current?.key !== key) pending.current = { key, operationId: crypto.randomUUID() };
    const parsed = validators[kind].safeParse({
      ...body,
      operationId: pending.current.operationId,
    });
    if (!parsed.success) {
      const submission = currentFormSubmission();
      if (submission) {
        setNotice(
          unmatchedSchemaMessage(submission.form, parsed.error.issues, {
            backdateReason: 'reason',
          }),
        );
        return;
      }
      const issue = parsed.error.issues[0];
      setNotice([issue?.path.join(' · '), issue?.message].filter(Boolean).join(' — '));
      return;
    }
    if (!transactionAssured(caps.mfaLevel, caps.authenticator)) {
      setVerify(true);
      return;
    }
    running.current = true;
    setBusy(true);
    try {
      const result = await erp<{ id: string; requestId?: string }>(
        generation,
        servicePath + '/' + kind,
        scope,
        {},
        { method: 'POST', body: parsed.data },
      );
      dirty(false);
      setNotice(
        result.requestId
          ? 'Sent for independent approval.'
          : kind === 'template'
            ? 'Voucher type saved.'
            : 'Draft saved.',
      );
      await refreshAfterChange(servicePath);
      if (href) router.push(href(result.id));
    } catch (e) {
      setFailure(e);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const feedback = (
    <>
      {notice && (
        <p className="svc-message" role="status">
          {notice}
        </p>
      )}
      {!!failure && <Failure error={failure} />}
    </>
  );
  const verification = verify && (
    <Authenticator
      generation={generation}
      onClose={() => {
        setVerify(false);
      }}
      onVerified={async () => {
        await refreshAuthorization(client, workspace, scope);
        setNotice('Identity verified. Confirm the action again.');
      }}
    />
  );
  return {
    save,
    busy,
    feedback,
    verification,
    mark: () => {
      dirty(true);
    },
  };
}
export function Loading({ error }: { error: unknown }) {
  return error ? <Failure error={error} /> : <Notice title="Opening service vouchers…" />;
}
