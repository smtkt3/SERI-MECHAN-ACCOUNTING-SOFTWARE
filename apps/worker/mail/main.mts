import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { Engine, failure } from './engine.mts';
import { MailIssue } from './documents.mts';
import { config, Store, type Request } from './store.mts';
import { captureMailbox } from './transport.mts';
async function start(portal: string) {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || !['MY', 'BD'].includes(portal))
    throw Error('Only the local test profiles are supported');
  const path = join(
    process.env.LOCALAPPDATA,
    'Seri Mechan Accounting',
    'Mail-26-Keys',
    portal + '-box.json',
  );
  const cfg = config.parse(JSON.parse(await readFile(path, 'utf8')));
  if (cfg.portal !== portal) throw Error('Incorrect installation');
  const store = new Store(cfg);
  store.client.on('error', () => {
    process.exitCode = 1;
  });
  let smtp: Awaited<ReturnType<typeof captureMailbox>> | undefined;
  try {
    await store.client.connect();
    const first = await store.client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock(260481,hashtext(current_database())) AS locked',
    );
    if (!first.rows[0]?.locked) {
      return;
    }
    smtp = await captureMailbox();
    const engine = new Engine(store, smtp);
    process.stdout.write('Local test mailbox online · ' + portal + '\n');
    let next = 0;
    let notified = false;
    const receivedWhileBusy = () => notified;
    let wake: (() => void) | undefined;
    store.client.on('notification', () => {
      notified = true;
      wake?.();
    });
    await store.client.query('LISTEN local_mail_ready');
    while (!process.exitCode) {
      let active = false;
      notified = false;
      const item = await store.bus<{ id: string; data: string } | null>('pending');
      if (item) {
        active = true;
        try {
          const r = store.open('input', item.id, item.data) as Request;
          if (Math.abs(Date.now() - r.time) > 18000)
            throw new MailIssue('Request expired. Refresh mail.');
          await store.transaction(async () => {
            const result = await engine.command(r);
            await store.bus('reply', item.id, result);
          });
        } catch (error) {
          failure('request', error);
          await store.bus('reply', item.id, {
            error:
              error instanceof MailIssue
                ? error.message
                : 'Cannot prepare this document. Check access, posting status and dates.',
          });
        }
      }
      if (next <= Date.now()) {
        const ids = await store.bus<string[]>('companies');
        for (const id of ids) {
          try {
            active = (await engine.tick(id)) || active;
          } catch (error) {
            failure('schedule', error);
          }
        }
        next = Date.now() + (active ? 150 : 2000);
      }
      if (!active && !receivedWhileBusy()) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.max(50, next - Date.now()));
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = undefined;
      }
    }
  } finally {
    smtp?.close();
    await store.client.end().catch(() => undefined);
  }
}
const portal = process.argv[2] ?? '';
for (;;) {
  try {
    process.exitCode = 0;
    await start(portal);
    if (!process.exitCode) break;
  } catch (error) {
    failure('start', error);
  }
  await pause(4000);
}
