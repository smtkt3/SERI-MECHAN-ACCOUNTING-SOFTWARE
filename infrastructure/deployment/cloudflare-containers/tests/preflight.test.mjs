import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const cli = fileURLToPath(new URL('../preflight.mjs', import.meta.url));
const template = readFileSync(new URL('../wrangler.template.json', import.meta.url), 'utf8');
function render() {
  return JSON.parse(
    template
      .replace('<TEAM>', 'staging')
      .replace('<STAGING_APPLICATION_AUD>', 'a'.repeat(64))
      .replace('<ISOLATED_STAGING_PROJECT>', 'b'.repeat(20))
      .replace('<ACCOUNT_ID>', 'c'.repeat(32))
      .replaceAll('<IMAGE_DIGEST>', 'd'.repeat(64)),
  );
}
function run(input) {
  return spawnSync(process.execPath, [cli, '-'], {
    input: JSON.stringify(input),
    encoding: 'utf8',
  });
}
it('accepts a fully rendered private manifest and identifies untested services', () => {
  const check = run(render());
  expect(check.status).toBe(0);
  expect(check.stdout).toContain('Excluded: admin, BD, hosted subscriptions');
  expect(check.stdout).toContain('Online checks remain pending.');
});
it('refuses placeholders, routes, preview URLs, extra parameters, known live projects and image drift', () => {
  const valid = render();
  const bad = [
    JSON.parse(template),
    { ...valid, routes: ['my.smaccounting.com/*'] },
    { ...valid, preview_urls: true },
    { ...valid, vars: { ...valid.vars, EXTRA_KEY: 'sensitive-test-value' } },
    { ...valid, vars: { ...valid.vars, STAGING_PROJECT: 'puwoukgphqxbwalfsseq' } },
    { ...valid, vars: { ...valid.vars, RELEASE: 'a'.repeat(64) } },
  ];
  for (const value of bad) {
    const check = run(value);
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('Blocked:');
    expect(check.stderr + check.stdout).not.toContain('sensitive-test-value');
  }
});
