import { useEffect, useRef } from 'react';
import { Printer } from 'lucide-react';
import type { PlatformPreferences, Subscriber } from '@erp/contracts';
import { day, money } from './utils';
export function Statement({
  business: b,
  prefs,
  close,
}: {
  business: Subscriber;
  prefs: PlatformPreferences;
  close: () => void;
}) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = el.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  const { general: g, billing: p } = prefs;
  const number = [p.prefix, b.code.toUpperCase(), b.start.replaceAll('-', '')].join('-');
  return (
    <dialog ref={el} className="sub-statement" aria-label="Subscription statement" onCancel={close}>
      <article>
        <div className="pref-identity">
          {g.logo && <img width={50} height={50} src={g.logo} alt="" />}
          <div>
            <h2>{g.legalName}</h2>
            <small>{g.registration}</small>
            <p>{g.address}</p>
          </div>
        </div>
        <header>
          <h3>Subscription statement</h3>
          <b>{number}</b>
        </header>
        <div>
          <small>Prepared for</small>
          <h3>{b.name}</h3>
          <p>{[b.billingEmail, b.contactEmail, b.email].find(Boolean)}</p>
        </div>
        <dl>
          {Object.entries({
            Subscription: b.plan + ' · ' + b.cycle,
            'Service period': day(b.start) + ' – ' + day(b.end),
            'Term price': money(b.price),
            'Payments received': money(b.paid),
            'Amount due': money(b.due),
          }).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <div>
          <b>Payment options</b>
          <p>{p.methods.join(' · ')}</p>
          {p.bank && p.methods.includes('Bank transfer') && (
            <p>
              {p.bank} · {p.holder} · {p.account}
            </p>
          )}
          <p>{p.instructions}</p>
        </div>
        <div>
          <small>{[g.supportEmail, g.phone].filter(Boolean).join(' · ')}</small>
          <small>Current subscription balance in MYR. This statement is for reference only.</small>
        </div>
        <footer>
          <button className="btn" onClick={close}>
            Close
          </button>
          <button
            className="btn primary"
            onClick={() => {
              window.print();
            }}
          >
            <Printer />
            Print / Save PDF
          </button>
        </footer>
      </article>
    </dialog>
  );
}
