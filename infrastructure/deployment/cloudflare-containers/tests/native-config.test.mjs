import { describe, it, expect } from 'vitest';
import { renderPrivateConfig } from '../native-config.mjs';

const target = {
  kind: 'MY',
  account: 'a'.repeat(32),
  myProject: 'b'.repeat(20),
  project: 'b'.repeat(20),
  audience: 'd'.repeat(64),
  issuer: 'https://test.cloudflareaccess.com',
  digest: 'e'.repeat(64),
};
const bd = {
  ...target,
  kind: 'BD',
  project: 'c'.repeat(20),
  tenant: '019b4a00-0faa-7000-8000-000000000001',
  company: '019b4a00-0faa-7000-8000-000000000002',
};
describe('native release renderer', () => {
  it.each([target, { ...target, kind: 'ADMIN' }, bd])(
    'pins the image, prevents implicit public routes and excludes credentials',
    (input) => {
      const config = renderPrivateConfig({ ...input, DATABASE_URL: 'must-not-leak' });
      expect(config).toContain(
        'seritrip-' + input.kind.toLowerCase() + '-private@sha256:' + target.digest,
      );
      expect(config).toContain('workersDev:false, previewUrls:false, domains:[], triggers:[]');
      expect(config).not.toContain('must-not-leak');
      expect(config.includes('ERP_PRIVATE_COMPANY_ID')).toBe(input.kind === 'BD');
    },
  );
  it.each([
    { ...target, kind: 'BD' },
    { ...bd, project: target.project },
    { ...bd, tenant: bd.company },
    { ...bd, project: 'puwoukgphqxbwalfsseq' },
    { ...target, issuer: 'https://not-cloudflare.invalid' },
    { ...target, digest: 'unverified' },
    { ...target, kind: 'test' },
    { ...target, kind: 'ADMIN', project: bd.project },
  ])('rejects invalid or shared profiles', (input) =>
    expect(() => renderPrivateConfig(input)).toThrow(),
  );
});
