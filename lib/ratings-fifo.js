/**
 * Sistema de Avaliações 0–5 com Pilha FIFO-10 (sem descarte de outliers).
 *
 * Alvos suportados:
 * - `restaurant` (avaliação geral da visita)
 * - `product` (cada prato/bebida entregue pelo garçom)
 * - `service` (atendimento / garçom na visita — também agrega em `waiter`)
 */
import { randomUUID } from 'node:crypto';
import { awardActivityPoints } from './customers/activity-points.js';

export const RATING_FIFO_SIZE = 10;
export const RATING_TARGET_TYPES = new Set(['restaurant', 'product', 'service']);

const schemaReadyDbs = new WeakSet();

export function getRatingBand(avg, count = 0) {
  if (!count || avg === null || avg === undefined || !Number.isFinite(Number(avg))) {
    return { key: 'none', label: 'Sem avaliações', color: '#6b7280', bg: '#f3f4f6' };
  }
  const n = Number(avg);
  if (n < 1.5) return { key: 'red', label: 'Crítico', color: '#ffffff', bg: '#dc2626' };
  if (n < 2.5) return { key: 'orange', label: 'Regular', color: '#ffffff', bg: '#ea580c' };
  if (n < 3.5) return { key: 'yellow', label: 'Bom', color: '#1f2937', bg: '#eab308' };
  if (n < 4.3) return { key: 'lime', label: 'Muito bom', color: '#14532d', bg: '#84cc16' };
  return { key: 'lightgreen', label: 'Excelente', color: '#052e16', bg: '#4ade80' };
}

export function computeFifoRatingSummary(scoresNewestFirst = []) {
  const clean = (Array.isArray(scoresNewestFirst) ? scoresNewestFirst : [])
    .map(Number)
    .filter(n => Number.isFinite(n) && n >= 0 && n <= 5)
    .slice(0, RATING_FIFO_SIZE);

  if (!clean.length) {
    return {
      fifo_avg: null,
      fifo_count: 0,
      fifo_scores: [],
      band: getRatingBand(null, 0)
    };
  }

  const sum = clean.reduce((s, v) => s + v, 0);
  const avg = Math.round((sum / clean.length) * 10) / 10;
  return {
    fifo_avg: avg,
    fifo_count: clean.length,
    fifo_scores: clean,
    band: getRatingBand(avg, clean.length)
  };
}

export async function ensureRatingsSchema(db) {
  if (db && typeof db === 'object' && schemaReadyDbs.has(db)) return;
  await db.exec(`
CREATE TABLE IF NOT EXISTS rating_samples (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK(target_type IN ('restaurant','product','service')),
  target_id TEXT NOT NULL,
  waiter_id TEXT,
  reservation_id TEXT,
  table_session_id TEXT,
  table_id TEXT,
  visit_key TEXT NOT NULL,
  user_id TEXT,
  customer_id TEXT,
  score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 5),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(target_type, target_id, visit_key)
);
CREATE INDEX IF NOT EXISTS idx_rating_samples_target ON rating_samples(target_type, target_id, created_at);
CREATE INDEX IF NOT EXISTS idx_rating_samples_rest ON rating_samples(restaurant_id, target_type);
CREATE INDEX IF NOT EXISTS idx_rating_samples_waiter ON rating_samples(waiter_id, created_at);
CREATE INDEX IF NOT EXISTS idx_rating_samples_visit ON rating_samples(visit_key);
CREATE INDEX IF NOT EXISTS idx_rating_samples_res ON rating_samples(reservation_id);

CREATE TABLE IF NOT EXISTS rating_aggregates (
  target_type TEXT NOT NULL CHECK(target_type IN ('restaurant','product','service','waiter')),
  target_id TEXT NOT NULL,
  restaurant_id TEXT,
  fifo_avg REAL,
  fifo_count INTEGER NOT NULL DEFAULT 0,
  total_count INTEGER NOT NULL DEFAULT 0,
  fifo_scores_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(target_type, target_id)
);
CREATE INDEX IF NOT EXISTS idx_rating_agg_rest ON rating_aggregates(restaurant_id, target_type);
  `);
  if (db && typeof db === 'object') schemaReadyDbs.add(db);
}

export function buildVisitKey({ reservationId = null, tableSessionId = null, tableId = null, fallbackDate = null } = {}) {
  if (reservationId) return `res:${reservationId}`;
  if (tableSessionId) return `sess:${tableSessionId}`;
  if (tableId) return `tbl:${tableId}:${fallbackDate || new Date().toISOString().slice(0, 10)}`;
  return `anon:${randomUUID()}`;
}

