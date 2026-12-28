import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createAppleClientSecret,
  verifyOidcIdToken,
  getOAuthProvidersConfig
} from '../src/routes/oauth.js';

test('OAuth: getOAuthProvidersConfig reflects configured env vars', () => {
  const prev = {
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    APPLE_CLIENT_ID: process.env.APPLE_CLIENT_ID,
    APPLE_TEAM_ID: process.env.APPLE_TEAM_ID,
    APPLE_KEY_ID: process.env.APPLE_KEY_ID,
    APPLE_PRIVATE_KEY: process.env.APPLE_PRIVATE_KEY
  };

  try {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.APPLE_CLIENT_ID;
    delete process.env.APPLE_TEAM_ID;
    delete process.env.APPLE_KEY_ID;
    delete process.env.APPLE_PRIVATE_KEY;

    assert.deepEqual(getOAuthProvidersConfig(), { google: false, apple: false });

    process.env.GOOGLE_CLIENT_ID = 'g-id';
    process.env.GOOGLE_CLIENT_SECRET = 'g-sec';
    assert.deepEqual(getOAuthProvidersConfig(), { google: true, apple: false });
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('OAuth: createAppleClientSecret signs valid ES256 JWT', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pemPrivate = privateKey.export({ type: 'pkcs8', format: 'pem' });

  const jwt = createAppleClientSecret({
    teamId: 'TEAM123456',
    clientId: 'cl.tatudin.web',
    keyId: 'KEY987654',
    privateKey: pemPrivate,
    nowSeconds: 1700000000
  });

  const parts = jwt.split('.');
  assert.equal(parts.length, 3);

  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.equal(header.alg, 'ES256');
  assert.equal(header.kid, 'KEY987654');
  assert.equal(payload.iss, 'TEAM123456');
  assert.equal(payload.sub, 'cl.tatudin.web');
  assert.equal(payload.aud, 'https://appleid.apple.com');

  const valid = crypto.verify(
    'sha256',
    Buffer.from(`${parts[0]}.${parts[1]}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(parts[2], 'base64url')
  );
  assert.equal(valid, true);
});

test('OAuth: verifyOidcIdToken validates RS256 signature, issuer, audience and nonce', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  jwk.kid = 'test-key-1';

  const now = Math.floor(Date.now() / 1000);
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key-1', typ: 'JWT' })).toString('base64url');
  const payloadB64 = Buffer.from(
    JSON.stringify({
      iss: 'https://accounts.google.com',
      aud: 'client-123',
      sub: 'user-sub-1',
      email: 'artist@example.com',
      email_verified: true,
      nonce: 'nonce-abc',
      exp: now + 300
    })
  ).toString('base64url');

  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${headerB64}.${payloadB64}`), privateKey).toString('base64url');
  const token = `${headerB64}.${payloadB64}.${sig}`;

  const claims = await verifyOidcIdToken(token, {
    jwksKeys: [jwk],
    issuer: ['https://accounts.google.com'],
    audience: 'client-123',
    expectedNonce: 'nonce-abc'
  });

  assert.equal(claims.sub, 'user-sub-1');
  assert.equal(claims.email, 'artist@example.com');

  await assert.rejects(
    verifyOidcIdToken(token, {
      jwksKeys: [jwk],
      issuer: ['https://accounts.google.com'],
      audience: 'client-123',
      expectedNonce: 'wrong-nonce'
    }),
    /Nonce OIDC inválido/
  );
});
