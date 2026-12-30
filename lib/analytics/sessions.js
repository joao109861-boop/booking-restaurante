import { randomUUID } from 'node:crypto';
import { formatDateInTz } from './filters.js';
import { recordOperationalEvent } from './events.js';
import { invalidateRestaurantCache } from './cache.js';

function convertQuantityUnit(qty, fromUnit, toUnit) {
  if (!fromUnit || !toUnit || fromUnit === toUnit) return qty;
  if (fromUnit === 'g' && toUnit === 'kg') return qty / 1000;
  if (fromUnit === 'kg' && toUnit === 'g') return qty * 1000;
  if (fromUnit === 'ml' && toUnit === 'l') return qty / 1000;
  if (fromUnit === 'l' && toUnit === 'ml') return qty * 1000;
  if (fromUnit === 'un' && toUnit === 'dz') return qty / 12;
  if (fromUnit === 'dz' && toUnit === 'un') return qty * 12;
  return null;
}

/**
 * Calcula custo unitário atual de um produto pela ficha técnica (recipe_items + ingredients),
 * com fallback para manual_unit_cost. Nunca inventa custo quando indisponível.
 */
export async function computeProductUnitCost(db, restaurantId, productId) {
  const product = await db.prepare(
    'SELECT id, manual_unit_cost, cost_source FROM products WHERE id=? AND restaurant_id=?'
  ).get(productId, restaurantId);
  if (!product) return { unit_cost: null, source: 'unavailable', recipe_snapshot: null };

  const recipeRows = await db.prepare(`
    SELECT ri.ingredient_id, ri.quantity, ri.kind,
           i.name AS ingredient_name, i.unit AS recipe_unit,
           i.purchase_price_pyg, i.content_quantity, i.content_unit
    FROM recipe_items ri
    JOIN ingredients i ON i.id = ri.ingredient_id
    WHERE ri.restaurant_id = ? AND ri.product_id = ? AND ri.kind = 'fixed'
  `).all(restaurantId, productId);

  if (recipeRows.length > 0) {
    let totalCost = 0;
    let complete = true;
    const breakdown = [];

    for (const row of recipeRows) {
      const price = Number(row.purchase_price_pyg);
      const contentQty = Number(row.content_quantity);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(contentQty) || contentQty <= 0) {
        complete = false;
        break;
      }
      const converted = convertQuantityUnit(Number(row.quantity || 0), row.recipe_unit, row.content_unit || row.recipe_unit);
      if (converted === null) {
        complete = false;
        break;
      }
      const itemCost = (converted / contentQty) * price;
      totalCost += itemCost;
      breakdown.push({
        ingredient_id: row.ingredient_id,
        ingredient_name: row.ingredient_name,
        quantity: row.quantity,
        unit: row.recipe_unit,
        cost: Math.round(itemCost * 100) / 100
      });
    }

    if (complete) {
      return {
        unit_cost: Math.round(totalCost * 100) / 100,
        source: 'recipe',
        recipe_snapshot: breakdown
      };
    }
  }

  if (product.manual_unit_cost !== null && product.manual_unit_cost !== undefined && Number.isFinite(Number(product.manual_unit_cost))) {
    return {
      unit_cost: Math.round(Number(product.manual_unit_cost) * 100) / 100,
      source: 'manual',
      recipe_snapshot: null
    };
  }

  return { unit_cost: null, source: 'unavailable', recipe_snapshot: null };
}

