'use client';
import Link from 'next/link';
import { useLinkStatus } from 'next/link';
import { useRouter } from 'next/navigation';
import { useContext, useEffect, useRef } from 'react';
import { accessPath, allowsPage } from '@erp/contracts';
import { SectionContext } from './section-context';
import { settingsSectionKey } from './settings-routes';
import type { ComponentProps } from 'react';
import { confirmWorkspaceNavigation } from './dirty-navigation';

function PendingLink() {
  const { pending } = useLinkStatus();
  return pending ? <span className="link-pending" role="status" aria-label="Opening page" /> : null;
}

let nextWarmup = 0;

/** Keep private routes on demand and protect unfinished company work. */
export default function WorkspaceLink({
  children,
  onNavigate,
  onFocus,
  onMouseEnter,
  onMouseLeave,
  onBlur,
  warmOnIntent = false,
  ...props
}: ComponentProps<typeof Link> & { warmOnIntent?: boolean }) {
  const router = useRouter();
  const policy = useContext(SectionContext);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function cancel() {
    clearTimeout(timer.current);
  }
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  function warm() {
    cancel();
    const target = props.href;
    if (
      !warmOnIntent ||
      typeof target !== 'string' ||
      !target.startsWith('/workspace/') ||
      props['aria-current'] === 'page'
    )
      return;
    timer.current = setTimeout(() => {
      if (Date.now() < nextWarmup) return;
      nextWarmup = Date.now() + 750;
      router.prefetch(target);
    }, 120);
  }
  if (policy && typeof props.href === 'string' && props.href.startsWith('/workspace/')) {
    const relative = '/' + props.href.split('/').slice(4).join('/');
    const [section, action] = accessPath(settingsSectionKey(relative), policy);
    if (!allowsPage(policy, section, action)) return null;
  }
  return (
    <Link
      {...props}
      prefetch={false}
      onFocus={(event) => {
        onFocus?.(event);
        warm();
      }}
      onBlur={(event) => {
        onBlur?.(event);
        cancel();
      }}
      onMouseEnter={(event) => {
        onMouseEnter?.(event);
        warm();
      }}
      onMouseLeave={(event) => {
        onMouseLeave?.(event);
        cancel();
      }}
      onNavigate={(event) => {
        cancel();
        if (
          !(typeof props.href === 'string' && props.href.startsWith('#')) &&
          !confirmWorkspaceNavigation()
        ) {
          event.preventDefault();
          return;
        }
        onNavigate?.(event);
      }}
    >
      {children}
      <PendingLink />
    </Link>
  );
}
