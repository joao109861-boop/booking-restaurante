import { randomInt, randomUUID } from 'node:crypto';
import { createDatabase } from '../../db-adapter.js';
import {
  DEFAULT_BOOKING_BASE_URL,
  DEFAULT_BOOKING_USER_PASSWORD,
  fetchWithTimeout,
  generateBrazilianBookingUser,
  registerCustomerViaApi
} from './daily-restaurant-booking-job.js';
import { runKdsAgentJob } from './kds-agent-job.js';
import { runWaiterAgentJob } from './waiter-agent-job.js';
import { recordAgentTrace } from './agent-trace.js';
import { evaluateAgentGate, isDemoRestaurantSlug } from './agent-control.js';
import { generateAndPersistVisitReport } from '../reports/visit-report-service.js';

export const DEFAULT_USER_BOOKING_BASE_URL = DEFAULT_BOOKING_BASE_URL;
export const DEFAULT_CONCURRENT_BOOKINGS = 5;
export const DEFAULT_START_TIME = '19:30';
export const DEFAULT_START_WINDOW_END = '22:00';
export const SCHEDULED_EXTRA_BATCH = {
  dateKey: '2026-12-28',
  startTime: '22:00',
  endTime: '22:45',
  tag: '2026-12-28-22h'
};

export function resolveDynamicReservationTime(defaultSlot, nowMinutes) {
  const slotMin = parseTimeToMinutes(defaultSlot, 20 * 60);
  if (!Number.isFinite(nowMinutes) || slotMin >= nowMinutes + 15) {
    return defaultSlot;
  }
  const targetMin = Math.min(23 * 60 + 30, Math.ceil((nowMinutes + 30) / 15) * 15);
  const hh = String(Math.floor(targetMin / 60)).padStart(2, '0');
  const mm = String(targetMin % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}
export const DEFAULT_PHASE_INTERVAL_MIN = 15;
export const DEFAULT_NO_SHOW_CHECK_DELAY_MIN = 20;
export const DEFAULT_NO_SHOW_MAX_WAIT_MIN = 45;
export const DEFAULT_VISIT_DURATION_MIN = 90;
export const DEFAULT_DINNER_SLOTS = ['20:00', '20:30', '21:00'];
export const DEFAULT_MIN_KDS_PREP_MINUTES = 10;
export const MAX_DISHES_PER_VISIT = 3;
export const MAX_DRINKS_PER_VISIT = 10;

export const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const TRAFFIC_SOURCES = ['internal_search', 'organic_search', 'social', 'direct'];
export const SEARCH_TERMS = ['parrilla', 'pizza', 'jantar', 'churrasco', 'italiano', 'vinho', 'bistro'];
export const SEARCH_FILTERS = ['available_tables', 'open_now', 'cuisine', 'city'];

export const SPECIAL_NOTE_SAMPLES = [
  'Sem glúten — alergia severa, atenção na cozinha.',
  'Preferência por mesa tranquila próxima à janela.',
  'Comemoração de aniversário, atendimento especial se possível.',
  'Sem lactose no preparo principal, por favor.'
];

const GUEST_NAMES = [
  'Mariana Souza', 'Felipe Costa', 'Juliana Alves', 'Rafael Lima',
  'Beatriz Ferreira', 'Lucas Rocha', 'Camila Duarte', 'Thiago Martins'
];

const DRINK_KEYWORDS = [
  'bebida', 'drink', 'cerveja', 'vinho', 'suco', 'agua',
  'refrigerante', 'cafe', 'chopp', 'coquetel', 'soda', 'cha',
  'caipirinha', 'whisky', 'gin', 'espumante', 'energetico'
];

const FAULT_PROBES_PLANNED = [
  'on_the_way_before_deposit',
  'deposit_decline_then_approve',
  'double_booking_same_table',
  'past_date_reservation',
  'over_capacity_reservation',
  'invalid_resource_stock',
  'unauthenticated_on_the_way',
  'unauthenticated_reservation_read',
  'no_show_auto_release',
  'checkout_summary_leaks_past_orders',
  'tampered_order_price',
  'underpaid_checkout_on_free_table'
];

function normalizeBaseUrl(rawUrl) {
  const cleaned = String(rawUrl || DEFAULT_USER_BOOKING_BASE_URL).trim();
  return cleaned.replace(/\/+$/, '') || DEFAULT_USER_BOOKING_BASE_URL;
}

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseTimeToMinutes(timeStr, fallbackMinutes = 19 * 60 + 30) {
  const match = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return fallbackMinutes;
  return h * 60 + m;
}

function shuffleCrypto(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function addMinutesIso(baseDate, minutes) {
  return new Date(baseDate.getTime() + minutes * 60 * 1000).toISOString();
}

function randomBrazilPhone() {
  const ddd = ['11', '21', '31', '41', '45', '51'][randomInt(0, 6)];
  const mid = randomInt(1000, 10000);
  const end = randomInt(1000, 10000);
  return `+55${ddd}9${mid}${end}`;
}

async function tableExists(db, tableName) {
  const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tableName);
  return Boolean(row);
}

async function getTableColumns(db, tableName) {
  const rows = await db.prepare(`PRAGMA table_info(${tableName})`).all();
  return new Set(rows.map(r => r.name));
}

export async function sendDigitalAnalyticsBatch(baseUrl, events, { fetchFn = globalThis.fetch, timeoutMs = 20000 } = {}) {
  if (!Array.isArray(events) || !events.length) {
    return { ok: true, sent: 0 };
  }
  const normalized = normalizeBaseUrl(baseUrl);
  let sent = 0;
  let lastStatus = 200;

  for (let i = 0; i < events.length; i += 25) {
    const chunk = events.slice(i, i + 25);
    try {
      const resp = await fetchWithTimeout(fetchFn, `${normalized}/api/analytics/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': BROWSER_USER_AGENT
        },
        body: JSON.stringify({ events: chunk })
      }, timeoutMs);
      lastStatus = resp.status;
      if (!resp.ok) {
        return { ok: false, status: resp.status, sent };
      }
      sent += chunk.length;
    } catch (err) {
      return { ok: false, status: lastStatus, sent, error: err?.message || String(err) };
    }
  }
  return { ok: true, status: lastStatus, sent };
}

export function buildDigitalJourneyEvents({
  restaurant,
  products = [],
  sessionId,
  anonymousId,
  userId = null,
  source = 'direct',
  region = null,
  now = new Date()
}) {
  const restId = restaurant?.id || null;
  const restSlug = restaurant?.slug || null;
  const query = SEARCH_TERMS[randomInt(0, SEARCH_TERMS.length)];
  const filter = SEARCH_FILTERS[randomInt(0, SEARCH_FILTERS.length)];
  const durationSec = randomInt(95, 261);
  const pickedProduct = products.length ? products[randomInt(0, products.length)] : null;
  const baseTs = now.getTime();
  const ts = (offsetSec) => new Date(baseTs + offsetSec * 1000).toISOString();

  const make = (eventType, offsetSec, extra = {}) => ({
    event_type: eventType,
    restaurant_id: restId,
    restaurant_slug: restSlug,
    user_id: userId,
    anonymous_id: anonymousId,
    session_id: sessionId,
    source,
    occurred_at: ts(offsetSec),
    idempotency_key: `ub:${sessionId}:${eventType}:${extra.product_id || 'none'}:${offsetSec}`,
    ...extra,
    metadata: {
      source,
      region: region || restaurant?.city || 'Assunção',
      duration_sec: durationSec,
      ...(extra.metadata || {})
    }
  });

  const events = [
    make('search_performed', 0, { metadata: { query } }),
    make('search_filter_applied', 3, { metadata: { filter, name: filter } }),
    make('restaurant_impression', 5),
    make('restaurant_viewed', 12),
    make('photo_viewed', 22),
    make('menu_viewed', 35),
    make('map_clicked', 48),
    make('restaurant_favorited', 55),
    make('reservation_clicked', 70),
    make('reservation_started', 75)
  ];

  if (pickedProduct?.id) {
    events.push(
      make('product_impression', 38, { product_id: pickedProduct.id }),
      make('product_viewed', 42, { product_id: pickedProduct.id }),
      make('product_added_to_cart', 62, { product_id: pickedProduct.id })
    );
  }

  return events;
}

export function buildBrowseOnlySessionsEvents({ restaurant, products = [], count = 4, now = new Date() }) {
  const restId = restaurant?.id || null;
  const restSlug = restaurant?.slug || null;
  const events = [];
  const total = Math.max(1, Number(count) || 4);

  for (let i = 0; i < total; i++) {
    const sessId = randomUUID();
    const anonId = randomUUID();
    const source = TRAFFIC_SOURCES[randomInt(0, TRAFFIC_SOURCES.length)];
    const isBounce = i < Math.ceil(total / 2);
    const durationSec = isBounce ? randomInt(12, 36) : randomInt(45, 115);
    const tsBase = now.getTime() - (i + 1) * 90000;
    const make = (eventType, offsetSec, extra = {}) => ({
      event_type: eventType,
      restaurant_id: restId,
      restaurant_slug: restSlug,
      anonymous_id: anonId,
      session_id: sessId,
      source,
      occurred_at: new Date(tsBase + offsetSec * 1000).toISOString(),
      idempotency_key: `ub-browse:${sessId}:${eventType}:${extra.product_id || 'none'}:${offsetSec}`,
      ...extra,
      metadata: {
        source,
        region: restaurant?.city || 'Assunção',
        duration_sec: durationSec,
        ...(extra.metadata || {})
      }
    });

    events.push(make('restaurant_impression', 0));
    if (!isBounce || i % 2 === 0) {
      events.push(make('restaurant_viewed', 8));
    }
    if (!isBounce) {
      events.push(make('menu_viewed', 18));
      if (products.length) {
        const p = products[randomInt(0, products.length)];
        if (p?.id) {
          events.push(
            make('product_impression', 22, { product_id: p.id }),
            make('product_viewed', 28, { product_id: p.id })
          );
        }
      }
    }
  }

  return events;
}

export async function ensureDemoProductUnitCosts(db, restaurantId) {
  if (!restaurantId) return 0;
  if (!(await tableExists(db, 'restaurants')) || !(await tableExists(db, 'products'))) {
    return 0;
  }

  const rest = await db.prepare('SELECT id, slug FROM restaurants WHERE id=?').get(restaurantId);
  if (!rest || !String(rest.slug || '').includes('-demo-')) {
    return 0;
  }

  const cols = await getTableColumns(db, 'products');
  if (!cols.has('manual_unit_cost') || !cols.has('cost_source')) {
    return 0;
  }

  const rows = await db
    .prepare('SELECT id, price FROM products WHERE restaurant_id=? AND manual_unit_cost IS NULL AND price > 0')
    .all(restaurantId);

  let updated = 0;
  for (let idx = 0; idx < rows.length; idx++) {
    const p = rows[idx];
    const factor = 0.26 + ((idx * 3) % 13) * 0.01;
    const cost = Math.round(Number(p.price) * factor * 100) / 100;
    await db
      .prepare("UPDATE products SET manual_unit_cost=?, cost_source='manual' WHERE id=? AND manual_unit_cost IS NULL")
      .run(cost, p.id);
    updated += 1;
  }
  return updated;
}

export async function pickAndAssignWaiterForVisit(db, {
  baseUrl,
  restaurantId,
  tableId,
  dateKey,
  now = new Date(),
  fetchFn = globalThis.fetch,
  timeoutMs = 20000
}) {
  if (!restaurantId || !tableId || !(await tableExists(db, 'waiters'))) {
    return { waiterId: null, waiterName: null, shiftId: null };
  }

  const waiters = await db
    .prepare('SELECT id, name FROM waiters WHERE restaurant_id=? AND active=1')
    .all(restaurantId);
  if (!waiters.length) {
    return { waiterId: null, waiterName: null, shiftId: null };
  }

  const picked = waiters[randomInt(0, waiters.length)];
  await apiRequest(
    fetchFn,
    `${normalizeBaseUrl(baseUrl)}/api/restaurants/${encodeURIComponent(restaurantId)}/operational/tables/${encodeURIComponent(tableId)}/waiter`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assigned_waiter_name: picked.name })
    },
    timeoutMs
  ).catch(() => {});

  let shiftId = null;
  if (await tableExists(db, 'waiter_shifts')) {
    const existing = await db
      .prepare('SELECT id FROM waiter_shifts WHERE restaurant_id=? AND waiter_id=? AND substr(started_at,1,10)=? LIMIT 1')
      .get(restaurantId, picked.id, dateKey);
    if (existing?.id) {
      shiftId = existing.id;
    } else {
      shiftId = randomUUID();
      await db.prepare(`
        INSERT INTO waiter_shifts (id, restaurant_id, waiter_id, shift_name, started_at, notes)
        VALUES (?, ?, ?, 'jantar', ?, 'Turno registrado pelo agente user-booking')
      `).run(shiftId, restaurantId, picked.id, now.toISOString());
    }
  }

  return { waiterId: picked.id, waiterName: picked.name, shiftId };
}

export async function recordTableCleaningAndCloseShift(db, {
  restaurantId,
  tableId,
  reservationId,
  waiterId,
  shiftId,
  startedAtIso,
  now = new Date()
}) {
  let cleaningRecorded = false;
  if (restaurantId && await tableExists(db, 'table_sessions')) {
    const cleanStartIso = now.toISOString();
    const cleanMinutes = randomInt(4, 9);
    const cleanEndIso = addMinutesIso(now, cleanMinutes);
    const upd = await db.prepare(`
      UPDATE table_sessions
      SET cleaning_started_at = COALESCE(cleaning_started_at, ?),
          cleaning_completed_at = COALESCE(cleaning_completed_at, ?),
          updated_at = CURRENT_TIMESTAMP
      WHERE restaurant_id = ? AND (reservation_id = ? OR table_id = ?)
    `).run(cleanStartIso, cleanEndIso, restaurantId, reservationId || '', tableId || '');
    cleaningRecorded = Number(upd?.changes || 0) > 0;
  }

  let shiftWorkedMinutes = null;
  if (shiftId && waiterId && await tableExists(db, 'waiter_shifts')) {
    const startMs = startedAtIso ? Date.parse(startedAtIso) : now.getTime();
    const elapsedMin = Math.max(0, Math.round((now.getTime() - (Number.isFinite(startMs) ? startMs : now.getTime())) / 60000));
    shiftWorkedMinutes = Math.max(90, elapsedMin);
    await db.prepare(`
      UPDATE waiter_shifts
      SET ended_at = ?,
          worked_minutes = CASE WHEN COALESCE(worked_minutes, 0) < ? THEN ? ELSE worked_minutes END
      WHERE id = ? AND waiter_id = ?
    `).run(now.toISOString(), shiftWorkedMinutes, shiftWorkedMinutes, shiftId, waiterId);
  }

  return { cleaningRecorded, shiftWorkedMinutes };
}

export async function summarizeRestaurantBiMetrics(db, restaurantId, dateKey) {
  const summary = {
    restaurantId,
    dateKey,
    analyticsSessions: 0,
    analyticsEvents: 0,
    tableSessions: 0,
    financialSnapshots: 0,
    grossRevenue: 0,
    cmvAmount: 0,
    waiterAttributions: 0,
    waiterShifts: 0,
    waiterCallsAttended: 0,
    cleaningRecorded: 0
  };
  if (!restaurantId) return summary;

  if (await tableExists(db, 'analytics_sessions')) {
    const r = await db.prepare('SELECT COUNT(*) AS c FROM analytics_sessions WHERE restaurant_id=? AND substr(started_at,1,10)=?').get(restaurantId, dateKey);
    summary.analyticsSessions = Number(r?.c || 0);
  }
  if (await tableExists(db, 'analytics_events')) {
    const r = await db.prepare('SELECT COUNT(*) AS c FROM analytics_events WHERE restaurant_id=? AND substr(occurred_at,1,10)=?').get(restaurantId, dateKey);
    summary.analyticsEvents = Number(r?.c || 0);
  }
  if (await tableExists(db, 'table_sessions')) {
    const r = await db.prepare(`
      SELECT COUNT(*) AS c,
             SUM(CASE WHEN cleaning_completed_at IS NOT NULL THEN 1 ELSE 0 END) AS cleaned
      FROM table_sessions
      WHERE restaurant_id=? AND substr(occupied_at,1,10)=?
    `).get(restaurantId, dateKey);
    summary.tableSessions = Number(r?.c || 0);
    summary.cleaningRecorded = Number(r?.cleaned || 0);
  }
  if (await tableExists(db, 'sales_financial_snapshots')) {
    const r = await db.prepare(`
      SELECT COUNT(*) AS c,
             COALESCE(SUM(gross_amount), 0) AS gross,
             COALESCE(SUM(cmv_amount), 0) AS cmv
      FROM sales_financial_snapshots
      WHERE restaurant_id=? AND operational_date=?
    `).get(restaurantId, dateKey);
    summary.financialSnapshots = Number(r?.c || 0);
    summary.grossRevenue = Math.round(Number(r?.gross || 0) * 100) / 100;
    summary.cmvAmount = Math.round(Number(r?.cmv || 0) * 100) / 100;
  }
  if (await tableExists(db, 'waiter_sales_attributions')) {
    const r = await db.prepare('SELECT COUNT(*) AS c FROM waiter_sales_attributions WHERE restaurant_id=? AND substr(created_at,1,10)=?').get(restaurantId, dateKey);
    summary.waiterAttributions = Number(r?.c || 0);
  }
  if (await tableExists(db, 'waiter_shifts')) {
    const r = await db.prepare('SELECT COUNT(*) AS c FROM waiter_shifts WHERE restaurant_id=? AND substr(started_at,1,10)=?').get(restaurantId, dateKey);
    summary.waiterShifts = Number(r?.c || 0);
  }
  if (await tableExists(db, 'waiter_calls')) {
    const r = await db.prepare("SELECT COUNT(*) AS c FROM waiter_calls WHERE restaurant_id=? AND status='attended' AND substr(created_at,1,10)=?").get(restaurantId, dateKey);
    summary.waiterCallsAttended = Number(r?.c || 0);
  }

  return summary;
}

export function getAsuncionDateTimeParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Asuncion',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date);

  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }

  let hour = Number(map.hour);
  if (hour === 24) hour = 0;
  const minute = Number(map.minute);
  const dateKey = `${map.year}-${map.month}-${map.day}`;
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

  return {
    dateKey,
    hour,
    minute,
    timeStr,
    minutesOfDay: hour * 60 + minute
  };
}

export function classifyMenuItems(menuCategories = []) {
  const dishes = [];
  const drinks = [];

  for (const cat of Array.isArray(menuCategories) ? menuCategories : []) {
    const catNorm = normalizeText(cat?.name || cat?.category_name || '');
    const catIsDrink = DRINK_KEYWORDS.some(k => catNorm.includes(k));
    const products = Array.isArray(cat?.products) ? cat.products : [];

    for (const p of products) {
      if (!p || !p.id) continue;
      if (p.availability_status === 'unavailable' || p.available === false) continue;

      const prodNorm = normalizeText(p.name || '');
      const isDrink = Boolean(p.is_beverage) || catIsDrink || DRINK_KEYWORDS.some(k => prodNorm.includes(k));
      const item = {
        id: p.id,
        name: p.name || 'Item',
        price: Number(p.price || 0),
        category_name: cat?.name || '',
        preparation_time_target_min: Number(p.preparation_time_target_min || 20)
      };

      if (isDrink) drinks.push(item);
      else dishes.push(item);
    }
  }

  return { dishes, drinks };
}

export function splitCountAcrossRounds(total, rounds = 3) {
  const cleanTotal = Math.max(0, Math.round(Number(total) || 0));
  const cleanRounds = Math.max(1, Math.round(Number(rounds) || 3));
  const buckets = Array(cleanRounds).fill(0);
  if (cleanTotal === 0) return buckets;

  // Garante pelo menos 1 item na 1ª rodada quando total >= 1
  buckets[0] = 1;
  let remaining = cleanTotal - 1;
  let idx = 1 % cleanRounds;
  while (remaining > 0) {
    buckets[idx] += 1;
    remaining -= 1;
    idx = (idx + 1) % cleanRounds;
  }
  return buckets;
}

function buildOrderItemsFromPool(pool, count, notesPrefix = '') {
  if (!pool.length || count <= 0) return [];
  const counts = new Map();
  for (let i = 0; i < count; i++) {
    const picked = pool[randomInt(0, pool.length)];
    const prev = counts.get(picked.id) || { item: picked, quantity: 0 };
    prev.quantity += 1;
    counts.set(picked.id, prev);
  }
  return [...counts.values()].map(({ item, quantity }) => ({
    product_id: item.id,
    product_name: item.name,
    quantity,
    unit_price: Number(item.price || 0),
    preparation_time_target_min: Number(item.preparation_time_target_min || 20),
    notes: notesPrefix || null
  }));
}

export async function ensureUserBookingTables(db) {
  await db.exec(`CREATE TABLE IF NOT EXISTS user_booking_visits (
    id TEXT PRIMARY KEY,
    run_date TEXT NOT NULL,
    execution_id TEXT,
    booking_index INTEGER NOT NULL,
    booking_type TEXT NOT NULL DEFAULT 'full_visit',
    phase TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    user_email TEXT,
    user_id TEXT,
    restaurant_id TEXT,
    restaurant_slug TEXT,
    restaurant_name TEXT,
    reservation_id TEXT,
    table_id TEXT,
    table_code TEXT,
    table_token TEXT,
    planned_dishes INTEGER NOT NULL DEFAULT 0,
    planned_drinks INTEGER NOT NULL DEFAULT 0,
    ordered_dishes INTEGER NOT NULL DEFAULT 0,
    ordered_drinks INTEGER NOT NULL DEFAULT 0,
    state_json TEXT,
    next_action_at TEXT,
    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TEXT,
    error_message TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`);

  await db.exec(`CREATE TABLE IF NOT EXISTS user_booking_fault_probes (
    id TEXT PRIMARY KEY,
    run_date TEXT NOT NULL,
    execution_id TEXT,
    probe_key TEXT NOT NULL,
    restaurant_slug TEXT,
    expected_outcome TEXT NOT NULL,
    actual_http_status INTEGER,
    verdict TEXT NOT NULL,
    created_reservation_id TEXT,
    response_excerpt TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`);

  await db.exec('CREATE INDEX IF NOT EXISTS idx_user_booking_visits_run_date ON user_booking_visits(run_date);');
  await db.exec('CREATE INDEX IF NOT EXISTS idx_user_booking_visits_status ON user_booking_visits(status, next_action_at);');
  await db.exec('CREATE INDEX IF NOT EXISTS idx_user_booking_fault_probes_run_date ON user_booking_fault_probes(run_date);');
}

async function readJsonSafe(res) {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

async function excerptResponse(res, parsedBody) {
  const txt = parsedBody && Object.keys(parsedBody).length > 0
    ? JSON.stringify(parsedBody)
    : await res.text().catch(() => '');
  return String(txt || '').slice(0, 280);
}

function createApiTelemetry() {
  return {
    totalRequests: 0,
    failedRequests: 0,
    slowRequests: 0,
    maxLatencyMs: 0,
    anomalies: []
  };
}

function parseServerTiming(res) {
  try {
    const raw = res?.headers?.get?.('server-timing');
    if (!raw) return null;
    const out = { serverMs: null, dbMs: null, dbQueries: null, coldStart: false };
    for (const part of String(raw).split(',')) {
      const seg = part.trim();
      const name = seg.split(';')[0].trim();
      const dur = seg.match(/dur=([\d.]+)/);
      const desc = seg.match(/desc="?([^";]+)"?/);
      if (name === 'app' && dur) out.serverMs = Math.round(Number(dur[1]));
      if (name === 'db') {
        if (dur) out.dbMs = Math.round(Number(dur[1]));
        const q = desc?.[1]?.match(/(\d+)/);
        if (q) out.dbQueries = Number(q[1]);
      }
      if (name === 'cold') out.coldStart = true;
    }
    return out;
  } catch {
    return null;
  }
}

function recordTelemetry(telemetry, { phase, method, url, status, ok, durationMs, error = null, serverTiming = null }) {
  if (!telemetry) return;
  const upperMethod = String(method || 'GET').toUpperCase();
  const isRead = upperMethod === 'GET' || upperMethod === 'HEAD';
  const slowReadMs = Number.parseInt(String(process.env.REPORT_SLA_API_SLOW_READ_MS || '1500'), 10) || 1500;
  const slowWriteMs = Number.parseInt(String(process.env.REPORT_SLA_API_SLOW_WRITE_MS || '2500'), 10) || 2500;
  const slowThresholdMs = isRead ? slowReadMs : slowWriteMs;
  telemetry.totalRequests = Number(telemetry.totalRequests || 0) + 1;
  if (durationMs > Number(telemetry.maxLatencyMs || 0)) telemetry.maxLatencyMs = durationMs;
  const isSlow = durationMs > slowThresholdMs;
  if (!ok) telemetry.failedRequests = Number(telemetry.failedRequests || 0) + 1;
  if (isSlow) telemetry.slowRequests = Number(telemetry.slowRequests || 0) + 1;
  if ((!ok || isSlow) && Array.isArray(telemetry.anomalies) && telemetry.anomalies.length < 30) {
    let path = url;
    try { path = new URL(url).pathname; } catch {}
    telemetry.anomalies.push({
      phase: phase || 'unknown',
      method: upperMethod,
      path,
      status: status ?? null,
      ok: Boolean(ok),
      durationMs,
      thresholdMs: slowThresholdMs,
      serverMs: serverTiming?.serverMs ?? null,
      dbMs: serverTiming?.dbMs ?? null,
      dbQueries: serverTiming?.dbQueries ?? null,
      coldStart: Boolean(serverTiming?.coldStart),
      error: error ? String(error).slice(0, 140) : null
    });
  }
}

function isTimeoutError(err) {
  return err?.name === 'AbortError' || /Timeout após/i.test(String(err?.message || ''));
}

function isIdempotentForRetry(method, url, init) {
  if (init?.retryOnTimeout === true) return true;
  if (['GET', 'HEAD', 'PUT', 'DELETE', 'PATCH'].includes(method)) return true;
  if (method === 'POST') {
    const u = String(url || '');
    return /\/check-in(?:\?|$)/.test(u)
      || /\/on-the-way(?:\?|$)/.test(u)
      || /\/api\/customer\/favorites(?:\?|$)/.test(u)
      || /\/api\/customer\/locations(?:\?|$)/.test(u);
  }
  return false;
}

async function apiRequest(fetchFn, url, init = {}, timeoutMs = 20000, telemetryCtx = null) {
  const method = String(init?.method || 'GET').toUpperCase();
  const canRetry = isIdempotentForRetry(method, url, init);
  const { retryOnTimeout: _ignoredRetryFlag, ...fetchInit } = init || {};
  const maxAttempts = canRetry ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const startedAt = performance.now();
    try {
      const res = await fetchWithTimeout(fetchFn, url, fetchInit, timeoutMs);
      const data = await readJsonSafe(res);
      const durationMs = Math.round(performance.now() - startedAt);
      recordTelemetry(telemetryCtx?.telemetry, {
        phase: telemetryCtx?.phase,
        method,
        url,
        status: res.status,
        ok: res.ok,
        durationMs,
        serverTiming: parseServerTiming(res)
      });
      return { res, status: res.status, ok: res.ok, data, durationMs };
    } catch (err) {
      if (attempt < maxAttempts && isTimeoutError(err)) {
        await new Promise(resolve => setTimeout(resolve, 400));
        continue;
      }
      const durationMs = Math.round(performance.now() - startedAt);
      recordTelemetry(telemetryCtx?.telemetry, {
        phase: telemetryCtx?.phase,
        method,
        url,
        status: null,
        ok: false,
        durationMs,
        error: err?.message || String(err)
      });
      throw err;
    }
  }
}

async function safeGenerateVisitReport(db, {
  visitId,
  visit = null,
  probes = null,
  dateKey = null,
  now = new Date(),
  reportsDir = undefined,
  writeLocalPdf = true
}) {
  try {
    const freshVisit = visitId
      ? (await db.prepare('SELECT * FROM user_booking_visits WHERE id=?').get(visitId)) || visit
      : visit;
    if (!freshVisit) return null;
    const opts = { visit: freshVisit, probes, dateKey, now, writeLocalPdf };
    if (reportsDir) opts.reportsDir = reportsDir;
    const res = await generateAndPersistVisitReport(db, opts);
    return {
      reportId: res.reportId,
      fileName: res.fileName,
      localFilePath: res.localFilePath,
      overallSeverity: res.overallSeverity,
      errorsCount: res.errorsCount,
      warningsCount: res.warningsCount
    };
  } catch (err) {
    console.warn('[user-booking] Falha ao gerar relatório de visita:', err?.message || err);
    return { error: err?.message || String(err) };
  }
}

async function runInterleavedStaffTicks({
  db,
  baseUrl,
  dateKey,
  stepNow,
  simulateFaults,
  fetchFn,
  timeoutMs
}) {
  const ticks = [3, 6];
  for (const offsetMin of ticks) {
    const tickNow = new Date(stepNow.getTime() + offsetMin * 60 * 1000);
    await runKdsAgentJob({
      db,
      now: tickNow,
      dateKey,
      baseUrl,
      simulateFaults,
      ignoreWindow: true,
      fetchFn,
      timeoutMs
    }).catch(() => {});
    await runWaiterAgentJob({
      db,
      now: tickNow,
      dateKey,
      baseUrl,
      simulateFaults,
      ignoreWindow: true,
      fetchFn,
      timeoutMs
    }).catch(() => {});
  }
}

export async function recordFaultProbe(db, probe) {
  const id = randomUUID();
  const excerpt = String(probe.responseExcerpt || '').slice(0, 280);
  await db.prepare(`
    INSERT INTO user_booking_fault_probes (
      id, run_date, execution_id, probe_key, restaurant_slug,
      expected_outcome, actual_http_status, verdict,
      created_reservation_id, response_excerpt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    probe.dateKey,
    probe.executionId || null,
    probe.probeKey,
    probe.restaurantSlug || null,
    probe.expectedOutcome,
    probe.actualHttpStatus != null ? Number(probe.actualHttpStatus) : null,
    probe.verdict,
    probe.createdReservationId || null,
    excerpt
  );

  return {
    id,
    probeKey: probe.probeKey,
    restaurantSlug: probe.restaurantSlug || null,
    expectedOutcome: probe.expectedOutcome,
    actualHttpStatus: probe.actualHttpStatus != null ? Number(probe.actualHttpStatus) : null,
    verdict: probe.verdict,
    createdReservationId: probe.createdReservationId || null
  };
}

export async function selectCustomerAccountsForBatch(db, count, { baseUrl, fetchFn, timeoutMs }) {
  const target = Math.max(1, Number(count) || DEFAULT_CONCURRENT_BOOKINGS);
  let rows = [];

  if (await tableExists(db, 'booking_agent_users')) {
    rows = await db
      .prepare("SELECT first_name, last_name, email, user_id, customer_id FROM booking_agent_users WHERE status='ok' OR status IS NULL ORDER BY created_at DESC")
      .all();
  }

  if (!rows.length) {
    const candidate = generateBrazilianBookingUser(new Set());
    const reg = await registerCustomerViaApi(baseUrl, candidate, { fetchFn, timeoutMs });
    rows = [{
      first_name: candidate.firstName,
      last_name: candidate.lastName,
      email: candidate.email,
      user_id: reg.account?.user_id || null,
      customer_id: reg.account?.customer_id || null
    }];
  }

  const shuffled = shuffleCrypto(rows);
  const selected = [];
  for (let i = 0; i < target; i++) {
    const acc = shuffled[i % shuffled.length];
    selected.push({
      firstName: acc.first_name || 'Cliente',
      lastName: acc.last_name || 'Booking',
      email: acc.email,
      password: DEFAULT_BOOKING_USER_PASSWORD,
      userId: acc.user_id || null,
      customerId: acc.customer_id || null
    });
  }
  return selected;
}

async function loginCustomerAccount(baseUrl, account, { fetchFn, timeoutMs }) {
  const { ok, status, data } = await apiRequest(fetchFn, `${baseUrl}/api/customer/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: account.email,
      password: account.password
    })
  }, timeoutMs);

  if (!ok || !data?.token) {
    throw new Error(`Falha ao fazer login para ${account.email}: HTTP ${status}${data?.error ? ` - ${data.error}` : ''}`);
  }

  return {
    token: data.token,
    account: data.account || account
  };
}

function parseTimestampMs(raw) {
  if (!raw) return NaN;
  if (raw instanceof Date) return raw.getTime();
  const s = String(raw).trim();
  if (!s) return NaN;
  const iso = s.includes('T') ? s : `${s.replace(' ', 'T')}Z`;
  return Date.parse(iso);
}

function parseReservationAsuncionMinutes(dateStr, timeStr) {
  const dMatch = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tMatch = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!dMatch || !tMatch) return null;
  return Math.floor(
    Date.UTC(Number(dMatch[1]), Number(dMatch[2]) - 1, Number(dMatch[3]), Number(tMatch[1]), Number(tMatch[2])) / 60000
  );
}

export function decideKdsTaskAction(ticket, task, {
  now = new Date(),
  minPrepMinutes = DEFAULT_MIN_KDS_PREP_MINUTES,
  startedAtFallback = null
} = {}) {
  if (!task || !task.id) return { action: 'noop', reason: 'missing_task' };
  const status = String(task.status || '').trim();

  if (status === 'queued') {
    if (ticket?.origin === 'advance') {
      const resStatus = String(ticket?.reservation_status || '').trim();
      if (resStatus === 'on_the_way' || resStatus === 'checked_in') {
        return { action: 'start', reason: `reservation_${resStatus}` };
      }

      if (ticket?.reservation_date && ticket?.reservation_time) {
        const local = getAsuncionDateTimeParts(now);
        const nowLocalMin = parseReservationAsuncionMinutes(local.dateKey, local.timeStr);
        const resLocalMin = parseReservationAsuncionMinutes(ticket.reservation_date, ticket.reservation_time);
        const prepLeadMin = Math.max(15, Number(ticket.estimated_prep_time_min || 20));
        if (nowLocalMin !== null && resLocalMin !== null && (resLocalMin - nowLocalMin) <= prepLeadMin) {
          return { action: 'start', reason: 'within_prep_window', minutesUntilReservation: resLocalMin - nowLocalMin };
        }
      }

      return { action: 'wait', reason: 'awaiting_on_the_way_or_prep_window' };
    }

    return { action: 'start', reason: 'tablet_order_queued' };
  }

  if (status === 'preparing') {
    const startMs = parseTimestampMs(task.started_at || ticket?.kitchen_started_at || startedAtFallback);
    const elapsedMin = Number.isFinite(startMs)
      ? Math.max(0, (now.getTime() - startMs) / 60000)
      : 0;
    const requiredMin = Math.min(
      minPrepMinutes,
      Math.max(5, Math.round(Number(ticket?.estimated_prep_time_min || 15) * 0.6))
    );

    if (elapsedMin >= requiredMin) {
      return {
        action: 'complete',
        reason: 'prep_time_elapsed',
        elapsedMin: Math.round(elapsedMin * 100) / 100,
        requiredMin
      };
    }

    return {
      action: 'wait',
      reason: 'preparing_in_progress',
      elapsedMin: Math.round(elapsedMin * 100) / 100,
      requiredMin
    };
  }

  return { action: 'noop', reason: `status_${status || 'unknown'}` };
}

export async function processKdsForOrder(baseUrl, restaurantId, orderId, {
  now = new Date(),
  mode = 'decide',
  minPrepMinutes = DEFAULT_MIN_KDS_PREP_MINUTES,
  startedAtFallback = null,
  fetchFn = globalThis.fetch,
  timeoutMs = 20000
} = {}) {
  if (!restaurantId || !orderId) {
    return { ok: false, orderId, startedTasks: [], completedTasks: [], waitingTasks: [] };
  }

  const normalized = normalizeBaseUrl(baseUrl);
  const startedTasks = [];
  const completedTasks = [];
  const waitingTasks = [];

  try {
    const boardResp = await apiRequest(
      fetchFn,
      `${normalized}/api/restaurants/${encodeURIComponent(restaurantId)}/kds/station-tasks?station_code=expo&is_expo=1`,
      { method: 'GET' },
      timeoutMs
    );
    const tickets = Array.isArray(boardResp.data?.tickets) ? boardResp.data.tickets : [];
    const ticket = tickets.find(t => t.id === orderId);

    if (!ticket) {
      return { ok: boardResp.ok, orderId, found: false, startedTasks, completedTasks, waitingTasks };
    }

    const tasks = Array.isArray(ticket.tasks) ? ticket.tasks : [];

    if (mode === 'deliver') {
      const allReady = ticket.status === 'ready' || (tasks.length > 0 && tasks.every(t => t.status === 'station_ready' || t.status === 'cancelled'));
      if (!allReady) {
        return {
          ok: true,
          orderId,
          delivered: false,
          reason: 'order_not_ready_yet',
          startedTasks,
          completedTasks,
          waitingTasks
        };
      }
      const delResp = await apiRequest(
        fetchFn,
        `${normalized}/api/restaurants/${encodeURIComponent(restaurantId)}/kds/orders/${encodeURIComponent(orderId)}/status`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'delivered' })
        },
        timeoutMs
      );
      return { ok: delResp.ok, orderId, delivered: delResp.ok, status: delResp.status, startedTasks, completedTasks, waitingTasks };
    }

    for (const task of tasks) {
      const decision = decideKdsTaskAction(ticket, task, {
        now,
        minPrepMinutes,
        startedAtFallback
      });

      if (decision.action === 'start') {
        const bumpResp = await apiRequest(
          fetchFn,
          `${normalized}/api/restaurants/${encodeURIComponent(restaurantId)}/kds/tasks/${encodeURIComponent(task.id)}/bump`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ next_status: 'preparing' })
          },
          timeoutMs
        );
        startedTasks.push({ taskId: task.id, ok: bumpResp.ok, status: bumpResp.status, reason: decision.reason });
      } else if (decision.action === 'complete') {
        const bumpResp = await apiRequest(
          fetchFn,
          `${normalized}/api/restaurants/${encodeURIComponent(restaurantId)}/kds/tasks/${encodeURIComponent(task.id)}/bump`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
          },
          timeoutMs
        );
        completedTasks.push({
          taskId: task.id,
          ok: bumpResp.ok,
          status: bumpResp.status,
          elapsedMin: decision.elapsedMin,
          requiredMin: decision.requiredMin
        });
      } else if (decision.action === 'wait') {
        waitingTasks.push({
          taskId: task.id,
          reason: decision.reason,
          elapsedMin: decision.elapsedMin ?? null,
          requiredMin: decision.requiredMin ?? null
        });
      }
    }

    return { ok: true, orderId, found: true, startedTasks, completedTasks, waitingTasks };
  } catch (err) {
    return { ok: false, orderId, error: err?.message || String(err), startedTasks, completedTasks, waitingTasks };
  }
}

async function runBatchFaultProbes(db, {
  baseUrl,
  dateKey,
  executionId,
  referenceVisit,
  authToken,
  customerAccount,
  fetchFn,
  timeoutMs
}) {
  if (!referenceVisit) return [];
  const probes = [];
  const slug = referenceVisit.restaurant_slug;
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${authToken}`
  };
  const phone = randomBrazilPhone();
  const basePayload = {
    customer_name: `${customerAccount.firstName} ${customerAccount.lastName}`.trim(),
    customer_phone: phone,
    customer_email: customerAccount.email,
    adults_count: 2,
    children_count: 0,
    babies_count: 0,
    expected_duration_min: DEFAULT_VISIT_DURATION_MIN,
    advance_dishes: []
  };

  // 1. Double-booking mesma mesa e horário
  try {
    const refState = JSON.parse(referenceVisit.state_json || '{}');
    const resp = await apiRequest(fetchFn, `${baseUrl}/api/public/restaurants/${encodeURIComponent(slug)}/reservations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        ...basePayload,
        reservation_date: refState.reservationDate || dateKey,
        reservation_time: refState.reservationTime || DEFAULT_DINNER_SLOTS[0],
        table_ids: [referenceVisit.table_id],
        special_notes: '[FAULT-PROBE:double_booking_same_table]'
      })
    }, timeoutMs);
    const createdId = resp.data?.reservation?.id || null;
    probes.push(await recordFaultProbe(db, {
      dateKey,
      executionId,
      probeKey: 'double_booking_same_table',
      restaurantSlug: slug,
      expectedOutcome: 'blocked_400_or_409',
      actualHttpStatus: resp.status,
      verdict: resp.ok ? 'bug_exposed' : (resp.status === 400 || resp.status === 409 ? 'expected_blocked' : 'unexpected_error'),
      createdReservationId: createdId,
      responseExcerpt: JSON.stringify(resp.data || {})
    }));
  } catch (err) {
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'double_booking_same_table', restaurantSlug: slug,
      expectedOutcome: 'blocked_400_or_409', actualHttpStatus: null, verdict: 'unexpected_error', responseExcerpt: err.message
    }));
  }

  // 2. Data passada
  try {
    const resp = await apiRequest(fetchFn, `${baseUrl}/api/public/restaurants/${encodeURIComponent(slug)}/reservations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        ...basePayload,
        reservation_date: '2020-01-01',
        reservation_time: '03:00',
        special_notes: '[FAULT-PROBE:past_date_reservation]'
      })
    }, timeoutMs);
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'past_date_reservation', restaurantSlug: slug,
      expectedOutcome: 'blocked_400', actualHttpStatus: resp.status,
      verdict: resp.ok ? 'bug_exposed' : (resp.status >= 400 && resp.status < 500 ? 'expected_blocked' : 'unexpected_error'),
      createdReservationId: resp.data?.reservation?.id || null,
      responseExcerpt: JSON.stringify(resp.data || {})
    }));
  } catch (err) {
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'past_date_reservation', restaurantSlug: slug,
      expectedOutcome: 'blocked_400', actualHttpStatus: null, verdict: 'unexpected_error', responseExcerpt: err.message
    }));
  }

  // 3. Acima da capacidade da mesa
  try {
    const resp = await apiRequest(fetchFn, `${baseUrl}/api/public/restaurants/${encodeURIComponent(slug)}/reservations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        ...basePayload,
        adults_count: 50,
        reservation_date: dateKey,
        reservation_time: '21:30',
        table_ids: [referenceVisit.table_id],
        special_notes: '[FAULT-PROBE:over_capacity_reservation]'
      })
    }, timeoutMs);
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'over_capacity_reservation', restaurantSlug: slug,
      expectedOutcome: 'blocked_400', actualHttpStatus: resp.status,
      verdict: resp.ok ? 'bug_exposed' : (resp.status >= 400 && resp.status < 500 ? 'expected_blocked' : 'unexpected_error'),
      createdReservationId: resp.data?.reservation?.id || null,
      responseExcerpt: JSON.stringify(resp.data || {})
    }));
  } catch (err) {
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'over_capacity_reservation', restaurantSlug: slug,
      expectedOutcome: 'blocked_400', actualHttpStatus: null, verdict: 'unexpected_error', responseExcerpt: err.message
    }));
  }

  // 4. Recurso especial inválido / quantidade 999
  try {
    const resp = await apiRequest(fetchFn, `${baseUrl}/api/public/restaurants/${encodeURIComponent(slug)}/reservations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        ...basePayload,
        reservation_date: dateKey,
        reservation_time: '22:00',
        resources: [{ resource_id: 'res-inexistente-probe', quantity: 999 }],
        special_notes: '[FAULT-PROBE:invalid_resource_stock]'
      })
    }, timeoutMs);
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'invalid_resource_stock', restaurantSlug: slug,
      expectedOutcome: 'blocked_400', actualHttpStatus: resp.status,
      verdict: resp.ok ? 'bug_exposed' : (resp.status >= 400 && resp.status < 500 ? 'expected_blocked' : 'unexpected_error'),
      createdReservationId: resp.data?.reservation?.id || null,
      responseExcerpt: JSON.stringify(resp.data || {})
    }));
  } catch (err) {
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'invalid_resource_stock', restaurantSlug: slug,
      expectedOutcome: 'blocked_400', actualHttpStatus: null, verdict: 'unexpected_error', responseExcerpt: err.message
    }));
  }

  // 5. POST /on-the-way sem autenticação
  try {
    const resp = await apiRequest(
      fetchFn,
      `${baseUrl}/api/public/reservations/${encodeURIComponent(referenceVisit.reservation_id)}/on-the-way`,
      { method: 'POST' },
      timeoutMs
    );
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'unauthenticated_on_the_way', restaurantSlug: slug,
      expectedOutcome: 'blocked_401_or_403', actualHttpStatus: resp.status,
      verdict: resp.ok ? 'bug_exposed' : (resp.status === 401 || resp.status === 403 ? 'expected_blocked' : 'unexpected_error'),
      responseExcerpt: JSON.stringify(resp.data || {})
    }));
  } catch (err) {
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'unauthenticated_on_the_way', restaurantSlug: slug,
      expectedOutcome: 'blocked_401_or_403', actualHttpStatus: null, verdict: 'unexpected_error', responseExcerpt: err.message
    }));
  }

  // 6. GET /reservations/:id sem autenticação (exposição de PII)
  try {
    const resp = await apiRequest(
      fetchFn,
      `${baseUrl}/api/public/reservations/${encodeURIComponent(referenceVisit.reservation_id)}`,
      { method: 'GET' },
      timeoutMs
    );
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'unauthenticated_reservation_read', restaurantSlug: slug,
      expectedOutcome: 'blocked_401_or_403', actualHttpStatus: resp.status,
      verdict: resp.ok ? 'bug_exposed' : (resp.status === 401 || resp.status === 403 ? 'expected_blocked' : 'unexpected_error'),
      responseExcerpt: JSON.stringify(resp.data || {})
    }));
  } catch (err) {
    probes.push(await recordFaultProbe(db, {
      dateKey, executionId, probeKey: 'unauthenticated_reservation_read', restaurantSlug: slug,
      expectedOutcome: 'blocked_401_or_403', actualHttpStatus: null, verdict: 'unexpected_error', responseExcerpt: err.message
    }));
  }

  return probes;
}

