const routes = new Set([
  '/api/v1/me',
  '/api/v1/me/companies',
  '/api/v1/operations/exceptions',
  '/api/v1/operations/exceptions/summary',
  '/api/v1/travel/ticketing/reports/dashboard',
  '/api/v1/health/live',
  '/api/v1/health/ready',
]);

export function traceReleaseGateReads(fastify) {
  const started = new WeakMap();
  let remaining = 128;

  function write(stage, correlationId, route, elapsedMs, status) {
    process.stderr.write(
      JSON.stringify({
        event: 'release-gate.api-read',
        stage,
        correlationId,
        route,
        elapsedMs,
        status,
      }) + '\n',
    );
  }

  function finish(stage, request, status) {
    const trace = started.get(request);
    if (trace === undefined) return;
    started.delete(request);
    write(stage, request.id, trace.route, Math.round(performance.now() - trace.start), status);
  }

  fastify.addHook('onRequest', (request, _reply, done) => {
    // Fastify exposes a template for parameterized routes such as reports/:view.
    const route = request.url.split('?', 1)[0];
    if (remaining > 0 && request.method === 'GET' && routes.has(route)) {
      remaining -= 1;
      started.set(request, { route, start: performance.now() });
      write('received', request.id, route);
    }
    done();
  });
  fastify.addHook('onResponse', (request, reply, done) => {
    finish('responded', request, reply.statusCode);
    done();
  });
  fastify.addHook('onRequestAbort', (request, done) => {
    finish('aborted', request);
    done();
  });
}
