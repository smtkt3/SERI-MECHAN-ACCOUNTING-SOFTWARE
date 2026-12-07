import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import type { BspFeed } from '@erp/contracts';
import { receiveBsp } from '../src/bsp-sftp';
import { classifyBsp } from '../src/bsp-parser';
const { ownedSftp } = createRequire(resolve('package.json'))(
  '../../tests/browser/bsp-fixture.mjs',
) as {
  ownedSftp: () => Promise<{
    feed: BspFeed;
    credentials: { username: string; password: string };
    put: (name: string, bytes: Buffer, complete?: boolean) => void;
    fault: (mode: string) => void;
    close: () => Promise<void>;
  }>;
};
describe('owned SFTP protocol', () => {
  it('pins the key, authenticates, verifies markers, detects interrupted and changing reads and recovers', async () => {
    const s = await ownedSftp();
    const statuses: string[] = [],
      files: { name: string; marker: string | null }[] = [];
    const run = (feed = s.feed, auth = s.credentials, approved = feed) =>
      receiveBsp(
        feed,
        approved,
        auth,
        async (result) => {
          statuses.push(result);
        },
        async (f) => {
          files.push(f);
        },
      );
    try {
      s.put('a.bsp', Buffer.from('complete'));
      s.put('z.bsp', Buffer.from('partial'), false);
      await run({ ...s.feed, fingerprint: '' });
      expect(statuses).toContain('config-invalid');
      await run({ ...s.feed, fingerprint: 'SHA256:' + 'A'.repeat(43) });
      expect(statuses).toContain('host-key-failed');
      await run(s.feed, { ...s.credentials, password: 'incorrect-fixture' });
      expect(statuses).toContain('auth-failed');
      expect(files).toHaveLength(0);
      s.fault('disconnect');
      await run();
      expect(statuses).toContain('interrupted');
      s.fault('changing');
      await run();
      expect(statuses).toContain('file-changing');
      s.put('a.bsp', Buffer.from('restored'));
      await run();
      expect(files.some((f) => f.name === 'a.bsp' && f.marker !== null)).toBe(true);
      expect(files.some((f) => f.name === 'z.bsp' && f.marker === null)).toBe(true);
      expect(classifyBsp(Buffer.from('{}'), s.feed, true, false)).toMatchObject({
        reason: 'pending-completion',
      });
      expect(classifyBsp(Buffer.from('{}'), s.feed, false, true)).toMatchObject({
        reason: 'unsupported-format',
      });
      expect(
        classifyBsp(
          Buffer.from('{}'),
          { ...s.feed, encryption: 'requires-decryption' },
          true,
          true,
        ),
      ).toMatchObject({ reason: 'unsupported-encryption' });
    } finally {
      await s.close();
    }
  }, 60000);
});
