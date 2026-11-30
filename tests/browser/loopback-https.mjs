import { createServer } from 'node:https';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';

export async function startLoopbackHttps({ port, upstream, key, cert }) {
  const server = createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    (incoming, outgoing) => {
      const headers = { ...incoming.headers, host: '127.0.0.1:' + upstream };
      for (const name of Object.keys(headers)) {
        if (name === 'forwarded' || name.startsWith('x-forwarded-')) delete headers[name];
      }
      const local = request(
        {
          hostname: '127.0.0.1',
          port: upstream,
          method: incoming.method,
          path: incoming.url,
          headers,
        },
        (result) => {
          outgoing.writeHead(result.statusCode, result.headers);
          result.pipe(outgoing);
        },
      );
      local.on('error', () => {
        if (!outgoing.headersSent) outgoing.writeHead(503, { 'Cache-Control': 'no-store' });
        outgoing.end();
      });
      incoming.pipe(local);
    },
  );
  await new Promise((resolve, reject) =>
    server.listen(port, '127.0.0.1', resolve).on('error', reject),
  );
  return {
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}
