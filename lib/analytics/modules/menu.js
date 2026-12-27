import {
  round2,
  calcJourneyConversion,
  classifyMenuEngineering,
  calcProductAffinity
} from '../formulas.js';
import { computeProductUnitCost } from '../sessions.js';

export async function getMenuAnalytics(db, restaurantId, filters, perms = {}) {
  const restaurant = await db.prepare('SELECT id, name, currency_code FROM restaurants WHERE id=?').get(restaurantId);
  const canViewCosts = perms.canViewCostsAndMargins !== false;

  const categories = await db.prepare(
    'SELECT * FROM product_categories WHERE restaurant_id=? ORDER BY sort_order ASC, name ASC'
  ).all(restaurantId);
  const catMap = new Map(categories.map(c => [c.id, c.name]));

  let products = await db.prepare(
    'SELECT * FROM products WHERE restaurant_id=? ORDER BY name ASC'
  ).all(restaurantId);
  if (filters.categoryId) products = products.filter(p => p.category_id === filters.categoryId);
  if (filters.productId) products = products.filter(p => p.id === filters.productId);

  const images = await db.prepare(
    'SELECT * FROM product_images WHERE restaurant_id=? ORDER BY is_primary DESC, sort_order ASC'
  ).all(restaurantId);
  const imgByProd = new Map();
  for (const img of images) {
    if (!imgByProd.has(img.product_id)) imgByProd.set(img.product_id, []);
    imgByProd.get(img.product_id).push(img);
  }

  // Pedidos e itens válidos no período
  const orderItems = await db.prepare(`
    SELECT oi.*, o.restaurant_id, o.table_session_id, o.status AS order_status, o.created_at AS order_created_at
    FROM table_order_items oi
    JOIN table_orders o ON o.id = oi.order_id
    WHERE o.restaurant_id = ?
      AND substr(o.created_at, 1, 10) BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);

  // Eventos digitais e operacionais relacionados a produtos
  const events = await db.prepare(`
    SELECT * FROM analytics_events
    WHERE restaurant_id = ?
      AND substr(occurred_at, 1, 10) BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);

  // Tempo médio de preparação vindo do KDS quando existir
  const kdsRows = await db.prepare(`
    SELECT oi.product_id,
           AVG((julianday(t.ready_at) - julianday(t.started_at)) * 1440) AS avg_prep_min
    FROM kds_station_tasks t
    JOIN table_order_items oi ON oi.id = t.order_item_id
    WHERE t.restaurant_id = ?
      AND t.started_at IS NOT NULL AND t.ready_at IS NOT NULL
      AND substr(t.created_at, 1, 10) BETWEEN ? AND ?
    GROUP BY oi.product_id
  `).all(restaurantId, filters.startDate, filters.endDate);
  const kdsPrepMap = new Map(kdsRows.map(r => [r.product_id, round2(r.avg_prep_min)]));

  // Avaliações de produtos (prioriza pilha FIFO-10 de rating_aggregates, com fallback para product_ratings)
  const ratingMap = new Map();
  try {
    const fifoRows = await db.prepare(`
      SELECT target_id AS product_id, fifo_avg AS avg_rating, fifo_count AS ratings_count
      FROM rating_aggregates
      WHERE restaurant_id = ? AND target_type = 'product' AND fifo_count > 0
    `).all(restaurantId);
    for (const r of fifoRows) {
      ratingMap.set(r.product_id, { avg: round2(r.avg_rating), count: Number(r.ratings_count || 0) });
    }
  } catch {}
  try {
    const ratingRows = await db.prepare(`
      SELECT product_id, AVG(rating) AS avg_rating, COUNT(*) AS ratings_count
      FROM product_ratings
      WHERE restaurant_id = ? AND product_id IS NOT NULL
        AND substr(created_at, 1, 10) BETWEEN ? AND ?
      GROUP BY product_id
    `).all(restaurantId, filters.startDate, filters.endDate);
    for (const r of ratingRows) {
      if (!ratingMap.has(r.product_id)) {
        ratingMap.set(r.product_id, { avg: round2(r.avg_rating), count: Number(r.ratings_count || 0) });
      }
    }
  } catch {}

  // Histórico de preços e custos
  const priceHistory = await db.prepare(`
    SELECT * FROM product_price_history
    WHERE restaurant_id=? ORDER BY effective_from DESC LIMIT 100
  `).all(restaurantId);
  const costHistory = await db.prepare(`
    SELECT * FROM product_cost_history
    WHERE restaurant_id=? ORDER BY effective_from DESC LIMIT 100
  `).all(restaurantId);

  // Agrupa vendas por produto usando unit_price e unit_cost_snapshot congelados no momento da venda
  const salesByProd = new Map();
  const basketsMap = new Map();

  for (const it of orderItems) {
    if (!salesByProd.has(it.product_id)) {
      salesByProd.set(it.product_id, {
        units_sold: 0,
        revenue: 0,
        cmv_total: 0,
        has_complete_cost: true,
        has_any_cost: false,
        order_ids: new Set(),
        session_ids: new Set(),
        cancelled_count: 0,
        first_half_units: 0,
        second_half_units: 0
      });
    }
    const st = salesByProd.get(it.product_id);
    if (it.order_status === 'cancelled' || it.cancelled_at) {
      st.cancelled_count += 1;
      continue;
    }

    const qty = Number(it.quantity || 1);
    const rev = Math.max(0, qty * Number(it.unit_price || 0) - Number(it.discount_amount || 0));
    st.units_sold += qty;
    st.revenue += rev;
    st.order_ids.add(it.order_id);
    if (it.table_session_id) st.session_ids.add(it.table_session_id);

    if (it.unit_cost_snapshot !== null && it.unit_cost_snapshot !== undefined && Number.isFinite(Number(it.unit_cost_snapshot))) {
      st.cmv_total += Number(it.unit_cost_snapshot) * qty;
      st.has_any_cost = true;
    } else {
      st.has_complete_cost = false;
    }

    // Tendência: 1ª metade vs 2ª metade do período
    const midMs = (Date.parse(filters.startDate) + Date.parse(filters.endDate)) / 2;
    const itemMs = Date.parse((it.order_created_at || '').slice(0, 10));
    if (itemMs >= midMs) st.second_half_units += qty;
    else st.first_half_units += qty;

    // Cestas para associação de produtos
    const basketKey = it.table_session_id || it.order_id;
    if (!basketsMap.has(basketKey)) basketsMap.set(basketKey, []);
    const itemMargin = (it.unit_cost_snapshot !== null && it.unit_cost_snapshot !== undefined)
      ? rev - Number(it.unit_cost_snapshot) * qty
      : null;
    basketsMap.get(basketKey).push({
      product_id: it.product_id,
      revenue: rev,
      margin: itemMargin
    });
  }

  // Agrupa eventos digitais por produto
  const digitalByProd = new Map();
  const ensureDig = pid => {
    if (!digitalByProd.has(pid)) {
      digitalByProd.set(pid, {
        impressions: 0,
        views: 0,
        view_sessions: new Set(),
        unique_visitors: new Set(),
        cart_adds: 0,
        cart_add_sessions: new Set(),
        cart_removes: 0,
        photo_views: 0,
        official_photo_views: 0,
        customer_photo_views: 0,
        photo_shares: 0,
        photo_to_product_visits: 0,
        view_durations: [],
        unavailable_events: 0
      });
    }
    return digitalByProd.get(pid);
  };

  for (const ev of events) {
    if (!ev.product_id) continue;
    const d = ensureDig(ev.product_id);
    let meta = {};
    try { meta = JSON.parse(ev.metadata_json || '{}'); } catch {}

    if (ev.event_type === 'product_impression') d.impressions += 1;
    if (ev.event_type === 'product_viewed') {
      d.views += 1;
      if (ev.session_id) d.view_sessions.add(ev.session_id);
      if (ev.anonymous_id) d.unique_visitors.add(ev.anonymous_id);
      if (meta.duration_sec) d.view_durations.push(Number(meta.duration_sec));
      if (meta.from_photo) d.photo_to_product_visits += 1;
    }
    if (ev.event_type === 'product_added_to_cart') {
      d.cart_adds += 1;
      if (ev.session_id) d.cart_add_sessions.add(ev.session_id);
    }
    if (ev.event_type === 'product_removed_from_cart') d.cart_removes += 1;
    if (ev.event_type === 'photo_viewed') {
      d.photo_views += 1;
      if (meta.image_type === 'customer') d.customer_photo_views += 1;
      else d.official_photo_views += 1;
    }
    if (ev.event_type === 'photo_shared') d.photo_shares += 1;
    if (ev.event_type === 'product_unavailable') d.unavailable_events += 1;
  }

  // Sessões que geraram compra por produto (atribuição por jornada com janela configurável)
  const purchaseSessionsByProd = new Map();
  for (const it of orderItems) {
    if (it.order_status === 'cancelled' || it.cancelled_at) continue;
    if (!purchaseSessionsByProd.has(it.product_id)) purchaseSessionsByProd.set(it.product_id, new Set());
    if (it.table_session_id) purchaseSessionsByProd.get(it.product_id).add(it.table_session_id);
    else purchaseSessionsByProd.get(it.product_id).add(it.order_id);
  }

  const productMetrics = [];
  const opportunities = [];

  for (const p of products) {
    const imgs = imgByProd.get(p.id) || [];
    const primaryImg = imgs[0]?.image_url || null;
    const s = salesByProd.get(p.id) || {
      units_sold: 0, revenue: 0, cmv_total: 0, has_complete_cost: false, has_any_cost: false,
      order_ids: new Set(), session_ids: new Set(), cancelled_count: 0, first_half_units: 0, second_half_units: 0
    };
    const d = digitalByProd.get(p.id) || {
      impressions: 0, views: 0, view_sessions: new Set(), unique_visitors: new Set(),
      cart_adds: 0, cart_add_sessions: new Set(), cart_removes: 0, photo_views: 0,
      official_photo_views: 0, customer_photo_views: 0, photo_shares: 0, photo_to_product_visits: 0,
      view_durations: [], unavailable_events: 0
    };

    const currentCostInfo = await computeProductUnitCost(db, restaurantId, p.id);
    const avgUnitPrice = s.units_sold > 0 ? round2(s.revenue / s.units_sold) : Number(p.price || 0);
    const historicalUnitCost = s.units_sold > 0 && s.has_complete_cost
      ? round2(s.cmv_total / s.units_sold)
      : currentCostInfo.unit_cost;

    const cmvTotal = s.units_sold > 0 && s.has_complete_cost
      ? round2(s.cmv_total)
      : (s.units_sold > 0 && currentCostInfo.unit_cost !== null ? round2(currentCostInfo.unit_cost * s.units_sold) : null);

    const unitMargin = historicalUnitCost !== null ? round2(avgUnitPrice - historicalUnitCost) : null;
    const marginPct = unitMargin !== null && avgUnitPrice > 0 ? round2((unitMargin / avgUnitPrice) * 100) : null;
    const totalMargin = cmvTotal !== null ? round2(s.revenue - cmvTotal) : null;

    const eligibleViewJourneys = d.view_sessions.size || d.views;
    const convertedPurchases = Math.min(eligibleViewJourneys, purchaseSessionsByProd.get(p.id)?.size || s.order_ids.size);
    const viewToPurchaseConv = calcJourneyConversion(convertedPurchases, eligibleViewJourneys);
    const cartToPurchaseConv = calcJourneyConversion(
      Math.min(d.cart_add_sessions.size || d.cart_adds, purchaseSessionsByProd.get(p.id)?.size || s.order_ids.size),
      d.cart_add_sessions.size || d.cart_adds
    );

    const cartAbandonmentPct = d.cart_adds > 0
      ? round2((Math.max(0, d.cart_adds - s.order_ids.size) / d.cart_adds) * 100)
      : null;

    // Frequência de recompra: sessões distintas vs total de pedidos do produto
    const repurchaseRatePct = s.session_ids.size > 1 && s.order_ids.size > s.session_ids.size
      ? round2(((s.order_ids.size - s.session_ids.size) / s.order_ids.size) * 100)
      : null;

    const trendDeltaPct = s.first_half_units > 0
      ? round2(((s.second_half_units - s.first_half_units) / s.first_half_units) * 100)
      : (s.second_half_units > 0 ? 100 : 0);

    const avgViewSec = d.view_durations.length > 0
      ? round2(d.view_durations.reduce((a, b) => a + b, 0) / d.view_durations.length)
      : null;

    const row = {
      product_id: p.id,
      name: p.name,
      category_id: p.category_id,
      category_name: catMap.get(p.category_id) || 'Sem categoria',
      image_url: primaryImg ? `/api/public/product-images/${imgs[0].id}` : null,
      availability_status: p.availability_status,
      created_at: p.created_at,
      price: Number(p.price || 0),
      impressions: d.impressions,
      views: d.views,
      unique_visitors: d.unique_visitors.size,
      avg_view_sec: avgViewSec,
      cart_adds: d.cart_adds,
      cart_removes: d.cart_removes,
      cart_abandonment_pct: cartAbandonmentPct,
      attributed_purchases: s.order_ids.size,
      units_sold: s.units_sold,
      view_to_purchase_pct: viewToPurchaseConv.value,
      cart_to_purchase_pct: cartToPurchaseConv.value,
      revenue: round2(s.revenue),
      avg_unit_price: avgUnitPrice,
      unit_cost: canViewCosts ? historicalUnitCost : null,
      cost_source: canViewCosts ? (s.has_complete_cost ? 'historical_snapshot' : currentCostInfo.source) : 'restricted',
      cmv_total: canViewCosts ? cmvTotal : null,
      unit_margin: canViewCosts ? unitMargin : null,
      margin_pct: canViewCosts ? marginPct : null,
      total_margin: canViewCosts ? totalMargin : null,
      avg_prep_time_min: kdsPrepMap.get(p.id) ?? null,
      cancellations_count: s.cancelled_count,
      avg_rating: ratingMap.get(p.id)?.avg ?? null,
      ratings_count: ratingMap.get(p.id)?.count || 0,
      repurchase_rate_pct: repurchaseRatePct,
      unavailability_events: d.unavailable_events,
      photo_engagement: {
        total_views: d.photo_views,
        official_views: d.official_photo_views,
        customer_views: d.customer_photo_views,
        shares: d.photo_shares,
        visits_from_photo: d.photo_to_product_visits,
        has_customer_photos: imgs.some(i => i.image_type === 'customer')
      },
      trend_pct: trendDeltaPct
    };

    productMetrics.push(row);

    // Regras de potencial comercial (Seção 10.5)
    if (d.views >= 20 && (viewToPurchaseConv.value ?? 100) < 5) {
      opportunities.push({
        product_id: p.id,
        product_name: p.name,
        type: 'high_views_low_conversion',
        title: 'Alta visualização e baixa conversão',
        detail: `${d.views} visualizações com ${viewToPurchaseConv.value ?? 0}% de conversão`,
        suggestion: 'Investigar fotografia, descrição, preço, posicionamento e disponibilidade antes de alterar o prato.'
      });
    }
    if (d.views >= 15 && (p.availability_status === 'unavailable' || d.unavailable_events > 0)) {
      opportunities.push({
        product_id: p.id,
        product_name: p.name,
        type: 'high_views_unavailable',
        title: 'Alta procura com indisponibilidade',
        detail: `${d.views} visualizações e ${d.unavailable_events} ocorrências de indisponibilidade`,
        suggestion: 'Priorizar reposição de insumos deste item para capturar a demanda reprimida.'
      });
    }
    if (d.views > 0 && d.views < 15 && (viewToPurchaseConv.value ?? 0) >= 15) {
      opportunities.push({
        product_id: p.id,
        product_name: p.name,
        type: 'low_views_high_conversion',
        title: 'Joia escondida (baixa visualização e alta conversão)',
        detail: `Apenas ${d.views} views mas ${viewToPurchaseConv.value}% de conversão`,
        suggestion: 'Destacar na vitrine, melhorar posição no cardápio e incentivar fotos.'
      });
    }
    if (canViewCosts && s.units_sold >= 5 && marginPct !== null && marginPct < 35) {
      opportunities.push({
        product_id: p.id,
        product_name: p.name,
        type: 'high_sales_low_margin',
        title: 'Alto giro com margem reduzida',
        detail: `${s.units_sold} unidades vendidas com margem de ${marginPct}%`,
        suggestion: 'Revisar ficha técnica, desperdício ou reajustar preço/combo.'
      });
    }
    if (s.cancelled_count >= 2) {
      opportunities.push({
        product_id: p.id,
        product_name: p.name,
        type: 'high_cancellations',
        title: 'Cancelamentos recorrentes',
        detail: `${s.cancelled_count} cancelamentos no período`,
        suggestion: 'Verificar tempo de preparo, alinhamento da descrição e qualidade na entrega.'
      });
    }
  }

  // Engenharia de cardápio
  const engineering = canViewCosts
    ? classifyMenuEngineering(productMetrics, {
        minSalesCount: Number(filters.minSalesCount || 3),
        minAgeDays: Number(filters.minAgeDays || 1)
      })
    : { items: productMetrics.map(m => ({ ...m, menu_class: 'restricted', menu_class_label: 'Restrito por perfil' })), category_thresholds: {} };

  // Análise por categoria dinâmica
  const catSummaryMap = new Map();
  for (const pm of productMetrics) {
    if (!catSummaryMap.has(pm.category_id)) {
      catSummaryMap.set(pm.category_id, {
        category_id: pm.category_id,
        category_name: pm.category_name,
        views: 0,
        units_sold: 0,
        revenue: 0,
        total_margin: 0,
        has_margin: true,
        products: []
      });
    }
    const cs = catSummaryMap.get(pm.category_id);
    cs.views += pm.views;
    cs.units_sold += pm.units_sold;
    cs.revenue += pm.revenue;
    if (pm.total_margin !== null) cs.total_margin += pm.total_margin;
    else if (pm.units_sold > 0) cs.has_margin = false;
    cs.products.push(pm);
  }

  const byCategory = [...catSummaryMap.values()].map(cs => {
    const sortedViews = [...cs.products].sort((a, b) => b.views - a.views);
    const sortedUnits = [...cs.products].sort((a, b) => b.units_sold - a.units_sold);
    const sortedMargin = [...cs.products].filter(p => p.total_margin !== null).sort((a, b) => b.total_margin - a.total_margin);
    const sortedGap = [...cs.products].sort((a, b) => (b.views - b.units_sold) - (a.views - a.units_sold));
    return {
      category_id: cs.category_id,
      category_name: cs.category_name,
      views: cs.views,
      units_sold: cs.units_sold,
      revenue: round2(cs.revenue),
      total_margin: canViewCosts && cs.has_margin ? round2(cs.total_margin) : null,
      conversion_pct: cs.views > 0 ? round2((cs.units_sold / cs.views) * 100) : null,
      top_viewed_product: sortedViews[0]?.name || null,
      top_sold_product: sortedUnits[0]?.name || null,
      top_profitable_product: canViewCosts ? (sortedMargin[0]?.name || null) : null,
      highest_interest_gap_product: sortedGap[0]?.name || null
    };
  }).sort((a, b) => b.revenue - a.revenue);

  // Produtos vendidos em conjunto (Market Basket)
  const prodNameById = new Map(products.map(p => [p.id, p.name]));
  const baskets = [...basketsMap.values()].map(items => ({
    items: items.map(it => ({ ...it, product_name: prodNameById.get(it.product_id) || 'Produto' }))
  }));
  const jointProducts = calcProductAffinity(baskets, 2).slice(0, 20);

  return {
    module: 'menu',
    currency_code: restaurant?.currency_code || 'PYG',
    can_view_costs: canViewCosts,
    attribution_window_doc: 'Janela de atribuição por sessão de navegação/mesa dentro do período selecionado; conversão calculada por jornadas elegíveis (nunca por unidades brutas).',
    kpis: {
      total_products: productMetrics.length,
      total_units_sold: productMetrics.reduce((s, p) => s + p.units_sold, 0),
      total_menu_revenue: round2(productMetrics.reduce((s, p) => s + p.revenue, 0)),
      top_viewed_product: [...productMetrics].sort((a, b) => b.views - a.views)[0] || null,
      top_sold_product: [...productMetrics].sort((a, b) => b.units_sold - a.units_sold)[0] || null,
      top_revenue_product: [...productMetrics].sort((a, b) => b.revenue - a.revenue)[0] || null,
      top_margin_product: canViewCosts
        ? ([...productMetrics].filter(p => p.total_margin !== null).sort((a, b) => b.total_margin - a.total_margin)[0] || null)
        : null
    },
    products_ranking: engineering.items.sort((a, b) => b.revenue - a.revenue),
    menu_engineering: {
      category_thresholds: engineering.category_thresholds,
      counts: {
        star: engineering.items.filter(i => i.menu_class === 'star').length,
        plowhorse: engineering.items.filter(i => i.menu_class === 'plowhorse').length,
        puzzle: engineering.items.filter(i => i.menu_class === 'puzzle').length,
        dog: engineering.items.filter(i => i.menu_class === 'dog').length,
        insufficient_data: engineering.items.filter(i => i.menu_class === 'insufficient_data').length,
        no_cost_data: engineering.items.filter(i => i.menu_class === 'no_cost_data').length
      }
    },
    by_category: byCategory,
    commercial_opportunities: opportunities,
    joint_products: jointProducts,
    price_history: canViewCosts ? priceHistory.slice(0, 30) : [],
    cost_history: canViewCosts ? costHistory.slice(0, 30) : []
  };
}
