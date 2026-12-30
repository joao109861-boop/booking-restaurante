/**
 * Política e rotinas de No-Show (liberação automática de mesas), alertas de overstay
 * e higienização de reservas/check-ins de dias anteriores.
 */

import { awardActivityPoints } from '../customers/activity-points.js';

export const DEFAULT_NO_SHOW_POLICY = {
  no_show_auto_release_enabled: 1,
  no_show_grace_confirmed_min: 15,
  no_show_grace_on_the_way_min: 30,
  no_show_grace_deposit_paid_min: 60,
  no_show_warning_lead_min: 5
};

function clampInt(value, fallback, min, max) {
  if (value === null || value === undefined || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function normalizeNoShowPolicy(settings = null) {
  const src = settings || {};
  const enabledRaw = src.no_show_auto_release_enabled;
  const enabled = enabledRaw === undefined || enabledRaw === null
    ? DEFAULT_NO_SHOW_POLICY.no_show_auto_release_enabled
    : (Number(enabledRaw) === 0 || enabledRaw === false ? 0 : 1);

  return {
    no_show_auto_release_enabled: enabled,
    no_show_grace_confirmed_min: clampInt(src.no_show_grace_confirmed_min, DEFAULT_NO_SHOW_POLICY.no_show_grace_confirmed_min, 5, 180),
    no_show_grace_on_the_way_min: clampInt(src.no_show_grace_on_the_way_min, DEFAULT_NO_SHOW_POLICY.no_show_grace_on_the_way_min, 5, 240),
    no_show_grace_deposit_paid_min: clampInt(src.no_show_grace_deposit_paid_min, DEFAULT_NO_SHOW_POLICY.no_show_grace_deposit_paid_min, 5, 360),
    no_show_warning_lead_min: clampInt(src.no_show_warning_lead_min, DEFAULT_NO_SHOW_POLICY.no_show_warning_lead_min, 1, 60)
  };
}

/**
 * Converte um instante UTC para data/hora local do restaurante em minutos epoch virtuais.
 */
export function getLocalDateTimeParts(timezone = 'America/Asuncion', nowDate = new Date()) {
  const tz = timezone || 'America/Asuncion';
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(nowDate);
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(nowDate);
  }

  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }

  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  let hour = Number(map.hour);
  if (hour === 24) hour = 0;
  const minute = Number(map.minute);

  const dateStr = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const epochMinutes = Math.floor(Date.UTC(year, month - 1, day, hour, minute) / 60000);

  return { dateStr, hour, minute, epochMinutes };
}

