'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { onSaved } from '@/shared/save-feedback';

export function SaveNotice({ generation, companyId }: { generation: string; companyId: string }) {
  const [notice, setNotice] = useState<{ text: string }>();
  useEffect(
    () =>
      onSaved((text, session, company) => {
        if (generation === session && companyId === company) setNotice({ text });
      }),
    [companyId, generation],
  );
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => {
      setNotice(undefined);
    }, 4000);
    return () => {
      clearTimeout(timer);
    };
  }, [notice]);
  return (
    <div role="status" aria-live="polite" aria-atomic="true">
      {notice && (
        <div className="save-notice">
          <CheckCircle2 size={17} aria-hidden="true" /> {notice.text}
          <button
            type="button"
            aria-label="Dismiss confirmation"
            onClick={() => {
              setNotice(undefined);
            }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
