'use strict';

const net = require('node:net');
const assert = require('node:assert/strict');

const redirect = Buffer.from(
  'HTTP/1.1 308 Permanent Redirect\r\nLocation: https://127.0.0.1:4866/sign-in\r\n' +
    'Cache-Control: no-store\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
);

const listener = net.createServer((client) => {
  client.on('error', () => client.destroy());
  client.setTimeout(5000, () => client.destroy());
  client.once('data', (first) => {
    if (first[0] !== 0x16) {
      client.end(redirect);
      return;
    }

    client.pause();
    // Caddy remains the TLS endpoint; this loopback listener never reads decrypted traffic.
    const upstream = net.createConnection({ host: '127.0.0.1', port: 54871 });
    client.on('close', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    upstream.on('close', () => client.destroy());
    upstream.on('connect', () => {
      client.setTimeout(0);
      upstream.write(first);
      client.pipe(upstream);
      upstream.pipe(client);
    });
  });
});

listener.on('error', (error) => {
  process.stderr.write('HQ loopback listener stopped: ' + error.code + '\n');
  process.exitCode = 1;
});
async function verify() {
  const base = 'https://127.0.0.1:4866';
  const options = () => ({ redirect: 'manual', signal: AbortSignal.timeout(10000) });
  const http = await fetch('http://127.0.0.1:4866/sign-in', options());
  assert.equal(http.status, 308);
  assert.equal(http.headers.get('location'), base + '/sign-in');
  await http.body?.cancel();
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const signIn = await fetch(base + '/sign-in', options());
      const ready = await fetch('https://127.0.0.1:54871/api/v1/health/ready', options());
      const legacy = await fetch('https://127.0.0.1:54871/sign-in', options());
      assert.equal(signIn.status, 200);
      assert((await signIn.text()).includes('Seri Mechan Accounting'));
      assert.equal(ready.status, 200);
      assert.equal((await ready.json()).status, 'ready');
      assert.equal(legacy.status, 307);
      assert.equal(legacy.headers.get('location'), base + '/sign-in');
      await legacy.body?.cancel();
      process.stdout.write('Verified HTTPS HQ sign-in on port 4866 and the legacy redirect.\n');
      return;
    } catch (error) {
      if (attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

if (process.argv[2] === '--verify') {
  verify().catch((error) => {
    process.stderr.write('HQ publish check: ' + error.message + '\n');
    process.exitCode = 1;
  });
} else {
  listener.listen(4866, '127.0.0.1');
}
