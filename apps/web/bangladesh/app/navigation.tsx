'use client';
import Link from 'next/link';
import { useState, useEffect, useRef } from 'react';
import {
  CalendarDays,
  ChartNoAxesCombined,
  CircleDollarSign,
  Landmark,
  LayoutDashboard,
  BookOpenCheck,
  Bell,
  Inbox,
  Search,
  ChevronRight,
  Plane,
  Files,
  Settings,
  ShieldCheck,
  NotebookTabs,
  LibraryBig,
  TicketCheck,
  CodeXml,
  X,
} from 'lucide-react';
import { useMenu } from './catalogue';
import { href, taxGroup, type Item } from './routes';
import { useDrafts } from './preview-store';
const groups = [
  ['Ticketing', Plane],
  ['Voucher', Files],
  ['Cheque', Landmark],
  [taxGroup, BookOpenCheck],
  ['Reports', ChartNoAxesCombined],
  ['Finance review', NotebookTabs],
  ['Master Entry', LibraryBig],
  ['User Accessibility', ShieldCheck],
  ['Settings', Settings],
  ['Developer', CodeXml],
] as const;
const icons: Record<string, typeof Plane> = {
  overview: LayoutDashboard,
  tickets: TicketCheck,
  due: CircleDollarSign,
  calendar: CalendarDays,
  exceptions: Inbox,
};
export function Menu({ page, date }: { page: Item; date: string }) {
  const menu = useMenu();
  function link(item: Item) {
    const Icon = icons[item.id];
    return (
      <Link
        href={href(item.id, date)}
        prefetch={false}
        key={item.id}
        aria-current={page.id === item.id ? 'page' : undefined}
      >
        {Icon && <Icon size={17} />}
        {item.title}
      </Link>
    );
  }
  return (
    <>
      <div className="group">Workspace</div>
      {menu.filter((i) => i.group === 'Workspace').map(link)}
      <div className="group">Operations</div>
      {groups.map(([name, Icon]) => (
        <details key={name} open={name === page.group} className="bdGroup">
          <summary>
            <Icon size={17} />
            {name}
            <ChevronRight size={14} />
          </summary>
          {menu.filter((i) => i.group === name).map(link)}
        </details>
      ))}
    </>
  );
}
export function Finder({ scope }: { scope: string }) {
  const menu = useMenu();
  const ref = useRef<HTMLDialogElement>(null);
  const [q, search] = useState('');
  const { drafts } = useDrafts(scope);
  function open() {
    search('');
    ref.current?.showModal();
    ref.current?.querySelector('input')?.focus();
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        open();
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => {
      window.removeEventListener('keydown', shortcut);
    };
  }, []);
  const term = q.toLowerCase().trim();
  const results = [
    ...drafts.map((d) => ({
      url: href(d.view) + '&draft=' + d.id,
      title: d.title,
      group: d.view === 'receipt' ? 'Receipt' : 'Working copy',
    })),
    ...menu.map((i) => ({ url: href(i.id), title: i.title, group: i.group })),
  ]
    .filter((i) => (i.title + ' ' + i.group).toLowerCase().includes(term))
    .sort((a, b) =>
      a.title.toLowerCase() === term && b.title.toLowerCase() !== term
        ? -1
        : b.title.toLowerCase() === term && a.title.toLowerCase() !== term
          ? 1
          : 0,
    );
  return (
    <>
      <button className="findBtn" onClick={open} aria-label="Find pages and records">
        <Search size={16} />
        <span>
          Search <kbd>Ctrl K</kbd>
        </span>
      </button>
      <Link
        href={href('exceptions')}
        prefetch={false}
        aria-label="Open Exception Inbox"
        className="plain"
      >
        <Bell size={18} />
      </Link>
      <dialog ref={ref} className="finder" aria-label="Find pages and records">
        <div className="line">
          <Search size={18} />
          <input
            type="search"
            placeholder="Find pages and records"
            aria-label="Search workspace"
            value={q}
            onChange={(e) => {
              search(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') ref.current?.querySelector('a')?.click();
            }}
          />
          <button className="plain" aria-label="Close search" onClick={() => ref.current?.close()}>
            <X size={17} />
          </button>
        </div>
        <section>
          {results.map((i) => (
            <Link key={i.url} prefetch={false} href={i.url} onClick={() => ref.current?.close()}>
              {i.title}
              <small>{i.group}</small>
            </Link>
          ))}
          {!results.length && <p>No matches</p>}
        </section>
      </dialog>
    </>
  );
}
