'use client';
import { useCompany } from '@/entities/company-session';
import { BrandLogo, usePrintBranding } from './print-branding';
import './company-identity.css';

export function ReportIdentity({ fallback = false }: { fallback?: boolean }) {
  const { company, caps } = useCompany();
  const { data } = usePrintBranding(
    'report',
    null,
    caps.permissions.includes('platform.company.read'),
  );
  return (
    <div
      className={'report-identity' + (fallback ? ' default-identity' : '')}
      style={{ borderColor: data?.accent }}
      data-align={data?.position}
    >
      <BrandLogo profile={data} />
      <div>
        <strong>{company.legalName}</strong>
        {data?.contact && <small>{data.contact}</small>}
      </div>
    </div>
  );
}
