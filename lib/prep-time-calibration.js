function round2(n) {
  return Math.round(n * 100) / 100;
}

export function parseUtcMs(ts) {
  if (!ts) return NaN;
  if (ts instanceof Date) return ts.getTime();
  const s = String(ts).trim();
  if (!s) return NaN;
  const iso = s.includes('T') ? s : `${s.replace(' ', 'T')}Z`;
  return Date.parse(iso);
}

/**
 * Calcula o novo tempo calibrado fazendo a média entre o tempo calibrado atual
 * e o tempo real decorrido do pedido até a liberação da cozinha.
 */
export function calcCalibratedPrepTime(currentCalibratedMin, actualElapsedMin) {
  if (!Number.isFinite(actualElapsedMin) || actualElapsedMin < 0 || actualElapsedMin > 240) {
    return null;
  }
  const hasCurrent = currentCalibratedMin !== null
    && currentCalibratedMin !== undefined
    && currentCalibratedMin !== ''
    && Number.isFinite(Number(currentCalibratedMin));

  const calibratedMin = hasCurrent
    ? round2((Number(currentCalibratedMin) + actualElapsedMin) / 2)
    : round2(actualElapsedMin);

  const targetMin = Math.max(0, Math.min(240, Math.round(calibratedMin)));
  return { calibratedMin, targetMin };
}

/**
 * Calibra o tempo de preparo do produto de um item de pedido quando fica pronto na cozinha.
 * Idempotente por item (table_order_items.prep_calibrated_at).
 */
export async function calibrateOrderItemPrepTime(db, { restaurantId, orderId, orderItemId, readyAt = null }) {
  if (!db || !orderId || !orderItemId) return { calibrated: false };

  const row = await db.prepare(`
    SELECT oi.id, oi.product_id, oi.status, oi.cancelled_at, oi.prep_calibrated_at,
           o.created_at AS order_created_at, o.restaurant_id
    FROM table_order_items oi
    JOIN table_orders o ON o.id = oi.order_id
    WHERE oi.id = ? AND oi.order_id = ?
  `).get(orderItemId, orderId);

  if (!row) return { calibrated: false };
  if (restaurantId && row.restaurant_id !== restaurantId) return { calibrated: false };
  if (row.status === 'cancelled' || row.cancelled_at) return { calibrated: false };
  if (row.prep_calibrated_at) return { calibrated: false };

  const createdMs = parseUtcMs(row.order_created_at);
  const readyMs = readyAt ? parseUtcMs(readyAt) : Date.now();
  if (!Number.isFinite(createdMs) || !Number.isFinite(readyMs) || readyMs < createdMs) {
    return { calibrated: false };
  }

  const actualMin = (readyMs - createdMs) / 60000;
  const prod = await db.prepare(`
    SELECT id, preparation_time_target_min, prep_time_calibrated_min,
           prep_time_initial_min, prep_time_samples_count
    FROM products
    WHERE id = ?
  `).get(row.product_id);

  if (!prod) return { calibrated: false };

  const currentCalibrated = prod.prep_time_calibrated_min ?? prod.preparation_time_target_min;
  const next = calcCalibratedPrepTime(currentCalibrated, actualMin);
  if (!next) {
    return { calibrated: false };
  }

  const fallbackInitial = Math.max(0, Math.min(240, Math.round(actualMin)));
  await db.prepare(`
    UPDATE products
    SET prep_time_initial_min = COALESCE(prep_time_initial_min, preparation_time_target_min, ?),
        prep_time_calibrated_min = ?,
        preparation_time_target_min = ?,
        prep_time_samples_count = COALESCE(prep_time_samples_count, 0) + 1,
        prep_time_last_calibrated_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(fallbackInitial, next.calibratedMin, next.targetMin, prod.id);

  await db.prepare(`
    UPDATE table_order_items
    SET prep_calibrated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND prep_calibrated_at IS NULL
  `).run(orderItemId);

  return {
    calibrated: true,
    product_id: prod.id,
    actual_min: round2(actualMin),
    calibrated_min: next.calibratedMin,
    target_min: next.targetMin
  };
}

/**
 * Calibra todos os itens ainda não calibrados de um pedido ao ser liberado como pronto.
 */
export async function calibrateOrderPrepTimes(db, { restaurantId, orderId, readyAt = null, onlyFired = false }) {
  if (!db || !orderId) return [];

  const firedFilter = onlyFired ? "AND course_status = 'fired'" : '';
  const items = await db.prepare(`
    SELECT id
    FROM table_order_items
    WHERE order_id = ?
      AND status != 'cancelled'
      AND cancelled_at IS NULL
      AND prep_calibrated_at IS NULL
      ${firedFilter}
  `).all(orderId);

  const results = [];
  for (const item of items) {
    const res = await calibrateOrderItemPrepTime(db, {
      restaurantId,
      orderId,
      orderItemId: item.id,
      readyAt
    });
    if (res.calibrated) results.push(res);
  }
  return results;
}
