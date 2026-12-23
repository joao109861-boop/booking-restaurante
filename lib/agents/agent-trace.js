import { randomUUID } from 'node:crypto';
import { tableExists } from './staff-scope.js';

let traceSeqCounter = 0;

export const TRACE_CLASSIFICATIONS = new Set([
  'PROPOSITAL',
  'FALHA_SIMULADA',
  'OK',
  'ERRO_REAL'
]);

export async function ensureAgentTracesTable(db) {
  await db.exec(`CREATE TABLE IF NOT EXISTS agent_action_traces (
    id TEXT PRIMARY KEY,
    visit_id TEXT,
    restaurant_id TEXT,
    reservation_id TEXT,
    run_date TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    classification TEXT NOT NULL CHECK(classification IN ('PROPOSITAL', 'FALHA_SIMULADA', 'OK', 'ERRO_REAL')),
    action_name TEXT NOT NULL,
    route_info TEXT,
    http_status INTEGER,
    duration_ms INTEGER,
    detail TEXT,
    occurred_at TEXT NOT NULL,
    seq_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`);
  await db.exec('CREATE INDEX IF NOT EXISTS idx_agent_traces_visit ON agent_action_traces(visit_id, occurred_at, seq_order);');
  await db.exec('CREATE INDEX IF NOT EXISTS idx_agent_traces_rest_date ON agent_action_traces(restaurant_id, run_date, occurred_at);');
}

export async function recordAgentTrace(db, trace) {
  if (!db || !trace?.agentName || !trace?.actionName) return null;
  try {
    await ensureAgentTracesTable(db);
    const id = randomUUID();
    const classification = TRACE_CLASSIFICATIONS.has(trace.classification)
      ? trace.classification
      : 'OK';
    const occurredAt = trace.occurredAt instanceof Date
      ? trace.occurredAt.toISOString()
      : String(trace.occurredAt || new Date().toISOString());
    const runDate = String(trace.runDate || occurredAt.slice(0, 10));
    const seqOrder = ++traceSeqCounter;

    await db.prepare(`
      INSERT INTO agent_action_traces (
        id, visit_id, restaurant_id, reservation_id, run_date,
        agent_name, classification, action_name, route_info,
        http_status, duration_ms, detail, occurred_at, seq_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      trace.visitId || null,
      trace.restaurantId || null,
      trace.reservationId || null,
      runDate,
      String(trace.agentName),
      classification,
      String(trace.actionName).slice(0, 160),
      trace.routeInfo ? String(trace.routeInfo).slice(0, 180) : null,
      trace.httpStatus != null ? Number(trace.httpStatus) : null,
      trace.durationMs != null ? Math.round(Number(trace.durationMs)) : null,
      trace.detail ? String(trace.detail).slice(0, 320) : null,
      occurredAt,
      seqOrder
    );
    return id;
  } catch {
    return null;
  }
}

export async function getAgentTracesForVisit(db, {
  visitId = null,
  restaurantId = null,
  reservationId = null,
  runDate = null
} = {}) {
  if (!db || !(await tableExists(db, 'agent_action_traces'))) {
    return [];
  }

  if (visitId && restaurantId && runDate) {
    return await db.prepare(`
      SELECT * FROM agent_action_traces
      WHERE visit_id = ?
         OR (visit_id IS NULL AND restaurant_id = ? AND run_date = ?)
      ORDER BY occurred_at ASC, seq_order ASC, created_at ASC
    `).all(visitId, restaurantId, runDate);
  }

  if (visitId) {
    return await db.prepare(`
      SELECT * FROM agent_action_traces
      WHERE visit_id = ?
      ORDER BY occurred_at ASC, seq_order ASC, created_at ASC
    `).all(visitId);
  }

  if (reservationId) {
    return await db.prepare(`
      SELECT * FROM agent_action_traces
      WHERE reservation_id = ?
      ORDER BY occurred_at ASC, seq_order ASC, created_at ASC
    `).all(reservationId);
  }

  if (restaurantId && runDate) {
    return await db.prepare(`
      SELECT * FROM agent_action_traces
      WHERE restaurant_id = ? AND run_date = ?
      ORDER BY occurred_at ASC, seq_order ASC, created_at ASC
    `).all(restaurantId, runDate);
  }

  return [];
}

export async function deleteAgentTracesForVisit(db, { visitId = null } = {}) {
  if (!db || !visitId || !(await tableExists(db, 'agent_action_traces'))) {
    return 0;
  }
  const res = await db.prepare('DELETE FROM agent_action_traces WHERE visit_id=?').run(visitId);
  return Number(res?.changes || 0);
}
