'use client';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@erp/ui/button';
import { session } from '@/shared/api';
import { Failure, Notice } from '@/shared/ui';

export function Authenticator({
  generation,
  onClose,
  onVerified,
}: {
  generation: string;
  onClose: () => void;
  onVerified: () => Promise<void>;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [factors, setFactors] = useState<{ id: string; label: string }[]>([]);
  const [factor, setFactor] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    modal.current?.showModal();
    const controller = new AbortController();
    void session<{ factors: { id: string; label: string }[] }>(
      generation,
      { action: 'factors' },
      controller.signal,
    )
      .then(({ factors: values }) => {
        setFactors(values);
        setFactor(values[0]?.id ?? '');
      })
      .catch((issue: unknown) => {
        if (!controller.signal.aborted) setError(issue);
      });
    return () => {
      controller.abort();
    };
  }, [generation]);
  async function enrol() {
    setBusy(true);
    setError(undefined);
    try {
      const value = await session<{ factorId: string; secret: string }>(generation, {
        action: 'enrol',
      });
      setFactor(value.factorId);
      setSecret(value.secret);
    } catch (issue) {
      setError(issue);
    } finally {
      setBusy(false);
    }
  }
  async function verify(form: HTMLFormElement) {
    setBusy(true);
    setError(undefined);
    const code = new FormData(form).get('code');
    form.reset();
    try {
      await session(generation, { action: 'verify', factorId: factor, code });
      setSecret('');
      await onVerified();
      onClose();
    } catch (issue) {
      setError(issue);
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={modal}
      className="native-dialog"
      aria-labelledby="mfa-title"
      onCancel={onClose}
      onKeyDown={(event) => {
        event.stopPropagation();
      }}
    >
      <section className="panel-body stack">
        <h2 id="mfa-title">Verify your authenticator</h2>
        <Notice title="Financial actions require a new confirmation">
          After verifying, review the current workflow and confirm the action again.
        </Notice>
        {Boolean(error) && <Failure error={error} />}
        {!factor && (
          <Button variant="outline" disabled={busy} onClick={() => void enrol()}>
            Set up authenticator
          </Button>
        )}
        {secret && (
          <p>
            Enter this setup key in your authenticator app <code className="mono">{secret}</code>
          </p>
        )}
        {factors.length > 1 && (
          <label>
            Authenticator
            <select
              value={factor}
              onChange={(event) => {
                setFactor(event.target.value);
              }}
            >
              {factors.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {factor && (
          <form
            method="post"
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              // React also bubbles portal events to the editor that requested verification.
              event.stopPropagation();
              void verify(event.currentTarget);
            }}
          >
            <label>
              Verification code
              <input
                autoFocus
                name="code"
                required
                pattern="[0-9]{6}"
                maxLength={6}
                inputMode="numeric"
                autoComplete="one-time-code"
              />
            </label>
            <Button type="submit" disabled={busy}>
              Verify
            </Button>
          </form>
        )}
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </section>
    </dialog>
  );
}
