// Called only by Candidate.ps1; stdout is captured and encrypted with Windows DPAPI.
const { randomBytes, randomUUID, generateKeyPairSync, createHmac } = require('node:crypto');
const secret = () => randomBytes(36).toString('base64url');
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const key = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
Object.assign(key, { kid: randomUUID(), alg: 'ES256', use: 'sig', key_ops: ['sign', 'verify'] });
const legacy = secret();
const now = Math.floor(Date.now() / 1000);
const data =
  encode({ alg: 'HS256', typ: 'JWT' }) +
  '.' +
  encode({ role: 'service_role', iss: 'supabase', iat: now, exp: now + 365 * 86400 });
const values = {
  HQ_DB_BOOTSTRAP: secret(),
  HQ_MIGRATOR: secret(),
  HQ_RUNTIME: secret(),
  HQ_AUTH_DB: secret(),
  HQ_JWT_SECRET: legacy,
  HQ_JWT_KEYS: JSON.stringify([
    key,
    {
      kty: 'oct',
      k: Buffer.from(legacy).toString('base64url'),
      alg: 'HS256',
      use: 'sig',
      key_ops: ['verify'],
    },
  ]),
  HQ_PUBLISHABLE: 'sb_publishable_' + secret(),
  HQ_SERVICE_KEY: data + '.' + createHmac('sha256', legacy).update(data).digest('base64url'),
  HQ_PROFILE_KEY: randomBytes(32).toString('hex'),
  HQ_ADMIN_PASSWORD: secret(),
  HQ_PREPARER_PASSWORD: secret(),
  HQ_CHECKER_PASSWORD: secret(),
};
process.stdout.write(JSON.stringify(values));
