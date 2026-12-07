import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const ownerPattern = /^[a-f0-9]{64}$/;
const purpose = 'owned-test-postgres-relay';
const loopback = '127.0.0.1';
// Covers the three eight-client Phase 05 pools, ten-client API pool, and fixture probes.
const maxSessions = 48;
const controlTimeoutMs = 10_000;

export async function startOwnedPostgresRelay(containerId) {
  if (!ownerPattern.test(containerId) || process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT) {
    throw new Error('Expected a fresh locally owned PostgreSQL container');
  }
  // A separate event loop keeps PostgreSQL live during synchronous Prisma fixture commands.
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { purpose, containerId },
    execArgv: [],
  });
  worker.on('error', (error) => {
    process.stderr.write(
      JSON.stringify({ event: 'disposable-postgres-relay-error', containerId, error: error.name }) +
        '\n',
    );
  });
  const exit = new Promise((resolve) => worker.once('exit', resolve));
  let pending = Promise.resolve();
  let closing;
  async function answer(expected) {
    const [reply] = await once(worker, 'message', {
      signal: AbortSignal.timeout(controlTimeoutMs),
    });
    if (reply?.action !== expected) throw new Error('Unexpected PostgreSQL relay response');
    return reply;
  }
  let port;
  try {
    ({ port } = await answer('ready'));
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error('Invalid PostgreSQL relay port');
    }
    worker.unref();
  } catch (error) {
    await worker.terminate();
    throw error;
  }
  async function control(action) {
    const result = pending.then(async () => {
      worker.ref();
      try {
        const acknowledgement = answer(action);
        worker.postMessage(action);
        await acknowledgement;
      } finally {
        if (action !== 'close') worker.unref();
      }
    });
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    await result;
  }
  return {
    port,
    pause: () => control('pause'),
    resume: () => control('resume'),
    close() {
      closing ??= (async () => {
        worker.ref();
        try {
          await control('close');
          if ((await exit) !== 0) throw new Error('PostgreSQL relay exited abnormally');
        } finally {
          await worker.terminate();
        }
      })();
      return closing;
    },
  };
}

async function serve(containerId, control) {
  if (!ownerPattern.test(containerId)) throw new Error('Expected the owned container identity');
  const activeSessions = new Map();
  const stats = { opened: 0, refused: 0, failed: 0 };
  let running = false;
  const server = createServer((socket) => {
    if (!running || activeSessions.size >= maxSessions) {
      stats.refused += 1;
      socket.destroy();
      return;
    }
    const connection = spawn(
      'docker',
      ['exec', '-i', containerId, 'busybox', 'nc', loopback, '5432'],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
    );
    stats.opened += 1;
    activeSessions.set(
      socket,
      new Promise((resolve) => {
        connection.once('close', (code) => {
          activeSessions.delete(socket);
          if (code === 0) socket.end();
          else {
            if (!socket.destroyed) stats.failed += 1;
            socket.destroy();
          }
          resolve();
        });
      }),
    );
    socket.setNoDelay(true).setKeepAlive(true);
    const disconnect = () => socket.destroy();
    socket.on('error', disconnect);
    connection.once('error', disconnect);
    connection.stdin.on('error', disconnect);
    connection.stdout.on('error', disconnect);
    socket.pipe(connection.stdin);
    connection.stdout.pipe(socket, { end: false });
    socket.once('close', () => {
      connection.stdin.destroy();
      if (connection.exitCode === null && !connection.killed) connection.kill();
    });
  });
  let port = 0;
  async function resume() {
    if (server.listening) return;
    const listening = once(server, 'listening');
    server.listen(port, loopback);
    await listening;
    port = server.address().port;
    running = true;
  }
  async function pause() {
    if (!server.listening) return;
    running = false;
    const closed = once(server, 'close');
    server.close();
    const draining = [];
    for (const [socket, exited] of activeSessions) {
      draining.push(exited);
      socket.destroy();
    }
    await Promise.all([closed, ...draining]);
  }
  await resume();
  control.postMessage({ action: 'ready', port });
  control.on('message', async (action) => {
    if (action === 'resume') await resume();
    if (action === 'pause' || action === 'close') await pause();
    if (action === 'close') {
      process.stdout.write(
        JSON.stringify({ event: 'disposable-postgres-relay-closed', containerId, ...stats }) + '\n',
      );
    }
    control.postMessage({ action });
    if (action === 'close') control.close();
  });
}

if (!isMainThread && workerData?.purpose === purpose) {
  await serve(workerData.containerId, parentPort);
}
