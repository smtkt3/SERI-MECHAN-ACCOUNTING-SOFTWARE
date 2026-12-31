import 'server-only';
import { AuthDependencyFailure } from './request-trace';

// Retry just the provider's read-only user lookup, inside the existing
// verification lock. Never repeat a refresh, login or business command.
export async function readSessionUser<T extends { error: { status?: number | undefined } | null }>(
  lookup: () => Promise<T>,
  active: () => Promise<boolean>,
) {
  const first = await lookup();
  if (!first.error || (first.error.status && ![502, 503, 504].includes(first.error.status)))
    return first;
  await new Promise((resolve) => setTimeout(resolve, 250));
  if (!(await active())) return null;
  const next = await lookup();
  if (next.error && (!next.error.status || next.error.status >= 500))
    throw new AuthDependencyFailure('user', next.error.status, true);
  return next;
}