export function parseReservationEpochMinutes(dateStr, timeStr) {
  if (!dateStr || !timeStr) return null;
  const dMatch = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tMatch = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!dMatch || !tMatch) return null;

  const year = Number(dMatch[1]);
  const month = Number(dMatch[2]);
  const day = Number(dMatch[3]);
  const hour = Number(tMatch[1]);
  const minute = Number(tMatch[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;

  return Math.floor(Date.UTC(year, month - 1, day, hour, minute) / 60000);
}

export function getEffectiveGraceMinutes(reservation, policy = DEFAULT_NO_SHOW_POLICY) {
  const norm = normalizeNoShowPolicy(policy);
  let base = norm.no_show_grace_confirmed_min;
  if (reservation?.deposit_status === 'paid') {
    base = norm.no_show_grace_deposit_paid_min;
  } else if (reservation?.status === 'on_the_way') {
    base = norm.no_show_grace_on_the_way_min;
  }
  const extra = Math.max(0, Number(reservation?.grace_extension_min || 0));
  return base + extra;
}

/**
 * Marca uma reserva como no_show de forma idempotente, libera mesas reservadas,
 * cancela pedidos antecipados pendentes e atualiza métricas/notificação.
 */
export async function releaseReservationAsNoShow(
  db,
  reservation,
  { reason = 'auto_no_show', notifyCustomer = null, recordOperationalEvent = null } = {}
) {
  if (!reservation?.id) return { released: false, releasedTables: 0 };

  const upd = await db.prepare(`
    UPDATE reservations
    SET status = 'no_show', updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status IN ('confirmed', 'on_the_way')
  `).run(reservation.id);

  if (!upd.changes) {
    return { released: false, releasedTables: 0 };
  }

  const tablesToRelease = await db.prepare(`
    SELECT id FROM restaurant_tables
    WHERE current_reservation_id = ? AND current_status = 'reserved'
  `).all(reservation.id);

  await db.prepare(`
    UPDATE restaurant_tables
    SET current_status = 'available', current_reservation_id = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE current_reservation_id = ? AND current_status = 'reserved'
  `).run(reservation.id);

  await db.prepare(`
    UPDATE table_orders
    SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
    WHERE reservation_id = ? AND origin = 'advance' AND status = 'pending'
  `).run(reservation.id);

  await db.prepare(`
    UPDATE reservation_checkin_requests
    SET status = 'expired', resolved_at = CURRENT_TIMESTAMP
    WHERE reservation_id = ? AND status = 'pending'
  `).run(reservation.id);

  // Encerra sessões de mesa abertas para esta reserva (ex.: criadas pelo prato antecipado),
  // evitando que sejam reaproveitadas pelo próximo cliente da mesa.
  try {
    await db.prepare(`
      UPDATE table_sessions
      SET status = 'closed', departed_at = COALESCE(departed_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP
      WHERE reservation_id = ? AND status IN ('open','bill_requested','paid')
    `).run(reservation.id);
  } catch {}

  if (reservation.customer_id) {
    try {
      await db.prepare(`
        UPDATE customer_metrics
        SET no_show_count = no_show_count + 1, updated_at = CURRENT_TIMESTAMP
        WHERE customer_id = ?
      `).run(reservation.customer_id);
    } catch {}

    try {
      await awardActivityPoints(db, {
        customerId: reservation.customer_id,
        restaurantId: reservation.restaurant_id,
        reservationId: reservation.id,
        actionKey: 'no_show_penalty',
        targetKey: `res:${reservation.id}`
      });
    } catch {}

    if (typeof notifyCustomer === 'function') {
      try {
        await notifyCustomer(db, reservation.customer_id, {
          category: 'reservation_no_show',
          title: 'Reserva encerrada por não comparecimento',
          body: `Sua reserva para ${reservation.reservation_date} às ${reservation.reservation_time} expirou após a tolerância e a mesa foi liberada.`,
          linkUrl: '/conta.html#reservas',
          channels: ['in_app']
        });
      } catch {}
    }
  }

  if (typeof recordOperationalEvent === 'function') {
    try {
      await recordOperationalEvent(db, {
        event_type: 'reservation_no_show',
        restaurant_id: reservation.restaurant_id,
        reservation_id: reservation.id,
        metadata: { reason }
      });
      for (const tbl of tablesToRelease) {
        await recordOperationalEvent(db, {
          event_type: 'table_available',
          restaurant_id: reservation.restaurant_id,
          table_id: tbl.id,
          reservation_id: reservation.id,
          metadata: { reason }
        });
      }
    } catch {}
  }

  return { released: true, releasedTables: tablesToRelease.length };
}

/**
 * Varredura sob demanda (lazy sweep): libera mesas de reservas confirmed/on_the_way
 * que ultrapassaram a tolerância configurada. Nunca libera reservas em checked_in.
 */
export async function processNoShowReservations(
  db,
  { restaurantId = null, nowDate = new Date(), notifyCustomer = null, recordOperationalEvent = null } = {}
) {
  const params = [];
  const restFilter = restaurantId ? 'AND r.restaurant_id = ?' : '';
  if (restaurantId) params.push(restaurantId);

  const candidates = await db.prepare(`
    SELECT r.*, rest.timezone,
           ps.no_show_auto_release_enabled,
           ps.no_show_grace_confirmed_min,
           ps.no_show_grace_on_the_way_min,
           ps.no_show_grace_deposit_paid_min,
           ps.no_show_warning_lead_min
    FROM reservations r
    JOIN restaurants rest ON rest.id = r.restaurant_id
    LEFT JOIN restaurant_pulse_settings ps ON ps.restaurant_id = r.restaurant_id
    WHERE r.status IN ('confirmed', 'on_the_way')
    ${restFilter}
  `).all(...params);

  let releasedCount = 0;
  let releasedTablesCount = 0;
  const tzCache = new Map();

  for (const r of candidates) {
    const policy = normalizeNoShowPolicy(r);
    if (!policy.no_show_auto_release_enabled) continue;

    const tz = r.timezone || 'America/Asuncion';
    let nowLocal = tzCache.get(tz);
    if (!nowLocal) {
      nowLocal = getLocalDateTimeParts(tz, nowDate);
      tzCache.set(tz, nowLocal);
    }

    const resEpoch = parseReservationEpochMinutes(r.reservation_date, r.reservation_time);
    if (resEpoch === null) continue;

    const elapsedMin = nowLocal.epochMinutes - resEpoch;
    const graceMin = getEffectiveGraceMinutes(r, policy);

    if (elapsedMin >= graceMin) {
      const outcome = await releaseReservationAsNoShow(db, r, {
        reason: 'auto_no_show',
        notifyCustomer,
        recordOperationalEvent
      });
      if (outcome.released) {
        releasedCount += 1;
        releasedTablesCount += outcome.releasedTables;
      }
    }
  }

  return { checked: candidates.length, releasedCount, releasedTablesCount };
}

/**
 * Monta alertas visuais para o painel da Recepção:
 *  - no_show_warning: reservas confirmed/on_the_way em atraso dentro da tolerância
 *  - overstay_table: mesas ocupadas/conta acima da duração prevista ou de dias anteriores (somente alerta)
 */
export function buildReceptionReservationAlerts(reservations = [], tables = [], policy = DEFAULT_NO_SHOW_POLICY, timezone = 'America/Asuncion', nowDate = new Date()) {
  const normPolicy = normalizeNoShowPolicy(policy);
  const nowLocal = getLocalDateTimeParts(timezone, nowDate);
  const alerts = [];
  const reservationMetaById = {};

  for (const r of reservations) {
    const resEpoch = parseReservationEpochMinutes(r.reservation_date, r.reservation_time);
    if (resEpoch === null) continue;

    const elapsedMin = nowLocal.epochMinutes - resEpoch;
    const graceMin = getEffectiveGraceMinutes(r, normPolicy);
    const remainingMin = graceMin - elapsedMin;

    reservationMetaById[r.id] = {
      delay_min: Math.max(0, elapsedMin),
      grace_min: graceMin,
      remaining_grace_min: Math.max(0, remainingMin)
    };

    if ((r.status === 'confirmed' || r.status === 'on_the_way') && elapsedMin > 0 && remainingMin > 0) {
      const urgent = remainingMin <= normPolicy.no_show_warning_lead_min;
      const tableLabel = r.assigned_tables ? `Mesa ${r.assigned_tables}` : 'Sem mesa';
      alerts.push({
        type: 'no_show_warning',
        urgent,
        reservation_id: r.id,
        customer_name: r.customer_name,
        assigned_tables: r.assigned_tables || null,
        elapsed_min: elapsedMin,
        remaining_min: remainingMin,
        grace_min: graceMin,
        message: `${urgent ? '⚠️ URGENTE: ' : ''}Reserva de ${r.customer_name} (${tableLabel}) com ${elapsedMin} min de atraso — libera em ${remainingMin} min`
      });
    }
  }

  const defaultDuration = clampInt(policy?.default_duration_min, 90, 30, 480);
  for (const t of tables) {
    if (t.current_status !== 'occupied' && t.current_status !== 'bill_requested') continue;
    if (!t.reservation_date || !t.reservation_time) continue;

    const resEpoch = parseReservationEpochMinutes(t.reservation_date, t.reservation_time);
    if (resEpoch === null) continue;

    const duration = clampInt(t.expected_duration_min, defaultDuration, 30, 480);
    const elapsedMin = nowLocal.epochMinutes - resEpoch;
    const isPastDay = t.reservation_date < nowLocal.dateStr;

    if (isPastDay || elapsedMin > duration) {
      const overtimeMin = Math.max(0, elapsedMin - duration);
      const dateFmt = t.reservation_date.split('-').reverse().slice(0, 2).join('/');
      alerts.push({
        type: 'overstay_table',
        table_id: t.id,
        table_code: t.table_code,
        reservation_id: t.current_reservation_id || null,
        customer_name: t.customer_name || 'Cliente na mesa',
        reservation_date: t.reservation_date,
        reservation_time: t.reservation_time,
        overtime_min: overtimeMin,
        is_past_day: isPastDay,
        message: isPastDay
          ? `⏰ Mesa ${t.table_code} segue aberta desde ${dateFmt} às ${t.reservation_time} (${t.customer_name || 'Cliente'}) — verifique e libere manualmente.`
          : `⏰ Mesa ${t.table_code} acima do tempo previsto (+${overtimeMin} min · ${t.customer_name || 'Cliente'}) — verifique e libere manualmente.`
      });
    }
  }

  return { alerts, reservationMetaById };
}

/**
 * Remove reservas e check-ins de dias anteriores a hoje (no timezone de cada restaurante),
 * liberando mesas presas e recalculando métricas, preservando reservas de hoje e futuras.
 */
export async function cleanupPastReservationsAndCheckins(db, { restaurantId = null, nowDate = new Date() } = {}) {
  const restParams = [];
  let restSql = 'SELECT id, timezone FROM restaurants';
  if (restaurantId) {
    restSql += ' WHERE id = ?';
    restParams.push(restaurantId);
  }
  const restaurants = await db.prepare(restSql).all(...restParams);

  const pastReservationIds = [];
  const affectedCustomerIds = new Set();
  const todayByRestaurant = new Map();

  for (const rest of restaurants) {
    const todayStr = getLocalDateTimeParts(rest.timezone || 'America/Asuncion', nowDate).dateStr;
    todayByRestaurant.set(rest.id, todayStr);

    const oldRows = await db.prepare(`
      SELECT id, customer_id FROM reservations
      WHERE restaurant_id = ? AND reservation_date < ?
    `).all(rest.id, todayStr);

    for (const r of oldRows) {
      pastReservationIds.push(r.id);
      if (r.customer_id) affectedCustomerIds.add(r.customer_id);
    }
  }

  let releasedTables = 0;
  let cleanedSessions = 0;

  for (const resId of pastReservationIds) {
    const tblUpd = await db.prepare(`
      UPDATE restaurant_tables
      SET current_status = 'available', current_reservation_id = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE current_reservation_id = ?
    `).run(resId);
    releasedTables += Number(tblUpd.changes || 0);

    const oldOrders = await db.prepare('SELECT id FROM table_orders WHERE reservation_id = ?').all(resId);
    for (const ord of oldOrders) {
      try {
        await db.prepare('DELETE FROM kds_station_tasks WHERE order_id = ?').run(ord.id);
      } catch {}
      await db.prepare('DELETE FROM table_order_items WHERE order_id = ?').run(ord.id);
    }
    await db.prepare('DELETE FROM table_orders WHERE reservation_id = ?').run(resId);
    await db.prepare('DELETE FROM table_payments WHERE reservation_id = ?').run(resId);
    await db.prepare('DELETE FROM waiter_calls WHERE reservation_id = ?').run(resId);

    try {
      const sessDel = await db.prepare('DELETE FROM table_sessions WHERE reservation_id = ?').run(resId);
      cleanedSessions += Number(sessDel.changes || 0);
    } catch {}

    await db.prepare('DELETE FROM reservations WHERE id = ?').run(resId);
  }

  // Higieniza também sessões abertas órfãs (sem reserva futura vinculada) de dias anteriores
  for (const [rId, todayStr] of todayByRestaurant.entries()) {
    try {
      const orphanSessions = await db.prepare(`
        SELECT s.id, s.table_id
        FROM table_sessions s
        WHERE s.restaurant_id = ?
          AND s.status IN ('open', 'bill_requested', 'paid', 'cleaning')
          AND substr(s.opened_at, 1, 10) < ?
          AND (s.reservation_id IS NULL OR NOT EXISTS (SELECT 1 FROM reservations r WHERE r.id = s.reservation_id))
      `).all(rId, todayStr);

      for (const s of orphanSessions) {
        await db.prepare('DELETE FROM table_sessions WHERE id = ?').run(s.id);
        cleanedSessions += 1;
        if (s.table_id) {
          const tblRel = await db.prepare(`
            UPDATE restaurant_tables
            SET current_status = 'available', current_reservation_id = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND current_reservation_id IS NULL AND current_status != 'available'
          `).run(s.table_id);
          releasedTables += Number(tblRel.changes || 0);
        }
      }
    } catch {}
  }

  // Recalcula métricas dos clientes afetados com base nas reservas remanescentes
  for (const custId of affectedCustomerIds) {
    try {
      const stats = await db.prepare(`
        SELECT
          COUNT(*) AS total_res,
          SUM(CASE WHEN status = 'checked_in' OR checked_in_at IS NOT NULL THEN 1 ELSE 0 END) AS total_checkins,
          SUM(CASE WHEN status = 'no_show' THEN 1 ELSE 0 END) AS total_noshows,
          COUNT(DISTINCT CASE WHEN status IN ('checked_in','completed') OR checked_in_at IS NOT NULL THEN restaurant_id END) AS total_visited
        FROM reservations
        WHERE customer_id = ?
      `).get(custId);

      await db.prepare(`
        UPDATE customer_metrics
        SET reservations_count = ?,
            checkins_count = ?,
            no_show_count = ?,
            restaurants_visited = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE customer_id = ?
      `).run(
        Number(stats?.total_res || 0),
        Number(stats?.total_checkins || 0),
        Number(stats?.total_noshows || 0),
        Number(stats?.total_visited || 0),
        custId
      );
    } catch {}
  }

  const countParams = [];
  let countSql = 'SELECT COUNT(*) AS c FROM reservations';
  if (restaurantId) {
    countSql += ' WHERE restaurant_id = ?';
    countParams.push(restaurantId);
  }
  const preservedRow = await db.prepare(countSql).get(...countParams);

  return {
    deleted_reservations: pastReservationIds.length,
    released_tables: releasedTables,
    cleaned_sessions: cleanedSessions,
    preserved_reservations: Number(preservedRow?.c || 0)
  };
}
