/**
 * Coletor leve de eventos digitais do Booking Restaurantes (Módulos 04, 05 e 06).
 * Não interfere no fluxo das telas existentes; utiliza deduplicação e sendBeacon.
 */
(function initBookingAnalyticsTracker() {
  if (typeof window === 'undefined' || window.BookingTracker) return;

  const ANON_KEY = 'booking_bi_anon_id';
  const SESS_KEY = 'booking_bi_session';
  const SENT_CACHE = new Map();
  const pageStartMs = Date.now();

  function uuid() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function getAnonId() {
    try {
      let id = localStorage.getItem(ANON_KEY);
      if (!id) {
        id = uuid();
        localStorage.setItem(ANON_KEY, id);
      }
      return id;
    } catch {
      return uuid();
    }
  }

  function getSessionId() {
    try {
      const raw = sessionStorage.getItem(SESS_KEY);
      const now = Date.now();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.id && now - parsed.ts < 30 * 60 * 1000) {
          parsed.ts = now;
          sessionStorage.setItem(SESS_KEY, JSON.stringify(parsed));
          return parsed.id;
        }
      }
      const id = uuid();
      sessionStorage.setItem(SESS_KEY, JSON.stringify({ id, ts: now }));
      return id;
    } catch {
      return uuid();
    }
  }

  const params = new URLSearchParams(window.location.search);
  const utmSource = params.get('utm_source') || null;
  const utmMedium = params.get('utm_medium') || null;
  const utmCampaign = params.get('utm_campaign') || null;
  const hasQr = Boolean(params.get('token') || params.get('qr'));

  function detectSource() {
    if (hasQr) return 'qr_code';
    if (utmSource) return `campaign:${utmSource}`;
    if (document.referrer) {
      if (document.referrer.includes('/principal.html')) return 'internal_search';
      if (document.referrer.includes('/home.html')) return 'home';
      return 'referral';
    }
    return 'direct';
  }

  const anonymousId = getAnonId();
  const sessionId = getSessionId();
  const source = detectSource();
  const restaurantSlug = params.get('slug') || null;
  const restaurantId = params.get('restaurant_id') || null;

  function sendEvents(events) {
    const body = JSON.stringify({ events });
    if (navigator.sendBeacon) {
      const blob = new Blob([body], { type: 'application/json' });
      navigator.sendBeacon('/api/analytics/events', blob);
      return;
    }
    fetch('/api/analytics/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true
    }).catch(() => {});
  }

  function track(eventType, extra = {}) {
    const dedupKey = `${eventType}:${extra.restaurant_slug || restaurantSlug || extra.restaurant_id || restaurantId || ''}:${extra.product_id || ''}`;
    const last = SENT_CACHE.get(dedupKey);
    if (last && Date.now() - last < 15000) return;
    SENT_CACHE.set(dedupKey, Date.now());

    sendEvents([{
      event_type: eventType,
      schema_version: 1,
      restaurant_id: extra.restaurant_id || restaurantId || null,
      restaurant_slug: extra.restaurant_slug || restaurantSlug || null,
      product_id: extra.product_id || null,
      category_id: extra.category_id || null,
      campaign_id: utmCampaign || extra.campaign_id || null,
      anonymous_id: anonymousId,
      session_id: sessionId,
      source: extra.source || source,
      occurred_at: new Date().toISOString(),
      idempotency_key: `${sessionId}:${eventType}:${extra.product_id || ''}:${Math.floor(Date.now() / 15000)}`,
      metadata: {
        path: window.location.pathname,
        utm_source: utmSource,
        utm_medium: utmMedium,
        utm_campaign: utmCampaign,
        referrer: document.referrer || null,
        duration_sec: Math.round((Date.now() - pageStartMs) / 1000),
        ...(extra.metadata || {})
      }
    }]);
  }

  window.BookingTracker = { track, sessionId, anonymousId };

  // Rastreamento automático por tela
  const path = window.location.pathname;
  if (path.endsWith('/detalhe.html') && (restaurantSlug || restaurantId)) {
    track('restaurant_viewed');
    track('menu_viewed');
  } else if (path.endsWith('/reserva.html') && (restaurantSlug || restaurantId)) {
    track('reservation_started');
  } else if (path.endsWith('/mesa.html')) {
    track('menu_viewed', { source: 'qr_code' });
  }

  // Delegação não invasiva para interações comuns
  document.addEventListener('click', ev => {
    const target = ev.target?.closest('a, button, [data-product-id], [data-bi-event]');
    if (!target) return;

    const explicit = target.getAttribute('data-bi-event');
    if (explicit) {
      track(explicit, { product_id: target.getAttribute('data-product-id') || null });
      return;
    }

    const txt = (target.textContent || '').toLowerCase();
    const id = (target.id || '').toLowerCase();
    const prodId = target.getAttribute('data-product-id') || target.closest('[data-product-id]')?.getAttribute('data-product-id') || null;

    if (id.includes('reserve') || txt.includes('reservar')) {
      track('reservation_clicked');
    } else if (id.includes('map') || txt.includes('como chegar') || txt.includes('rota')) {
      track(txt.includes('rota') || txt.includes('chegar') ? 'directions_requested' : 'map_clicked');
    } else if (id.includes('share') || txt.includes('compartilhar')) {
      track('restaurant_shared');
    } else if (id.includes('fav') || txt.includes('favorit')) {
      track('restaurant_favorited');
    } else if (prodId && (txt.includes('adicionar') || txt.includes('pedir') || txt.includes('+'))) {
      track('product_added_to_cart', { product_id: prodId });
    } else if (prodId) {
      track('product_viewed', { product_id: prodId });
    } else if (target.tagName === 'IMG' || id.includes('photo') || id.includes('media')) {
      track('photo_viewed', { product_id: prodId });
    }
  }, { passive: true });

  // Atualiza duração real ao sair da página
  window.addEventListener('pagehide', () => {
    if (restaurantSlug || restaurantId) {
      const durationSec = Math.round((Date.now() - pageStartMs) / 1000);
      if (durationSec > 1) {
        sendEvents([{
          event_type: 'restaurant_viewed',
          restaurant_id: restaurantId,
          restaurant_slug: restaurantSlug,
          anonymous_id: anonymousId,
          session_id: sessionId,
          source,
          occurred_at: new Date().toISOString(),
          metadata: { duration_sec: durationSec, heartbeat: true }
        }]);
      }
    }
  });
})();
