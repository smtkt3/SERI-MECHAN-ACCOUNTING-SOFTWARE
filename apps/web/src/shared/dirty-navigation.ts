// The active company session supplies the current editor's dirty state.
const checks = new Set<() => boolean>();

export function registerWorkspaceDirtyCheck(check: () => boolean) {
  if (!checks.size && typeof Navigation !== 'undefined')
    window.navigation.addEventListener('navigate', guardHistory);
  checks.add(check);
  return () => {
    checks.delete(check);
    if (!checks.size && typeof Navigation !== 'undefined')
      window.navigation.removeEventListener('navigate', guardHistory);
  };
}

export function hasUnsavedChanges() {
  return [...checks].some((check) => check());
}

export function confirmWorkspaceNavigation() {
  return (
    !hasUnsavedChanges() || window.confirm('Leave this page and discard your unsaved changes?')
  );
}

function guardHistory(event: NavigateEvent) {
  if (
    event.navigationType !== 'traverse' ||
    event.hashChange ||
    !event.destination.sameDocument ||
    !event.cancelable
  )
    return;
  if (!confirmWorkspaceNavigation()) event.preventDefault();
}
