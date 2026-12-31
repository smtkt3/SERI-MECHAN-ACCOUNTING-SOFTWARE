'use client';

import { withFee } from '@/shared/agency-fee';
import { useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { TicketDocument, TicketSaleDraft } from '@erp/contracts';

import { accountingDay, summaryMoney } from '@/shared/format';
import { ReceiptPreview } from './receipt-preview';
import { BrandLogo, BrandEnd } from '@/shared/print-branding';
import './sale-ticket-print.css';

interface SaleTicketPrintInput {
  ticket: Pick<
    TicketSaleDraft['lines'][number],
    'ticketNumber' | 'passenger' | 'category' | 'carrier' | 'flight' | 'sell'
  > & { ancillaries?: { service: string; details?: string; sell: string; agencyFee: string }[] };
  companyName: string;
  status: TicketDocument['status'];
  documentNumber?: string | null;
  route: string;
  travelDate: string;
  pnr: string;
  currency: string;
}

function displayValue(value?: string | null) {
  const trimmed = (value ?? '').trim();
  return trimmed.length > 0 ? trimmed : '\u2014';
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function SaleTicketPrintCopy({
  ticket,
  companyName,
  status,
  documentNumber,
  route,
  travelDate,
  pnr,
  currency,
}: SaleTicketPrintInput) {
  return (
    <article className="sale-ticket-print-copy" aria-label="Individual ticket copy">
      <BrandLogo />
      <header>
        <p>{companyName}</p>
        <h1>Individual ticket copy</h1>
        <p>
          <strong>Document status</strong> {capitalize(status)}
        </p>
        {documentNumber && (
          <p>
            <strong>Document number</strong> {documentNumber}
          </p>
        )}
      </header>
      <dl>
        <div>
          <dt>Ticket number</dt>
          <dd>{displayValue(ticket.ticketNumber)}</dd>
        </div>
        <div>
          <dt>Passenger</dt>
          <dd>{displayValue(ticket.passenger)}</dd>
        </div>
        <div>
          <dt>Category</dt>
          <dd>{capitalize(ticket.category)}</dd>
        </div>
        <div>
          <dt>Route</dt>
          <dd>{displayValue(route)}</dd>
        </div>
        <div>
          <dt>Travel date</dt>
          <dd>{displayValue(accountingDay(travelDate))}</dd>
        </div>
        <div>
          <dt>Carrier</dt>
          <dd>{displayValue(ticket.carrier)}</dd>
        </div>
        {ticket.flight && (
          <div>
            <dt>Flight</dt>
            <dd>{ticket.flight}</dd>
          </div>
        )}
        <div>
          <dt>PNR</dt>
          <dd>{displayValue(pnr)}</dd>
        </div>
        {ticket.ancillaries?.map((a, i) => (
          <div key={i}>
            <dt>
              {a.service} {a.details}
            </dt>
            <dd>
              {summaryMoney(withFee(a.sell, a.agencyFee), currency)}
              {/[1-9]/.test(a.agencyFee) && ' incl. fee ' + summaryMoney(a.agencyFee, currency)}
            </dd>
          </div>
        ))}
        <div>
          <dt>Selling amount</dt>
          <dd>{ticket.sell ? currency + ' ' + summaryMoney(ticket.sell, currency) : '—'}</dd>
        </div>
      </dl>
      <BrandEnd />
    </article>
  );
}

export function useSaleTicketPrint(previewKey?: string) {
  const [copy, setCopy] = useState<(SaleTicketPrintInput & { previewKey?: string }) | null>(null);
  const printing = useRef(false);

  useEffect(() => {
    function clearCopy() {
      printing.current = false;
      setCopy(null);
    }

    window.addEventListener('afterprint', clearCopy);
    window.addEventListener('erp-session-lost', clearCopy);
    window.addEventListener('pagehide', clearCopy);
    return () => {
      window.removeEventListener('afterprint', clearCopy);
      window.removeEventListener('erp-session-lost', clearCopy);
      window.removeEventListener('pagehide', clearCopy);
    };
  }, []);

  function printTicket({
    ticket,
    companyName,
    status,
    documentNumber,
    route,
    travelDate,
    pnr,
    currency,
  }: SaleTicketPrintInput) {
    if (printing.current) return;

    // Keep only customer-facing values in the detached print view.
    const { ticketNumber, passenger, category, carrier, flight, sell } = ticket;
    const selected = {
      ticket: {
        ticketNumber,
        passenger,
        category,
        carrier,
        flight,
        sell,
        ancillaries: ticket.ancillaries?.map(({ service, details, sell, agencyFee }) => ({
          service,
          details,
          sell,
          agencyFee,
        })),
      },
      companyName,
      status,
      documentNumber,
      route,
      travelDate,
      pnr,
      currency,
    };
    if (previewKey) {
      setCopy({ ...selected, previewKey });
      return;
    }
    printing.current = true;
    try {
      flushSync(() => {
        setCopy(selected);
      });
      window.print();
    } catch (error) {
      printing.current = false;
      setCopy(null);
      throw error;
    }
  }

  return {
    printTicket,
    ticketPrintCopy:
      !copy || copy.previewKey !== previewKey ? null : previewKey ? (
        <ReceiptPreview
          title="Individual ticket copy"
          close={() => {
            setCopy(null);
          }}
        >
          <SaleTicketPrintCopy {...copy} />
        </ReceiptPreview>
      ) : (
        createPortal(<SaleTicketPrintCopy {...copy} />, document.body)
      ),
  };
}
