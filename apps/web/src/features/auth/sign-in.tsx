'use client';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { isBangladesh, isPrivateBangladesh, edition } from '@/shared/edition';
import { Authenticator } from './authenticator';
import './country-login.css';
import { SignInIdentity } from '@/shared/company-identity';
import { ArrowRight, Eye, EyeOff, Plane, ShieldCheck } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { session } from '@/shared/api';
import { PasswordHelp, type RecoveryResult } from './password-help';
import { Failure, Notice } from '@/shared/ui';

const credentials = z.object({
  username: z.string().trim().min(1, 'Enter your username or email address.').max(254),
  password: z.string().min(1, 'Enter your password.'),
});
const landing = z.strictObject({ tenantId: z.uuid(), companyId: z.uuid() });
export function SignIn({ returnTo, expired }: { returnTo: string; expired: boolean }) {
  const { register, handleSubmit, formState, resetField, setValue } = useForm<
    z.input<typeof credentials>
  >({
    resolver: zodResolver(credentials),
    defaultValues: { username: '', password: '' },
  });
  const [error, setError] = useState<unknown>();
  const [show, setShow] = useState(false);
  const market = isBangladesh ? 'Bangladesh' : 'Malaysia';
  const [security, setSecurity] = useState('');
  // Hold the lock through the document navigation. React Hook Form finishes
  // before the workspace arrives, so a second Enter can otherwise replace the session.
  const submitting = useRef(false);
  const [opening, setOpening] = useState('');
  const [challenge, setChallenge] = useState('');
  const verified = useRef(false);
  const [openLink, setOpenLink] = useState(false);
  useEffect(() => {
    if (!opening) return;
    const timer = window.setTimeout(() => {
      setOpenLink(true);
    }, 8000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [opening]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setSecurity(new URLSearchParams(window.location.search).get('security') ?? '');
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      submitting.current = false;
      setOpenLink(false);
      setOpening('');
      resetField('password');
    };
    window.addEventListener('pageshow', restore);
    setReady(true);
    return () => {
      window.removeEventListener('pageshow', restore);
    };
  }, [resetField]);
  const submit = handleSubmit(
    async (values) => {
      setError(undefined);
      try {
        const result = await session<{ generation?: string; requireMfa?: boolean }>('', {
          action: 'signin',
          ...values,
        });
        try {
          if ('BroadcastChannel' in window) {
            const channel = new BroadcastChannel('erp-session');
            channel.postMessage('changed');
            channel.close();
          }
        } catch {
          // Cross-tab notification is optional. The session is already established.
        }
        const scope =
          isBangladesh && returnTo === '/workspace' ? landing.safeParse(result).data : undefined;
        const destination = scope
          ? '/workspace/' + scope.tenantId + '/' + scope.companyId
          : returnTo;
        resetField('password');
        setShow(false);
        // ADR-073 requires AAL2 even for discovery. Reuse the normal factor
        // challenge, including its existing enrollment path, before navigation.
        if (isPrivateBangladesh || (!isBangladesh && result.requireMfa === true)) {
          if (!result.generation) throw new Error('Missing verification session');
          verified.current = false;
          setChallenge(result.generation);
          return;
        }
        setOpening(destination);
        window.location.replace(destination);
      } catch (issue) {
        submitting.current = false;
        setOpening('');
        setError(issue);
        setShow(false);
        resetField('password');
      }
    },
    () => {
      submitting.current = false;
    },
  );
  return (
    <main className="sign-in country-login" data-region={edition.edition}>
      {challenge && (
        <Authenticator
          generation={challenge}
          onVerified={() => {
            verified.current = true;
            setOpening(returnTo);
            window.location.replace(returnTo);
            return Promise.resolve();
          }}
          onClose={() => {
            setChallenge('');
            if (verified.current) return;
            submitting.current = false;
            void session(challenge, { action: 'logout' }).catch(() => undefined);
          }}
        />
      )}
      <section className="country-art">
        <div className="signin-brand">
          <SignInIdentity />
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
                d={`M${String(370 - Math.sqrt(388 ** 2 - (500 - h) ** 2))} ${String(h)} Q370 ${String(h + 115)} ${String(370 + Math.sqrt(388 ** 2 - (500 - h) ** 2))} ${String(h)}`}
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
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || submitting.current) return;
            submitting.current = true;
            // A password manager or a fast user can populate the actual inputs
            // before React has attached change handlers on a busy machine.
            const fields = new FormData(event.currentTarget);
            const username = fields.get('username');
            const password = fields.get('password');
            setValue('username', typeof username === 'string' ? username : '');
            setValue('password', typeof password === 'string' ? password : '');
            void submit(event);
          }}
          aria-label="Sign in"
          noValidate
        >
          <div className="country-mark">
            <ShieldCheck size={23} aria-hidden="true" />
          </div>
          <small>{market} workspace</small>
          <h1>Sign in</h1>
          <p>Enter your workspace account details.</p>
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
                onClick={() => {
                  setShow(!show);
                }}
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
          <Button type="submit" disabled={!ready || formState.isSubmitting || !!opening}>
            {opening ? 'Opening workspace…' : formState.isSubmitting ? 'Signing in…' : 'Sign in'}
            <ArrowRight size={16} />
          </Button>
          {opening && openLink && (
            <a className="text-link" href={opening}>
              Open workspace
            </a>
          )}
        </form>
      </section>
    </main>
  );
}
