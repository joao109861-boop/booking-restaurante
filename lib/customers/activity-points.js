/**
 * Motor de Índice de Atividade, Níveis e Pontos do Cliente (escala 1–10).
 *
 * - Pesos configuráveis em `activity_point_rules`.
 * - Extrato idempotente em `customer_activity_ledger` (validade 12 meses para créditos).
 * - Resumo materializado em `customer_activity_summary` (Índice rolante 90d, Saldo 12m, Total vitalício, Nível).
 */
import { randomUUID } from 'node:crypto';

export const ACTIVITY_POINT_RULES_SEED = [
  { action_key: 'checkin_confirmed', label: 'Check-in confirmado em reserva', points: 5, max_per_day: null, cooldown_days: null, active: 1 },
  { action_key: 'checkout_paid', label: 'Conta paga / visita concluída', points: 6, max_per_day: null, cooldown_days: null, active: 1 },
  { action_key: 'rate_product', label: 'Avaliação de prato/bebida entregue', points: 2, max_per_day: null, cooldown_days: null, active: 1 },
  { action_key: 'rate_restaurant', label: 'Avaliação do restaurante', points: 4, max_per_day: null, cooldown_days: null, active: 1 },
  { action_key: 'rate_service', label: 'Avaliação do atendimento / garçom', points: 4, max_per_day: null, cooldown_days: null, active: 1 },
  { action_key: 'rate_complete_bonus', label: 'Bônus por avaliação completa da visita', points: 5, max_per_day: null, cooldown_days: null, active: 1 },
  { action_key: 'invite_guest', label: 'Convite de acompanhante pré-autorizado', points: 3, max_per_day: null, cooldown_days: null, active: 1 },
  { action_key: 'favorite_restaurant', label: 'Favoritar novo restaurante', points: 2, max_per_day: null, cooldown_days: null, active: 1 },
  { action_key: 'share_link', label: 'Compartilhar link (restaurante/prato/reserva)', points: 2, max_per_day: 3, cooldown_days: 30, active: 1 },
  { action_key: 'no_show_penalty', label: 'Penalidade por não comparecimento (no-show)', points: -10, max_per_day: null, cooldown_days: null, active: 1 }
];

export const ACTIVITY_LEVELS = [
  { key: 'bronze', label: 'Bronze', min: 0, max: 149 },
  { key: 'prata', label: 'Prata', min: 150, max: 399 },
  { key: 'ouro', label: 'Ouro', min: 400, max: 799 },
  { key: 'diamante', label: 'Diamante', min: 800, max: Infinity }
];

const schemaReadyDbs = new WeakSet();

export function resolveActivityLevel(index90d) {
  const score = Math.max(0, Number(index90d || 0));
  let idx = 0;
  for (let i = 0; i < ACTIVITY_LEVELS.length; i++) {
    if (score >= ACTIVITY_LEVELS[i].min) idx = i;
  }
  const current = ACTIVITY_LEVELS[idx];
  const next = ACTIVITY_LEVELS[idx + 1] || null;
  if (!next) {
    return {
      level_key: current.key,
      level_label: current.label,
      next_level_key: null,
      next_level_label: null,
      next_level_points: null,
      points_to_next: 0,
      progress_pct: 100
    };
  }
  const span = Math.max(1, next.min - current.min);
  const done = Math.max(0, Math.min(span, score - current.min));
  return {
    level_key: current.key,
    level_label: current.label,
    next_level_key: next.key,
    next_level_label: next.label,
    next_level_points: next.min,
    points_to_next: Math.max(0, next.min - score),
    progress_pct: Math.round((done / span) * 100)
  };
}