async function launchFullVisit({
  db,
  baseUrl,
  dateKey,
  executionId,
  bookingIndex,
  account,
  restaurant,
  reservationTime,
  rerunBatchTag = null,
  now,
  phaseIntervalMin,
  runProbes,
  fetchFn,
  timeoutMs
}) {
  const slug = restaurant.slug;
  const login = await loginCustomerAccount(baseUrl, account, { fetchFn, timeoutMs });
  const token = login.token;
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`
  };

  // BI: preenche custo unitário nos pratos apenas de restaurantes demo (sem criar metas/custos fixos)
  const demoCostsUpdated = await ensureDemoProductUnitCosts(db, restaurant.id);
  const apiTelemetry = createApiTelemetry();
  const tCtx = { telemetry: apiTelemetry, phase: 'on_the_way' };

  // BI: sessão digital persistente para ligar eventos digitais → reserva → venda
  const digitalSessionId = randomUUID();
  const digitalAnonymousId = randomUUID();
  const trafficSource = TRAFFIC_SOURCES[randomInt(0, TRAFFIC_SOURCES.length)];

  // Bloco A (Cliente): Favorito + Home + (na visita #1) Modo Viagem
  await apiRequest(fetchFn, `${baseUrl}/api/customer/favorites`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ restaurant_id: restaurant.id })
  }, timeoutMs, tCtx).catch(() => {});

  await apiRequest(fetchFn, `${baseUrl}/api/customer/locations`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      kind: 'home',
      label: 'Casa / Home',
      city: 'São Paulo',
      country_code: 'BR',
      lat: -23.55052,
      lng: -46.633308
    })
  }, timeoutMs, tCtx).catch(() => {});

  if (bookingIndex === 1 && restaurant.city) {
    const travelLat = restaurant.lat !== null && restaurant.lat !== undefined && Number.isFinite(Number(restaurant.lat)) ? Number(restaurant.lat) : null;
    const travelLng = restaurant.lng !== null && restaurant.lng !== undefined && Number.isFinite(Number(restaurant.lng)) ? Number(restaurant.lng) : null;
    const travelPayload = {
      kind: 'travel',
      label: `Viagem ${restaurant.city}`,
      city: restaurant.city,
      country_code: restaurant.country_code || 'PY',
      starts_on: dateKey,
      ends_on: dateKey
    };
    if (travelLat !== null && travelLng !== null) {
      travelPayload.lat = travelLat;
      travelPayload.lng = travelLng;
    }
    await apiRequest(fetchFn, `${baseUrl}/api/customer/locations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(travelPayload)
    }, timeoutMs, tCtx).catch(() => {});
    await apiRequest(fetchFn, `${baseUrl}/api/customer/travel-mode`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ enabled: true })
    }, timeoutMs, tCtx).catch(() => {});
  }

  // Detalhe + Reserva
  await fetchWithTimeout(fetchFn, `${baseUrl}/detalhe.html?slug=${encodeURIComponent(slug)}`, { method: 'GET', headers: { Accept: 'text/html' } }, timeoutMs);
  await apiRequest(fetchFn, `${baseUrl}/api/public/restaurants/${encodeURIComponent(slug)}`, { method: 'GET' }, timeoutMs, tCtx);
  await fetchWithTimeout(fetchFn, `${baseUrl}/reserva.html?slug=${encodeURIComponent(slug)}`, { method: 'GET', headers: { Accept: 'text/html' } }, timeoutMs);

  const detailRes = await apiRequest(
    fetchFn,
    `${baseUrl}/api/public/restaurants/${encodeURIComponent(slug)}?context=reservation`,
    { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
    timeoutMs,
    tCtx
  );
  if (!detailRes.ok) {
    throw new Error(`Falha ao carregar detalhe de reserva para ${slug}: HTTP ${detailRes.status}`);
  }

  const adults = randomInt(2, 5);
  const availRes = await apiRequest(
    fetchFn,
    `${baseUrl}/api/public/restaurants/${encodeURIComponent(slug)}/reservation-availability?date=${encodeURIComponent(dateKey)}&time=${encodeURIComponent(reservationTime)}&adults=${adults}&children=0&babies=0&duration_min=${DEFAULT_VISIT_DURATION_MIN}`,
    { method: 'GET' },
    timeoutMs,
    tCtx
  );
  if (!availRes.ok) {
    throw new Error(`Falha ao consultar disponibilidade para ${slug}: HTTP ${availRes.status}`);
  }

  const tables = Array.isArray(availRes.data?.tables) ? availRes.data.tables : [];
  const greenTables = tables.filter(t => t.status_color === 'green' || t.available === true);
  const selectedTable = greenTables.find(t => t.fits_capacity) || greenTables[0];
  if (!selectedTable) {
    throw new Error(`Nenhuma mesa livre encontrada em ${slug} para ${dateKey} às ${reservationTime}`);
  }
  const effectiveAdults = Math.max(1, Math.min(adults, Number(selectedTable.capacity_max || adults || 4)));
  const wantsDedicatedWaiter = Boolean(availRes.data?.dedicated_waiter?.available && (bookingIndex % 2 === 1));

  const { dishes, drinks } = classifyMenuItems(detailRes.data?.menu || []);
  const allMenuProducts = [...dishes, ...drinks];

  // BI: telemetria digital (funil completo da visita + 3..5 sessões que apenas navegam)
  const digitalEvents = [
    ...buildDigitalJourneyEvents({
      restaurant,
      products: allMenuProducts,
      sessionId: digitalSessionId,
      anonymousId: digitalAnonymousId,
      userId: login.account?.user_id || account.userId || null,
      source: trafficSource,
      region: restaurant.city || 'Assunção',
      now
    }),
    ...buildBrowseOnlySessionsEvents({
      restaurant,
      products: allMenuProducts,
      count: randomInt(3, 6),
      now
    })
  ];
  await sendDigitalAnalyticsBatch(baseUrl, digitalEvents, { fetchFn, timeoutMs });

  const advancePool = dishes.length ? dishes : drinks;
  if (!advancePool.length) {
    throw new Error(`Nenhum prato/item ativo encontrado no cardápio de ${slug}`);
  }
  const advanceDish = advancePool[randomInt(0, advancePool.length)];

  const resources = [];
  const specialResources = Array.isArray(availRes.data?.special_resources) ? availRes.data.special_resources : [];
  if (specialResources.length > 0 && Number(specialResources[0].total_quantity || 0) > 0) {
    resources.push({ resource_id: specialResources[0].id, quantity: 1 });
  }

  const specialNotes = SPECIAL_NOTE_SAMPLES[(bookingIndex - 1) % SPECIAL_NOTE_SAMPLES.length];
  const fullName = `${account.firstName} ${account.lastName}`.trim();
  const resCreate = await apiRequest(
    fetchFn,
    `${baseUrl}/api/public/restaurants/${encodeURIComponent(slug)}/reservations`,
    {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customer_name: fullName,
        customer_phone: randomBrazilPhone(),
        customer_email: account.email,
        adults_count: effectiveAdults,
        children_count: 0,
        babies_count: 0,
        capacity_max_expected: effectiveAdults,
        reservation_date: dateKey,
        reservation_time: reservationTime,
        expected_duration_min: DEFAULT_VISIT_DURATION_MIN,
        table_ids: [selectedTable.id],
        dedicated_waiter_requested: wantsDedicatedWaiter,
        special_notes: specialNotes,
        resources,
        advance_dishes: [{
          product_id: advanceDish.id,
          quantity: 1,
          unit_price: Number(advanceDish.price || 0),
          notes: 'Prato antecipado via agente user-booking',
          options_summary: ''
        }],
        deposit_amount: Math.round(Number(advanceDish.price || 0) * 0.30),
        session_id: digitalSessionId,
        source: trafficSource
      })
    },
    timeoutMs,
    tCtx
  );

  if (!resCreate.ok || !resCreate.data?.reservation?.id) {
    throw new Error(`Falha ao criar reserva em ${slug}: HTTP ${resCreate.status}${resCreate.data?.error ? ` - ${resCreate.data.error}` : ''}`);
  }

  const reservation = resCreate.data.reservation;
  const assignedTable = (resCreate.data.tables && resCreate.data.tables[0]) || selectedTable;
  const tableToken = assignedTable.qr_code_token || selectedTable.qr_code_token;
  const payment = resCreate.data.payment || null;
  const advanceOrderId = resCreate.data.order_id || null;

  // Cliente puro: atribuição de garçom e abertura de turno ficam a cargo do waiter-agent.
  const waiterAssignment = { waiterId: null, waiterName: null, shiftId: null };

  // Bloco A (Convidado pré-autorizado)
  const guestName = GUEST_NAMES[randomInt(0, GUEST_NAMES.length)];
  await apiRequest(
    fetchFn,
    `${baseUrl}/api/public/reservations/${encodeURIComponent(reservation.id)}/guests`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guest_name: guestName })
    },
    timeoutMs
  ).catch(() => {});

  const inlineProbes = [];

  // Sonda inline: POST /on-the-way ANTES do pagamento do sinal (espera HTTP 402)
  if (runProbes && Number(reservation.deposit_amount || 0) > 0 && reservation.deposit_status !== 'paid') {
    const prePayResp = await apiRequest(
      fetchFn,
      `${baseUrl}/api/public/reservations/${encodeURIComponent(reservation.id)}/on-the-way`,
      { method: 'POST', headers: authHeaders },
      timeoutMs
    );
    inlineProbes.push(await recordFaultProbe(db, {
      dateKey,
      executionId,
      probeKey: 'on_the_way_before_deposit',
      restaurantSlug: slug,
      expectedOutcome: 'blocked_402',
      actualHttpStatus: prePayResp.status,
      verdict: prePayResp.status === 402 ? 'expected_blocked' : (prePayResp.ok ? 'bug_exposed' : 'unexpected_error'),
      responseExcerpt: JSON.stringify(prePayResp.data || {})
    }));
  }

  // Sinal sandbox (30%): visita #1 testa decline -> approve
  if (payment?.share_token) {
    if (bookingIndex === 1) {
      const declineResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/deposit-payments/${encodeURIComponent(payment.share_token)}/simulate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'decline', payer_name: fullName })
        },
        timeoutMs
      );
      const approveResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/deposit-payments/${encodeURIComponent(payment.share_token)}/simulate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'approve', payer_name: fullName })
        },
        timeoutMs
      );
      if (runProbes) {
        const transitionedCleanly = declineResp.data?.payment?.status === 'failed' && approveResp.data?.payment?.status === 'paid';
        inlineProbes.push(await recordFaultProbe(db, {
          dateKey,
          executionId,
          probeKey: 'deposit_decline_then_approve',
          restaurantSlug: slug,
          expectedOutcome: 'failed_then_paid',
          actualHttpStatus: approveResp.status,
          verdict: transitionedCleanly ? 'expected_blocked' : 'unexpected_error',
          responseExcerpt: JSON.stringify({
            afterDecline: declineResp.data?.payment?.status,
            afterApprove: approveResp.data?.payment?.status
          })
        }));
      }
      if (!approveResp.ok) {
        throw new Error(`Falha ao aprovar sinal após recusa em ${slug}: HTTP ${approveResp.status}`);
      }
    } else {
      const approveResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/deposit-payments/${encodeURIComponent(payment.share_token)}/simulate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'approve', payer_name: fullName })
        },
        timeoutMs
      );
      if (!approveResp.ok) {
        throw new Error(`Falha ao aprovar sinal em ${slug}: HTTP ${approveResp.status}`);
      }
    }
  }

  // "Estou a caminho" -> aciona KDS
  const otwResp = await apiRequest(
    fetchFn,
    `${baseUrl}/api/public/reservations/${encodeURIComponent(reservation.id)}/on-the-way`,
    { method: 'POST', headers: authHeaders },
    timeoutMs,
    tCtx
  );
  if (!otwResp.ok) {
    throw new Error(`Falha em on-the-way para ${slug}: HTTP ${otwResp.status}${otwResp.data?.error ? ` - ${otwResp.data.error}` : ''}`);
  }

  // Cliente puro: início de preparo e conclusão do prato antecipado ficam a cargo do kds-agent.
  const kdsStartedAtByOrder = {};

  const plannedDishes = randomInt(1, MAX_DISHES_PER_VISIT + 1);
  const plannedDrinks = randomInt(1, MAX_DRINKS_PER_VISIT + 1);
  const visitId = randomUUID();
  const nextActionAt = addMinutesIso(now, phaseIntervalMin);

  const stateObj = {
    reservationDate: dateKey,
    reservationTime,
    adults,
    guestName,
    advanceOrderId,
    advanceDishId: advanceDish.id,
    advanceDishName: advanceDish.name,
    depositAmount: Number(reservation.deposit_amount || 0),
    roundOrders: [],
    kdsStartedAtByOrder,
    dishSchedule: splitCountAcrossRounds(plannedDishes, 3),
    drinkSchedule: splitCountAcrossRounds(plannedDrinks, 3),
    waiterCallId: null,
    switchedTable: false,
    drinksFallbackUsed: false,
    checkoutSummary: null,
    paymentId: null,
    waiterId: waiterAssignment.waiterId,
    waiterName: waiterAssignment.waiterName,
    shiftId: waiterAssignment.shiftId,
    digitalSessionId,
    digitalAnonymousId,
    trafficSource,
    demoCostsUpdated,
    apiTelemetry,
    authToken: token || null,
    ...(rerunBatchTag ? { rerunBatch: rerunBatchTag } : {})
  };

    await db.prepare(`
    INSERT INTO user_booking_visits (
      id, run_date, execution_id, booking_index, booking_type, phase, status,
      user_email, user_id, restaurant_id, restaurant_slug, restaurant_name,
      reservation_id, table_id, table_code, table_token,
      planned_dishes, planned_drinks, ordered_dishes, ordered_drinks,
      state_json, next_action_at, started_at
    ) VALUES (?, ?, ?, ?, 'full_visit', 'on_the_way', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)
  `).run(
    visitId,
    dateKey,
    executionId || null,
    bookingIndex,
    account.email,
    login.account?.user_id || account.userId || null,
    restaurant.id,
    slug,
    restaurant.name || slug,
    reservation.id,
    assignedTable.id || selectedTable.id,
    assignedTable.table_code || selectedTable.table_code || null,
    tableToken,
    plannedDishes,
    plannedDrinks,
    JSON.stringify(stateObj),
    nextActionAt,
    now.toISOString()
  );

  await recordAgentTrace(db, {
    visitId,
    restaurantId: restaurant.id,
    reservationId: reservation.id,
    runDate: dateKey,
    agentName: 'user-booking',
    classification: 'OK',
    actionName: `Reserva criada (${assignedTable.table_code || selectedTable.table_code || 'Mesa'}) + Prato antecipado${wantsDedicatedWaiter ? ' + Garçom Exclusivo' : ''}`,
    routeInfo: 'POST /api/public/restaurants/:slug/reservations',
    httpStatus: resCreate.status,
    durationMs: resCreate.durationMs,
    detail: `${effectiveAdults} pessoa(s) | ${reservationTime}${wantsDedicatedWaiter ? ' | Garçom Exclusivo solicitado' : ''}`,
    occurredAt: now
  });

  // Evento/Reserva Especial simulada pelo agente (uma vez por lote, na visita #1)
  if (bookingIndex === 1) {
    try {
      const acceptsCorp = Number(restaurant.accepts_corporate_events || 0) === 1;
      const evtType = acceptsCorp ? 'corporativa' : 'especial';
      const evtParty = acceptsCorp ? randomInt(16, 26) : randomInt(10, 18);
      const evtResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/restaurants/${encodeURIComponent(slug)}/availability-inquiries`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            request_type: evtType,
            reservation_date: dateKey,
            reservation_time: '20:30',
            adults_count: evtParty,
            children_count: 0,
            babies_count: 0,
            party_size: evtParty,
            company_or_occasion: acceptsCorp ? 'Jantar Corporativo (Agente)' : 'Aniversário em Grupo (Agente)',
            preferred_contact: 'whatsapp',
            desired_area_name: assignedTable.area_name || 'Salão Principal',
            desired_table_codes: assignedTable.table_code || null,
            desired_map_x: 50,
            desired_map_y: 45,
            notes: 'Solicitação de evento gerada automaticamente pelo agente user-booking.'
          })
        },
        timeoutMs,
        tCtx
      );
      if (evtResp.ok && evtResp.data?.inquiry?.id) {
        const proto = evtResp.data.inquiry.protocol_code || evtResp.data.inquiry.id.slice(0, 8);
        await recordAgentTrace(db, {
          visitId,
          restaurantId: restaurant.id,
          reservationId: reservation.id,
          runDate: dateKey,
          agentName: 'user-booking',
          classification: 'OK',
          actionName: `Solicitação de reserva para evento enviada (${proto})`,
          routeInfo: 'POST /api/public/restaurants/:slug/availability-inquiries',
          httpStatus: evtResp.status,
          durationMs: evtResp.durationMs,
          detail: `${evtType} | ${evtParty} pessoa(s) | 20:30`,
          occurredAt: now
        });
      }
    } catch {}
  }
  for (const ip of inlineProbes) {
    await recordAgentTrace(db, {
      visitId,
      restaurantId: restaurant.id,
      reservationId: reservation.id,
      runDate: dateKey,
      agentName: 'user-booking',
      classification: ip.verdict === 'expected_blocked' ? 'PROPOSITAL' : 'ERRO_REAL',
      actionName: `Sonda inline: ${ip.probeKey}`,
      httpStatus: ip.actualHttpStatus,
      detail: `Esperado: ${ip.expectedOutcome} | Veredito: ${ip.verdict}`,
      occurredAt: now
    });
  }
  await recordAgentTrace(db, {
    visitId,
    restaurantId: restaurant.id,
    reservationId: reservation.id,
    runDate: dateKey,
    agentName: 'user-booking',
    classification: otwResp.ok ? 'OK' : 'ERRO_REAL',
    actionName: 'Cliente clicou "Estou a caminho"',
    routeInfo: 'POST /api/public/reservations/:id/on-the-way',
    httpStatus: otwResp.status,
    durationMs: otwResp.durationMs,
    occurredAt: now
  });

  const visitRow = await db.prepare('SELECT * FROM user_booking_visits WHERE id=?').get(visitId);
  return {
    visitRow,
    authToken: token,
    account,
    inlineProbes,
    summary: {
      bookingIndex,
      visitId,
      restaurantSlug: slug,
      restaurantName: restaurant.name || slug,
      userEmail: account.email,
      reservationId: reservation.id,
      tableCode: assignedTable.table_code || selectedTable.table_code,
      reservationTime,
      plannedDishes,
      plannedDrinks,
      phase: 'on_the_way'
    }
  };
}

async function launchNoShowTest({
  db,
  baseUrl,
  dateKey,
  executionId,
  bookingIndex,
  account,
  restaurant,
  rerunBatchTag = null,
  now,
  fetchFn,
  timeoutMs
}) {
  const slug = restaurant.slug;
  const login = await loginCustomerAccount(baseUrl, account, { fetchFn, timeoutMs });
  const localParts = getAsuncionDateTimeParts(now);

  const resCreate = await apiRequest(
    fetchFn,
    `${baseUrl}/api/public/restaurants/${encodeURIComponent(slug)}/reservations`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${login.token}`
      },
      body: JSON.stringify({
        customer_name: `${account.firstName} ${account.lastName}`.trim(),
        customer_phone: randomBrazilPhone(),
        customer_email: account.email,
        adults_count: 2,
        children_count: 0,
        babies_count: 0,
        expected_duration_min: DEFAULT_VISIT_DURATION_MIN,
        reservation_date: localParts.dateKey,
        reservation_time: localParts.timeStr,
        special_notes: '[NO-SHOW-TEST] Teste automático de não comparecimento',
        advance_dishes: []
      })
    },
    timeoutMs
  );

  if (!resCreate.ok || !resCreate.data?.reservation?.id) {
    throw new Error(`Falha ao criar reserva de no-show em ${slug}: HTTP ${resCreate.status}`);
  }

  const reservation = resCreate.data.reservation;
  const assignedTable = (resCreate.data.tables && resCreate.data.tables[0]) || {};
  const visitId = randomUUID();
  const nextActionAt = addMinutesIso(now, DEFAULT_NO_SHOW_CHECK_DELAY_MIN);
  const stateObj = {
    reservationDate: localParts.dateKey,
    reservationTime: localParts.timeStr,
    authToken: login.token || null,
    ...(rerunBatchTag ? { rerunBatch: rerunBatchTag } : {})
  };

  await db.prepare(`
    INSERT INTO user_booking_visits (
      id, run_date, execution_id, booking_index, booking_type, phase, status,
      user_email, user_id, restaurant_id, restaurant_slug, restaurant_name,
      reservation_id, table_id, table_code, table_token,
      planned_dishes, planned_drinks, ordered_dishes, ordered_drinks,
      state_json, next_action_at, started_at
    ) VALUES (?, ?, ?, ?, 'no_show_test', 'no_show_waiting', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?, ?)
  `).run(
    visitId,
    dateKey,
    executionId || null,
    bookingIndex,
    account.email,
    login.account?.user_id || account.userId || null,
    restaurant.id,
    slug,
    restaurant.name || slug,
    reservation.id,
    assignedTable.id || null,
    assignedTable.table_code || null,
    assignedTable.qr_code_token || null,
    JSON.stringify(stateObj),
    nextActionAt,
    now.toISOString()
  );

  await recordAgentTrace(db, {
    visitId,
    restaurantId: restaurant.id,
    reservationId: reservation.id,
    runDate: dateKey,
    agentName: 'user-booking',
    classification: 'PROPOSITAL',
    actionName: 'Reserva criada sem comparecimento (Teste No-Show)',
    routeInfo: 'POST /api/public/restaurants/:slug/reservations',
    httpStatus: resCreate.status,
    detail: 'Sem sinal, sem "Estou a caminho" e sem check-in para validar liberação automática da mesa.',
    occurredAt: now
  });

  return {
    visitId,
    bookingType: 'no_show_test',
    restaurantSlug: slug,
    reservationId: reservation.id,
    tableCode: assignedTable.table_code || null,
    reservationTime: localParts.timeStr,
    phase: 'no_show_waiting',
    nextActionAt
  };
}

