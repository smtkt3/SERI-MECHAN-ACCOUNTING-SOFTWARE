import { createConnection, createServer } from 'node:net';
import { once } from 'node:events';

// Targets come only from the container or ephemeral HTTP listeners created by local-workspace.mjs.
export async function ownedRelay(target) {
  const sockets = new Set();
  const server = createServer((client) => {
    const upstream = createConnection({ host: '127.0.0.1', port: target });
    for (const [socket, peer] of [
      [client, upstream],
      [upstream, client],
    ]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
      socket.once('close', () => {
        sockets.delete(socket);
        peer.destroy();
      });
      socket.pipe(peer);
    }
  });
  let port = 0;
  async function resume() {
    if (server.listening) return;
    const ready = once(server, 'listening');
    server.listen(port, '127.0.0.1');
    await ready;
    port = server.address().port;
  }
  async function pause() {
    if (!server.listening) return;
    const closed = once(server, 'close');
    server.close();
    for (const socket of sockets) socket.destroy();
    await closed;
  }
  await resume();
  return { port, pause, resume };
}
