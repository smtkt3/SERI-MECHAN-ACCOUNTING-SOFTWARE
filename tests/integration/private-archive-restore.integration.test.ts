import { it } from 'vitest';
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
