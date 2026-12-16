export async function control<T>(data: unknown): Promise<T> {
  const res = await fetch('/api/control', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-platform-action': '1' },
    body: JSON.stringify(data),
  });
  const json: unknown = await res.json();
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event('signed-out'));
    throw new Error(
      json && typeof json === 'object' && 'error' in json && typeof json.error === 'string'
        ? json.error
        : 'Please try again.',
    );
  }
  return json as T;
}
export function problem(e: unknown) {
  return e instanceof Error ? e.message : 'Unable to connect. Try again.';
}
