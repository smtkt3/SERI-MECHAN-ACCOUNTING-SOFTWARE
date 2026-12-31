'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Printer, X } from 'lucide-react';
import { Button } from '@erp/ui/button';

import './receipt-premium.css';

export function ReceiptPreview({
  title,
  children,
  close,
  controls,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  controls?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    return () => {
      node.close();
    };
  }, []);
  useEffect(() => {
    window.addEventListener('erp-session-lost', close);
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('erp-session-lost', close);
      window.removeEventListener('pagehide', close);
    };
  }, [close]);
  // Keep the preview and printed page on the same customer-safe markup.
  return createPortal(
    <dialog
      className="receipt-preview"
      ref={dialog}
      aria-label="Print preview"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="receipt-preview-bar">
        <strong>{title}</strong>
        {controls}
        <Button
          onClick={() => {
            window.print();
          }}
        >
          <Printer size={16} /> Print / Save PDF
        </Button>
        <Button variant="outline" aria-label="Close preview" onClick={close}>
          <X size={16} />
        </Button>
      </div>

      <div className="receipt-paper">{children}</div>
    </dialog>,
    document.body,
  );
}

export type ReceiptCopy = 'summary' | 'manifest' | 'customer' | 'detailed' | 'journal';

export function ReceiptPrintActions({
  group = false,
  allowJournal,
  secondary,
  renderCopy,
}: {
  group?: boolean;
  allowJournal: boolean;
  secondary: boolean;
  renderCopy: (mode: ReceiptCopy) => ReactNode;
}) {
  const [mode, setMode] = useState<ReceiptCopy>();
  const options = useRef<HTMLDetailsElement>(null);
  const choices = [
    ['summary', 'Group Summary'],
    ['manifest', 'Passenger List'],
    ['customer', 'Customer copy'],
    ['detailed', 'Detailed receipt'],
    ['journal', 'Print with journal reference'],
  ] as const;
  const variant = secondary ? 'outline' : 'primary';
  const allowed = choices.filter(
    ([kind]) =>
      (kind !== 'journal' || allowJournal) &&
      (group || (kind !== 'summary' && kind !== 'manifest')),
  );
  return (
    <div className="receipt-print-actions">
      <Button
        variant={variant}
        onClick={() => {
          setMode(group ? 'summary' : 'customer');
        }}
        aria-haspopup="dialog"
      >
        <Printer size={16} /> Print Receipt
      </Button>
      <details
        ref={options}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.currentTarget.open = false;
            e.currentTarget.querySelector('summary')?.focus();
          }
        }}
      >
        <summary className="button" data-variant={variant} aria-label="Receipt print options">
          <ChevronDown size={16} />
        </summary>
        <div className="receipt-copy-options">
          {allowed.map(([kind, label]) => (
            <Button
              key={kind}
              variant="ghost"
              aria-haspopup="dialog"
              onClick={() => {
                if (options.current) {
                  options.current.open = false;
                  options.current.querySelector('summary')?.focus();
                }
                setMode(kind);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      </details>
      {mode && (mode !== 'journal' || allowJournal) && (
        <ReceiptPreview
          title="Print preview"
          close={() => {
            setMode(undefined);
          }}

          controls={
            <select
              aria-label="Receipt copy"
              value={mode}
              onChange={(e) => {
                const choice = allowed.find(([kind]) => kind === e.target.value);
                if (choice) setMode(choice[0]);
              }}
            >
              {allowed.map(([kind, label]) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
            </select>
          }
        >
          {renderCopy(mode)}
        </ReceiptPreview>
      )}
    </div>
  );
}

export function ReceiptHeading({ children }: { children: ReactNode }) {
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = header.current;
    const bar = node?.closest('.shell')?.querySelector('.topbar');
    if (!node || !bar) return;
    const resize = () => {
      const pinned = ['sticky', 'fixed'].includes(window.getComputedStyle(bar).position);
      node.style.setProperty(
        '--receipt-top',
        pinned ? String(bar.getBoundingClientRect().height) + 'px' : '0px',
      );
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(bar);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <header ref={header} className="receipt-detail-heading">
      {children}
    </header>
  );
}
