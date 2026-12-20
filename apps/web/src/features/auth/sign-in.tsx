'use client';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { isBangladesh, edition } from '@/shared/edition';
import './country-login.css';
import { ArrowRight, BookOpenCheck, Eye, EyeOff, Plane, ShieldCheck } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { session } from '@/shared/api';
import { PasswordHelp, type RecoveryResult } from './password-help';
import { Failure, Notice } from '@/shared/ui';

const credentials = z.object({
  username: z.string().trim().min(1, 'Enter your username or email address.').max(254),
  password: z.string().min(1, 'Enter your password.'),
});
export function SignIn({ returnTo, expired }: { returnTo: string; expired: boolean }) {
  const { register, handleSubmit, formState, resetField } = useForm<z.input<typeof credentials>>({
    resolver: zodResolver(credentials),
    defaultValues: { username: '', password: '' },
  });
  const [error, setError] = useState<unknown>();
  const [show, setShow] = useState(false);
  const market = isBangladesh ? 'Bangladesh' : 'Malaysia';
  const [security, setSecurity] = useState('');
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setSecurity(new URLSearchParams(window.location.search).get('security') ?? '');
    setReady(true);
  }, []);
  const submit = handleSubmit(async (values) => {
    setError(undefined);
    try {
      await session('', { action: 'signin', ...values });
      if ('BroadcastChannel' in window) {
        const channel = new BroadcastChannel('erp-session');
        channel.postMessage('changed');
        channel.close();
      }
      window.location.replace(returnTo);
    } catch (issue) {
      setError(issue);
      setShow(false);
      resetField('password');
    }
  });
  return (
    <main className="sign-in country-login" data-region={edition.edition}>
      <section className="country-art">
        <div className="signin-brand">
          <div className="brand-icon">
            <BookOpenCheck aria-hidden="true" />
          </div>
          <div>
            <strong>Seri Mechan</strong>
            <span>Accounting workspace</span>
          </div>
        </div>
        <div className="country-copy">
          <span>
            {market} · {edition.baseCurrency}
          </span>
          <h2>
            Travel accounting,
            <br />
            <em>in one place.</em>
          </h2>
          <p>Follow each ticket from sale to settlement and see how it shapes your accounts.</p>
        </div>
        <svg className="flight-art" viewBox="0 0 720 320" fill="none" aria-hidden="true">
          <defs>
            <pattern id="dots" width="10" height="10" patternUnits="userSpaceOnUse">
              <circle cx="3" cy="3" r="1.65" fill="currentColor" opacity=".54" />
            </pattern>
          </defs>
          <g transform="rotate(-12 370 500)" stroke="currentColor">
            <circle cx="370" cy="500" r="388" fill="url(#dots)" strokeWidth="2" />
            {[310, 175, 62].map((r) => (
              <ellipse key={r} cx="370" cy="500" rx={r} ry="388" opacity=".36" />
            ))}
            {[124, 171, 247, 349].map((h) => (
              <path
                key={h}
                d={
                  'M' +
                  (370 - Math.sqrt(388 ** 2 - (500 - h) ** 2)) +
                  ' ' +
                  h +
                  ' Q370 ' +
                  (h + 115) +
                  ' ' +
                  (370 + Math.sqrt(388 ** 2 - (500 - h) ** 2)) +
                  ' ' +
                  h
                }
                opacity=".42"
              />
            ))}
          </g>
          <path
            d="M48 264 Q295 -110 625 208"
            stroke="currentColor"
            strokeDasharray="5 7"
            strokeWidth="2"
          />
          <circle cx="48" cy="264" r="8" fill="currentColor" stroke="white" strokeWidth="3" />
          <circle cx="625" cy="208" r="8" fill="currentColor" stroke="white" strokeWidth="3" />
          <g transform="translate(348 43) rotate(48 21 21)">
            <Plane size="42" strokeWidth={1.3} fill="white" color="white" />
          </g>
          <text x="40" y="241">
            KUL
          </text>
          <text x="609" y="183">
            DAC
          </text>
        </svg>
      </section>
      <section className="country-entry">
        <form
          method="post"
          className="signin-form panel"
          onSubmit={(event) => void submit(event)}
          aria-label="Sign in"
          noValidate
        >
          <div className="country-mark">
            <ShieldCheck size={23} aria-hidden="true" />
          </div>
          <small>{market} workspace</small>
          <h1>Sign in</h1>
          <p>Enter your Seri Mechan account details.</p>
          {security === 'changed' && <p role="status">Password updated. Sign in again.</p>}
          {security === 'ended' && <p role="status">Signed out on all devices.</p>}
          {security === 'check' && (
            <p role="status">Signed out here. Other device sign-out is unconfirmed.</p>
          )}
          {expired && <Notice title="Sign in again to continue" tone="warning" />}
          {Boolean(error) && <Failure error={error} />}
          <label>
            Username or email address
            <input
              {...register('username')}
              type="text"
              autoCapitalize="none"
              spellCheck={false}
              autoComplete="username"
              aria-invalid={!!formState.errors.username}
              aria-describedby={formState.errors.username ? 'email-error' : undefined}
            />
          </label>
          {formState.errors.username && (
            <span className="field-error" id="email-error" role="alert">
              {formState.errors.username.message}
            </span>
          )}
          <label>
            Password
            <span className="country-password">
              <input
                {...register('password')}
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                aria-invalid={!!formState.errors.password}
                aria-describedby={formState.errors.password ? 'password-error' : undefined}
              />
              <button
                type="button"
                aria-label={show ? 'Hide password' : 'Show password'}
                aria-pressed={show}
                onClick={() => setShow(!show)}
              >
                {show ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </span>
          </label>
          {formState.errors.password && (
            <span className="field-error" id="password-error" role="alert">
              {formState.errors.password.message}
            </span>
          )}
          <PasswordHelp send={(body) => session<RecoveryResult>('', body)} />
          <Button type="submit" disabled={!ready || formState.isSubmitting}>
            {formState.isSubmitting ? 'Signing in…' : 'Sign in'}
            <ArrowRight size={16} />
          </Button>
        </form>
      </section>
    </main>
  );
}
