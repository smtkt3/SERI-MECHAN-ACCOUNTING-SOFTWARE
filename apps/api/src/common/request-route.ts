// Only the registered template may reach diagnostics, audit events or error metadata.
// Fastify can reject a request before a route is matched.
export function requestRoute(request: { routeOptions?: { url?: string | undefined } }) {
  return request.routeOptions?.url ?? '/unmatched';
}
