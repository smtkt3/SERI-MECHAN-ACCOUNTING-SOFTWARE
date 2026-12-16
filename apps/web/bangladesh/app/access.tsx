'use client';
import { useState } from 'react';
import {
  ArrowRight,
  BookOpenCheck,
  Eye,
  EyeOff,
  Globe2,
  KeyRound,
  LoaderCircle,
  LogOut,
  Menu,
  X,
  UserRound,
} from 'lucide-react';
import { login, signOut } from './actions';
export function Brand() {
  return (
    <div className="brand">
      <span>
        <BookOpenCheck size={24} />
      </span>
      <div>
        Seri Mechan<small>Accounting</small>
      </div>
    </div>
  );
}

function Dhaka() {
  return (
    <svg className="sky" viewBox="0 0 660 300" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#77d4b1" stopOpacity=".5" />
          <stop offset="1" stopColor="#77d4b1" stopOpacity="0" />
        </linearGradient>
        <pattern id="blocks" width="42" height="15" patternUnits="userSpaceOnUse">
          <path d="M0 0H42M0 7H42M9 0V7M32 7V15" stroke="#ceffec" opacity=".12" />
        </pattern>
        <g id="hall" stroke="#99d8bf" strokeWidth="1.2" fill="#145453">
          <path d="M82 225V144l70-19h55v15h35V94l57-12h62l58 12v46h43v-15h45l70 19v81Z" />
          <path
            d="M82 225V144l70-19h55v15h35V94l57-12h62l58 12v46h43v-15h45l70 19v81Z"
            fill="url(#blocks)"
          />
          <path d="M151 125v100m56-93v92m254-91v92m46-100v100M242 96v129m177-129v129" />
          <path d="M260 225v-77l28-14h83l29 14v77z" fill="#216a61" />
          <path d="M288 134v91m83-91v91M85 195h155m181 0h155M82 201h160m177 0h158M302 83v50m55-50v50" />
          <path
            d="M302 134l28-39 27 39zm-207 54 27-35 21 35zm422 0 21-35 27 35zM263 137v-29h22zM397 137v-29h-22zM308 224v-33h44v33z"
            fill="#092f36"
          />
          {[180, 484].map((x) => (
            <circle key={x} cx={x} cy="163" r="17" fill="#092f36" />
          ))}
          <circle cx="330" cy="173" r="26" fill="#0b343a" />
          <path d="M304 173h52m-26-26v52m-86 26h172m-185 5h198m-207 5h216" />
          <path
            d="M42 225h576M17 231h160m298 0h177M62 239h87m336 0h101M206 240h247"
            strokeLinecap="round"
          />
        </g>
      </defs>
      <circle cx="467" cy="105" r="68" fill="#fe7263" />
      <g stroke="#85d9bb" opacity=".4">
        <path d="M4 224v-44h25v-19h13v-9h10v9h12v23h25m490-15h15v-24h20v56h16v-14h16v37M55 123h47m-9-7h54M488 28h47m-17 7h60" />
        <path d="M14 89Q124 4 228 55T408 29" strokeDasharray="5 7" />
      </g>
      <path d="m395 27 4-4 13 1 10-8q6-3 3 3l-10 10 1 13-4 3-5-12-8 4-5-4 6-1z" fill="#e2fff3" />
      <use href="#hall" />
      <use href="#hall" transform="translate(0 352) scale(1 -.48)" opacity=".18" />
      <path d="M52 248h556l-43 40H124Z" fill="url(#water)" opacity=".25" />
    </svg>
  );
}
export function SignIn() {
  const [visible, setVisible] = useState(false),
    [busy, setBusy] = useState(false),
    [issue, setIssue] = useState('');
  async function submitLogin(form: FormData) {
    if (busy) return;
    setBusy(true);
    setIssue('');
    const username = form.get('username');
    const password = form.get('password');
    try {
      if (
        typeof username === 'string' &&
        typeof password === 'string' &&
        (await login(username.trim(), password))
      ) {
        window.location.replace('/');
        return;
      }
      setIssue('Check the Bangladesh username and password.');
    } catch {
      setIssue('Sign-in is unavailable. Please try again.');
    }
    setBusy(false);
  }
  return (
    <main className="welcome">
      <section className="hero">
        <Brand />
        <div className="greeting">
          <span className="eyebrow">
            <i className="flag" /> Bangladesh edition
          </span>
          <h1>
            Travel accounting
            <br />
            for Bangladesh.
          </h1>
          <p>Manage your travel partners, track ticket sales and review balances in taka.</p>
        </div>
        <Dhaka />
        <div className="heroFoot">
          <span>Dhaka, Bangladesh</span>
          <span>BDT &nbsp; · &nbsp; UTC +06:00</span>
        </div>
      </section>
      <section className="access">
        <form
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            void submitLogin(new FormData(e.currentTarget));
          }}
        >
          <span className="tag">
            <Globe2 size={15} /> Local development
          </span>
          <h2>Sign in</h2>
          <p>Open your Bangladesh workspace.</p>
          <label>
            Username
            <span className="input">
              <UserRound size={18} />
              <input autoComplete="username" required name="username" defaultValue="bd-admin" />
            </span>
          </label>
          <label>
            Password
            <span className="input">
              <KeyRound size={18} />
              <input
                autoComplete="current-password"
                placeholder="Enter your password"
                required
                name="password"
                type={visible ? 'text' : 'password'}
                maxLength={128}
              />
              <button
                type="button"
                className="plain"
                aria-label={visible ? 'Hide password' : 'Show password'}
                onClick={() => {
                  setVisible(!visible);
                }}
              >
                {visible ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </span>
          </label>
          {issue && (
            <div className="issue" role="alert">
              {issue}
            </div>
          )}
          <button className="primary" disabled={busy}>
            {busy ? (
              <>
                <LoaderCircle className="spin" size={17} /> Signing in
              </>
            ) : (
              <>
                Sign in <ArrowRight size={18} />
              </>
            )}
          </button>
          <details>
            <summary>Where do I get my local password?</summary>
            <p>
              On this computer, open <b>Copy Bangladesh Password.cmd</b> in the Bangladesh
              deployment folder, then paste the password above.
            </p>
          </details>
        </form>
      </section>
    </main>
  );
}
export function Logout({ generation }: { generation: string }) {
  const [pending, setPending] = useState(false);
  async function exitWorkspace() {
    setPending(true);
    try {
      await signOut(generation);
      window.location.replace('/');
    } catch {
      setPending(false);
      window.alert('Sign-out failed. Please try again.');
    }
  }
  return (
    <button
      className="exit"
      disabled={pending}
      onClick={() => {
        void exitWorkspace();
      }}
    >
      <LogOut size={16} /> Sign out
    </button>
  );
}
export function Sidebar({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <aside>
      <div className="line">
        <Brand />
        <button
          className="menu"
          aria-label="Workspace menu"
          aria-expanded={open}
          aria-controls="sidebar-nav"
          onClick={() => {
            setOpen(!open);
          }}
        >
          {open ? <X size={18} /> : <Menu size={18} />} Menu
        </button>
      </div>
      <nav
        id="sidebar-nav"
        aria-label="Workspace"
        className={open ? 'expanded' : ''}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('a')) setOpen(false);
        }}
      >
        {children}
      </nav>
      <div className="region">
        <i className="flag" />
        <div>
          Bangladesh<small>Asia/Dhaka · BDT</small>
        </div>
      </div>
    </aside>
  );
}
