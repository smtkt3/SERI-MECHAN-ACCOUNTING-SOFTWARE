'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, History } from 'lucide-react';
import WorkspaceLink from '@/shared/workspace-link';

interface Page {
  title: string;
  path: string;
}

// Only keep navigation destinations in memory. Never record document IDs, searches or party names.
export function RecentPages({ base, page }: { base: string; page?: Page }) {
  const [visits, setVisits] = useState<Page[]>([]);
  const menu = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (menu.current) menu.current.open = false;
    if (page)
      setVisits((previous) =>
        [page, ...previous.filter((entry) => entry.path !== page.path)].slice(0, 7),
      );
  }, [page]);
  useEffect(() => {
    if (!open) return;
    function dismiss(event: Event) {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);
  const previous = visits.filter((entry) => entry.path !== page?.path);
  if (!previous.length) return null;
  return (
    <details
      ref={menu}
      className="recent-pages"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      }}
    >
      <summary aria-label="Recent pages" title="Recent pages">
        <History size={15} aria-hidden="true" />
        <span>Recent pages</span>
        <ChevronDown size={13} aria-hidden="true" />
      </summary>
      {open && (
        <ul>
          {previous.map((entry) => (
            <li key={entry.path}>
              <WorkspaceLink
                href={base + entry.path}
                onNavigate={() => {
                  if (menu.current) menu.current.open = false;
                }}
              >
                {entry.title}
              </WorkspaceLink>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
