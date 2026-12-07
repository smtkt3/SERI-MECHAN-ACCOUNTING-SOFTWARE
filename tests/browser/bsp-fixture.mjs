import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
const require = createRequire(new URL('../../apps/worker/package.json', import.meta.url));
const { Server, utils } = require('ssh2');
const hash = (b) => createHash('sha256').update(b).digest('hex');
export async function ownedSftp() {
  const pair = utils.generateKeyPairSync('ed25519'),
    password = randomBytes(24).toString('hex');
  const fingerprint =
    'SHA256:' +
    createHash('sha256')
      .update(utils.parseKey(pair.private).getPublicSSH())
      .digest('base64')
      .replace(/=+$/, '');
  const files = new Map(),
    clients = new Set();
  let mode = 'normal';
  const mtime = Math.floor(Date.now() / 1000);
  const server = new Server({ hostKeys: [pair.private] }, (client) => {
    clients.add(client);
    client.on('error', () => {}).on('close', () => clients.delete(client));
    client.on('authentication', (c) =>
      c.method === 'password' && c.username === 'fixture' && c.password === password
        ? c.accept()
        : c.reject(['password']),
    );
    client.on('ready', () =>
      client.on('session', (accept) =>
        accept().on('sftp', (open) => {
          const s = open(),
            handles = new Map();
          let count = 0;
          const handle = (id, path) => {
            const key = String(++count);
            handles.set(key, { path, index: 0 });
            s.handle(id, Buffer.from(key));
          };
          const attrs = (name) => ({
            mode: name === '/in' ? 0o40700 : 0o100600,
            mtime,
            atime: mtime,
            size: files.get(name)?.length ?? 0,
            uid: 1,
            gid: 1,
          });
          const stat = (id, path) =>
            path === '/in' || files.has(path) ? s.attrs(id, attrs(path)) : s.status(id, 2);
          s.on('REALPATH', (id, path) =>
            s.name(id, [{ filename: path, longname: path, attrs: attrs(path) }]),
          );
          s.on('LSTAT', stat).on('STAT', stat);
          s.on('OPENDIR', (id, path) => (path === '/in' ? handle(id, path) : s.status(id, 2)));
          s.on('READDIR', (id, h) => {
            const cursor = handles.get(h.toString());
            if (!cursor || cursor.index++) return s.status(id, 1);
            const list = [...files].map(([path]) => ({
              filename: path.slice(4),
              longname: path,
              attrs: attrs(path),
            }));
            return list.length ? s.name(id, list) : s.status(id, 1);
          });
          s.on('OPEN', (id, path, flags) =>
            flags === 1 && files.has(path) ? handle(id, path) : s.status(id, 3),
          );
          s.on('FSTAT', (id, h) => stat(id, handles.get(h.toString())?.path));
          s.on('READ', (id, h, offset, length) => {
            const path = handles.get(h.toString())?.path,
              data = files.get(path);
            if (mode === 'slow-read' && data && offset < data.length) {
              // A slow, live transfer: every read completes within the transport operation timeout.
              setTimeout(() => {
                if (!s.destroyed) s.data(id, data.subarray(offset, offset + 12));
              }, 700).unref();
              return;
            }
            if (mode === 'disconnect' || mode === 'persistent-read-disconnect') {
              if (mode === 'disconnect') mode = 'normal';
              client.end();
              return;
            }
            if (!data || offset >= data.length) return s.status(id, 1);
            s.data(id, data.subarray(offset, offset + length));
            if (mode === 'changing') {
              mode = 'normal';
              files.set(path, Buffer.concat([data, Buffer.from(' ')]));
            }
          });
          s.on('CLOSE', (id, h) => {
            handles.delete(h.toString());
            s.status(id, 0);
          });
        }),
      ),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const feed = {
    host: '127.0.0.1',
    port: server.address().port,
    directory: '/in',
    fingerprint,
    secretRef: 'BSP_SFTP_OWNED_FIXTURE',
    authMode: 'password',
    publisher: 'LOCAL',
    feed: 'TEST',
    agency: 'SYNTHETIC',
    source: 'legacy:Isolated booking desk',
    suffix: '.bsp',
    parser: 'synthetic-v1',
    completion: 'sha256-marker',
    encryption: 'none',
    pollSeconds: 15,
    overlapDays: 7,
    enabled: true,
  };
  return {
    feed,
    credentials: { username: 'fixture', password },
    put(name, bytes, complete = true) {
      const p = '/in/' + name;
      files.set(p, bytes);
      if (complete) files.set(p + '.sha256', Buffer.from(hash(bytes)));
      else files.delete(p + '.sha256');
    },
    fault(value) {
      mode = value;
    },
    async close() {
      for (const c of clients) c.end();
      await new Promise((done) => server.close(done));
    },
  };
}
export function ownedStorage(token) {
  const objects = new Map();
  let frozen = false;
  let pending = 0;
  const handler = async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end();
      return;
    }
    const path = req.url;
    if (path.startsWith('/storage/v1/bucket/')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"public":false}');
      return;
    }
    if (
      !/^\/storage\/v1\/object\/[^/]+\/bsp\/[\da-f-]{36}\/[\da-f-]{36}\/[\da-f]{64}$/.test(path)
    ) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === 'POST') {
      if (objects.has(path)) {
        res.writeHead(409).end();
        return;
      }
      if (frozen) return res.writeHead(503).end();
      pending++;
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        objects.set(path, Buffer.concat(chunks));
        res.writeHead(200).end();
      } finally {
        pending--;
      }
      return;
    }
    if (req.method === 'GET' && objects.has(path)) {
      res.writeHead(200).end(objects.get(path));
      return;
    }
    res.writeHead(404).end();
  };
  handler.freeze = () => {
    if (pending) throw Error('Private evidence upload still active');
    frozen = true;
    return [...objects].map(([path, bytes]) => ({ path, base64: bytes.toString('base64') }));
  };
  handler.thaw = () => {
    frozen = false;
  };
  return handler;
}
