import { round2, calcGoalProgress, calcCommission, unavailable } from '../formulas.js';

function minutesBetween(aIso, bIso) {
  if (!aIso || !bIso) return null;
  const a = Date.parse(aIso.includes('T') ? aIso : `${aIso.replace(' ', 'T')}Z`);
  const b = Date.parse(bIso.includes('T') ? bIso : `${bIso.replace(' ', 'T')}Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return (b - a) / 60000;
}

/**
 * Retorna o próximo código de garçom livre no padrão G01, G02, ...
 */
export function computeNextWaiterCode(codes = []) {
  const usedExact = new Set();
  const usedNums = new Set();
  for (const raw of codes || []) {
    const clean = String(raw || '').trim().toUpperCase();
    if (!clean) continue;
    usedExact.add(clean);
    const m = /^G0*(\d+)$/.exec(clean);
    if (m) {
      const num = Number(m[1]);
      if (Number.isInteger(num) && num > 0) usedNums.add(num);
    }
  }
  for (let n = 1; ; n += 1) {
    const candidate = `G${String(n).padStart(2, '0')}`;
    if (!usedExact.has(candidate) && !usedNums.has(n)) return candidate;
  }
}

export async function getWaitersAnalytics(db, restaurantId, filters, perms = {}) {
  const restaurant = await db.prepare('SELECT id, name, currency_code FROM restaurants WHERE id=?').get(restaurantId);
  const allWaiterCodes = await db.prepare('SELECT code FROM waiters WHERE restaurant_id=?').all(restaurantId);
  const nextWaiterCode = computeNextWaiterCode(allWaiterCodes.map(w => w.code));

  let waiters = await db.prepare('SELECT * FROM waiters WHERE restaurant_id=? AND active=1 ORDER BY name ASC').all(restaurantId);
  // Se perfil for garçom, isola exclusivamente no próprio waiter_id
  if (perms.onlyOwnWaiter && perms.waiter_id) {
    waiters = waiters.filter(w => w.id === perms.waiter_id);
  } else if (filters.waiterId) {
    waiters = waiters.filter(w => w.id === filters.waiterId);
  }

  const shifts = await db.prepare(`
    SELECT * FROM waiter_shifts
    WHERE restaurant_id=? AND substr(started_at,1,10) BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);

  const sessions = await db.prepare(`
    SELECT * FROM table_sessions
    WHERE restaurant_id=? AND substr(occupied_at,1,10) BETWEEN ? AND ? AND status != 'merged'
  `).all(restaurantId, filters.startDate, filters.endDate);

  const attributions = await db.prepare(`
    SELECT wsa.*, s.operational_date, s.channel, s.status AS snapshot_status, s.discount_amount
    FROM waiter_sales_attributions wsa
    JOIN sales_financial_snapshots s ON s.id = wsa.snapshot_id
    WHERE wsa.restaurant_id=? AND s.operational_date BETWEEN ? AND ? AND s.status != 'cancelled'
  `).all(restaurantId, filters.startDate, filters.endDate);

  const orderItems = await db.prepare(`
    SELECT oi.order_id, oi.product_id, oi.quantity, oi.unit_price, oi.discount_amount, oi.cancelled_at, oi.cancelled_by_waiter_id,
           o.waiter_id, o.table_session_id, p.name AS product_name, p.is_beverage, p.beverage_type,
           c.id AS category_id, c.name AS category_name
    FROM table_order_items oi
    JOIN table_orders o ON o.id = oi.order_id
    JOIN products p ON p.id = oi.product_id
    LEFT JOIN product_categories c ON c.id = p.category_id
    WHERE o.restaurant_id=? AND substr(o.created_at,1,10) BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);

  const waiterCalls = await db.prepare(`
    SELECT * FROM waiter_calls
    WHERE restaurant_id=? AND substr(created_at,1,10) BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);

  const offers = await db.prepare(`
    SELECT * FROM sales_offers
    WHERE restaurant_id=? AND substr(occurred_at,1,10) BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);

  const ratings = await db.prepare(`
    SELECT * FROM product_ratings
    WHERE restaurant_id=? AND substr(created_at,1,10) BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);

  const fifoWaiterRatings = new Map();
  try {
    const fwRows = await db.prepare(`
      SELECT target_id AS waiter_id, fifo_avg, fifo_count
      FROM rating_aggregates
      WHERE restaurant_id=? AND target_type='waiter' AND fifo_count > 0
    `).all(restaurantId);
    for (const r of fwRows) {
      fifoWaiterRatings.set(r.waiter_id, { avg: round2(r.fifo_avg), count: Number(r.fifo_count || 0) });
    }
  } catch {}

  const goals = await db.prepare(`
    SELECT * FROM waiter_goals
    WHERE restaurant_id=? AND active=1 AND period_start <= ? AND period_end >= ?
  `).all(restaurantId, filters.endDate, filters.startDate);

  const commissionRules = await db.prepare(`
    SELECT * FROM commission_rules WHERE restaurant_id=? AND active=1
  `).all(restaurantId);

  const commissionRecords = await db.prepare(`
    SELECT * FROM commission_records
    WHERE restaurant_id=? AND period_start <= ? AND period_end >= ?
    ORDER BY created_at DESC
  `).all(restaurantId, filters.endDate, filters.startDate);

  const errorOrders = await db.prepare(`
    SELECT error_attributed_waiter_id, COUNT(*) AS cnt
    FROM table_orders
    WHERE restaurant_id=? AND status='cancelled' AND error_attributed_waiter_id IS NOT NULL
      AND substr(created_at,1,10) BETWEEN ? AND ?
    GROUP BY error_attributed_waiter_id
  `).all(restaurantId, filters.startDate, filters.endDate);
  const errorsMap = new Map(errorOrders.map(e => [e.error_attributed_waiter_id, Number(e.cnt || 0)]));

  const nowIso = new Date().toISOString();
  const ranking = [];

  for (const w of waiters) {
    const wShifts = shifts.filter(s => s.waiter_id === w.id);
    let workedMinutes = 0;
    for (const sh of wShifts) {
      if (sh.worked_minutes !== null && sh.worked_minutes !== undefined) {
        workedMinutes += Number(sh.worked_minutes);
      } else {
        workedMinutes += minutesBetween(sh.started_at, sh.ended_at || nowIso) || 0;
      }
    }
    const workedHours = workedMinutes / 60;

    const wAttr = attributions.filter(a => a.waiter_id === w.id);
    const revenue = round2(wAttr.reduce((s, a) => s + Number(a.attributed_net_amount || 0), 0));
    const grossRevenue = round2(wAttr.reduce((s, a) => s + Number(a.attributed_gross_amount || 0), 0));

    const wSessions = sessions.filter(s => s.waiter_id === w.id);
    const tablesCount = wSessions.length;
    const customersCount = wSessions.reduce((s, ts) => s + Number(ts.guest_count || 1), 0);

    // Tempo até 1º pedido
    let foSum = 0;
    let foCnt = 0;
    for (const ts of wSessions) {
      const m = minutesBetween(ts.occupied_at, ts.first_order_at);
      if (m !== null) { foSum += m; foCnt += 1; }
    }

    // Chamados atendidos
    const wCalls = waiterCalls.filter(c => c.waiter_id === w.id && c.attended_at);
    let respSum = 0;
    let respCnt = 0;
    for (const c of wCalls) {
      const m = minutesBetween(c.created_at, c.attended_at);
      if (m !== null) { respSum += m; respCnt += 1; }
    }

    // Categorias comerciais (bebidas, sobremesas, entradas, promocionais)
    const wSessionIds = new Set(wSessions.map(s => s.id));
    const wOrderIds = new Set(wAttr.map(a => a.order_id).filter(Boolean));
    const wItems = orderItems.filter(it => !it.cancelled_at && (it.waiter_id === w.id || wOrderIds.has(it.order_id) || wSessionIds.has(it.table_session_id)));

    let beveragesRev = 0, beveragesQty = 0;
    let dessertsRev = 0, dessertsQty = 0;
    let startersRev = 0, startersQty = 0;
    let promoRev = 0, promoQty = 0;

    for (const it of wItems) {
      const lineRev = Math.max(0, Number(it.quantity || 1) * Number(it.unit_price || 0) - Number(it.discount_amount || 0));
      const qty = Number(it.quantity || 1);
      const catLow = String(it.category_name || '').toLowerCase();
      if (it.is_beverage || catLow.includes('bebida') || catLow.includes('drink') || catLow.includes('vinho')) {
        beveragesRev += lineRev; beveragesQty += qty;
      } else if (catLow.includes('sobremesa') || catLow.includes('postre') || catLow.includes('doce')) {
        dessertsRev += lineRev; dessertsQty += qty;
      } else if (catLow.includes('entrada')) {
        startersRev += lineRev; startersQty += qty;
      }
      if (catLow.includes('promo') || Number(it.discount_amount || 0) > 0) {
        promoRev += lineRev; promoQty += qty;
      }
    }

    // Upselling e cross-selling reais (somente se sales_offers registradas)
    const wOffers = offers.filter(o => o.waiter_id === w.id);
    const upsellOffers = wOffers.filter(o => o.offer_type === 'upsell');
    const crossOffers = wOffers.filter(o => o.offer_type === 'cross_sell');
    const upsellConvPct = upsellOffers.length > 0
      ? round2((upsellOffers.filter(o => o.outcome === 'accepted').length / upsellOffers.length) * 100)
      : null;
    const crossConvPct = crossOffers.length > 0
      ? round2((crossOffers.filter(o => o.outcome === 'accepted').length / crossOffers.length) * 100)
      : null;

    // Cancelamentos atribuíveis e erros
    const cancelledByWaiter = orderItems.filter(it => it.cancelled_by_waiter_id === w.id).length;
    const orderErrors = errorsMap.get(w.id) || 0;

    // Avaliações (prioriza pilha FIFO-10 de rating_aggregates)
    const fw = fifoWaiterRatings.get(w.id);
    const wRatings = ratings.filter(r => r.waiter_id === w.id);
    const avgRating = fw
      ? fw.avg
      : (wRatings.length > 0
        ? round2(wRatings.reduce((s, r) => s + Number(r.service_rating || r.rating), 0) / wRatings.length)
        : null);

    // Meta individual
    const wGoal = goals.find(g => g.waiter_id === w.id) || null;
    const goalProgress = calcGoalProgress(revenue, wGoal?.target_amount || 0);

    // Cálculo de comissão estimada (regras configuráveis + default_commission_pct)
    let estimatedCommission = 0;
    const ruleBreakdown = [];
    if (commissionRules.length > 0) {
      for (const rule of commissionRules) {
        let eligibleBase = rule.base_type === 'gross' ? grossRevenue : revenue;
        let units = wItems.reduce((s, i) => s + Number(i.quantity || 1), 0);
        if (rule.category_id) {
          const catItems = wItems.filter(i => i.category_id === rule.category_id);
          eligibleBase = catItems.reduce((s, i) => s + Number(i.quantity || 1) * Number(i.unit_price || 0), 0);
          units = catItems.reduce((s, i) => s + Number(i.quantity || 1), 0);
        } else if (rule.product_id) {
          const prodItems = wItems.filter(i => i.product_id === rule.product_id);
          eligibleBase = prodItems.reduce((s, i) => s + Number(i.quantity || 1) * Number(i.unit_price || 0), 0);
          units = prodItems.reduce((s, i) => s + Number(i.quantity || 1), 0);
        }
        const val = calcCommission(eligibleBase, units, rule, goalProgress.status === 'achieved');
        estimatedCommission += val;
        if (val > 0) ruleBreakdown.push({ rule_name: rule.name, amount: val });
      }
    } else if (Number(w.default_commission_pct || 0) > 0) {
      estimatedCommission = round2(revenue * (Number(w.default_commission_pct) / 100));
    }

    const wCommRecs = commissionRecords.filter(cr => cr.waiter_id === w.id);
    const accruedCommission = round2(wCommRecs.filter(c => c.status === 'accrued').reduce((s, c) => s + Number(c.calculated_amount || 0), 0));
    const approvedCommission = round2(wCommRecs.filter(c => c.status === 'approved').reduce((s, c) => s + Number(c.calculated_amount || 0), 0));
    const paidCommission = round2(wCommRecs.filter(c => c.status === 'paid').reduce((s, c) => s + Number(c.calculated_amount || 0), 0));

    ranking.push({
      waiter_id: w.id,
      name: w.name,
      code: w.code,
      active_shift_now: wShifts.some(sh => !sh.ended_at),
      worked_hours: workedHours > 0 ? round2(workedHours) : null,
      revenue,
      revenue_per_hour: workedHours > 0 ? round2(revenue / workedHours) : null,
      revenue_per_customer: customersCount > 0 ? round2(revenue / customersCount) : null,
      tables_attended: tablesCount,
      customers_attended: customersCount,
      ticket_per_table: tablesCount > 0 ? round2(revenue / tablesCount) : null,
      ticket_per_customer: customersCount > 0 ? round2(revenue / customersCount) : null,
      categories_commercial: {
        beverages: { revenue: round2(beveragesRev), qty: beveragesQty },
        desserts: { revenue: round2(dessertsRev), qty: dessertsQty },
        starters: { revenue: round2(startersRev), qty: startersQty },
        promotional: { revenue: round2(promoRev), qty: promoQty }
      },
      offers: {
        has_offer_tracking: wOffers.length > 0,
        upsell_conversion_pct: upsellConvPct,
        cross_sell_conversion_pct: crossConvPct,
        offers_presented: wOffers.length,
        offers_accepted: wOffers.filter(o => o.outcome === 'accepted').length,
        note: wOffers.length === 0
          ? 'Sem registro de ofertas (exibindo apenas vendas complementares sem classificar conversão)'
          : null
      },
      avg_time_to_first_order_min: foCnt > 0 ? round2(foSum / foCnt) : null,
      avg_call_response_min: respCnt > 0 ? round2(respSum / respCnt) : null,
      order_errors_count: orderErrors,
      attributable_cancellations: cancelledByWaiter,
      avg_rating: avgRating,
      goal: goalProgress,
      commissions: {
        estimated: round2(estimatedCommission),
        accrued: accruedCommission,
        approved: approvedCommission,
        paid: paidCommission,
        breakdown: ruleBreakdown
      }
    });
  }

  ranking.sort((a, b) => b.revenue - a.revenue);

  const totalRevenue = ranking.reduce((s, w) => s + w.revenue, 0);
  const activeWaitersNow = ranking.filter(w => w.active_shift_now).length;

  return {
    module: 'waiters',
    currency_code: restaurant?.currency_code || 'PYG',
    kpis: {
      total_waiters: ranking.length,
      active_waiters_now: activeWaitersNow,
      total_attributed_revenue: round2(totalRevenue),
      avg_revenue_per_waiter: ranking.length > 0 ? round2(totalRevenue / ranking.length) : 0,
      goals_achieved_count: ranking.filter(w => w.goal.status === 'achieved').length,
      total_estimated_commissions: round2(ranking.reduce((s, w) => s + w.commissions.estimated, 0))
    },
    ranking,
    next_waiter_code: nextWaiterCode,
    commission_rules: commissionRules,
    commission_records: commissionRecords
  };
}
