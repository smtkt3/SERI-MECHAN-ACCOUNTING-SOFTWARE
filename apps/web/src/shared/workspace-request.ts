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
) {
  const started = performance.now();
  try {
    return await send();
  } catch (error) {
    if (
      method !== 'GET' ||
      signal?.aborted ||
      performance.now() - started > 4000 ||
      !(error instanceof ApiError) ||
      ![502, 503, 504].includes(error.status)
    )
      throw error;
    // Retry a transient read once. A write with an uncertain result needs explicit reconciliation.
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
) {
  const method = options?.method ?? 'GET';
  const form = options?.body ? currentFormSubmission() : undefined;
  const finish = method !== 'GET' && !options?.signal ? beginSubmissionRequest() : undefined;
  try {
    const result = await withReadRecovery(method, options?.signal, send);
    if (method !== 'GET' && companyId) notifySaved(path, method, result, generation, companyId);
    return result;
  } catch (error) {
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
