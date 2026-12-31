// Read numerical limits and recent process samples only. No cloud or DB access.
import { readFileSync } from 'node:fs';
import { scaleBudget, recommendation } from '../../packages/config/dist/scale-budget.js';

try {
  const raw = readFileSync(0, 'utf8');
  if (raw.length > 8192) throw Error('Input too large');
  const { profile, windows } = JSON.parse(raw);
  const budget = scaleBudget(profile);
  const advice = recommendation(profile, windows);
  process.stdout.write(JSON.stringify({ budget, advice }) + '\n');
  if (advice === 'investigate' || advice === 'at-limit') process.exitCode = 1;
} catch {
  process.stderr.write(
    'Cannot approve the capacity budget. Check pool totals, session sharing and numerical inputs.\n',
  );
  process.exitCode = 2;
}
