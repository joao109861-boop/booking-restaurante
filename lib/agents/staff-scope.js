export function getAsuncionDateTimeParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Asuncion',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date);

  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }

  let hour = Number(map.hour);
  if (hour === 24) hour = 0;
  const minute = Number(map.minute);
  const dateKey = `${map.year}-${map.month}-${map.day}`;
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

  return {
    dateKey,
    hour,
    minute,
    timeStr,
    minutesOfDay: hour * 60 + minute
  };
}

export function isWithinStaffOperatingHours(now = new Date(), { startHour = 19, endHour = 1 } = {}) {
  const { hour } = getAsuncionDateTimeParts(now);
  return hour >= startHour || hour < endHour;
}

export function normalizeBaseUrl(rawUrl, fallback = 'https://restaurante-eight-kappa.vercel.app') {
  const cleaned = String(rawUrl || fallback).trim();
  return cleaned.replace(/\/+$/, '') || fallback;
}

export function parseTimestampMs(raw) {
  if (!raw) return NaN;
  if (raw instanceof Date) return raw.getTime();
  const s = String(raw).trim();
  if (!s) return NaN;
  const iso = s.includes('T') ? s : `${s.replace(' ', 'T')}Z`;
  return Date.parse(iso);
}

export async function tableExists(db, tableName) {
  const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tableName);
  return Boolean(row);
}

export async function getTableColumns(db, tableName) {
  const rows = await db.prepare(`PRAGMA table_info(${tableName})`).all();
  return new Set(rows.map(r => r.name));
}

export async function staffApiRequest(fetchFn, url, init = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timeout após ${timeoutMs}ms ao acessar ${url}`));
  }, timeoutMs);

  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    return { res, status: res.status, ok: res.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Descobre os restaurantes elegíveis para atuação dos agentes kds-agent e waiter-agent.
 * Regra estrita:
 *  - Somente restaurantes demo (`%-demo-%`) OU vinculados a `user_booking_visits` na data.
 *  - Somente quando houver reserva confirmada/ativa hoje (ou visita ativa / pedido aberto /
 *    chamado pendente / sessão de mesa recém-fechada aguardando limpeza).
 */
export async function findEligibleStaffRestaurants(db, dateKey, { restaurantIds = null } = {}) {
  const candidates = new Map();
  const filterSet = Array.isArray(restaurantIds) && restaurantIds.length
    ? new Set(restaurantIds.filter(Boolean))
    : null;

  const addCandidate = (row, reason) => {
    if (!row?.id) return;
    if (filterSet && !filterSet.has(row.id)) return;
    const existing = candidates.get(row.id);
    if (existing) {
      if (reason && !existing.reasons.includes(reason)) existing.reasons.push(reason);
      if (row.booking_index != null && existing.bookingIndex == null) {
        existing.bookingIndex = Number(row.booking_index);
      }
      if (row.visit_id && !existing.visitIds.includes(row.visit_id)) {
        existing.visitIds.push(row.visit_id);
      }
      if (row.slug && !existing.slug) existing.slug = row.slug;
      if (row.name && !existing.name) existing.name = row.name;
      return;
    }
    candidates.set(row.id, {
      id: row.id,
      slug: row.slug || null,
      name: row.name || row.slug || row.id,
      bookingIndex: row.booking_index != null ? Number(row.booking_index) : null,
      visitIds: row.visit_id ? [row.visit_id] : [],
      reasons: reason ? [reason] : []
    });
  };

  if (await tableExists(db, 'user_booking_visits')) {
    const activeVisits = await db.prepare(`
      SELECT id AS visit_id, restaurant_id AS id, restaurant_slug AS slug, restaurant_name AS name, booking_index, booking_type, status, phase
      FROM user_booking_visits
      WHERE run_date = ?
        AND restaurant_id IS NOT NULL
        AND booking_type = 'full_visit'
        AND status = 'active'
      ORDER BY booking_index ASC
    `).all(dateKey);
    for (const v of activeVisits) {
      addCandidate(v, 'active_user_booking_visit');
    }

    // Visitas concluídas recentemente hoje podem ainda precisar de limpeza de mesa / fechamento de turno
    const completedVisits = await db.prepare(`
      SELECT id AS visit_id, restaurant_id AS id, restaurant_slug AS slug, restaurant_name AS name, booking_index
      FROM user_booking_visits
      WHERE run_date = ?
        AND restaurant_id IS NOT NULL
        AND booking_type = 'full_visit'
        AND status = 'completed'
      ORDER BY booking_index ASC
    `).all(dateKey);

    if (completedVisits.length && await tableExists(db, 'table_cleaning_logs')) {
      for (const cv of completedVisits) {
        const needsClean = await db.prepare(`
          SELECT 1 FROM table_cleaning_logs
          WHERE restaurant_id = ? AND status = 'cleaning'
          LIMIT 1
        `).get(cv.id);
        if (needsClean) {
          addCandidate(cv, 'pending_table_cleaning');
        }
      }
    }
    if (completedVisits.length && await tableExists(db, 'restaurant_tables')) {
      const tblCols = await getTableColumns(db, 'restaurant_tables');
      if (tblCols.has('current_status')) {
        for (const cv of completedVisits) {
          const needsCleanTbl = await db.prepare(`
            SELECT 1 FROM restaurant_tables
            WHERE restaurant_id = ? AND current_status = 'cleaning'
            LIMIT 1
          `).get(cv.id);
          if (needsCleanTbl) {
            addCandidate(cv, 'pending_table_cleaning');
          }
        }
      }
    }

    if (completedVisits.length && await tableExists(db, 'waiter_shifts')) {
      for (const cv of completedVisits) {
        const openShift = await db.prepare(`
          SELECT 1 FROM waiter_shifts
          WHERE restaurant_id = ? AND substr(started_at, 1, 10) = ?
            AND ended_at IS NULL
          LIMIT 1
        `).get(cv.id, dateKey);
        if (openShift) {
          addCandidate(cv, 'open_waiter_shift');
        }
      }
    }
  }

  // Também inclui restaurantes demo (-demo-) com reservas confirmadas/ativas hoje
  if (await tableExists(db, 'restaurants') && await tableExists(db, 'reservations')) {
    const demoWithReservations = await db.prepare(`
      SELECT DISTINCT r.id, r.slug, r.name
      FROM restaurants r
      JOIN reservations res ON res.restaurant_id = r.id
      WHERE r.slug LIKE '%-demo-%'
        AND res.reservation_date = ?
        AND res.status IN ('confirmed', 'on_the_way', 'checked_in')
        AND COALESCE(res.special_notes, '') NOT LIKE '%[NO-SHOW-TEST]%'
    `).all(dateKey);
    for (const r of demoWithReservations) {
      addCandidate(r, 'demo_confirmed_reservation');
    }
  }

  return [...candidates.values()];
}
