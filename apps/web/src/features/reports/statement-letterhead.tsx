import { usePrintBranding, BrandLogo } from '@/shared/print-branding';
import type { CompanyPrinting } from '@erp/contracts';
import Image from 'next/image';
import seriMechanLogo from './seri-mechan-travel.jpg';

export function StatementLetterhead({
  legalName,
  profile,
  registrationNumber,
}: {
  profile?: CompanyPrinting;
  legalName: string;
  registrationNumber?: string | null;
  synthetic: boolean;
}) {
  const report = usePrintBranding('report', null, !profile);
  const brand = profile ?? report.data;
  const showLogo = /^seri\s+mechan\s+travel(?:\s+sdn\.?\s+bhd\.?)?$/i.test(legalName.trim());
  return (
    <header className="statement-letterhead" style={{ borderColor: brand?.accent }}>
      {brand?.version ? (
        <BrandLogo profile={brand} />
      ) : (
        showLogo && (
          <span className="statement-logo">
            <Image
              src={seriMechanLogo}
              alt="Seri Mechan Travel"
              width={223}
              height={49}
              unoptimized
              loading="eager"
            />
          </span>
        )
      )}
      <div>
        <strong>{legalName}</strong>
        {registrationNumber && <div>Registration no. {registrationNumber}</div>}
        {brand?.contact && <div>{brand.contact}</div>}
      </div>
    </header>
  );
}
