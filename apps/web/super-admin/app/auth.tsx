'use client';
import { useState, type SubmitEvent } from 'react';
import {
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  Eye,
  EyeOff,
  LockKeyhole,
  UserRound,
  Plane,
} from 'lucide-react';
import { control, problem } from './control';
import { privateOperator } from '@erp/contracts';
import { PasswordHelp, type RecoveryResult } from '../../src/features/auth/password-help';

export function Brand({
  business = false,
  name = 'Seri Mechan',
  logo,
}: {
  business?: boolean;
  name?: string;
  logo?: string;
}) {
  return (
    <div className="brand">
      {logo ? (
        <img src={logo} alt="" width={39} height={39} />
      ) : (
        <svg viewBox="0 0 40 40" width="39" height="39" aria-hidden>
          <rect width="40" height="40" fill="#44d9b5" rx="12" />
          <path d="M9 28 14 16 31 9 24 26 12 31l7-10z" fill="#0e2930" />
          <path d="m16 24 15-15-8 18z" fill="#fff" />
        </svg>
      )}
      <div>
        {name}
        <small>{business ? 'ACCOUNTING' : 'SUPER ADMIN'}</small>
      </div>
    </div>
  );
}

function FlightMap() {
  return (
    <svg className="flightmap" viewBox="0 0 590 360" aria-hidden>
      <defs>
        <radialGradient id="ocean" cx=".55" cy=".08" r=".71">
          <stop stopColor="#1b7771" />
          <stop offset="1" stopColor="#0a2630" />
        </radialGradient>
        <pattern id="grid" width="7" height="7" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="1.45" fill="#52d8b8" />
        </pattern>
        <clipPath id="edge">
          <circle cx="300" cy="365" r="278" />
        </clipPath>
      </defs>
      <g clipPath="url(#edge)">
        <circle cx="300" cy="365" r="278" fill="url(#ocean)" />
        <g fill="none" stroke="#66cab6" opacity=".23">
          {[70, 135, 190, 235, 265, 277].map((r) => (
            <ellipse key={r} cx="300" cy="365" rx={r} ry="278" />
          ))}
          {[120, 170, 240, 310].map((y) => (
            <path key={y} d={`M0 ${String(y - 90)} Q300 ${String(y + 90)} 600 ${String(y - 90)}`} />
          ))}
        </g>
        <path
          fill="url(#grid)"
          opacity=".69"
          d="M53 126 145 97 229 84 273 94 289 113 270 136 294 149 312 124 335 130 351 112 389 104 471 131 494 176 466 185 455 211 434 201 422 228 384 248 378 269 399 289 380 305 366 275 342 259 311 282 296 319 270 280 257 246 221 230 188 228 159 217 141 192 123 205 104 189 86 194 57 165ZM78 219 136 208 166 224 190 257 245 265 219 301 184 329 167 367 87 385 44 298ZM342 283 368 317 386 346 373 354 351 324ZM409 298 436 283 451 309 421 328 401 321ZM486 245 509 228 498 265 479 270Z"
        />
      </g>
      <circle cx="300" cy="365" r="278" stroke="#65dbc4" opacity=".65" fill="none" />
      <path
        d="M107 219 Q241 -80 377 299 M377 299 Q397 76 496 205"
        stroke="#a9fbe2"
        fill="none"
        strokeDasharray="5 5"
      />
      <path d="M107 219 Q306 24 496 205" stroke="#53e2bb" strokeWidth="1.8" fill="none" />
      {[
        [107, 219],
        [377, 299],
        [496, 205],
      ].map(([x, y]) => (
        <g key={x} transform={`translate(${String(x)} ${String(y)})`}>
          <circle r="15" fill="#72ffdd" opacity=".2" />
          <circle r="6" fill="#4ee1bd" stroke="#fff" strokeWidth="2" />
        </g>
      ))}
      <g transform="translate(277 105) rotate(40)">
        <Plane size={35} strokeWidth={1.5} fill="white" />
      </g>
      <text x="398" y="303" fontSize="12" fill="#ecfff7" letterSpacing="2">
        KUL
      </text>
    </svg>
  );
}
export function Auth({
  activate = false,
  signIn,
  rehearsal = false,
  done,
}: {
  activate?: boolean;
  signIn?: string | undefined;
  rehearsal?: boolean;
  done?: () => Promise<void>;
}) {
  const [challenge, setChallenge] = useState<{ qr?: string; secret?: string }>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [visible, show] = useState(false),
    [login, setLogin] = useState('');
  const [token] = useState(() =>
    typeof window === 'undefined'
      ? ''
      : (new URLSearchParams(location.hash.slice(1)).get('token') ?? ''),
  );
  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const vals = Object.fromEntries(new FormData(e.currentTarget));
    setError('');
    setBusy(true);
    try {
      if (activate) {
        if (vals.password !== vals.confirm) throw Error('Passwords must match.');
        const result = await control<{ login: string }>({
          action: 'activate',
          token,
          password: vals.password,
        });
        history.replaceState(null, '', '/activate');
        setLogin(result.login);
      } else if (challenge) {
        await control({ action: 'verify', code: vals.code });
        await done?.();
      } else {
        const response = await control<
          { signedIn: true } | { challenge: true; qr?: string; secret?: string }
        >({ action: 'login', ...vals });
        if ('signedIn' in response) await done?.();
        else setChallenge(response);
      }
    } catch (ex) {
      setError(problem(ex));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="signin">
      <section className="cover">
        <Brand business={activate} />
        <div className="intro">
          <span className="eyebrow">{rehearsal ? 'LOCAL REHEARSAL' : 'SUBSCRIBER MANAGEMENT'}</span>
          <h1>
            {activate ? 'Welcome to your' : 'One place for every'}
            <br />
            <em>
              {activate
                ? rehearsal
                  ? 'test account.'
                  : 'accounting workspace.'
                : 'travel business.'}
            </em>
          </h1>
          <p>
            {rehearsal
              ? 'Test Malaysia and Bangladesh subscriptions with synthetic records. Live workspaces stay separate.'
              : activate
                ? 'Manage your ticket sales, payments, refunds and reports in one place.'
                : 'Manage agency workspaces, subscription plans and renewals.'}
          </p>
        </div>
        <FlightMap />
      </section>
      <section className="authpane">
        <form onSubmit={(event) => void submit(event)} className="authbox">
          <div className="seal">
            <ShieldCheck size={26} />
          </div>
          <h2>
            {login
              ? rehearsal
                ? 'Test account activated'
                : 'Workspace activated'
              : activate
                ? 'Set your password'
                : challenge?.qr
                  ? 'Set up your authenticator'
                  : challenge
                    ? 'Verify your sign-in'
                    : 'Welcome back'}
          </h2>
          {login && rehearsal ? (
            <p>
              Local administrator <strong>{login}</strong> is ready for service testing. You can
              close this tab.
            </p>
          ) : login ? (
            <>
              <p>
                Use <strong>{login}</strong> and the password you just created. Bookmark the
                accounting sign-in page for next time.
              </p>
              <a className="btn primary" href={signIn}>
                Open accounting <ArrowRight />
              </a>
            </>
          ) : (
            <>
              <p>
                {activate
                  ? rehearsal
                    ? 'Set a password for your local test administrator.'
                    : 'Activate your administrator account for Seri Mechan Accounting.'
                  : challenge?.qr
                    ? 'Scan this QR code with your authenticator app.'
                    : challenge
                      ? 'Use the code from your authenticator app.'
                      : 'Sign in to your Super Admin dashboard.'}
              </p>
              {challenge ? (
                <>
                  {challenge.qr && (
                    <>
                      <img className="qr" alt="Authenticator setup" src={challenge.qr} />
                      <details>
                        <summary>Enter a setup key instead</summary>
                        <code>{challenge.secret}</code>
                      </details>
                    </>
                  )}
                  <label>
                    Verification code
                    <input
                      autoFocus
                      required
                      name="code"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      autoComplete="one-time-code"
                      placeholder="6-digit code"
                    />
                  </label>
                </>
              ) : (
                <>
                  {!activate && (
                    <label>
                      {signIn === 'http://127.0.0.1:54877/sign-in'
                        ? 'Username or team email'
                        : 'Username'}
                      <div className="fieldIcon">
                        <UserRound />
                        <input
                          name="username"
                          required
                          autoComplete="username"
                          defaultValue="super-admin"
                        />
                      </div>
                    </label>
                  )}
                  <label>
                    {activate ? 'New password' : 'Password'}
                    <div className="fieldIcon">
                      <LockKeyhole />
                      <input
                        name="password"
                        type={visible ? 'text' : 'password'}
                        minLength={activate ? 12 : 1}
                        required
                        placeholder={activate ? 'At least 12 characters' : 'Enter your password'}
                        autoComplete={activate ? 'new-password' : 'current-password'}
                      />
                      <button
                        type="button"
                        aria-label={visible ? 'Hide password' : 'Show password'}
                        onClick={() => {
                          show(!visible);
                        }}
                      >
                        {visible ? <EyeOff /> : <Eye />}
                      </button>
                    </div>
                  </label>
                  {activate && (
                    <label>
                      Confirm password
                      <input type="password" name="confirm" required autoComplete="new-password" />
                    </label>
                  )}
                </>
              )}
              {!challenge && !activate && signIn !== privateOperator.signIn && (
                <PasswordHelp owner send={(body) => control<RecoveryResult>(body)} />
              )}
              {error && <div role="alert">{error}</div>}
              <button disabled={busy} className="btn primary">
                {busy
                  ? 'Please wait…'
                  : activate
                    ? rehearsal
                      ? 'Activate test account'
                      : 'Activate workspace'
                    : challenge
                      ? 'Verify and continue'
                      : 'Sign in'}{' '}
                <ArrowRight />
              </button>
              {!challenge && !rehearsal && signIn && (
                <a className="link business-entry" href={signIn}>
                  {activate ? 'Already activated? Sign in' : 'Business sign-in'} <ArrowRight />
                </a>
              )}
              {challenge && (
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setChallenge(undefined);
                    setError('');
                  }}
                >
                  <ArrowLeft /> Back to sign in
                </button>
              )}
            </>
          )}
        </form>
        <small className="secure">
          <LockKeyhole size={13} />{' '}
          {rehearsal
            ? 'Local rehearsal · Synthetic data only'
            : signIn === 'http://127.0.0.1:54877/sign-in'
              ? 'Local app · Live Supabase'
              : 'Private local installation'}
        </small>
      </section>
    </main>
  );
}
