'use client';
import Image from 'next/image';
import { createContext, useContext } from 'react';
import { brandingPath, type CompanyPrinting, type BrandQuery } from '@erp/contracts';
import { useCompanyQuery } from '@/entities/company-session';
import './print-branding.css';

export function usePrintBranding(
  document: BrandQuery['document'],
  journalId?: string | null,
  enabled = true,
  reference?: Pick<BrandQuery, 'journalNumber' | 'voucherId'>,
) {
  return useCompanyQuery<CompanyPrinting>(
    brandingPath,
    { document, ...reference, ...(journalId ? { journalId } : {}) },
    enabled,
  );
}
export const PrintProfile = createContext<CompanyPrinting | undefined>(undefined);
export function BrandLogo({ profile }: { profile?: CompanyPrinting }) {
  const current = useContext(PrintProfile);
  const value = profile ?? current;
  return value?.logo ? (
    <div className="brand-print-logo" data-size={value.size} data-position={value.position}>
      <Image
        src={value.logo}
        alt="Company logo"
        width={180}
        height={52}
        unoptimized
        loading="eager"
      />
    </div>
  ) : null;
}
export function BrandEnd({ profile }: { profile?: CompanyPrinting }) {
  const current = useContext(PrintProfile);
  const p = profile ?? current;
  if (!p?.version) return null;
  return (
    <div className="brand-print-end" data-size={p.size}>
      {p.contact && <div>{p.contact}</div>}
      {(p.stamp ?? p.signature ?? p.signatory) && (
        <div className="brand-sign">
          {p.stamp && (
            <Image
              src={p.stamp}
              alt="Company stamp"
              width={76}
              height={76}
              unoptimized
              loading="eager"
            />
          )}
          <div>
            {p.signature && (
              <Image
                src={p.signature}
                alt="Signature"
                width={136}
                height={52}
                unoptimized
                loading="eager"
              />
            )}
            {p.signatory && <strong>{p.signatory}</strong>}
            {p.designation && <small>{p.designation}</small>}
          </div>
        </div>
      )}
      {p.footer && <div>{p.footer}</div>}
    </div>
  );
}