export async function ensureActivityPointsSchema(db) {
  if (db && typeof db === 'object' && schemaReadyDbs.has(db)) return;
  await db.exec(`
CREATE TABLE IF NOT EXISTS activity_point_rules (
  action_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  points INTEGER NOT NULL,
  max_per_day INTEGER,
  cooldown_days INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS customer_activity_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  customer_id TEXT,
  restaurant_id TEXT,
  reservation_id TEXT,
  action_key TEXT NOT NULL,
  target_key TEXT NOT NULL,
  label TEXT NOT NULL,
  points INTEGER NOT NULL,
  metadata_json TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, action_key, target_key)
);
CREATE INDEX IF NOT EXISTS idx_activity_ledger_user_created ON customer_activity_ledger(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_activity_ledger_res ON customer_activity_ledger(reservation_id);

CREATE TABLE IF NOT EXISTS customer_activity_summary (
  user_id TEXT PRIMARY KEY,
  customer_id TEXT,
  activity_index_90d INTEGER NOT NULL DEFAULT 0,
  valid_points_balance INTEGER NOT NULL DEFAULT 0,
  lifetime_points INTEGER NOT NULL DEFAULT 0,
  level_key TEXT NOT NULL DEFAULT 'bronze',
  level_label TEXT NOT NULL DEFAULT 'Bronze',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
  `);

  const insertRuleSql = `
    INSERT OR IGNORE INTO activity_point_rules (action_key, label, points, max_per_day, cooldown_days, active)
    VALUES (?, ?, ?, ?, ?, ?)
  `;
  if (typeof db.batch === 'function') {
    await db.batch(
      ACTIVITY_POINT_RULES_SEED.map(r => ({
        sql: insertRuleSql,
        args: [r.action_key, r.label, r.points, r.max_per_day, r.cooldown_days, r.active]
      }))
    );
  } else {
    const stmt = db.prepare(insertRuleSql);
    for (const r of ACTIVITY_POINT_RULES_SEED) {
      await stmt.run(r.action_key, r.label, r.points, r.max_per_day, r.cooldown_days, r.active);
    }
  }

  if (db && typeof db === 'object') schemaReadyDbs.add(db);
}

async function resolveUserAndCustomer(db, { userId = null, customerId = null }) {
  let uId = userId || null;
  let cId = customerId || null;
  if (!uId && cId) {
    try {
      const cp = await db.prepare('SELECT user_id FROM customer_profiles WHERE id=?').get(cId);
      if (cp?.user_id) uId = cp.user_id;
    } catch {}
  } else if (uId && !cId) {
    try {
      const cp = await db.prepare('SELECT id FROM customer_profiles WHERE user_id=?').get(uId);
      if (cp?.id) cId = cp.id;
    } catch {}
  }
  return { userId: uId, customerId: cId };
}

export async function recomputeCustomerActivitySummary(db, userId, { customerId = null, now = new Date() } = {}) {
  await ensureActivityPointsSchema(db);
  const resolved = await resolveUserAndCustomer(db, { userId, customerId });
  if (!resolved.userId) return null;

  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now || Date.now()));
  const iso90d = new Date(nowMs - 90 * 86400 * 1000).toISOString();
  const nowIso = new Date(nowMs).toISOString();

  const rows = await db.prepare(`
    SELECT points, expires_at, created_at
    FROM customer_activity_ledger
    WHERE user_id=?
  `).all(resolved.userId);

  let sum90d = 0;
  let sumValid = 0;
  let lifetimePositive = 0;

  for (const row of rows) {
    const pts = Number(row.points || 0);
    const createdAt = String(row.created_at || '');
    const createdMs = createdAt ? Date.parse(createdAt.includes('T') ? createdAt : `${createdAt.replace(' ', 'T')}Z`) : nowMs;
    const isWithin90d = Number.isFinite(createdMs) ? createdMs >= Date.parse(iso90d) : true;
    const isExpired = row.expires_at ? Date.parse(row.expires_at) < nowMs : false;

    if (pts > 0) lifetimePositive += pts;
    if (isWithin90d) sum90d += pts;
    if (pts < 0) {
      // Penalidades também incidem apenas dentro da janela de 12 meses (se tiverem menos de 365d)
      const isWithin12m = Number.isFinite(createdMs) ? createdMs >= (nowMs - 365 * 86400 * 1000) : true;
      if (isWithin12m) sumValid += pts;
    } else if (!isExpired) {
      sumValid += pts;
    }
  }

  const activityIndex90d = Math.max(0, Math.round(sum90d));
  const validBalance = Math.max(0, Math.round(sumValid));
  const lifetimePoints = Math.max(0, Math.round(lifetimePositive));
  const lvl = resolveActivityLevel(activityIndex90d);

  await db.prepare(`
    INSERT INTO customer_activity_summary (
      user_id, customer_id, activity_index_90d, valid_points_balance, lifetime_points, level_key, level_label, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      customer_id = COALESCE(excluded.customer_id, customer_activity_summary.customer_id),
      activity_index_90d = excluded.activity_index_90d,
      valid_points_balance = excluded.valid_points_balance,
      lifetime_points = excluded.lifetime_points,
      level_key = excluded.level_key,
      level_label = excluded.level_label,
      updated_at = excluded.updated_at
  `).run(
    resolved.userId,
    resolved.customerId,
    activityIndex90d,
    validBalance,
    lifetimePoints,
    lvl.level_key,
    lvl.level_label,
    nowIso
  );

  return {
    user_id: resolved.userId,
    customer_id: resolved.customerId,
    activity_index_90d: activityIndex90d,
    valid_points_balance: validBalance,
    lifetime_points: lifetimePoints,
    ...lvl,
    updated_at: nowIso
  };
}

