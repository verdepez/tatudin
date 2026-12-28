import express from 'express';
import crypto from 'node:crypto';
import { setSessionCookie } from '../utils/auth.js';
import { logAuditEvent } from '../services/auditLogger.js';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const OAUTH_STATE_MAX_SIZE = 5000;
const JWKS_CACHE_TTL_MS = 60 * 60 * 1000;

const oauthStateStore = new Map();
const jwksCache = new Map();

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64url');
}

function base64UrlDecodeJson(b64) {
  return JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
}

function getAppBaseUrl(req) {
  if (process.env.APP_URL) {
    return process.env.APP_URL.replace(/\/+$/, '');
  }
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
}

function saveOAuthState(state, data) {
  const now = Date.now();
  if (oauthStateStore.size >= OAUTH_STATE_MAX_SIZE) {
    for (const [key, entry] of oauthStateStore.entries()) {
      if (now - entry.createdAt > OAUTH_STATE_TTL_MS) {
        oauthStateStore.delete(key);
      }
    }
    if (oauthStateStore.size >= OAUTH_STATE_MAX_SIZE) {
      const oldestKey = oauthStateStore.keys().next().value;
      if (oldestKey) oauthStateStore.delete(oldestKey);
    }
  }
  oauthStateStore.set(state, { ...data, createdAt: now });
}

function consumeOAuthState(state, expectedProvider) {
  if (!state || typeof state !== 'string') return null;
  const entry = oauthStateStore.get(state);
  if (!entry) return null;
  oauthStateStore.delete(state);
  if (Date.now() - entry.createdAt > OAUTH_STATE_TTL_MS) return null;
  if (entry.provider !== expectedProvider) return null;
  return entry;
}

export function getOAuthProvidersConfig() {
  const googleEnabled = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
  const appleEnabled = Boolean(
    process.env.APPLE_CLIENT_ID &&
    process.env.APPLE_TEAM_ID &&
    process.env.APPLE_KEY_ID &&
    process.env.APPLE_PRIVATE_KEY
  );
  return { google: googleEnabled, apple: appleEnabled };
}

/**
 * Generates an ES256 JWT client_secret for Sign in with Apple.
 */
export function createAppleClientSecret({
  teamId = process.env.APPLE_TEAM_ID,
  clientId = process.env.APPLE_CLIENT_ID,
  keyId = process.env.APPLE_KEY_ID,
  privateKey = process.env.APPLE_PRIVATE_KEY,
  nowSeconds = Math.floor(Date.now() / 1000)
} = {}) {
  if (!teamId || !clientId || !keyId || !privateKey) {
    throw new Error('Faltan credenciales de Apple Sign In en variables de entorno');
  }

  const normalizedKey = privateKey.replace(/\\n/g, '\n');
  const header = base64UrlEncode(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: teamId,
      iat: nowSeconds,
      exp: nowSeconds + 60 * 10, // 10 min per token request
      aud: 'https://appleid.apple.com',
      sub: clientId
    })
  );

  const signingInput = `${header}.${payload}`;
  const signature = crypto.sign('sha256', Buffer.from(signingInput), {
    key: normalizedKey,
    dsaEncoding: 'ieee-p1363'
  });

  return `${signingInput}.${base64UrlEncode(signature)}`;
}

async function fetchJwks(jwksUrl, forceRefresh = false) {
  const cached = jwksCache.get(jwksUrl);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached.keys;
  }
  const res = await fetch(jwksUrl);
  if (!res.ok) {
    throw new Error(`Error al obtener JWKS (${res.status})`);
  }
  const body = await res.json();
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache.set(jwksUrl, { keys, fetchedAt: Date.now() });
  return keys;
}

/**
 * Verifies an OIDC RS256 id_token against provider JWKS (or provided keys for testing).
 */
export async function verifyOidcIdToken(idToken, {
  jwksUrl,
  jwksKeys = null,
  issuer,
  audience,
  expectedNonce = null
}) {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('id_token ausente');
  }
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Formato de id_token inválido');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const header = base64UrlDecodeJson(headerB64);
  const payload = base64UrlDecodeJson(payloadB64);

  if (header.alg !== 'RS256') {
    throw new Error(`Algoritmo OIDC no soportado: ${header.alg}`);
  }

  let keys = jwksKeys || (await fetchJwks(jwksUrl, false));
  let jwk = keys.find((k) => !header.kid || k.kid === header.kid);
  if (!jwk && !jwksKeys && jwksUrl) {
    keys = await fetchJwks(jwksUrl, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new Error('Llave pública OIDC no encontrada en JWKS');
  }

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const signature = Buffer.from(sigB64, 'base64url');
  const validSig = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
  if (!validSig) {
    throw new Error('Firma de id_token inválida');
  }

  const allowedIssuers = Array.isArray(issuer) ? issuer : [issuer];
  if (!allowedIssuers.includes(payload.iss)) {
    throw new Error(`Issuer OIDC inválido: ${payload.iss}`);
  }
  const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audList.includes(audience)) {
    throw new Error('Audience OIDC inválida');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < nowSec - 60) {
    throw new Error('id_token expirado');
  }
  if (expectedNonce && payload.nonce !== expectedNonce) {
    throw new Error('Nonce OIDC inválido');
  }

  return payload;
}

