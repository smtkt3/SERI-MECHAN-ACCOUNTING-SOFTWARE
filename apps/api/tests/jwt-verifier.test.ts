import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseEnv } from '@erp/config';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiConfigService } from '../src/config/api-config.service';
import { SupabaseAuthConfigService } from '../src/core/auth/supabase-auth-config.service';
import {
  JwtVerificationError,
  SupabaseJwtVerifierService,
} from '../src/core/authentication/supabase-jwt-verifier.service';

const TEST_ISSUER = 'https://local-synth-idp.invalid/auth/v1';
const TEST_AUDIENCE = 'authenticated';

describe('SupabaseJwtVerifierService Cryptographic JWKS Verification (Section 30)', () => {
  let jwksServer: Server | null = null;
  let jwksUrl = '';
  let activeJwks: JWK[] = [];

  let es256Primary: Awaited<ReturnType<typeof generateKeyPair>>;
  let es256Rotated: Awaited<ReturnType<typeof generateKeyPair>>;
  let es256Rogue: Awaited<ReturnType<typeof generateKeyPair>>;
  let rs256Key: Awaited<ReturnType<typeof generateKeyPair>>;

  let verifier: SupabaseJwtVerifierService;

  beforeAll(async () => {
    es256Primary = await generateKeyPair('ES256');
    es256Rotated = await generateKeyPair('ES256');
    es256Rogue = await generateKeyPair('ES256');
    rs256Key = await generateKeyPair('RS256');

    const jwkEsPrimary = {
      ...(await exportJWK(es256Primary.publicKey)),
      kid: 'es256-v1',
      alg: 'ES256',
      use: 'sig',
    };
    const jwkRs = {
      ...(await exportJWK(rs256Key.publicKey)),
      kid: 'rs256-v1',
      alg: 'RS256',
      use: 'sig',
    };
    activeJwks = [jwkEsPrimary, jwkRs];

    jwksServer = createServer((req, res) => {
      if (req.url === '/auth/v1/.well-known/jwks.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: activeJwks }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolvePromise) => {
      jwksServer?.listen(0, '127.0.0.1', () => {
        resolvePromise();
      });
    });

    const address = jwksServer.address() as AddressInfo;
    jwksUrl = `http://127.0.0.1:${String(address.port)}/auth/v1/.well-known/jwks.json`;

    const env = parseEnv({
      NODE_ENV: 'test',
      SUPABASE_URL: 'https://local-synth-idp.invalid',
      SUPABASE_AUTH_ISSUER: TEST_ISSUER,
      SUPABASE_AUTH_AUDIENCE: TEST_AUDIENCE,
      SUPABASE_AUTH_JWKS_URL: jwksUrl,
      SUPABASE_AUTH_JWKS_TIMEOUT_MS: '3000',
      SUPABASE_AUTH_CLOCK_TOLERANCE_SEC: '2',
    });
    const apiConfig = new ApiConfigService(env);
    const authConfig = new SupabaseAuthConfigService(apiConfig);
    verifier = new SupabaseJwtVerifierService(authConfig, apiConfig);
  });

  afterAll(async () => {
    if (jwksServer) {
      await new Promise<void>((resolvePromise) => {
        jwksServer?.close(() => {
          resolvePromise();
        });
      });
    }
  });

  it('verifies valid ES256 and RS256 signed access tokens and extracts verified aal/amr/sub claims', async () => {
    const esToken = await new SignJWT({
      email: 'Controller@Alpha.Invalid',
      email_verified: true,
      session_id: 'sess-001',
      aal: 'aal2',
      amr: [{ method: 'password' }, { method: 'totp' }],
      user_metadata: { role: 'platform_super_admin' },
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'es256-v1', typ: 'JWT' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setSubject('auth-sub-es256-001')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(es256Primary.privateKey);

    const verifiedEs = await verifier.verifyAccessToken(esToken);
    expect(verifiedEs.authUserId).toBe('auth-sub-es256-001');
    expect(verifiedEs.email).toBe('controller@alpha.invalid');
    expect(verifiedEs.aal).toBe('aal2');
    expect(verifiedEs.amrMethods).toEqual(['password', 'totp']);
    expect(verifiedEs.sessionId).toBe('sess-001');

    const rsToken = await new SignJWT({
      email: 'cashier@alpha.invalid',
      aal: 'aal1',
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'rs256-v1', typ: 'JWT' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setSubject('auth-sub-rs256-002')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(rs256Key.privateKey);

    const verifiedRs = await verifier.verifyAccessToken(rsToken);
    expect(verifiedRs.authUserId).toBe('auth-sub-rs256-002');
    expect(verifiedRs.aal).toBe('aal1');
    // Phase 03A FINDING-02: emailVerified MUST be false when `email_verified` claim is absent or false!
    expect(verifiedEs.emailVerified).toBe(true);
    expect(verifiedRs.emailVerified).toBe(false);

    const unverifiedEmailToken = await new SignJWT({
      email: 'unverified@alpha.invalid',
      email_verified: false,
      user_metadata: { email_verified: true },
      aal: 'aal1',
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'es256-v1', typ: 'JWT' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setSubject('auth-sub-unverified-email')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(es256Primary.privateKey);
    const verifiedUnconf = await verifier.verifyAccessToken(unverifiedEmailToken);
    expect(verifiedUnconf.email).toBe('unverified@alpha.invalid');
    expect(verifiedUnconf.emailVerified).toBe(false);
  });

  it('rejects invalid signatures, tampered payloads, expired tokens, future nbf, wrong issuer/audience, and invalid subjects', async () => {
    // 1. Invalid signature (wrong private key claiming valid kid)
    const rogueSigToken = await new SignJWT({ aal: 'aal2' })
      .setProtectedHeader({ alg: 'ES256', kid: 'es256-v1' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setSubject('auth-sub-rogue')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(es256Rogue.privateKey);
    await expect(verifier.verifyAccessToken(rogueSigToken)).rejects.toThrow(JwtVerificationError);

    // 2. Tampered payload
    const validToken = await new SignJWT({ aal: 'aal1' })
      .setProtectedHeader({ alg: 'ES256', kid: 'es256-v1' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setSubject('auth-sub-orig')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(es256Primary.privateKey);
    const parts = validToken.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: 'auth-sub-victim', iss: TEST_ISSUER, aud: TEST_AUDIENCE, aal: 'aal2' }),
    ).toString('base64url');
    await expect(
      verifier.verifyAccessToken(`${parts[0] ?? ''}.${forgedPayload}.${parts[2] ?? ''}`),
    ).rejects.toThrow(JwtVerificationError);

    // 3. Expired token
    const expiredToken = await new SignJWT({ aal: 'aal2' })
      .setProtectedHeader({ alg: 'ES256', kid: 'es256-v1' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setSubject('auth-sub-expired')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 120)
      .sign(es256Primary.privateKey);
    await expect(verifier.verifyAccessToken(expiredToken)).rejects.toThrow(JwtVerificationError);

    // 4. Future nbf
    const futureNbfToken = await new SignJWT({ aal: 'aal2' })
      .setProtectedHeader({ alg: 'ES256', kid: 'es256-v1' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setSubject('auth-sub-nbf')
      .setIssuedAt()
      .setNotBefore(Math.floor(Date.now() / 1000) + 600)
      .setExpirationTime('20m')
      .sign(es256Primary.privateKey);
    await expect(verifier.verifyAccessToken(futureNbfToken)).rejects.toThrow(JwtVerificationError);

    // 5. Wrong issuer
    const wrongIssToken = await new SignJWT({ aal: 'aal2' })
      .setProtectedHeader({ alg: 'ES256', kid: 'es256-v1' })
      .setIssuer('https://evil-issuer.invalid/auth/v1')
      .setAudience(TEST_AUDIENCE)
      .setSubject('auth-sub-wrong-iss')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(es256Primary.privateKey);
    await expect(verifier.verifyAccessToken(wrongIssToken)).rejects.toThrow(JwtVerificationError);

    // 6. Wrong audience
    const wrongAudToken = await new SignJWT({ aal: 'aal2' })
      .setProtectedHeader({ alg: 'ES256', kid: 'es256-v1' })
      .setIssuer(TEST_ISSUER)
      .setAudience('service_role')
      .setSubject('auth-sub-wrong-aud')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(es256Primary.privateKey);
    await expect(verifier.verifyAccessToken(wrongAudToken)).rejects.toThrow(JwtVerificationError);

    // 7. Blank/missing subject
    const missingSubToken = await new SignJWT({ aal: 'aal2' })
      .setProtectedHeader({ alg: 'ES256', kid: 'es256-v1' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setSubject('   ')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(es256Primary.privateKey);
    await expect(verifier.verifyAccessToken(missingSubToken)).rejects.toMatchObject({
      reasonCode: 'TOKEN_INVALID_SUBJECT',
    });
  });

  it('prevents algorithm confusion (HS256, alg=none), rejects unknown kid, and handles live JWKS key rotation', async () => {
    // 1. HS256 symmetric confusion attack rejected
    const hsToken = await new SignJWT({ aal: 'aal2' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setSubject('auth-sub-hs256')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('super-secret-symmetric-key-at-least-32-bytes'));
    await expect(verifier.verifyAccessToken(hsToken)).rejects.toThrow(JwtVerificationError);

    // 2. alg=none unsigned token rejected
    const algNoneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString(
      'base64url',
    );
    const algNonePayload = Buffer.from(
      JSON.stringify({
        sub: 'auth-sub-none',
        iss: TEST_ISSUER,
        aud: TEST_AUDIENCE,
        iat: 1,
        exp: 9999999999,
      }),
    ).toString('base64url');
    await expect(verifier.verifyAccessToken(`${algNoneHeader}.${algNonePayload}.`)).rejects.toThrow(
      JwtVerificationError,
    );

    // 3. Unknown kid rejected before rotation
    const rotatedToken = await new SignJWT({ email: 'rotated@alpha.invalid', aal: 'aal2' })
      .setProtectedHeader({ alg: 'ES256', kid: 'es256-rotated-v2', typ: 'JWT' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setSubject('auth-sub-rotated')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(es256Rotated.privateKey);
    await expect(verifier.verifyAccessToken(rotatedToken)).rejects.toThrow(JwtVerificationError);

    // 4. Perform live signing-key rotation on JWKS endpoint -> verifier refreshes and accepts new kid!
    const jwkEsRotated = {
      ...(await exportJWK(es256Rotated.publicKey)),
      kid: 'es256-rotated-v2',
      alg: 'ES256',
      use: 'sig',
    };
    activeJwks = [jwkEsRotated];

    await new Promise((r) => setTimeout(r, 80));
    const verifiedRotated = await verifier.verifyAccessToken(rotatedToken);
    expect(verifiedRotated.authUserId).toBe('auth-sub-rotated');
    expect(verifiedRotated.aal).toBe('aal2');
  });

  it('fails closed when authentication provider is unconfigured', async () => {
    const unconfiguredEnv = parseEnv({ NODE_ENV: 'test' });
    const unconfiguredApi = new ApiConfigService(unconfiguredEnv);
    const unconfiguredAuth = new SupabaseAuthConfigService(unconfiguredApi);
    const unconfiguredVerifier = new SupabaseJwtVerifierService(unconfiguredAuth, unconfiguredApi);

    await expect(unconfiguredVerifier.verifyAccessToken('a.b.c')).rejects.toMatchObject({
      reasonCode: 'AUTH_PROVIDER_UNCONFIGURED',
    });
  });
});
