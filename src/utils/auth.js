import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const sessionDuration = 1000 * 60 * 60 * 24 * 14;
const isProduction = process.env.NODE_ENV === 'production';

// High-performance in-memory session cache (20s TTL, bounded size) to prevent database query stampedes
const authSessionCache = new Map();
const AUTH_CACHE_TTL_MS = 20000;
const AUTH_CACHE_MAX_SIZE = 2000;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = await scrypt(password, salt, 64);
  return `${salt}:${derivedKey.toString('hex')}`;
}

export async function verifyPassword(password, storedHash) {
  try {
    if (!storedHash || typeof storedHash !== 'string') return false;
    const parts = storedHash.split(':');
    if (parts.length !== 2) return false;
    const [salt, key] = parts;
    if (!salt || !key) return false;
    const derivedKey = await scrypt(password, salt, 64);
    const keyBuf = Buffer.from(key, 'hex');
    if (keyBuf.length !== derivedKey.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedKey);
  } catch (err) {
    console.warn('[AUTH] Password verification warning:', err.message);
    return false;
  }
}

export function parseCookies(request) {
  return Object.fromEntries(
    (request.headers.cookie || '').split(';').filter(Boolean).map((item) => {
      const [key, ...value] = item.trim().split('=');
      return [key, decodeURIComponent(value.join('='))];
    })
  );
}

export function setSessionCookie(response, sessionId) {
  const secureFlag = isProduction ? '; Secure' : '';
  response.setHeader(
    'Set-Cookie',
    `tatudin_session=${encodeURIComponent(sessionId)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionDuration / 1000}${secureFlag}`
  );
}

export function clearSessionCookie(response) {
  const secureFlag = isProduction ? '; Secure' : '';
  response.setHeader(
    'Set-Cookie',
    `tatudin_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`
  );
}

export function clearAuthSessionCache(sessionId = null) {
  if (sessionId) {
    authSessionCache.delete(sessionId);
  } else {
    authSessionCache.clear();
  }
}

export function clearUserSessionCache(userId) {
  if (!userId) return;
  const targetId = Number(userId);
  for (const [sid, entry] of authSessionCache.entries()) {
    if (Number(entry.user?.id) === targetId) {
      authSessionCache.delete(sid);
    }
  }
}

export function createAuthMiddlewares({ getPool, seedDefaultCategories }) {
  async function requireAuth(request, response, next) {
    const pool = getPool();
    if (!pool) return response.status(503).json({ error: 'Database not configured' });
    const sessionId = parseCookies(request).tatudin_session;
    if (!sessionId) return response.status(401).json({ error: 'Debes iniciar sesión' });

    const cached = authSessionCache.get(sessionId);
    if (cached && (Date.now() - cached.time < AUTH_CACHE_TTL_MS)) {
      request.user = cached.user;
      request.studioId = cached.studioId;
      request.sessionId = sessionId;
      request.isSuperAdmin = cached.isSuperAdmin;
      request.accountType = cached.accountType || cached.user?.account_type || 'independent';
      return next();
    }

    try {
      const result = await pool.query(`
        SELECT u.id, u.email, u.full_name, u.is_superadmin, s_t.id AS session_id,
               COALESCE(s_t.active_studio_id, sm.studio_id) AS studio_id,
               sm.role, s.name AS studio_name,
               COALESCE(s.account_type, 'independent') AS account_type,
               COALESCE(sm.has_app_access, TRUE) AS has_app_access
        FROM sessions s_t
        JOIN users u ON u.id = s_t.user_id
        LEFT JOIN studio_memberships sm ON sm.user_id = u.id AND sm.studio_id = COALESCE(s_t.active_studio_id, (
          SELECT sm_sub.studio_id FROM studio_memberships sm_sub WHERE sm_sub.user_id = u.id AND sm_sub.status = 'active' LIMIT 1
        )) AND sm.status = 'active'
        LEFT JOIN studios s ON s.id = COALESCE(s_t.active_studio_id, sm.studio_id)
        WHERE s_t.id = $1 AND s_t.expires_at > NOW() LIMIT 1
      `, [sessionId]);

      if (!result.rowCount) {
        authSessionCache.delete(sessionId);
        return response.status(401).json({ error: 'Sesión no válida o expirada' });
      }

      const userRow = result.rows[0];

      // Restrict access if profile is configured without direct app access (guests / account-less artists)
      if (userRow.has_app_access === false && !userRow.is_superadmin && userRow.role !== 'owner' && userRow.role !== 'admin') {
        authSessionCache.delete(sessionId);
        return response.status(403).json({ error: 'Este perfil no cuenta con acceso interactivo a la plataforma.' });
      }

      if (!userRow.studio_id) {
        const defStudio = await pool.query(
          "INSERT INTO studios (name, account_type, currency, timezone) VALUES ($1, 'independent', 'CLP', 'America/Santiago') RETURNING id, name",
          [`Estudio de ${userRow.full_name || 'Artista'}`]
        );
        const newStudioId = defStudio.rows[0].id;
        await pool.query("INSERT INTO studio_memberships (user_id, studio_id, role, has_app_access) VALUES ($1, $2, 'owner', TRUE)", [userRow.id, newStudioId]);
        await pool.query('UPDATE sessions SET active_studio_id = $1 WHERE id = $2', [newStudioId, sessionId]);
        await seedDefaultCategories(pool, newStudioId, 'independent');
        userRow.studio_id = newStudioId;
        userRow.role = 'owner';
        userRow.studio_name = defStudio.rows[0].name;
        userRow.account_type = 'independent';
        userRow.has_app_access = true;
      }

      const isSuper = Boolean(userRow.is_superadmin || userRow.email === 'soyelroot@tatudin.cl');
      userRow.is_superadmin = isSuper;
      userRow.isSuperAdmin = isSuper;
      userRow.account_type = userRow.account_type || 'independent';

      request.user = userRow;
      request.studioId = userRow.studio_id;
      request.accountType = userRow.account_type;
      request.sessionId = sessionId;
      request.isSuperAdmin = isSuper;

      if (authSessionCache.size >= AUTH_CACHE_MAX_SIZE) {
        const oldestKey = authSessionCache.keys().next().value;
        if (oldestKey) authSessionCache.delete(oldestKey);
      }

      authSessionCache.set(sessionId, {
        time: Date.now(),
        user: userRow,
        studioId: userRow.studio_id,
        accountType: userRow.account_type,
        isSuperAdmin: isSuper
      });

      return next();
    } catch (error) {
      return response.status(500).json({ error: error.message });
    }
  }

  async function requireSuperAdmin(request, response, next) {
    return requireAuth(request, response, () => {
      if (!request.isSuperAdmin) {
        return response.status(403).json({ error: 'Acceso restringido: Se requieren privilegios de Administrador General (Root)' });
      }
      return next();
    });
  }

  return { requireAuth, requireSuperAdmin };
}
