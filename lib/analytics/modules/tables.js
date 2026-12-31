import {
  round2,
  safeDivide,
  calcRevPASH,
  calcOccupancyRate,
  calcGoalProgress,
  unavailable
} from '../formulas.js';
import { computeOpenHours } from './financial.js';
import { getIsoWeekday } from '../filters.js';

function minutesBetween(aIso, bIso) {
  if (!aIso || !bIso) return null;
  const a = Date.parse(aIso.includes('T') ? aIso : `${aIso.replace(' ', 'T')}Z`);
  const b = Date.parse(bIso.includes('T') ? bIso : `${bIso.replace(' ', 'T')}Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return (b - a) / 60000;
}

export async function getTablesAnalytics(db, restaurantId, filters) {
  const restaurant = await db.prepare('SELECT id, name, currency_code FROM restaurants WHERE id=?').get(restaurantId);
  const openHoursInfo = await computeOpenHours(db, restaurantId, filters);

  let tables = await db.prepare(`
    SELECT t.*, a.name AS area_name, a.kind AS area_kind
    FROM restaurant_tables t
    LEFT JOIN dining_areas a ON a.id = t.area_id
    WHERE t.restaurant_id = ? AND t.active = 1
    ORDER BY t.table_code ASC
  `).all(restaurantId);

  if (filters.areaId) tables = tables.filter(t => t.area_id === filters.areaId);
  if (filters.tableId) tables = tables.filter(t => t.id === filters.tableId);

  const tableGoals = await db.prepare(
    'SELECT * FROM table_goals WHERE restaurant_id=? AND active=1 ORDER BY updated_at DESC, created_at DESC'
  ).all(restaurantId);
  const defaultGoalCfg = tableGoals.find(g => g.scope_type === 'default' || g.scope_type === 'per_guest') || {
    threshold_red_pct: 50,
    threshold_yellow_pct: 100,
    grace_period_min: 15
  };

  let sessions = await db.prepare(`
    SELECT ts.*
    FROM table_sessions ts
    WHERE ts.restaurant_id = ?
      AND substr(ts.occupied_at, 1, 10) BETWEEN ? AND ?
      AND ts.status != 'merged'
    ORDER BY ts.occupied_at DESC
  `).all(restaurantId, filters.startDate, filters.endDate);

  if (filters.tableId) sessions = sessions.filter(s => s.table_id === filters.tableId);
  if (filters.waiterId) sessions = sessions.filter(s => s.waiter_id === filters.waiterId);
  if (filters.channel) sessions = sessions.filter(s => s.channel === filters.channel);

  const snapshots = await db.prepare(`
    SELECT * FROM sales_financial_snapshots
    WHERE restaurant_id=? AND operational_date BETWEEN ? AND ? AND status != 'cancelled'
  `).all(restaurantId, filters.startDate, filters.endDate);

  const orders = await db.prepare(`
    SELECT id, table_id, table_session_id, status FROM table_orders
    WHERE restaurant_id=? AND substr(created_at,1,10) BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);

  let tableReservations = await db.prepare(`
    SELECT rt.table_id, r.id AS reservation_id, r.reservation_date, r.reservation_time,
           r.status, r.checked_in_at
    FROM reservation_tables rt
    JOIN reservations r ON r.id = rt.reservation_id
    WHERE r.restaurant_id = ?
      AND r.reservation_date BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);
  if (filters.tableId) tableReservations = tableReservations.filter(r => r.table_id === filters.tableId);
  if (filters.weekday !== null && filters.weekday !== undefined) {
    tableReservations = tableReservations.filter(r => getIsoWeekday(r.reservation_date) === filters.weekday);
  }
  if ((filters.hourFrom !== null && filters.hourFrom !== undefined) || (filters.hourTo !== null && filters.hourTo !== undefined)) {
    tableReservations = tableReservations.filter(r => {
      const hr = parseInt(String(r.reservation_time || '00:00').slice(0, 2), 10);
      if (filters.hourFrom !== null && filters.hourFrom !== undefined && filters.hourTo !== null && filters.hourTo !== undefined) {
        return filters.hourFrom <= filters.hourTo
          ? (hr >= filters.hourFrom && hr <= filters.hourTo)
          : (hr >= filters.hourFrom || hr <= filters.hourTo);
      }
      if (filters.hourFrom !== null && filters.hourFrom !== undefined && hr < filters.hourFrom) return false;
      if (filters.hourTo !== null && filters.hourTo !== undefined && hr > filters.hourTo) return false;
      return true;
    });
  }

  // Sessões atualmente abertas no salão (independente de filtro de data de início)
  const liveSessions = await db.prepare(`
    SELECT * FROM table_sessions
    WHERE restaurant_id=? AND status IN ('open','bill_requested','paid','cleaning')
    ORDER BY occupied_at DESC
  `).all(restaurantId);

  const pulseSettings = await db.prepare('SELECT cleaning_buffer_min FROM restaurant_pulse_settings WHERE restaurant_id=?').get(restaurantId).catch(() => null);
  const cleaningBufferMin = Number(pulseSettings?.cleaning_buffer_min ?? 15);

  let cleaningLogsPeriod = [];
  let activeCleaningLogs = [];
  try {
    cleaningLogsPeriod = await db.prepare(`
      SELECT * FROM table_cleaning_logs
      WHERE restaurant_id = ?
        AND substr(started_at, 1, 10) BETWEEN ? AND ?
      ORDER BY started_at DESC
    `).all(restaurantId, filters.startDate, filters.endDate);
    if (filters.tableId) cleaningLogsPeriod = cleaningLogsPeriod.filter(l => l.table_id === filters.tableId);
    if (filters.waiterId) cleaningLogsPeriod = cleaningLogsPeriod.filter(l => l.cleaned_by_waiter_id === filters.waiterId);

    activeCleaningLogs = await db.prepare(`
      SELECT * FROM table_cleaning_logs
      WHERE restaurant_id = ? AND status = 'cleaning'
      ORDER BY started_at DESC
    `).all(restaurantId);
  } catch {}
  const activeCleaningByTable = new Map();
  for (const cl of activeCleaningLogs) {
    if (!activeCleaningByTable.has(cl.table_id)) activeCleaningByTable.set(cl.table_id, cl);
  }
  const sessionsWithCleaningLog = new Set(cleaningLogsPeriod.map(l => l.previous_session_id).filter(Boolean));
  const cleaningByWaiterMap = new Map();
  for (const cl of cleaningLogsPeriod) {
    if (cl.status !== 'completed') continue;
    const key = cl.cleaned_by_waiter_id || cl.cleaned_by_waiter_name || 'desconhecido';
    if (!cleaningByWaiterMap.has(key)) {
      cleaningByWaiterMap.set(key, {
        waiter_id: cl.cleaned_by_waiter_id || null,
        waiter_name: cl.cleaned_by_waiter_name || 'Equipe Salão',
        cleanings_count: 0,
        total_min: 0
      });
    }
    const entry = cleaningByWaiterMap.get(key);
    entry.cleanings_count += 1;
    entry.total_min += Number(cl.duration_min || 0);
  }
  const cleaningByWaiter = [...cleaningByWaiterMap.values()].map(w => ({
    ...w,
    avg_cleaning_min: w.cleanings_count > 0 ? round2(w.total_min / w.cleanings_count) : null
  })).sort((a, b) => b.cleanings_count - a.cleanings_count);

  const nowIso = new Date().toISOString();
  const totalOpenHours = openHoursInfo.total_hours || 0;
  const totalSeats = tables.reduce((s, t) => s + Number(t.capacity_max || 2), 0);
  const availableSeatHours = totalSeats * totalOpenHours;

  const perTable = [];
  const operationalAlerts = [];
  let totalPeriodRevenue = 0;
  let totalOccupiedMinutes = 0;
  let totalStaysCount = 0;
  let totalStayMinutes = 0;
  let totalFirstOrderMin = 0;
  let firstOrderCount = 0;
  let totalBillCloseMin = 0;
  let billCloseCount = 0;
  let totalPrepMin = 0;
  let prepCount = 0;
  let totalGuests = 0;

  for (const t of tables) {
    const tSessions = sessions.filter(s => s.table_id === t.id);
    const tSnapshots = snapshots.filter(s => s.table_id === t.id);
    const tOrders = orders.filter(o => o.table_id === t.id);
    const tRes = tableReservations.filter(r => r.table_id === t.id);
    const reservationsCount = tRes.length;
    const reservationsCheckedIn = tRes.filter(r => ['checked_in', 'completed'].includes(r.status) || Boolean(r.checked_in_at)).length;
    const reservationsNoShow = tRes.filter(r => r.status === 'no_show').length;
    const reservationsCancelled = tRes.filter(r => r.status === 'cancelled').length;
    const validOrders = tOrders.filter(o => o.status !== 'cancelled');
    const cancelledOrders = tOrders.filter(o => o.status === 'cancelled');

    const revenue = round2(tSnapshots.reduce((sum, s) => sum + Math.max(0, Number(s.net_amount || 0) - Number(s.refunded_amount || 0)), 0));
    totalPeriodRevenue += revenue;

    let occMin = 0;
    let guests = 0;
    for (const s of tSessions) {
      const endRef = s.departed_at || s.paid_at || (s.status === 'open' || s.status === 'bill_requested' ? nowIso : s.occupied_at);
      const dur = minutesBetween(s.occupied_at, endRef) || 0;
      occMin += dur;
      guests += Number(s.guest_count || 1);
      if (s.departed_at || s.paid_at) {
        totalStayMinutes += dur;
        totalStaysCount += 1;
      }
      const fo = minutesBetween(s.occupied_at, s.first_order_at);
      if (fo !== null) { totalFirstOrderMin += fo; firstOrderCount += 1; }
      const bc = minutesBetween(s.bill_requested_at, s.paid_at);
      if (bc !== null) { totalBillCloseMin += bc; billCloseCount += 1; }
      if (!sessionsWithCleaningLog.has(s.id)) {
        const pr = minutesBetween(s.cleaning_started_at, s.cleaning_completed_at);
        if (pr !== null) { totalPrepMin += pr; prepCount += 1; }
      }
    }
    const tCleanLogs = cleaningLogsPeriod.filter(l => l.table_id === t.id && l.status === 'completed');
    let tableCleanMinSum = 0;
    for (const cl of tCleanLogs) {
      const dur = cl.duration_min != null ? Number(cl.duration_min) : minutesBetween(cl.started_at, cl.completed_at);
      if (dur !== null && Number.isFinite(dur)) {
        tableCleanMinSum += dur;
        totalPrepMin += dur;
        prepCount += 1;
      }
    }
    const activeCleanLog = activeCleaningByTable.get(t.id) || null;
    const activeCleanElapsed = activeCleanLog ? (minutesBetween(activeCleanLog.started_at, nowIso) || 0) : null;
    if (t.current_status === 'cleaning' && activeCleanElapsed !== null && activeCleanElapsed >= cleaningBufferMin) {
      operationalAlerts.push({
        table_id: t.id,
        table_code: t.table_code,
        type: 'excessive_cleaning',
        severity: 'warning',
        message: `Mesa ${t.table_code} em preparo há ${Math.round(activeCleanElapsed)} min (limite ${cleaningBufferMin} min)`
      });
    }
    totalOccupiedMinutes += occMin;
    totalGuests += guests;

    const liveSess = liveSessions.find(ls => ls.table_id === t.id);
    let currentConsumption = 0;
    if (liveSess) {
      currentConsumption = snapshots
        .filter(sn => sn.table_session_id === liveSess.id)
        .reduce((sum, sn) => sum + Number(sn.net_amount || 0), 0);
      if (currentConsumption === 0) {
        const liveItems = await db.prepare(`
          SELECT COALESCE(SUM(oi.quantity * oi.unit_price - COALESCE(oi.discount_amount,0)), 0) AS total
          FROM table_orders o
          JOIN table_order_items oi ON oi.order_id = o.id
          WHERE o.table_session_id = ? AND o.status != 'cancelled' AND oi.cancelled_at IS NULL
        `).get(liveSess.id);
        currentConsumption = Number(liveItems?.total || 0);
      }
    }

    const tableRule = tableGoals.find(g => g.scope_type === 'table' && g.table_id === t.id) || null;
    const areaRule = !tableRule ? (tableGoals.find(g => g.scope_type === 'area' && g.area_id === t.area_id) || null) : null;
    const globalRule = (!tableRule && !areaRule) ? (tableGoals.find(g => g.scope_type === 'default' || g.scope_type === 'per_guest') || null) : null;
    const goalRule = tableRule || areaRule || globalRule || defaultGoalCfg;
    const goalSource = tableRule ? 'table' : (areaRule ? 'area' : (globalRule ? globalRule.scope_type : 'none'));
    const redPct = Number(goalRule?.threshold_red_pct ?? 50);
    const yellowPct = Number(goalRule?.threshold_yellow_pct ?? 100);
    const graceMin = Number(goalRule?.grace_period_min ?? 15);

    const activeTarget = liveSess?.target_amount
      || goalRule?.target_amount
      || (goalRule?.target_per_guest ? Number(goalRule.target_per_guest) * Number(liveSess?.guest_count || t.capacity_min || 2) : null);

    const liveElapsedMin = liveSess ? (minutesBetween(liveSess.occupied_at, nowIso) || 0) : 0;
    const sinceLastOrderMin = liveSess?.last_order_at ? minutesBetween(liveSess.last_order_at, nowIso) : null;
    const goalProg = activeTarget ? calcGoalProgress(currentConsumption, activeTarget) : null;

    // Classificação visual do Mapa Financeiro respeitando carência para mesas recém-ocupadas
    let financialColor = 'gray';
    let financialLabel = 'Sem sessão ativa';
    if (liveSess && (liveSess.status === 'open' || liveSess.status === 'bill_requested')) {
      if (!goalProg || !goalProg.available) {
        financialColor = 'neutral';
        financialLabel = 'Sem meta definida';
      } else if (liveElapsedMin < graceMin && goalProg.pct < redPct) {
        financialColor = 'grace';
        financialLabel = `Em carência (${Math.round(liveElapsedMin)} min)`;
      } else if (goalProg.pct >= yellowPct) {
        financialColor = 'green';
        financialLabel = `Meta atingida (${goalProg.pct}%)`;
      } else if (goalProg.pct >= redPct) {
        financialColor = 'yellow';
        financialLabel = `Em evolução (${goalProg.pct}%)`;
      } else {
        financialColor = 'red';
        financialLabel = `Abaixo de ${redPct}% (${goalProg.pct}%)`;
      }

      // Regras de alertas operacionais de mesa
      if (!liveSess.first_order_at && liveElapsedMin > graceMin) {
        operationalAlerts.push({
          table_id: t.id,
          table_code: t.table_code,
          type: 'waiting_first_order',
          severity: 'warning',
          message: `Mesa ${t.table_code} ocupada há ${Math.round(liveElapsedMin)} min sem 1º pedido`
        });
      }
      if (sinceLastOrderMin !== null && sinceLastOrderMin > 35 && liveSess.status === 'open') {
        operationalAlerts.push({
          table_id: t.id,
          table_code: t.table_code,
          type: 'idle_between_orders',
          severity: 'info',
          message: `Mesa ${t.table_code} sem novos pedidos há ${Math.round(sinceLastOrderMin)} min`
        });
      }
      if (liveSess.status === 'bill_requested') {
        const waitBill = minutesBetween(liveSess.bill_requested_at, nowIso) || 0;
        if (waitBill > 10) {
          operationalAlerts.push({
            table_id: t.id,
            table_code: t.table_code,
            type: 'waiting_bill',
            severity: 'critical',
            message: `Mesa ${t.table_code} aguardando fechamento da conta há ${Math.round(waitBill)} min`
          });
        }
      }
      if (goalProg?.available && goalProg.pct >= 80 && goalProg.pct < 100) {
        operationalAlerts.push({
          table_id: t.id,
          table_code: t.table_code,
          type: 'near_goal',
          severity: 'info',
          message: `Mesa ${t.table_code} a ${100 - goalProg.pct}% da meta (faltam ₲ ${Math.round(goalProg.remaining).toLocaleString('pt-BR')})`
        });
      }
    } else if (liveSess && liveSess.status === 'cleaning') {
      const cleanMin = minutesBetween(liveSess.cleaning_started_at, nowIso) || 0;
      if (cleanMin > 20) {
        operationalAlerts.push({
          table_id: t.id,
          table_code: t.table_code,
          type: 'excessive_cleaning',
          severity: 'warning',
          message: `Mesa ${t.table_code} em preparação/limpeza há ${Math.round(cleanMin)} min`
        });
      }
    }

    const occHours = occMin / 60;
    const eligibleMin = totalOpenHours * 60;
    const idleMin = eligibleMin > 0 ? Math.max(0, eligibleMin - occMin) : null;
    const seatHoursTable = Number(t.capacity_max || 2) * totalOpenHours;

    perTable.push({
      table_id: t.id,
      table_code: t.table_code,
      area_id: t.area_id,
      area_name: t.area_name,
      capacity_min: t.capacity_min,
      capacity_max: t.capacity_max,
      layout_x: t.layout_x,
      layout_y: t.layout_y,
      operational_status: t.current_status,
      waiter_name: liveSess?.waiter_name || t.assigned_waiter_name || null,
      active_cleaning: (t.current_status === 'cleaning' && activeCleanLog) ? {
        id: activeCleanLog.id,
        started_at: activeCleanLog.started_at,
        elapsed_min: Math.round(activeCleanElapsed || 0),
        buffer_min: cleaningBufferMin,
        trigger_source: activeCleanLog.trigger_source
      } : null,
      live_session: liveSess ? {
        session_id: liveSess.id,
        guest_count: liveSess.guest_count,
        occupied_minutes: Math.round(liveElapsedMin),
        since_last_order_min: sinceLastOrderMin !== null ? Math.round(sinceLastOrderMin) : null,
        current_consumption: round2(currentConsumption),
        target_amount: activeTarget ? round2(activeTarget) : null,
        goal_pct: goalProg?.pct ?? null,
        goal_remaining: goalProg?.remaining ?? null
      } : null,
      financial_map: {
        color: financialColor,
        label: financialLabel,
        thresholds: { red_below: redPct, yellow_below: yellowPct, grace_min: graceMin }
      },
      goal_config: {
        rule_id: tableRule?.id || areaRule?.id || globalRule?.id || null,
        is_custom: Boolean(tableRule),
        source: goalSource,
        scope_type: goalRule?.scope_type || 'default',
        target_amount: goalRule?.target_amount !== null && goalRule?.target_amount !== undefined ? Number(goalRule.target_amount) : null,
        target_per_guest: goalRule?.target_per_guest !== null && goalRule?.target_per_guest !== undefined ? Number(goalRule.target_per_guest) : null,
        threshold_red_pct: redPct,
        threshold_yellow_pct: yellowPct,
        grace_period_min: graceMin
      },
      metrics: {
        revenue,
        revenue_per_occupied_hour: occHours > 0 ? round2(revenue / occHours) : null,
        revenue_per_available_hour: totalOpenHours > 0 ? round2(revenue / totalOpenHours) : null,
        ticket_per_session: tSessions.length > 0 ? round2(revenue / tSessions.length) : null,
        ticket_per_person: guests > 0 ? round2(revenue / guests) : null,
        turnover_count: tSessions.length,
        orders_count: validOrders.length,
        cancelled_count: cancelledOrders.length,
        guests_count: guests,
        occupied_minutes: Math.round(occMin),
        idle_minutes: idleMin !== null ? Math.round(idleMin) : null,
        occupancy_rate_pct: calcOccupancyRate(occMin, eligibleMin).value,
        revpash: calcRevPASH(revenue, seatHoursTable),
        reservations_count: reservationsCount,
        reservations_checked_in_count: reservationsCheckedIn,
        reservations_no_show_count: reservationsNoShow,
        reservations_cancelled_count: reservationsCancelled,
        cleaning_count: tCleanLogs.length,
        avg_cleaning_min: tCleanLogs.length > 0 ? round2(tableCleanMinSum / tCleanLogs.length) : null
      }
    });
  }

  const totalTableReservations = perTable.reduce((s, r) => s + r.metrics.reservations_count, 0);
  const reservationsRanking = perTable
    .map(row => ({
      table_id: row.table_id,
      table_code: row.table_code,
      area_name: row.area_name || 'Salão',
      capacity_max: row.capacity_max,
      reservations_count: row.metrics.reservations_count,
      checked_in_count: row.metrics.reservations_checked_in_count,
      no_show_count: row.metrics.reservations_no_show_count,
      cancelled_count: row.metrics.reservations_cancelled_count,
      share_pct: totalTableReservations > 0
        ? round2((row.metrics.reservations_count / totalTableReservations) * 100)
        : 0
    }))
    .sort((a, b) =>
      (b.reservations_count - a.reservations_count)
      || (b.checked_in_count - a.checked_in_count)
      || String(a.table_code).localeCompare(String(b.table_code), 'pt-BR', { numeric: true })
    );

  const mostReservedTable = reservationsRanking.length > 0 && totalTableReservations > 0
    ? {
        table_id: reservationsRanking[0].table_id,
        table_code: reservationsRanking[0].table_code,
        area_name: reservationsRanking[0].area_name,
        count: reservationsRanking[0].reservations_count
      }
    : null;
  const leastReservedRow = reservationsRanking[reservationsRanking.length - 1];
  const leastReservedTable = leastReservedRow && totalTableReservations > 0
    ? {
        table_id: leastReservedRow.table_id,
        table_code: leastReservedRow.table_code,
        area_name: leastReservedRow.area_name,
        count: leastReservedRow.reservations_count
      }
    : null;

  // RevPASH agregado por ambiente (dining_area)
  const areaMap = new Map();
  for (const row of perTable) {
    const aKey = row.area_id || 'sem-area';
    if (!areaMap.has(aKey)) areaMap.set(aKey, { area_id: aKey, area_name: row.area_name || 'Geral', revenue: 0, seats: 0, tables: 0 });
    const a = areaMap.get(aKey);
    a.revenue += row.metrics.revenue;
    a.seats += Number(row.capacity_max || 2);
    a.tables += 1;
  }
  const revpashByArea = [...areaMap.values()].map(a => ({
    ...a,
    revenue: round2(a.revenue),
    revpash: calcRevPASH(a.revenue, a.seats * totalOpenHours)
  }));

  const eligibleTotalMin = tables.length * totalOpenHours * 60;

  return {
    module: 'tables',
    currency_code: restaurant?.currency_code || 'PYG',
    kpis: {
      total_tables: tables.length,
      occupied_now: tables.filter(t => t.current_status === 'occupied' || t.current_status === 'bill_requested').length,
      cleaning_now: tables.filter(t => t.current_status === 'cleaning').length,
      available_now: tables.filter(t => t.current_status === 'available').length,
      reserved_now: tables.filter(t => t.current_status === 'reserved').length,
      total_revenue: round2(totalPeriodRevenue),
      revpash: calcRevPASH(totalPeriodRevenue, availableSeatHours),
      occupancy_rate_pct: calcOccupancyRate(totalOccupiedMinutes, eligibleTotalMin),
      total_turnover: sessions.length,
      avg_turnover_per_table: tables.length > 0 ? round2(sessions.length / tables.length) : 0,
      avg_stay_min: totalStaysCount > 0 ? round2(totalStayMinutes / totalStaysCount) : null,
      avg_time_to_first_order_min: firstOrderCount > 0 ? round2(totalFirstOrderMin / firstOrderCount) : null,
      avg_bill_closing_min: billCloseCount > 0 ? round2(totalBillCloseMin / billCloseCount) : null,
      avg_cleaning_min: prepCount > 0 ? round2(totalPrepMin / prepCount) : null,
      avg_prep_time_min: prepCount > 0 ? round2(totalPrepMin / prepCount) : null,
      total_cleanings: cleaningLogsPeriod.filter(l => l.status === 'completed').length,
      auto_timeout_cleanings: cleaningLogsPeriod.filter(l => l.status === 'completed' && l.completion_reason === 'auto_timeout').length,
      ticket_per_person: totalGuests > 0 ? round2(totalPeriodRevenue / totalGuests) : null,
      open_consumption_total: round2(perTable.reduce((s, r) => s + (r.live_session?.current_consumption || 0), 0)),
      total_table_reservations: totalTableReservations,
      most_reserved_table: mostReservedTable,
      least_reserved_table: leastReservedTable
    },
    revpash_by_area: revpashByArea,
    reservations_ranking: reservationsRanking,
    tables: perTable,
    operational_alerts: operationalAlerts,
    cleaning_summary: {
      buffer_min: cleaningBufferMin,
      cleaning_now: tables.filter(t => t.current_status === 'cleaning').length,
      total_cleanings: cleaningLogsPeriod.filter(l => l.status === 'completed').length,
      auto_timeout_cleanings: cleaningLogsPeriod.filter(l => l.status === 'completed' && l.completion_reason === 'auto_timeout').length,
      avg_prep_time_min: prepCount > 0 ? round2(totalPrepMin / prepCount) : null,
      by_waiter: cleaningByWaiter
    },
    table_goals: tableGoals
  };
}
