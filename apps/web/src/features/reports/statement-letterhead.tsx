import Image from 'next/image';
import seriMechanLogo from './seri-mechan-travel.jpg';

export function StatementLetterhead({
  legalName,
  registrationNumber,
  synthetic,
}: {
  legalName: string;
  registrationNumber?: string | null;
  synthetic: boolean;
}) {
  const showLogo =
    synthetic || /^seri\s+mechan\s+travel(?:\s+sdn\.?\s+bhd\.?)?$/i.test(legalName.trim());
  return (
    <header className="statement-letterhead">
      {showLogo && (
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
      )}
      <div>
        <strong>{legalName}</strong>
        {registrationNumber && <div>Registration no. {registrationNumber}</div>}
      </div>
    </header>
  );
}
