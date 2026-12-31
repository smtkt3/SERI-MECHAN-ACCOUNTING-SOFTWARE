'use client';
import { edition } from '@/shared/edition';
import { ClientWorkspaceButton, ClientWorkspacePanel } from '@/shared/client-workspace';
import { useEffect, useRef, useState } from 'react';
import './subscriber-notices.css';
import { Megaphone } from 'lucide-react';
import { Button } from '@erp/ui/button';
import type { SubscriberPortal } from '@erp/contracts';

export function SubscriberNotices({
  generation,
  tenantId,
  companyId,
}: {
  generation: string;
  tenantId: string;
  companyId: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [portal, setPortal] = useState<SubscriberPortal>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [workspace, manage] = useState(false);
  useEffect(() => {
    setEnabled(window.location.origin === 'http://127.0.0.1:54877');
  }, []);
  if (!enabled) return null;
  async function run(form?: HTMLFormElement) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const body = form
        ? {
            action: 'confirm',
            email: portal?.pendingEmail,
            password: new FormData(form).get('password'),
          }
        : { action: 'read' };
      form?.reset();
      const r = await fetch('/api/subscriber', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-workspace-session': generation,
          'x-erp-action': 'same-origin',
        },
        body: JSON.stringify({ ...body, tenantId, companyId }),
        cache: 'no-store',
      });
      if (!r.ok) throw new Error();
      if (form)
        setMessage(
          'Check both mailboxes for confirmation links. Ask the administrator to sync the address once verified.',
        );
      else setPortal((await r.json()) as SubscriberPortal);
    } catch {
      setMessage(
        form
          ? 'Unable to request verification. Check your password and pending address before retrying.'
          : 'Notices unavailable. Check your company access.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        variant="outline"
        aria-label="Subscriber notices"
        title="Subscriber notices"
        onClick={() => {
          setPortal(undefined);
          dialog.current?.showModal();
          void run();
        }}
      >
        <Megaphone size={16} />
      </Button>
      <dialog
        ref={dialog}
        aria-label="Subscriber notices"
        onClose={() => {
          setPortal(undefined);
          manage(false);
        }}
        className="subscriber-notices"
      >
        <h2>Subscriber notices</h2>
        {portal?.owner &&
          (workspace ? (
            <ClientWorkspacePanel
              key={tenantId + companyId + generation}
              tenant={tenantId}
              owner
              back={() => {
                manage(false);
              }}
              send={async (request) => {
                const response = await fetch('/api/subscriber', {
                  method: 'POST',
                  cache: 'no-store',
                  headers: {
                    'Content-Type': 'application/json',
                    'x-workspace-session': generation,
                    'x-erp-action': 'same-origin',
                  },
                  body: JSON.stringify({ action: 'workspace', tenantId, companyId, request }),
                });
                if (!response.ok)
                  throw Error(
                    response.status === 409
                      ? 'Workspace changed. Refresh to continue.'
                      : 'Verify your owner session with an authenticator and try again.',
                  );
                return response.json();
              }}
            />
          ) : (
            <ClientWorkspaceButton
              open={() => {
                manage(true);
              }}
            />
          ))}
        {portal?.owner && portal.pendingEmail && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(e.currentTarget);
            }}
          >
            <p>
              Change your sign-in email from <strong>{portal.loginEmail}</strong> to{' '}
              <strong>{portal.pendingEmail}</strong>?
            </p>
            <label>
              Current password
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                required
                maxLength={256}
              />
            </label>
            <Button disabled={busy} type="submit">
              Request email verification
            </Button>
          </form>
        )}
        {busy && <p>Checking account…</p>}
        <p role="status">{message}</p>
        {portal?.messages.map((item, i) => (
          <article key={i}>
            <small>{new Date(item.at).toLocaleString(edition.locale)}</small>
            <p>{item.detail}</p>
          </article>
        ))}
        {portal && !portal.messages.length && !portal.pendingEmail && <p>No announcements yet.</p>}
        <Button variant="outline" onClick={() => dialog.current?.close()}>
          Close
        </Button>
      </dialog>
    </>
  );
}
