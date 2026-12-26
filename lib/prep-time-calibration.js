import { randomUUID } from 'node:crypto';

export const PREP_TIME_FIFO_SIZE = 10;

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

async function tableExists(db, tableName) {
  try {
    const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tableName);
    return Boolean(row);
  } catch {
    return false;
  }
}

export async function ensurePrepTimeSamplesSchema(db) {
  if (!db) return;
  await db.exec(`
    CREATE TABLE IF NOT EXISTS product_prep_time_samples (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      order_id TEXT,
      order_item_id TEXT,
      elapsed_min REAL NOT NULL,
      measured_from TEXT NOT NULL DEFAULT 'started_at',
      is_outlier INTEGER NOT NULL DEFAULT 0,
      rejection_reason TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_prep_samples_prod_valid
      ON product_prep_time_samples(product_id, is_outlier, created_at DESC);
  `);
}

/**
 * Avalia uma nova amostra real contra a fila FIFO (até 10 amostras válidas) + âncora inicial.
 * Filtro estatístico ativo desde a 1ª amostra:
 *   margem = max(5 min, 25% * média_ref, 2 * desvio_padrão_ref)
 * Enquanto houver < 10 amostras reais, a âncora inicial entra na referência/média.
 * Ao atingir 10 amostras válidas, a âncora é descartada e usa-se apenas a janela FIFO-10.
 */
export function evaluateFifoPrepSample(validSamples, initialAnchorMin, actualElapsedMin, { windowSize = PREP_TIME_FIFO_SIZE } = {}) {
  if (!Number.isFinite(actualElapsedMin) || actualElapsedMin < 0 || actualElapsedMin > 240) {
    return { accepted: false, isOutlier: false, reason: 'out_of_bounds' };
  }

  const currentWindow = (Array.isArray(validSamples) ? validSamples : [])
    .map(Number)
    .filter(v => Number.isFinite(v) && v >= 0 && v <= 240)
    .slice(-windowSize);

  const anchor = (
    initialAnchorMin !== null &&
    initialAnchorMin !== undefined &&
    initialAnchorMin !== '' &&
    Number.isFinite(Number(initialAnchorMin))
  ) ? Number(initialAnchorMin) : null;

  const refSeries = currentWindow.length >= windowSize
    ? currentWindow
    : (anchor !== null ? [anchor, ...currentWindow] : currentWindow);

  if (refSeries.length > 0) {
    const refMean = refSeries.reduce((s, v) => s + v, 0) / refSeries.length;
    const variance = refSeries.reduce((s, v) => s + ((v - refMean) ** 2), 0) / refSeries.length;
    const refStdDev = Math.sqrt(variance);
    const margin = Math.max(5, 0.25 * refMean, 2 * refStdDev);

    if (Math.abs(actualElapsedMin - refMean) > margin) {
      return {
        accepted: false,
        isOutlier: true,
        reason: 'statistical_outlier',
        refMean: round2(refMean),
        refStdDev: round2(refStdDev),
        margin: round2(margin)
      };
    }
  }

  const roundedSample = round2(actualElapsedMin);
  const nextWindow = [...currentWindow, roundedSample].slice(-windowSize);
  const avgSeries = nextWindow.length >= windowSize
    ? nextWindow
    : (anchor !== null ? [anchor, ...nextWindow] : nextWindow);

  const calibratedMin = round2(avgSeries.reduce((s, v) => s + v, 0) / avgSeries.length);
  const targetMin = Math.max(0, Math.min(240, Math.round(calibratedMin)));

  return {
    accepted: true,
    isOutlier: false,
    window: nextWindow,
    calibratedMin,
    targetMin
  };
}

/**
 * Wrapper de compatibilidade para cálculos pontuais com 1 amostra contra uma âncora.
 */
export function calcCalibratedPrepTime(currentCalibratedMin, actualElapsedMin) {
  const res = evaluateFifoPrepSample([], currentCalibratedMin, actualElapsedMin);
  if (!res.accepted) return null;
  return { calibratedMin: res.calibratedMin, targetMin: res.targetMin };
}

