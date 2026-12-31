import { commandFeedback } from './command-sound';
import { ApiError } from './api-error';
import {
  beginSubmissionRequest,
  currentFormSubmission,
  showSubmissionIssues,
} from './form-validation';
import { notifySaved } from './save-feedback';

export async function withReadRecovery<T>(
  method: string,
  signal: AbortSignal | undefined,
  send: () => Promise<T>,
  transport: 'http' | 'queued-action' = 'http',
) {
  const started = performance.now();
  try {
    return await send();
  } catch (error) {
    if (
      method !== 'GET' ||
      signal?.aborted ||
      !(error instanceof ApiError) ||
      error.code === 'SESSION_REFRESH_UNAVAILABLE' ||
      error.code === 'AUTH_UNAVAILABLE' ||
      ![502, 503, 504].includes(error.status)
    )
      throw error;
    // A server action waits behind earlier actions, including their identity
    // checks. A slow user lookup can itself take 8s. Bound the retry window
    // separately from the HTTP request timeout, without replaying a command.
    const windowMs =
      transport === 'queued-action' && error.code === 'ERP_UNAVAILABLE' ? 30000 : 4000;
    if (performance.now() - started > windowMs) throw error;
    // Give a restarting service time to recover and stagger concurrent reads.
    // Never replay a command or restart a query the user has left.
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        clearTimeout(timer);
        reject(
          signal?.reason instanceof Error
            ? signal.reason
            : new DOMException('Aborted', 'AbortError'),
        );
      };
      const timer = setTimeout(
        () => {
          signal?.removeEventListener('abort', cancel);
          resolve();
        },
        250 + Math.floor(Math.random() * 150),
      );
      signal?.addEventListener('abort', cancel, { once: true });
    });
    signal?.throwIfAborted();
    if (performance.now() - started > windowMs) throw error;
    return send();
  }
}

// Both transports must tie pending forms and notifications to the confirmed
// operation, even when the HTTP request itself is made by a server action.
export async function workspaceRequest<T>(
  generation: string,
  path: string,
  companyId: string | undefined,
  options: { method?: string; body?: object; signal?: AbortSignal } | undefined,
  send: () => Promise<T>,
  transport: 'http' | 'queued-action' = 'http',
) {
  const method = options?.method ?? 'GET';
  if (path === 'local/history' || path === 'local/seri' || path === 'local/mail') return send();
  const form = options?.body ? currentFormSubmission() : undefined;
  const finish = method !== 'GET' && !options?.signal ? beginSubmissionRequest() : undefined;
  try {
    const result = await withReadRecovery(method, options?.signal, send, transport);
    if (method !== 'GET' && companyId) notifySaved(path, method, result, generation, companyId);
    if (method !== 'GET' && companyId)
      commandFeedback(generation, companyId, path, method, options?.body, { result });
    return result;
  } catch (error) {
    if (method !== 'GET' && companyId && !options?.signal?.aborted)
      commandFeedback(generation, companyId, path, method, options?.body, { error });
    if (form && error instanceof ApiError && error.issues?.length) {
      const unmatched = showSubmissionIssues(
        form,
        error.issues.map((issue) => ({
          field: issue.field ?? issue.path,
          message: issue.message,
        })),
      );
      error.fieldIssuesShown = unmatched.length === 0;
    }
    throw error;
  } finally {
    finish?.();
  }
}
