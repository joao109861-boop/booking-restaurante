import {
  round2,
  safeDivide,
  calcRevenuePerOpenHour,
  calcTicketPerCustomer,
  calcTicketPerOrder,
  calcTicketPerSession,
  calcGrossMargin,
  calcGrossMarginPct,
  calcContributionMargin,
  calcContributionMarginPct,
  calcOperatingProfit,
  calcBreakEvenPoint,
  calcGoalProgress,
  calcProjectedRevenue,
  unavailable
} from '../formulas.js';
import {
  daysBetween,
  getIsoWeekday,
  getLocalHourAndWeekday,
  matchesTimeFilters
} from '../filters.js';

function parseHourMin(hhmm) {
  if (!hhmm || typeof hhmm !== 'string' || !hhmm.includes(':')) return null;
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

function durationHoursBetween(startIso, endIso, pauseMin = 0) {
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return 0;
  return Math.max(0, (e - s) / 3600000 - Number(pauseMin || 0) / 60);
}

/**
 * Calcula horas efetivamente abertas no período usando restaurant_operating_sessions
 * ou fallback explícito para restaurant_hours.
 */
export async function computeOpenHours(db, restaurantId, filters) {
  const sessions = await db.prepare(`
    SELECT * FROM restaurant_operating_sessions
    WHERE restaurant_id=? AND operational_date BETWEEN ? AND ?
    ORDER BY actual_open_at ASC
  `).all(restaurantId, filters.startDate, filters.endDate);

  const filteredSessions = filters.shift
    ? sessions.filter(s => s.shift_name === filters.shift)
    : sessions;

  if (filteredSessions.length > 0) {
    let totalHours = 0;
    const byShift = new Map();
    const nowIso = new Date().toISOString();

    for (const s of filteredSessions) {
      if (filters.weekday !== null && getIsoWeekday(s.operational_date) !== filters.weekday) continue;
      const endRef = s.actual_close_at || (s.status === 'open' ? nowIso : s.scheduled_close_at);
      const hrs = durationHoursBetween(s.actual_open_at, endRef, s.pause_minutes);
      totalHours += hrs;
      byShift.set(s.shift_name, (byShift.get(s.shift_name) || 0) + hrs);
    }
    return {
      total_hours: round2(totalHours),
      source: 'operating_sessions',
      by_shift: Object.fromEntries([...byShift.entries()].map(([k, v]) => [k, round2(v)])),
      sessions: filteredSessions
    };
  }

  // Fallback para restaurant_hours cadastrados
  const hoursRows = await db.prepare(
    'SELECT weekday, opens_at, closes_at, is_closed FROM restaurant_hours WHERE restaurant_id=?'
  ).all(restaurantId);

  if (!hoursRows.length) {
    return { total_hours: 0, source: 'unavailable', by_shift: {}, sessions: [] };
  }

  let totalHours = 0;
  const nDays = daysBetween(filters.startDate, filters.endDate);
  const startDt = new Date(`${filters.startDate}T12:00:00Z`);

  for (let i = 0; i < nDays; i++) {
    const dt = new Date(startDt.getTime() + i * 86400000);
    const iso = dt.toISOString().slice(0, 10);
    const wd = getIsoWeekday(iso);
    if (filters.weekday !== null && wd !== filters.weekday) continue;

    const dayTurns = hoursRows.filter(h => Number(h.weekday) === wd && !h.is_closed);
    for (const turn of dayTurns) {
      const startMin = parseHourMin(turn.opens_at);
      let endMin = parseHourMin(turn.closes_at);
      if (startMin === null || endMin === null) continue;
      if (endMin <= startMin) endMin += 1440; // Virada após meia-noite
      totalHours += (endMin - startMin) / 60;
    }
  }

  return {
    total_hours: round2(totalHours),
    source: 'scheduled_hours_fallback',
    by_shift: {},
    sessions: []
  };
}

/**
 * Resolve o conjunto filtrado de snapshots financeiros e itens de pedido no período.
 */
async function loadFinancialSlice(db, restaurantId, startDate, endDate, filters, cutoffTime = null) {
  let snapshots = await db.prepare(`
    SELECT s.*, t.area_id, t.table_code, w.name AS waiter_name
    FROM sales_financial_snapshots s
    LEFT JOIN restaurant_tables t ON t.id = s.table_id
    LEFT JOIN waiters w ON w.id = s.waiter_id
    WHERE s.restaurant_id = ?
      AND s.operational_date BETWEEN ? AND ?
    ORDER BY s.recognized_at ASC
  `).all(restaurantId, startDate, endDate);

  // Fallback para pedidos ainda sem snapshot sincronizado (retrocompatibilidade)
  if (snapshots.length === 0) {
    const legacyOrders = await db.prepare(`
      SELECT o.*, t.area_id, t.table_code
      FROM table_orders o
      LEFT JOIN restaurant_tables t ON t.id = o.table_id
      WHERE o.restaurant_id = ?
        AND substr(o.created_at, 1, 10) BETWEEN ? AND ?
    `).all(restaurantId, startDate, endDate);

    for (const o of legacyOrders) {
      const items = await db.prepare('SELECT quantity, unit_price, unit_cost_snapshot, discount_amount, cancelled_at FROM table_order_items WHERE order_id=?').all(o.id);
      const gross = items.filter(i => !i.cancelled_at).reduce((s, i) => s + Number(i.quantity || 1) * Number(i.unit_price || 0), 0);
      const cancelled = o.status === 'cancelled'
        ? items.reduce((s, i) => s + Number(i.quantity || 1) * Number(i.unit_price || 0), 0)
        : items.filter(i => i.cancelled_at).reduce((s, i) => s + Number(i.quantity || 1) * Number(i.unit_price || 0), 0);
      const net = o.status === 'cancelled' ? 0 : Math.max(0, gross - Number(o.discount_amount || 0));
      snapshots.push({
        id: o.id,
        order_id: o.id,
        table_session_id: o.table_session_id,
        table_id: o.table_id,
        area_id: o.area_id,
        table_code: o.table_code,
        waiter_id: o.waiter_id,
        channel: o.channel || (o.reservation_id ? 'reservation' : 'dine_in'),
        operational_date: (o.created_at || '').slice(0, 10),
        recognized_at: o.created_at,
        gross_amount: gross,
        discount_amount: Number(o.discount_amount || 0),
        cancelled_amount: cancelled,
        refunded_amount: 0,
        net_amount: net,
        tip_amount: Number(o.tip_amount || 0),
        service_fee_amount: Number(o.service_fee_amount || 0),
        tax_amount: Number(o.tax_amount || 0),
        payment_fee_amount: 0,
        cmv_amount: null,
        cmv_source: 'unavailable',
        received_amount: o.status === 'delivered' ? net : 0,
        receivable_amount: o.status === 'delivered' ? 0 : net,
        payment_methods_json: null,
        status: o.status === 'cancelled' ? 'cancelled' : (o.status === 'delivered' ? 'paid' : 'open')
      });
    }
  }

  snapshots = snapshots.filter(s => {
    if (!matchesTimeFilters(s.recognized_at, filters)) return false;
    if (cutoffTime && s.operational_date === endDate) {
      const local = getLocalHourAndWeekday(s.recognized_at, filters.timezone);
      const iso = s.recognized_at.includes('T') ? s.recognized_at : `${s.recognized_at.replace(' ', 'T')}Z`;
      const hm = new Intl.DateTimeFormat('en-GB', { timeZone: filters.timezone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
      if (hm > cutoffTime.slice(0, 5) && local.date === endDate) return false;
    }
    if (filters.areaId && s.area_id !== filters.areaId) return false;
    if (filters.tableId && s.table_id !== filters.tableId) return false;
    if (filters.waiterId && s.waiter_id !== filters.waiterId) return false;
    if (filters.channel && s.channel !== filters.channel) return false;
    if (filters.paymentMethod) {
      let methods = [];
      try { methods = JSON.parse(s.payment_methods_json || '[]'); } catch { methods = []; }
      if (!methods.some(m => String(m.method || '').toLowerCase() === filters.paymentMethod.toLowerCase())) {
        return false;
      }
    }
    return true;
  });

  // Se filtro por categoria ou produto estiver ativo, restringe pelos itens correspondentes
  const orderIds = snapshots.map(s => s.order_id).filter(Boolean);
  let orderItems = [];
  if (orderIds.length > 0) {
    const chunked = [];
    for (let i = 0; i < orderIds.length; i += 60) {
      const sub = orderIds.slice(i, i + 60);
      const ph = sub.map(() => '?').join(',');
      const rows = await db.prepare(`
        SELECT oi.*, p.name AS product_name, p.category_id, c.name AS category_name
        FROM table_order_items oi
        JOIN products p ON p.id = oi.product_id
        LEFT JOIN product_categories c ON c.id = p.category_id
        WHERE oi.order_id IN (${ph})
      `).all(...sub);
      chunked.push(...rows);
    }
    orderItems = chunked;
  }

  if (filters.categoryId || filters.productId) {
    orderItems = orderItems.filter(it => {
      if (filters.categoryId && it.category_id !== filters.categoryId) return false;
      if (filters.productId && it.product_id !== filters.productId) return false;
      return true;
    });
    const allowedOrders = new Set(orderItems.map(it => it.order_id));
    snapshots = snapshots.filter(s => s.order_id && allowedOrders.has(s.order_id));
  }

  return { snapshots, orderItems };
}

export async function getFinancialAnalytics(db, restaurantId, filters) {
  const restaurant = await db.prepare('SELECT id, name, currency_code, timezone FROM restaurants WHERE id=?').get(restaurantId);
  const { snapshots, orderItems } = await loadFinancialSlice(db, restaurantId, filters.startDate, filters.endDate, filters);
  const openHoursInfo = await computeOpenHours(db, restaurantId, filters);

  const validSnapshots = snapshots.filter(s => s.status !== 'cancelled');
  const openSnapshots = validSnapshots.filter(s => s.status === 'open');
  const recognizedSnapshots = validSnapshots.filter(s => s.status !== 'open');

  // Integridade financeira: distinguir pedidos realizados, mesas abertas, vendas reconhecidas, recebidos e a receber
  const grossRevenue = validSnapshots.reduce((sum, s) => sum + Number(s.gross_amount || 0), 0);
  const discountsTotal = validSnapshots.reduce((sum, s) => sum + Number(s.discount_amount || 0), 0);
  const cancelledTotal = snapshots.reduce((sum, s) => sum + Number(s.cancelled_amount || 0), 0);
  const refundedTotal = snapshots.reduce((sum, s) => sum + Number(s.refunded_amount || 0), 0);
  const netRevenue = Math.max(0, validSnapshots.reduce((sum, s) => sum + Number(s.net_amount || 0), 0) - refundedTotal);
  const openTablesConsumption = openSnapshots.reduce((sum, s) => sum + Number(s.net_amount || 0), 0);
  const recognizedSalesTotal = recognizedSnapshots.reduce((sum, s) => sum + Number(s.net_amount || 0), 0);
  const receivedTotal = validSnapshots.reduce((sum, s) => sum + Number(s.received_amount || 0), 0);
  const receivableTotal = validSnapshots.reduce((sum, s) => sum + Number(s.receivable_amount || 0), 0);
  const tipsTotal = validSnapshots.reduce((sum, s) => sum + Number(s.tip_amount || 0), 0);
  const serviceFeeTotal = validSnapshots.reduce((sum, s) => sum + Number(s.service_fee_amount || 0), 0);
  const taxesTotal = validSnapshots.reduce((sum, s) => sum + Number(s.tax_amount || 0), 0);
  const paymentFeesTotal = validSnapshots.reduce((sum, s) => sum + Number(s.payment_fee_amount || 0), 0);

  // CMV real apenas quando snapshots possuem custo válido
  const snapshotsWithCmv = validSnapshots.filter(s => s.cmv_amount !== null && s.cmv_amount !== undefined && s.cmv_source !== 'unavailable');
  const hasCompleteCmv = validSnapshots.length > 0 && snapshotsWithCmv.length === validSnapshots.length;
  const hasPartialCmv = snapshotsWithCmv.length > 0 && snapshotsWithCmv.length < validSnapshots.length;
  const cmvTotal = snapshotsWithCmv.length > 0
    ? round2(snapshotsWithCmv.reduce((sum, s) => sum + Number(s.cmv_amount || 0), 0))
    : null;

  // Despesas fixas e variáveis lançadas no período
  const costEntries = await db.prepare(`
    SELECT * FROM financial_cost_entries
    WHERE restaurant_id=? AND active=1
  `).all(restaurantId);

  const fixedCostEntries = costEntries.filter(c => c.cost_type === 'fixed');
  const varExpenseEntries = costEntries.filter(c => c.cost_type === 'variable_expense');

  const spanDays = daysBetween(filters.startDate, filters.endDate);
  const prorateCost = entry => {
    const amt = Number(entry.fixed_amount || 0);
    if (entry.recurrence === 'daily') return amt * spanDays;
    if (entry.recurrence === 'weekly') return amt * (spanDays / 7);
    if (entry.recurrence === 'monthly') return amt * (spanDays / 30);
    if (entry.recurrence === 'annual') return amt * (spanDays / 365);
    return amt;
  };

  const fixedCostsTotal = fixedCostEntries.length > 0
    ? round2(fixedCostEntries.reduce((s, e) => s + prorateCost(e), 0))
    : null;

  const variableExpensesTotal = round2(
    paymentFeesTotal + varExpenseEntries.reduce((s, e) => {
      if (Number(e.rate_percent || 0) > 0) return s + netRevenue * (Number(e.rate_percent) / 100);
      return s + prorateCost(e);
    }, 0)
  );

  // Sessões de mesa para clientes atendidos e sessões
  const tableSessions = await db.prepare(`
    SELECT id, guest_count FROM table_sessions
    WHERE restaurant_id=? AND substr(occupied_at, 1, 10) BETWEEN ? AND ? AND status != 'merged'
  `).all(restaurantId, filters.startDate, filters.endDate);

  const sessionIdsInValid = new Set(validSnapshots.map(s => s.table_session_id).filter(Boolean));
  const attendedCustomers = tableSessions.length > 0
    ? tableSessions.reduce((s, ts) => s + Number(ts.guest_count || 1), 0)
    : null;
  const sessionsCount = sessionIdsInValid.size || tableSessions.length || null;

  const grossMargin = hasCompleteCmv ? calcGrossMargin(netRevenue, cmvTotal) : unavailable(hasPartialCmv ? 'CMV parcialmente cadastrado nos produtos vendidos' : 'CMV indisponível (sem ficha técnica/custo nos itens)');
  const grossMarginPct = grossMargin.available ? calcGrossMarginPct(grossMargin.value, netRevenue) : unavailable(grossMargin.reason);
  const contributionMargin = hasCompleteCmv
    ? calcContributionMargin(netRevenue, cmvTotal, variableExpensesTotal)
    : unavailable('CMV completo necessário para apurar margem de contribuição');
  const contributionMarginPct = contributionMargin.available
    ? calcContributionMarginPct(contributionMargin.value, netRevenue)
    : unavailable(contributionMargin.reason);
  const operatingProfit = (hasCompleteCmv && fixedCostsTotal !== null)
    ? calcOperatingProfit(netRevenue, cmvTotal, variableExpensesTotal, fixedCostsTotal)
    : unavailable('Cadastre custos fixos e custos de produtos para apurar lucro operacional');
  const breakEven = (fixedCostsTotal !== null && contributionMarginPct.available)
    ? calcBreakEvenPoint(fixedCostsTotal, contributionMarginPct.value)
    : unavailable('Custos fixos e margem de contribuição necessários para ponto de equilíbrio');

  // Faturamento diário / semanal / mensal / anual acumulados (usando data de referência do restaurante)
  const monthPrefix = filters.todayStr.slice(0, 7);
  const yearPrefix = filters.todayStr.slice(0, 4);
  const summaryRows = await db.prepare(`
    SELECT
      SUM(CASE WHEN operational_date = ? AND status != 'cancelled' THEN net_amount - refunded_amount ELSE 0 END) AS daily_rev,
      SUM(CASE WHEN operational_date >= date(?, '-6 days') AND operational_date <= ? AND status != 'cancelled' THEN net_amount - refunded_amount ELSE 0 END) AS weekly_rev,
      SUM(CASE WHEN substr(operational_date,1,7) = ? AND status != 'cancelled' THEN net_amount - refunded_amount ELSE 0 END) AS monthly_rev,
      SUM(CASE WHEN substr(operational_date,1,4) = ? AND status != 'cancelled' THEN net_amount - refunded_amount ELSE 0 END) AS annual_rev
    FROM sales_financial_snapshots
    WHERE restaurant_id = ?
  `).get(filters.todayStr, filters.todayStr, filters.todayStr, monthPrefix, yearPrefix, restaurantId);

  // Breakdowns
  const byCategoryMap = new Map();
  const byProductMap = new Map();
  for (const it of orderItems) {
    if (it.cancelled_at) continue;
    const lineRev = Math.max(0, Number(it.quantity || 1) * Number(it.unit_price || 0) - Number(it.discount_amount || 0));
    const catKey = it.category_id || 'sem-categoria';
    if (!byCategoryMap.has(catKey)) byCategoryMap.set(catKey, { category_id: catKey, name: it.category_name || 'Sem categoria', revenue: 0, units: 0 });
    byCategoryMap.get(catKey).revenue += lineRev;
    byCategoryMap.get(catKey).units += Number(it.quantity || 1);

    if (!byProductMap.has(it.product_id)) byProductMap.set(it.product_id, { product_id: it.product_id, name: it.product_name, category_name: it.category_name, revenue: 0, units: 0 });
    byProductMap.get(it.product_id).revenue += lineRev;
    byProductMap.get(it.product_id).units += Number(it.quantity || 1);
  }

  const byChannelMap = new Map();
  const byPaymentMap = new Map();
  const byDateMap = new Map();
  const byHourMap = new Map();
  const byWeekdayMap = new Map();
  const heatmapMap = new Map(); // weekday::hour -> { revenue, count }

  for (const s of validSnapshots) {
    const net = Math.max(0, Number(s.net_amount || 0) - Number(s.refunded_amount || 0));
    const ch = s.channel || 'dine_in';
    byChannelMap.set(ch, (byChannelMap.get(ch) || 0) + net);

    if (s.payment_methods_json) {
      try {
        const methods = JSON.parse(s.payment_methods_json);
        for (const m of methods) {
          const mk = String(m.method || 'other').toLowerCase();
          byPaymentMap.set(mk, (byPaymentMap.get(mk) || 0) + Number(m.amount || 0));
        }
      } catch {}
    }

    const opDate = s.operational_date;
    if (!byDateMap.has(opDate)) byDateMap.set(opDate, { date: opDate, revenue: 0, orders: 0, gross: 0 });
    const dEntry = byDateMap.get(opDate);
    dEntry.revenue += net;
    dEntry.gross += Number(s.gross_amount || 0);
    dEntry.orders += 1;

    const { hour, weekday } = getLocalHourAndWeekday(s.recognized_at, filters.timezone);
    if (hour !== null) {
      byHourMap.set(hour, (byHourMap.get(hour) || 0) + net);
      if (weekday !== null) {
        byWeekdayMap.set(weekday, (byWeekdayMap.get(weekday) || 0) + net);
        const hKey = `${weekday}:${hour}`;
        if (!heatmapMap.has(hKey)) heatmapMap.set(hKey, { weekday, hour, revenue: 0, orders: 0 });
        heatmapMap.get(hKey).revenue += net;
        heatmapMap.get(hKey).orders += 1;
      }
    }
  }

  // Por turno (cruzamento com restaurant_operating_sessions)
  const byShift = [];
  for (const [shiftName, hrs] of Object.entries(openHoursInfo.by_shift || {})) {
    const sessIds = openHoursInfo.sessions.filter(os => os.shift_name === shiftName);
    let rev = 0;
    let cmvS = 0;
    let cmvOk = true;
    for (const s of validSnapshots) {
      const inShift = sessIds.some(os => {
        const endIso = os.actual_close_at || new Date().toISOString();
        return s.recognized_at >= os.actual_open_at && s.recognized_at <= endIso;
      });
      if (inShift) {
        rev += Math.max(0, Number(s.net_amount || 0) - Number(s.refunded_amount || 0));
        if (s.cmv_amount !== null && s.cmv_amount !== undefined) cmvS += Number(s.cmv_amount);
        else cmvOk = false;
      }
    }
    byShift.push({
      shift_name: shiftName,
      open_hours: hrs,
      revenue: round2(rev),
      revenue_per_hour: hrs > 0 ? round2(rev / hrs) : null,
      contribution_margin: cmvOk && rev > 0 ? round2(rev - cmvS) : null
    });
  }

  // Metas financeiras vigentes no período
  const goals = await db.prepare(`
    SELECT * FROM financial_goals
    WHERE restaurant_id=? AND active=1
      AND period_start <= ? AND period_end >= ?
    ORDER BY created_at DESC
  `).all(restaurantId, filters.endDate, filters.startDate);

  const primaryGoal = goals.find(g => !g.shift_name && !g.category_id && !g.channel) || goals[0] || null;
  const goalProgress = calcGoalProgress(netRevenue, primaryGoal?.target_amount || 0);

  // Projeção com média histórica
  let comparison = null;
  let historicalAvg = null;
  if (filters.compareRange) {
    const cmpSlice = await loadFinancialSlice(
      db,
      restaurantId,
      filters.compareRange.startDate,
      filters.compareRange.endDate,
      filters,
      filters.compareRange.cutoffTime
    );
    const cmpValid = cmpSlice.snapshots.filter(s => s.status !== 'cancelled');
    const cmpNet = Math.max(0, cmpValid.reduce((sum, s) => sum + Number(s.net_amount || 0) - Number(s.refunded_amount || 0), 0));
    historicalAvg = cmpNet > 0 ? cmpNet : null;
    comparison = {
      mode: filters.compareRange.mode,
      note: filters.compareRange.note,
      start_date: filters.compareRange.startDate,
      end_date: filters.compareRange.endDate,
      previous_net_revenue: round2(cmpNet),
      delta_pct: cmpNet > 0 ? round2(((netRevenue - cmpNet) / cmpNet) * 100) : null
    };
  }

  const elapsedRatio = filters.isIncompleteEnd
    ? Math.min(1, Math.max(0.1, (daysBetween(filters.startDate, filters.todayStr) - 0.5) / Math.max(1, spanDays)))
    : 1;
  const projection = filters.isIncompleteEnd
    ? calcProjectedRevenue(netRevenue, elapsedRatio, historicalAvg)
    : { value: round2(netRevenue), available: true, is_estimated: false, reason: 'Período já encerrado' };

  const hourlyArray = Array.from({ length: 24 }, (_, h) => ({
    hour: `${String(h).padStart(2, '0')}:00`,
    hour_num: h,
    revenue: round2(byHourMap.get(h) || 0)
  }));
  const rankedHours = [...hourlyArray].filter(x => x.revenue > 0).sort((a, b) => b.revenue - a.revenue);

  return {
    module: 'financial',
    currency_code: restaurant?.currency_code || 'PYG',
    timezone: filters.timezone,
    period: { start_date: filters.startDate, end_date: filters.endDate, is_incomplete: filters.isIncompleteEnd },
    kpis: {
      gross_revenue: round2(grossRevenue),
      net_revenue: round2(netRevenue),
      daily_revenue: round2(summaryRows?.daily_rev || 0),
      weekly_revenue: round2(summaryRows?.weekly_rev || 0),
      monthly_revenue: round2(summaryRows?.monthly_rev || 0),
      annual_revenue: round2(summaryRows?.annual_rev || 0),
      revenue_per_open_hour: calcRevenuePerOpenHour(netRevenue, openHoursInfo.total_hours),
      open_hours: openHoursInfo.total_hours,
      open_hours_source: openHoursInfo.source,
      ticket_per_customer: calcTicketPerCustomer(netRevenue, attendedCustomers),
      ticket_per_order: calcTicketPerOrder(netRevenue, validSnapshots.length),
      ticket_per_session: calcTicketPerSession(netRevenue, sessionsCount),
      cmv: cmvTotal !== null
        ? { value: cmvTotal, available: true, is_estimated: false, coverage_pct: round2((snapshotsWithCmv.length / Math.max(1, validSnapshots.length)) * 100) }
        : unavailable('Custos de produtos indisponíveis no período'),
      gross_margin: grossMargin,
      gross_margin_pct: grossMarginPct,
      contribution_margin: contributionMargin,
      contribution_margin_pct: contributionMarginPct,
      operating_profit: operatingProfit,
      break_even_point: breakEven,
      fixed_costs_total: fixedCostsTotal,
      variable_expenses_total: variableExpensesTotal,
      discounts_total: round2(discountsTotal),
      cancellations_total: round2(cancelledTotal),
      refunds_total: round2(refundedTotal),
      payment_fees_total: round2(paymentFeesTotal),
      tips_total: round2(tipsTotal),
      service_fee_total: round2(serviceFeeTotal),
      taxes_total: round2(taxesTotal),
      goal: goalProgress,
      projection
    },
    financial_integrity: {
      orders_count: validSnapshots.length,
      open_tables_consumption: round2(openTablesConsumption),
      recognized_sales: round2(recognizedSalesTotal),
      received_amount: round2(receivedTotal),
      receivable_amount: round2(receivableTotal)
    },
    breakdowns: {
      by_category: [...byCategoryMap.values()].sort((a, b) => b.revenue - a.revenue).map(x => ({ ...x, revenue: round2(x.revenue) })),
      by_product: [...byProductMap.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 25).map(x => ({ ...x, revenue: round2(x.revenue) })),
      by_channel: [...byChannelMap.entries()].map(([channel, revenue]) => ({ channel, revenue: round2(revenue) })),
      by_payment_method: [...byPaymentMap.entries()].map(([method, amount]) => ({ method, amount: round2(amount) })),
      by_shift: byShift,
      by_weekday: [1, 2, 3, 4, 5, 6, 7].map(wd => ({ weekday: wd, revenue: round2(byWeekdayMap.get(wd) || 0) }))
    },
    charts: {
      daily_series: [...byDateMap.values()].sort((a, b) => a.date.localeCompare(b.date)).map(d => ({ ...d, revenue: round2(d.revenue), gross: round2(d.gross) })),
      hourly_revenue: hourlyArray,
      top_hours: rankedHours.slice(0, 5),
      bottom_hours: [...rankedHours].reverse().slice(0, 5),
      weekly_heatmap: [...heatmapMap.values()].map(h => ({ ...h, revenue: round2(h.revenue) }))
    },
    goals_list: goals,
    cost_entries: costEntries,
    operating_sessions: openHoursInfo.sessions,
    comparison
  };
}