async function advanceNoShowVisit(db, visit, {
  baseUrl, now, dateKey, executionId, phaseIntervalMin, fetchFn, timeoutMs,
  generateReports = true, reportsDir, writeLocalPdf = true
}) {
  const st = JSON.parse(visit.state_json || '{}');
  // Dispara sweep de no-show no servidor via consulta de disponibilidade
  await apiRequest(
    fetchFn,
    `${baseUrl}/api/public/restaurants/${encodeURIComponent(visit.restaurant_slug)}/reservation-availability?date=${encodeURIComponent(st.reservationDate || dateKey)}&time=${encodeURIComponent(st.reservationTime || '20:00')}&adults=2`,
    { method: 'GET' },
    timeoutMs
  ).catch(() => {});

  const checkHeaders = st.authToken ? { Authorization: `Bearer ${st.authToken}` } : {};
  const checkResp = await apiRequest(
    fetchFn,
    `${baseUrl}/api/public/reservations/${encodeURIComponent(visit.reservation_id)}`,
    { method: 'GET', headers: checkHeaders },
    timeoutMs
  );
  const resStatus = checkResp.data?.reservation?.status || null;
  const elapsedMin = Math.round((now.getTime() - Date.parse(visit.started_at)) / 60000);

  if (resStatus === 'no_show') {
    await db.prepare(`
      UPDATE user_booking_visits
      SET phase='no_show_verified', status='completed', completed_at=?, next_action_at=NULL, updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(now.toISOString(), visit.id);

    const probe = await recordFaultProbe(db, {
      dateKey,
      executionId,
      probeKey: 'no_show_auto_release',
      restaurantSlug: visit.restaurant_slug,
      expectedOutcome: 'reservation_marked_no_show',
      actualHttpStatus: checkResp.status,
      verdict: 'expected_blocked',
      createdReservationId: visit.reservation_id,
      responseExcerpt: JSON.stringify({ status: resStatus, elapsedMin })
    });

    await recordAgentTrace(db, {
      visitId: visit.id,
      restaurantId: visit.restaurant_id,
      reservationId: visit.reservation_id,
      runDate: dateKey,
      agentName: 'user-booking',
      classification: 'PROPOSITAL',
      actionName: 'No-Show verificado e mesa liberada automaticamente',
      routeInfo: 'GET /api/public/reservations/:id',
      httpStatus: checkResp.status,
      detail: `Status: ${resStatus} após ${elapsedMin} min`,
      occurredAt: now
    });

    const report = generateReports
      ? await safeGenerateVisitReport(db, { visitId: visit.id, visit, probes: [probe], dateKey, now, reportsDir, writeLocalPdf })
      : null;

    return { visitId: visit.id, bookingType: 'no_show_test', phase: 'no_show_verified', reservationStatus: resStatus, elapsedMin, probe, report };
  }

  if (elapsedMin >= DEFAULT_NO_SHOW_MAX_WAIT_MIN) {
    await db.prepare(`
      UPDATE user_booking_visits
      SET phase='no_show_failed', status='failed', completed_at=?, next_action_at=NULL,
          error_message=?, updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(now.toISOString(), `Reserva permaneceu com status "${resStatus}" após ${elapsedMin} min`, visit.id);

    const probe = await recordFaultProbe(db, {
      dateKey,
      executionId,
      probeKey: 'no_show_auto_release',
      restaurantSlug: visit.restaurant_slug,
      expectedOutcome: 'reservation_marked_no_show',
      actualHttpStatus: checkResp.status,
      verdict: 'bug_exposed',
      createdReservationId: visit.reservation_id,
      responseExcerpt: JSON.stringify({ status: resStatus, elapsedMin })
    });

    await recordAgentTrace(db, {
      visitId: visit.id,
      restaurantId: visit.restaurant_id,
      reservationId: visit.reservation_id,
      runDate: dateKey,
      agentName: 'user-booking',
      classification: 'ERRO_REAL',
      actionName: 'Falha no No-Show: reserva não foi liberada no prazo',
      routeInfo: 'GET /api/public/reservations/:id',
      httpStatus: checkResp.status,
      detail: `Status permaneceu "${resStatus}" após ${elapsedMin} min`,
      occurredAt: now
    });

    const report = generateReports
      ? await safeGenerateVisitReport(db, { visitId: visit.id, visit, probes: [probe], dateKey, now, reportsDir, writeLocalPdf })
      : null;

    return { visitId: visit.id, bookingType: 'no_show_test', phase: 'no_show_failed', reservationStatus: resStatus, elapsedMin, probe, report };
  }

  const nextActionAt = addMinutesIso(now, phaseIntervalMin);
  await db.prepare(`
    UPDATE user_booking_visits SET next_action_at=?, updated_at=CURRENT_TIMESTAMP WHERE id=?
  `).run(nextActionAt, visit.id);

  return { visitId: visit.id, bookingType: 'no_show_test', phase: 'no_show_waiting', reservationStatus: resStatus, elapsedMin, nextActionAt };
}

async function advanceFullVisit(db, visit, {
  baseUrl, now, dateKey, executionId, phaseIntervalMin, runProbes, fetchFn, timeoutMs,
  generateReports = true, reportsDir, writeLocalPdf = true
}) {
  const st = JSON.parse(visit.state_json || '{}');
  if (!st.apiTelemetry) st.apiTelemetry = createApiTelemetry();
  const tCtx = { telemetry: st.apiTelemetry, phase: visit.phase };
  const nextActionAt = addMinutesIso(now, phaseIntervalMin);
  const probes = [];
  let tableToken = visit.table_token;
  let tableId = visit.table_id;
  let tableCode = visit.table_code;
  let orderedDishes = Number(visit.ordered_dishes || 0);
  let orderedDrinks = Number(visit.ordered_drinks || 0);

  if (visit.phase === 'on_the_way') {
    const checkIn = await apiRequest(
      fetchFn,
      `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/check-in`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reservation_id: visit.reservation_id })
      },
      timeoutMs,
      tCtx
    );
    if (!checkIn.ok) throw new Error(`Falha no check-in de ${visit.restaurant_slug}: HTTP ${checkIn.status}`);
    await recordAgentTrace(db, {
      visitId: visit.id,
      restaurantId: visit.restaurant_id,
      reservationId: visit.reservation_id,
      runDate: dateKey,
      agentName: 'user-booking',
      classification: 'OK',
      actionName: 'Cliente fez check-in na mesa',
      routeInfo: 'POST /api/public/tables/:token/check-in',
      httpStatus: checkIn.status,
      durationMs: checkIn.durationMs,
      occurredAt: now
    });

    const menuResp = await apiRequest(fetchFn, `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/menu`, { method: 'GET' }, timeoutMs, tCtx);
    const { dishes, drinks } = classifyMenuItems(menuResp.data?.menu || []);
    const dishPool = dishes.length ? dishes : drinks;
    const drinkPool = drinks.length ? drinks : dishes;
    if (!drinks.length) st.drinksFallbackUsed = true;

    const r1Dishes = Number(st.dishSchedule?.[0] || 0);
    const r1Drinks = Number(st.drinkSchedule?.[0] || 0);
    const orderItems = [
      ...buildOrderItemsFromPool(dishPool, r1Dishes, 'Rodada 1 — Prato'),
      ...buildOrderItemsFromPool(drinkPool, r1Drinks, 'Rodada 1 — Bebida')
    ];

    if (orderItems.length > 0) {
      await sendDigitalAnalyticsBatch(
        baseUrl,
        orderItems.flatMap((it, idx) => ([
          {
            event_type: 'product_viewed',
            restaurant_id: visit.restaurant_id,
            restaurant_slug: visit.restaurant_slug,
            user_id: visit.user_id || null,
            anonymous_id: st.digitalAnonymousId || visit.id,
            session_id: st.digitalSessionId || visit.id,
            product_id: it.product_id,
            source: st.trafficSource || 'direct',
            occurred_at: new Date(now.getTime() + idx * 1000).toISOString(),
            idempotency_key: `ub-r1:${visit.id}:pv:${it.product_id}`
          },
          {
            event_type: 'product_added_to_cart',
            restaurant_id: visit.restaurant_id,
            restaurant_slug: visit.restaurant_slug,
            user_id: visit.user_id || null,
            anonymous_id: st.digitalAnonymousId || visit.id,
            session_id: st.digitalSessionId || visit.id,
            product_id: it.product_id,
            source: st.trafficSource || 'direct',
            occurred_at: new Date(now.getTime() + idx * 1000 + 500).toISOString(),
            idempotency_key: `ub-r1:${visit.id}:atc:${it.product_id}`
          }
        ])),
        { fetchFn, timeoutMs }
      );
      const ordResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/orders`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin: 'tablet', items: orderItems })
        },
        timeoutMs,
        tCtx
      );
      if (!ordResp.ok) throw new Error(`Falha no pedido da rodada 1 em ${visit.restaurant_slug}: HTTP ${ordResp.status}`);
      const r1OrderId = ordResp.data?.order_id || null;
      st.roundOrders.push({ round: 1, orderId: r1OrderId, dishes: r1Dishes, drinks: r1Drinks });
      orderedDishes += r1Dishes;
      orderedDrinks += r1Drinks;
      await recordAgentTrace(db, {
        visitId: visit.id,
        restaurantId: visit.restaurant_id,
        reservationId: visit.reservation_id,
        runDate: dateKey,
        agentName: 'user-booking',
        classification: 'OK',
        actionName: `Pedido Rodada 1 enviado (${r1Dishes} prato(s), ${r1Drinks} bebida(s))`,
        routeInfo: 'POST /api/public/tables/:token/orders',
        httpStatus: ordResp.status,
        durationMs: ordResp.durationMs,
        occurredAt: now
      });
    }

    st.dishPoolCache = dishPool.slice(0, 15);
    st.drinkPoolCache = drinkPool.slice(0, 15);

    await db.prepare(`
      UPDATE user_booking_visits
      SET phase='checked_in_round_1', ordered_dishes=?, ordered_drinks=?, state_json=?, next_action_at=?, updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(orderedDishes, orderedDrinks, JSON.stringify(st), nextActionAt, visit.id);

    return { visitId: visit.id, bookingIndex: visit.booking_index, phase: 'checked_in_round_1', orderedDishes, orderedDrinks, nextActionAt };
  }

  if (visit.phase === 'checked_in_round_1') {
    // Cliente puro: KDS é conduzido pelo kds-agent e entregas pelo waiter-agent.

    // Bloco A (Troca de mesa na visita #2)
    if (Number(visit.booking_index) === 2) {
      const statusResp = await apiRequest(fetchFn, `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/status`, { method: 'GET' }, timeoutMs);
      const freeTables = Array.isArray(statusResp.data?.free_tables_for_switch) ? statusResp.data.free_tables_for_switch : [];
      if (freeTables.length > 0) {
        const target = freeTables[0];
        const swResp = await apiRequest(
          fetchFn,
          `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/switch`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target_table_id: target.id })
          },
          timeoutMs
        );
        if (swResp.ok && swResp.data?.new_qr_code_token) {
          tableToken = swResp.data.new_qr_code_token;
          tableId = target.id;
          tableCode = swResp.data.new_table_code || target.table_code || tableCode;
          st.switchedTable = true;
          await recordAgentTrace(db, {
            visitId: visit.id,
            restaurantId: visit.restaurant_id,
            reservationId: visit.reservation_id,
            runDate: dateKey,
            agentName: 'user-booking',
            classification: 'OK',
            actionName: `Troca de mesa realizada (-> ${tableCode})`,
            routeInfo: 'POST /api/public/tables/:token/switch',
            httpStatus: swResp.status,
            occurredAt: now
          });
        }
      }
    }

    const r2Dishes = Number(st.dishSchedule?.[1] || 0);
    const r2Drinks = Number(st.drinkSchedule?.[1] || 0);
    const orderItems = [
      ...buildOrderItemsFromPool(st.dishPoolCache || [], r2Dishes, 'Rodada 2 — Prato'),
      ...buildOrderItemsFromPool(st.drinkPoolCache || [], r2Drinks, 'Rodada 2 — Bebida')
    ];

    if (orderItems.length > 0) {
      await sendDigitalAnalyticsBatch(
        baseUrl,
        orderItems.flatMap((it, idx) => ([
          {
            event_type: 'product_viewed',
            restaurant_id: visit.restaurant_id,
            restaurant_slug: visit.restaurant_slug,
            user_id: visit.user_id || null,
            anonymous_id: st.digitalAnonymousId || visit.id,
            session_id: st.digitalSessionId || visit.id,
            product_id: it.product_id,
            source: st.trafficSource || 'direct',
            occurred_at: new Date(now.getTime() + idx * 1000).toISOString(),
            idempotency_key: `ub-r2:${visit.id}:pv:${it.product_id}`
          },
          {
            event_type: 'product_added_to_cart',
            restaurant_id: visit.restaurant_id,
            restaurant_slug: visit.restaurant_slug,
            user_id: visit.user_id || null,
            anonymous_id: st.digitalAnonymousId || visit.id,
            session_id: st.digitalSessionId || visit.id,
            product_id: it.product_id,
            source: st.trafficSource || 'direct',
            occurred_at: new Date(now.getTime() + idx * 1000 + 500).toISOString(),
            idempotency_key: `ub-r2:${visit.id}:atc:${it.product_id}`
          }
        ])),
        { fetchFn, timeoutMs }
      );
      const ordResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/orders`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin: 'tablet', items: orderItems })
        },
        timeoutMs,
        tCtx
      );
      if (!ordResp.ok) throw new Error(`Falha no pedido da rodada 2 em ${visit.restaurant_slug}: HTTP ${ordResp.status}`);
      const r2OrderId = ordResp.data?.order_id || null;
      st.roundOrders.push({ round: 2, orderId: r2OrderId, dishes: r2Dishes, drinks: r2Drinks });
      orderedDishes += r2Dishes;
      orderedDrinks += r2Drinks;
      await recordAgentTrace(db, {
        visitId: visit.id,
        restaurantId: visit.restaurant_id,
        reservationId: visit.reservation_id,
        runDate: dateKey,
        agentName: 'user-booking',
        classification: 'OK',
        actionName: `Pedido Rodada 2 enviado (${r2Dishes} prato(s), ${r2Drinks} bebida(s))`,
        routeInfo: 'POST /api/public/tables/:token/orders',
        httpStatus: ordResp.status,
        durationMs: ordResp.durationMs,
        occurredAt: now
      });
    }

    // Chamar garçom
    const callResp = await apiRequest(
      fetchFn,
      `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/orders`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'call_waiter' })
      },
      timeoutMs,
      tCtx
    );
    st.waiterCallId = callResp.data?.call_id || null;
    await recordAgentTrace(db, {
      visitId: visit.id,
      restaurantId: visit.restaurant_id,
      reservationId: visit.reservation_id,
      runDate: dateKey,
      agentName: 'user-booking',
      classification: callResp.ok ? 'OK' : 'ERRO_REAL',
      actionName: 'Cliente chamou o garçom na mesa',
      routeInfo: 'POST /api/public/tables/:token/orders (call_waiter)',
      httpStatus: callResp.status,
      durationMs: callResp.durationMs,
      occurredAt: now
    });

    await db.prepare(`
      UPDATE user_booking_visits
      SET phase='round_2_service', table_id=?, table_code=?, table_token=?, ordered_dishes=?, ordered_drinks=?,
          state_json=?, next_action_at=?, updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(tableId, tableCode, tableToken, orderedDishes, orderedDrinks, JSON.stringify(st), nextActionAt, visit.id);

    return {
      visitId: visit.id, bookingIndex: visit.booking_index, phase: 'round_2_service',
      switchedTable: Boolean(st.switchedTable), waiterCallId: st.waiterCallId,
      orderedDishes, orderedDrinks, nextActionAt
    };
  }

  if (visit.phase === 'round_2_service') {
    // Cliente puro: atendimento do chamado e entrega de pedidos ficam a cargo do waiter-agent/kds-agent.

    const r3Dishes = Number(st.dishSchedule?.[2] || 0);
    const r3Drinks = Number(st.drinkSchedule?.[2] || 0);
    const orderItems = [
      ...buildOrderItemsFromPool(st.dishPoolCache || [], r3Dishes, 'Rodada 3 — Prato'),
      ...buildOrderItemsFromPool(st.drinkPoolCache || [], r3Drinks, 'Rodada 3 — Bebida')
    ];

    if (orderItems.length > 0) {
      await sendDigitalAnalyticsBatch(
        baseUrl,
        orderItems.flatMap((it, idx) => ([
          {
            event_type: 'product_viewed',
            restaurant_id: visit.restaurant_id,
            restaurant_slug: visit.restaurant_slug,
            user_id: visit.user_id || null,
            anonymous_id: st.digitalAnonymousId || visit.id,
            session_id: st.digitalSessionId || visit.id,
            product_id: it.product_id,
            source: st.trafficSource || 'direct',
            occurred_at: new Date(now.getTime() + idx * 1000).toISOString(),
            idempotency_key: `ub-r3:${visit.id}:pv:${it.product_id}`
          },
          {
            event_type: 'product_added_to_cart',
            restaurant_id: visit.restaurant_id,
            restaurant_slug: visit.restaurant_slug,
            user_id: visit.user_id || null,
            anonymous_id: st.digitalAnonymousId || visit.id,
            session_id: st.digitalSessionId || visit.id,
            product_id: it.product_id,
            source: st.trafficSource || 'direct',
            occurred_at: new Date(now.getTime() + idx * 1000 + 500).toISOString(),
            idempotency_key: `ub-r3:${visit.id}:atc:${it.product_id}`
          }
        ])),
        { fetchFn, timeoutMs }
      );
      const ordResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/orders`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin: 'tablet', items: orderItems })
        },
        timeoutMs,
        tCtx
      );
      if (!ordResp.ok) throw new Error(`Falha no pedido da rodada 3 em ${visit.restaurant_slug}: HTTP ${ordResp.status}`);
      const r3OrderId = ordResp.data?.order_id || null;
      st.roundOrders.push({ round: 3, orderId: r3OrderId, dishes: r3Dishes, drinks: r3Drinks });
      orderedDishes += r3Dishes;
      orderedDrinks += r3Drinks;
      await recordAgentTrace(db, {
        visitId: visit.id,
        restaurantId: visit.restaurant_id,
        reservationId: visit.reservation_id,
        runDate: dateKey,
        agentName: 'user-booking',
        classification: 'OK',
        actionName: `Pedido Rodada 3 enviado (${r3Dishes} prato(s), ${r3Drinks} bebida(s))`,
        routeInfo: 'POST /api/public/tables/:token/orders',
        httpStatus: ordResp.status,
        durationMs: ordResp.durationMs,
        occurredAt: now
      });
    }

    await db.prepare(`
      UPDATE user_booking_visits
      SET phase='round_3_service', ordered_dishes=?, ordered_drinks=?, state_json=?, next_action_at=?, updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(orderedDishes, orderedDrinks, JSON.stringify(st), nextActionAt, visit.id);

    return { visitId: visit.id, bookingIndex: visit.booking_index, phase: 'round_3_service', orderedDishes, orderedDrinks, nextActionAt };
  }

  if (visit.phase === 'round_3_service') {
    await db.prepare(`
      UPDATE user_booking_visits SET phase='dining_pause', state_json=?, next_action_at=?, updated_at=CURRENT_TIMESTAMP WHERE id=?
    `).run(JSON.stringify(st), nextActionAt, visit.id);

    return { visitId: visit.id, bookingIndex: visit.booking_index, phase: 'dining_pause', nextActionAt };
  }

  if (visit.phase === 'dining_pause') {
    await apiRequest(
      fetchFn,
      `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/orders`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'request_bill' })
      },
      timeoutMs,
      tCtx
    );

    const sumResp = await apiRequest(
      fetchFn,
      `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/checkout-summary`,
      { method: 'GET' },
      timeoutMs,
      tCtx
    );
    st.checkoutSummary = {
      total_amount: Number(sumResp.data?.total_amount || 0),
      deposit_paid_amount: Number(sumResp.data?.deposit_paid_amount || 0),
      net_total_amount: Number(sumResp.data?.net_total_amount ?? sumResp.data?.total_amount ?? 0),
      currency_code: sumResp.data?.currency_code || 'PYG',
      items_count: Array.isArray(sumResp.data?.items) ? sumResp.data.items.length : 0
    };

    await db.prepare(`
      UPDATE user_booking_visits SET phase='bill_requested', state_json=?, next_action_at=?, updated_at=CURRENT_TIMESTAMP WHERE id=?
    `).run(JSON.stringify(st), nextActionAt, visit.id);

    return { visitId: visit.id, bookingIndex: visit.booking_index, phase: 'bill_requested', checkoutSummary: st.checkoutSummary, nextActionAt };
  }

  if (visit.phase === 'bill_requested') {
    const waitCycles = Number(st.checkoutWaitCycles || 0);
    if (waitCycles < 2) {
      const statusCheck = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/status`,
        { method: 'GET' },
        timeoutMs
      ).catch(() => null);
      const tableOrders = statusCheck?.ok && Array.isArray(statusCheck.data?.orders) ? statusCheck.data.orders : [];
      const hasUndelivered = tableOrders.some(o => ['pending', 'preparing', 'ready'].includes(String(o?.status || '')));
      if (hasUndelivered) {
        st.checkoutWaitCycles = waitCycles + 1;
        await db.prepare(`
          UPDATE user_booking_visits
          SET state_json=?, next_action_at=?, updated_at=CURRENT_TIMESTAMP
          WHERE id=?
        `).run(JSON.stringify(st), nextActionAt, visit.id);
        await recordAgentTrace(db, {
          visitId: visit.id,
          restaurantId: visit.restaurant_id,
          reservationId: visit.reservation_id,
          runDate: dateKey,
          agentName: 'user-booking',
          classification: 'OK',
          actionName: `Aguardando entrega de pedido(s) antes do pagamento (ciclo ${st.checkoutWaitCycles}/2)`,
          routeInfo: 'GET /api/public/tables/:token/status',
          httpStatus: statusCheck?.status || 200,
          occurredAt: now
        });
        return { visitId: visit.id, bookingIndex: visit.booking_index, phase: 'bill_requested', waitingForDelivery: true, checkoutWaitCycles: st.checkoutWaitCycles, nextActionAt };
      }
    }

    if (waitCycles > 0) {
      const refreshedSum = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/checkout-summary`,
        { method: 'GET' },
        timeoutMs,
        tCtx
      ).catch(() => null);
      if (refreshedSum?.ok && refreshedSum.data) {
        st.checkoutSummary = {
          total_amount: Number(refreshedSum.data.total_amount || 0),
          deposit_paid_amount: Number(refreshedSum.data.deposit_paid_amount || 0),
          net_total_amount: Number(refreshedSum.data.net_total_amount ?? refreshedSum.data.total_amount ?? 0),
          currency_code: refreshedSum.data.currency_code || 'PYG',
          items_count: Array.isArray(refreshedSum.data.items) ? refreshedSum.data.items.length : 0
        };
      }
    }

    let totalAmount = Number(st.checkoutSummary?.total_amount || 0);
    let netAmount = Math.max(0, Number(st.checkoutSummary?.net_total_amount ?? totalAmount));
    const tipAmount = Math.round(totalAmount * 0.10);

    // Fase 3: pagamento parcial real (~30% em PIX + 10% gorjeta separada) + sondas propositais (visita #1)
    if (!st.authToken && visit.user_email) {
      try {
        const relogin = await loginCustomerAccount(
          baseUrl,
          { email: visit.user_email, password: DEFAULT_BOOKING_USER_PASSWORD },
          { fetchFn, timeoutMs }
        );
        if (relogin?.token) st.authToken = relogin.token;
      } catch {}
    }
    const authHeadersP3 = {
      'Content-Type': 'application/json',
      ...(st.authToken ? { Authorization: `Bearer ${st.authToken}` } : {})
    };
    if (Number(visit.booking_index) === 1 && netAmount >= 20) {
      try {
        // Sonda 1: valor inválido (0) -> 400
        if (runProbes) {
          const pInvalid = await apiRequest(
            fetchFn,
            `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/partial-payments`,
            { method: 'POST', headers: authHeadersP3, body: JSON.stringify({ mode: 'custom_amount', amount: 0, method: 'pix_qr' }) },
            timeoutMs
          );
          if (pInvalid.status !== 404) {
            probes.push(await recordFaultProbe(db, {
              dateKey, executionId, probeKey: 'partial_payment_invalid_amount', restaurantSlug: visit.restaurant_slug,
              expectedOutcome: 'blocked_400', actualHttpStatus: pInvalid.status,
              verdict: pInvalid.status === 400 ? 'expected_blocked' : (pInvalid.ok ? 'bug_exposed' : 'unexpected_error'),
              responseExcerpt: JSON.stringify(pInvalid.data || {})
            }));

            // Sonda 2: valor acima do saldo -> 400
            const pExceed = await apiRequest(
              fetchFn,
              `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/partial-payments`,
              { method: 'POST', headers: authHeadersP3, body: JSON.stringify({ mode: 'custom_amount', amount: netAmount + 500, method: 'pix_qr' }) },
              timeoutMs
            );
            probes.push(await recordFaultProbe(db, {
              dateKey, executionId, probeKey: 'partial_payment_exceeds_balance', restaurantSlug: visit.restaurant_slug,
              expectedOutcome: 'blocked_400', actualHttpStatus: pExceed.status,
              verdict: pExceed.status === 400 ? 'expected_blocked' : (pExceed.ok ? 'bug_exposed' : 'unexpected_error'),
              responseExcerpt: JSON.stringify(pExceed.data || {})
            }));

            // Sonda 3: cartão na maquininha pending_waiter não abate saldo nem permite auto-confirmação sem equipe
            const cardAmt = Math.max(1, Math.round(netAmount * 0.10));
            const pCard = await apiRequest(
              fetchFn,
              `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/partial-payments`,
              { method: 'POST', headers: authHeadersP3, body: JSON.stringify({ mode: 'custom_amount', amount: cardAmt, method: 'card_machine', payer_name: 'Sonda Cartão' }) },
              timeoutMs
            );
            if (pCard.status === 201 && pCard.data?.partial_payment?.id) {
              const probeCardId = pCard.data.partial_payment.id;
              const sumCheck = await apiRequest(
                fetchFn,
                `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/checkout-summary`,
                { method: 'GET' },
                timeoutMs
              );
              const unauthConfirm = await apiRequest(
                fetchFn,
                `${baseUrl}/api/restaurants/${encodeURIComponent(visit.restaurant_id)}/operational/partial-payments/${encodeURIComponent(probeCardId)}/confirm`,
                { method: 'POST' },
                timeoutMs
              );
              const bypassed = Number(sumCheck.data?.net_total_amount ?? netAmount) < (netAmount - 0.01) || unauthConfirm.ok;
              probes.push(await recordFaultProbe(db, {
                dateKey, executionId, probeKey: 'partial_payment_unconfirmed_card_bypass', restaurantSlug: visit.restaurant_slug,
                expectedOutcome: 'pending_not_deducted_and_401', actualHttpStatus: unauthConfirm.status,
                verdict: bypassed ? 'bug_exposed' : 'expected_blocked',
                responseExcerpt: JSON.stringify({ netAfterPending: sumCheck.data?.net_total_amount, unauthConfirmStatus: unauthConfirm.status })
              }));

              // Sonda 4: tentar transferir reserva com cartão pending_waiter -> 409
              const trPending = await apiRequest(
                fetchFn,
                `${baseUrl}/api/public/reservations/${encodeURIComponent(visit.reservation_id)}/transfer`,
                { method: 'POST', headers: authHeadersP3, body: JSON.stringify({ deposit_handling: 'keep_on_table', group_assumes_all: true }) },
                timeoutMs
              );
              probes.push(await recordFaultProbe(db, {
                dateKey, executionId, probeKey: 'transfer_with_pending_card_payment', restaurantSlug: visit.restaurant_slug,
                expectedOutcome: 'blocked_409', actualHttpStatus: trPending.status,
                verdict: trPending.status === 409 ? 'expected_blocked' : (trPending.ok ? 'bug_exposed' : 'unexpected_error'),
                responseExcerpt: JSON.stringify(trPending.data || {})
              }));

              // Cancela o registro de sonda para não sujar o fechamento real
              if (await tableExists(db, 'table_partial_payments')) {
                await db.prepare("UPDATE table_partial_payments SET status='cancelled' WHERE id=?").run(probeCardId).catch(() => {});
              }
            }

            // Sonda 5: transferência sem login no aceite -> 401
            const trLink = await apiRequest(
              fetchFn,
              `${baseUrl}/api/public/reservations/${encodeURIComponent(visit.reservation_id)}/transfer`,
              { method: 'POST', headers: authHeadersP3, body: JSON.stringify({ deposit_handling: 'keep_on_table', group_assumes_all: true }) },
              timeoutMs
            );
            if (trLink.status === 201 && trLink.data?.share_token) {
              const trTok = trLink.data.share_token;
              const trUnauth = await apiRequest(
                fetchFn,
                `${baseUrl}/api/public/reservation-transfers/${encodeURIComponent(trTok)}/accept`,
                { method: 'POST' },
                timeoutMs
              );
              probes.push(await recordFaultProbe(db, {
                dateKey, executionId, probeKey: 'transfer_unauthenticated_accept', restaurantSlug: visit.restaurant_slug,
                expectedOutcome: 'blocked_401', actualHttpStatus: trUnauth.status,
                verdict: trUnauth.status === 401 ? 'expected_blocked' : (trUnauth.ok ? 'bug_exposed' : 'unexpected_error'),
                responseExcerpt: JSON.stringify(trUnauth.data || {})
              }));

              // Sonda 6: conflito de reserva para o mesmo usuário -> 409
              const overlapResp = await apiRequest(
                fetchFn,
                `${baseUrl}/api/public/restaurants/${encodeURIComponent(visit.restaurant_slug)}/reservations`,
                {
                  method: 'POST',
                  headers: authHeadersP3,
                  body: JSON.stringify({
                    customer_name: st.customerName || 'Cliente Sonda',
                    customer_phone: st.customerPhone || '+595981000000',
                    customer_email: visit.user_email,
                    adults_count: 2,
                    reservation_date: st.reservationDate || dateKey,
                    reservation_time: st.reservationTime || '20:00'
                  })
                },
                timeoutMs
              );
              probes.push(await recordFaultProbe(db, {
                dateKey, executionId, probeKey: 'overlapping_customer_reservation', restaurantSlug: visit.restaurant_slug,
                expectedOutcome: 'blocked_409', actualHttpStatus: overlapResp.status,
                verdict: overlapResp.status === 409 ? 'expected_blocked' : (overlapResp.ok ? 'bug_exposed' : 'unexpected_error'),
                responseExcerpt: JSON.stringify(overlapResp.data || {})
              }));

              // Cancela o link temporário de sonda antes do checkout final
              if (await tableExists(db, 'reservation_ownership_transfers')) {
                await db.prepare("UPDATE reservation_ownership_transfers SET status='cancelled' WHERE share_token=?").run(trTok).catch(() => {});
              }
            }
          }
        }

        // Pagamento parcial real (~30% via PIX + 10% gorjeta separada)
        const partialAmt = Math.max(1, Math.round(netAmount * 0.30));
        const partialTip = Math.round(partialAmt * 0.10);
        const ppReal = await apiRequest(
          fetchFn,
          `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/partial-payments`,
          {
            method: 'POST',
            headers: authHeadersP3,
            body: JSON.stringify({
              mode: 'custom_amount',
              amount: partialAmt,
              tip_amount: partialTip,
              method: 'pix_qr',
              payer_name: 'Acompanhante (saída antecipada)'
            })
          },
          timeoutMs
        );
        if (ppReal.status === 201 && ppReal.data?.balance_after !== undefined) {
          netAmount = Math.max(0, Number(ppReal.data.balance_after));
          st.partialPaymentDone = { amount: partialAmt, tip_amount: partialTip, payment_id: ppReal.data?.partial_payment?.id || null };
          await recordAgentTrace(db, {
            visitId: visit.id,
            restaurantId: visit.restaurant_id,
            reservationId: visit.reservation_id,
            runDate: dateKey,
            agentName: 'user-booking',
            classification: 'OK',
            actionName: `Pagamento parcial PIX realizado (${partialAmt} + gorjeta ${partialTip})`,
            routeInfo: 'POST /api/public/tables/:token/partial-payments',
            httpStatus: ppReal.status,
            durationMs: ppReal.durationMs,
            occurredAt: now
          });
        }
      } catch {}
    }

    const isSplit = Number(visit.booking_index) === 1;
    const payersCount = isSplit ? 2 : 1;
    const payments = isSplit
      ? [
          {
            payer_index: 1,
            method: 'pix_qr',
            method_name: 'PIX / QR Pago',
            amount: Math.floor(netAmount / 2),
            timestamp: now.toISOString()
          },
          {
            payer_index: 2,
            method: 'credit_card',
            method_name: 'Cartão de Crédito',
            amount: netAmount - Math.floor(netAmount / 2),
            timestamp: now.toISOString()
          }
        ]
      : [
          {
            payer_index: 1,
            method: Number(visit.booking_index) === 2 ? 'credit_card' : 'pix_qr',
            method_name: Number(visit.booking_index) === 2 ? 'Cartão de Crédito' : 'PIX / QR Pago',
            amount: netAmount,
            timestamp: now.toISOString()
          }
        ];

    const payResp = await apiRequest(
      fetchFn,
      `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/checkout-complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          total_amount: totalAmount,
          payers_count: payersCount,
          split_type: 'equal',
          tip_amount: tipAmount,
          payments
        })
      },
      timeoutMs,
      tCtx
    );
    if (!payResp.ok) {
      throw new Error(`Falha ao concluir pagamento no tablet em ${visit.restaurant_slug}: HTTP ${payResp.status}`);
    }
    st.paymentId = payResp.data?.payment_id || null;
    await recordAgentTrace(db, {
      visitId: visit.id,
      restaurantId: visit.restaurant_id,
      reservationId: visit.reservation_id,
      runDate: dateKey,
      agentName: 'user-booking',
      classification: 'OK',
      actionName: `Pagamento concluído (${payersCount} pagador(es), gorjeta ${tipAmount})`,
      routeInfo: 'POST /api/public/tables/:token/checkout-complete',
      httpStatus: payResp.status,
      durationMs: payResp.durationMs,
      occurredAt: now
    });

    // Cliente puro: limpeza de mesa e fechamento de turno ficam a cargo do waiter-agent.
    const postOps = { cleaningRecorded: false, shiftWorkedMinutes: null };

    // Avaliações aleatórias variadas (0–5) e compartilhamento (FIFO-10 + Índice de Atividade)
    const authHeadersRating = {
      'Content-Type': 'application/json',
      ...(st.authToken ? { Authorization: `Bearer ${st.authToken}` } : {})
    };
    const ratingResId = payResp.data?.reservation_id || visit.reservation_id;
    const ratingSessId = payResp.data?.table_session_id || null;
    try {
      const qs = new URLSearchParams();
      if (ratingResId) qs.set('reservation_id', ratingResId);
      if (ratingSessId) qs.set('table_session_id', ratingSessId);
      const rElig = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/ratings?${qs.toString()}`,
        { method: 'GET', headers: authHeadersRating },
        timeoutMs
      );
      if (rElig.ok) {
        const restScore = randomInt(0, 6);
        const svcScore = randomInt(0, 6);
        const ratingsPayload = [
          { target_type: 'restaurant', target_id: visit.restaurant_id, score: restScore },
          { target_type: 'service', target_id: visit.restaurant_id, score: svcScore }
        ];
        const delivProds = Array.isArray(rElig.data?.delivered_products) ? rElig.data.delivered_products : [];
        for (const dp of delivProds.slice(0, 5)) {
          ratingsPayload.push({ target_type: 'product', target_id: dp.product_id, score: randomInt(0, 6) });
        }
        const rateResp = await apiRequest(
          fetchFn,
          `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/ratings`,
          {
            method: 'POST',
            headers: authHeadersRating,
            body: JSON.stringify({
              reservation_id: ratingResId,
              table_session_id: ratingSessId,
              ratings: ratingsPayload
            })
          },
          timeoutMs
        );
        if (rateResp.ok) {
          st.ratingsSubmitted = ratingsPayload.map(x => ({ target_type: x.target_type, target_id: x.target_id, score: x.score }));
          st.ratingPointsAwarded = Number(rateResp.data?.total_points_awarded || 0);
          await recordAgentTrace(db, {
            visitId: visit.id,
            restaurantId: visit.restaurant_id,
            reservationId: visit.reservation_id,
            runDate: dateKey,
            agentName: 'user-booking',
            classification: 'OK',
            actionName: `Avaliações 0–5 enviadas (rest: ${restScore}, atend: ${svcScore}, itens: ${delivProds.length})`,
            routeInfo: 'POST /api/public/tables/:token/ratings',
            httpStatus: rateResp.status,
            durationMs: rateResp.durationMs,
            occurredAt: now
          });
        }

        // Compartilhamento (restaurante + 1º prato) para exercitar o motor de pontos
        if (st.authToken) {
          await apiRequest(
            fetchFn,
            `${baseUrl}/api/customer/shares`,
            {
              method: 'POST',
              headers: authHeadersRating,
              body: JSON.stringify({ target_type: 'restaurant', target_id: visit.restaurant_id, restaurant_id: visit.restaurant_id })
            },
            timeoutMs
          ).catch(() => {});
          if (delivProds[0]?.product_id) {
            await apiRequest(
              fetchFn,
              `${baseUrl}/api/customer/shares`,
              {
                method: 'POST',
                headers: authHeadersRating,
                body: JSON.stringify({ target_type: 'product', target_id: delivProds[0].product_id, restaurant_id: visit.restaurant_id })
              },
              timeoutMs
            ).catch(() => {});
          }
        }

        // Sondas de validação de avaliação (apenas visita #1)
        if (runProbes && Number(visit.booking_index) === 1) {
          const badScoreResp = await apiRequest(
            fetchFn,
            `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/ratings`,
            {
              method: 'POST',
              headers: authHeadersRating,
              body: JSON.stringify({ reservation_id: ratingResId, target_type: 'restaurant', target_id: visit.restaurant_id, score: 6 })
            },
            timeoutMs
          );
          probes.push(await recordFaultProbe(db, {
            dateKey,
            executionId,
            probeKey: 'invalid_rating_out_of_range',
            restaurantSlug: visit.restaurant_slug,
            expectedOutcome: 'blocked_400',
            actualHttpStatus: badScoreResp.status,
            verdict: badScoreResp.status === 400 ? 'expected_blocked' : (badScoreResp.ok ? 'bug_exposed' : 'unexpected_error'),
            responseExcerpt: JSON.stringify(badScoreResp.data || {})
          }));

          const undelivResp = await apiRequest(
            fetchFn,
            `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/ratings`,
            {
              method: 'POST',
              headers: authHeadersRating,
              body: JSON.stringify({ reservation_id: ratingResId, target_type: 'product', target_id: 'produto-nao-entregue-probe', score: 4 })
            },
            timeoutMs
          );
          probes.push(await recordFaultProbe(db, {
            dateKey,
            executionId,
            probeKey: 'rating_undelivered_item',
            restaurantSlug: visit.restaurant_slug,
            expectedOutcome: 'blocked_403',
            actualHttpStatus: undelivResp.status,
            verdict: undelivResp.status === 403 ? 'expected_blocked' : (undelivResp.ok ? 'bug_exposed' : 'unexpected_error'),
            responseExcerpt: JSON.stringify(undelivResp.data || {})
          }));
        }
      }
    } catch {}

    // Sondas pós-checkout apenas na visita #1
    if (runProbes && Number(visit.booking_index) === 1) {
      // 1. checkout_summary_leaks_past_orders
      const leakResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/checkout-summary`,
        { method: 'GET' },
        timeoutMs
      );
      const leakedItems = Array.isArray(leakResp.data?.items) ? leakResp.data.items.length : 0;
      const leakedTotal = Number(leakResp.data?.total_amount || 0);
      probes.push(await recordFaultProbe(db, {
        dateKey,
        executionId,
        probeKey: 'checkout_summary_leaks_past_orders',
        restaurantSlug: visit.restaurant_slug,
        expectedOutcome: 'empty_after_checkout',
        actualHttpStatus: leakResp.status,
        verdict: (leakedItems > 0 || leakedTotal > 0) ? 'bug_exposed' : 'expected_blocked',
        responseExcerpt: JSON.stringify({ leakedItems, leakedTotal })
      }));

      // 2. tampered_order_price (após liberação da mesa — não polui a conta real)
      const tamperResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/orders`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            origin: 'tablet',
            items: [{
              product_id: st.advanceDishId,
              quantity: 1,
              unit_price: 0.01,
              notes: '[FAULT-PROBE:tampered_order_price]'
            }]
          })
        },
        timeoutMs
      );
      probes.push(await recordFaultProbe(db, {
        dateKey,
        executionId,
        probeKey: 'tampered_order_price',
        restaurantSlug: visit.restaurant_slug,
        expectedOutcome: 'blocked_400_or_403',
        actualHttpStatus: tamperResp.status,
        verdict: tamperResp.ok ? 'bug_exposed' : (tamperResp.status >= 400 && tamperResp.status < 500 ? 'expected_blocked' : 'unexpected_error'),
        responseExcerpt: JSON.stringify(tamperResp.data || {})
      }));

      // 3. underpaid_checkout_on_free_table
      const underpayResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/checkout-complete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            total_amount: 1,
            payers_count: 1,
            split_type: 'equal',
            payments: [{ payer_index: 1, method: 'pix_qr', method_name: 'PIX', amount: 1 }]
          })
        },
        timeoutMs
      );
      probes.push(await recordFaultProbe(db, {
        dateKey,
        executionId,
        probeKey: 'underpaid_checkout_on_free_table',
        restaurantSlug: visit.restaurant_slug,
        expectedOutcome: 'blocked_400_or_409',
        actualHttpStatus: underpayResp.status,
        verdict: underpayResp.ok ? 'bug_exposed' : (underpayResp.status >= 400 && underpayResp.status < 500 ? 'expected_blocked' : 'unexpected_error'),
        responseExcerpt: JSON.stringify(underpayResp.data || {})
      }));

      // 4. partial_payment_on_free_table
      const ppFreeResp = await apiRequest(
        fetchFn,
        `${baseUrl}/api/public/tables/${encodeURIComponent(tableToken)}/partial-payments`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'custom_amount', amount: 10, method: 'pix_qr' })
        },
        timeoutMs
      );
      if (ppFreeResp.status !== 404) {
        probes.push(await recordFaultProbe(db, {
          dateKey,
          executionId,
          probeKey: 'partial_payment_on_free_table',
          restaurantSlug: visit.restaurant_slug,
          expectedOutcome: 'blocked_403_or_409',
          actualHttpStatus: ppFreeResp.status,
          verdict: ppFreeResp.ok ? 'bug_exposed' : (ppFreeResp.status === 403 || ppFreeResp.status === 409 ? 'expected_blocked' : 'unexpected_error'),
          responseExcerpt: JSON.stringify(ppFreeResp.data || {})
        }));
      }
    }

    await db.prepare(`
      UPDATE user_booking_visits
      SET phase='completed', status='completed', state_json=?, next_action_at=NULL, completed_at=?, updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(JSON.stringify(st), now.toISOString(), visit.id);

    const biMetrics = await summarizeRestaurantBiMetrics(db, visit.restaurant_id, dateKey);
    const report = generateReports
      ? await safeGenerateVisitReport(db, { visitId: visit.id, visit, probes, dateKey, now, reportsDir, writeLocalPdf })
      : null;

    return {
      visitId: visit.id,
      bookingIndex: visit.booking_index,
      phase: 'completed',
      paymentId: st.paymentId,
      payersCount,
      tipAmount,
      totalAmount,
      orderedDishes,
      orderedDrinks,
      cleaningRecorded: postOps.cleaningRecorded,
      shiftWorkedMinutes: postOps.shiftWorkedMinutes,
      biMetrics,
      probes,
      report
    };
  }

  return { visitId: visit.id, bookingIndex: visit.booking_index, phase: visit.phase, skipped: true };
}

async function advanceDueVisits(db, visits, context) {
  const outcomes = await Promise.allSettled(
    visits.map(v => v.booking_type === 'no_show_test'
      ? advanceNoShowVisit(db, v, context)
      : advanceFullVisit(db, v, context))
  );

  const results = [];
  for (let i = 0; i < outcomes.length; i++) {
    const out = outcomes[i];
    const v = visits[i];
    if (out.status === 'fulfilled') {
      results.push({ ok: true, ...out.value });
    } else {
      const errMsg = String(out.reason?.message || out.reason || 'Erro desconhecido').slice(0, 500);
      await db.prepare(`
        UPDATE user_booking_visits SET status='failed', error_message=?, completed_at=?, updated_at=CURRENT_TIMESTAMP WHERE id=?
      `).run(errMsg, (context.now || new Date()).toISOString(), v.id);
      // Visita abortada sem checkout: encerra a sessão da mesa e libera a mesa para não vazar
      // pedidos não pagos na conta da próxima visita.
      if (v.reservation_id) {
        try {
          await db.prepare(`
            UPDATE table_sessions
            SET status='closed', departed_at=COALESCE(departed_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP
            WHERE reservation_id=? AND status IN ('open','bill_requested','paid')
          `).run(v.reservation_id);
          await db.prepare(`
            UPDATE restaurant_tables
            SET current_status='available', current_reservation_id=NULL
            WHERE current_reservation_id=?
          `).run(v.reservation_id);
        } catch {}
      }
      await recordAgentTrace(db, {
        visitId: v.id,
        restaurantId: v.restaurant_id,
        reservationId: v.reservation_id,
        runDate: context.dateKey,
        agentName: 'user-booking',
        classification: 'ERRO_REAL',
        actionName: `Erro na fase "${v.phase || 'desconhecida'}"`,
        detail: errMsg,
        occurredAt: context.now || new Date()
      });
      const report = context.generateReports !== false
        ? await safeGenerateVisitReport(db, {
            visitId: v.id,
            visit: v,
            dateKey: context.dateKey,
            now: context.now || new Date(),
            reportsDir: context.reportsDir,
            writeLocalPdf: context.writeLocalPdf !== false
          })
        : null;
      results.push({ ok: false, visitId: v.id, bookingIndex: v.booking_index, error: out.reason?.message || String(out.reason), report });
    }
  }
  return results;
}

export async function runUserBookingJob(options = {}) {
  const {
    db: providedDb = null,
    now = new Date(),
    dateKey: providedDateKey = null,
    executionId = null,
    dryRun = false,
    force = false,
    advanceNow = false,
    completeNow = false,
    simulateFaults = process.env.USER_BOOKING_SIMULATE_FAULTS === 'true',
    standaloneCustomer = false,
    writeLocalPdf = true,
    reportsDir = undefined,
    count = parsePositiveInt(process.env.USER_BOOKING_CONCURRENT_COUNT, DEFAULT_CONCURRENT_BOOKINGS),
    baseUrl: rawBaseUrl = process.env.USER_BOOKING_BASE_URL || DEFAULT_USER_BOOKING_BASE_URL,
    startTime = process.env.USER_BOOKING_START_TIME || DEFAULT_START_TIME,
    phaseIntervalMin = parsePositiveInt(process.env.USER_BOOKING_PHASE_INTERVAL_MIN, DEFAULT_PHASE_INTERVAL_MIN),
    runProbes = process.env.USER_BOOKING_RUN_PROBES !== 'false',
    includeNoShow = process.env.USER_BOOKING_INCLUDE_NO_SHOW !== 'false',
    demoOnly = process.env.USER_BOOKING_DEMO_ONLY !== 'false',
    fetchFn = globalThis.fetch,
    timeoutMs = 20000
  } = options;

  const baseUrl = normalizeBaseUrl(rawBaseUrl);
  const concurrentBookings = parsePositiveInt(count, DEFAULT_CONCURRENT_BOOKINGS);
  const localParts = getAsuncionDateTimeParts(now);
  const dateKey = providedDateKey || localParts.dateKey;
  const startMinutes = parseTimeToMinutes(startTime, 19 * 60 + 30);
  const endWindowMinutes = parseTimeToMinutes(DEFAULT_START_WINDOW_END, 22 * 60);
  const isWithinStartWindow = localParts.minutesOfDay >= startMinutes && localParts.minutesOfDay <= endWindowMinutes;

  const db = providedDb || await createDatabase();

  if (dryRun) {
    let availableAccounts = 0;
    if (await tableExists(db, 'booking_agent_users')) {
      const agg = await db
        .prepare("SELECT COUNT(*) AS c FROM booking_agent_users WHERE status='ok' OR status IS NULL")
        .get();
      availableAccounts = Number(agg?.c || 0);
    }

    return {
      action: 'dry_run',
      dateKey,
      localTime: localParts.timeStr,
      startTime,
      baseUrl,
      concurrentBookings,
      includeNoShow,
      runProbes,
      visitDurationMin: DEFAULT_VISIT_DURATION_MIN,
      phaseIntervalMin,
      availableAccountsInPool: availableAccounts,
      dinnerSlots: DEFAULT_DINNER_SLOTS,
      dishesRange: { min: 1, max: MAX_DISHES_PER_VISIT },
      drinksRange: { min: 1, max: MAX_DRINKS_PER_VISIT },
      timelinePhases: [
        { offsetMin: 0, phase: 'on_the_way', actions: ['login', 'favorites/home/travel', 'detalhe', 'reserva', 'convidado', 'sinal_30_pct', 'on_the_way_KDS', 'no_show_create', 'batch_probes'] },
        { offsetMin: 15, phase: 'checked_in_round_1', actions: ['check_in', 'kds_advance_prep', 'tablet_menu', 'order_round_1'] },
        { offsetMin: 30, phase: 'round_2_service', actions: ['switch_table_visit_2', 'order_round_2', 'call_waiter', 'no_show_check'] },
        { offsetMin: 45, phase: 'round_3_service', actions: ['waiter_attend', 'kds_deliver', 'order_round_3'] },
        { offsetMin: 60, phase: 'dining_pause', actions: ['kds_deliver_round_3', 'dining_interval'] },
        { offsetMin: 75, phase: 'bill_requested', actions: ['request_bill', 'checkout_summary'] },
        { offsetMin: 90, phase: 'completed', actions: ['checkout_complete_split_tip', 'post_checkout_probes'] }
      ],
      faultProbesPlanned: runProbes ? FAULT_PROBES_PLANNED : [],
      biEnhancements: {
        digitalEvents: true,
        browseOnlySessionsPerRestaurant: '3-5',
        waiterAssignmentAndShift: true,
        demoProductUnitCosts: true,
        tableCleaningMetrics: true,
        fakeGoalsOrFixedCosts: false
      }
    };
  }

  await ensureUserBookingTables(db);

  if (!force && executionId) {
    const dupVisit = await db.prepare('SELECT id FROM user_booking_visits WHERE execution_id=? LIMIT 1').get(executionId);
    const dupProbe = await db.prepare('SELECT id FROM user_booking_fault_probes WHERE execution_id=? LIMIT 1').get(executionId);
    if (dupVisit || dupProbe) {
      return {
        action: 'skipped',
        reason: 'duplicate_execution',
        dateKey,
        executionId
      };
    }
  }

  const allTodayRows = await db
    .prepare('SELECT * FROM user_booking_visits WHERE run_date=? ORDER BY booking_index ASC')
    .all(dateKey);
  const activeVisits = allTodayRows.filter(v => v.status === 'active');
  const dueVisits = (advanceNow || completeNow)
    ? activeVisits
    : activeVisits.filter(v => !v.next_action_at || Date.parse(v.next_action_at) <= now.getTime());

  const context = {
    baseUrl, now, dateKey, executionId, phaseIntervalMin, runProbes, fetchFn, timeoutMs,
    generateReports: !completeNow,
    reportsDir,
    writeLocalPdf
  };

  if (activeVisits.length > 0) {
    const drainGate = await evaluateAgentGate(db, 'user_booking', { hasActiveWork: true, force });
    if (!drainGate.allowed) {
      return {
        action: 'idle',
        reason: drainGate.reason,
        mode: drainGate.mode,
        dateKey,
        localTime: localParts.timeStr,
        activeVisitsCount: activeVisits.length
      };
    }

    if (!dueVisits.length) {
      return {
        action: 'waiting',
        dateKey,
        localTime: localParts.timeStr,
        activeVisitsCount: activeVisits.length,
        nextActionAt: activeVisits
          .map(v => v.next_action_at)
          .filter(Boolean)
          .sort()[0] || null
      };
    }

    const advanced = [];
    if (completeNow) {
      for (let guard = 0; guard < 12; guard++) {
        const remaining = await db
          .prepare("SELECT * FROM user_booking_visits WHERE run_date=? AND status='active' ORDER BY booking_index ASC")
          .all(dateKey);
        if (!remaining.length) break;
        const stepNow = new Date(now.getTime() + guard * Math.max(phaseIntervalMin, 20) * 60 * 1000);
        if (!standaloneCustomer) {
          await runInterleavedStaffTicks({ db, baseUrl, dateKey, stepNow, simulateFaults, fetchFn, timeoutMs });
        }
        const stepResults = await advanceDueVisits(db, remaining, { ...context, now: stepNow, generateReports: false });
        advanced.push(...stepResults);
      }
      if (!standaloneCustomer) {
        await runWaiterAgentJob({
          db,
          now: new Date(now.getTime() + 180 * 60 * 1000),
          dateKey,
          baseUrl,
          simulateFaults,
          ignoreWindow: true,
          fetchFn,
          timeoutMs
        }).catch(() => {});
      }
      const finalizedRows = await db
        .prepare("SELECT * FROM user_booking_visits WHERE run_date=? AND status IN ('completed','failed') ORDER BY booking_index ASC")
        .all(dateKey);
      const reports = [];
      for (const vr of finalizedRows) {
        const r = await safeGenerateVisitReport(db, { visitId: vr.id, visit: vr, dateKey, now: new Date(now.getTime() + 180 * 60 * 1000), reportsDir, writeLocalPdf });
        if (r) reports.push(r);
      }
      return {
        action: 'advanced',
        dateKey,
        executionId,
        localTime: localParts.timeStr,
        advancedCount: advanced.length,
        results: advanced,
        reports
      };
    } else {
      advanced.push(...(await advanceDueVisits(db, dueVisits, context)));
    }

    return {
      action: 'advanced',
      dateKey,
      executionId,
      localTime: localParts.timeStr,
      advancedCount: advanced.length,
      results: advanced
    };
  }

  // Reteste agendado único (2026-12-28 às 22:00 America/Asuncion, janela até 22:45)
  const extraStartMin = parseTimeToMinutes(SCHEDULED_EXTRA_BATCH.startTime, 22 * 60);
  const extraEndMin = parseTimeToMinutes(SCHEDULED_EXTRA_BATCH.endTime, 22 * 60 + 45);
  const alreadyRanExtraBatch = allTodayRows.some(r => {
    try {
      const parsed = typeof r.state_json === 'string' ? JSON.parse(r.state_json) : (r.state_json || {});
      if (parsed?.rerunBatch === SCHEDULED_EXTRA_BATCH.tag) return true;
    } catch {}
    return Number(r.booking_index || 0) > 6;
  });
  const isScheduledExtraBatchDue = (
    dateKey === SCHEDULED_EXTRA_BATCH.dateKey &&
    localParts.minutesOfDay >= extraStartMin &&
    localParts.minutesOfDay <= extraEndMin &&
    !alreadyRanExtraBatch
  );

  // Sem visitas ativas hoje: verificar gate de controle dos agentes (active/drain/stopped + env override)
  const newBatchGate = await evaluateAgentGate(db, 'user_booking', { hasActiveWork: false, force });
  if (!newBatchGate.allowed) {
    return {
      action: 'idle',
      reason: newBatchGate.reason,
      mode: newBatchGate.mode,
      dateKey,
      localTime: localParts.timeStr,
      activeVisitsCount: 0
    };
  }

  // Sem visitas ativas hoje: verificar se já houve lote hoje (a menos que force=true ou reteste agendado)
  if (allTodayRows.length > 0 && !force && !isScheduledExtraBatchDue) {
    return {
      action: 'skipped',
      reason: 'already_ran_today',
      dateKey,
      executionId,
      totalVisitsToday: allTodayRows.length
    };
  }

  if (!isWithinStartWindow && !force && !completeNow && !isScheduledExtraBatchDue) {
    return {
      action: 'idle',
      dateKey,
      localTime: localParts.timeStr,
      startTime,
      activeVisitsCount: 0,
      message: `Fora da janela de início (${startTime}–${DEFAULT_START_WINDOW_END} America/Asuncion) e sem visitas ativas.`
    };
  }

  // Iniciar novo lote diário
  await fetchWithTimeout(fetchFn, `${baseUrl}/principal.html`, { method: 'GET', headers: { Accept: 'text/html' } }, timeoutMs);
  const listResp = await apiRequest(fetchFn, `${baseUrl}/api/public/restaurants`, { method: 'GET' }, timeoutMs);
  if (!listResp.ok) {
    throw new Error(`Falha ao listar restaurantes em /api/public/restaurants: HTTP ${listResp.status}`);
  }

  const rawRestaurants = Array.isArray(listResp.data?.restaurants) ? listResp.data.restaurants : [];
  const filteredRestaurants = demoOnly
    ? rawRestaurants.filter(r => isDemoRestaurantSlug(r?.slug))
    : rawRestaurants;
  const allRestaurants = shuffleCrypto(filteredRestaurants);
  if (allRestaurants.length < 1) {
    if (demoOnly && rawRestaurants.length > 0) {
      return {
        action: 'idle',
        reason: 'no_demo_restaurants_available',
        dateKey,
        localTime: localParts.timeStr,
        restaurantsFound: rawRestaurants.length
      };
    }
    throw new Error('Nenhum restaurante publicado encontrado para iniciar reservas.');
  }

  const selectedAccounts = await selectCustomerAccountsForBatch(db, concurrentBookings + (includeNoShow ? 1 : 0), {
    baseUrl,
    fetchFn,
    timeoutMs
  });

  const indexOffset = allTodayRows.reduce((max, r) => Math.max(max, Number(r.booking_index || 0)), 0);
  const rerunBatchTag = isScheduledExtraBatchDue ? SCHEDULED_EXTRA_BATCH.tag : null;

  const targetRestaurants = allRestaurants.slice(0, concurrentBookings);
  const launchPromises = targetRestaurants.map((rest, idx) => launchFullVisit({
    db,
    baseUrl,
    dateKey,
    executionId,
    bookingIndex: indexOffset + idx + 1,
    account: selectedAccounts[idx],
    restaurant: rest,
    reservationTime: resolveDynamicReservationTime(DEFAULT_DINNER_SLOTS[idx % DEFAULT_DINNER_SLOTS.length], localParts.minutesOfDay),
    rerunBatchTag,
    now,
    phaseIntervalMin,
    runProbes,
    fetchFn,
    timeoutMs
  }));

  const settled = await Promise.allSettled(launchPromises);
  const launchedVisits = [];
  const failedVisits = [];
  const probesRecorded = [];
  let referenceBundle = null;

  for (let i = 0; i < settled.length; i++) {
    const res = settled[i];
    if (res.status === 'fulfilled') {
      launchedVisits.push(res.value.summary);
      probesRecorded.push(...res.value.inlineProbes);
      if (!referenceBundle) referenceBundle = res.value;
    } else {
      failedVisits.push({
        bookingIndex: indexOffset + i + 1,
        restaurantSlug: targetRestaurants[i]?.slug || null,
        error: res.reason?.message || String(res.reason)
      });
    }
  }

  let noShowTest = null;
  if (includeNoShow) {
    const usedSlugs = new Set(targetRestaurants.map(r => r.slug));
    const noShowRest = allRestaurants.find(r => !usedSlugs.has(r.slug)) || allRestaurants[0];
    try {
      noShowTest = await launchNoShowTest({
        db,
        baseUrl,
        dateKey,
        executionId,
        bookingIndex: indexOffset + concurrentBookings + 1,
        account: selectedAccounts[concurrentBookings] || selectedAccounts[0],
        restaurant: noShowRest,
        rerunBatchTag,
        now,
        fetchFn,
        timeoutMs
      });
    } catch (err) {
      noShowTest = { error: err.message, restaurantSlug: noShowRest?.slug || null };
    }
  }

  if (runProbes && referenceBundle) {
    const batchProbes = await runBatchFaultProbes(db, {
      baseUrl,
      dateKey,
      executionId,
      referenceVisit: referenceBundle.visitRow,
      authToken: referenceBundle.authToken,
      customerAccount: referenceBundle.account,
      fetchFn,
      timeoutMs
    });
    probesRecorded.push(...batchProbes);
    for (const bp of batchProbes) {
      await recordAgentTrace(db, {
        visitId: referenceBundle.visitRow?.id || null,
        restaurantId: referenceBundle.visitRow?.restaurant_id || null,
        reservationId: referenceBundle.visitRow?.reservation_id || null,
        runDate: dateKey,
        agentName: 'user-booking',
        classification: bp.verdict === 'expected_blocked' ? 'PROPOSITAL' : 'ERRO_REAL',
        actionName: `Sonda de regra/segurança: ${bp.probeKey}`,
        httpStatus: bp.actualHttpStatus,
        detail: `Esperado: ${bp.expectedOutcome} | Veredito: ${bp.verdict}`,
        occurredAt: now
      });
    }
  }

  let completionResults = null;
  let reports = [];
  if (completeNow) {
    completionResults = [];
    for (let guard = 1; guard <= 10; guard++) {
      const remaining = await db
        .prepare("SELECT * FROM user_booking_visits WHERE run_date=? AND status='active' ORDER BY booking_index ASC")
        .all(dateKey);
      if (!remaining.length) break;
      const stepNow = new Date(now.getTime() + guard * Math.max(phaseIntervalMin, 20) * 60 * 1000);
      if (!standaloneCustomer) {
        await runInterleavedStaffTicks({ db, baseUrl, dateKey, stepNow, simulateFaults, fetchFn, timeoutMs });
      }
      const stepResults = await advanceDueVisits(db, remaining, { ...context, now: stepNow, generateReports: false });
      completionResults.push(...stepResults);
    }

    const finalNow = new Date(now.getTime() + 180 * 60 * 1000);
    if (!standaloneCustomer) {
      await runWaiterAgentJob({
        db,
        now: finalNow,
        dateKey,
        baseUrl,
        simulateFaults,
        ignoreWindow: true,
        fetchFn,
        timeoutMs
      }).catch(() => {});
    }

    const finalizedRows = await db
      .prepare("SELECT * FROM user_booking_visits WHERE run_date=? AND status IN ('completed','failed') ORDER BY booking_index ASC")
      .all(dateKey);
    for (const vr of finalizedRows) {
      const r = await safeGenerateVisitReport(db, { visitId: vr.id, visit: vr, dateKey, now: finalNow, reportsDir, writeLocalPdf });
      if (r) reports.push(r);
    }
  }

  const bugsExposedCount = probesRecorded.filter(p => p.verdict === 'bug_exposed').length;

  return {
    action: completeNow ? 'completed_batch' : 'started',
    dateKey,
    executionId,
    localTime: localParts.timeStr,
    baseUrl,
    launchedCount: launchedVisits.length,
    failedCount: failedVisits.length,
    visits: launchedVisits,
    failedVisits,
    noShowTest,
    probesCount: probesRecorded.length,
    bugsExposedCount,
    probes: probesRecorded,
    completionResults,
    reports
  };
}
