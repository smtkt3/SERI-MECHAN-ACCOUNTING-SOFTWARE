import { useSyncExternalStore } from 'react';

function subscribe(listener: () => void) {
  // Client-side routing can update pushState without firing hashchange.
  window.addEventListener('hashchange', listener);
  const navigation: EventTarget | undefined =
    'navigation' in window ? window.navigation : undefined;
  navigation?.addEventListener('currententrychange', listener);
  return () => {
    window.removeEventListener('hashchange', listener);
    navigation?.removeEventListener('currententrychange', listener);
  };
}

export function useUrlFragment() {
  return useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => '',
  );
}
