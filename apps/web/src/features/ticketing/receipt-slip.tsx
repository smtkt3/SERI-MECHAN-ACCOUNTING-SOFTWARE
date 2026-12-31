'use client';

import { useState } from 'react';
import { ReceiptPreview } from './receipt-preview';
import { Hourglass, Printer, RotateCw } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { BrandLogo, BrandEnd, usePrintBranding } from '@/shared/print-branding';
import './sale-ticket-print.css';

// Portal uses the same exclusive print layout as an individual ticket.
// Only the explicitly supplied customer fields are rendered.
export function ReceiptSlip({
  title,
  voucherId,
  receipt,
  fields,
  label,
}: {
  title: string;
  voucherId?: string;
  receipt?: string | null;
  fields: [string, string][];
  label: string;
}) {
  const { company } = useCompany();
  const [printing, setPrinting] = useState(false);
  const voucher = usePrintBranding(
    'voucher',
    undefined,
    !!voucherId && printing,
    voucherId ? { voucherId } : undefined,
  );
  const available = !voucherId || !!voucher.data;
  const retry = printing && !available && voucher.isError && !voucher.isFetching;
  const loading = printing && !available && !retry;
  const action = retry ? 'Retry payment print' : loading ? 'Loading payment copy…' : label;
  const Icon = retry ? RotateCw : loading ? Hourglass : Printer;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="receipt-row-print"
        title={action}
        disabled={loading}
        aria-busy={loading}
        aria-haspopup="dialog"
        aria-label={action}
        onClick={() => {
          if (retry) void voucher.refetch();
          else setPrinting(true);
        }}
      >
        <Icon size={15} aria-hidden="true" />
      </Button>
      {printing && available && (
        <ReceiptPreview
          title={title}
          close={() => {
            setPrinting(false);
          }}
        >
          <article className="sale-ticket-print-copy" aria-label={title}>
            <BrandLogo profile={voucherId ? voucher.data : undefined} />
            <header>
              <p>{company.legalName}</p>
              <h1>{title}</h1>
              <p>Receipt · {receipt ?? '—'}</p>
            </header>
            <dl>
              {fields.map(([key, value], i) => (
                <div key={i}>
                  <dt>{key}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <BrandEnd profile={voucherId ? voucher.data : undefined} />
          </article>
        </ReceiptPreview>
      )}
    </>
  );
}
