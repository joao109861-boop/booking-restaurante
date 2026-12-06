import { randomUUID } from 'node:crypto';
import { invalidateRestaurantCache } from './cache.js';

export const OPERATIONAL_EVENT_TYPES = [
  'restaurant_opened',
  'restaurant_closed',
  'reservation_started',
  'reservation_created',
  'reservation_confirmed',
  'reservation_rescheduled',
  'reservation_cancelled',
  'reservation_rejected',
  'reservation_no_show',
  'reservation_unavailable',
  'customer_checked_in',
  'customer_checked_out',
  'table_occupied',
  'table_transferred',
  'table_merged',
  'table_available',
  'table_cleaning_started',
  'table_cleaning_completed',
  'waiter_assigned',
  'waiter_reassigned',
  'waiter_shift_started',
  'waiter_shift_completed',
  'waiter_called',
  'waiter_call_answered',
  'order_created',
  'order_item_created',
  'order_item_cancelled',
  'sales_offer_presented',
  'sales_offer_accepted',
  'sales_offer_rejected',
  'bill_requested',
  'sale_recognized',
  'payment_completed',
  'payment_refunded',
  'product_rated',
  'product_price_changed',
  'product_cost_changed',
  'product_unavailable',
  'product_available'
];

export const DIGITAL_EVENT_TYPES = [
  'restaurant_impression',
  'restaurant_viewed',
  'menu_viewed',
  'product_impression',
  'product_viewed',
  'product_added_to_cart',
  'product_removed_from_cart',
  'photo_viewed',
  'photo_shared',
  'restaurant_favorited',
  'restaurant_shared',
  'map_clicked',
  'directions_requested',
  'reservation_clicked',
  'search_performed',
  'search_filter_applied',
  'promotion_viewed',
  'promotion_clicked'
];

export const ALL_EVENT_TYPES = new Set([...OPERATIONAL_EVENT_TYPES, ...DIGITAL_EVENT_TYPES]);

const BOT_UA_REGEX = /(bot|crawler|spider|headless|lighthouse|pingdom|uptimerobot|slurp|curl|wget|python-requests)/i;
const INTERACTIVE_EVENTS = new Set([
  'menu_viewed',
  'product_viewed',
  'product_added_to_cart',
  'photo_viewed',
  'restaurant_favorited',
  'restaurant_shared',
  'map_clicked',
  'directions_requested',
  'reservation_clicked',
  'reservation_started',
  'reservation_created',
  'promotion_clicked'
]);

const SHORT_DEDUP_DIGITAL = new Set([
  'restaurant_impression',
  'restaurant_viewed',
  'menu_viewed',
  'product_impression',
  'product_viewed',
  'photo_viewed'
]);

export function isAutomatedTraffic(req) {
  const ua = String(req?.headers?.['user-agent'] || '');
  const purpose = String(req?.headers?.purpose || req?.headers?.['x-purpose'] || '');
  const secPurpose = String(req?.headers?.['sec-purpose'] || '');
  if (purpose.toLowerCase() === 'prefetch' || secPurpose.toLowerCase().includes('prefetch')) {
    return true;
  }
  return BOT_UA_REGEX.test(ua);
}

export async function checkEventsRateLimit(db, clientKey, maxRequests = 180, windowMs = 60000) {
  try {
    const now = Date.now();
    const row = await db.prepare('SELECT window_start, request_count FROM geolocation_rate_limits WHERE client_key=?').get(clientKey);
    if (!row || now - Number(row.window_start) > windowMs) {
      await db.prepare(`
        INSERT INTO geolocation_rate_limits (client_key, window_start, request_count)
        VALUES (?, ?, 1)
        ON CONFLICT(client_key) DO UPDATE SET window_start=excluded.window_start, request_count=1
      `).run(clientKey, now);
      return { allowed: true, remaining: maxRequests - 1 };
    }
    const nextCount = Number(row.request_count || 0) + 1;
    if (nextCount > maxRequests) {
      return { allowed: false, remaining: 0 };
    }
    await db.prepare('UPDATE geolocation_rate_limits SET request_count=? WHERE client_key=?').run(nextCount, clientKey);
    return { allowed: true, remaining: maxRequests - nextCount };
  } catch {
    return { allowed: true, remaining: maxRequests };
  }
}

export function normalizeTrafficSource(rawSource, utmSource, referrer) {
  if (rawSource && rawSource !== 'unknown') return String(rawSource).slice(0, 60);
  if (utmSource) return `campaign:${String(utmSource).slice(0, 40)}`;
  if (!referrer) return 'direct';
  const ref = String(referrer).toLowerCase();
  if (ref.includes('instagram') || ref.includes('facebook') || ref.includes('tiktok') || ref.includes('wa.me')) {
    return 'social';
  }
  if (ref.includes('google') || ref.includes('bing')) return 'organic_search';
  if (ref.includes('/principal') || ref.includes('/home')) return 'internal_search';
  return 'referral';
}

