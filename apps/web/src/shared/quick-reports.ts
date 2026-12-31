import { turnFor } from './seri-conversation';
export function needsModel(
  text: string,
  known: boolean,
  previous: string | undefined,
  admin = false,
) {
  return known ? undefined : turnFor(text, previous, admin);
}
// Never make an interactive question wait for a cold, busy or paging model.
export function modelWindow(parent: AbortSignal) {
  return AbortSignal.any([parent, AbortSignal.timeout(1450)]);
}