/**
 * Calibra o tempo de preparo do produto usando fila FIFO de 10 amostras válidas e filtro estatístico.
 * Exclui itens com retrabalho (kds_rework_logs), Aviso do Bar (kds_bar_notices) ou cancelados.
 * Mede prioritariamente started_at -> ready_at (fallback: kitchen_started_at -> order.created_at).
 */
export async function calibrateOrderItemPrepTime(db, { restaurantId, orderId, orderItemId, readyAt = null }) {
  if (!db || !orderId || !orderItemId) return { calibrated: false };

  await ensurePrepTimeSamplesSchema(db);

  const row = await db.prepare(`
    SELECT oi.id, oi.product_id, oi.status, oi.cancelled_at, oi.prep_calibrated_at,
           o.created_at AS order_created_at, o.kitchen_started_at, o.restaurant_id
    FROM table_order_items oi
    JOIN table_orders o ON o.id = oi.order_id
    WHERE oi.id = ? AND oi.order_id = ?
  `).get(orderItemId, orderId);

  if (!row) return { calibrated: false };
  if (restaurantId && row.restaurant_id !== restaurantId) return { calibrated: false };
  if (row.status === 'cancelled' || row.cancelled_at) return { calibrated: false };
  if (row.prep_calibrated_at) return { calibrated: false };

  // Exclusão de exceções operacionais (retrabalho)
  if (await tableExists(db, 'kds_rework_logs')) {
    const rw = await db.prepare('SELECT id FROM kds_rework_logs WHERE order_item_id=? LIMIT 1').get(orderItemId);
    if (rw?.id) {
      await db.prepare('UPDATE table_order_items SET prep_calibrated_at=CURRENT_TIMESTAMP WHERE id=? AND prep_calibrated_at IS NULL').run(orderItemId);
      return { calibrated: false, skippedReason: 'rework_excluded' };
    }
  }

  // Exclusão de exceções operacionais (Aviso do Bar em bebidas)
  if (await tableExists(db, 'kds_bar_notices')) {
    const bn = await db.prepare('SELECT id FROM kds_bar_notices WHERE order_item_id=? LIMIT 1').get(orderItemId);
    if (bn?.id) {
      await db.prepare('UPDATE table_order_items SET prep_calibrated_at=CURRENT_TIMESTAMP WHERE id=? AND prep_calibrated_at IS NULL').run(orderItemId);
      return { calibrated: false, skippedReason: 'bar_notice_excluded' };
    }
  }

  // Mede tempo efetivo na estação (started_at -> ready_at)
  let taskStartedAt = null;
  if (await tableExists(db, 'kds_station_tasks')) {
    const tr = await db.prepare('SELECT MIN(started_at) AS min_started FROM kds_station_tasks WHERE order_item_id=? AND started_at IS NOT NULL').get(orderItemId);
    taskStartedAt = tr?.min_started || null;
  }

  const startTs = taskStartedAt || row.kitchen_started_at || row.order_created_at;
  const measuredFrom = (taskStartedAt || row.kitchen_started_at) ? 'started_at' : 'created_at';
  const startMs = parseUtcMs(startTs);
  const readyMs = readyAt ? parseUtcMs(readyAt) : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(readyMs) || readyMs < startMs) {
    return { calibrated: false };
  }

  const actualMin = (readyMs - startMs) / 60000;
  const prod = await db.prepare(`
    SELECT id, preparation_time_target_min, prep_time_calibrated_min,
           prep_time_initial_min, prep_time_samples_count
    FROM products
    WHERE id = ?
  `).get(row.product_id);

  if (!prod) return { calibrated: false };

  const recentValidRows = await db.prepare(`
    SELECT elapsed_min
    FROM product_prep_time_samples
    WHERE product_id = ? AND is_outlier = 0
    ORDER BY created_at DESC, rowid DESC
    LIMIT ?
  `).all(prod.id, PREP_TIME_FIFO_SIZE);

  const validSamples = recentValidRows.map(r => Number(r.elapsed_min)).reverse();
  const initialAnchor = prod.prep_time_initial_min ?? prod.preparation_time_target_min;
  const evalRes = evaluateFifoPrepSample(validSamples, initialAnchor, actualMin, { windowSize: PREP_TIME_FIFO_SIZE });

  if (!evalRes.accepted) {
    if (evalRes.isOutlier) {
      const reason = `outlier: |${round2(actualMin)} - ${evalRes.refMean}| > ${evalRes.margin} (sd=${evalRes.refStdDev})`;
      await db.prepare(`
        INSERT INTO product_prep_time_samples (
          id, restaurant_id, product_id, order_id, order_item_id,
          elapsed_min, measured_from, is_outlier, rejection_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
      `).run(randomUUID(), row.restaurant_id, prod.id, orderId, orderItemId, round2(actualMin), measuredFrom, reason);
    }
    await db.prepare('UPDATE table_order_items SET prep_calibrated_at=CURRENT_TIMESTAMP WHERE id=? AND prep_calibrated_at IS NULL').run(orderItemId);
    return {
      calibrated: false,
      outlier: Boolean(evalRes.isOutlier),
      reason: evalRes.reason,
      actual_min: round2(actualMin)
    };
  }

  await db.prepare(`
    INSERT INTO product_prep_time_samples (
      id, restaurant_id, product_id, order_id, order_item_id,
      elapsed_min, measured_from, is_outlier, rejection_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL)
  `).run(randomUUID(), row.restaurant_id, prod.id, orderId, orderItemId, round2(actualMin), measuredFrom);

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
  `).run(fallbackInitial, evalRes.calibratedMin, evalRes.targetMin, prod.id);

  await db.prepare(`
    UPDATE table_order_items
    SET prep_calibrated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND prep_calibrated_at IS NULL
  `).run(orderItemId);

  return {
    calibrated: true,
    product_id: prod.id,
    actual_min: round2(actualMin),
    calibrated_min: evalRes.calibratedMin,
    target_min: evalRes.targetMin,
    measured_from: measuredFrom,
    window_size: evalRes.window.length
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

/**
 * Saneamento idempotente: reseta bebidas demo infladas pelo algoritmo antigo (> 10 min)
 * que ainda não possuem nenhuma amostra registrada na nova tabela FIFO.
 */
export async function resetInflatedDemoBeveragePrepTimes(db) {
  if (!db) return 0;
  if (!(await tableExists(db, 'restaurants')) || !(await tableExists(db, 'products'))) return 0;
  await ensurePrepTimeSamplesSchema(db);

  const rows = await db.prepare(`
    SELECT p.id, p.prep_time_initial_min
    FROM products p
    JOIN restaurants r ON r.id = p.restaurant_id
    WHERE (r.slug LIKE '%-demo-%' OR r.slug IN ('casa-assuncao','churrascaria-brasil','brasa-lunar'))
      AND p.is_beverage = 1
      AND (COALESCE(p.preparation_time_target_min, 0) > 10 OR COALESCE(p.prep_time_calibrated_min, 0) > 10)
      AND NOT EXISTS (
        SELECT 1 FROM product_prep_time_samples s WHERE s.product_id = p.id
      )
  `).all();

  let updated = 0;
  for (const row of rows) {
    const initVal = Number(row.prep_time_initial_min);
    const resetVal = (Number.isFinite(initVal) && initVal > 0 && initVal <= 10) ? initVal : 5;
    await db.prepare(`
      UPDATE products
      SET preparation_time_target_min = ?,
          prep_time_calibrated_min = ?,
          prep_time_initial_min = ?,
          prep_time_samples_count = 0,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(resetVal, resetVal, resetVal, row.id);
    updated += 1;
  }
  return updated;
}
