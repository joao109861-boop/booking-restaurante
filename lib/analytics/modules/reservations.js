import {
  round2,
  calcJourneyConversion,
  calcNoShowRate
} from '../formulas.js';
import { getIsoWeekday } from '../filters.js';

function minutesDiff(startIso, endIso) {
  if (!startIso || !endIso) return null;
  const s = Date.parse(startIso.includes('T') ? startIso : `${startIso.replace(' ', 'T')}Z`);
  const e = Date.parse(endIso.includes('T') ? endIso : `${endIso.replace(' ', 'T')}Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  return (e - s) / 60000;
}

export async function getReservationsAnalytics(db, restaurantId, filters) {
  const restaurant = await db.prepare('SELECT id, name, currency_code, timezone FROM restaurants WHERE id=?').get(restaurantId);
  const tables = await db.prepare('SELECT id, capacity_max FROM restaurant_tables WHERE restaurant_id=? AND active=1').all(restaurantId);
  const totalCapacitySeats = tables.reduce((s, t) => s + Number(t.capacity_max || 2), 0);

  let reservations = await db.prepare(`
    SELECT * FROM reservations
    WHERE restaurant_id = ?
      AND reservation_date BETWEEN ? AND ?
    ORDER BY reservation_date ASC, reservation_time ASC
  `).all(restaurantId, filters.startDate, filters.endDate);

  if (filters.weekday !== null) {
    reservations = reservations.filter(r => getIsoWeekday(r.reservation_date) === filters.weekday);
  }
  if (filters.hourFrom !== null || filters.hourTo !== null) {
    reservations = reservations.filter(r => {
      const hr = parseInt(String(r.reservation_time || '00:00').slice(0, 2), 10);
      if (filters.hourFrom !== null && hr < filters.hourFrom) return false;
      if (filters.hourTo !== null && hr > filters.hourTo) return false;
      return true;
    });
  }

  // Separa rigorosamente reservas passadas/elegíveis de reservas futuras
  const nowHm = filters.currentTimeStr.slice(0, 5);
  const isPastEligible = r => {
    if (r.reservation_date < filters.todayStr) return true;
    if (r.reservation_date === filters.todayStr && String(r.reservation_time || '23:59') <= nowHm) return true;
    return false;
  };

  const pastEligible = reservations.filter(r => isPastEligible(r) && !['cancelled', 'rejected'].includes(r.status));
  const futureReservations = reservations.filter(r => !isPastEligible(r) && ['pending', 'confirmed', 'on_the_way'].includes(r.status));

  const confirmed = reservations.filter(r => ['confirmed', 'on_the_way', 'checked_in', 'completed'].includes(r.status));
  const pending = reservations.filter(r => r.status === 'pending');
  const cancelled = reservations.filter(r => r.status === 'cancelled');
  const rejected = reservations.filter(r => Boolean(r.rejected_reason));
  const rescheduled = reservations.filter(r => Number(r.rescheduled_count || 0) > 0);
  const checkedIn = reservations.filter(r => ['checked_in', 'completed'].includes(r.status) || Boolean(r.checked_in_at));
  const pastCheckedIn = pastEligible.filter(r => ['checked_in', 'completed'].includes(r.status) || Boolean(r.checked_in_at));
  const noShows = pastEligible.filter(r => r.status === 'no_show');

  // Eventos de funil digital e operacional no período
  const events = await db.prepare(`
    SELECT event_type, session_id, anonymous_id, reservation_id, metadata_json
    FROM analytics_events
    WHERE restaurant_id = ?
      AND substr(occurred_at, 1, 10) BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);

  const countDistinctSessions = type => new Set(events.filter(e => e.event_type === type && e.session_id).map(e => e.session_id)).size;
  const impressionsCount = events.filter(e => e.event_type === 'restaurant_impression').length;
  const visitsCount = countDistinctSessions('restaurant_viewed') || events.filter(e => e.event_type === 'restaurant_viewed').length;
  const menuViewsCount = countDistinctSessions('menu_viewed') || events.filter(e => e.event_type === 'menu_viewed').length;
  const resStartedCount = countDistinctSessions('reservation_started') || events.filter(e => e.event_type === 'reservation_started').length;
  const unavailableEvents = events.filter(e => e.event_type === 'reservation_unavailable');

  // Vendas reconhecidas ligadas a reservas vs espontâneos (walk-in)
  const snapshots = await db.prepare(`
    SELECT reservation_id, net_amount, refunded_amount, status, channel
    FROM sales_financial_snapshots
    WHERE restaurant_id=? AND operational_date BETWEEN ? AND ? AND status != 'cancelled'
  `).all(restaurantId, filters.startDate, filters.endDate);

  const paidSnapshots = snapshots.filter(s => s.status === 'paid' || s.status === 'partially_paid');
  const resWithRevenueSet = new Set(snapshots.filter(s => s.reservation_id).map(s => s.reservation_id));
  const resWithPaidSet = new Set(paidSnapshots.filter(s => s.reservation_id).map(s => s.reservation_id));

  const reservationRevenue = round2(snapshots.filter(s => s.reservation_id).reduce((s, r) => s + Math.max(0, Number(r.net_amount || 0) - Number(r.refunded_amount || 0)), 0));
  const walkinRevenue = round2(snapshots.filter(s => !s.reservation_id).reduce((s, r) => s + Math.max(0, Number(r.net_amount || 0) - Number(r.refunded_amount || 0)), 0));

  const avgTicketPerReservation = resWithRevenueSet.size > 0
    ? round2(reservationRevenue / resWithRevenueSet.size)
    : null;

  // Antecedência média (horas entre criação e horário agendado) e pontualidade
  let leadSumHours = 0, leadCnt = 0;
  let punctualitySumMin = 0, punctualityCnt = 0;
  const byHourMap = new Map();
  const byWeekdayMap = new Map();
  const heatmapMap = new Map();

  for (const r of reservations) {
    const party = Number(r.adults_count || 1) + Number(r.children_count || 0) + Number(r.babies_count || 0);
    const scheduledIso = `${r.reservation_date}T${r.reservation_time || '20:00'}:00`;
    const createdMs = Date.parse(r.created_at?.includes('T') ? r.created_at : `${r.created_at?.replace(' ', 'T')}Z`);
    const schedMs = Date.parse(`${scheduledIso}Z`);
    if (Number.isFinite(createdMs) && Number.isFinite(schedMs) && schedMs >= createdMs) {
      leadSumHours += (schedMs - createdMs) / 3600000;
      leadCnt += 1;
    }

    if (r.checked_in_at) {
      const diff = minutesDiff(`${r.reservation_date}T${r.reservation_time}:00Z`, r.checked_in_at);
      if (diff !== null && Math.abs(diff) <= 180) {
        punctualitySumMin += diff;
        punctualityCnt += 1;
      }
    }

    const hr = String(r.reservation_time || '20:00').slice(0, 2) + ':00';
    const wd = getIsoWeekday(r.reservation_date);
    byHourMap.set(hr, (byHourMap.get(hr) || 0) + 1);
    byWeekdayMap.set(wd, (byWeekdayMap.get(wd) || 0) + 1);

    const hKey = `${wd}:${hr}`;
    if (!heatmapMap.has(hKey)) {
      heatmapMap.set(hKey, {
        weekday: wd,
        hour: hr,
        reservations: 0,
        guests: 0,
        capacity_seats: totalCapacitySeats,
        unmet_demand: 0
      });
    }
    const cell = heatmapMap.get(hKey);
    if (!['cancelled', 'rejected'].includes(r.status)) {
      cell.reservations += 1;
      cell.guests += party;
    }
  }

  for (const ev of unavailableEvents) {
    let meta = {};
    try { meta = JSON.parse(ev.metadata_json || '{}'); } catch {}
    if (meta.reservation_date && meta.reservation_time) {
      const wd = getIsoWeekday(meta.reservation_date);
      const hr = `${String(meta.reservation_time).slice(0, 2)}:00`;
      const hKey = `${wd}:${hr}`;
      if (!heatmapMap.has(hKey)) {
        heatmapMap.set(hKey, { weekday: wd, hour: hr, reservations: 0, guests: 0, capacity_seats: totalCapacitySeats, unmet_demand: 0 });
      }
      heatmapMap.get(hKey).unmet_demand += 1;
    }
  }

  // Lista de espera
  const waitlist = await db.prepare(`
    SELECT * FROM reservation_waitlist
    WHERE restaurant_id=? AND requested_date BETWEEN ? AND ?
  `).all(restaurantId, filters.startDate, filters.endDate);
  const waitlistSeated = waitlist.filter(w => w.status === 'seated');
  let waitMinSum = 0, waitMinCnt = 0;
  for (const w of waitlistSeated) {
    const m = minutesDiff(w.joined_at, w.seated_at);
    if (m !== null) { waitMinSum += m; waitMinCnt += 1; }
  }

  // Perda de oportunidades comerciais e estimativa explícita de receita potencial
  const abandonedCount = Math.max(0, resStartedCount - reservations.length);
  const unservedPeople =
    unavailableEvents.reduce((s, e) => { try { return s + Number(JSON.parse(e.metadata_json || '{}').guests || 2); } catch { return s + 2; } }, 0) +
    noShows.reduce((s, r) => s + Number(r.adults_count || 1) + Number(r.children_count || 0), 0) +
    cancelled.reduce((s, r) => s + Number(r.adults_count || 1) + Number(r.children_count || 0), 0);

  const lostOpportunitiesCount = unavailableEvents.length + rejected.length + cancelled.length + noShows.length + abandonedCount;
  const estimatedLostRevenue = avgTicketPerReservation !== null
    ? round2((unavailableEvents.length + rejected.length + noShows.length + cancelled.length) * avgTicketPerReservation)
    : null;

  // Ocupação e receita futura prevista (a partir de hoje para frente)
  const futureRows = await db.prepare(`
    SELECT adults_count, children_count, babies_count
    FROM reservations
    WHERE restaurant_id=? AND reservation_date >= ? AND status IN ('pending','confirmed','on_the_way')
  `).all(restaurantId, filters.todayStr);
  const futureGuests = futureRows.reduce((s, r) => s + Number(r.adults_count || 1) + Number(r.children_count || 0) + Number(r.babies_count || 0), 0);
  const futureEstimatedRevenue = avgTicketPerReservation !== null ? round2(futureRows.length * avgTicketPerReservation) : null;

  const totalGuests = reservations.reduce((s, r) => s + Number(r.adults_count || 1) + Number(r.children_count || 0) + Number(r.babies_count || 0), 0);
  const topHour = [...byHourMap.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  const topWeekday = [...byWeekdayMap.entries()].sort((a, b) => b[1] - a[1])[0] || null;

  // Funil de 10 etapas
  const funnel = [
    { step: 1, key: 'impressions', label: 'Exibições na busca', count: impressionsCount },
    { step: 2, key: 'page_visits', label: 'Visitas à página', count: visitsCount },
    { step: 3, key: 'menu_views', label: 'Visualizações do cardápio', count: menuViewsCount },
    { step: 4, key: 'reservation_started', label: 'Início da reserva', count: resStartedCount },
    { step: 5, key: 'reservation_created', label: 'Reservas concluídas', count: reservations.length },
    { step: 6, key: 'reservation_confirmed', label: 'Reservas confirmadas', count: confirmed.length },
    { step: 7, key: 'checked_in', label: 'Check-ins realizados', count: checkedIn.length },
    { step: 8, key: 'session_started', label: 'Atendimentos iniciados', count: checkedIn.length },
    { step: 9, key: 'sale_recognized', label: 'Atendimentos com venda', count: resWithRevenueSet.size },
    { step: 10, key: 'payment_confirmed', label: 'Pagamentos confirmados', count: resWithPaidSet.size }
  ];

  return {
    module: 'reservations',
    currency_code: restaurant?.currency_code || 'PYG',
    kpis: {
      total_reservations: reservations.length,
      confirmed_count: confirmed.length,
      pending_count: pending.length,
      cancelled_count: cancelled.length,
      rejected_count: rejected.length,
      abandoned_count: abandonedCount,
      rescheduled_count: rescheduled.length,
      checkins_count: checkedIn.length,
      no_show_count: noShows.length,
      no_show_rate_pct: calcNoShowRate(noShows.length, pastEligible.length),
      checkin_conversion_pct: calcJourneyConversion(pastCheckedIn.length, pastEligible.length),
      financial_conversion_pct: calcJourneyConversion(resWithRevenueSet.size, pastEligible.length),
      visit_to_reservation_pct: calcJourneyConversion(reservations.length, visitsCount),
      avg_lead_time_hours: leadCnt > 0 ? round2(leadSumHours / leadCnt) : null,
      most_reserved_hour: topHour ? { hour: topHour[0], count: topHour[1] } : null,
      most_reserved_weekday: topWeekday ? { weekday: topWeekday[0], count: topWeekday[1] } : null,
      avg_guests_per_reservation: reservations.length > 0 ? round2(totalGuests / reservations.length) : null,
      revenue_per_reservation: avgTicketPerReservation,
      reservation_revenue: reservationRevenue,
      walkin_revenue: walkinRevenue,
      unavailable_searches_count: unavailableEvents.length,
      waitlist_total: waitlist.length,
      waitlist_conversion_pct: calcJourneyConversion(waitlistSeated.length, waitlist.length),
      avg_waitlist_minutes: waitMinCnt > 0 ? round2(waitMinSum / waitMinCnt) : null,
      avg_punctuality_delta_min: punctualityCnt > 0 ? round2(punctualitySumMin / punctualityCnt) : null,
      future_reservations_count: futureReservations.length + futureRows.length,
      future_predicted_guests: futureGuests,
      future_predicted_revenue: futureEstimatedRevenue !== null
        ? { value: futureEstimatedRevenue, available: true, is_estimated: true, reason: 'Estimativa com base no ticket médio por reserva' }
        : { value: null, available: false, is_estimated: true, reason: 'Sem histórico de receita por reserva para estimar' }
    },
    funnel,
    alternative_funnels: {
      walkin_sessions: snapshots.filter(s => !s.reservation_id).length,
      direct_reservation_without_menu_views: Math.max(0, reservations.length - menuViewsCount)
    },
    lost_opportunities: {
      unavailable_searches: unavailableEvents.length,
      rejected_capacity: rejected.length,
      cancelled: cancelled.length,
      no_shows: noShows.length,
      abandoned: abandonedCount,
      unserved_people: unservedPeople,
      total_lost_events: lostOpportunitiesCount,
      estimated_lost_revenue: estimatedLostRevenue,
      is_estimated: true,
      note: 'Receita potencial estimada a partir do ticket médio histórico por reserva; não representa perda contábil comprovada.'
    },
    heatmap: [...heatmapMap.values()].map(c => ({
      ...c,
      occupancy_pct: c.capacity_seats > 0 ? round2(Math.min(100, (c.guests / c.capacity_seats) * 100)) : 0
    })),
    waitlist
  };
}
