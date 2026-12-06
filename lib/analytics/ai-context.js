import { getOverviewAnalytics } from './modules/overview.js';
import { getFinancialAnalytics } from './modules/financial.js';
import { getTablesAnalytics } from './modules/tables.js';
import { getWaitersAnalytics } from './modules/waiters.js';
import { getReservationsAnalytics } from './modules/reservations.js';
import { getDigitalAnalytics } from './modules/digital.js';
import { getMenuAnalytics } from './modules/menu.js';

/**
 * Interface controlada AI-Ready para os futuros 7 agentes de IA do Booking Restaurantes
 * (Financeiro, Comercial, Atendimento, Reservas, Marketing, Precificação e Cardápio).
 * Garante que todos consumam exclusivamente as fórmulas oficiais centralizadas.
 */
export async function getRestaurantAiIntelligenceSnapshot(db, restaurantId, filters) {
  const [overview, financial, tables, waiters, reservations, digital, menu] = await Promise.all([
    getOverviewAnalytics(db, restaurantId, filters, { canViewCostsAndMargins: true }),
    getFinancialAnalytics(db, restaurantId, filters),
    getTablesAnalytics(db, restaurantId, filters),
    getWaitersAnalytics(db, restaurantId, filters, { canViewCostsAndMargins: true }),
    getReservationsAnalytics(db, restaurantId, filters),
    getDigitalAnalytics(db, restaurantId, filters),
    getMenuAnalytics(db, restaurantId, filters, { canViewCostsAndMargins: true })
  ]);

  return {
    schema_version: '1.0',
    generated_at: new Date().toISOString(),
    restaurant_id: restaurantId,
    period: financial.period,
    data_quality: {
      has_operating_sessions: financial.operating_sessions.length > 0,
      open_hours_source: financial.kpis.open_hours_source,
      cmv_available: financial.kpis.cmv.available,
      fixed_costs_available: financial.kpis.fixed_costs_total !== null,
      digital_events_available: digital.kpis.page_visits > 0 || digital.kpis.search_impressions > 0,
      waiter_offers_tracked: waiters.ranking.some(w => w.offers.has_offer_tracking)
    },
    agents_context: {
      financial_agent: { kpis: financial.kpis, comparison: financial.comparison },
      commercial_agent: { waiters_kpis: waiters.kpis, top_waiters: waiters.ranking.slice(0, 5) },
      service_agent: { tables_kpis: tables.kpis, operational_alerts: tables.operational_alerts },
      reservations_agent: { kpis: reservations.kpis, lost_opportunities: reservations.lost_opportunities },
      marketing_agent: { digital_kpis: digital.kpis, by_source: digital.breakdowns.by_source },
      pricing_agent: { menu_engineering_counts: menu.menu_engineering.counts, price_history_count: menu.price_history.length },
      menu_agent: { top_products: menu.products_ranking.slice(0, 10), opportunities: menu.commercial_opportunities, joint_products: menu.joint_products }
    },
    active_alerts: overview.alerts
  };
}