export async function awardActivityPoints(db, {
  userId = null,
  customerId = null,
  restaurantId = null,
  reservationId = null,
  actionKey,
  targetKey,
  metadata = null,
  now = new Date()
} = {}) {
  await ensureActivityPointsSchema(db);
  const resolved = await resolveUserAndCustomer(db, { userId, customerId });
  if (!resolved.userId) return { awarded: false, points: 0, reason: 'no_user' };

  const rule = await db.prepare('SELECT * FROM activity_point_rules WHERE action_key=?').get(actionKey);
  if (!rule || Number(rule.active) !== 1) {
    return { awarded: false, points: 0, reason: 'rule_inactive' };
  }

  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const todayKey = nowIso.slice(0, 10);

  if (rule.max_per_day != null && Number(rule.max_per_day) > 0) {
    const cntRow = await db.prepare(`
      SELECT COUNT(*) AS c FROM customer_activity_ledger
      WHERE user_id=? AND action_key=? AND substr(created_at, 1, 10)=?
    `).get(resolved.userId, actionKey, todayKey);
    if (Number(cntRow?.c || 0) >= Number(rule.max_per_day)) {
      const summary = await recomputeCustomerActivitySummary(db, resolved.userId, { customerId: resolved.customerId, now: nowDate });
      return { awarded: false, points: 0, reason: 'daily_limit', summary };
    }
  }

  const baseTarget = String(targetKey || 'default').trim().slice(0, 160);
  let effectiveTargetKey = baseTarget;

  if (rule.cooldown_days != null && Number(rule.cooldown_days) > 0) {
    const cooldownMs = Number(rule.cooldown_days) * 86400 * 1000;
    const cutoffIso = new Date(nowMs - cooldownMs).toISOString();
    const bucket = Math.floor(nowMs / cooldownMs);
    effectiveTargetKey = `${baseTarget}:b${bucket}`;

    const recent = await db.prepare(`
      SELECT id FROM customer_activity_ledger
      WHERE user_id=? AND action_key=? AND (target_key=? OR target_key LIKE ?) AND created_at >= ?
      LIMIT 1
    `).get(resolved.userId, actionKey, effectiveTargetKey, `${baseTarget}:b%`, cutoffIso);
    if (recent) {
      const summary = await recomputeCustomerActivitySummary(db, resolved.userId, { customerId: resolved.customerId, now: nowDate });
      return { awarded: false, points: 0, reason: 'cooldown_active', summary };
    }
  }

  const existing = await db.prepare(`
    SELECT id FROM customer_activity_ledger
    WHERE user_id=? AND action_key=? AND target_key=?
    LIMIT 1
  `).get(resolved.userId, actionKey, effectiveTargetKey);
  if (existing) {
    const summary = await recomputeCustomerActivitySummary(db, resolved.userId, { customerId: resolved.customerId, now: nowDate });
    return { awarded: false, points: 0, reason: 'already_awarded', summary };
  }

  const points = Number(rule.points || 0);
  const expiresAt = points > 0 ? new Date(nowMs + 365 * 86400 * 1000).toISOString() : null;
  const id = randomUUID();

  try {
    await db.prepare(`
      INSERT INTO customer_activity_ledger (
        id, user_id, customer_id, restaurant_id, reservation_id,
        action_key, target_key, label, points, metadata_json, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      resolved.userId,
      resolved.customerId,
      restaurantId || null,
      reservationId || null,
      actionKey,
      effectiveTargetKey,
      rule.label,
      points,
      metadata ? JSON.stringify(metadata) : null,
      expiresAt,
      nowIso
    );
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      const summary = await recomputeCustomerActivitySummary(db, resolved.userId, { customerId: resolved.customerId, now: nowDate });
      return { awarded: false, points: 0, reason: 'already_awarded', summary };
    }
    throw err;
  }

  const summary = await recomputeCustomerActivitySummary(db, resolved.userId, { customerId: resolved.customerId, now: nowDate });
  return {
    awarded: true,
    id,
    action_key: actionKey,
    label: rule.label,
    points,
    expires_at: expiresAt,
    summary
  };
}

export async function getCustomerActivitySummary(db, userId, { customerId = null, now = new Date() } = {}) {
  return recomputeCustomerActivitySummary(db, userId, { customerId, now });
}

export async function getCustomerActivityReport(db, userId, { customerId = null, limit = 30, now = new Date() } = {}) {
  await ensureActivityPointsSchema(db);
  const resolved = await resolveUserAndCustomer(db, { userId, customerId });
  const summary = await recomputeCustomerActivitySummary(db, resolved.userId, { customerId: resolved.customerId, now });
  const rules = await db.prepare('SELECT action_key, label, points, max_per_day, cooldown_days FROM activity_point_rules WHERE active=1 ORDER BY points DESC, action_key ASC').all();
  const ledger = resolved.userId
    ? await db.prepare(`
        SELECT id, action_key, target_key, label, points, restaurant_id, reservation_id, expires_at, created_at
        FROM customer_activity_ledger
        WHERE user_id=?
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?
      `).all(resolved.userId, Math.max(1, Math.min(100, Number(limit) || 30)))
    : [];
  return { summary, rules, ledger, levels: ACTIVITY_LEVELS };
}

export async function getVisitActivitySummary(db, {
  userId = null,
  customerId = null,
  reservationId = null,
  restaurantId = null,
  runDate = null,
  now = new Date()
} = {}) {
  try {
    await ensureActivityPointsSchema(db);
    const resolved = await resolveUserAndCustomer(db, { userId, customerId });
    if (!resolved.userId) return { visitPointsEarned: 0, events: [], summary: null };

    let events = [];
    if (reservationId) {
      events = await db.prepare(`
        SELECT action_key, label, points, target_key, created_at
        FROM customer_activity_ledger
        WHERE user_id=? AND (
          reservation_id=?
          OR (restaurant_id=? AND substr(created_at, 1, 10)=?)
        )
        ORDER BY created_at ASC, rowid ASC
      `).all(resolved.userId, reservationId, restaurantId || '', runDate || '');
    } else if (restaurantId && runDate) {
      events = await db.prepare(`
        SELECT action_key, label, points, target_key, created_at
        FROM customer_activity_ledger
        WHERE user_id=? AND restaurant_id=? AND substr(created_at, 1, 10)=?
        ORDER BY created_at ASC, rowid ASC
      `).all(resolved.userId, restaurantId, runDate);
    }

    const visitPointsEarned = events.reduce((s, e) => s + Number(e.points || 0), 0);
    const summary = await recomputeCustomerActivitySummary(db, resolved.userId, { customerId: resolved.customerId, now });
    return { visitPointsEarned, events, summary };
  } catch {
    return { visitPointsEarned: 0, events: [], summary: null };
  }
}
