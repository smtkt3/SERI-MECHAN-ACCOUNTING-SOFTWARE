'use client';
import { useEffect, useState } from 'react';
import Image from 'next/image';
import { BookOpenCheck } from 'lucide-react';
import { useCompany } from '@/entities/company-session';
import { usePrintBranding } from './print-branding';
import './company-identity.css';

// Opt-in device memory is limited to the public-facing mark and label.
const key = 'workspace.remembered-mark.v1';
interface Mark {
  name: string;
  logo?: string;
}
function remembered(): Mark | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (
      !value ||
      typeof value !== 'object' ||
      !('name' in value) ||
      typeof value.name !== 'string' ||
      value.name.length > 160
    )
      return;
    const url = 'logo' in value ? value.logo : undefined;
    return {
      name: value.name,
      logo:
        typeof url === 'string' &&
        url.length <= 120000 &&
        /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(url)
          ? url
          : undefined,
    };
  } catch {
    return;
  }
}
export function Identity({ mark }: { mark?: Mark }) {
  return (
    <>
      <span className="brand-icon" data-custom={!!mark?.logo}>
        {mark?.logo ? (
          <Image unoptimized width={34} height={34} src={mark.logo} alt="" loading="eager" />
        ) : (
          <BookOpenCheck size={19} aria-hidden="true" />
        )}
      </span>
      <div className="company-title">
        <strong title={mark?.name}>{mark?.name ?? 'Seri Mechan'}</strong>
        <small>Accounting workspace</small>
      </div>
    </>
  );
}
export function CompanyIdentity() {
  const { company } = useCompany();
  const { data } = usePrintBranding('workspace');
  const name = data?.displayName?.trim() ? data.displayName : company.legalName;
  const logo = data?.compactLogo ?? data?.logo;
  useEffect(() => {
    if (!data) return;
    try {
      if (localStorage.getItem(key) === null) return;
      if (data.workspaceIdentity) localStorage.setItem(key, JSON.stringify({ name, logo }));
      else localStorage.removeItem(key);
    } catch {
      /* Storage is optional. */
    }
  }, [data, name, logo]);
  return <Identity mark={data?.workspaceIdentity ? { name, logo } : undefined} />;
}
export function SignInIdentity() {
  const [mark, update] = useState<Mark>();
  useEffect(() => {
    update(remembered());
  }, []);
  return <Identity mark={mark} />;
}
export function DeviceIdentity() {
  const { data } = usePrintBranding('workspace');
  const { company } = useCompany();
  const [saved, remember] = useState(false);
  const [failed, fail] = useState(false);
  useEffect(() => {
    remember(!!remembered());
  }, []);
  if (!data?.workspaceIdentity) return null;
  return (
    <label className="brand-check">
      <input
        type="checkbox"
        checked={saved}
        onChange={(e) => {
          try {
            if (e.target.checked)
              localStorage.setItem(
                key,
                JSON.stringify({
                  name: data.displayName?.trim() ? data.displayName : company.legalName,
                  logo: data.compactLogo ?? data.logo,
                }),
              );
            else localStorage.removeItem(key);
            remember(e.target.checked);
            fail(false);
          } catch {
            fail(true);
          }
        }}
      />
      Remember the logo and name on this device’s sign-in page
      {failed && <small role="alert">Browser storage unavailable</small>}
    </label>
  );
}
