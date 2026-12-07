import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

export function sampleIur(
  reference,
  code,
  { transaction = '1', exchange = false, serial = '0000012345', pcc = 'T9ST', dk = '' } = {},
) {
  function fixed(width, fields) {
    const row = Buffer.alloc(width, 32);
    for (const [position, value] of fields) row.write(value, position - 1, 'latin1');
    return row.toString('latin1');
  }
  const first = fixed(240, [
    [12, 'M0'],
    [14, transaction],
    [15, '17'],
    [17, dk],
    [54, reference],
    [89, pcc],
    [127, pcc],
    [187, '001001000000000000000000000'],
  ]);
  if (transaction !== '1') return [first, 'AGENTSID ' + code, 'MG01', ''].join('\r\n');
  const ticket = fixed(244, [
    [1, 'M201ADT'],
    [197, pcc],
    [232, 'MH'],
    [234, serial],
  ]);
  return [
    first,
    'AGENTSID ' + code,
    'M101EXAMPLE/PASSENGER',
    ticket,
    '',
    '',
    'CA',
    '',
    exchange ? 'OLD TICKET' : '',
    '',
    '',
  ].join('\r\n');
}

export async function startIurFixture(root, relay) {
  const dir = await mkdtemp(join(tmpdir(), 'erp-synthetic-iur-'));
  const inbox = join(dir, 'incoming');
  await mkdir(inbox);
  const child = spawn(process.execPath, [join(root, 'scripts/iur/watch.mjs')], {
    stdio: ['ignore', 'inherit', 'inherit'],
    windowsHide: true,
    env: {
      ...process.env,
      SABRE_IUR_FOLDER: inbox,
      SABRE_IUR_STATE: join(dir, 'state'),
      SABRE_IUR_FROM: '2020-01-01T00:00:00Z',
      SABRE_IUR_RELAY: relay,
    },
  });
  for (const [i, example] of [
    sampleIur('IUR001', 'DEMO-DIRECT'),
    sampleIur('IUR001', 'DEMO-DIRECT'),
    sampleIur('IUR002', 'DEMO-AGENT', { serial: '0000012346' }),
    sampleIur('IUR003', 'UNKNOWN', { serial: '0000012347' }),
    sampleIur('IUR004', 'DEMO-DIRECT', { transaction: 'A' }),
    sampleIur('IUR005', 'DEMO-DIRECT', { exchange: true }),
    sampleIur('IUR006', 'DEMO-DIRECT', { dk: 'DEMO-AGENT' }),
  ].entries())
    await writeFile(join(inbox, 'SJPM' + i + '.txt'), example, 'latin1');
  return child;
}
