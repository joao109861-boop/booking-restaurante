import { randomInt, randomUUID } from 'node:crypto';
import { createDatabase } from '../../db-adapter.js';
import { recordAgentTrace } from './agent-trace.js';
import { evaluateAgentGate } from './agent-control.js';
import { confirmPartialPayment } from '../table-partial-payments.js';
import {
  findEligibleStaffRestaurants,
  getAsuncionDateTimeParts,
  getTableColumns,
  isWithinStaffOperatingHours,
  normalizeBaseUrl,
  parseTimestampMs,
  staffApiRequest,
  tableExists
} from './staff-scope.js';

export const DEFAULT_WAITER_BASE_URL = 'https://restaurante-eight-kappa.vercel.app';
export const DEFAULT_WAITER_ATTEND_DELAY_MIN = 2;

function addMinutesIso(baseDate, minutes) {
  return new Date(baseDate.getTime() + minutes * 60 * 1000).toISOString();
}

async function ensureWaiterAssignedForActiveVisit(db, {
  baseUrl,
  rest,
  dateKey,
  now,
  fetchFn,
  timeoutMs
}) {
  if (!(await tableExists(db, 'waiters'))) {
    return { waiterId: null, waiterName: null, shiftId: null, assignedNow: false };
  }

  const waiterCols = await getTableColumns(db, 'waiters');
  const orderBy = waiterCols.has('code') ? 'code, name' : 'name';
  const waiters = await db
    .prepare(`SELECT id, name FROM waiters WHERE restaurant_id=? AND active=1 ORDER BY ${orderBy}`)
    .all(rest.id);
  if (!waiters.length) {
    return { waiterId: null, waiterName: null, shiftId: null, assignedNow: false };
  }

  let selectedWaiter = null;
  let shiftId = null;
  let assignedNow = false;

  // Se já existe um turno aberto para o restaurante hoje, reaproveita o garçom responsável
  if (await tableExists(db, 'waiter_shifts')) {
    const existingShift = await db
      .prepare(`
        SELECT ws.id, ws.waiter_id, w.name AS waiter_name
        FROM waiter_shifts ws
        JOIN waiters w ON w.id = ws.waiter_id
        WHERE ws.restaurant_id = ? AND substr(ws.started_at, 1, 10) = ? AND ws.ended_at IS NULL
        ORDER BY ws.started_at DESC LIMIT 1
      `)
      .get(rest.id, dateKey);
    if (existingShift?.waiter_id) {
      selectedWaiter = { id: existingShift.waiter_id, name: existingShift.waiter_name };
      shiftId = existingShift.id;
    }
  }

  if (!selectedWaiter) {
    selectedWaiter = waiters[randomInt(0, waiters.length)];
    assignedNow = true;
    if (await tableExists(db, 'waiter_shifts')) {
      const anyShiftToday = await db
        .prepare('SELECT id FROM waiter_shifts WHERE restaurant_id=? AND waiter_id=? AND substr(started_at,1,10)=? LIMIT 1')
        .get(rest.id, selectedWaiter.id, dateKey);
      if (anyShiftToday?.id) {
        shiftId = anyShiftToday.id;
      } else {
        shiftId = randomUUID();
        await db.prepare(`
          INSERT INTO waiter_shifts (id, restaurant_id, waiter_id, shift_name, started_at, notes)
          VALUES (?, ?, ?, 'jantar', ?, 'Turno aberto pelo agente waiter-agent')
        `).run(shiftId, rest.id, selectedWaiter.id, now.toISOString());
      }
    }
  }

  // Vincula o garçom às mesas das visitas ativas / reservas confirmadas deste restaurante
  const targetTables = new Set();
  if (await tableExists(db, 'user_booking_visits')) {
    const activeVisits = await db.prepare(`
      SELECT id, table_id, state_json
      FROM user_booking_visits
      WHERE run_date = ? AND restaurant_id = ? AND status = 'active' AND booking_type = 'full_visit'
    `).all(dateKey, rest.id);
    for (const v of activeVisits) {
      if (v.table_id) targetTables.add(v.table_id);
      try {
        const st = JSON.parse(v.state_json || '{}');
        if (!st.waiterId || !st.waiterName || !st.shiftId) {
          st.waiterId = st.waiterId || selectedWaiter.id;
          st.waiterName = st.waiterName || selectedWaiter.name;
          st.shiftId = st.shiftId || shiftId;
          await db.prepare('UPDATE user_booking_visits SET state_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?')
            .run(JSON.stringify(st), v.id);
        }
      } catch {}
    }
  }

  if (await tableExists(db, 'reservation_tables') && await tableExists(db, 'reservations')) {
    const resTables = await db.prepare(`
      SELECT DISTINCT rt.table_id
      FROM reservation_tables rt
      JOIN reservations r ON r.id = rt.reservation_id
      WHERE r.restaurant_id = ? AND r.reservation_date = ? AND r.status IN ('confirmed', 'on_the_way', 'checked_in')
    `).all(rest.id, dateKey);
    for (const rt of resTables) {
      if (rt.table_id) targetTables.add(rt.table_id);
    }
  }

  for (const tableId of targetTables) {
    await staffApiRequest(
      fetchFn,
      `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/operational/tables/${encodeURIComponent(tableId)}/waiter`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assigned_waiter_name: selectedWaiter.name })
      },
      timeoutMs
    ).catch(() => {});
  }

  return { waiterId: selectedWaiter.id, waiterName: selectedWaiter.name, shiftId, assignedNow };
}

