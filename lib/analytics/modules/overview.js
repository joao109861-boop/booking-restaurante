import { getFinancialAnalytics } from './financial.js';
import { getTablesAnalytics } from './tables.js';
import { getWaitersAnalytics } from './waiters.js';
import { getReservationsAnalytics } from './reservations.js';
import { getDigitalAnalytics } from './digital.js';
import { getMenuAnalytics } from './menu.js';
import { round2 } from '../formulas.js';

function evalOperator(val, op, threshold) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return false;
  const v = Number(val);
  const t = Number(threshold);
  if (op === 'lt') return v < t;
  if (op === 'lte') return v <= t;
  if (op === 'gt') return v > t;
  if (op === 'gte') return v >= t;
  if (op === 'eq') return v === t;
  return false;
}

/**
 * Gera alertas reais a partir das regras configuradas em alert_rules.
 * Nunca fabrica alertas fictícios quando os dados estiverem ausentes.
 */
export async function evaluateRestaurantAlerts(db, restaurantId, modulesData) {
  const rules = await db.prepare(
    'SELECT * FROM alert_rules WHERE restaurant_id=? AND enabled=1'
  ).all(restaurantId);

  const alerts = [];
  const nowIso = new Date().toISOString();
  const { financial, tables, waiters, reservations, digital, menu } = modulesData;

  for (const r of rules) {
    if (r.metric_code === 'FIN_GOAL_PCT' && financial?.kpis?.goal?.available) {
      const val = financial.kpis.goal.pct;
      if (evalOperator(val, r.operator, r.threshold_value)) {
        alerts.push({
          rule_key: r.rule_key,
          title: r.title,
          module_key: 'financial',
          metric_code: r.metric_code,
          reason: `Percentual da meta financeira em ${val}% (limite ${r.threshold_value}%)`,
          current_value: val,
          threshold_value: r.threshold_value,
          triggered_at: nowIso,
          severity: r.severity,
          suggestion: 'Revisar giro de mesas, ações promocionais do turno e desempenho por canal.'
        });
      }
    }

    if (r.metric_code === 'RES_VISIT_TO_RESERVATION_PCT' && reservations?.kpis?.visit_to_reservation_pct?.available && digital?.kpis?.page_visits >= 10) {
      const val = reservations.kpis.visit_to_reservation_pct.value;
      if (evalOperator(val, r.operator, r.threshold_value)) {
        alerts.push({
          rule_key: r.rule_key,
          title: r.title,
          module_key: 'reservations',
          metric_code: r.metric_code,
          reason: `Conversão visita → reserva em ${val}% (${reservations.kpis.total_reservations} reservas / ${digital.kpis.page_visits} visitas)`,
          current_value: val,
          threshold_value: r.threshold_value,
          triggered_at: nowIso,
          severity: r.severity,
          suggestion: 'Avaliar disponibilidade de horários, fotos principais e valor de sinal.'
        });
      }
    }

    if (r.metric_code === 'RES_NOSHOW_RATE_PCT' && reservations?.kpis?.no_show_rate_pct?.available) {
      const val = reservations.kpis.no_show_rate_pct.value;
      if (evalOperator(val, r.operator, r.threshold_value)) {
        alerts.push({
          rule_key: r.rule_key,
          title: r.title,
          module_key: 'reservations',
          metric_code: r.metric_code,
          reason: `Taxa de no-show em ${val}% (acima do limite de ${r.threshold_value}%)`,
          current_value: val,
          threshold_value: r.threshold_value,
          triggered_at: nowIso,
          severity: r.severity,
          suggestion: 'Reforçar confirmação prévia por WhatsApp ou exigir sinal em horários de pico.'
        });
      }
    }

    if (r.metric_code === 'TBL_WAIT_FIRST_ORDER_MIN' && tables?.operational_alerts) {
      for (const oa of tables.operational_alerts.filter(a => a.type === 'waiting_first_order')) {
        alerts.push({
          rule_key: r.rule_key,
          title: `${r.title} (${oa.table_code})`,
          module_key: 'tables',
          metric_code: r.metric_code,
          reason: oa.message,
          current_value: null,
          threshold_value: r.threshold_value,
          triggered_at: nowIso,
          severity: r.severity,
          suggestion: 'Acionar garçom responsável para recepcionar a mesa.'
        });
      }
    }

    if (r.metric_code === 'TBL_WAIT_BILL_MIN' && tables?.operational_alerts) {
      for (const oa of tables.operational_alerts.filter(a => a.type === 'waiting_bill')) {
        alerts.push({
          rule_key: r.rule_key,
          title: `${r.title} (${oa.table_code})`,
          module_key: 'tables',
          metric_code: r.metric_code,
          reason: oa.message,
          current_value: null,
          threshold_value: r.threshold_value,
          triggered_at: nowIso,
          severity: r.severity,
          suggestion: 'Priorizar entrega da comanda/maquininha para acelerar giro de mesa.'
        });
      }
    }

    if (r.metric_code === 'MENU_VIEW_TO_BUY_PCT' && menu?.commercial_opportunities) {
      for (const opp of menu.commercial_opportunities.filter(o => o.type === 'high_views_low_conversion').slice(0, 3)) {
        alerts.push({
          rule_key: r.rule_key,
          title: `${r.title}: ${opp.product_name}`,
          module_key: 'menu',
          metric_code: r.metric_code,
          reason: opp.detail,
          current_value: null,
          threshold_value: r.threshold_value,
          triggered_at: nowIso,
          severity: r.severity,
          suggestion: opp.suggestion
        });
      }
    }

    if (r.metric_code === 'MENU_CONTRIB_MARGIN_PCT' && menu?.products_ranking) {
      const lowMarginProds = menu.products_ranking.filter(p => p.units_sold >= 3 && p.margin_pct !== null && evalOperator(p.margin_pct, r.operator, r.threshold_value));
      for (const lp of lowMarginProds.slice(0, 3)) {
        alerts.push({
          rule_key: r.rule_key,
          title: `${r.title}: ${lp.name}`,
          module_key: 'menu',
          metric_code: r.metric_code,
          reason: `Margem de ${lp.margin_pct}% (limite ${r.threshold_value}%)`,
          current_value: lp.margin_pct,
          threshold_value: r.threshold_value,
          triggered_at: nowIso,
          severity: r.severity,
          suggestion: 'Revisar ficha técnica e custos dos ingredientes.'
        });
      }
    }

    if (r.metric_code === 'WTR_GOAL_PCT' && waiters?.ranking) {
      for (const w of waiters.ranking.filter(w => w.goal?.available && evalOperator(w.goal.pct, r.operator, r.threshold_value)).slice(0, 3)) {
        alerts.push({
          rule_key: r.rule_key,
          title: `${r.title}: ${w.name}`,
          module_key: 'waiters',
          metric_code: r.metric_code,
          reason: `Meta atingida em ${w.goal.pct}% (${w.tables_attended} mesas atendidas)`,
          current_value: w.goal.pct,
          threshold_value: r.threshold_value,
          triggered_at: nowIso,
          severity: r.severity,
          suggestion: 'Avaliar volume de mesas/turnos alocados antes de feedback comercial.'
        });
      }
    }
  }

  return alerts;
}

