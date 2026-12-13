import { round2, calcCTR, calcJourneyConversion } from '../formulas.js';
import { addDays, daysBetween, getIsoWeekday, getLocalHourAndWeekday, matchesTimeFilters } from '../filters.js';

export async function getDigitalAnalytics(db, restaurantId, filters) {
  let sessions = await db.prepare(`
    SELECT * FROM analytics_sessions
    WHERE restaurant_id = ?
      AND substr(started_at, 1, 10) BETWEEN ? AND ?
    ORDER BY started_at ASC
  `).all(restaurantId, filters.startDate, filters.endDate);

  let events = await db.prepare(`
    SELECT * FROM analytics_events
    WHERE restaurant_id = ?
      AND substr(occurred_at, 1, 10) BETWEEN ? AND ?
    ORDER BY occurred_at ASC
  `).all(restaurantId, filters.startDate, filters.endDate);

  sessions = sessions.filter(s => {
    if (!matchesTimeFilters(s.started_at, filters)) return false;
    if (filters.source && s.source !== filters.source) return false;
    return true;
  });

  const allowedSessionIds = new Set(sessions.map(s => s.id));
  events = events.filter(e => {
    if (!matchesTimeFilters(e.occurred_at, filters)) return false;
    if (filters.source && e.session_id && !allowedSessionIds.has(e.session_id) && e.source !== filters.source) return false;
    if (filters.categoryId && e.category_id && e.category_id !== filters.categoryId) return false;
    if (filters.productId && e.product_id && e.product_id !== filters.productId) return false;
    return true;
  });

  const byType = type => events.filter(e => e.event_type === type);

  const impressions = byType('restaurant_impression');
  const pageViews = byType('restaurant_viewed');
  const menuViews = byType('menu_viewed');
  const productViews = byType('product_viewed');
  const photoViews = byType('photo_viewed');
  const mapClicks = byType('map_clicked');
  const directionsClicks = byType('directions_requested');
  const reserveClicks = byType('reservation_clicked');
  const shares = [...byType('restaurant_shared'), ...byType('photo_shared')];
  const favorites = byType('restaurant_favorited');
  const promoViews = byType('promotion_viewed');
  const promoClicks = byType('promotion_clicked');
  const searchEvents = byType('search_performed');
  const filterEvents = byType('search_filter_applied');
  const reservationsCreated = byType('reservation_created');

  const uniqueVisitors = new Set(
    sessions.map(s => s.anonymous_id).concat(events.map(e => e.anonymous_id).filter(Boolean))
  ).size;
  const returningVisitors = new Set(
    sessions.filter(s => Number(s.is_returning) === 1).map(s => s.anonymous_id)
  ).size;

  const avgDurationSec = sessions.length > 0
    ? round2(sessions.reduce((s, x) => s + Number(x.duration_sec || 0), 0) / sessions.length)
    : null;
  const bounceCount = sessions.filter(s => Number(s.has_interaction || 0) === 0 && Number(s.page_count || 1) <= 1).length;
  const bounceRatePct = sessions.length > 0 ? round2((bounceCount / sessions.length) * 100) : null;

  // CTR = cliques elegíveis (visitas à página originadas de busca/impressão ou total de visitas) / exibições
  const ctr = calcCTR(pageViews.length, impressions.length);

  // Origens (sem inventar origens quando indisponíveis)
  const sourceMap = new Map();
  for (const s of sessions) {
    const src = s.source || 'unspecified';
    if (!sourceMap.has(src)) sourceMap.set(src, { source: src, sessions: 0, visitors: new Set(), reservations: 0 });
    const entry = sourceMap.get(src);
    entry.sessions += 1;
    if (s.anonymous_id) entry.visitors.add(s.anonymous_id);
  }
  for (const rEv of reservationsCreated) {
    const sess = sessions.find(s => s.id === rEv.session_id);
    const src = sess?.source || rEv.source || 'unspecified';
    if (!sourceMap.has(src)) sourceMap.set(src, { source: src, sessions: 0, visitors: new Set(), reservations: 0 });
    sourceMap.get(src).reservations += 1;
  }
  const bySource = [...sourceMap.values()].map(x => ({
    source: x.source,
    sessions: x.sessions,
    unique_visitors: x.visitors.size,
    reservations: x.reservations,
    conversion_pct: x.sessions > 0 ? round2((x.reservations / x.sessions) * 100) : null
  })).sort((a, b) => b.sessions - a.sessions);

  // Evolução diária e horários de acesso (pré-popula todo o range do período selecionado)
  const dailyMap = new Map();
  const totalDays = daysBetween(filters.startDate, filters.endDate);
  for (let i = 0; i < totalDays; i += 1) {
    const day = addDays(filters.startDate, i);
    if (filters.weekday !== null && filters.weekday !== undefined && getIsoWeekday(day) !== filters.weekday) {
      continue;
    }
    dailyMap.set(day, { date: day, visits: 0, impressions: 0, menu_views: 0 });
  }
  const hourlyMap = new Map();
  const favoritesMap = new Map();
  for (const ev of pageViews) {
    const day = ev.occurred_at.slice(0, 10);
    if (!dailyMap.has(day)) dailyMap.set(day, { date: day, visits: 0, impressions: 0, menu_views: 0 });
    dailyMap.get(day).visits += 1;
    const { hour } = getLocalHourAndWeekday(ev.occurred_at, filters.timezone);
    if (hour !== null) hourlyMap.set(hour, (hourlyMap.get(hour) || 0) + 1);
  }
  for (const ev of impressions) {
    const day = ev.occurred_at.slice(0, 10);
    if (!dailyMap.has(day)) dailyMap.set(day, { date: day, visits: 0, impressions: 0, menu_views: 0 });
    dailyMap.get(day).impressions += 1;
  }
  for (const ev of menuViews) {
    const day = ev.occurred_at.slice(0, 10);
    if (!dailyMap.has(day)) dailyMap.set(day, { date: day, visits: 0, impressions: 0, menu_views: 0 });
    dailyMap.get(day).menu_views += 1;
  }
  for (const ev of favorites) {
    const day = ev.occurred_at.slice(0, 10);
    favoritesMap.set(day, (favoritesMap.get(day) || 0) + 1);
  }

  // Termos de busca, filtros e regiões
  const searchTermsMap = new Map();
  for (const ev of searchEvents) {
    let meta = {};
    try { meta = JSON.parse(ev.metadata_json || '{}'); } catch {}
    const term = String(meta.query || meta.term || '').trim().toLowerCase();
    if (term) searchTermsMap.set(term, (searchTermsMap.get(term) || 0) + 1);
  }
  const filtersUsedMap = new Map();
  for (const ev of filterEvents) {
    let meta = {};
    try { meta = JSON.parse(ev.metadata_json || '{}'); } catch {}
    const fKey = String(meta.filter || meta.name || '').trim();
    if (fKey) filtersUsedMap.set(fKey, (filtersUsedMap.get(fKey) || 0) + 1);
  }
  const regionMap = new Map();
  for (const s of sessions) {
    if (s.region) regionMap.set(s.region, (regionMap.get(s.region) || 0) + 1);
  }

  // Campanhas
  const campaignMap = new Map();
  for (const ev of events) {
    if (!ev.campaign_id) continue;
    if (!campaignMap.has(ev.campaign_id)) campaignMap.set(ev.campaign_id, { campaign_id: ev.campaign_id, views: 0, clicks: 0, conversions: 0 });
    const c = campaignMap.get(ev.campaign_id);
    if (ev.event_type === 'promotion_viewed' || ev.event_type === 'restaurant_impression') c.views += 1;
    if (ev.event_type === 'promotion_clicked' || ev.event_type === 'restaurant_viewed') c.clicks += 1;
    if (ev.event_type === 'reservation_created' || ev.event_type === 'sale_recognized') c.conversions += 1;
  }

  // Produtos e fotos mais visualizados
  const products = await db.prepare('SELECT id, name FROM products WHERE restaurant_id=?').all(restaurantId);
  const prodNameMap = new Map(products.map(p => [p.id, p.name]));
  const topProdViewsMap = new Map();
  for (const ev of productViews) {
    if (!ev.product_id) continue;
    topProdViewsMap.set(ev.product_id, (topProdViewsMap.get(ev.product_id) || 0) + 1);
  }
  const topPhotosMap = new Map();
  for (const ev of photoViews) {
    let meta = {};
    try { meta = JSON.parse(ev.metadata_json || '{}'); } catch {}
    const key = meta.photo_id || meta.image_url || ev.product_id || 'galeria';
    topPhotosMap.set(key, {
      photo_key: key,
      product_id: ev.product_id,
      product_name: prodNameMap.get(ev.product_id) || 'Galeria do Restaurante',
      views: (topPhotosMap.get(key)?.views || 0) + 1
    });
  }

  // CTR por posição de busca (quando disponível em metadata)
  const ctrByPositionMap = new Map();
  for (const ev of impressions) {
    let meta = {};
    try { meta = JSON.parse(ev.metadata_json || '{}'); } catch {}
    if (meta.position !== undefined && meta.position !== null) {
      const pos = String(meta.position);
      if (!ctrByPositionMap.has(pos)) ctrByPositionMap.set(pos, { position: Number(pos), impressions: 0, clicks: 0 });
      ctrByPositionMap.get(pos).impressions += 1;
    }
  }
  for (const ev of pageViews) {
    let meta = {};
    try { meta = JSON.parse(ev.metadata_json || '{}'); } catch {}
    if (meta.position !== undefined && meta.position !== null) {
      const pos = String(meta.position);
      if (!ctrByPositionMap.has(pos)) ctrByPositionMap.set(pos, { position: Number(pos), impressions: 0, clicks: 0 });
      ctrByPositionMap.get(pos).clicks += 1;
    }
  }

  const visitToReservationPct = calcJourneyConversion(
    new Set(reservationsCreated.map(e => e.session_id).filter(Boolean)).size || reservationsCreated.length,
    sessions.length || pageViews.length
  );

  return {
    module: 'digital',
    period: {
      preset: filters.period,
      start_date: filters.startDate,
      end_date: filters.endDate
    },
    kpis: {
      search_impressions: impressions.length,
      page_visits: pageViews.length,
      unique_visitors: uniqueVisitors,
      returning_visitors: returningVisitors,
      avg_time_on_page_sec: avgDurationSec,
      bounce_rate_pct: bounceRatePct,
      ctr_pct: ctr,
      menu_views: menuViews.length,
      product_views: productViews.length,
      photo_views: photoViews.length,
      map_clicks: mapClicks.length,
      directions_requests: directionsClicks.length,
      reservation_clicks: reserveClicks.length,
      shares_count: shares.length,
      favorites_count: favorites.length,
      promotion_engagement: promoViews.length + promoClicks.length,
      visit_to_reservation_pct: visitToReservationPct
    },
    charts: {
      daily_visits: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
      hourly_access: Array.from({ length: 24 }, (_, h) => ({ hour: `${String(h).padStart(2, '0')}:00`, visits: hourlyMap.get(h) || 0 })),
      favorites_evolution: [...favoritesMap.entries()].map(([date, count]) => ({ date, count })).sort((a, b) => a.date.localeCompare(b.date))
    },
    breakdowns: {
      by_source: bySource,
      top_search_terms: [...searchTermsMap.entries()].map(([term, count]) => ({ term, count })).sort((a, b) => b.count - a.count).slice(0, 15),
      top_filters_used: [...filtersUsedMap.entries()].map(([filter, count]) => ({ filter, count })).sort((a, b) => b.count - a.count).slice(0, 15),
      by_region: [...regionMap.entries()].map(([region, sessions_count]) => ({ region, sessions: sessions_count })).sort((a, b) => b.sessions - a.sessions),
      by_campaign: [...campaignMap.values()].map(c => ({ ...c, ctr_pct: c.views > 0 ? round2((c.clicks / c.views) * 100) : null })),
      ctr_by_position: [...ctrByPositionMap.values()].map(p => ({ ...p, ctr_pct: p.impressions > 0 ? round2((p.clicks / p.impressions) * 100) : null })).sort((a, b) => a.position - b.position),
      top_viewed_products: [...topProdViewsMap.entries()].map(([product_id, views]) => ({ product_id, name: prodNameMap.get(product_id) || 'Produto', views })).sort((a, b) => b.views - a.views).slice(0, 12),
      top_viewed_photos: [...topPhotosMap.values()].sort((a, b) => b.views - a.views).slice(0, 10)
    }
  };
}