export async function recordProductPriceHistory(db, restaurantId, productId, price, currencyCode = 'PYG', changedBy = null) {
  const current = await db.prepare(`
    SELECT id, price FROM product_price_history
    WHERE restaurant_id=? AND product_id=? AND effective_to IS NULL
    ORDER BY effective_from DESC LIMIT 1
  `).get(restaurantId, productId);

  if (current && Number(current.price) === Number(price)) return;

  const nowIso = new Date().toISOString();
  if (current) {
    await db.prepare('UPDATE product_price_history SET effective_to=? WHERE id=?').run(nowIso, current.id);
  }
  await db.prepare(`
    INSERT INTO product_price_history (id, restaurant_id, product_id, price, currency_code, effective_from, changed_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), restaurantId, productId, Number(price), currencyCode, nowIso, changedBy);

  if (current) {
    await recordOperationalEvent(db, {
      event_type: 'product_price_changed',
      restaurant_id: restaurantId,
      product_id: productId,
      occurred_at: nowIso,
      metadata: { old_price: Number(current.price), new_price: Number(price), changed_by: changedBy }
    });
  }
}

export async function recordProductCostHistory(db, restaurantId, productId, unitCost, costSource = 'recipe', recipeSnapshot = null, changedBy = null) {
  if (unitCost === null || unitCost === undefined) return;
  const current = await db.prepare(`
    SELECT id, unit_cost, cost_source FROM product_cost_history
    WHERE restaurant_id=? AND product_id=? AND effective_to IS NULL
    ORDER BY effective_from DESC LIMIT 1
  `).get(restaurantId, productId);

  if (current && Number(current.unit_cost) === Number(unitCost) && current.cost_source === costSource) return;

  const nowIso = new Date().toISOString();
  if (current) {
    await db.prepare('UPDATE product_cost_history SET effective_to=? WHERE id=?').run(nowIso, current.id);
  }
  await db.prepare(`
    INSERT INTO product_cost_history (id, restaurant_id, product_id, unit_cost, cost_source, recipe_snapshot_json, effective_from, changed_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(),
    restaurantId,
    productId,
    Number(unitCost),
    costSource,
    recipeSnapshot ? JSON.stringify(recipeSnapshot) : null,
    nowIso,
    changedBy
  );

  if (current) {
    await recordOperationalEvent(db, {
      event_type: 'product_cost_changed',
      restaurant_id: restaurantId,
      product_id: productId,
      occurred_at: nowIso,
      metadata: { old_cost: Number(current.unit_cost), new_cost: Number(unitCost), cost_source: costSource, changed_by: changedBy }
    });
  }
}

export async function ensureWaiterRecord(db, restaurantId, waiterName) {
  const cleanName = String(waiterName || '').trim();
  if (!cleanName || !restaurantId) return null;

  let waiter = await db.prepare(
    'SELECT * FROM waiters WHERE restaurant_id=? AND lower(name)=lower(?)'
  ).get(restaurantId, cleanName);

  if (!waiter) {
    const id = randomUUID();
    await db.prepare(`
      INSERT INTO waiters (id, restaurant_id, name, active)
      VALUES (?, ?, ?, 1)
    `).run(id, restaurantId, cleanName);
    waiter = await db.prepare('SELECT * FROM waiters WHERE id=?').get(id);
  }
  return waiter;
}

export async function resolveOperationalDate(db, restaurantId, timestampIso) {
  const openSession = await db.prepare(`
    SELECT operational_date FROM restaurant_operating_sessions
    WHERE restaurant_id=? AND status='open'
    ORDER BY actual_open_at DESC LIMIT 1
  `).get(restaurantId);
  if (openSession?.operational_date) return openSession.operational_date;

  const rest = await db.prepare('SELECT timezone FROM restaurants WHERE id=?').get(restaurantId);
  const tz = rest?.timezone || 'America/Asuncion';
  const dt = timestampIso ? new Date(timestampIso.includes('T') ? timestampIso : `${timestampIso.replace(' ', 'T')}Z`) : new Date();
  return formatDateInTz(Number.isNaN(dt.getTime()) ? new Date() : dt, tz);
}

async function sessionHasUnpaidOrders(db, sessionId) {
  try {
    const row = await db.prepare(
      "SELECT 1 AS x FROM table_orders WHERE table_session_id=? AND paid_at IS NULL AND status <> 'cancelled' LIMIT 1"
    ).get(sessionId);
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * Garante uma sessão de atendimento ativa para a mesa, resolvendo meta configurável.
 * Só reaproveita sessões abertas do MESMO atendimento (mesma reserva); sessões de outro
 * atendimento são encerradas automaticamente.
 */
export async function ensureActiveTableSession(db, {
  restaurantId,
  tableId,
  reservationId = null,
  waiterName = null,
  waiterId = null,
  guestCount = null,
  channel = 'dine_in',
  arrivedAt = null
}) {
  const table = await db.prepare('SELECT * FROM restaurant_tables WHERE id=? AND restaurant_id=?').get(tableId, restaurantId);

  // Sessões 'paid' já foram quitadas: nunca devem ser reaproveitadas por um novo atendimento.
  // (applyTablePaymentToSnapshots pode sobrescrever 'closed' -> 'paid' em paralelo ao checkout.)
  await db.prepare(`
    UPDATE table_sessions
    SET status='closed', departed_at=COALESCE(departed_at, paid_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP
    WHERE restaurant_id=? AND table_id=? AND status='paid'
  `).run(restaurantId, tableId);

  const openSessions = await db.prepare(`
    SELECT * FROM table_sessions
    WHERE restaurant_id=? AND table_id=? AND status IN ('open','bill_requested')
    ORDER BY occupied_at DESC
  `).all(restaurantId, tableId);

  const currentTableReservationId = table?.current_reservation_id || null;
  const effectiveReservationId = reservationId || currentTableReservationId || null;

  let session = null;
  const staleIds = [];
  for (const s of openSessions) {
    const sameContext = s.reservation_id
      ? s.reservation_id === effectiveReservationId
      : !effectiveReservationId || !(await sessionHasUnpaidOrders(db, s.id));
    if (!session && sameContext) {
      session = s;
    } else {
      staleIds.push(s.id);
    }
  }

  // Sessões abertas de outro atendimento (outra reserva / visita sem checkout) são encerradas
  // para não vazarem pedidos na conta do novo cliente.
  for (const staleId of staleIds) {
    await db.prepare(`
      UPDATE table_sessions
      SET status='closed', departed_at=COALESCE(departed_at, CURRENT_TIMESTAMP),
          notes=TRIM(COALESCE(notes,'') || ' [auto-closed: stale session reused by another reservation]'),
          updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(staleId);
  }

  if (session) {
    if (!session.reservation_id && effectiveReservationId) {
      await db.prepare("UPDATE table_sessions SET reservation_id=?, channel='reservation', updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .run(effectiveReservationId, session.id);
      session = await db.prepare('SELECT * FROM table_sessions WHERE id=?').get(session.id);
    }
    return session;
  }

  reservationId = effectiveReservationId;
  if (reservationId) channel = 'reservation';
  const resolvedWaiterName = waiterName || table?.assigned_waiter_name || null;
  let resolvedWaiterId = waiterId;
  if (!resolvedWaiterId && resolvedWaiterName) {
    const w = await ensureWaiterRecord(db, restaurantId, resolvedWaiterName);
    resolvedWaiterId = w?.id || null;
  }

  let resolvedGuests = Number(guestCount || 0);
  if (resolvedGuests <= 0 && reservationId) {
    const resRow = await db.prepare('SELECT adults_count, children_count, babies_count FROM reservations WHERE id=?').get(reservationId);
    if (resRow) {
      resolvedGuests = Number(resRow.adults_count || 1) + Number(resRow.children_count || 0) + Number(resRow.babies_count || 0);
    }
  }
  if (resolvedGuests <= 0) {
    resolvedGuests = Number(table?.capacity_min || 2);
  }

  const targetAmount = await computeTableTargetAmount(db, restaurantId, table, resolvedGuests);
  const nowIso = new Date().toISOString();
  const id = randomUUID();

  await db.prepare(`
    INSERT INTO table_sessions (
      id, restaurant_id, table_id, reservation_id, waiter_id, waiter_name,
      channel, guest_count, arrived_at, occupied_at, status, target_amount
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
  `).run(
    id,
    restaurantId,
    tableId,
    reservationId,
    resolvedWaiterId,
    resolvedWaiterName,
    channel,
    resolvedGuests,
    arrivedAt || nowIso,
    nowIso,
    targetAmount
  );

  session = await db.prepare('SELECT * FROM table_sessions WHERE id=?').get(id);
  return session;
}

export async function computeTableTargetAmount(db, restaurantId, table, guestCount) {
  if (!table) return null;
  const rules = await db.prepare(
    'SELECT * FROM table_goals WHERE restaurant_id=? AND active=1'
  ).all(restaurantId);
  if (!rules.length) return null;

  // Prioridade: table -> area -> per_guest -> default
  const byTable = rules.find(r => r.scope_type === 'table' && r.table_id === table.id);
  if (byTable) {
    return byTable.target_amount ?? (byTable.target_per_guest ? byTable.target_per_guest * guestCount : null);
  }
  const byArea = rules.find(r => r.scope_type === 'area' && r.area_id === table.area_id);
  if (byArea) {
    return byArea.target_amount ?? (byArea.target_per_guest ? byArea.target_per_guest * guestCount : null);
  }
  const perGuest = rules.find(r => r.scope_type === 'per_guest' && r.target_per_guest > 0);
  if (perGuest) {
    return Number(perGuest.target_per_guest) * Math.max(1, guestCount);
  }
  const def = rules.find(r => r.scope_type === 'default');
  if (def) {
    return def.target_amount ?? (def.target_per_guest ? def.target_per_guest * guestCount : null);
  }
  return null;
}

export async function transferTableSession(db, { restaurantId, fromTableId, toTableId, reason = null }) {
  const active = await db.prepare(`
    SELECT * FROM table_sessions
    WHERE restaurant_id=? AND table_id=? AND status IN ('open','bill_requested')
    ORDER BY occupied_at DESC LIMIT 1
  `).get(restaurantId, fromTableId);

  if (!active) return null;
  const nowIso = new Date().toISOString();

  await db.prepare(`
    UPDATE table_sessions
    SET table_id=?, transferred_from_table_id=?, notes=COALESCE(notes || ' | ', '') || ?, updated_at=CURRENT_TIMESTAMP
    WHERE id=?
  `).run(toTableId, fromTableId, reason || `Transferida de mesa ${fromTableId}`, active.id);

  await db.prepare('UPDATE table_orders SET table_id=? WHERE table_session_id=?').run(toTableId, active.id);
  await db.prepare('UPDATE sales_financial_snapshots SET table_id=? WHERE table_session_id=?').run(toTableId, active.id);

  await recordOperationalEvent(db, {
    event_type: 'table_transferred',
    restaurant_id: restaurantId,
    table_id: toTableId,
    table_session_id: active.id,
    waiter_id: active.waiter_id,
    occurred_at: nowIso,
    metadata: { from_table_id: fromTableId, to_table_id: toTableId, reason }
  });

  invalidateRestaurantCache(restaurantId);
  return await db.prepare('SELECT * FROM table_sessions WHERE id=?').get(active.id);
}

export async function mergeTableSessions(db, { restaurantId, sourceTableId, targetTableId }) {
  const source = await db.prepare(`
    SELECT * FROM table_sessions
    WHERE restaurant_id=? AND table_id=? AND status IN ('open','bill_requested')
    ORDER BY occupied_at DESC LIMIT 1
  `).get(restaurantId, sourceTableId);

  const target = await ensureActiveTableSession(db, {
    restaurantId,
    tableId: targetTableId
  });

  if (!source || source.id === target.id) return target;

  const nowIso = new Date().toISOString();
  const totalGuests = Number(target.guest_count || 0) + Number(source.guest_count || 0);

  await db.prepare(`
    UPDATE table_sessions
    SET status='merged', merged_into_session_id=?, departed_at=?, updated_at=CURRENT_TIMESTAMP
    WHERE id=?
  `).run(target.id, nowIso, source.id);

  await db.prepare(`
    UPDATE table_sessions
    SET guest_count=?, target_amount=COALESCE(target_amount,0) + COALESCE(?,0), updated_at=CURRENT_TIMESTAMP
    WHERE id=?
  `).run(totalGuests, source.target_amount, target.id);

  // Move pedidos e snapshots sem duplicar receita
  await db.prepare('UPDATE table_orders SET table_session_id=?, table_id=? WHERE table_session_id=?').run(target.id, targetTableId, source.id);
  await db.prepare('UPDATE sales_financial_snapshots SET table_session_id=?, table_id=? WHERE table_session_id=?').run(target.id, targetTableId, source.id);
  await db.prepare('UPDATE waiter_sales_attributions SET table_session_id=? WHERE table_session_id=?').run(target.id, source.id);

  await recordOperationalEvent(db, {
    event_type: 'table_merged',
    restaurant_id: restaurantId,
    table_id: targetTableId,
    table_session_id: target.id,
    occurred_at: nowIso,
    metadata: { source_table_id: sourceTableId, source_session_id: source.id, target_session_id: target.id }
  });

  invalidateRestaurantCache(restaurantId);
  return await db.prepare('SELECT * FROM table_sessions WHERE id=?').get(target.id);
}

/**
 * Congela snapshot financeiro imutável de um pedido (e atribui aos garçons sem duplicar receita).
 */
export async function syncOrderFinancialSnapshot(db, orderId) {
  const order = await db.prepare('SELECT * FROM table_orders WHERE id=?').get(orderId);
  if (!order) return null;

  const [rest, items, existing] = await Promise.all([
    db.prepare('SELECT currency_code, timezone FROM restaurants WHERE id=?').get(order.restaurant_id),
    db.prepare('SELECT * FROM table_order_items WHERE order_id=?').all(orderId),
    db.prepare('SELECT * FROM sales_financial_snapshots WHERE order_id=?').get(orderId)
  ]);
  const currency = rest?.currency_code || 'PYG';

  // Busca custos em lote apenas para itens sem unit_cost_snapshot congelado
  const uncostedProductIds = [...new Set(
    items
      .filter(it => it.unit_cost_snapshot === null || it.unit_cost_snapshot === undefined)
      .map(it => it.product_id)
      .filter(Boolean)
  )];
  const productCostMap = new Map();
  const recipeRowsByProd = new Map();
  if (uncostedProductIds.length > 0) {
    const ph = uncostedProductIds.map(() => '?').join(',');
    const [prodRows, recipeRows] = await Promise.all([
      db.prepare(`SELECT id, manual_unit_cost, cost_source FROM products WHERE restaurant_id=? AND id IN (${ph})`).all(order.restaurant_id, ...uncostedProductIds),
      db.prepare(`
        SELECT ri.product_id, ri.ingredient_id, ri.quantity, ri.kind,
               i.name AS ingredient_name, i.unit AS recipe_unit,
               i.purchase_price_pyg, i.content_quantity, i.content_unit
        FROM recipe_items ri
        JOIN ingredients i ON i.id = ri.ingredient_id
        WHERE ri.restaurant_id = ? AND ri.product_id IN (${ph}) AND ri.kind = 'fixed'
      `).all(order.restaurant_id, ...uncostedProductIds)
    ]);
    for (const pr of prodRows) productCostMap.set(pr.id, pr);
    for (const rr of recipeRows) {
      if (!recipeRowsByProd.has(rr.product_id)) recipeRowsByProd.set(rr.product_id, []);
      recipeRowsByProd.get(rr.product_id).push(rr);
    }
  }

  let grossAmount = 0;
  let itemDiscounts = 0;
  let cancelledAmount = 0;
  let cmvSum = 0;
  let hasRecipeCmv = false;
  let hasManualCmv = false;
  let hasUnavailableCmv = false;
  const itemCostUpdates = [];

  for (const it of items) {
    const qty = Number(it.quantity || 1);
    const price = Number(it.unit_price || 0);
    const lineGross = qty * price;

    // Congela custo no item se ainda não congelado (calculado em memória a partir das queries em lote)
    let unitCost = it.unit_cost_snapshot;
    let costSource = it.cost_source_snapshot;
    if (unitCost === null || unitCost === undefined) {
      const prod = productCostMap.get(it.product_id);
      if (!prod) {
        unitCost = null;
        costSource = 'unavailable';
      } else {
        const rRows = recipeRowsByProd.get(it.product_id) || [];
        let resolvedFromRecipe = false;
        if (rRows.length > 0) {
          let totalCost = 0;
          let complete = true;
          for (const row of rRows) {
            const p = Number(row.purchase_price_pyg);
            const contentQty = Number(row.content_quantity);
            if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(contentQty) || contentQty <= 0) {
              complete = false;
              break;
            }
            const converted = convertQuantityUnit(Number(row.quantity || 0), row.recipe_unit, row.content_unit || row.recipe_unit);
            if (converted === null) {
              complete = false;
              break;
            }
            totalCost += (converted / contentQty) * p;
          }
          if (complete) {
            unitCost = Math.round(totalCost * 100) / 100;
            costSource = 'recipe';
            resolvedFromRecipe = true;
          }
        }
        if (!resolvedFromRecipe) {
          if (prod.manual_unit_cost !== null && prod.manual_unit_cost !== undefined && Number.isFinite(Number(prod.manual_unit_cost))) {
            unitCost = Math.round(Number(prod.manual_unit_cost) * 100) / 100;
            costSource = 'manual';
          } else {
            unitCost = null;
            costSource = 'unavailable';
          }
        }
      }
      itemCostUpdates.push({
        sql: 'UPDATE table_order_items SET unit_cost_snapshot=?, cost_source_snapshot=? WHERE id=?',
        args: [unitCost, costSource, it.id]
      });
    }

    if (order.status === 'cancelled' || it.cancelled_at) {
      cancelledAmount += lineGross;
      continue;
    }

    grossAmount += lineGross;
    itemDiscounts += Number(it.discount_amount || 0);

    if (unitCost !== null && unitCost !== undefined && Number.isFinite(Number(unitCost))) {
      cmvSum += Number(unitCost) * qty;
      if (costSource === 'recipe') hasRecipeCmv = true;
      else if (costSource === 'manual') hasManualCmv = true;
    } else {
      hasUnavailableCmv = true;
    }
  }

  if (itemCostUpdates.length > 0) {
    if (typeof db.batch === 'function') {
      await db.batch(itemCostUpdates);
    } else {
      for (const st of itemCostUpdates) {
        await db.prepare(st.sql).run(...st.args);
      }
    }
  }

  const orderDiscount = Number(order.discount_amount || 0) + itemDiscounts;
  const netAmount = Math.max(0, grossAmount - orderDiscount);
  const cmvSource = hasUnavailableCmv
    ? (hasRecipeCmv || hasManualCmv ? 'mixed' : 'unavailable')
    : (hasRecipeCmv && hasManualCmv ? 'mixed' : (hasRecipeCmv ? 'recipe' : (hasManualCmv ? 'manual' : 'unavailable')));
  const finalCmv = (hasRecipeCmv || hasManualCmv) && !hasUnavailableCmv ? Math.round(cmvSum * 100) / 100 : null;

  const opDate = existing?.operational_date || await resolveOperationalDate(db, order.restaurant_id, order.created_at);
  const recognizedAt = existing?.recognized_at || order.created_at || new Date().toISOString();

  // Preserva pagamentos já registrados na sessão/pedido
  const receivedAmount = Number(existing?.received_amount || 0);
  const refundedAmount = Number(existing?.refunded_amount || 0);
  const receivableAmount = order.status === 'cancelled' ? 0 : Math.max(0, netAmount - receivedAmount);
  const snapshotStatus = order.status === 'cancelled'
    ? 'cancelled'
    : (refundedAmount >= netAmount && netAmount > 0 ? 'refunded' : (receivedAmount >= netAmount && netAmount > 0 ? 'paid' : (receivedAmount > 0 ? 'partially_paid' : 'open')));

  let waiterId = order.waiter_id || null;
  if (!waiterId && order.table_session_id) {
    const sess = await db.prepare('SELECT waiter_id FROM table_sessions WHERE id=?').get(order.table_session_id);
    waiterId = sess?.waiter_id || null;
  }

  const snapshotId = existing?.id || randomUUID();
  if (!existing) {
    await db.prepare(`
      INSERT INTO sales_financial_snapshots (
        id, restaurant_id, order_id, table_session_id, table_id, reservation_id, waiter_id,
        channel, operational_date, recognized_at, currency_code, gross_amount, discount_amount,
        cancelled_amount, refunded_amount, net_amount, tip_amount, service_fee_amount, tax_amount,
        payment_fee_amount, cmv_amount, cmv_source, received_amount, receivable_amount, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?)
    `).run(
      snapshotId,
      order.restaurant_id,
      orderId,
      order.table_session_id || null,
      order.table_id || null,
      order.reservation_id || null,
      waiterId,
      order.channel || (order.reservation_id ? 'reservation' : 'dine_in'),
      opDate,
      recognizedAt,
      currency,
      grossAmount,
      orderDiscount,
      cancelledAmount,
      netAmount,
      Number(order.tip_amount || 0),
      Number(order.service_fee_amount || 0),
      Number(order.tax_amount || 0),
      finalCmv,
      cmvSource,
      receivableAmount,
      snapshotStatus
    );
  } else {
    await db.prepare(`
      UPDATE sales_financial_snapshots
      SET gross_amount=?, discount_amount=?, cancelled_amount=?, net_amount=?,
          cmv_amount=?, cmv_source=?, receivable_amount=?, status=?,
          waiter_id=COALESCE(?, waiter_id), updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(
      grossAmount, orderDiscount, cancelledAmount, netAmount,
      finalCmv, cmvSource, receivableAmount, snapshotStatus,
      waiterId, snapshotId
    );
  }

  if (waiterId) {
    await assignWaiterSalesAttribution(db, snapshotId, {
      restaurantId: order.restaurant_id,
      orderId,
      tableSessionId: order.table_session_id || null,
      waiterId,
      grossAmount,
      netAmount
    });
  }

  invalidateRestaurantCache(order.restaurant_id);
  return await db.prepare('SELECT * FROM sales_financial_snapshots WHERE id=?').get(snapshotId);
}

/**
 * Atribui vendas a garçons garantindo que a soma de share_ratio nunca ultrapasse 1.0 (sem duplicação financeira).
 */
export async function assignWaiterSalesAttribution(db, snapshotId, {
  restaurantId,
  orderId = null,
  tableSessionId = null,
  waiterId,
  secondaryWaiterId = null,
  grossAmount = 0,
  netAmount = 0
}) {
  if (!waiterId || !snapshotId) return;
  await db.prepare('DELETE FROM waiter_sales_attributions WHERE snapshot_id=?').run(snapshotId);

  if (secondaryWaiterId && secondaryWaiterId !== waiterId) {
    await db.prepare(`
      INSERT INTO waiter_sales_attributions (
        id, restaurant_id, snapshot_id, order_id, table_session_id, waiter_id, role_type, share_ratio,
        attributed_net_amount, attributed_gross_amount
      ) VALUES (?, ?, ?, ?, ?, ?, 'shared', 0.5, ?, ?)
    `).run(randomUUID(), restaurantId, snapshotId, orderId, tableSessionId, waiterId, netAmount * 0.5, grossAmount * 0.5);
    await db.prepare(`
      INSERT INTO waiter_sales_attributions (
        id, restaurant_id, snapshot_id, order_id, table_session_id, waiter_id, role_type, share_ratio,
        attributed_net_amount, attributed_gross_amount
      ) VALUES (?, ?, ?, ?, ?, ?, 'shared', 0.5, ?, ?)
    `).run(randomUUID(), restaurantId, snapshotId, orderId, tableSessionId, secondaryWaiterId, netAmount * 0.5, grossAmount * 0.5);
    return;
  }

  await db.prepare(`
    INSERT INTO waiter_sales_attributions (
      id, restaurant_id, snapshot_id, order_id, table_session_id, waiter_id, role_type, share_ratio,
      attributed_net_amount, attributed_gross_amount
    ) VALUES (?, ?, ?, ?, ?, ?, 'table_owner', 1.0, ?, ?)
  `).run(randomUUID(), restaurantId, snapshotId, orderId, tableSessionId, waiterId, netAmount, grossAmount);
}

/**
 * Aplica pagamento (inclusive dividido entre múltiplos pagadores/métodos) sobre os snapshots
 * da sessão/mesa sem jamais duplicar o faturamento reconhecido.
 */
export async function applyTablePaymentToSnapshots(db, {
  restaurantId,
  tableId,
  tableSessionId = null,
  reservationId = null,
  totalAmount = 0,
  payments = [],
  tipAmount = 0
}) {
  // Calcula taxa de intermediação conforme regras cadastradas em financial_cost_entries (leitura em paralelo)
  const feeRulesPromise = db.prepare(`
    SELECT payment_method, rate_percent, fixed_amount
    FROM financial_cost_entries
    WHERE restaurant_id=? AND cost_type='payment_fee_rule' AND active=1
  `).all(restaurantId);
  const sessionSnapsPromise = tableSessionId
    ? db.prepare(`
        SELECT * FROM sales_financial_snapshots
        WHERE restaurant_id=? AND table_session_id=? AND status != 'cancelled'
        ORDER BY recognized_at ASC
      `).all(restaurantId, tableSessionId)
    : Promise.resolve([]);
  const [feeRules, sessionSnaps] = await Promise.all([feeRulesPromise, sessionSnapsPromise]);

  let computedFee = 0;
  for (const p of payments) {
    const method = String(p.method || 'card').toLowerCase();
    const amt = Number(p.amount || 0);
    const rule = feeRules.find(r => String(r.payment_method || '').toLowerCase() === method);
    if (rule) {
      computedFee += amt * (Number(rule.rate_percent || 0) / 100) + Number(rule.fixed_amount || 0);
    }
  }
  computedFee = Math.round(computedFee * 100) / 100;

  let snapshots = sessionSnaps;
  if (snapshots.length === 0) {
    snapshots = await db.prepare(`
      SELECT * FROM sales_financial_snapshots
      WHERE restaurant_id=? AND table_id=? AND status IN ('open','partially_paid')
      ORDER BY recognized_at ASC
    `).all(restaurantId, tableId);
  }

  const nowIso = new Date().toISOString();
  if (snapshots.length === 0 && totalAmount > 0) {
    // Cria snapshot avulso se pagamento ocorreu sem pedido prévio registrado
    const opDate = await resolveOperationalDate(db, restaurantId, nowIso);
    const snapId = randomUUID();
    await db.prepare(`
      INSERT INTO sales_financial_snapshots (
        id, restaurant_id, order_id, table_session_id, table_id, reservation_id,
        channel, operational_date, recognized_at, gross_amount, net_amount, tip_amount,
        payment_fee_amount, cmv_source, received_amount, receivable_amount, payment_methods_json, status
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unavailable', ?, 0, ?, 'paid')
    `).run(
      snapId,
      restaurantId,
      tableSessionId,
      tableId,
      reservationId,
      reservationId ? 'reservation' : 'dine_in',
      opDate,
      nowIso,
      totalAmount,
      totalAmount,
      tipAmount,
      computedFee,
      totalAmount,
      JSON.stringify(payments)
    );
    return { computedFee, snapshotsUpdated: 1 };
  }

  let remainingToAllocate = Number(totalAmount || 0);
  const paymentMethodsJson = JSON.stringify(payments);
  let feeDistributed = false;

  const batchStmts = [];
  for (const snap of snapshots) {
    const due = Math.max(0, Number(snap.net_amount || 0) - Number(snap.received_amount || 0));
    const applied = snapshots.length === 1
      ? Math.min(Number(snap.net_amount || 0), Number(snap.received_amount || 0) + remainingToAllocate)
      : Number(snap.received_amount || 0) + Math.min(due, remainingToAllocate);
    const delta = Math.max(0, applied - Number(snap.received_amount || 0));
    remainingToAllocate = Math.max(0, remainingToAllocate - delta);

    const newReceivable = Math.max(0, Number(snap.net_amount || 0) - applied);
    const newStatus = applied >= Number(snap.net_amount || 0) ? 'paid' : (applied > 0 ? 'partially_paid' : snap.status);
    const feeForThis = !feeDistributed ? computedFee : 0;
    const tipForThis = !feeDistributed ? tipAmount : 0;
    feeDistributed = true;

    batchStmts.push({
      sql: `
        UPDATE sales_financial_snapshots
        SET received_amount=?, receivable_amount=?, payment_fee_amount=payment_fee_amount+?,
            tip_amount=tip_amount+?, payment_methods_json=?, status=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=?
      `,
      args: [applied, newReceivable, feeForThis, tipForThis, paymentMethodsJson, newStatus, snap.id]
    });
  }

  if (tableSessionId) {
    batchStmts.push({
      sql: "UPDATE table_sessions SET paid_at=?, status=CASE WHEN status='closed' THEN status ELSE 'paid' END, updated_at=CURRENT_TIMESTAMP WHERE id=?",
      args: [nowIso, tableSessionId]
    });
  }

  if (batchStmts.length > 0) {
    if (typeof db.batch === 'function') {
      await db.batch(batchStmts);
    } else {
      for (const st of batchStmts) {
        await db.prepare(st.sql).run(...st.args);
      }
    }
  }

  invalidateRestaurantCache(restaurantId);
  return { computedFee, snapshotsUpdated: snapshots.length };
}