export async function upsertAnalyticsSession(db, payload) {
  const sessionId = payload.session_id;
  if (!sessionId) return;
  const anonymousId = payload.anonymous_id || sessionId;
  const nowIso = payload.occurred_at || new Date().toISOString();
  const restId = payload.restaurant_id || null;
  const meta = payload.metadata || {};

  const existing = await db.prepare('SELECT * FROM analytics_sessions WHERE id=?').get(sessionId);
  if (!existing) {
    // Verifica se anonymous_id já visitou anteriormente em outra sessão
    const prior = anonymousId && restId
      ? await db.prepare('SELECT id FROM analytics_sessions WHERE restaurant_id=? AND anonymous_id=? LIMIT 1').get(restId, anonymousId)
      : null;

    const source = normalizeTrafficSource(payload.source || meta.source, meta.utm_source, meta.referrer);
    await db.prepare(`
      INSERT INTO analytics_sessions (
        id, restaurant_id, anonymous_id, user_id, source, utm_source, utm_medium, utm_campaign,
        referrer, region, started_at, last_seen_at, duration_sec, page_count, has_interaction, is_returning
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      sessionId,
      restId,
      anonymousId,
      payload.user_id || null,
      source,
      meta.utm_source || null,
      meta.utm_medium || null,
      meta.utm_campaign || null,
      meta.referrer || null,
      meta.region || null,
      nowIso,
      nowIso,
      Math.max(0, Number(meta.duration_sec || 0)),
      INTERACTIVE_EVENTS.has(payload.event_type) ? 1 : 0,
      prior ? 1 : 0
    );
    return;
  }

  const startMs = Date.parse(existing.started_at) || Date.now();
  const curMs = Date.parse(nowIso) || Date.now();
  const computedDuration = Math.max(
    Number(existing.duration_sec || 0),
    Number(meta.duration_sec || 0),
    Math.min(7200, Math.max(0, Math.round((curMs - startMs) / 1000)))
  );
  const hasInteraction = existing.has_interaction || INTERACTIVE_EVENTS.has(payload.event_type) ? 1 : 0;
  const nextPageCount = payload.event_type === 'restaurant_viewed' || payload.event_type === 'menu_viewed'
    ? Number(existing.page_count || 1) + 1
    : Number(existing.page_count || 1);

  await db.prepare(`
    UPDATE analytics_sessions
    SET restaurant_id = COALESCE(restaurant_id, ?),
        last_seen_at = CASE WHEN ? > last_seen_at THEN ? ELSE last_seen_at END,
        duration_sec = ?,
        page_count = ?,
        has_interaction = ?
    WHERE id = ?
  `).run(restId, nowIso, nowIso, computedDuration, nextPageCount, hasInteraction, sessionId);
}

/**
 * Grava evento analítico com deduplicação idempotente, validação de schema e atualização de sessão.
 */
export async function recordAnalyticsEvent(db, eventInput, { isDigital = false } = {}) {
  const eventType = String(eventInput?.event_type || '').trim();
  if (!ALL_EVENT_TYPES.has(eventType)) {
    return { ok: false, error: `event_type inválido: ${eventType}` };
  }

  const meta = eventInput.metadata && typeof eventInput.metadata === 'object' ? eventInput.metadata : {};
  if (meta.is_test === true && process.env.NODE_ENV === 'production') {
    return { ok: true, ignored: true, reason: 'test_event_ignored_in_prod' };
  }

  const restaurantId = eventInput.restaurant_id || null;
  const occurredAt = eventInput.occurred_at || new Date().toISOString();
  const idempotencyKey = eventInput.idempotency_key ? String(eventInput.idempotency_key).slice(0, 128) : null;

  // Deduplicação por idempotency_key
  if (idempotencyKey && restaurantId) {
    const dup = await db.prepare(
      'SELECT id FROM analytics_events WHERE restaurant_id=? AND idempotency_key=?'
    ).get(restaurantId, idempotencyKey);
    if (dup) {
      return { ok: true, event_id: dup.id, deduplicated: true };
    }
  }

  // Deduplicação temporal para eventos digitais repetidos na mesma sessão (janela de 30s)
  if (isDigital && SHORT_DEDUP_DIGITAL.has(eventType) && eventInput.session_id && restaurantId) {
    const windowCutoff = new Date((Date.parse(occurredAt) || Date.now()) - 30000).toISOString();
    const recent = await db.prepare(`
      SELECT id FROM analytics_events
      WHERE restaurant_id = ? AND event_type = ? AND session_id = ?
        AND COALESCE(product_id, '') = ?
        AND occurred_at >= ?
      LIMIT 1
    `).get(restaurantId, eventType, eventInput.session_id, eventInput.product_id || '', windowCutoff);
    if (recent) {
      await upsertAnalyticsSession(db, { ...eventInput, occurred_at: occurredAt, metadata: meta });
      return { ok: true, event_id: recent.id, deduplicated: true };
    }
  }

  if (eventInput.session_id) {
    await upsertAnalyticsSession(db, { ...eventInput, occurred_at: occurredAt, metadata: meta });
  }

  const id = eventInput.event_id || randomUUID();
  await db.prepare(`
    INSERT INTO analytics_events (
      id, event_type, schema_version, restaurant_id, user_id, anonymous_id, session_id,
      reservation_id, table_id, table_session_id, waiter_id, order_id, order_item_id,
      product_id, category_id, campaign_id, source, occurred_at, idempotency_key, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    eventType,
    Number(eventInput.schema_version || 1),
    restaurantId,
    eventInput.user_id || null,
    eventInput.anonymous_id || null,
    eventInput.session_id || null,
    eventInput.reservation_id || null,
    eventInput.table_id || null,
    eventInput.table_session_id || null,
    eventInput.waiter_id || null,
    eventInput.order_id || null,
    eventInput.order_item_id || null,
    eventInput.product_id || null,
    eventInput.category_id || null,
    eventInput.campaign_id || null,
    eventInput.source || meta.source || null,
    occurredAt,
    idempotencyKey,
    JSON.stringify(meta)
  );

  if (restaurantId) {
    invalidateRestaurantCache(restaurantId);
  }
  return { ok: true, event_id: id, deduplicated: false };
}

export async function recordOperationalEvent(db, eventInput) {
  try {
    return await recordAnalyticsEvent(db, eventInput, { isDigital: false });
  } catch (err) {
    console.warn('[BI Event] Falha ao registrar evento operacional:', err.message);
    return { ok: false, error: err.message };
  }
}