export async function recalculateTargetRating(db, { targetType, targetId, restaurantId = null }) {
  await ensureRatingsSchema(db);
  let rows;
  let totalRow;

  if (targetType === 'waiter') {
    rows = await db.prepare(`
      SELECT score, restaurant_id FROM rating_samples
      WHERE waiter_id=? AND target_type='service'
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(targetId, RATING_FIFO_SIZE);
    totalRow = await db.prepare(`
      SELECT COUNT(*) AS c FROM rating_samples
      WHERE waiter_id=? AND target_type='service'
    `).get(targetId);
  } else {
    rows = await db.prepare(`
      SELECT score, restaurant_id FROM rating_samples
      WHERE target_type=? AND target_id=?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(targetType, targetId, RATING_FIFO_SIZE);
    totalRow = await db.prepare(`
      SELECT COUNT(*) AS c FROM rating_samples
      WHERE target_type=? AND target_id=?
    `).get(targetType, targetId);
  }

  const summary = computeFifoRatingSummary(rows.map(r => r.score));
  const totalCount = Number(totalRow?.c || 0);
  const restId = restaurantId || rows[0]?.restaurant_id || null;

  await db.prepare(`
    INSERT INTO rating_aggregates (
      target_type, target_id, restaurant_id, fifo_avg, fifo_count, total_count, fifo_scores_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(target_type, target_id) DO UPDATE SET
      restaurant_id = COALESCE(excluded.restaurant_id, rating_aggregates.restaurant_id),
      fifo_avg = excluded.fifo_avg,
      fifo_count = excluded.fifo_count,
      total_count = excluded.total_count,
      fifo_scores_json = excluded.fifo_scores_json,
      updated_at = CURRENT_TIMESTAMP
  `).run(
    targetType,
    targetId,
    restId,
    summary.fifo_avg,
    summary.fifo_count,
    totalCount,
    JSON.stringify(summary.fifo_scores)
  );

  return {
    target_type: targetType,
    target_id: targetId,
    avg: summary.fifo_avg,
    count: summary.fifo_count,
    total_count: totalCount,
    fifo_scores: summary.fifo_scores,
    band: summary.band
  };
}

function makeRatingError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export async function getVisitEligibleTargets(db, {
  restaurantId,
  reservationId = null,
  tableSessionId = null,
  tableId = null,
  visitKey = null
} = {}) {
  await ensureRatingsSchema(db);
  const effectiveVisitKey = visitKey || buildVisitKey({ reservationId, tableSessionId, tableId });

  const whereClauses = [];
  const params = [restaurantId];
  if (reservationId) { whereClauses.push('o.reservation_id = ?'); params.push(reservationId); }
  if (tableSessionId) { whereClauses.push('o.table_session_id = ?'); params.push(tableSessionId); }
  if (tableId && !reservationId && !tableSessionId) { whereClauses.push('o.table_id = ?'); params.push(tableId); }

  let deliveredProducts = [];
  let waiterId = null;
  let waiterName = null;

  if (whereClauses.length > 0) {
    const orderRows = await db.prepare(`
      SELECT DISTINCT oi.product_id, p.name AS product_name, o.waiter_id
      FROM table_orders o
      JOIN table_order_items oi ON oi.order_id = o.id
      JOIN products p ON p.id = oi.product_id
      WHERE o.restaurant_id = ? AND o.status = 'delivered' AND (${whereClauses.join(' OR ')})
      ORDER BY p.name ASC
    `).all(...params);

    const seen = new Set();
    for (const r of orderRows) {
      if (!waiterId && r.waiter_id) waiterId = r.waiter_id;
      if (!seen.has(r.product_id)) {
        seen.add(r.product_id);
        deliveredProducts.push({ product_id: r.product_id, name: r.product_name });
      }
    }
  }

  // Fallback waiter from table_sessions or restaurant_tables
  if (!waiterId && tableSessionId) {
    try {
      const ts = await db.prepare('SELECT waiter_id FROM table_sessions WHERE id=?').get(tableSessionId);
      if (ts?.waiter_id) waiterId = ts.waiter_id;
    } catch {}
  }
  if (!waiterId && reservationId) {
    try {
      const ts = await db.prepare('SELECT waiter_id FROM table_sessions WHERE restaurant_id=? AND reservation_id=? ORDER BY occupied_at DESC LIMIT 1').get(restaurantId, reservationId);
      if (ts?.waiter_id) waiterId = ts.waiter_id;
    } catch {}
  }
  if (waiterId) {
    try {
      const w = await db.prepare('SELECT name FROM waiters WHERE id=?').get(waiterId);
      if (w?.name) waiterName = w.name;
    } catch {}
  }
  if (!waiterName && tableId) {
    try {
      const tbl = await db.prepare('SELECT assigned_waiter_name FROM restaurant_tables WHERE id=?').get(tableId);
      if (tbl?.assigned_waiter_name) waiterName = tbl.assigned_waiter_name;
    } catch {}
  }

  // Elegibilidade da visita (check-in / completed / sessão ou item entregue)
  let visitEligible = deliveredProducts.length > 0;
  if (!visitEligible && reservationId) {
    try {
      const r = await db.prepare('SELECT status FROM reservations WHERE id=?').get(reservationId);
      if (r && ['checked_in', 'completed'].includes(r.status)) visitEligible = true;
    } catch {}
  }
  if (!visitEligible && tableSessionId) {
    try {
      const s = await db.prepare('SELECT id FROM table_sessions WHERE id=?').get(tableSessionId);
      if (s) visitEligible = true;
    } catch {}
  }

  const existingRows = await db.prepare(`
    SELECT target_type, target_id, score, comment, updated_at
    FROM rating_samples
    WHERE visit_key=?
  `).all(effectiveVisitKey);

  const existingMap = {};
  for (const er of existingRows) {
    existingMap[`${er.target_type}:${er.target_id}`] = {
      target_type: er.target_type,
      target_id: er.target_id,
      score: Number(er.score),
      comment: er.comment || '',
      updated_at: er.updated_at
    };
  }

  return {
    visit_key: effectiveVisitKey,
    visit_eligible: visitEligible,
    waiter_id: waiterId,
    waiter_name: waiterName,
    delivered_products: deliveredProducts,
    existing_ratings: existingRows,
    existing_map: existingMap
  };
}

export async function submitVisitRating(db, {
  restaurantId,
  targetType,
  targetId = null,
  score,
  comment = null,
  waiterId = null,
  reservationId = null,
  tableSessionId = null,
  tableId = null,
  visitKey = null,
  userId = null,
  customerId = null,
  now = new Date()
} = {}) {
  await ensureRatingsSchema(db);

  const cleanType = String(targetType || '').trim().toLowerCase();
  if (!RATING_TARGET_TYPES.has(cleanType)) {
    throw makeRatingError(400, 'INVALID_RATING_TARGET', 'Tipo de avaliação inválido. Use restaurant, product ou service.');
  }

  const numScore = Number(score);
  if (!Number.isInteger(numScore) || numScore < 0 || numScore > 5) {
    throw makeRatingError(400, 'INVALID_RATING_SCORE', 'A nota deve ser um número inteiro de 0 a 5.');
  }

  const effectiveTargetId = (cleanType === 'restaurant' || cleanType === 'service')
    ? String(targetId || restaurantId || '').trim()
    : String(targetId || '').trim();

  if (!effectiveTargetId) {
    throw makeRatingError(400, 'MISSING_TARGET_ID', 'Identificador do item a avaliar é obrigatório.');
  }

  const effectiveVisitKey = visitKey || buildVisitKey({ reservationId, tableSessionId, tableId });
  const eligibility = await getVisitEligibleTargets(db, {
    restaurantId,
    reservationId,
    tableSessionId,
    tableId,
    visitKey: effectiveVisitKey
  });

  if (cleanType === 'product') {
    const deliveredSet = new Set(eligibility.delivered_products.map(p => p.product_id));
    if (!deliveredSet.has(effectiveTargetId)) {
      throw makeRatingError(
        403,
        'ITEM_NOT_DELIVERED',
        'Só é possível avaliar pratos/bebidas após a entrega pelo garçom.'
      );
    }
  } else {
    if (!eligibility.visit_eligible) {
      throw makeRatingError(
        403,
        'VISIT_NOT_ELIGIBLE',
        'A avaliação é liberada após o check-in ou entrega do pedido na mesa.'
      );
    }
  }

  const resolvedWaiterId = waiterId || eligibility.waiter_id || null;
  const cleanComment = comment ? String(comment).trim().slice(0, 400) : null;
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();

  // Resolver userId / customerId caso apenas um venha preenchido
  let resolvedUserId = userId || null;
  let resolvedCustomerId = customerId || null;
  if (!resolvedCustomerId && reservationId) {
    try {
      const rRow = await db.prepare('SELECT customer_id FROM reservations WHERE id=?').get(reservationId);
      if (rRow?.customer_id) resolvedCustomerId = rRow.customer_id;
    } catch {}
  }
  if (!resolvedUserId && resolvedCustomerId) {
    try {
      const cp = await db.prepare('SELECT user_id FROM customer_profiles WHERE id=?').get(resolvedCustomerId);
      if (cp?.user_id) resolvedUserId = cp.user_id;
    } catch {}
  }

  const existing = await db.prepare(`
    SELECT id FROM rating_samples
    WHERE target_type=? AND target_id=? AND visit_key=?
    LIMIT 1
  `).get(cleanType, effectiveTargetId, effectiveVisitKey);

  const isNew = !existing;
  const sampleId = existing?.id || randomUUID();

  if (isNew) {
    await db.prepare(`
      INSERT INTO rating_samples (
        id, restaurant_id, target_type, target_id, waiter_id,
        reservation_id, table_session_id, table_id, visit_key,
        user_id, customer_id, score, comment, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sampleId,
      restaurantId,
      cleanType,
      effectiveTargetId,
      resolvedWaiterId,
      reservationId || null,
      tableSessionId || null,
      tableId || null,
      effectiveVisitKey,
      resolvedUserId,
      resolvedCustomerId,
      numScore,
      cleanComment,
      nowIso,
      nowIso
    );
  } else {
    await db.prepare(`
      UPDATE rating_samples
      SET score=?, comment=?, waiter_id=COALESCE(?, waiter_id), updated_at=?
      WHERE id=?
    `).run(numScore, cleanComment, resolvedWaiterId, nowIso, sampleId);
  }

  const aggregate = await recalculateTargetRating(db, {
    targetType: cleanType,
    targetId: effectiveTargetId,
    restaurantId
  });

  let waiterAggregate = null;
  if (cleanType === 'service' && resolvedWaiterId) {
    waiterAggregate = await recalculateTargetRating(db, {
      targetType: 'waiter',
      targetId: resolvedWaiterId,
      restaurantId
    });
  }

  let pointsAwarded = 0;
  let bonusPointsAwarded = 0;
  if (resolvedUserId || resolvedCustomerId) {
    const actionKey = cleanType === 'product'
      ? 'rate_product'
      : (cleanType === 'service' ? 'rate_service' : 'rate_restaurant');
    if (isNew) {
      const pRes = await awardActivityPoints(db, {
        userId: resolvedUserId,
        customerId: resolvedCustomerId,
        restaurantId,
        reservationId,
        actionKey,
        targetKey: `${effectiveVisitKey}:${cleanType}:${effectiveTargetId}`,
        metadata: { score: numScore },
        now
      }).catch(() => ({ awarded: false, points: 0 }));
      if (pRes?.awarded) pointsAwarded = Number(pRes.points || 0);
    }

    // Verifica bônus de avaliação completa (restaurante + atendimento + >=1 item entregue)
    const typesInVisit = await db.prepare(`
      SELECT DISTINCT target_type FROM rating_samples WHERE visit_key=?
    `).all(effectiveVisitKey);
    const typeSet = new Set(typesInVisit.map(t => t.target_type));
    if (typeSet.has('restaurant') && typeSet.has('service') && typeSet.has('product')) {
      const bRes = await awardActivityPoints(db, {
        userId: resolvedUserId,
        customerId: resolvedCustomerId,
        restaurantId,
        reservationId,
        actionKey: 'rate_complete_bonus',
        targetKey: `${effectiveVisitKey}:complete`,
        now
      }).catch(() => ({ awarded: false, points: 0 }));
      if (bRes?.awarded) bonusPointsAwarded = Number(bRes.points || 0);
    }
  }

  return {
    is_new: isNew,
    sample: {
      id: sampleId,
      target_type: cleanType,
      target_id: effectiveTargetId,
      score: numScore,
      comment: cleanComment,
      visit_key: effectiveVisitKey,
      waiter_id: resolvedWaiterId
    },
    aggregate,
    waiter_aggregate: waiterAggregate,
    points_awarded: pointsAwarded,
    bonus_points_awarded: bonusPointsAwarded
  };
}

export async function getRestaurantRatingsMap(db, restaurantIds = []) {
  const map = new Map();
  if (!Array.isArray(restaurantIds) || !restaurantIds.length) return map;
  try {
    await ensureRatingsSchema(db);
    const ph = restaurantIds.map(() => '?').join(',');
    const rows = await db.prepare(`
      SELECT target_type, target_id, fifo_avg, fifo_count, total_count
      FROM rating_aggregates
      WHERE target_type IN ('restaurant','service') AND target_id IN (${ph})
    `).all(...restaurantIds);

    for (const r of rows) {
      if (!map.has(r.target_id)) map.set(r.target_id, { restaurant: null, service: null });
      const entry = {
        avg: r.fifo_avg !== null && r.fifo_avg !== undefined ? Number(r.fifo_avg) : null,
        count: Number(r.fifo_count || 0),
        total_count: Number(r.total_count || 0),
        band: getRatingBand(r.fifo_avg, Number(r.fifo_count || 0))
      };
      if (r.target_type === 'restaurant') map.get(r.target_id).restaurant = entry;
      if (r.target_type === 'service') map.get(r.target_id).service = entry;
    }
  } catch {}
  return map;
}

export async function getProductRatingsMap(db, restaurantId) {
  const map = new Map();
  if (!restaurantId) return map;
  try {
    await ensureRatingsSchema(db);
    const rows = await db.prepare(`
      SELECT target_id, fifo_avg, fifo_count, total_count
      FROM rating_aggregates
      WHERE restaurant_id=? AND target_type='product'
    `).all(restaurantId);
    for (const r of rows) {
      const cnt = Number(r.fifo_count || 0);
      map.set(r.target_id, {
        avg: r.fifo_avg !== null && r.fifo_avg !== undefined ? Number(r.fifo_avg) : null,
        count: cnt,
        total_count: Number(r.total_count || 0),
        band: getRatingBand(r.fifo_avg, cnt)
      });
    }
  } catch {}
  return map;
}

export async function getWaiterRatingsMap(db, restaurantId) {
  const map = new Map();
  if (!restaurantId) return map;
  try {
    await ensureRatingsSchema(db);
    const rows = await db.prepare(`
      SELECT target_id, fifo_avg, fifo_count, total_count
      FROM rating_aggregates
      WHERE restaurant_id=? AND target_type='waiter'
    `).all(restaurantId);
    for (const r of rows) {
      const cnt = Number(r.fifo_count || 0);
      map.set(r.target_id, {
        avg: r.fifo_avg !== null && r.fifo_avg !== undefined ? Number(r.fifo_avg) : null,
        count: cnt,
        total_count: Number(r.total_count || 0),
        band: getRatingBand(r.fifo_avg, cnt)
      });
    }
  } catch {}
  return map;
}

export async function verifyFifoIntegrityForTarget(db, { targetType, targetId }) {
  await ensureRatingsSchema(db);
  let rows;
  let totalRow;
  if (targetType === 'waiter') {
    rows = await db.prepare(`
      SELECT score FROM rating_samples
      WHERE waiter_id=? AND target_type='service'
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(targetId, RATING_FIFO_SIZE);
    totalRow = await db.prepare("SELECT COUNT(*) AS c FROM rating_samples WHERE waiter_id=? AND target_type='service'").get(targetId);
  } else {
    rows = await db.prepare(`
      SELECT score FROM rating_samples
      WHERE target_type=? AND target_id=?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(targetType, targetId, RATING_FIFO_SIZE);
    totalRow = await db.prepare('SELECT COUNT(*) AS c FROM rating_samples WHERE target_type=? AND target_id=?').get(targetType, targetId);
  }

  const agg = await db.prepare('SELECT fifo_avg, fifo_count, total_count FROM rating_aggregates WHERE target_type=? AND target_id=?').get(targetType, targetId);
  const expected = computeFifoRatingSummary(rows.map(r => r.score));
  const totalCount = Number(totalRow?.c || 0);
  const storedAvg = agg?.fifo_avg !== null && agg?.fifo_avg !== undefined ? Number(agg.fifo_avg) : null;
  const storedCount = Number(agg?.fifo_count || 0);

  const countOk = storedCount === expected.fifo_count && storedCount <= RATING_FIFO_SIZE;
  const avgOk = (expected.fifo_avg === null && storedAvg === null)
    || (expected.fifo_avg !== null && storedAvg !== null && Math.abs(storedAvg - expected.fifo_avg) <= 0.05);

  return {
    ok: countOk && avgOk,
    targetType,
    targetId,
    fifoCount: storedCount,
    expectedCount: expected.fifo_count,
    storedAvg,
    expectedAvg: expected.fifo_avg,
    totalCount,
    scores: expected.fifo_scores,
    band: expected.band
  };
}
