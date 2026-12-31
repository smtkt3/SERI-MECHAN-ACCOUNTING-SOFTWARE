'use client';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { createPortal } from 'react-dom';
import './password-help.css';

export interface RecoveryResult {
  requested?: boolean;
  offline?: boolean;
  error?: string;
  updated?: boolean;
  revocationPending?: boolean;
}
export function PasswordHelp({
  send,
  owner = false,
  proof,
}: {
  send: (body: object) => Promise<RecoveryResult>;
  owner?: boolean;
  proof?: string;
}) {
  const [mounted, setMounted] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    setMounted(true);
  }, []);
  useEffect(() => {
    if (!mounted) return;
    const params = new URLSearchParams(location.hash.slice(1));
    const value = proof?.length
      ? proof
      : owner && params.get('type') === 'recovery'
        ? params.get('token_hash')
        : null;
    if (value) {
      history.replaceState(null, '', location.pathname);
      setToken(value);
      ref.current?.showModal();
    }
  }, [owner, proof, mounted]);
  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.stopPropagation();
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget,
      values = new FormData(form);
    if (token && values.get('password') !== values.get('confirm')) {
      setError('The two passwords must match.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const result = await send(
        token
          ? {
              action: 'finishRecovery',
              tokenHash: token,
              password: values.get('password'),
              ...(values.get('code') ? { code: values.get('code') } : {}),
            }
          : { action: 'requestRecovery', login: values.get('login') },
      );
      if (result.error) {
        setError(result.error);
        return;
      }
      form.reset();
      setNote(
        result.updated
          ? 'Password updated. Sign in with your new password.' +
              (result.revocationPending ? ' Other device sign-out could not be confirmed.' : '')
          : result.offline
            ? 'Email recovery is off on this installation. Contact the system owner for help.'
            : 'If this account is eligible, a link will arrive in its registered inbox. Check your spam folder too.',
      );
    } catch {
      setError('Unable to contact the sign-in service. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={!mounted}
        className="erp-forgot"
        onClick={() => {
          setNote('');
          setError('');
          ref.current?.showModal();
        }}
      >
        Forgot password?
      </button>
      {mounted &&
        createPortal(
          <dialog
            aria-label="Password assistance"
            className="erp-recovery"
            ref={ref}
            onClose={() => {
              ref.current?.querySelector('form')?.reset();
              if (token) {
                setToken('');
                if (!owner) location.replace('/sign-in');
              }
            }}
          >
            <form
              method="post"
              onSubmit={(event) => {
                void submit(event);
              }}
            >
              <small>Seri Mechan · {owner ? 'Super Admin' : 'Account security'}</small>
              <h2>
                {note ? 'Password recovery' : token ? 'Choose a new password' : 'Forgot password?'}
              </h2>
              {note ? (
                <p role="status">{note}</p>
              ) : token ? (
                <>
                  <label>
                    New password
                    <input
                      type="password"
                      name="password"
                      required
                      minLength={12}
                      maxLength={128}
                      autoComplete="new-password"
                    />
                  </label>
                  <p>Use at least 12 characters.</p>
                  <label>
                    Confirm new password
                    <input
                      name="confirm"
                      type="password"
                      required
                      maxLength={128}
                      autoComplete="new-password"
                    />
                  </label>
                  <label>
                    Authenticator code, if enrolled
                    <input
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      name="code"
                      pattern="[0-9]{6}"
                      maxLength={6}
                    />
                  </label>
                </>
              ) : (
                <>
                  <p>
                    Enter your sign-in details to request a single-use reset link. It expires in 30
                    minutes.
                  </p>
                  <label>
                    Username or email
                    <input
                      name="login"
                      autoComplete="username"
                      maxLength={254}
                      required
                      defaultValue={owner ? 'super-admin' : ''}
                    />
                  </label>
                </>
              )}
              {error && <p role="alert">{error}</p>}
              {!note && (
                <button type="submit" disabled={busy}>
                  {busy ? 'Please wait…' : token ? 'Update password' : 'Send reset link'}
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => ref.current?.close()}>
                Back to sign in
              </button>
            </form>
          </dialog>,
          document.body,
        )}
    </>
  );
}