/**
 * Dashboard Executivo Consolidado (Visão Geral dos 6 módulos + Central de Alertas).
 */
export async function getOverviewAnalytics(db, restaurantId, filters, perms = {}) {
  const [financial, tables, waiters, reservations, digital, menu] = await Promise.all([
    getFinancialAnalytics(db, restaurantId, filters),
    getTablesAnalytics(db, restaurantId, filters),
    getWaitersAnalytics(db, restaurantId, filters, perms),
    getReservationsAnalytics(db, restaurantId, filters),
    getDigitalAnalytics(db, restaurantId, filters),
    getMenuAnalytics(db, restaurantId, filters, perms)
  ]);

  const alerts = await evaluateRestaurantAlerts(db, restaurantId, {
    financial, tables, waiters, reservations, digital, menu
  });

  return {
    module: 'overview',
    currency_code: financial.currency_code,
    timezone: financial.timezone,
    last_updated_at: new Date().toISOString(),
    financial: {
      daily_revenue: financial.kpis.daily_revenue,
      monthly_revenue: financial.kpis.monthly_revenue,
      net_revenue: financial.kpis.net_revenue,
      ticket_per_order: financial.kpis.ticket_per_order,
      revenue_per_open_hour: financial.kpis.revenue_per_open_hour,
      operating_profit: financial.kpis.operating_profit,
      gross_margin_pct: financial.kpis.gross_margin_pct,
      goal: financial.kpis.goal,
      projection: financial.kpis.projection
    },
    tables: {
      occupied_now: tables.kpis.occupied_now,
      available_now: tables.kpis.available_now,
      total_tables: tables.kpis.total_tables,
      occupancy_rate_pct: tables.kpis.occupancy_rate_pct,
      total_turnover: tables.kpis.total_turnover,
      avg_stay_min: tables.kpis.avg_stay_min,
      open_consumption_total: tables.kpis.open_consumption_total,
      revpash: tables.kpis.revpash
    },
    waiters: {
      active_waiters_now: waiters.kpis.active_waiters_now,
      avg_revenue_per_waiter: waiters.kpis.avg_revenue_per_waiter,
      goals_achieved_count: waiters.kpis.goals_achieved_count,
      top_ranking: waiters.ranking.slice(0, 5)
    },
    reservations: {
      total_reservations: reservations.kpis.total_reservations,
      confirmed_count: reservations.kpis.confirmed_count,
      checkins_count: reservations.kpis.checkins_count,
      no_show_count: reservations.kpis.no_show_count,
      no_show_rate_pct: reservations.kpis.no_show_rate_pct,
      checkin_conversion_pct: reservations.kpis.checkin_conversion_pct,
      unserved_demand: reservations.lost_opportunities.total_lost_events
    },
    digital: {
      page_visits: digital.kpis.page_visits,
      unique_visitors: digital.kpis.unique_visitors,
      visit_to_reservation_pct: digital.kpis.visit_to_reservation_pct,
      menu_views: digital.kpis.menu_views,
      ctr_pct: digital.kpis.ctr_pct
    },
    menu: {
      top_viewed: menu.kpis.top_viewed_product,
      top_sold: menu.kpis.top_sold_product,
      top_revenue: menu.kpis.top_revenue_product,
      top_margin: menu.kpis.top_margin_product,
      opportunity_highlight: menu.commercial_opportunities[0] || null
    },
    alerts
  };
}

