import { randomUUID } from 'node:crypto';

function parseTimestampMs(value) {
  if (!value) return NaN;
  const raw = String(value).trim();
  if (!raw) return NaN;
  // SQLite CURRENT_TIMESTAMP vem como "YYYY-MM-DD HH:MM:SS" (UTC)
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw;
  return Date.parse(normalized);
}

function round1(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.round(n * 10) / 10);
}

export function computeElapsedMinutes(startedAt, now = new Date()) {
  const startMs = parseTimestampMs(startedAt);
  if (!Number.isFinite(startMs)) return 0;
  const nowMs = now instanceof Date ? now.getTime() : parseTimestampMs(now);
  if (!Number.isFinite(nowMs)) return 0;
  return round1((nowMs - startMs) / 60000);
}

export async function ensureTableCleaningSchema(db) {
  await db.exec(`
CREATE TABLE IF NOT EXISTS table_cleaning_logs (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  previous_session_id TEXT REFERENCES table_sessions(id) ON DELETE SET NULL,
  trigger_source TEXT NOT NULL DEFAULT 'checkout' CHECK(trigger_source IN ('checkout','table_switch','manual_release')),
  status TEXT NOT NULL DEFAULT 'cleaning' CHECK(status IN ('cleaning','completed')),
  started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT,
  duration_min REAL,
  cleaned_by_waiter_id TEXT REFERENCES waiters(id) ON DELETE SET NULL,
  cleaned_by_waiter_name TEXT,
  completion_reason TEXT CHECK(completion_reason IN ('waiter','auto_timeout','checkin_override','manual_release')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_cleaning_logs_rest_status ON table_cleaning_logs(restaurant_id, status, started_at);
CREATE INDEX IF NOT EXISTS idx_cleaning_logs_table_status ON table_cleaning_logs(table_id, status);
CREATE INDEX IF NOT EXISTS idx_cleaning_logs_rest_started ON table_cleaning_logs(restaurant_id, started_at);
`);
}