async function resolveOAuthUserAndCreateSession({
  pool,
  seedDefaultCategories,
  provider,
  providerUserId,
  email,
  emailVerified,
  fullName,
  req,
  res
}) {
  const cleanEmail = email ? email.trim().toLowerCase() : null;
  const displayName = (fullName || '').trim() || (cleanEmail ? cleanEmail.split('@')[0] : 'Artista Tatudin');

  const client = await pool.connect();
  let userId;
  let studioId = null;

  try {
    await client.query('BEGIN');

    // 1. Check existing OAuth link
    const oauthRes = await client.query(
      'SELECT user_id FROM user_oauth_accounts WHERE provider = $1 AND provider_user_id = $2 LIMIT 1',
      [provider, providerUserId]
    );

    if (oauthRes.rowCount) {
      userId = oauthRes.rows[0].user_id;
    } else {
      // 2. Match existing user by verified email if available
      if (cleanEmail && emailVerified) {
        const existingUser = await client.query(
          'SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1',
          [cleanEmail]
        );
        if (existingUser.rowCount) {
          userId = existingUser.rows[0].id;
        }
      }

      // 3. Create new user + default studio if no existing match
      if (!userId) {
        if (!cleanEmail) {
          throw new Error('El proveedor no entregó un email válido para crear la cuenta.');
        }
        const insertedUser = await client.query(
          'INSERT INTO users (email, password_hash, full_name) VALUES (LOWER($1), $2, $3) RETURNING id',
          [cleanEmail, '!OAUTH_ONLY!', displayName]
        );
        userId = insertedUser.rows[0].id;

        const studio = await client.query(
          'INSERT INTO studios (name, account_type) VALUES ($1, $2) RETURNING id',
          [`Estudio de ${displayName}`, 'independent']
        );
        studioId = studio.rows[0].id;

        await client.query(
          'INSERT INTO studio_memberships (user_id, studio_id, role) VALUES ($1, $2, $3)',
          [userId, studioId, 'owner']
        );
        await client.query(
          'INSERT INTO spaces (studio_id, name, description, price_per_day, price_per_hour) VALUES ($1, $2, $3, $4, $5)',
          [studioId, 'Box Principal', 'Puesto de trabajo completamente equipado', 45000, 10000]
        );
        await seedDefaultCategories(client, studioId, 'independent');
      }

      await client.query(
        `INSERT INTO user_oauth_accounts (user_id, provider, provider_user_id, email)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (provider, provider_user_id) DO NOTHING`,
        [userId, provider, providerUserId, cleanEmail]
      );
    }

    // 4. Resolve active studio membership
    if (!studioId) {
      const memRes = await client.query(
        "SELECT studio_id, role, has_app_access FROM studio_memberships WHERE user_id = $1 AND status = 'active' ORDER BY id ASC LIMIT 1",
        [userId]
      );
      if (memRes.rowCount) {
        const mem = memRes.rows[0];
        if (mem.has_app_access === false && mem.role !== 'owner' && mem.role !== 'admin') {
          await client.query('ROLLBACK');
          return res.redirect('/?oauth_error=no_app_access');
        }
        studioId = mem.studio_id;
      }
    }

    const sessionId = crypto.randomBytes(32).toString('hex');
    await client.query(
      "INSERT INTO sessions (id, user_id, active_studio_id, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '14 days')",
      [sessionId, userId, studioId]
    );

    await client.query('COMMIT');
    setSessionCookie(res, sessionId);

    await logAuditEvent({
      pool,
      studioId,
      userId,
      action: `auth.oauth_${provider}_login`,
      entityType: 'user',
      entityId: userId,
      details: { provider, email: cleanEmail },
      req
    });

    return res.redirect('/');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export function createOAuthRouter({ getPool, seedDefaultCategories, addLog }) {
  const router = express.Router();

  router.get('/api/auth/providers', (_req, res) => {
    return res.json(getOAuthProvidersConfig());
  });

  // ---------------- GOOGLE OAUTH 2.0 ----------------
  router.get('/api/auth/google', (req, res) => {
    const { google } = getOAuthProvidersConfig();
    if (!google) {
      return res.redirect('/?oauth_error=google_not_configured');
    }

    const state = crypto.randomBytes(24).toString('hex');
    const nonce = crypto.randomBytes(24).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const redirectUri = `${getAppBaseUrl(req)}/api/auth/google/callback`;

    saveOAuthState(state, { provider: 'google', nonce, codeVerifier, redirectUri });

    const params = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account'
    });

    return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  router.get('/api/auth/google/callback', async (req, res) => {
    const pool = getPool();
    if (!pool) return res.redirect('/?oauth_error=db_unavailable');

    const { code, state, error } = req.query;
    if (error) {
      return res.redirect('/?oauth_error=google_cancelled');
    }

    const saved = consumeOAuthState(state, 'google');
    if (!saved || !code) {
      return res.redirect('/?oauth_error=invalid_state');
    }

    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(code),
          client_id: process.env.GOOGLE_CLIENT_ID,
          client_secret: process.env.GOOGLE_CLIENT_SECRET,
          redirect_uri: saved.redirectUri,
          grant_type: 'authorization_code',
          code_verifier: saved.codeVerifier
        })
      });

      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || !tokenData.id_token) {
        addLog?.('warn', 'Google OAuth token exchange failed', tokenData);
        return res.redirect('/?oauth_error=google_token_error');
      }

      const claims = await verifyOidcIdToken(tokenData.id_token, {
        jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        audience: process.env.GOOGLE_CLIENT_ID,
        expectedNonce: saved.nonce
      });

      return await resolveOAuthUserAndCreateSession({
        pool,
        seedDefaultCategories,
        provider: 'google',
        providerUserId: String(claims.sub),
        email: claims.email,
        emailVerified: claims.email_verified === true || claims.email_verified === 'true',
        fullName: claims.name,
        req,
        res
      });
    } catch (err) {
      addLog?.('error', 'Google OAuth callback error', err.message);
      return res.redirect('/?oauth_error=google_failed');
    }
  });

  // ---------------- SIGN IN WITH APPLE ----------------
  router.get('/api/auth/apple', (req, res) => {
    const { apple } = getOAuthProvidersConfig();
    if (!apple) {
      return res.redirect('/?oauth_error=apple_not_configured');
    }

    const state = crypto.randomBytes(24).toString('hex');
    const nonce = crypto.randomBytes(24).toString('hex');
    const redirectUri = `${getAppBaseUrl(req)}/api/auth/apple/callback`;

    saveOAuthState(state, { provider: 'apple', nonce, redirectUri });

    const params = new URLSearchParams({
      client_id: process.env.APPLE_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      response_mode: 'form_post',
      scope: 'name email',
      state,
      nonce
    });

    return res.redirect(`https://appleid.apple.com/auth/authorize?${params.toString()}`);
  });

  router.post('/api/auth/apple/callback', async (req, res) => {
    const pool = getPool();
    if (!pool) return res.redirect('/?oauth_error=db_unavailable');

    const { code, state, user: rawUser, error } = req.body || {};
    if (error) {
      return res.redirect('/?oauth_error=apple_cancelled');
    }

    const saved = consumeOAuthState(state, 'apple');
    if (!saved || !code) {
      return res.redirect('/?oauth_error=invalid_state');
    }

    try {
      const clientSecret = createAppleClientSecret();
      const tokenRes = await fetch('https://appleid.apple.com/auth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: process.env.APPLE_CLIENT_ID,
          client_secret: clientSecret,
          code: String(code),
          grant_type: 'authorization_code',
          redirect_uri: saved.redirectUri
        })
      });

      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || !tokenData.id_token) {
        addLog?.('warn', 'Apple OAuth token exchange failed', tokenData);
        return res.redirect('/?oauth_error=apple_token_error');
      }

      const claims = await verifyOidcIdToken(tokenData.id_token, {
        jwksUrl: 'https://appleid.apple.com/auth/keys',
        issuer: 'https://appleid.apple.com',
        audience: process.env.APPLE_CLIENT_ID,
        expectedNonce: saved.nonce
      });

      // Apple sends user JSON only on the very first authorization
      let appleFullName = '';
      if (rawUser) {
        try {
          const parsedUser = typeof rawUser === 'string' ? JSON.parse(rawUser) : rawUser;
          const first = parsedUser?.name?.firstName || '';
          const last = parsedUser?.name?.lastName || '';
          appleFullName = `${first} ${last}`.trim();
        } catch {
          // Ignore malformed optional user payload
        }
      }

      return await resolveOAuthUserAndCreateSession({
        pool,
        seedDefaultCategories,
        provider: 'apple',
        providerUserId: String(claims.sub),
        email: claims.email,
        emailVerified: claims.email_verified === true || claims.email_verified === 'true',
        fullName: appleFullName,
        req,
        res
      });
    } catch (err) {
      addLog?.('error', 'Apple OAuth callback error', err.message);
      return res.redirect('/?oauth_error=apple_failed');
    }
  });

  return router;
}