/**
 * Substitui os cálculos simulados do Pulse Operacional legado por dados 100% reais.
 * Quando não há histórico para precisão de previsão ou permanência, retorna null (exibido como 'Indisponível').
 */
export async function getRealPulseOperationalData(db, restaurantId, period = 'today', calculateRestaurantPulseFn) {
  const currentPulse = await calculateRestaurantPulseFn(restaurantId);
  const restaurant = await db.prepare('SELECT id, name, slug, timezone FROM restaurants WHERE id=?').get(restaurantId);
  if (!restaurant) return null;

  const tz = restaurant.timezone || 'America/Asuncion';
  const tables = await db.prepare('SELECT * FROM restaurant_tables WHERE restaurant_id=? AND active=1').all(restaurantId);
  const totalTables = tables.length || 1;

  const now = new Date();
  const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const daysBack = period === 'month' ? 29 : (period === 'week' ? 6 : 0);
  const startDt = new Date(Date.parse(`${todayStr}T12:00:00Z`) - daysBack * 86400000);
  const startStr = startDt.toISOString().slice(0, 10);

  // Sessões reais de mesa no período para calcular permanência real e ocupação horária real
  const sessions = await db.prepare(`
    SELECT occupied_at, departed_at, paid_at
    FROM table_sessions
    WHERE restaurant_id=? AND substr(occupied_at,1,10) BETWEEN ? AND ? AND status != 'merged'
  `).all(restaurantId, startStr, todayStr);

  const reservations = await db.prepare(`
    SELECT reservation_date, reservation_time, expected_duration_min, status, checked_in_at
    FROM reservations
    WHERE restaurant_id=? AND reservation_date BETWEEN ? AND ?
  `).all(restaurantId, startStr, todayStr);

  // Curva horária 11h às 23h usando reservas (projeção real) e sessões reais (ocupação real)
  const hoursSlots = ['11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00'];
  const hourlyCurve = [];
  let absErrorSum = 0;
  let errorPoints = 0;

  for (const timeStr of hoursSlots) {
    const slotMin = parseInt(timeStr.slice(0, 2), 10) * 60;
    const pulseAtHour = await calculateRestaurantPulseFn(restaurantId, todayStr, timeStr, 2);
    const predicted = Math.min(100, Math.round(pulseAtHour?.iod_projetado || 0));

    // Ocupação real observada nesta faixa horária a partir de table_sessions reais
    let occupiedInSlot = 0;
    for (const s of sessions) {
      const occ = Date.parse(s.occupied_at.includes('T') ? s.occupied_at : `${s.occupied_at.replace(' ', 'T')}Z`);
      const endRef = s.departed_at || s.paid_at || now.toISOString();
      const dep = Date.parse(endRef.includes('T') ? endRef : `${endRef.replace(' ', 'T')}Z`);
      const slotDtStart = Date.parse(`${todayStr}T${timeStr}:00Z`);
      const slotDtEnd = slotDtStart + 3600000;
      if (occ < slotDtEnd && dep > slotDtStart) {
        occupiedInSlot += 1;
      }
    }
    const actual = sessions.length > 0
      ? Math.min(100, Math.round((occupiedInSlot / totalTables) * 100))
      : 0;

    if (sessions.length > 0 && (predicted > 0 || actual > 0)) {
      absErrorSum += Math.abs(predicted - actual);
      errorPoints += 1;
    }

    hourlyCurve.push({
      time: timeStr,
      predicted_iod: predicted,
      actual_iod: actual,
      status: Math.max(predicted, actual) > 80 ? 'alta_demanda' : (Math.max(predicted, actual) > 50 ? 'intenso' : (Math.max(predicted, actual) > 25 ? 'moderado' : 'tranquilo'))
    });
  }

  // Picos reais identificados a partir da curva real (sem strings hardcoded)
  const peakHours = hourlyCurve
    .filter(h => Math.max(h.predicted_iod, h.actual_iod) > 0)
    .sort((a, b) => Math.max(b.actual_iod, b.predicted_iod) - Math.max(a.actual_iod, a.predicted_iod))
    .slice(0, 3)
    .map(h => `${h.time} (${Math.max(h.actual_iod, h.predicted_iod)}% demanda)`);

  // Permanência real média (table_sessions concluídas, fallback para reservas completed)
  let staySum = 0, stayCnt = 0;
  for (const s of sessions) {
    const endIso = s.departed_at || s.paid_at;
    if (endIso) {
      const m = (Date.parse(endIso) - Date.parse(s.occupied_at)) / 60000;
      if (Number.isFinite(m) && m > 0 && m <= 360) {
        staySum += m;
        stayCnt += 1;
      }
    }
  }
  const completedRes = reservations.filter(r => r.status === 'completed');
  const avgDuration = stayCnt > 0
    ? Math.round(staySum / stayCnt)
    : (completedRes.length > 0
        ? Math.round(completedRes.reduce((acc, cur) => acc + (cur.expected_duration_min || 90), 0) / completedRes.length)
        : null);

  // Buffer real de limpeza das configurações e média real de table_cleaning_logs
  const settings = await db.prepare('SELECT cleaning_buffer_min FROM restaurant_pulse_settings WHERE restaurant_id=?').get(restaurantId);
  let avgRealCleaningMin = null;
  try {
    const clAgg = await db.prepare(`
      SELECT AVG(duration_min) AS avg_min
      FROM table_cleaning_logs
      WHERE restaurant_id = ? AND status = 'completed' AND duration_min IS NOT NULL
        AND substr(started_at, 1, 10) >= ?
    `).get(restaurantId, startStr);
    if (clAgg?.avg_min != null) avgRealCleaningMin = round2(Number(clAgg.avg_min));
  } catch {}
  const noShows = reservations.filter(r => r.status === 'no_show').length;
  const cancelled = reservations.filter(r => r.status === 'cancelled').length;
  const pastResCount = reservations.filter(r => r.status !== 'cancelled').length;

  const accuracy = errorPoints > 0 ? Math.max(0, Math.round(100 - (absErrorSum / errorPoints))) : null;

  const reservedTodayRow = await db.prepare(`
    SELECT COUNT(DISTINCT rt.table_id) AS cnt
    FROM reservations r
    JOIN reservation_tables rt ON rt.reservation_id = r.id
    WHERE r.restaurant_id = ? AND r.reservation_date = ? AND r.status IN ('confirmed','on_the_way','checked_in')
  `).get(restaurantId, todayStr);
  const reservedTablesToday = Number(reservedTodayRow?.cnt || 0);
  const iodProjetadoPeak = Math.min(100, Math.round((reservedTablesToday / totalTables) * 100));

  return {
    restaurant: { id: restaurant.id, name: restaurant.name, slug: restaurant.slug },
    current_pulse: currentPulse,
    kpis: {
      iod_atual: currentPulse?.iod_atual || 0,
      iod_projetado: iodProjetadoPeak,
      mesas_ocupadas: currentPulse?.mesas_ocupadas || 0,
      mesas_em_preparo: tables.filter(t => t.current_status === 'cleaning').length,
      mesas_reservadas: reservedTablesToday,
      mesas_disponiveis: currentPulse?.available_tables_count || 0,
      total_mesas: totalTables,
      tempo_medio_permanencia_min: avgDuration,
      tempo_preparacao_mesas_min: settings?.cleaning_buffer_min ?? 15,
      tempo_real_preparo_mesas_min: avgRealCleaningMin,
      taxa_no_show_percent: pastResCount > 0 ? round2((noShows / pastResCount) * 100) : null,
      taxa_cancelamento_percent: reservations.length > 0 ? round2((cancelled / reservations.length) * 100) : null,
      precisao_previsao_percent: accuracy,
      ipr_score: currentPulse?.ipr_score ?? null
    },
    peak_hours: peakHours,
    hourly_curve: hourlyCurve,
    period
  };
}
