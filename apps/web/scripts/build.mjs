import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('..', import.meta.url));
const standalone = resolve(web, '.next', 'standalone');
if (existsSync(standalone)) {
  if (
    lstatSync(standalone).isSymbolicLink() ||
    realpathSync(standalone) !== resolve(realpathSync(web), '.next', 'standalone')
  ) {
    throw new Error('Unexpected path for generated Next.js standalone output.');
  }
  rmSync(standalone, { recursive: true, force: true });
}
execFileSync(process.execPath, [resolve(web, 'node_modules/next/dist/bin/next'), 'build'], {
  cwd: web,
  stdio: 'inherit',
});
