import { ApiError } from '@/shared/api-error';

// No retry of a financial write. A different replica may check the same key
// before the original request has entered its company transaction.
export async function resolvePosting<T extends { operationId: string }, R>(
  input: T,
  pending: { current: T | null },
  send: (payload: T & { checkOnly?: boolean }) => Promise<R>,
  checking: (active: boolean) => void,
) {
  const original = pending.current ?? input;
  const operatorCheck = pending.current !== null;
  if (!operatorCheck) {
    try {
      return await send(original);
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.code !== 'WORKFLOW_POSTING_UNRESOLVED'
      )
        throw error;
      pending.current = original;
      checking(true);
    }
  }
  try {
    return await send({ ...original, checkOnly: true });
  } catch (error) {
    // An immediate miss alone must never clear the operation after a timeout.
    if (operatorCheck && error instanceof ApiError && error.code === 'VOUCHER_POSTING_ABSENT') {
      pending.current = null;
      checking(false);
      throw error;
    }
    throw new ApiError(409, 'WORKFLOW_POSTING_UNRESOLVED');
  }
}