export async function startTableCleaning(db, {
  restaurantId,
  tableId,
  previousSessionId = null,
  triggerSource = 'checkout',
  now = new Date(),
  recordOperationalEvent = null
}) {
  if (!restaurantId || !tableId) return null;

  const existing = await db.prepare(`
    SELECT * FROM table_cleaning_logs
    WHERE table_id = ? AND status = 'cleaning'
    ORDER BY started_at DESC
    LIMIT 1
  `).get(tableId);

  const startedAtIso = now instanceof Date ? now.toISOString() : String(now);
  await db.prepare(`
    UPDATE restaurant_tables
    SET current_status = 'cleaning',
        current_reservation_id = NULL,
        draft_cart_json = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(tableId);

  if (existing) return existing;

  const allowedTriggers = new Set(['checkout', 'table_switch', 'manual_release']);
  const safeTrigger = allowedTriggers.has(triggerSource) ? triggerSource : 'checkout';
  const id = randomUUID();

  await db.prepare(`
    INSERT INTO table_cleaning_logs (
      id, restaurant_id, table_id, previous_session_id,
      trigger_source, status, started_at
    ) VALUES (?, ?, ?, ?, ?, 'cleaning', ?)
  `).run(id, restaurantId, tableId, previousSessionId || null, safeTrigger, startedAtIso);

  if (typeof recordOperationalEvent === 'function') {
    await recordOperationalEvent(db, {
      event_type: 'table_cleaning_started',
      restaurant_id: restaurantId,
      table_id: tableId,
      table_session_id: previousSessionId || null,
      metadata: { cleaning_log_id: id, trigger_source: safeTrigger }
    }).catch(() => {});
  }

  return await db.prepare('SELECT * FROM table_cleaning_logs WHERE id = ?').get(id);
}

export async function completeTableCleaning(db, {
  restaurantId,
  tableId,
  waiterId = null,
  waiterName = null,
  completionReason = 'waiter',
  setTableStatus = 'available',
  now = new Date(),
  recordOperationalEvent = null
}) {
  if (!tableId) return { completed: false, log: null, duration_min: null, table_status: null };

  const allowedReasons = new Set(['waiter', 'auto_timeout', 'checkin_override', 'manual_release']);
  const safeReason = allowedReasons.has(completionReason) ? completionReason : 'waiter';
  const completedAtIso = now instanceof Date ? now.toISOString() : String(now);

  const openLogs = await db.prepare(`
    SELECT * FROM table_cleaning_logs
    WHERE table_id = ? AND status = 'cleaning'
    ORDER BY started_at DESC
  `).all(tableId);

  let primaryLog = null;
  let durationMin = null;

  for (const log of openLogs) {
    const dur = computeElapsedMinutes(log.started_at, completedAtIso);
    await db.prepare(`
      UPDATE table_cleaning_logs
      SET status = 'completed',
          completed_at = ?,
          duration_min = ?,
          cleaned_by_waiter_id = ?,
          cleaned_by_waiter_name = ?,
          completion_reason = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(completedAtIso, dur, waiterId || null, waiterName || null, safeReason, log.id);

    if (!primaryLog) {
      primaryLog = {
        ...log,
        status: 'completed',
        completed_at: completedAtIso,
        duration_min: dur,
        cleaned_by_waiter_id: waiterId || null,
        cleaned_by_waiter_name: waiterName || null,
        completion_reason: safeReason
      };
      durationMin = dur;
    }
  }

  if (setTableStatus !== null) {
    if (setTableStatus === 'available') {
      await db.prepare(`
        UPDATE restaurant_tables
        SET current_status = 'available', updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND current_status = 'cleaning'
      `).run(tableId);
    } else {
      await db.prepare(`
        UPDATE restaurant_tables
        SET current_status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(setTableStatus, tableId);
    }
  }

  const currentTable = await db.prepare('SELECT current_status, restaurant_id FROM restaurant_tables WHERE id = ?').get(tableId);
  const restId = restaurantId || currentTable?.restaurant_id || primaryLog?.restaurant_id || null;

  if (typeof recordOperationalEvent === 'function' && restId && openLogs.length > 0) {
    await recordOperationalEvent(db, {
      event_type: 'table_cleaning_completed',
      restaurant_id: restId,
      table_id: tableId,
      waiter_id: waiterId || null,
      metadata: {
        cleaning_log_id: primaryLog?.id || null,
        duration_min: durationMin,
        completion_reason: safeReason,
        cleaned_by_waiter_name: waiterName || null
      }
    }).catch(() => {});

    if (setTableStatus === 'available' && currentTable?.current_status === 'available') {
      await recordOperationalEvent(db, {
        event_type: 'table_available',
        restaurant_id: restId,
        table_id: tableId
      }).catch(() => {});
    }
  }

  return {
    completed: openLogs.length > 0,
    log: primaryLog,
    duration_min: durationMin,
    table_status: currentTable?.current_status || null
  };
}

export async function sweepExpiredTableCleanings(db, {
  restaurantId = null,
  now = new Date(),
  recordOperationalEvent = null
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : parseTimestampMs(now);
  if (!Number.isFinite(nowMs)) return { autoReleasedCount: 0, releasedTableIds: [] };

  let openLogs = [];
  try {
    if (restaurantId) {
      openLogs = await db.prepare(`
        SELECT l.id, l.restaurant_id, l.table_id, l.started_at,
               COALESCE(ps.cleaning_buffer_min, 15) AS buffer_min
        FROM table_cleaning_logs l
        LEFT JOIN restaurant_pulse_settings ps ON ps.restaurant_id = l.restaurant_id
        WHERE l.restaurant_id = ? AND l.status = 'cleaning'
      `).all(restaurantId);
    } else {
      openLogs = await db.prepare(`
        SELECT l.id, l.restaurant_id, l.table_id, l.started_at,
               COALESCE(ps.cleaning_buffer_min, 15) AS buffer_min
        FROM table_cleaning_logs l
        LEFT JOIN restaurant_pulse_settings ps ON ps.restaurant_id = l.restaurant_id
        WHERE l.status = 'cleaning'
      `).all();
    }
  } catch {
    return { autoReleasedCount: 0, releasedTableIds: [] };
  }

  const releasedTableIds = [];
  let autoReleasedCount = 0;
  const loggedTableIds = new Set();

  for (const row of openLogs) {
    loggedTableIds.add(row.table_id);
    const bufferMin = Math.max(1, Number(row.buffer_min ?? 15));
    const startedMs = parseTimestampMs(row.started_at);
    if (!Number.isFinite(startedMs)) continue;
    const elapsedMin = (nowMs - startedMs) / 60000;
    if (elapsedMin >= bufferMin) {
      const res = await completeTableCleaning(db, {
        restaurantId: row.restaurant_id,
        tableId: row.table_id,
        waiterId: null,
        waiterName: 'auto_timeout',
        completionReason: 'auto_timeout',
        setTableStatus: 'available',
        now,
        recordOperationalEvent
      });
      if (res.completed || res.table_status === 'available') {
        autoReleasedCount += 1;
        releasedTableIds.push(row.table_id);
      }
    }
  }

  // Mesas órfãs marcadas como 'cleaning' sem log aberto: cria log ou libera se updated_at já expirou
  try {
    const orphanTables = restaurantId
      ? await db.prepare(`
          SELECT t.id, t.restaurant_id, t.updated_at, COALESCE(ps.cleaning_buffer_min, 15) AS buffer_min
          FROM restaurant_tables t
          LEFT JOIN restaurant_pulse_settings ps ON ps.restaurant_id = t.restaurant_id
          WHERE t.restaurant_id = ? AND t.current_status = 'cleaning'
        `).all(restaurantId)
      : await db.prepare(`
          SELECT t.id, t.restaurant_id, t.updated_at, COALESCE(ps.cleaning_buffer_min, 15) AS buffer_min
          FROM restaurant_tables t
          LEFT JOIN restaurant_pulse_settings ps ON ps.restaurant_id = t.restaurant_id
          WHERE t.current_status = 'cleaning'
        `).all();

    for (const t of orphanTables) {
      if (loggedTableIds.has(t.id)) continue;
      const bufferMin = Math.max(1, Number(t.buffer_min ?? 15));
      const updatedMs = parseTimestampMs(t.updated_at);
      if (Number.isFinite(updatedMs) && (nowMs - updatedMs) / 60000 >= bufferMin) {
        await db.prepare("UPDATE restaurant_tables SET current_status='available', updated_at=CURRENT_TIMESTAMP WHERE id=? AND current_status='cleaning'").run(t.id);
        autoReleasedCount += 1;
        releasedTableIds.push(t.id);
      } else {
        await startTableCleaning(db, {
          restaurantId: t.restaurant_id,
          tableId: t.id,
          triggerSource: 'manual_release',
          now: Number.isFinite(updatedMs) ? new Date(updatedMs) : now
        });
      }
    }
  } catch {}

  return { autoReleasedCount, releasedTableIds };
}

export async function listActiveCleaningByTable(db, restaurantId) {
  const map = new Map();
  if (!restaurantId) return map;
  try {
    const rows = await db.prepare(`
      SELECT id, table_id, previous_session_id, trigger_source, started_at
      FROM table_cleaning_logs
      WHERE restaurant_id = ? AND status = 'cleaning'
      ORDER BY started_at DESC
    `).all(restaurantId);
    for (const r of rows) {
      if (!map.has(r.table_id)) map.set(r.table_id, r);
    }
  } catch {}
  return map;
}
