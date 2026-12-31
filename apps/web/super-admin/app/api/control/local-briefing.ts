import 'server-only';
import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mailView, scheduleSchema, type MailSchedule } from '../../mail-contract';
export async function localBriefing(schedule?: MailSchedule) {
  if (
    process.platform !== 'win32' ||
    !process.env.LOCALAPPDATA ||
    process.env.PLATFORM_TEST_PROFILE === '1' ||
    process.env.PLATFORM_SUBSCRIBER_SITE !== 'http://127.0.0.1:54877'
  )
    throw Error('Local trial required');
  const dir = join(process.env.LOCALAPPDATA, 'Seri Mechan Accounting', 'Briefings');
  const file = join(dir, 'preferences.json');
  async function read(name: string): Promise<unknown> {
    try {
      return JSON.parse(await readFile(join(dir, name + '.json'), 'utf8')) as unknown;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
  if (schedule) {
    const temp = join(dir, randomUUID() + '.tmp');
    await writeFile(temp, JSON.stringify(scheduleSchema.parse(schedule)), { flag: 'wx' });
    await rename(temp, file);
  }
  const ping = (await read('heartbeat')) as { at?: string } | null;
  const age = Date.now() - Date.parse(ping?.at ?? '');
  return mailView.parse({
    running: age >= 0 && age < 120000,
    schedule: (await read('preferences')) ?? { MY: [], BD: [], Admin: [] },
    last: { BD: await read('last-BD'), MY: await read('last-MY'), Admin: await read('last-Admin') },
  });
}
