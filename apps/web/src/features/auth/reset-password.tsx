'use client';
import { useEffect, useState, type SubmitEvent } from 'react';
import { Button } from '@erp/ui/button';
import { Failure, Notice } from '@/shared/ui';
import { session } from '@/shared/api';
import { PasswordHelp, type RecoveryResult } from './password-help';

export function ResetPassword({ minimumLength }: { minimumLength: number }) {
  // Hash-only navigation reuses the document. Discard the previous proof and
  // form values before interpreting a second link in the same browser tab.
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    const changed = () => {
      setVisit((previous) => previous + 1);
    };
    window.addEventListener('hashchange', changed);
    return () => {
      window.removeEventListener('hashchange', changed);
    };
  }, []);
  return <PasswordCallback key={visit} minimumLength={minimumLength} />;
}

function PasswordCallback({ minimumLength }: { minimumLength: number }) {
  const [recovery, setRecovery] = useState('');
  const [emailChange, setEmailChange] = useState(false);
  const [invited, setInvited] = useState(false);
  const [proof, setProof] = useState<
    { tokenHash: string; invite?: true } | { accessToken: string }
  >();
  const [busy, setBusy] = useState(false),
    [done, setDone] = useState(false),
    [error, setError] = useState<unknown>(),
    [message, setMessage] = useState('');
  useEffect(() => {
    const url = new URL(window.location.href),
      hash = new URLSearchParams(url.hash.slice(1));
    const params = hash.has('type') ? hash : url.searchParams;
    const tokenHash = params.get('token_hash'),
      accessToken = params.get('access_token');
    const type = params.get('type');
    if (type === 'security' && hash.get('token_hash')) setRecovery(hash.get('token_hash') ?? '');
    if (
      type === 'email_change' ||
      (window.location.origin === 'http://127.0.0.1:54877' && !type && hash.has('message'))
    )
      setEmailChange(true);
    if (type === 'invite') setInvited(true);
    if (type === 'invite' && hash.get('token_hash'))
      setProof({ tokenHash: hash.get('token_hash') ?? '', invite: true });
    else if (type === 'invite' && accessToken) setProof({ accessToken });
    if (type === 'recovery') {
      if (tokenHash) setProof({ tokenHash });
      else if (accessToken) setProof({ accessToken });
    }
    window.history.replaceState(null, '', url.pathname);
  }, []);
  async function change(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!proof || busy) return;
    const form = event.currentTarget,
      values = new FormData(form),
      password = values.get('password');
    if (typeof password !== 'string' || password !== values.get('confirm')) {
      setMessage('The passwords must match.');
      return;
    }
    if (Array.from(password).length < minimumLength) {
      setMessage('Use at least ' + String(minimumLength) + ' characters.');
      return;
    }
    setMessage('');
    setError(undefined);
    setBusy(true);
    try {
      await session('', { action: 'recover', ...proof, password });
      form.reset();
      setProof(undefined);
      setDone(true);
    } catch (issue) {
      setError(issue);
    } finally {
      setBusy(false);
    }
  }
  if (recovery)
    return (
      <main className="sign-in">
        <PasswordHelp proof={recovery} send={(body) => session<RecoveryResult>('', body)} />
      </main>
    );
  if (emailChange)
    return (
      <main className="sign-in">
        <section className="signin-form panel">
          <h1>Confirm your sign-in email</h1>
          <p>
            Complete the verification links in both mailboxes. Then sign in with your new address
            and ask your administrator to sync the change.
          </p>
          <a href="/sign-in">Sign in</a>
        </section>
      </main>
    );
  return (
    <main className="sign-in">
      <form method="post" className="signin-form panel" onSubmit={(event) => void change(event)}>
        <h1>{invited ? 'Set your password' : 'Reset password'}</h1>
        {done ? (
          <Notice title="Password updated. Sign in with your new password." />
        ) : proof ? (
          <>
            <label>
              New password
              <small id="password-length">Use at least {minimumLength} characters.</small>
              <input
                type="password"
                name="password"
                autoComplete="new-password"
                aria-describedby="password-length"
                minLength={minimumLength}
                maxLength={128}
                required
              />
            </label>
            <label>
              Confirm new password
              <input type="password" name="confirm" autoComplete="new-password" required />
            </label>
            {message && <p role="alert">{message}</p>}
            {error !== undefined && error !== null && <Failure error={error} />}
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : invited ? 'Set password' : 'Update password'}
            </Button>
          </>
        ) : (
          <p>Open the latest link from your email to choose a new password.</p>
        )}
        <a href="/sign-in">Sign in</a>
      </form>
    </main>
  );
}
