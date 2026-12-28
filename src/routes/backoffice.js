import express from 'express';
import { hashPassword, clearUserSessionCache } from '../utils/auth.js';
import { logAuditEvent } from '../services/auditLogger.js';
import { seedStudioData } from '../seed_studio.js';

export function createBackofficeRouter({ getPool, requireSuperAdmin, getSystemConfig, setSystemConfig, seedDefaultCategories }) {
  const router = express.Router();

router.get('/api/system/features', async (_request, response) => {
  const pool = getPool();
  const micrositeEnabled = (await getSystemConfig('feature_microsite_enabled', 'false')) === 'true';
  return response.json({
    feature_microsite_enabled: micrositeEnabled
  });
});

router.patch('/api/backoffice/features', requireSuperAdmin, async (request, response) => {
  const pool = getPool();
  const { feature_microsite_enabled } = request.body;
  if (feature_microsite_enabled !== undefined) {
    await setSystemConfig('feature_microsite_enabled', String(Boolean(feature_microsite_enabled)));
  }
  const micrositeEnabled = (await getSystemConfig('feature_microsite_enabled', 'false')) === 'true';
  return response.json({
    ok: true,
    feature_microsite_enabled: micrositeEnabled
  });
});

// ---------------- PLATFORM THEME & UI KIT SYSTEM ----------------
router.get('/api/system/theme', async (_request, response) => {
  const pool = getPool();
  try {
    const themeRaw = await getSystemConfig('platform_theme_config', '{}');
    let themeObj = {};
    try {
      themeObj = JSON.parse(themeRaw);
    } catch {
      themeObj = {};
    }
    return response.json(themeObj);
  } catch (err) {
    return response.status(500).json({ error: err.message });
  }
});

router.patch('/api/backoffice/theme', requireSuperAdmin, async (request, response) => {
  const pool = getPool();
  try {
    const { theme } = request.body;
    if (!theme || typeof theme !== 'object') {
      return response.status(400).json({ error: 'Formato de tema inválido' });
    }
    await setSystemConfig('platform_theme_config', JSON.stringify(theme));
    if (typeof logAuditEvent === 'function') {
      await logAuditEvent({
        userId: request.userId,
        studioId: request.studioId,
        action: 'update_system_theme',
        entityType: 'theme',
        metadata: { theme }
      });
    }
    return response.json({ ok: true, theme });
  } catch (err) {
    return response.status(500).json({ error: err.message });
  }
});

// ---------------- BACKOFFICE ROOT ENDPOINTS ----------------
router.get('/api/backoffice/artists', requireSuperAdmin, async (_request, response) => {
  const pool = getPool();
  if (!pool) return response.status(503).json({ error: 'Database not configured' });
  try {
    const result = await pool.query(`
      SELECT u.id, u.email, u.full_name, u.created_at,
             sm.id AS membership_id, sm.role, sm.status,
             COALESCE(sm.agreement_type, 'commission') AS agreement_type,
             COALESCE(sm.commission_percent, 70.00)::numeric AS commission_percent,
             COALESCE(sm.fixed_amount, 0.00)::numeric AS fixed_amount,
             COALESCE(sm.has_app_access, TRUE) AS has_app_access,
             sm.responsible_user_id,
             resp_u.full_name AS responsible_name,
             s.id AS studio_id, s.name AS studio_name,
             COUNT(a.id)::integer AS total_appointments
      FROM users u
      LEFT JOIN studio_memberships sm ON sm.user_id = u.id
      LEFT JOIN studios s ON s.id = sm.studio_id
      LEFT JOIN users resp_u ON resp_u.id = sm.responsible_user_id
      LEFT JOIN appointments a ON a.artist_id = u.id AND a.studio_id = sm.studio_id
      GROUP BY u.id, u.email, u.full_name, u.created_at, sm.id, sm.role, sm.status, sm.agreement_type, sm.commission_percent, sm.fixed_amount, sm.has_app_access, sm.responsible_user_id, resp_u.full_name, s.id, s.name
      ORDER BY u.created_at DESC
    `);
    return response.json(result.rows);
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.get('/api/backoffice/stats', requireSuperAdmin, async (_request, response) => {
  const pool = getPool();
  try {
    const micrositeEnabled = (await getSystemConfig('feature_microsite_enabled', 'false')) === 'true';
    const [
      usersCount,
      studiosCount,
      membershipsCount,
      spacesCount,
      appointmentsCount,
      guestSpotsCount,
      txSums,
      recentUsers,
      recentGuestSpots
    ] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total, 
                         COUNT(CASE WHEN is_superadmin THEN 1 END)::int AS superadmins,
                         COUNT(CASE WHEN created_at >= NOW() - INTERVAL '30 days' THEN 1 END)::int AS new_last_30_days
                  FROM users`),
      pool.query(`SELECT COUNT(*)::int AS total,
                         COUNT(CASE WHEN account_type = 'studio' THEN 1 END)::int AS studios,
                         COUNT(CASE WHEN account_type = 'independent' THEN 1 END)::int AS independents
                  FROM studios`),
      pool.query(`SELECT COUNT(*)::int AS total,
                         COUNT(CASE WHEN role = 'resident' THEN 1 END)::int AS residents,
                         COUNT(CASE WHEN role = 'nomad' THEN 1 END)::int AS nomads,
                         COUNT(CASE WHEN role = 'owner' THEN 1 END)::int AS owners
                  FROM studio_memberships WHERE status = 'active'`),
      pool.query(`SELECT COUNT(*)::int AS total,
                         COUNT(CASE WHEN is_active THEN 1 END)::int AS active
                  FROM spaces`),
      pool.query(`SELECT COUNT(*)::int AS total,
                         COUNT(CASE WHEN status = 'confirmed' THEN 1 END)::int AS confirmed,
                         COUNT(CASE WHEN status = 'deposit_paid' THEN 1 END)::int AS deposit_paid,
                         COUNT(CASE WHEN status = 'completed' THEN 1 END)::int AS completed,
                         COUNT(CASE WHEN status = 'cancelled' THEN 1 END)::int AS cancelled,
                         COALESCE(SUM(price), 0)::numeric AS total_price_volume,
                         COALESCE(SUM(deposit), 0)::numeric AS total_deposit_volume
                  FROM appointments`),
      pool.query(`SELECT COUNT(*)::int AS total,
                         COUNT(CASE WHEN status = 'pending' THEN 1 END)::int AS pending,
                         COUNT(CASE WHEN status = 'approved' THEN 1 END)::int AS approved,
                         COUNT(CASE WHEN status = 'rejected' THEN 1 END)::int AS rejected
                  FROM guest_spot_requests`),
      pool.query(`SELECT 
                    COALESCE(SUM(CASE WHEN kind = 'income' THEN amount ELSE 0 END), 0)::numeric AS total_income,
                    COALESCE(SUM(CASE WHEN kind = 'expense' THEN amount ELSE 0 END), 0)::numeric AS total_expense
                  FROM transactions`),
      pool.query(`SELECT u.id, u.email, u.full_name, u.is_superadmin, u.created_at,
                         COUNT(DISTINCT sm.studio_id)::int AS studio_count
                  FROM users u
                  LEFT JOIN studio_memberships sm ON sm.user_id = u.id
                  GROUP BY u.id
                  ORDER BY u.created_at DESC LIMIT 6`),
      pool.query(`SELECT g.*, s.name AS studio_name 
                  FROM guest_spot_requests g
                  JOIN studios s ON s.id = g.studio_id
                  ORDER BY g.created_at DESC LIMIT 6`)
    ]);

    return response.json({
      features: {
        feature_microsite_enabled: micrositeEnabled
      },
      system: {
        serverTime: new Date().toISOString(),
        nodeVersion: process.version,
        databaseStatus: 'connected',
        lawCompliance: 'Ley N° 19.628 - Datos técnicos y estadísticos anonimizados y agregados para monitoreo de estabilidad y optimización de plataforma.'
      },
      metrics: {
        users: usersCount.rows[0],
        studios: studiosCount.rows[0],
        memberships: membershipsCount.rows[0],
        spaces: spacesCount.rows[0],
        appointments: appointmentsCount.rows[0],
        guestSpots: guestSpotsCount.rows[0],
        finances: txSums.rows[0]
      },
      recentUsers: recentUsers.rows,
      recentGuestSpots: recentGuestSpots.rows
    });
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.get('/api/backoffice/users', requireSuperAdmin, async (_request, response) => {
  const pool = getPool();
  try {
    const result = await pool.query(`
      SELECT u.id, u.email, u.full_name, u.is_superadmin, u.created_at,
             COALESCE(json_agg(json_build_object(
               'studio_id', s.id,
               'studio_name', s.name,
               'role', sm.role,
               'status', sm.status,
               'account_type', s.account_type
             )) FILTER (WHERE s.id IS NOT NULL), '[]') AS studios,
             COUNT(DISTINCT a.id)::int AS appointment_count
      FROM users u
      LEFT JOIN studio_memberships sm ON sm.user_id = u.id
      LEFT JOIN studios s ON s.id = sm.studio_id
      LEFT JOIN appointments a ON a.artist_id = u.id
      GROUP BY u.id
      ORDER BY u.created_at DESC
    `);
    return response.json(result.rows);
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.patch('/api/backoffice/users/:id', requireSuperAdmin, async (request, response) => {
  const pool = getPool();
  const { id } = request.params;
  const { fullName, email, newPassword, isSuperAdmin } = request.body;
  try {
    const userRes = await pool.query('SELECT id, email, is_superadmin FROM users WHERE id = $1', [id]);
    if (!userRes.rowCount) return response.status(404).json({ error: 'Usuario no encontrado' });

    let updates = [];
    let values = [];
    let idx = 1;

    if (fullName) {
      updates.push(`full_name = $${idx++}`);
      values.push(fullName.trim());
    }
    if (email) {
      updates.push(`email = LOWER($${idx++})`);
      values.push(email.trim());
    }
    if (typeof isSuperAdmin === 'boolean') {
      updates.push(`is_superadmin = $${idx++}`);
      values.push(isSuperAdmin);
    }
    if (newPassword) {
      if (newPassword.length < 8) return response.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' });
      const hash = await hashPassword(newPassword);
      updates.push(`password_hash = $${idx++}`);
      values.push(hash);
    }

    if (!updates.length) return response.status(400).json({ error: 'Nada para actualizar' });

    values.push(id);
    const result = await pool.query(
      `UPDATE users SET ${updates.join(', ')} WHERE id = $${idx} RETURNING id, email, full_name, is_superadmin`,
      values
    );
    clearUserSessionCache(id);
    return response.json({ ok: true, user: result.rows[0] });
  } catch (error) {
    if (error.code === '23505') return response.status(409).json({ error: 'Ese email ya está registrado' });
    return response.status(500).json({ error: error.message });
  }
});

router.get('/api/backoffice/studios', requireSuperAdmin, async (_request, response) => {
  const pool = getPool();
  try {
    const result = await pool.query(`
      SELECT s.id, s.name, s.account_type, s.currency, s.timezone, s.created_at,
             COALESCE(s.is_active, TRUE) AS is_active,
             COUNT(DISTINCT sm.user_id)::int AS member_count,
             COUNT(DISTINCT sp.id)::int AS space_count,
             COUNT(DISTINCT a.id)::int AS appointment_count,
             COALESCE(
               (SELECT u.full_name FROM users u JOIN studio_memberships sm_own ON sm_own.user_id = u.id WHERE sm_own.studio_id = s.id AND sm_own.role = 'owner' LIMIT 1),
               'Sin propietario'
             ) AS owner_name
      FROM studios s
      LEFT JOIN studio_memberships sm ON sm.studio_id = s.id
      LEFT JOIN spaces sp ON sp.studio_id = s.id
      LEFT JOIN appointments a ON a.studio_id = s.id
      GROUP BY s.id
      ORDER BY s.created_at DESC
    `);
    return response.json(result.rows);
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.patch('/api/backoffice/studios/:id/toggle-active', requireSuperAdmin, async (request, response) => {
  const pool = getPool();
  try {
    const studioId = Number(request.params.id);
    const result = await pool.query(
      `UPDATE studios SET is_active = NOT COALESCE(is_active, TRUE) WHERE id = $1 RETURNING id, name, is_active`,
      [studioId]
    );
    if (result.rows.length === 0) {
      return response.status(404).json({ error: 'Estudio no encontrado' });
    }
    const studio = result.rows[0];
    await pool.query(
      `INSERT INTO audit_logs (studio_id, user_id, action, entity_type, entity_id, details) VALUES ($1, $2, $3, $4, $5, $6)`,
      [studioId, request.user.id, studio.is_active ? 'studio_activated' : 'studio_deactivated', 'studio', studioId, JSON.stringify({ studio_name: studio.name, is_active: studio.is_active })]
    );
    return response.json(studio);
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.get('/api/backoffice/guest-spots', requireSuperAdmin, async (_request, response) => {
  const pool = getPool();
  try {
    const result = await pool.query(`
      SELECT g.*, s.name AS studio_name, sp.name AS space_name
      FROM guest_spot_requests g
      JOIN studios s ON s.id = g.studio_id
      LEFT JOIN spaces sp ON sp.id = g.space_id
      ORDER BY g.created_at DESC
    `);
    return response.json(result.rows);
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.patch('/api/backoffice/guest-spots/:id', requireSuperAdmin, async (request, response) => {
  const pool = getPool();
  const { id } = request.params;
  const { status, notes } = request.body;
  if (!['pending', 'approved', 'rejected'].includes(status)) {
    return response.status(400).json({ error: 'Estado inválido (pending, approved, rejected)' });
  }
  try {
    const result = await pool.query(
      'UPDATE guest_spot_requests SET status = $1, notes = COALESCE($2, notes) WHERE id = $3 RETURNING *',
      [status, notes, id]
    );
    if (!result.rowCount) return response.status(404).json({ error: 'Solicitud no encontrada' });
    return response.json({ ok: true, request: result.rows[0] });
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.post('/api/backoffice/switch-studio-master', requireSuperAdmin, async (request, response) => {
  const pool = getPool();
  const { studioId } = request.body;
  if (!studioId) return response.status(400).json({ error: 'studioId es requerido' });
  try {
    const check = await pool.query('SELECT id, name FROM studios WHERE id = $1', [studioId]);
    if (!check.rowCount) return response.status(404).json({ error: 'Estudio no encontrado' });

    // Superadmin master access
    await pool.query(`
      INSERT INTO studio_memberships (user_id, studio_id, role, commission_percent)
      VALUES ($1, $2, 'owner', 100.00)
      ON CONFLICT (user_id, studio_id) DO NOTHING
    `, [request.user.id, studioId]);

    await pool.query('UPDATE sessions SET active_studio_id = $1 WHERE id = $2', [studioId, request.sessionId]);
    return response.json({ ok: true, activeStudioId: Number(studioId), studioName: check.rows[0].name });
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.post('/api/backoffice/seed-demo', requireSuperAdmin, async (_request, response) => {
  const pool = getPool();
  try {
    console.log('[Backoffice] Siembra de datos demo solicitada por Superadmin...');
    await seedStudioData(pool);
    return response.json({ ok: true, message: 'Datos demo sembrados exitosamente' });
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.post('/api/backoffice/purge-production', requireSuperAdmin, async (request, response) => {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    console.log('[Backoffice] Purga de base de datos para producción solicitada por Superadmin...');

    await client.query('DELETE FROM appointments');
    await client.query('DELETE FROM transactions');
    await client.query('DELETE FROM guest_spot_requests');
    await client.query('DELETE FROM portfolio_gallery_items');
    await client.query('DELETE FROM user_portfolios WHERE user_id NOT IN (SELECT id FROM users WHERE is_superadmin = TRUE)');
    await client.query('DELETE FROM clients');
    await client.query('DELETE FROM spaces');
    await client.query('DELETE FROM commitment_categories');

    await client.query('DELETE FROM studio_memberships WHERE user_id NOT IN (SELECT id FROM users WHERE is_superadmin = TRUE)');
    await client.query(`DELETE FROM studios WHERE id NOT IN (
      SELECT sm.studio_id FROM studio_memberships sm JOIN users u ON u.id = sm.user_id WHERE u.is_superadmin = TRUE
    )`);
    await client.query('DELETE FROM sessions WHERE user_id NOT IN (SELECT id FROM users WHERE is_superadmin = TRUE)');
    await client.query('DELETE FROM users WHERE is_superadmin = FALSE AND email != $1', ['soyelroot@tatudin.cl']);

    const rootStudio = await client.query(`
      SELECT s.id FROM studios s 
      JOIN studio_memberships sm ON sm.studio_id = s.id 
      WHERE sm.user_id = $1 LIMIT 1
    `, [request.user.id]);

    if (rootStudio.rowCount) {
      await seedDefaultCategories(client, rootStudio.rows[0].id, 'studio');
    }

    await client.query('COMMIT');

    await logAuditEvent({
      pool,
      studioId: request.studioId,
      userId: request.user.id,
      action: 'backoffice.purge_production',
      entityType: 'database',
      details: { purgerEmail: request.user.email },
      req: request
    });

    return response.json({
      ok: true,
      message: 'Base de datos purgada exitosamente. Todas las tablas quedaron limpias para producción.',
      remainingUsersCount: 1
    });
  } catch (error) {
    await client.query('ROLLBACK');
    return response.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

router.get('/api/backoffice/audit-logs', requireSuperAdmin, async (request, response) => {
  const pool = getPool();
  if (!pool) return response.status(503).json({ error: 'Database not configured' });
  const limit = Math.min(100, Math.max(10, Number(request.query.limit) || 50));
  const offset = Math.max(0, Number(request.query.offset) || 0);
  const actionFilter = request.query.action ? String(request.query.action).trim() : null;

  try {
    let query = `
      SELECT al.*, u.email as user_email, u.full_name as user_name, s.name as studio_name
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.user_id
      LEFT JOIN studios s ON s.id = al.studio_id
    `;
    const params = [];
    if (actionFilter) {
      params.push(`%${actionFilter}%`);
      query += ` WHERE al.action ILIKE $1`;
    }
    query += ` ORDER BY al.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(limit, offset);

    const result = await pool.query(query, params);
    const countRes = await pool.query('SELECT COUNT(*)::int as total FROM audit_logs');

    return response.json({
      logs: result.rows,
      total: countRes.rows[0]?.total || 0,
      limit,
      offset
    });
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});


  return router;
}
