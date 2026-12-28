import express from 'express';

export function createInventoryRouter({ getPool, requireAuth }) {
  const router = express.Router();

router.get('/api/inventory', requireAuth, async (request, response) => {
  const pool = getPool();
  if (!pool) return response.status(503).json({ error: 'Database not configured' });
  const studioId = request.studioId;
  const userId = request.user.id;

  try {
    const isIndependent = (request.accountType === 'independent' || request.user?.account_type === 'independent');

    if (isIndependent) {
      // Independent artists have a single unified inventory of all items
      const itemsRes = await pool.query(`
        SELECT * FROM inventory_items 
        WHERE (studio_id = $1 OR owner_user_id = $2) AND is_active = TRUE 
        ORDER BY category ASC, name ASC
      `, [studioId, userId]);

      const lowStock = itemsRes.rows.filter(i => Number(i.quantity) <= Number(i.min_stock_alert));
      const totalValuation = itemsRes.rows.reduce((acc, i) => acc + (Number(i.quantity) * Number(i.cost_price || 0)), 0);

      return response.json({
        items: itemsRes.rows,
        studioItems: itemsRes.rows,
        personalItems: itemsRes.rows,
        members: [],
        isUnified: true,
        stats: {
          totalItems: itemsRes.rowCount,
          totalStudioItems: itemsRes.rowCount,
          totalPersonalItems: itemsRes.rowCount,
          lowStockCount: lowStock.length,
          studioValuation: totalValuation,
          personalValuation: totalValuation,
          totalValuation
        }
      });
    }

    // Studio Account: Studio shared items + Current user's personal items
    const studioItemsRes = await pool.query(`
      SELECT * FROM inventory_items 
      WHERE studio_id = $1 AND owner_user_id IS NULL AND is_active = TRUE 
      ORDER BY category ASC, name ASC
    `, [studioId]);

    const personalItemsRes = await pool.query(`
      SELECT * FROM inventory_items 
      WHERE (studio_id = $1 OR studio_id IS NULL) AND owner_user_id = $2 AND is_active = TRUE 
      ORDER BY category ASC, name ASC
    `, [studioId, userId]);

    const membersRes = await pool.query(`
      SELECT u.id, u.full_name, u.email, sm.role, sm.status 
      FROM studio_memberships sm 
      JOIN users u ON u.id = sm.user_id 
      WHERE sm.studio_id = $1 AND sm.status = 'active'
      ORDER BY u.full_name ASC
    `, [studioId]);

    const lowStockStudio = studioItemsRes.rows.filter(i => Number(i.quantity) <= Number(i.min_stock_alert));
    const lowStockPersonal = personalItemsRes.rows.filter(i => Number(i.quantity) <= Number(i.min_stock_alert));
    const allItems = [...studioItemsRes.rows, ...personalItemsRes.rows];

    return response.json({
      items: allItems,
      studioItems: studioItemsRes.rows,
      personalItems: personalItemsRes.rows,
      members: membersRes.rows,
      isUnified: false,
      stats: {
        totalStudioItems: studioItemsRes.rowCount,
        totalPersonalItems: personalItemsRes.rowCount,
        lowStockCount: lowStockStudio.length + lowStockPersonal.length,
        studioValuation: studioItemsRes.rows.reduce((acc, i) => acc + (Number(i.quantity) * Number(i.cost_price || 0)), 0),
        personalValuation: personalItemsRes.rows.reduce((acc, i) => acc + (Number(i.quantity) * Number(i.cost_price || 0)), 0)
      }
    });
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.post('/api/inventory/items', requireAuth, async (request, response) => {
  const pool = getPool();
  if (!pool) return response.status(503).json({ error: 'Database not configured' });
  const {
    id,
    name,
    category = 'needles',
    unit = 'units',
    quantity = 0,
    minStockAlert = 5,
    costPrice = 0,
    salePrice = 0,
    sku = '',
    imageUrl = '',
    isPersonal = false
  } = request.body;

  if (!name?.trim()) {
    return response.status(400).json({ error: 'El nombre del insumo es obligatorio' });
  }

  const validCategories = ['needles', 'inks', 'hygiene', 'aftercare', 'equipment', 'merch', 'other'];
  const cleanCategory = validCategories.includes(category) ? category : 'other';

  const validUnits = ['units', 'boxes', 'bottles', 'packs', 'rolls', 'ml'];
  const unitAliases = {
    unit: 'units', units: 'units', u: 'units', unidad: 'units', unidades: 'units',
    box: 'boxes', boxes: 'boxes', caja: 'boxes', cajas: 'boxes',
    bottle: 'bottles', bottles: 'bottles', frasco: 'bottles', frascos: 'bottles',
    pack: 'packs', packs: 'packs', paquete: 'packs', paquetes: 'packs',
    roll: 'rolls', rolls: 'rolls', rollo: 'rolls', rollos: 'rolls',
    ml: 'ml', mililitro: 'ml', mililitros: 'ml'
  };
  const cleanUnit = unitAliases[String(unit || '').toLowerCase().trim()] || (validUnits.includes(unit) ? unit : 'units');

  const studioId = request.studioId;

  try {
    // Check studio account type and role permissions
    const studioRes = await pool.query('SELECT account_type FROM studios WHERE id = $1', [studioId]);
    const isStudioAccount = (studioRes.rows[0]?.account_type === 'studio');
    const userRole = request.user.role;
    const isOwnerOrAdmin = (!isStudioAccount || userRole === 'owner' || userRole === 'admin' || request.isSuperAdmin);

    if (id) {
      // Check existing item
      const itemCheck = await pool.query('SELECT * FROM inventory_items WHERE id = $1 AND studio_id = $2', [id, studioId]);
      if (!itemCheck.rowCount) {
        return response.status(404).json({ error: 'Insumo no encontrado' });
      }
      const existing = itemCheck.rows[0];

      // If it's a studio item and this is a studio account, only owner/admin can edit
      if (existing.owner_user_id === null && isStudioAccount && !isOwnerOrAdmin) {
        return response.status(403).json({ error: 'Solo los administradores del estudio pueden modificar insumos del estudio' });
      }
      // If it's a personal item, only its owner can edit
      if (existing.owner_user_id !== null && existing.owner_user_id !== request.user.id && !request.isSuperAdmin) {
        return response.status(403).json({ error: 'No tienes permiso para modificar este insumo personal' });
      }

      // Update existing item
      const updateRes = await pool.query(`
        UPDATE inventory_items SET
          name = $1,
          category = $2,
          unit = $3,
          quantity = $4,
          min_stock_alert = $5,
          cost_price = $6,
          sale_price = $7,
          sku = $8,
          image_url = $9,
          updated_at = NOW()
        WHERE id = $10 AND studio_id = $11 RETURNING *
      `, [
        name.trim(),
        cleanCategory,
        cleanUnit,
        Math.max(0, Number(quantity) || 0),
        Math.max(0, Number(minStockAlert) || 0),
        Math.max(0, Number(costPrice) || 0),
        Math.max(0, Number(salePrice) || 0),
        (sku || '').trim(),
        (imageUrl || '').trim(),
        id,
        studioId
      ]);

      const updatedItem = updateRes.rows[0];
      return response.json({ ok: true, id: updatedItem.id, item: updatedItem, ...updatedItem });
    }

    // Creating new item: check permissions if creating studio stock
    if (!isPersonal && isStudioAccount && !isOwnerOrAdmin) {
      return response.status(403).json({ error: 'Solo los administradores del estudio pueden agregar insumos al catálogo del estudio' });
    }

    const ownerUserId = (!isStudioAccount || isPersonal) ? request.user.id : null;

    // Insert new item
    const insRes = await pool.query(`
      INSERT INTO inventory_items (
        studio_id, owner_user_id, name, category, unit, quantity, min_stock_alert, cost_price, sale_price, sku, image_url
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *
    `, [
      studioId,
      ownerUserId,
      name.trim(),
      cleanCategory,
      cleanUnit,
      Math.max(0, Number(quantity) || 0),
      Math.max(0, Number(minStockAlert) || 0),
      Math.max(0, Number(costPrice) || 0),
      Math.max(0, Number(salePrice) || 0),
      (sku || '').trim(),
      (imageUrl || '').trim()
    ]);

    // Register initial stock movement if quantity > 0
    if (Number(quantity) > 0) {
      await pool.query(`
        INSERT INTO inventory_movements (
          item_id, studio_id, movement_type, quantity, unit_price, total_amount, from_user_id, notes
        ) VALUES ($1, $2, 'adjustment', $3, $4, $5, $6, 'Stock inicial registrado')
      `, [
        insRes.rows[0].id,
        studioId,
        Number(quantity),
        Number(costPrice) || 0,
        (Number(quantity) * Number(costPrice || 0)),
        request.user.id
      ]);
    }

    const newItem = insRes.rows[0];
    return response.status(201).json({ ok: true, id: newItem.id, item: newItem, ...newItem });
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.delete('/api/inventory/items/:id', requireAuth, async (request, response) => {
  const pool = getPool();
  if (!pool) return response.status(503).json({ error: 'Database not configured' });
  try {
    const studioRes = await pool.query('SELECT account_type FROM studios WHERE id = $1', [request.studioId]);
    const isStudioAccount = (studioRes.rows[0]?.account_type === 'studio');
    const isOwnerOrAdmin = (!isStudioAccount || request.user.role === 'owner' || request.user.role === 'admin' || request.isSuperAdmin);

    const itemCheck = await pool.query('SELECT * FROM inventory_items WHERE id = $1 AND studio_id = $2', [request.params.id, request.studioId]);
    if (!itemCheck.rowCount) return response.status(404).json({ error: 'Insumo no encontrado' });
    const item = itemCheck.rows[0];

    if (item.owner_user_id === null && isStudioAccount && !isOwnerOrAdmin) {
      return response.status(403).json({ error: 'Solo los administradores del estudio pueden eliminar insumos del estudio' });
    }
    if (item.owner_user_id !== null && item.owner_user_id !== request.user.id && !request.isSuperAdmin) {
      if (isStudioAccount || !isOwnerOrAdmin) {
        return response.status(403).json({ error: 'No tienes permiso para eliminar este insumo personal' });
      }
    }

    const deleted = await pool.query(`
      UPDATE inventory_items SET is_active = FALSE, updated_at = NOW() 
      WHERE id = $1 AND studio_id = $2 RETURNING id
    `, [request.params.id, request.studioId]);

    return response.json({ ok: true, id: Number(request.params.id) });
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.get('/api/inventory/movements', requireAuth, async (request, response) => {
  const pool = getPool();
  if (!pool) return response.status(503).json({ error: 'Database not configured' });
  const studioId = request.studioId;
  const userId = request.user.id;
  const isStudioAccount = (request.accountType === 'studio');
  const userRole = request.user.role;
  const isOwnerOrAdmin = (!isStudioAccount || userRole === 'owner' || userRole === 'admin' || request.isSuperAdmin);

  try {
    let query = `
      SELECT 
        m.*,
        i.name AS item_name,
        i.category AS item_category,
        i.unit AS item_unit,
        u_from.full_name AS from_user_name,
        u_to.full_name AS to_user_name,
        a.title AS appointment_title
      FROM inventory_movements m
      JOIN inventory_items i ON i.id = m.item_id
      LEFT JOIN users u_from ON u_from.id = m.from_user_id
      LEFT JOIN users u_to ON u_to.id = m.to_user_id
      LEFT JOIN appointments a ON a.id = m.appointment_id
      WHERE m.studio_id = $1
    `;
    const params = [studioId];

    if (isStudioAccount && !isOwnerOrAdmin) {
      query += ` AND (m.from_user_id = $2 OR m.to_user_id = $2)`;
      params.push(userId);
    }

    query += ` ORDER BY m.created_at DESC LIMIT 100`;

    const res = await pool.query(query, params);
    return response.json({ movements: res.rows });
  } catch (error) {
    return response.status(500).json({ error: error.message });
  }
});

router.post('/api/inventory/movements', requireAuth, async (request, response) => {
  const pool = getPool();
  if (!pool) return response.status(503).json({ error: 'Database not configured' });
  const {
    itemId,
    movementType,
    quantity,
    unitPrice = 0,
    totalAmount = 0,
    toUserId = null,
    appointmentId = null,
    receiptImageUrl = '',
    notes = '',
    createFinancialRecord = false
  } = request.body;

  const validTypes = ['purchase', 'consumption', 'sale_external', 'transfer_internal', 'sale_internal', 'adjustment', 'request'];
  if (!validTypes.includes(movementType)) {
    return response.status(400).json({ error: 'Tipo de movimiento inválido' });
  }

  const qty = Number(quantity);
  if (!qty || qty <= 0) {
    return response.status(400).json({ error: 'La cantidad debe ser mayor a 0' });
  }

  const studioId = request.studioId;
  const currentUserId = request.user.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Fetch source item
    const itemRes = await client.query('SELECT * FROM inventory_items WHERE id = $1 AND studio_id = $2 FOR UPDATE', [itemId, studioId]);
    if (!itemRes.rowCount) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'Insumo no encontrado' });
    }
    const sourceItem = itemRes.rows[0];

    // Check studio account type and role permissions
    const studioRes = await client.query('SELECT account_type FROM studios WHERE id = $1', [studioId]);
    const isStudioAccount = (studioRes.rows[0]?.account_type === 'studio');
    const userRole = request.user.role;
    const isOwnerOrAdmin = (!isStudioAccount || userRole === 'owner' || userRole === 'admin' || request.isSuperAdmin);
    const isGuest = (userRole === 'nomad' || userRole === 'guest');

    if (sourceItem.owner_user_id === null && isStudioAccount) {
      if (movementType === 'consumption') {
        if (isGuest && !request.isSuperAdmin) {
          await client.query('ROLLBACK');
          return response.status(403).json({ error: 'Los artistas guest deben solicitar insumos al estudio antes de consumirlos' });
        }
      } else if (movementType === 'request') {
        // Allowed for guests & residents
      } else {
        if (!isOwnerOrAdmin) {
          await client.query('ROLLBACK');
          return response.status(403).json({ error: 'Solo los administradores del estudio pueden realizar este movimiento sobre insumos del estudio' });
        }
      }
    } else if (sourceItem.owner_user_id !== null) {
      if (sourceItem.owner_user_id !== currentUserId && !request.isSuperAdmin) {
        await client.query('ROLLBACK');
        return response.status(403).json({ error: 'No tienes permiso para registrar movimientos sobre este insumo personal' });
      }
    }

    // If movement is a supply request
    if (movementType === 'request') {
      const movRes = await client.query(`
        INSERT INTO inventory_movements (
          item_id, studio_id, movement_type, quantity, unit_price, total_amount,
          from_user_id, to_user_id, appointment_id, transaction_id, receipt_image_url, notes
        ) VALUES ($1, $2, 'request', $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *
      `, [
        itemId,
        studioId,
        qty,
        Number(sourceItem.cost_price || 0),
        0,
        currentUserId,
        null,
        appointmentId ? Number(appointmentId) : null,
        null,
        receiptImageUrl || '',
        notes || 'Solicitud de insumo por artista'
      ]);

      await client.query('COMMIT');
      return response.status(201).json({
        ok: true,
        movement: movRes.rows[0],
        updatedItem: sourceItem,
        isRequest: true
      });
    }

    let newSourceQty = Number(sourceItem.quantity);
    let calculatedTotal = Number(totalAmount) || (qty * (Number(unitPrice) || Number(sourceItem.cost_price || 0)));
    let transactionId = null;

    if (movementType === 'purchase') {
      newSourceQty += qty;
      if (createFinancialRecord && calculatedTotal > 0) {
        const transRes = await client.query(`
          INSERT INTO transactions (studio_id, kind, description, amount, occurred_on, artist_id)
          VALUES ($1, 'expense', $2, $3, NOW()::date, $4) RETURNING id
        `, [studioId, `Compra de insumo: ${sourceItem.name} (${qty} ${sourceItem.unit})`, calculatedTotal, currentUserId]);
        transactionId = transRes.rows[0].id;
      }
    } else if (movementType === 'consumption') {
      if (newSourceQty < qty) {
        await client.query('ROLLBACK');
        return response.status(400).json({ error: `Stock insuficiente. Disponible: ${newSourceQty} ${sourceItem.unit}` });
      }
      newSourceQty -= qty;
    } else if (movementType === 'sale_external') {
      if (newSourceQty < qty) {
        await client.query('ROLLBACK');
        return response.status(400).json({ error: `Stock insuficiente para venta. Disponible: ${newSourceQty} ${sourceItem.unit}` });
      }
      newSourceQty -= qty;
      calculatedTotal = Number(totalAmount) || (qty * (Number(unitPrice) || Number(sourceItem.sale_price || 0)));
      if (createFinancialRecord && calculatedTotal > 0) {
        const transRes = await client.query(`
          INSERT INTO transactions (studio_id, kind, description, amount, occurred_on, artist_id)
          VALUES ($1, 'income', $2, $3, NOW()::date, $4) RETURNING id
        `, [studioId, `Venta de insumo a cliente: ${sourceItem.name} (${qty} ${sourceItem.unit})`, calculatedTotal, currentUserId]);
        transactionId = transRes.rows[0].id;
      }
    } else if (movementType === 'transfer_internal' || movementType === 'sale_internal') {
      if (!toUserId) {
        await client.query('ROLLBACK');
        return response.status(400).json({ error: 'Debes seleccionar el artista receptor' });
      }
      if (newSourceQty < qty) {
        await client.query('ROLLBACK');
        return response.status(400).json({ error: `Stock insuficiente para transferir. Disponible: ${newSourceQty} ${sourceItem.unit}` });
      }
      newSourceQty -= qty;

      // Transfer/Sale to target user's personal inventory
      const targetItemRes = await client.query(`
        SELECT * FROM inventory_items 
        WHERE studio_id = $1 AND owner_user_id = $2 AND name = $3 AND is_active = TRUE
      `, [studioId, toUserId, sourceItem.name]);

      if (targetItemRes.rowCount) {
        await client.query(`
          UPDATE inventory_items SET quantity = quantity + $1, updated_at = NOW() WHERE id = $2
        `, [qty, targetItemRes.rows[0].id]);
      } else {
        await client.query(`
          INSERT INTO inventory_items (
            studio_id, owner_user_id, name, category, unit, quantity, min_stock_alert, cost_price, sale_price, sku, image_url
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        `, [
          studioId,
          toUserId,
          sourceItem.name,
          sourceItem.category,
          sourceItem.unit,
          qty,
          sourceItem.min_stock_alert,
          Number(unitPrice) || Number(sourceItem.cost_price),
          sourceItem.sale_price,
          sourceItem.sku,
          sourceItem.image_url || ''
        ]);
      }

      if (movementType === 'sale_internal' && createFinancialRecord && calculatedTotal > 0) {
        const transRes = await client.query(`
          INSERT INTO transactions (studio_id, kind, description, amount, occurred_on, artist_id)
          VALUES ($1, 'income', $2, $3, NOW()::date, $4) RETURNING id
        `, [studioId, `Venta interna de insumo: ${sourceItem.name} (${qty} ${sourceItem.unit})`, calculatedTotal, currentUserId]);
        transactionId = transRes.rows[0].id;
      }
    } else if (movementType === 'adjustment') {
      newSourceQty = Math.max(0, qty);
    }

    // 2. Update source item stock
    await client.query('UPDATE inventory_items SET quantity = $1, updated_at = NOW() WHERE id = $2', [newSourceQty, itemId]);

    // 3. Record movement
    const movRes = await client.query(`
      INSERT INTO inventory_movements (
        item_id, studio_id, movement_type, quantity, unit_price, total_amount,
        from_user_id, to_user_id, appointment_id, transaction_id, receipt_image_url, notes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *
    `, [
      itemId,
      studioId,
      movementType,
      qty,
      Number(unitPrice) || 0,
      calculatedTotal,
      currentUserId,
      toUserId ? Number(toUserId) : null,
      appointmentId ? Number(appointmentId) : null,
      transactionId,
      receiptImageUrl || '',
      notes || ''
    ]);

    await client.query('COMMIT');
    return response.status(201).json({
      ok: true,
      movement: movRes.rows[0],
      updatedItem: { ...sourceItem, quantity: newSourceQty }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return response.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// CSV Import Endpoint
router.post('/api/inventory/import-csv', requireAuth, async (request, response) => {
  const pool = getPool();
  if (!pool) return response.status(503).json({ error: 'Database not configured' });
  const { items = [], isPersonal = false } = request.body;

  if (!Array.isArray(items) || items.length === 0) {
    return response.status(400).json({ error: 'No se enviaron productos para importar' });
  }

  const studioId = request.studioId;
  const studioRes = await pool.query('SELECT account_type FROM studios WHERE id = $1', [studioId]);
  const isStudioAccount = (studioRes.rows[0]?.account_type === 'studio');
  const userRole = request.user.role;
  const isOwnerOrAdmin = (!isStudioAccount || userRole === 'owner' || userRole === 'admin' || request.isSuperAdmin);

  if (!isPersonal && isStudioAccount && !isOwnerOrAdmin) {
    return response.status(403).json({ error: 'Solo los administradores del estudio pueden importar insumos al catálogo del estudio' });
  }

  const ownerUserId = (!isStudioAccount || isPersonal) ? request.user.id : null;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const validCategories = ['needles', 'inks', 'hygiene', 'aftercare', 'equipment', 'merch', 'other'];
    const validUnits = ['units', 'boxes', 'bottles', 'packs', 'ml', 'rolls'];
    const unitAliases = {
      unit: 'units', units: 'units', u: 'units', unidad: 'units', unidades: 'units',
      box: 'boxes', boxes: 'boxes', caja: 'boxes', cajas: 'boxes',
      bottle: 'bottles', bottles: 'bottles', frasco: 'bottles', frascos: 'bottles',
      pack: 'packs', packs: 'packs', paquete: 'packs', paquetes: 'packs',
      roll: 'rolls', rolls: 'rolls', rollo: 'rolls', rollos: 'rolls',
      ml: 'ml', mililitro: 'ml', mililitros: 'ml'
    };
    let importedCount = 0;

    for (const item of items) {
      const name = (item.name || item.nombre || '').trim();
      if (!name) continue;

      let category = (item.category || item.categoria || 'other').toLowerCase().trim();
      if (!validCategories.includes(category)) category = 'other';

      const rawUnit = (item.unit || item.unidad || 'units').toLowerCase().trim();
      const unit = unitAliases[rawUnit] || (validUnits.includes(rawUnit) ? rawUnit : 'units');

      const quantity = Math.max(0, Number(item.quantity ?? item.stock ?? item.cantidad) || 0);
      const minStockAlert = Math.max(0, Number(item.minStockAlert ?? item.min_stock_alert ?? item.min_stock ?? item.stock_minimo) || 5);
      const costPrice = Math.max(0, Number(item.costPrice ?? item.cost_price ?? item.costo) || 0);
      const salePrice = Math.max(0, Number(item.salePrice ?? item.sale_price ?? item.precio) || 0);
      const sku = (item.sku ?? item.codigo ?? '').trim();
      const imageUrl = (item.imageUrl ?? item.image_url ?? item.imagen ?? item.foto ?? '').trim();

      const insRes = await client.query(`
        INSERT INTO inventory_items (
          studio_id, owner_user_id, name, category, unit, quantity, min_stock_alert, cost_price, sale_price, sku, image_url
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id
      `, [studioId, ownerUserId, name, category, unit, quantity, minStockAlert, costPrice, salePrice, sku, imageUrl]);

      if (quantity > 0) {
        await client.query(`
          INSERT INTO inventory_movements (
            item_id, studio_id, movement_type, quantity, unit_price, total_amount, from_user_id, notes
          ) VALUES ($1, $2, 'adjustment', $3, $4, $5, $6, 'Carga masiva vía importación CSV')
        `, [
          insRes.rows[0].id,
          studioId,
          quantity,
          costPrice,
          quantity * costPrice,
          request.user.id
        ]);
      }
      importedCount++;
    }

    await client.query('COMMIT');
    return response.json({ ok: true, importedCount });
  } catch (err) {
    await client.query('ROLLBACK');
    return response.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

  return router;
}
