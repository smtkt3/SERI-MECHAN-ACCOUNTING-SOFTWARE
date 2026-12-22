import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { dummyReplayKey } from './private-recovery-archive';
import { restorePrivateArchive } from './private-backup-rehearsal';

it.runIf(process.env.ERP_RECOVERY_REPLAY_ARCHIVE)(
  'restores a previously captured synthetic archive with the source fixture offline',
  async () => {
    const name = process.env.ERP_RECOVERY_REPLAY_ARCHIVE;
    if (!name) throw Error('Missing saved archive name');
    await restorePrivateArchive(name);
  },
  120000,
);

it('binds the offline key to one country and archive without disclosing input on error', () => {
  const sample = randomBytes(32);
  const name = 'private-recovery-' + 'a'.repeat(64) + '.enc';
  const encoded = () =>
    Buffer.from(
      JSON.stringify({
        format: 'SERIMECHAN-D09-V1',
        archives: { BDT: { file: name, keyBase64: sample.toString('base64') } },
      }),
    );
  const input = encoded();
  expect(dummyReplayKey(input, name, 'BDT').equals(sample)).toBe(true);
  expect(input.every((b) => b === 0)).toBe(true);
  expect(() => dummyReplayKey(encoded(), name, 'MYR')).toThrow('Expected a matching offline key');
  expect(() => dummyReplayKey(encoded(), name, undefined)).toThrow(
    'Expected a matching offline key',
  );
  expect(() => dummyReplayKey(encoded(), 'other.enc', 'BDT')).toThrow(
    'Expected a matching offline key',
  );
  const bad = Buffer.from('malformed test data');
  expect(() => dummyReplayKey(bad, name, 'BDT')).toThrow('Expected a matching offline key');
  expect(bad.every((b) => b === 0)).toBe(true);
});
