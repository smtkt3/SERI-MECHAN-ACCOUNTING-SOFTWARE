'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, History } from 'lucide-react';
import WorkspaceLink from '@/shared/workspace-link';
import { resolveShortcuts, type NavigationItem } from './workspace-destinations';

// Only catalogue routes live in memory, never document IDs, searches or party names.
export function useRecentPages(
  scope: string | undefined,
  page: NavigationItem | undefined,
  destinations: NavigationItem[],
) {
  const [history, setHistory] = useState<{ scope?: string; paths: string[] }>({ paths: [] });
  const path =
    page?.path === '/ticketing/new-receipt' &&
    destinations.some((item) => item.path === '/ticketing/receipt-vouchers')
      ? '/ticketing/receipt-vouchers'
      : page?.path;
  useEffect(() => {
    setHistory((previous) => {
      const paths = previous.scope === scope ? previous.paths : [];
      if (!scope || path === undefined) return { scope, paths };
      return { scope, paths: [path, ...paths.filter((item) => item !== path)].slice(0, 7) };
    });
  }, [scope, path]);
  if (!scope || history.scope !== scope) return [];
  return resolveShortcuts(
    history.paths.filter((item) => item !== path),
    destinations,
  );
}

export function RecentPages({
  base,
  page,
  previous,
}: {
  base: string;
  page?: NavigationItem;
  previous: NavigationItem[];
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [page, base]);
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