async function fireHeldCoursesForRestaurant(db, { baseUrl, restId, waiterName, fetchFn, timeoutMs }) {
  const fired = [];
  if (!(await tableExists(db, 'kds_station_tasks'))) return fired;

  const heldOrders = await db.prepare(`
    SELECT DISTINCT st.order_id
    FROM kds_station_tasks st
    JOIN table_orders o ON o.id = st.order_id
    JOIN restaurant_tables t ON t.id = o.table_id
    WHERE st.restaurant_id = ? AND st.status = 'waiting_release' AND t.current_status = 'occupied'
  `).all(restId);

  for (const row of heldOrders) {
    const resp = await staffApiRequest(
      fetchFn,
      `${baseUrl}/api/restaurants/${encodeURIComponent(restId)}/kds/orders/${encodeURIComponent(row.order_id)}/fire-course`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ course: 'all', responsible_name: waiterName || 'Garçom Agent' })
      },
      timeoutMs
    );
    fired.push({ orderId: row.order_id, ok: resp.ok, status: resp.status });
  }
  return fired;
}

async function handlePendingBarNotices(db, {
  baseUrl,
  rest,
  waiter,
  dateKey,
  now,
  simulateFaults,
  fetchFn,
  timeoutMs
}) {
  const resolved = [];
  const skippedFault = [];
  const visitId = rest.visitIds?.[0] || null;

  if (!(await tableExists(db, 'kds_bar_notices'))) {
    return { resolved, skippedFault };
  }

  const pending = await db.prepare(`
    SELECT id, order_id, order_item_id, task_id, notice_type, reason_label
    FROM kds_bar_notices
    WHERE restaurant_id = ? AND status = 'pending_waiter'
    ORDER BY created_at ASC
  `).all(rest.id);

  for (let i = 0; i < pending.length; i++) {
    const notice = pending[i];
    if (simulateFaults && (rest.bookingIndex === 1 || rest.bookingIndex === null) && i === 0) {
      skippedFault.push({ noticeId: notice.id, reason: 'simulated_bar_notice_unanswered' });
      await recordAgentTrace(db, {
        visitId,
        restaurantId: rest.id,
        runDate: dateKey,
        agentName: 'waiter-agent',
        classification: 'FALHA_SIMULADA',
        actionName: 'Ignorou aviso do Bar (simulação de falha)',
        detail: notice.reason_label,
        occurredAt: now
      });
      continue;
    }

    let decision = 'wait';
    if (notice.notice_type === 'suggest_swap' && Number(rest.bookingIndex || 0) % 2 === 0 && await tableExists(db, 'table_order_items')) {
      const others = await db.prepare(`
        SELECT COUNT(*) AS c FROM table_order_items
        WHERE order_id = ? AND id <> ? AND COALESCE(status, '') <> 'cancelled'
      `).get(notice.order_id, notice.order_item_id);
      if (Number(others?.c || 0) > 0) {
        decision = 'cancel';
      }
    }

    const resp = await staffApiRequest(
      fetchFn,
      `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/operational/bar-notices/${encodeURIComponent(notice.id)}/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          waiter_name: waiter.waiterName || 'Garçom Agent'
        })
      },
      timeoutMs
    );
    resolved.push({
      noticeId: notice.id,
      noticeType: notice.notice_type,
      decision,
      ok: resp.ok,
      status: resp.status
    });
    await recordAgentTrace(db, {
      visitId,
      restaurantId: rest.id,
      runDate: dateKey,
      agentName: 'waiter-agent',
      classification: resp.ok ? 'OK' : 'ERRO_REAL',
      actionName: decision === 'cancel' ? 'Cliente desistiu da bebida (cancelada sem cobrança)' : 'Confirmou que cliente aceitou aguardar bebida',
      routeInfo: 'POST /operational/bar-notices/:id/resolve',
      httpStatus: resp.status,
      detail: notice.reason_label,
      occurredAt: now
    });
  }

  return { resolved, skippedFault };
}

async function handlePendingWaiterCalls(db, {
  baseUrl,
  rest,
  waiter,
  dateKey,
  now,
  simulateFaults,
  attendDelayMin,
  fetchFn,
  timeoutMs
}) {
  const onTheWay = [];
  const attended = [];
  const skippedFault = [];
  const visitId = rest.visitIds?.[0] || null;

  if (!(await tableExists(db, 'waiter_calls'))) {
    return { onTheWay, attended, skippedFault };
  }

  const callCols = await getTableColumns(db, 'waiter_calls');
  const hasOnTheWayCol = callCols.has('on_the_way_at');

  const pendingCalls = await db.prepare(`
    SELECT wc.*
    FROM waiter_calls wc
    WHERE wc.restaurant_id = ? AND wc.status = 'pending'
    ORDER BY wc.created_at ASC
  `).all(rest.id);

  for (let i = 0; i < pendingCalls.length; i++) {
    const call = pendingCalls[i];

    // Falha simulada opcional: visita #1 deixa o garçom sem atender (ou preso em "a caminho")
    if (simulateFaults && (rest.bookingIndex === 1 || rest.bookingIndex === null) && i === 0) {
      if (hasOnTheWayCol && !call.on_the_way_at) {
        const otwResp = await staffApiRequest(
          fetchFn,
          `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/operational/waiter-calls/${encodeURIComponent(call.id)}/on-the-way`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ waiter_id: waiter.waiterId, waiter_name: waiter.waiterName })
          },
          timeoutMs
        );
        onTheWay.push({ callId: call.id, ok: otwResp.ok, status: otwResp.status, simulatedStuck: true });
      }
      skippedFault.push({ callId: call.id, reason: 'simulated_waiter_no_show_or_stuck' });
      await recordAgentTrace(db, {
        visitId,
        restaurantId: rest.id,
        reservationId: call.reservation_id || null,
        runDate: dateKey,
        agentName: 'waiter-agent',
        classification: 'FALHA_SIMULADA',
        actionName: 'Chamado simulado sem conclusão (garçom preso/não veio)',
        routeInfo: 'POST /operational/waiter-calls/:id/on-the-way',
        detail: 'Modo --simulate-faults ativo',
        occurredAt: now
      });
      continue;
    }

    const createdMs = parseTimestampMs(call.created_at);
    const onTheWayMs = hasOnTheWayCol ? parseTimestampMs(call.on_the_way_at) : NaN;
    const elapsedSinceCreateMin = Number.isFinite(createdMs) ? Math.max(0, (now.getTime() - createdMs) / 60000) : attendDelayMin;

    // Passo 1: Sinaliza "a caminho" se ainda não sinalizou
    if (!call.on_the_way_at) {
      const otwResp = await staffApiRequest(
        fetchFn,
        `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/operational/waiter-calls/${encodeURIComponent(call.id)}/on-the-way`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ waiter_id: waiter.waiterId, waiter_name: waiter.waiterName })
        },
        timeoutMs
      );
      onTheWay.push({ callId: call.id, ok: otwResp.ok, status: otwResp.status });
      await recordAgentTrace(db, {
        visitId,
        restaurantId: rest.id,
        reservationId: call.reservation_id || null,
        runDate: dateKey,
        agentName: 'waiter-agent',
        classification: otwResp.ok ? 'OK' : 'ERRO_REAL',
        actionName: `Garçom sinalizou "a caminho" (${waiter.waiterName || 'Salão'})`,
        routeInfo: 'POST /operational/waiter-calls/:id/on-the-way',
        httpStatus: otwResp.status,
        occurredAt: now
      });
      if (hasOnTheWayCol && otwResp.ok) {
        call.on_the_way_at = now.toISOString();
      }
      // Se o chamado acabou de abrir (< attendDelayMin), conclui no próximo tick de 3 min
      if (elapsedSinceCreateMin < attendDelayMin) {
        continue;
      }
    }

    // Passo 2: Conclui atendimento ("atendido") após o deslocamento
    const elapsedSinceOtwMin = Number.isFinite(onTheWayMs) ? Math.max(0, (now.getTime() - onTheWayMs) / 60000) : elapsedSinceCreateMin;
    if (elapsedSinceOtwMin >= attendDelayMin || elapsedSinceCreateMin >= attendDelayMin) {
      const attResp = await staffApiRequest(
        fetchFn,
        `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/operational/waiter-calls/${encodeURIComponent(call.id)}/attend`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ waiter_id: waiter.waiterId, waiter_name: waiter.waiterName })
        },
        timeoutMs
      );
      attended.push({ callId: call.id, ok: attResp.ok, status: attResp.status });
      await recordAgentTrace(db, {
        visitId,
        restaurantId: rest.id,
        reservationId: call.reservation_id || null,
        runDate: dateKey,
        agentName: 'waiter-agent',
        classification: attResp.ok ? 'OK' : 'ERRO_REAL',
        actionName: `Garçom atendeu chamado na mesa (${waiter.waiterName || 'Salão'})`,
        routeInfo: 'POST /operational/waiter-calls/:id/attend',
        httpStatus: attResp.status,
        occurredAt: now
      });
    }
  }

  return { onTheWay, attended, skippedFault };
}

async function deliverReadyOrdersForRestaurant(db, {
  baseUrl,
  rest,
  waiter,
  dateKey,
  now,
  simulateFaults,
  fetchFn,
  timeoutMs
}) {
  const delivered = [];
  const skippedFault = [];
  const visitId = rest.visitIds?.[0] || null;

  const boardResp = await staffApiRequest(
    fetchFn,
    `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/kds/station-tasks?station_code=expo&is_expo=1`,
    { method: 'GET' },
    timeoutMs
  );
  if (!boardResp.ok) {
    return { delivered, skippedFault, error: `GET station-tasks HTTP ${boardResp.status}` };
  }

  const tickets = Array.isArray(boardResp.data?.tickets) ? boardResp.data.tickets : [];
  const readyTickets = tickets.filter(t => {
    if (t.status === 'ready') return true;
    const tasks = Array.isArray(t.tasks) ? t.tasks : [];
    return tasks.length > 0 && tasks.every(tk => tk.status === 'station_ready' || tk.status === 'cancelled');
  });

  for (let i = 0; i < readyTickets.length; i++) {
    const ticket = readyTickets[i];
    // Não entrega prato antecipado antes do cliente fazer check-in na mesa
    if (ticket.origin === 'advance' && ticket.reservation_status && ticket.reservation_status !== 'checked_in' && ticket.reservation_status !== 'completed') {
      continue;
    }

    // Falha simulada opcional: visita #2 deixa 1 pedido parado no Passe sem entrega na mesa
    if (simulateFaults && rest.bookingIndex === 2 && i === 0) {
      skippedFault.push({ orderId: ticket.id, reason: 'simulated_order_left_at_expo' });
      await recordAgentTrace(db, {
        visitId,
        restaurantId: rest.id,
        runDate: dateKey,
        agentName: 'waiter-agent',
        classification: 'FALHA_SIMULADA',
        actionName: `Pedido deixado no Passe sem entrega (${ticket.id.slice(0, 8)})`,
        detail: 'Modo --simulate-faults ativo',
        occurredAt: now
      });
      continue;
    }

    const delResp = await staffApiRequest(
      fetchFn,
      `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/kds/orders/${encodeURIComponent(ticket.id)}/status`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'delivered',
          delivered_by: waiter.waiterName || 'Garçom Agent',
          responsible_name: waiter.waiterName || 'Garçom Agent'
        })
      },
      timeoutMs
    );
    delivered.push({ orderId: ticket.id, ok: delResp.ok, status: delResp.status });
    await recordAgentTrace(db, {
      visitId,
      restaurantId: rest.id,
      runDate: dateKey,
      agentName: 'waiter-agent',
      classification: delResp.ok ? 'OK' : 'ERRO_REAL',
      actionName: `Confirmou pedido entregue na mesa (${ticket.id.slice(0, 8)})`,
      routeInfo: 'PATCH /kds/orders/:id/status',
      httpStatus: delResp.status,
      detail: waiter.waiterName || 'Garçom Agent',
      occurredAt: now
    });
  }

  return { delivered, skippedFault };
}

async function handleCleaningAndShifts(db, { baseUrl, rest, waiter, restId, dateKey, now, fetchFn, timeoutMs }) {
  let cleaningRecorded = 0;
  let shiftsClosed = 0;
  const visitId = rest?.visitIds?.[0] || null;

  // Detecta mesas em preparo ('cleaning') via table_cleaning_logs ou restaurant_tables
  const tablesToClean = new Map();
  if (await tableExists(db, 'table_cleaning_logs')) {
    const hasTables = await tableExists(db, 'restaurant_tables');
    const cleaningRows = hasTables
      ? await db.prepare(`
          SELECT l.id, l.table_id, l.started_at, t.table_code
          FROM table_cleaning_logs l
          JOIN restaurant_tables t ON t.id = l.table_id
          WHERE l.restaurant_id = ? AND l.status = 'cleaning'
        `).all(restId)
      : await db.prepare(`
          SELECT id, table_id, started_at, table_id AS table_code
          FROM table_cleaning_logs
          WHERE restaurant_id = ? AND status = 'cleaning'
        `).all(restId);
    for (const r of cleaningRows) {
      if (!tablesToClean.has(r.table_id)) tablesToClean.set(r.table_id, r);
    }
  }
  if (await tableExists(db, 'restaurant_tables')) {
    const tblCols = await getTableColumns(db, 'restaurant_tables');
    if (tblCols.has('current_status')) {
      const tblRows = await db.prepare(`
        SELECT id AS table_id, table_code, updated_at AS started_at
        FROM restaurant_tables
        WHERE restaurant_id = ? AND current_status = 'cleaning'
      `).all(restId);
      for (const r of tblRows) {
        if (!tablesToClean.has(r.table_id)) tablesToClean.set(r.table_id, r);
      }
    }
  }

  for (const row of tablesToClean.values()) {
    const markResp = await staffApiRequest(
      fetchFn,
      `${baseUrl}/api/restaurants/${encodeURIComponent(restId)}/operational/tables/${encodeURIComponent(row.table_id)}/mark-clean`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          waiter_id: waiter?.waiterId || null,
          waiter_name: waiter?.waiterName || 'Garçom Salão'
        })
      },
      timeoutMs
    );
    if (markResp.ok) cleaningRecorded += 1;
    await recordAgentTrace(db, {
      visitId,
      restaurantId: restId,
      runDate: dateKey,
      agentName: 'waiter-agent',
      classification: markResp.ok ? 'OK' : 'ERRO_REAL',
      actionName: `Garçom finalizou preparo e liberou mesa (${row.table_code || row.table_id})`,
      routeInfo: 'POST /operational/tables/:id/mark-clean',
      httpStatus: markResp.status,
      occurredAt: now
    });
  }

  // Fecha turnos abertos se não houver mais visitas ativas ou sessões abertas neste restaurante hoje
  let hasActiveWork = false;
  if (await tableExists(db, 'user_booking_visits')) {
    const active = await db.prepare(`
      SELECT 1 FROM user_booking_visits
      WHERE restaurant_id = ? AND run_date = ? AND booking_type = 'full_visit' AND status = 'active'
      LIMIT 1
    `).get(restId, dateKey);
    if (active) hasActiveWork = true;
  }
  if (!hasActiveWork && await tableExists(db, 'table_sessions')) {
    const sessCols = await getTableColumns(db, 'table_sessions');
    if (sessCols.has('status')) {
      const openSess = await db.prepare(`
        SELECT 1 FROM table_sessions
        WHERE restaurant_id = ? AND substr(occupied_at, 1, 10) = ? AND status IN ('open', 'bill_requested')
        LIMIT 1
      `).get(restId, dateKey);
      if (openSess) hasActiveWork = true;
    }
  }

  if (!hasActiveWork && await tableExists(db, 'waiter_shifts')) {
    const openShifts = await db.prepare(`
      SELECT id, started_at FROM waiter_shifts
      WHERE restaurant_id = ? AND substr(started_at, 1, 10) = ? AND ended_at IS NULL
    `).all(restId, dateKey);

    for (const sh of openShifts) {
      const startMs = parseTimestampMs(sh.started_at);
      const elapsedMin = Math.max(0, Math.round((now.getTime() - (Number.isFinite(startMs) ? startMs : now.getTime())) / 60000));
      const workedMin = Math.max(90, elapsedMin);
      await db.prepare(`
        UPDATE waiter_shifts
        SET ended_at = ?,
            worked_minutes = CASE WHEN COALESCE(worked_minutes, 0) < ? THEN ? ELSE worked_minutes END
        WHERE id = ?
      `).run(now.toISOString(), workedMin, workedMin, sh.id);
      shiftsClosed += 1;
    }
  }

  return { cleaningRecorded, shiftsClosed };
}

export async function runWaiterAgentJob(options = {}) {
  const {
    db: providedDb = null,
    now = new Date(),
    dateKey: providedDateKey = null,
    executionId = null,
    dryRun = false,
    force = false,
    ignoreWindow = false,
    simulateFaults = process.env.WAITER_AGENT_SIMULATE_FAULTS === 'true',
    attendDelayMin = DEFAULT_WAITER_ATTEND_DELAY_MIN,
    baseUrl: rawBaseUrl = process.env.WAITER_AGENT_BASE_URL || process.env.USER_BOOKING_BASE_URL || DEFAULT_WAITER_BASE_URL,
    restaurantIds = null,
    fetchFn = globalThis.fetch,
    timeoutMs = 12000
  } = options;

  const baseUrl = normalizeBaseUrl(rawBaseUrl, DEFAULT_WAITER_BASE_URL);
  const localParts = getAsuncionDateTimeParts(now);
  const dateKey = providedDateKey || localParts.dateKey;

  if (!force && !ignoreWindow && !isWithinStaffOperatingHours(now)) {
    return {
      action: 'idle',
      reason: 'outside_operating_hours',
      dateKey,
      localTime: localParts.timeStr,
      restaurantsChecked: 0,
      message: 'Fora da janela operacional dos garçons (19:00–01:00 America/Asuncion).'
    };
  }

  const db = providedDb || await createDatabase();
  const eligibleRestaurants = await findEligibleStaffRestaurants(db, dateKey, { restaurantIds });

  if (!dryRun) {
    const gate = await evaluateAgentGate(db, 'waiter_agent', {
      hasActiveWork: eligibleRestaurants.length > 0,
      force
    });
    if (!gate.allowed) {
      return {
        action: 'idle',
        reason: gate.reason,
        mode: gate.mode,
        dateKey,
        localTime: localParts.timeStr,
        restaurantsChecked: 0
      };
    }
  }

  if (!eligibleRestaurants.length) {
    return {
      action: 'idle',
      reason: 'no_confirmed_reservations',
      dateKey,
      localTime: localParts.timeStr,
      restaurantsChecked: 0
    };
  }

  if (dryRun) {
    return {
      action: 'dry_run',
      dateKey,
      executionId,
      localTime: localParts.timeStr,
      baseUrl,
      simulateFaults,
      eligibleRestaurantsCount: eligibleRestaurants.length,
      eligibleRestaurants
    };
  }

  const restaurantResults = [];
  let totalOnTheWay = 0;
  let totalAttended = 0;
  let totalDelivered = 0;
  let totalFiredCourses = 0;
  let totalBarNoticesResolved = 0;
  let totalCleaningRecorded = 0;
  let totalShiftsClosed = 0;

  for (const rest of eligibleRestaurants) {
    const restSummary = {
      restaurantId: rest.id,
      slug: rest.slug,
      name: rest.name,
      bookingIndex: rest.bookingIndex,
      waiterName: null,
      firedCourses: [],
      barNoticesResolved: [],
      callsOnTheWay: [],
      callsAttended: [],
      deliveredOrders: [],
      skippedFaults: [],
      cleaningRecorded: 0,
      shiftsClosed: 0,
      errors: []
    };

    try {
      const waiter = await ensureWaiterAssignedForActiveVisit(db, {
        baseUrl,
        rest,
        dateKey,
        now,
        fetchFn,
        timeoutMs
      });
      restSummary.waiterName = waiter.waiterName;

      const fired = await fireHeldCoursesForRestaurant(db, {
        baseUrl,
        restId: rest.id,
        waiterName: waiter.waiterName,
        fetchFn,
        timeoutMs
      });
      restSummary.firedCourses = fired;
      totalFiredCourses += fired.filter(f => f.ok).length;

      const barNoticesRes = await handlePendingBarNotices(db, {
        baseUrl,
        rest,
        waiter,
        dateKey,
        now,
        simulateFaults,
        fetchFn,
        timeoutMs
      });
      restSummary.barNoticesResolved = barNoticesRes.resolved;
      restSummary.skippedFaults.push(...barNoticesRes.skippedFault);
      totalBarNoticesResolved += barNoticesRes.resolved.filter(b => b.ok).length;

      const callsRes = await handlePendingWaiterCalls(db, {
        baseUrl,
        rest,
        waiter,
        dateKey,
        now,
        simulateFaults,
        attendDelayMin,
        fetchFn,
        timeoutMs
      });

      // Confirmar automaticamente pagamentos parciais em cartão/maquininha aguardando garçom
      let partialConfirmedCount = 0;
      if (await tableExists(db, 'table_partial_payments')) {
        const pendingPartials = await db.prepare(`
          SELECT id, table_id, reservation_id, amount, tip_amount, payer_name
          FROM table_partial_payments
          WHERE restaurant_id = ? AND status = 'pending_waiter'
          ORDER BY created_at ASC
        `).all(rest.id);
        for (const pp of pendingPartials) {
          try {
            await confirmPartialPayment(db, {
              paymentId: pp.id,
              restaurantId: rest.id,
              confirmedBy: waiter.waiterName || 'Garçom'
            });
            partialConfirmedCount += 1;
            await recordAgentTrace(db, {
              visitId: rest.visitId || null,
              restaurantId: rest.id,
              reservationId: pp.reservation_id || rest.reservationId || null,
              runDate: dateKey,
              agentName: 'waiter-agent',
              classification: 'OK',
              actionName: `Confirmou recebimento parcial na maquininha (${pp.payer_name}: ${pp.amount})`,
              routeInfo: 'POST /api/restaurants/:restId/operational/partial-payments/:id/confirm',
              httpStatus: 200,
              occurredAt: now
            });
          } catch {}
        }
      }
      restSummary.partialPaymentsConfirmed = partialConfirmedCount;
      restSummary.callsOnTheWay = callsRes.onTheWay;
      restSummary.callsAttended = callsRes.attended;
      restSummary.skippedFaults.push(...callsRes.skippedFault);
      totalOnTheWay += callsRes.onTheWay.filter(c => c.ok).length;
      totalAttended += callsRes.attended.filter(c => c.ok).length;

      const delRes = await deliverReadyOrdersForRestaurant(db, {
        baseUrl,
        rest,
        waiter,
        dateKey,
        now,
        simulateFaults,
        fetchFn,
        timeoutMs
      });
      restSummary.deliveredOrders = delRes.delivered;
      restSummary.skippedFaults.push(...delRes.skippedFault);
      if (delRes.error) restSummary.errors.push(delRes.error);
      totalDelivered += delRes.delivered.filter(d => d.ok).length;

      const postOps = await handleCleaningAndShifts(db, {
        baseUrl,
        rest,
        waiter,
        restId: rest.id,
        dateKey,
        now,
        fetchFn,
        timeoutMs
      });
      restSummary.cleaningRecorded = postOps.cleaningRecorded;
      restSummary.shiftsClosed = postOps.shiftsClosed;
      totalCleaningRecorded += postOps.cleaningRecorded;
      totalShiftsClosed += postOps.shiftsClosed;
    } catch (err) {
      restSummary.errors.push(err?.message || String(err));
    }

    restaurantResults.push(restSummary);
  }

  return {
    action: 'processed',
    dateKey,
    executionId,
    localTime: localParts.timeStr,
    baseUrl,
    simulateFaults,
    restaurantsChecked: eligibleRestaurants.length,
    totalOnTheWay,
    totalAttended,
    totalDelivered,
    totalFiredCourses,
    totalBarNoticesResolved,
    totalCleaningRecorded,
    totalShiftsClosed,
    results: restaurantResults
  };
}
