import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createDatabase, runWithDbMetrics } from './db-adapter.js';
import { ingredientCatalogSeed } from './ingredient-catalog-seed.js';
import { defaultInclusionItems, drinksCategoriesData } from './drinks-catalog-seed.js';
import { SUPPORTED_COUNTRIES } from './lib/geolocation/countries.js';
import { calculateDistanceKm, getBoundingBox, isValidCoordinatePair, parseNumericCoordinate } from './lib/geolocation/distance.js';
import { parseLocationInput } from './lib/geolocation/location-parser.js';
import { GeoapifyProvider } from './lib/geolocation/geoapify-provider.js';
import { checkRateLimit, forwardGeocodeWithCache, reverseGeocodeWithCache, validateAndPrepareLocation } from './lib/geolocation/service.js';
import { DEPOSIT_PAYMENT_METHODS } from './lib/payments/provider.js';
import { MockPaymentProvider } from './lib/payments/mock-provider.js';
import { WhatsAppCloudProvider, extractWhatsAppButtonDecisions } from './lib/notifications/whatsapp-provider.js';
import { hashPassword, initAnalyticsSchema, seedRestaurantBiDefaults } from './lib/analytics/schema.js';
import { logBiAudit } from './lib/analytics/auth.js';
import { handleAnalyticsRequest } from './lib/analytics/router.js';
import { recordOperationalEvent } from './lib/analytics/events.js';
import {
  ensureWaiterRecord,
  ensureActiveTableSession,
  transferTableSession,
  syncOrderFinancialSnapshot,
  applyTablePaymentToSnapshots,
  recordProductPriceHistory
} from './lib/analytics/sessions.js';
import { getRealPulseOperationalData } from './lib/analytics/modules/overview.js';
import {
  calibrateOrderItemPrepTime,
  calibrateOrderPrepTimes,
  ensurePrepTimeSamplesSchema,
  resetInflatedDemoBeveragePrepTimes
} from './lib/prep-time-calibration.js';
import { ensureVisitReportsTable, unlinkLocalVisitReportPdf } from './lib/reports/visit-report-service.js';
import { renderVisitReportPdfBuffer } from './lib/reports/visit-report-pdf.js';
import { ensureAgentTracesTable, deleteAgentTracesForVisit } from './lib/agents/agent-trace.js';
import {
  ensureAgentControlSchema,
  getAgentControlState,
  updateAgentControlState
} from './lib/agents/agent-control.js';
import { initCustomerSchema } from './lib/customers/schema.js';
import { handleCustomerRequest } from './lib/customers/router.js';
import {
  AccountError,
  buildAccountCookie,
  computeAccessProfile,
  createAccountSession,
  createCustomerProfile,
  getAuthenticatedAccount,
  isMasterEmail,
  loadAccountById,
  normalizeEmail,
  normalizePhone,
  refreshReservationMetrics,
  registerAccount,
  validatePassword
} from './lib/customers/auth.js';
import { toBasicDishList, toBasicMenu, toPreReservationMenu, toReservationGuestMenu } from './lib/customers/menu-visibility.js';
import { notifyCustomer } from './lib/customers/notify.js';
import { runInBackground } from './lib/background.js';
import {
  DEFAULT_NO_SHOW_POLICY,
  buildReceptionReservationAlerts,
  cleanupPastReservationsAndCheckins,
  normalizeNoShowPolicy,
  processNoShowReservations,
  releaseReservationAsNoShow
} from './lib/reservations/no-show.js';
import dotenv from 'dotenv';
import { handleAiRequest } from './lib/ai/router.js';
import {
  expirePendingDeviceRequests,
  generatePairingCode,
  handleTableDeviceRequest,
  initTableDevicesSchema
} from './lib/table-devices.js';
import {
  getActiveExperienceTypes,
  getRestaurantExperienceProfile,
  handleMireRequest,
  initMireSchema,
  normalizeExperienceSlug
} from './lib/mire.js';
import {
  getPendingInquiryAlerts,
  handleEstablishmentInquiryRequest,
  initEstablishmentInquiriesSchema
} from './lib/establishment-inquiries.js';
import {
  buildVisitKey,
  ensureRatingsSchema,
  getProductRatingsMap,
  getRatingBand,
  getRestaurantRatingsMap,
  getVisitEligibleTargets,
  submitVisitRating
} from './lib/ratings-fifo.js';
import {
  awardActivityPoints,
  ensureActivityPointsSchema
} from './lib/customers/activity-points.js';
import {
  acceptOwnershipTransfer,
  cancelConflictingReservation,
  countThirdPartyOverlaps,
  createOwnershipTransferLink,
  digitsOnly,
  ensureReservationTransferSchema,
  findCustomerTimeConflicts,
  getOwnershipTransferDetails
} from './lib/reservations/conflicts-and-transfer.js';
import {
  completeTableCleaning,
  computeElapsedMinutes,
  ensureTableCleaningSchema,
  listActiveCleaningByTable,
  startTableCleaning,
  sweepExpiredTableCleanings
} from './lib/table-cleaning.js';
import {
  confirmPartialPayment,
  createTablePartialPayment,
  ensurePartialPaymentsSchema,
  listActivePartialPayments
} from './lib/table-partial-payments.js';

const root = fileURLToPath(new URL('.', import.meta.url));
if (existsSync(join(root, '.env.local'))) { dotenv.config({ path: join(root, '.env.local'), override: false }); }
let db = null;
let initPromise = null;
const CURRENT_SCHEMA_VERSION = '2026-12-31-v2';
const NO_SHOW_SWEEP_THROTTLE_MS = 60_000;
const CLEANING_SWEEP_THROTTLE_MS = 15_000;
const DEPOSIT_EXPIRE_THROTTLE_MS = 60_000;
const PUBLIC_CACHE_HEADERS = { 'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=60' };
let lastGlobalNoShowSweepMs = 0;
let lastGlobalCleaningSweepMs = 0;
let lastDepositExpireSweepMs = 0;
const lastRestaurantNoShowSweepMap = new Map();
const lastRestaurantCleaningSweepMap = new Map();

async function ensureReady() {
  if (!initPromise) {
    initPromise = initDatabase().catch(err => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

// --- Diagnóstico de latência por requisição (Server-Timing) ---
// Expõe ao cliente (e ao user-booking agent) quanto do tempo total foi gasto no banco,
// quantas consultas foram feitas e se a instância estava em cold start.
let isColdInstance = true;
const SLOW_REQUEST_LOG_MS = Number.parseInt(String(process.env.SLOW_REQUEST_LOG_MS || '1500'), 10) || 1500;

export async function handleRequest(req, res) {
  const coldStart = isColdInstance;
  isColdInstance = false;
  return runWithDbMetrics(async (metrics) => {
    const originalWriteHead = res.writeHead?.bind(res);
    if (originalWriteHead) {
      res.writeHead = (status, ...rest) => {
        try {
          const totalMs = performance.now() - metrics.startedAt;
          const timing = `app;dur=${totalMs.toFixed(1)}, db;dur=${metrics.totalMs.toFixed(1)};desc="${metrics.queries} queries"${coldStart ? ', cold;desc="cold start"' : ''}`;
          const idx = rest.findIndex(a => a && typeof a === 'object');
          if (idx >= 0) {
            rest[idx] = {
              ...rest[idx],
              'Server-Timing': timing,
              'X-DB-Queries': String(metrics.queries),
              ...(coldStart ? { 'X-Cold-Start': '1' } : {})
            };
          } else if (typeof res.setHeader === 'function') {
            res.setHeader('Server-Timing', timing);
            res.setHeader('X-DB-Queries', String(metrics.queries));
            if (coldStart) res.setHeader('X-Cold-Start', '1');
          }
        } catch {}
        return originalWriteHead(status, ...rest);
      };
    }
    try {
      return await handleRequestInner(req, res);
    } finally {
      const totalMs = performance.now() - metrics.startedAt;
      if (totalMs >= SLOW_REQUEST_LOG_MS && String(req.url || '').startsWith('/api/')) {
        console.warn(`[slow-request] ${req.method} ${String(req.url).split('?')[0]} total=${Math.round(totalMs)}ms db=${Math.round(metrics.totalMs)}ms queries=${metrics.queries} cold=${coldStart ? 1 : 0} slowest=${Math.round(metrics.slowestMs)}ms "${metrics.slowestSql || ''}"`);
      }
    }
  });
}



async function allowTerraceDiningAreas() {
  const schema=(await db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='dining_areas'").get())?.sql||'';
  if (schema.includes("'terrace'")) return;
  await db.exec(`PRAGMA foreign_keys=OFF;
BEGIN;
CREATE TABLE dining_areas_next (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('indoor','outdoor','terrace')), climate_controlled INTEGER NOT NULL DEFAULT 0, heated INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(restaurant_id,name), UNIQUE(id,restaurant_id));
INSERT INTO dining_areas_next (id,restaurant_id,name,kind,climate_controlled,heated,active,created_at,updated_at) SELECT id,restaurant_id,name,kind,climate_controlled,heated,active,created_at,updated_at FROM dining_areas;
DROP TABLE dining_areas;
ALTER TABLE dining_areas_next RENAME TO dining_areas;
COMMIT;
PRAGMA foreign_keys=ON;`);
}


let pragmaColsCache = null;

async function addColumnIfTableMissing(table, name, definition) {
  let colsSet = pragmaColsCache?.get(table);
  if (!colsSet) {
    const cols = await db.prepare(`PRAGMA table_info(${table})`).all();
    colsSet = new Set(cols.map(column => column.name));
    if (pragmaColsCache && colsSet.size > 0) pragmaColsCache.set(table, colsSet);
  }
  if (colsSet.size > 0 && !colsSet.has(name)) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    colsSet.add(name);
  }
}

async function addIngredientColumn(name, definition) {
  await addColumnIfTableMissing('ingredients', name, definition);
}
async function addRestaurantColumn(name, definition) {
  await addColumnIfTableMissing('restaurants', name, definition);
}
async function addReservationColumn(name, definition) {
  await addColumnIfTableMissing('reservations', name, definition);
}
async function addRestaurantTableColumn(name, definition) {
  await addColumnIfTableMissing('restaurant_tables', name, definition);
}
async function addProductColumn(name, definition) {
  await addColumnIfTableMissing('products', name, definition);
}
async function addTableOrderItemColumn(name, definition) {
  await addColumnIfTableMissing('table_order_items', name, definition);
}
async function addProductCategoryColumn(name, definition) {
  await addColumnIfTableMissing('product_categories', name, definition);
}


async function addPartnerColumn(name, definition) {
  await addColumnIfTableMissing('restaurant_partners', name, definition);
}




async function getRestaurantPulseSettings(restaurantId) {
  let settings = await db.prepare('SELECT * FROM restaurant_pulse_settings WHERE restaurant_id=?').get(restaurantId);
  if (!settings) {
    await db.prepare('INSERT OR IGNORE INTO restaurant_pulse_settings (restaurant_id) VALUES (?)').run(restaurantId);
    settings = await db.prepare('SELECT * FROM restaurant_pulse_settings WHERE restaurant_id=?').get(restaurantId);
  }
  const base = settings || {
    threshold_tranquilo: 25.0,
    threshold_moderado: 50.0,
    threshold_intenso: 80.0,
    cleaning_buffer_min: 15,
    default_duration_min: 90,
    enable_pulse: 1,
    enable_ipr: 1
  };
  return {
    ...base,
    ...normalizeNoShowPolicy(base)
  };
}

async function runNoShowSweep(restaurantId = null, { force = false } = {}) {
  const isGlobal = restaurantId === null || restaurantId === undefined;
  const now = Date.now();
  if (!force) {
    if (isGlobal) {
      if (lastGlobalNoShowSweepMs > 0 && (now - lastGlobalNoShowSweepMs) < NO_SHOW_SWEEP_THROTTLE_MS) {
        return { checked: 0, releasedCount: 0, releasedTablesCount: 0, throttled: true };
      }
      lastGlobalNoShowSweepMs = now;
    } else {
      const lastRestMs = lastRestaurantNoShowSweepMap.get(String(restaurantId)) || 0;
      if (lastRestMs > 0 && (now - lastRestMs) < NO_SHOW_SWEEP_THROTTLE_MS) {
        return { checked: 0, releasedCount: 0, releasedTablesCount: 0, throttled: true };
      }
      lastRestaurantNoShowSweepMap.set(String(restaurantId), now);
    }
  } else if (isGlobal) {
    lastGlobalNoShowSweepMs = now;
  } else {
    lastRestaurantNoShowSweepMap.set(String(restaurantId), now);
  }
  try {
    return await processNoShowReservations(db, {
      restaurantId,
      notifyCustomer,
      recordOperationalEvent
    });
  } catch (err) {
    console.warn('[NoShow Sweep]', err?.message || err);
    return { checked: 0, releasedCount: 0, releasedTablesCount: 0 };
  }
}

async function runCleaningSweep(restaurantId = null, { force = false } = {}) {
  const isGlobal = restaurantId === null || restaurantId === undefined;
  const now = Date.now();
  if (!force) {
    if (isGlobal) {
      if (lastGlobalCleaningSweepMs > 0 && (now - lastGlobalCleaningSweepMs) < CLEANING_SWEEP_THROTTLE_MS) {
        return { autoReleasedCount: 0, releasedTableIds: [], throttled: true };
      }
      lastGlobalCleaningSweepMs = now;
    } else {
      const lastRestMs = lastRestaurantCleaningSweepMap.get(String(restaurantId)) || 0;
      if (lastRestMs > 0 && (now - lastRestMs) < CLEANING_SWEEP_THROTTLE_MS) {
        return { autoReleasedCount: 0, releasedTableIds: [], throttled: true };
      }
      lastRestaurantCleaningSweepMap.set(String(restaurantId), now);
    }
  } else if (isGlobal) {
    lastGlobalCleaningSweepMs = now;
  } else {
    lastRestaurantCleaningSweepMap.set(String(restaurantId), now);
  }
  try {
    return await sweepExpiredTableCleanings(db, {
      restaurantId,
      recordOperationalEvent
    });
  } catch (err) {
    console.warn('[Cleaning Sweep]', err?.message || err);
    return { autoReleasedCount: 0, releasedTableIds: [] };
  }
}

async function trackPulseMetric(restaurantId, metricName, delta = 1) {
  if (!['page_views', 'searches_matched', 'reservations_count'].includes(metricName)) return;
  const todayStr = new Date().toISOString().slice(0, 10);
  const id = `${restaurantId}_${todayStr}`;
  await db.prepare(`
    INSERT INTO restaurant_pulse_metrics (id, restaurant_id, metric_date, ${metricName})
    VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      ${metricName} = ${metricName} + excluded.${metricName},
      updated_at = CURRENT_TIMESTAMP
  `).run(id, restaurantId, todayStr, delta);
}

async function calculateRestaurantPulse(restaurantId, queryDate = null, queryTime = null, totalGuests = 2) {
  const restaurant = await db.prepare('SELECT id, name, slug, timezone, status FROM restaurants WHERE id=?').get(restaurantId);
  if (!restaurant) return null;

  const settings = await getRestaurantPulseSettings(restaurantId);
  const hours = await db.prepare('SELECT weekday,opens_at,closes_at,is_closed FROM restaurant_hours WHERE restaurant_id=?').all(restaurantId);
  const timezone = restaurant.timezone || 'America/Asuncion';
  const openNow = isOpenNow(hours, timezone);

  const operationalTables = await db.prepare(`
    SELECT id, table_code, capacity_min, capacity_max, current_status, current_reservation_id
    FROM restaurant_tables
    WHERE restaurant_id=? AND active=1
  `).all(restaurantId);

  const totalTables = operationalTables.length;

  if (totalTables === 0) {
    return {
      status_code: 'insufficient_data',
      label: 'Dados insuficientes',
      color: '#746f67',
      bg_color: '#f4ede2',
      border_color: '#ded8cb',
      iod_atual: 0,
      iod_projetado: 0,
      occupancy_rate: 0,
      mesas_ocupadas: 0,
      mesas_comprometidas: 0,
      available_tables_count: 0,
      total_tables: 0,
      scarcity_message: 'Sem mesas operacionais',
      scarcity_level: 'none',
      is_open: Boolean(openNow),
      is_popular: false,
      ipr_score: 50,
      ipr_badge: null,
      last_updated: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    };
  }

  // 1. IOD ATUAL: Mesas ocupadas no momento
  const occupiedTablesNow = operationalTables.filter(t => t.current_status === 'occupied' || t.current_status === 'bill_requested');
  const iodAtual = Math.round((occupiedTablesNow.length / totalTables) * 100);

  // 2. IOD PROJETADO: Janela consultada ou horário atual
  const committedTableIds = new Set();
  const cleaningBuffer = Number(settings.cleaning_buffer_min || 15);
  const defaultDuration = Number(settings.default_duration_min || 90);
  const isSpecificQuery = Boolean(queryDate && queryTime);

  if (isSpecificQuery) {
    const [qH, qM] = queryTime.split(':').map(Number);
    const qStart = (qH * 60) + (qM || 0);
    const qEnd = qStart + defaultDuration;

    const reservations = await db.prepare(`
      SELECT r.id, r.reservation_time, r.expected_duration_min, rt.table_id
      FROM reservations r
      JOIN reservation_tables rt ON rt.reservation_id=r.id
      WHERE r.restaurant_id=? AND r.reservation_date=? AND r.status IN ('confirmed','on_the_way','checked_in')
    `).all(restaurantId, queryDate);

    for (const r of reservations) {
      const [rH, rM] = (r.reservation_time || '20:00').split(':').map(Number);
      const rStart = (rH * 60) + (rM || 0);
      const rEnd = rStart + (r.expected_duration_min || defaultDuration);

      if ((qStart < rEnd + cleaningBuffer) && (qEnd + cleaningBuffer > rStart)) {
        committedTableIds.add(r.table_id);
      }
    }
  } else {
    occupiedTablesNow.forEach(t => committedTableIds.add(t.id));
  }

  const iodProjetado = Math.round((committedTableIds.size / totalTables) * 100);
  const effectiveIOD = isSpecificQuery ? iodProjetado : iodAtual;

  const availableTables = operationalTables.filter(t => !committedTableIds.has(t.id));
  const availableCountTotal = availableTables.length;
  const availableCountSuitable = totalGuests > 0 
    ? availableTables.filter(t => t.capacity_max >= totalGuests).length
    : availableCountTotal;

  // Mensagens dinâmicas de escassez
  let scarcityMessage = 'Mesas disponíveis';
  let scarcityLevel = 'available';

  if (availableCountSuitable === 0) {
    scarcityMessage = 'Sem mesas disponíveis';
    scarcityLevel = 'none';
  } else if (availableCountSuitable === 1) {
    scarcityMessage = totalGuests > 0 ? `Última mesa disponível!` : 'Última mesa disponível!';
    scarcityLevel = 'critical';
  } else if (availableCountSuitable === 2) {
    scarcityMessage = 'Restam apenas 2 mesas';
    scarcityLevel = 'warning';
  } else if (availableCountSuitable === 3) {
    scarcityMessage = 'Restam apenas 3 mesas';
    scarcityLevel = 'notice';
  } else {
    scarcityMessage = `${availableCountSuitable} mesas disponíveis`;
    scarcityLevel = 'available';
  }

  // Classificação visual por cor
  let statusCode = 'tranquilo';
  let label = 'Tranquilo';
  let color = '#157f3d';
  let bgColor = '#e6f6ea';
  let borderColor = '#bce6c6';

  if (openNow === false) {
    statusCode = 'closed';
    label = 'Fechado agora';
    color = '#746f67';
    bgColor = '#f4ede2';
    borderColor = '#ded8cb';
  } else if (availableCountTotal === 0) {
    statusCode = 'no_availability';
    label = 'Lotado';
    color = '#7c3aed';
    bgColor = '#f3e8ff';
    borderColor = '#d8b4fe';
  } else if (effectiveIOD <= (settings.threshold_tranquilo || 25)) {
    statusCode = 'tranquilo';
    label = 'Tranquilo';
    color = '#157f3d';
    bgColor = '#e6f6ea';
    borderColor = '#bce6c6';
  } else if (effectiveIOD <= (settings.threshold_moderado || 50)) {
    statusCode = 'moderado';
    label = 'Moderado';
    color = '#d97706';
    bgColor = '#fef3c7';
    borderColor = '#fde68a';
  } else if (effectiveIOD <= (settings.threshold_intenso || 80)) {
    statusCode = 'intenso';
    label = 'Intenso';
    color = '#dc2626';
    bgColor = '#fee2e2';
    borderColor = '#fca5a5';
  } else {
    statusCode = 'alta_demanda';
    label = 'Alta demanda';
    color = '#7c3aed';
    bgColor = '#f3e8ff';
    borderColor = '#d8b4fe';
  }

  // IPR (Popularidade Digital)
  const totalMetrics = await db.prepare('SELECT SUM(page_views) as views, SUM(searches_matched) as searches, SUM(reservations_count) as reservations FROM restaurant_pulse_metrics WHERE restaurant_id=?').get(restaurantId);

  const views = Number(totalMetrics?.views || 0);
  const searches = Number(totalMetrics?.searches || 0);
  const resCount = Number(totalMetrics?.reservations || 0);

  let rawScore = 50 + Math.min(48, Math.round((views * 0.4) + (searches * 0.2) + (resCount * 5)));
  if (restaurant.slug === 'casa-assuncao') rawScore = Math.max(rawScore, 94);
  if (restaurant.slug === 'churrascaria-brasil') rawScore = Math.max(rawScore, 75);

  const isPopular = rawScore >= 75;
  const iprBadge = isPopular ? '🔥 Badalado' : (rawScore >= 60 ? '⭐ Aquecido' : null);

  return {
    status_code: statusCode,
    label,
    color,
    bg_color: bgColor,
    border_color: borderColor,
    iod_atual: iodAtual,
    iod_projetado: iodProjetado,
    occupancy_rate: effectiveIOD,
    mesas_ocupadas: occupiedTablesNow.length,
    mesas_comprometidas: committedTableIds.size,
    available_tables_count: availableCountSuitable,
    total_tables: totalTables,
    scarcity_message: scarcityMessage,
    scarcity_level: scarcityLevel,
    is_open: openNow === true,
    is_popular: isPopular,
    ipr_score: rawScore,
    ipr_badge: iprBadge,
    query_date: queryDate,
    query_time: queryTime,
    total_guests: totalGuests,
    last_updated: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  };
}

async function getPulseOperationalData(restaurantId, period = 'today') {
  return await getRealPulseOperationalData(db, restaurantId, period, calculateRestaurantPulse);
}

async function upsertRestaurantAmenities(dbInstance, restaurantId, amenitiesInput) {
  const catalog = [
    { amenity_key: 'kids_area', name: 'Área Kids', icon_key: 'kids_area', description: 'Espaço com brinquedos educativos e monitores infantis' },
    { amenity_key: 'pet_friendly', name: 'Área Pets', icon_key: 'pet_friendly', description: 'Ambiente pet friendly acolhedor com água fresca e petiscos' },
    { amenity_key: 'valet_parking', name: 'Valet', icon_key: 'valet_parking', description: 'Serviço de manobrista oficial na recepção' },
    { amenity_key: 'parking_lot', name: 'Estacionamento', icon_key: 'parking_lot', description: 'Estacionamento privativo e monitorado no próprio local' }
  ];
  const activeSet = new Set();
  if (Array.isArray(amenitiesInput)) {
    for (const item of amenitiesInput) {
      if (typeof item === 'string') activeSet.add(item);
      else if (item?.amenity_key && item.active !== false && item.active !== 0) activeSet.add(item.amenity_key);
    }
  } else if (amenitiesInput && typeof amenitiesInput === 'object') {
    for (const [key, val] of Object.entries(amenitiesInput)) {
      if (val === true || val === 1 || val === '1' || val === 'true') activeSet.add(key);
    }
  }
  for (const def of catalog) {
    const isActive = activeSet.has(def.amenity_key) ? 1 : 0;
    const existing = await dbInstance.prepare('SELECT id FROM restaurant_amenities WHERE restaurant_id=? AND amenity_key=?').get(restaurantId, def.amenity_key);
    if (existing?.id) {
      await dbInstance.prepare('UPDATE restaurant_amenities SET active=?, name=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(isActive, def.name, existing.id);
    } else {
      await dbInstance.prepare(`
        INSERT INTO restaurant_amenities (id, restaurant_id, amenity_key, name, icon_key, description, is_free, active)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      `).run(randomUUID(), restaurantId, def.amenity_key, def.name, def.icon_key, def.description, isActive);
    }
  }
}

async function seedAmenitiesAndResources(restaurantId) {
  const amenityCount = (await db.prepare('SELECT COUNT(*) AS total FROM restaurant_amenities WHERE restaurant_id=?').get(restaurantId))?.total || 0;
  if (amenityCount === 0) {
    const defaultAmenities = [
      { id: randomUUID(), restaurant_id: restaurantId, amenity_key: 'kids_area', name: 'Área Kids', icon_key: 'kids_area', description: 'Espaço com brinquedos educativos e monitores infantis', is_free: 1 },
      { id: randomUUID(), restaurant_id: restaurantId, amenity_key: 'pet_friendly', name: 'Área Pets', icon_key: 'pet_friendly', description: 'Ambiente pet friendly acolhedor com água fresca e petiscos', is_free: 1 },
      { id: randomUUID(), restaurant_id: restaurantId, amenity_key: 'valet_parking', name: 'Valet', icon_key: 'valet_parking', description: 'Serviço de manobrista oficial na recepção', is_free: 1 },
      { id: randomUUID(), restaurant_id: restaurantId, amenity_key: 'parking_lot', name: 'Estacionamento', icon_key: 'parking_lot', description: 'Estacionamento privativo e monitorado no próprio local', is_free: 1 }
    ];
    for (const a of defaultAmenities) {
      await db.prepare(`INSERT OR IGNORE INTO restaurant_amenities (id, restaurant_id, amenity_key, name, icon_key, description, is_free, active) VALUES (@id, @restaurant_id, @amenity_key, @name, @icon_key, @description, @is_free, 1)`).run(a);
    }
  }

  const resourceCount = (await db.prepare('SELECT COUNT(*) AS total FROM special_resources WHERE restaurant_id=?').get(restaurantId))?.total || 0;
  if (resourceCount === 0) {
    const defaultResources = [
      { id: randomUUID(), restaurant_id: restaurantId, resource_key: 'high_chair', name: 'Cadeira para Bebê (Cadeirão)', total_quantity: 4 },
      { id: randomUUID(), restaurant_id: restaurantId, resource_key: 'stroller_space', name: 'Espaço para Carrinho de Bebê', total_quantity: 6 },
      { id: randomUUID(), restaurant_id: restaurantId, resource_key: 'wheelchair_access', name: 'Acesso para Cadeira de Rodas / Acessibilidade', total_quantity: 8 }
    ];
    for (const r of defaultResources) {
      await db.prepare(`INSERT OR IGNORE INTO special_resources (id, restaurant_id, resource_key, name, total_quantity, active) VALUES (@id, @restaurant_id, @resource_key, @name, @total_quantity, 1)`).run(r);
    }
  }
}



async function seedDrinksAndInclusions(restaurantId) {
  const restRow = await db.prepare('SELECT currency_code, country_code FROM restaurants WHERE id=?').get(restaurantId);
  const isBrazil = restRow?.currency_code === 'BRL' || restRow?.country_code === 'BR';
  const targetCurrency = isBrazil ? 'BRL' : 'PYG';
  const convertPygToTarget = (pygPrice) => {
    const val = Number(pygPrice || 0);
    if (!isBrazil) return val;
    // Conversão realista PYG -> BRL (aprox. 1.250 PYG = R$ 1,00, arredondado para 0,50)
    return Math.max(1, Math.round((val / 1250) * 2) / 2);
  };

  const [hasInclusions, hasBeverages] = await Promise.all([
    db.prepare('SELECT 1 AS ok FROM inclusion_items WHERE restaurant_id=? LIMIT 1').get(restaurantId),
    db.prepare('SELECT 1 AS ok FROM products WHERE restaurant_id=? AND is_beverage=1 LIMIT 1').get(restaurantId)
  ]);
  if (hasInclusions && hasBeverages) return;

  // 1. Cadastra inclusion_items padrão do restaurante
  const existingInclusions = await db.prepare('SELECT id, name FROM inclusion_items WHERE restaurant_id=?').all(restaurantId);
  const inclusionMap = new Map();
  for (const inc of existingInclusions) {
    inclusionMap.set(inc.name, inc.id);
  }

  for (const inc of defaultInclusionItems) {
    if (!inclusionMap.has(inc.name)) {
      await db.prepare(`
        INSERT OR IGNORE INTO inclusion_items (id, restaurant_id, name, price_pyg, applies_to, active, sort_order)
        VALUES (?, ?, ?, ?, ?, 1, ?)
      `).run(randomUUID(), restaurantId, inc.name, convertPygToTarget(inc.price_pyg), inc.applies_to, inc.sort_order);
      const savedInc = await db.prepare('SELECT id FROM inclusion_items WHERE restaurant_id=? AND name=?').get(restaurantId, inc.name);
      if (savedInc?.id) inclusionMap.set(inc.name, savedInc.id);
    }
  }

  // 2. Para cada categoria da tabela de bebidas
  const existingCategories = await db.prepare('SELECT id, name FROM product_categories WHERE restaurant_id=?').all(restaurantId);
  const categoryMap = new Map();
  for (const c of existingCategories) {
    categoryMap.set(c.name, c.id);
  }

  let catSort = 100;
  for (const catData of drinksCategoriesData) {
    let catId = categoryMap.get(catData.category);
    if (!catId) {
      await db.prepare(`
        INSERT OR IGNORE INTO product_categories (id, restaurant_id, name, sort_order, active)
        VALUES (?, ?, ?, ?, 1)
      `).run(randomUUID(), restaurantId, catData.category, catSort++);
      const savedCat = await db.prepare('SELECT id FROM product_categories WHERE restaurant_id=? AND name=?').get(restaurantId, catData.category);
      catId = savedCat?.id;
      if (catId) categoryMap.set(catData.category, catId);
    }
    if (!catId) continue;

    for (const typeGroup of catData.types) {
      for (const item of typeGroup.items) {
        let prod = await db.prepare('SELECT id FROM products WHERE restaurant_id=? AND name=?').get(restaurantId, item.name);
        let prodId = prod?.id;
        if (!prodId) {
          prodId = randomUUID();
          const ins = await db.prepare(`
            INSERT OR IGNORE INTO products (id, restaurant_id, category_id, name, description, price, currency_code, preparation_time_target_min, availability_status, active, sales_count, allows_inclusions, is_beverage, beverage_type)
            VALUES (?, ?, ?, ?, ?, ?, ?, 5, 'available', 1, 0, ?, 1, ?)
          `).run(prodId, restaurantId, catId, item.name, item.desc, convertPygToTarget(item.price), targetCurrency, item.allows_inclusions ? 1 : 0, typeGroup.type);
          if (!ins?.changes) {
            prod = await db.prepare('SELECT id FROM products WHERE restaurant_id=? AND name=?').get(restaurantId, item.name);
            prodId = prod?.id;
          }
        } else {
          await db.prepare(`
            UPDATE products SET allows_inclusions=?, is_beverage=1, beverage_type=? WHERE id=?
          `).run(item.allows_inclusions ? 1 : 0, typeGroup.type, prodId);
        }
        if (!prodId) continue;

        // Vincula as inclusões padrão
        if (item.allows_inclusions && Array.isArray(item.inclusions)) {
          for (const incName of item.inclusions) {
            const incId = inclusionMap.get(incName);
            if (incId) {
              await db.prepare('INSERT OR IGNORE INTO product_inclusions (product_id, inclusion_id) VALUES (?, ?)').run(prodId, incId);
            }
          }
        }
      }
    }
  }
}

async function addProductMediaColumn(name, definition) {
  await addColumnIfTableMissing('product_images', name, definition);
}




const catalogRows = Buffer.from(ingredientCatalogSeed, 'base64').toString('utf8').split('\n').map(line => line.split('\t'));
const [catalogHeader, ...catalogValues] = catalogRows;
const catalogEntries = catalogValues.map(values => Object.fromEntries(catalogHeader.map((key, index) => [key, values[index] ?? ''])));
const catalogCategories = [...new Set(catalogEntries.map(entry => entry.categoria))];


function parseDelimitedRows(text) {
  const rows=[]; let row=[]; let value=''; let quoted=false;
  for (let index=0; index<text.length; index++) {
    const char=text[index]; const next=text[index+1];
    if (char==='"' && quoted && next==='"') { value+='"'; index++; continue; }
    if (char==='"') { quoted=!quoted; continue; }
    if (char===';' && !quoted) { row.push(value); value=''; continue; }
    if ((char==='\n' || char==='\r') && !quoted) { if (char==='\r' && next==='\n') index++; row.push(value); if (row.some(cell=>cell!=='')) rows.push(row); row=[]; value=''; continue; }
    value+=char;
  }
  row.push(value); if (row.some(cell=>cell!=='')) rows.push(row);
  return rows;
}
function readCsvSafe(filename) {
  const candidates = [join(root, filename), join(process.cwd(), filename)];
  for (const filePath of candidates) {
    if (existsSync(filePath)) return readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  }
  return '';
}
const pizzaCatalogRaw = readCsvSafe('pizza-catalog.csv');
const pizzaCatalogRows = pizzaCatalogRaw ? parseDelimitedRows(pizzaCatalogRaw) : [];
const [pizzaCatalogHeader = [], ...pizzaCatalogValues] = pizzaCatalogRows;
const pizzaCatalogEntries = pizzaCatalogValues.map((values, index) => ({ ...Object.fromEntries(pizzaCatalogHeader.map((key, column) => [key, values[column] || ''])), sort_order: index }));

const rawCompletoText = readCsvSafe('catalogo_pizzas_completo.csv') || pizzaCatalogRaw;
const rawCompletoRows = rawCompletoText ? parseDelimitedRows(rawCompletoText) : [];
const [completoHeaderRaw = [], ...completoValues] = rawCompletoRows;
const completoHeader = completoHeaderRaw.map(k => k.trim());
const completoEntries = completoValues.map((values, index) => ({
  ...Object.fromEntries(completoHeader.map((key, column) => [key, (values[column] || '').trim()])),
  sort_order: index
}));

function getCompletoCategory(name) {
  return completoEntries.filter(e => e.categoria === name);
}

const pizzaConfiguratorCatalog = {
  sizes: getCompletoCategory('Tamanho').map(item => {
    const piecesMatch = item.nome.match(/(\d+)\s*pedaços/i);
    const pieces = piecesMatch ? parseInt(piecesMatch[1], 10) : 8;
    let maxFlavors = 1;
    if (pieces >= 10) maxFlavors = 4;
    else if (pieces === 8) maxFlavors = 3;
    else if (pieces >= 4 && !item.nome.toLowerCase().includes('mini') && !item.nome.toLowerCase().includes('broto')) maxFlavors = 2;

    let multiplier = 1.0;
    let basePricePyg = 65000;
    if (pieces === 1) { multiplier = 0.30; basePricePyg = 22000; }
    else if (pieces === 4) { multiplier = item.nome.toLowerCase().includes('pequena') ? 0.70 : 0.60; basePricePyg = 45000; }
    else if (pieces === 6) { multiplier = 0.85; basePricePyg = 55000; }
    else if (pieces === 8) { multiplier = item.nome.toLowerCase().includes('família') ? 1.15 : 1.0; basePricePyg = 65000; }
    else if (pieces === 10) { multiplier = 1.30; basePricePyg = 80000; }
    else if (pieces === 12) { multiplier = 1.45; basePricePyg = 95000; }
    else if (pieces >= 16) { multiplier = 1.65; basePricePyg = 110000; }

    return {
      name: item.nome,
      pieces,
      max_flavors: maxFlavors,
      multiplier,
      base_price_pyg: basePricePyg,
      description: item['descrição'] || `${pieces} fatias • até ${maxFlavors} ${maxFlavors === 1 ? 'sabor' : 'sabores'}`
    };
  }),
  flavors: {
    salgadas: getCompletoCategory('Pizza salgada').map(f => ({ name: f.nome, category: 'Pizza salgada', ingredients: f.ingredientes || '', description: f['descrição'] || '' })),
    doces: getCompletoCategory('Pizza doce').map(f => ({ name: f.nome, category: 'Pizza doce', ingredients: f.ingredientes || '', description: f['descrição'] || '' })),
    sorvete: [...getCompletoCategory('Pizza com sorvete'), ...getCompletoCategory('Pizza de sorvete')].map(f => ({ name: f.nome, category: f.categoria, ingredients: f.ingredientes || '', description: f['descrição'] || '' }))
  },
  formats: getCompletoCategory('Formato').map(f => ({ name: f.nome, description: f['descrição'] || '' })),
  dough: {
    styles: getCompletoCategory('Massa - estilo').map(m => ({ name: m.nome, description: m['descrição'] || '' })),
    thicknesses: getCompletoCategory('Massa - espessura').map(m => ({ name: m.nome, description: m['descrição'] || '' })),
    compositions: getCompletoCategory('Massa - composição').map(m => ({ name: m.nome, description: m['descrição'] || '' })),
    fermentations: getCompletoCategory('Massa - fermentação').map(m => ({ name: m.nome, description: m['descrição'] || '' })),
    characteristics: getCompletoCategory('Massa - característica').map(m => ({ name: m.nome, description: m['descrição'] || '' }))
  },
  crusts: {
    types: getCompletoCategory('Tipo de borda').map(c => {
      const lower = c.nome.toLowerCase();
      const requiresFilling = lower.includes('recheada') || lower.includes('vulcão') || lower.includes('gomos');
      const allowsFilling = requiresFilling || lower.includes('tradicional') || lower.includes('alta') || lower.includes('gratinada') || lower.includes('temperada') || lower.includes('salsicha');
      return {
        name: c.nome,
        description: c['descrição'] || '',
        allowsFilling,
        requiresFilling
      };
    }),
    fillings_savory: getCompletoCategory('Recheio de borda salgado').map(r => ({ name: r.nome, description: r['descrição'] || '', extra_price_pyg: 15000 })),
    fillings_sweet: getCompletoCategory('Recheio de borda doce').map(r => ({ name: r.nome, description: r['descrição'] || '', extra_price_pyg: 18000 }))
  }
};

const cuisines = ['Parrilla e carnes','Pizzaria','Culinária brasileira','Culinária paraguaia','Peixes e frutos do mar','Italiana','Japonesa','Hamburgueria','Vegetariana','Cafeteria e padaria','Bar e petiscos','Internacional','Outros'];

const tableTypeSeeds=[
  ['Redonda Alta - 2 assentos','round','high',2,'round-high-2'],['Redonda Alta - 4 assentos','round','high',4,'round-high-4'],
  ['Redonda - 2 assentos','round','standard',2,'round-2'],['Redonda - 4 assentos','round','standard',4,'round-4'],['Redonda - 6 assentos','round','standard',6,'round-6'],
  ['Quadrada - 2 assentos','square','standard',2,'square-2'],['Quadrada - 4 assentos','square','standard',4,'square-4'],['Quadrada - 6 assentos','square','standard',6,'square-6']
];


function slugify(value = '') { return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''); }
function usageUnit(contentUnit) {
  const value=String(contentUnit||'').trim().toLowerCase();
  return ['g','kg','ml','l','un','dz'].includes(value) ? value : 'un';
}
async function enrichImportedPizzaIngredients(restaurantId) {
  const references=new Map((await db.prepare('SELECT code,category_id,name,specification,purchase_unit,content_quantity,content_unit FROM ingredient_catalog').all()).map(item=>[slugify(item.name),item]));
  const imported=await db.prepare("SELECT id,name FROM ingredients WHERE restaurant_id=? AND catalog_code IS NULL AND notes LIKE 'Importado do catálogo de pizzas.%'").all(restaurantId);
  const update=db.prepare('UPDATE ingredients SET unit=?,catalog_code=?,category_id=?,specification=?,purchase_unit=?,content_quantity=?,content_unit=?,updated_at=CURRENT_TIMESTAMP WHERE id=?');
  for (const ingredient of imported) {
    const reference=references.get(slugify(ingredient.name));
    if (reference) await update.run(usageUnit(reference.content_unit),reference.code,reference.category_id,reference.specification,reference.purchase_unit,reference.content_quantity,reference.content_unit,ingredient.id);
  }
}
function json(res, status, body, extraHeaders = {}) { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', ...extraHeaders}); res.end(JSON.stringify(body)); }
async function body(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') return req.body ? JSON.parse(req.body) : {};
    if (Buffer.isBuffer(req.body)) return req.body.length ? JSON.parse(req.body.toString('utf8')) : {};
    return req.body;
  }
  let raw = '';
  for await (const c of req) {
    raw += c;
    if (raw.length > 80 * 1024 * 1024) throw new Error('Os arquivos enviados ultrapassam o limite de 80 MB por salvamento.');
  }
  return raw ? JSON.parse(raw) : {};
}
async function importPizzaCatalogForRestaurant(restaurantId) {
  if (await db.prepare("SELECT 1 FROM restaurant_catalog_imports WHERE restaurant_id=? AND catalog_code='pizza-completo-v1'").get(restaurantId)) { await enrichImportedPizzaIngredients(restaurantId); return false; }
  const products=await db.prepare("SELECT * FROM pizza_catalog_entries WHERE entry_kind='product' ORDER BY category,sort_order").all();
  const options=await db.prepare("SELECT * FROM pizza_catalog_entries WHERE entry_kind='option' ORDER BY category,sort_order").all();
  const save=async ()=>{
    await db.transaction(async () => {
      const categoryIds=new Map();
      for (const name of [...new Set(products.map(product=>product.category))]) {
        let category=await db.prepare('SELECT id FROM product_categories WHERE restaurant_id=? AND name=?').get(restaurantId,name);
        if (!category) {
          await db.prepare('INSERT OR IGNORE INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,1)').run(randomUUID(),restaurantId,name,categoryIds.size+1);
          category=await db.prepare('SELECT id FROM product_categories WHERE restaurant_id=? AND name=?').get(restaurantId,name);
        }
        if (category?.id) categoryIds.set(name,category.id);
      }
      for (const product of products) {
        const existing=await db.prepare('SELECT id FROM products WHERE restaurant_id=? AND name=?').get(restaurantId,product.name);
        if (!existing) await db.prepare('INSERT OR IGNORE INTO products (id,restaurant_id,category_id,name,description,price,currency_code,availability_status,active) VALUES (?,?,?,?,?,0,\'PYG\',\'available\',1)').run(randomUUID(),restaurantId,categoryIds.get(product.category),product.name,product.description);
        for (const rawName of (product.ingredients_text||'').split(',').map(value=>value.trim()).filter(Boolean)) {
          const ingredient=await db.prepare('SELECT id FROM ingredients WHERE restaurant_id=? AND lower(name)=lower(?)').get(restaurantId,rawName);
          if (!ingredient) await db.prepare('INSERT OR IGNORE INTO ingredients (id,restaurant_id,name,unit,active,notes) VALUES (?,?,?,?,1,?)').run(randomUUID(),restaurantId,rawName,'un','Importado do catálogo de pizzas. Custo e vínculo com ficha técnica aguardam revisão.');
        }
      }
      for (const [productCategory,categoryId] of categoryIds) for (const optionCategory of [...new Set(options.map(option=>option.category))]) {
        let group=await db.prepare('SELECT id FROM product_option_groups WHERE restaurant_id=? AND category_id=? AND name=?').get(restaurantId,categoryId,optionCategory);
        if (!group) {
          await db.prepare('INSERT OR IGNORE INTO product_option_groups (id,restaurant_id,category_id,name,required,sort_order) VALUES (?,?,?,?,0,?)').run(randomUUID(),restaurantId,categoryId,optionCategory,[...new Set(options.map(option=>option.category))].indexOf(optionCategory));
          group=await db.prepare('SELECT id FROM product_option_groups WHERE restaurant_id=? AND category_id=? AND name=?').get(restaurantId,categoryId,optionCategory);
        }
        if (!group?.id) continue;
        for (const option of options.filter(item=>item.category===optionCategory)) {
          const found=await db.prepare('SELECT id FROM product_option_values WHERE group_id=? AND name=?').get(group.id,option.name);
          if (!found) await db.prepare('INSERT OR IGNORE INTO product_option_values (id,group_id,name,description,price_delta_pyg,sort_order,active) VALUES (?,?,?,?,0,?,1)').run(randomUUID(),group.id,option.name,option.description||option.format||null,option.sort_order);
        }
      }
      await db.prepare("INSERT OR IGNORE INTO restaurant_catalog_imports (restaurant_id,catalog_code) VALUES (?, 'pizza-completo-v1')").run(restaurantId);
    });
  };
  await save(); await enrichImportedPizzaIngredients(restaurantId); return true;
}
const mediaExtensions = {'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov'};
async function saveUpload(dataUrl, requestedType) {
  const match = /^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match || !mediaExtensions[match[1]]) throw new Error('Formato de arquivo inválido. Use JPG, PNG, WEBP, GIF, MP4, WEBM ou MOV.');
  const mimeType = match[1];
  const mediaType = mimeType.startsWith('video/') ? 'video' : 'image';
  if (requestedType && requestedType !== mediaType) throw new Error('O tipo de mídia informado não corresponde ao arquivo enviado.');
  const file = Buffer.from(match[2], 'base64');
  const maxBytes = mediaType === 'video' ? 50 * 1024 * 1024 : 10 * 1024 * 1024;
  if (!file.length || file.length > maxBytes) throw new Error(mediaType === 'video' ? 'O vídeo deve ter no máximo 50 MB.' : 'Cada imagem deve ter no máximo 10 MB.');
  const fileName = `uploads/${randomUUID()}.${mediaExtensions[mimeType]}`;
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const { put } = await import('@vercel/blob');
    const blob = await put(fileName, file, { access: 'public', contentType: mimeType });
    return { path: blob.url, mediaType };
  }
  if (process.env.VERCEL) {
    if (file.length > 2 * 1024 * 1024) {
      throw new Error('Configure BLOB_READ_WRITE_TOKEN na Vercel para enviar arquivos acima de 2 MB.');
    }
    return { path: dataUrl, mediaType };
  }
  const path = `/${fileName}`;
  mkdirSync(join(root, 'public', 'uploads'), { recursive: true });
  writeFileSync(join(root, 'public', path), file);
  return { path, mediaType };
}
function validateMediaLimits(media) {
  for (const productId of new Set(media.map(item => item.product_id))) {
    const entries = media.filter(item => item.product_id === productId);
    const images = entries.filter(item => (item.media_type || 'image') === 'image').length;
    const videos = entries.filter(item => item.media_type === 'video').length;
    if (images > 5 || videos > 1) throw new Error('Cada produto pode ter até 5 imagens e 1 vídeo.');
  }
}
function validateRestaurantMediaLimits(media) {
  const images=media.filter(item=>(item.media_type||'image')==='image').length;
  const videos=media.filter(item=>item.media_type==='video').length;
  if (images>10 || videos>2) throw new Error('O local pode ter até 10 imagens e 2 vídeos.');
}
async function validateReferences(p) {
  const categoryIds = new Set((p.categories || []).map(item => item.id));
  const areaIds = new Set((p.areas || []).map(item => item.id));
  const productIds = new Set((p.products || []).map(item => item.id));
  const ingredientIds = new Set((p.ingredients || []).map(item => item.id));
  const optionGroupIds = new Set((p.optionGroups || []).map(item => item.id));
  const tableTypeIds = new Set((await db.prepare('SELECT id FROM table_types WHERE active=1').all()).map(item => item.id));
  for (const table of p.tables || []) {
    if (!areaIds.has(table.area_id)) throw new Error(`A mesa “${table.table_code || 'sem código'}” precisa estar vinculada a uma área cadastrada.`);
    if (table.table_type_id && !tableTypeIds.has(table.table_type_id)) throw new Error('O tipo selecionado para uma mesa não está disponível.');
  }
  for (const product of p.products || []) if (!categoryIds.has(product.category_id)) throw new Error(`O produto “${product.name || 'sem nome'}” precisa ter uma categoria selecionada.`);
  for (const media of p.images || []) if (!productIds.has(media.product_id)) throw new Error('Cada imagem ou vídeo precisa ter um produto selecionado.');
  for (const item of p.recipes || []) {
    if (!productIds.has(item.product_id)) throw new Error('Cada item da ficha técnica precisa ter um produto selecionado.');
    if (!ingredientIds.has(item.ingredient_id)) throw new Error('Cada item da ficha técnica precisa ter um ingrediente selecionado.');
  }
  for (const group of p.optionGroups || []) if (!categoryIds.has(group.category_id)) throw new Error('Cada grupo de opções precisa estar vinculado a uma categoria de produto.');
  for (const value of p.optionValues || []) if (!optionGroupIds.has(value.group_id)) throw new Error('Cada opção precisa pertencer a um grupo cadastrado.');
}
function normalizeRestaurant(r, existing = null) {
  const value = {...r};
  for (const key of ['legal_name','phone','social_url','address','city','neighborhood','lat','lng','price_range']) if (value[key] === '') value[key] = null;
  value.name = String(value.name || '').trim(); value.slug = slugify(value.slug || value.name);
  if ((!value.name || !value.slug) && value.status === 'draft') {
    value.name = 'Rascunho sem nome';
    value.slug = `rascunho-${randomUUID().slice(0, 8)}`;
  }
  if (!value.name || !value.slug) throw new Error('Informe o nome do restaurante para publicar.');
  if (value.phone && !/^\+[1-9]\d{7,14}$/.test(value.phone.replace(/[\s()-]/g,''))) throw new Error('Telefone deve estar no padrão internacional, por exemplo +595981000000.');
  if (value.social_url && !/^https?:\/\//.test(value.social_url)) throw new Error('O link social deve começar com http:// ou https://.');
  const locationData = validateAndPrepareLocation(value, existing);
  const rawDwEnabled = value.dedicated_waiter_enabled ?? existing?.dedicated_waiter_enabled ?? 0;
  const dedicated_waiter_enabled = (rawDwEnabled === true || rawDwEnabled === 1 || rawDwEnabled === '1' || rawDwEnabled === 'true') ? 1 : 0;
  const rawDwPrice = value.dedicated_waiter_price !== undefined && value.dedicated_waiter_price !== '' && value.dedicated_waiter_price !== null
    ? Number(value.dedicated_waiter_price)
    : Number(existing?.dedicated_waiter_price || 0);
  if (!Number.isFinite(rawDwPrice) || rawDwPrice < 0) throw new Error('Valor do garçom exclusivo deve ser maior ou igual a zero.');
  const rawDwMax = value.dedicated_waiter_max_concurrent !== undefined && value.dedicated_waiter_max_concurrent !== '' && value.dedicated_waiter_max_concurrent !== null
    ? Number(value.dedicated_waiter_max_concurrent)
    : Number(existing?.dedicated_waiter_max_concurrent || 0);
  if (!Number.isInteger(rawDwMax) || rawDwMax < 0) throw new Error('Quantidade máxima simultânea de garçons exclusivos inválida.');
  const toFlag = (v, fallback = 0) => {
    if (v === undefined || v === null || v === '') return fallback ? 1 : 0;
    return (v === true || v === 1 || v === '1' || v === 'true') ? 1 : 0;
  };
  const accepts_corporate_events = toFlag(value.accepts_corporate_events, existing?.accepts_corporate_events ?? 0);
  const accepts_birthday_events = toFlag(value.accepts_birthday_events, existing?.accepts_birthday_events ?? 0);
  const accepts_group_events = toFlag(value.accepts_group_events, existing?.accepts_group_events ?? 0);
  const has_private_event_space = toFlag(value.has_private_event_space, existing?.has_private_event_space ?? 0);
  const events_fixed_menu_available = toFlag(value.events_fixed_menu_available, existing?.events_fixed_menu_available ?? 0);
  const rawEventsMax = value.events_max_capacity !== undefined && value.events_max_capacity !== '' && value.events_max_capacity !== null
    ? Number(value.events_max_capacity)
    : Number(existing?.events_max_capacity || 0);
  if (!Number.isInteger(rawEventsMax) || rawEventsMax < 0) throw new Error('Capacidade máxima para eventos inválida.');
  const events_notes = value.events_notes !== undefined
    ? (String(value.events_notes || '').trim().slice(0, 600) || null)
    : (existing?.events_notes ?? null);
  return {
    ...value,
    ...locationData,
    dedicated_waiter_enabled,
    dedicated_waiter_price: rawDwPrice,
    dedicated_waiter_max_concurrent: rawDwMax,
    accepts_corporate_events,
    accepts_birthday_events,
    accepts_group_events,
    has_private_event_space,
    events_max_capacity: rawEventsMax,
    events_fixed_menu_available,
    events_notes
  };
}
async function profile(id) {
  const restaurantRow = await db.prepare('SELECT * FROM restaurants WHERE id=?').get(id); if (!restaurantRow) return null;
  const { tablet_logout_pin_hash, ...restSafe } = restaurantRow;
  let activeWaitersCount = 0;
  try {
    const wc = await db.prepare('SELECT COUNT(*) AS cnt FROM waiters WHERE restaurant_id=? AND active=1').get(id);
    activeWaitersCount = Number(wc?.cnt || 0);
  } catch {}
  const restaurant = {
    ...restSafe,
    has_tablet_logout_pin: Boolean(tablet_logout_pin_hash),
    active_waiters_count: activeWaitersCount
  };
  const q = async (table, order='created_at') => await db.prepare(`SELECT * FROM ${table} WHERE restaurant_id=? ORDER BY ${order}`).all(id);
  const optionGroups=await db.prepare('SELECT g.*,c.name AS category_name FROM product_option_groups g JOIN product_categories c ON c.id=g.category_id AND c.restaurant_id=g.restaurant_id WHERE g.restaurant_id=? ORDER BY c.sort_order,g.sort_order,g.name').all(id);
  const optionValues=await db.prepare('SELECT v.* FROM product_option_values v JOIN product_option_groups g ON g.id=v.group_id WHERE g.restaurant_id=? ORDER BY g.sort_order,v.sort_order,v.name').all(id);
  return { restaurant, cuisines: await db.prepare('SELECT c.* FROM cuisines c JOIN restaurant_cuisines rc ON rc.cuisine_id=c.id WHERE rc.restaurant_id=? ORDER BY c.name').all(id), hours: await q('restaurant_hours','weekday, opens_at'), areas: await q('dining_areas','name'), tables: await q('restaurant_tables','table_code'), categories: await q('product_categories','sort_order, name'), products: await q('products','name'), images: await q('product_images','sort_order'), locationMedia: await q('restaurant_media','sort_order'), ingredientCategories: await q('restaurant_ingredient_categories','sort_order, name'), ingredients: await q('ingredients','name'), recipes: await q('recipe_items'), optionGroups, optionValues, amenities: await db.prepare('SELECT amenity_key, name, active FROM restaurant_amenities WHERE restaurant_id=? ORDER BY amenity_key').all(id), inclusionItems: await q('inclusion_items', 'sort_order, name'), productInclusions: await db.prepare('SELECT pi.* FROM product_inclusions pi JOIN products p ON p.id=pi.product_id WHERE p.restaurant_id=?').all(id), catalogImports:(await db.prepare('SELECT catalog_code FROM restaurant_catalog_imports WHERE restaurant_id=?').all(id)).map(item=>item.catalog_code) };
}
function completeness(p) {
  const missing=[]; const r=p.restaurant;
  if (!r.phone) missing.push('contato');
  if (!r.address && !r.formatted_address && !r.city) missing.push('localização');
  else if (r.lat != null && r.lng != null && !r.location_confirmed) missing.push('confirmação de localização');
  if (!p.cuisines.length) missing.push('especialidade'); if (!p.hours.length) missing.push('horários'); if (!p.tables.length) missing.push('mesas'); if (!p.products.length) missing.push('cardápio');
  return missing;
}
async function upsertAll(p, id) {
  const existing=id ? await db.prepare('SELECT * FROM restaurants WHERE id=?').get(id) : null;
  const rawPin = p.restaurant?.tablet_logout_pin != null ? String(p.restaurant.tablet_logout_pin).trim() : '';
  if (rawPin && !/^\d{4,6}$/.test(rawPin)) {
    throw new Error('O PIN de logout dos tablets deve ter entre 4 e 6 dígitos numéricos.');
  }
  const clearPin = p.restaurant?.clear_tablet_logout_pin === true;
  const nextPinHash = rawPin ? hashPassword(rawPin) : null;
  const r=normalizeRestaurant(p.restaurant || {}, existing);
  const restaurantId=existing ? id : randomUUID();
  if (r.dedicated_waiter_enabled === 1 && existing) {
    let activeWaitersCount = 0;
    try {
      const wc = await db.prepare('SELECT COUNT(*) AS cnt FROM waiters WHERE restaurant_id=? AND active=1').get(restaurantId);
      activeWaitersCount = Number(wc?.cnt || 0);
    } catch {}
    if (activeWaitersCount > 0 && r.dedicated_waiter_max_concurrent > activeWaitersCount) {
      throw new Error(`A quantidade máxima simultânea de garçons exclusivos (${r.dedicated_waiter_max_concurrent}) não pode ultrapassar os ${activeWaitersCount} garçons ativos cadastrados.`);
    }
  }
  const layoutUpload=p.layoutImageData ? await saveUpload(p.layoutImageData,'image') : null;
  if (layoutUpload && layoutUpload.mediaType!=='image') throw new Error('O layout do restaurante deve ser uma imagem.');
  validateMediaLimits(p.images || []);
  validateRestaurantMediaLimits(p.locationMedia || []);
  await validateReferences(p);
  const pending=[];
  if (r.status === 'published') {
    if (!r.phone) pending.push('contato'); if (!r.address && !r.formatted_address && !r.city) pending.push('localização');
    if (!(p.cuisines || []).length) pending.push('especialidade'); if (!(p.hours || []).length) pending.push('horários');
    if (!(p.tables || []).length) pending.push('mesas'); if (!(p.products || []).length) pending.push('cardápio');
  }
  const save=async () => {
    await db.transaction(async () => {
    await db.prepare(`INSERT INTO restaurants (
      id,slug,name,legal_name,phone,social_url,address,city,neighborhood,lat,lng,price_range,status,timezone,currency_code,
      country_code,country,administrative_area,district,street,street_number,address_complement,address_reference,postal_code,formatted_address,
      location_source,location_provider,geocoding_status,geocoding_confidence,location_confirmed,location_confirmed_at,location_confirmed_by,location_updated_at,
      dedicated_waiter_enabled,dedicated_waiter_price,dedicated_waiter_max_concurrent,
      accepts_corporate_events,accepts_birthday_events,accepts_group_events,has_private_event_space,events_max_capacity,events_fixed_menu_available,events_notes
    ) VALUES (
      @id,@slug,@name,@legal_name,@phone,@social_url,@address,@city,@neighborhood,@lat,@lng,@price_range,@status,@timezone,@currency_code,
      @country_code,@country,@administrative_area,@district,@street,@street_number,@address_complement,@address_reference,@postal_code,@formatted_address,
      @location_source,@location_provider,@geocoding_status,@geocoding_confidence,@location_confirmed,@location_confirmed_at,@location_confirmed_by,@location_updated_at,
      @dedicated_waiter_enabled,@dedicated_waiter_price,@dedicated_waiter_max_concurrent,
      @accepts_corporate_events,@accepts_birthday_events,@accepts_group_events,@has_private_event_space,@events_max_capacity,@events_fixed_menu_available,@events_notes
    ) ON CONFLICT(id) DO UPDATE SET
      slug=excluded.slug,name=excluded.name,legal_name=excluded.legal_name,phone=excluded.phone,social_url=excluded.social_url,
      address=excluded.address,city=excluded.city,neighborhood=excluded.neighborhood,lat=excluded.lat,lng=excluded.lng,
      price_range=excluded.price_range,status=excluded.status,timezone=excluded.timezone,currency_code=excluded.currency_code,
      country_code=excluded.country_code,country=excluded.country,administrative_area=excluded.administrative_area,district=excluded.district,
      street=excluded.street,street_number=excluded.street_number,address_complement=excluded.address_complement,address_reference=excluded.address_reference,
      postal_code=excluded.postal_code,formatted_address=excluded.formatted_address,location_source=excluded.location_source,location_provider=excluded.location_provider,
      geocoding_status=excluded.geocoding_status,geocoding_confidence=excluded.geocoding_confidence,location_confirmed=excluded.location_confirmed,
      location_confirmed_at=excluded.location_confirmed_at,location_confirmed_by=excluded.location_confirmed_by,location_updated_at=excluded.location_updated_at,
      dedicated_waiter_enabled=excluded.dedicated_waiter_enabled,dedicated_waiter_price=excluded.dedicated_waiter_price,dedicated_waiter_max_concurrent=excluded.dedicated_waiter_max_concurrent,
      accepts_corporate_events=excluded.accepts_corporate_events,accepts_birthday_events=excluded.accepts_birthday_events,accepts_group_events=excluded.accepts_group_events,
      has_private_event_space=excluded.has_private_event_space,events_max_capacity=excluded.events_max_capacity,
      events_fixed_menu_available=excluded.events_fixed_menu_available,events_notes=excluded.events_notes,
      updated_at=CURRENT_TIMESTAMP`).run({id:restaurantId, legal_name:null, phone:null, social_url:null, address:null, city:null, neighborhood:null, lat:null, lng:null, price_range:null, status:'draft', timezone:'America/Asuncion', currency_code:'PYG', dedicated_waiter_enabled:0, dedicated_waiter_price:0, dedicated_waiter_max_concurrent:0, accepts_corporate_events:0, accepts_birthday_events:0, accepts_group_events:0, has_private_event_space:0, events_max_capacity:0, events_fixed_menu_available:0, events_notes:null, ...r});
    if (layoutUpload) await db.prepare('UPDATE restaurants SET layout_image_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(layoutUpload.path,restaurantId);
    if (nextPinHash) {
      await db.prepare('UPDATE restaurants SET tablet_logout_pin_hash=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(nextPinHash, restaurantId);
    } else if (clearPin) {
      await db.prepare('UPDATE restaurants SET tablet_logout_pin_hash=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(restaurantId);
    }
    for (const table of ['recipe_items','product_images','restaurant_media']) await db.prepare(`DELETE FROM ${table} WHERE restaurant_id=?`).run(restaurantId);
    await db.prepare('DELETE FROM product_option_values WHERE group_id IN (SELECT id FROM product_option_groups WHERE restaurant_id=?)').run(restaurantId);
    const prevAreas = await db.prepare('SELECT id, name FROM dining_areas WHERE restaurant_id=?').all(restaurantId);
    const prevTables = await db.prepare('SELECT id, table_code, qr_code_token, pairing_code, draft_cart_json, current_status, current_reservation_id, assigned_waiter_name, allows_grouping FROM restaurant_tables WHERE restaurant_id=?').all(restaurantId);
    const prevById = new Map(prevTables.map(row => [row.id, row]));
    const prevByCode = new Map(prevTables.map(row => [String(row.table_code || '').trim().toLowerCase(), row]));
    const prevCategories = await db.prepare('SELECT id, name FROM product_categories WHERE restaurant_id=?').all(restaurantId);
    const prevProducts = await db.prepare('SELECT id, name, price, availability_status, preparation_time_target_min, prep_time_calibrated_min, prep_time_initial_min, prep_time_samples_count, prep_time_last_calibrated_at, manual_unit_cost, cost_source FROM products WHERE restaurant_id=?').all(restaurantId);
    const prevProdMap = new Map(prevProducts.map(pr => [pr.id, pr]));
    const prevProdByName = new Map(prevProducts.map(pr => [String(pr.name || '').trim().toLowerCase(), pr]));
    for (const table of ['product_option_groups','restaurant_hours','restaurant_cuisines','ingredients','restaurant_ingredient_categories']) await db.prepare(`DELETE FROM ${table} WHERE restaurant_id=?`).run(restaurantId);

    const resolvedAreas = (p.areas || []).map(a => ({ ...a, _resolvedId: a.id || randomUUID() }));
    const incomingAreaIds = new Set(resolvedAreas.map(a => a._resolvedId));
    const resolvedTables = (p.tables || []).map(t => {
      const prev = (t.id && prevById.get(t.id)) || prevByCode.get(String(t.table_code || '').trim().toLowerCase()) || null;
      return { ...t, _prev: prev, _resolvedId: t.id || prev?.id || randomUUID() };
    });
    const incomingTableIds = new Set(resolvedTables.map(t => t._resolvedId));
    const resolvedCategories = (p.categories || []).map(c => ({ ...c, _resolvedId: c.id || randomUUID() }));
    const incomingCatIds = new Set(resolvedCategories.map(c => c._resolvedId));
    const resolvedProducts = (p.products || []).map(product => {
      const prevProd = (product.id && prevProdMap.get(product.id)) || prevProdByName.get(String(product.name || '').trim().toLowerCase()) || null;
      return { ...product, _prevProd: prevProd, _resolvedId: product.id || prevProd?.id || randomUUID() };
    });
    const incomingProdIds = new Set(resolvedProducts.map(pr => pr._resolvedId));

    for (const prevProd of prevProducts) {
      if (incomingProdIds.has(prevProd.id)) continue;
      const inOrders = await db.prepare('SELECT 1 AS used FROM table_order_items WHERE product_id=? LIMIT 1').get(prevProd.id);
      if (inOrders) {
        await db.prepare("UPDATE products SET active=0, availability_status='unavailable', updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?").run(prevProd.id, restaurantId);
      } else {
        await db.prepare('DELETE FROM product_inclusions WHERE product_id=?').run(prevProd.id);
        await db.prepare('DELETE FROM products WHERE id=? AND restaurant_id=?').run(prevProd.id, restaurantId);
      }
    }
    for (const prevCat of prevCategories) {
      if (incomingCatIds.has(prevCat.id)) continue;
      await db.prepare('DELETE FROM product_categories WHERE id=? AND restaurant_id=? AND NOT EXISTS (SELECT 1 FROM products WHERE category_id=product_categories.id)').run(prevCat.id, restaurantId);
    }
    for (const prevTbl of prevTables) {
      if (incomingTableIds.has(prevTbl.id)) continue;
      const usedInOrder = await db.prepare('SELECT 1 AS used FROM table_orders WHERE table_id=? LIMIT 1').get(prevTbl.id);
      const usedInRes = usedInOrder || await db.prepare('SELECT 1 AS used FROM reservation_tables WHERE table_id=? LIMIT 1').get(prevTbl.id);
      const usedInSess = usedInRes || await db.prepare('SELECT 1 AS used FROM table_sessions WHERE table_id=? LIMIT 1').get(prevTbl.id);
      if (usedInSess) {
        await db.prepare('UPDATE restaurant_tables SET active=0, updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?').run(prevTbl.id, restaurantId);
      } else {
        await db.prepare('DELETE FROM restaurant_tables WHERE id=? AND restaurant_id=?').run(prevTbl.id, restaurantId);
      }
    }
    for (const prevArea of prevAreas) {
      if (incomingAreaIds.has(prevArea.id)) continue;
      await db.prepare('DELETE FROM dining_areas WHERE id=? AND restaurant_id=? AND NOT EXISTS (SELECT 1 FROM restaurant_tables WHERE area_id=dining_areas.id)').run(prevArea.id, restaurantId);
    }

    for (const c of p.cuisines || []) { const found=await db.prepare('SELECT id FROM cuisines WHERE id=? OR name=?').get(c.id||'', c.name||''); if(found) await db.prepare('INSERT INTO restaurant_cuisines (restaurant_id,cuisine_id) VALUES (?,?)').run(restaurantId,found.id); }
    for (const h of p.hours || []) await db.prepare('INSERT INTO restaurant_hours (id,restaurant_id,weekday,opens_at,closes_at,is_closed,notes) VALUES (?,?,?,?,?,?,?)').run(h.id||randomUUID(),restaurantId,Number(h.weekday),h.opens_at||null,h.closes_at||null,h.is_closed?1:0,h.notes||null);
    for (const a of resolvedAreas) {
      await db.prepare(`
        INSERT INTO dining_areas (id,restaurant_id,name,kind,climate_controlled,heated,active) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, kind=excluded.kind, climate_controlled=excluded.climate_controlled, heated=excluded.heated, active=excluded.active, updated_at=CURRENT_TIMESTAMP
      `).run(a._resolvedId,restaurantId,a.name,a.kind,a.climate_controlled?1:0,a.heated?1:0,a.active===false?0:1);
    }
    const areas=await qmap('dining_areas',restaurantId);
    for (const t of resolvedTables) {
      const prev = t._prev;
      const tableId = t._resolvedId;
      const slugCode = (t.table_code || 'mesa').toLowerCase().replace(/[^a-z0-9]/g, '-');
      const qrToken = t.qr_code_token || prev?.qr_code_token || `mesa-${slugCode}-${randomUUID().slice(0, 8)}`;
      const pairingCode = t.pairing_code || prev?.pairing_code || generatePairingCode(t.table_code);
      const draftCartJson = prev?.draft_cart_json ?? null;
      const currentStatus = prev?.current_status || 'available';
      const currentReservationId = prev?.current_reservation_id || null;
      const assignedWaiterName = prev?.assigned_waiter_name || null;
      const allowsGrouping = t.allows_grouping != null ? (t.allows_grouping ? 1 : 0) : (prev?.allows_grouping ?? 1);
      await db.prepare(`
        INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,table_type_id,capacity_min,capacity_max,accessible,active,layout_x,layout_y,notes,climate_controlled,heated,qr_code_token,pairing_code,draft_cart_json,current_status,current_reservation_id,assigned_waiter_name,allows_grouping)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET
          area_id=excluded.area_id, table_code=excluded.table_code, table_type_id=excluded.table_type_id,
          capacity_min=excluded.capacity_min, capacity_max=excluded.capacity_max, accessible=excluded.accessible,
          active=excluded.active, layout_x=excluded.layout_x, layout_y=excluded.layout_y, notes=excluded.notes,
          climate_controlled=excluded.climate_controlled, heated=excluded.heated, qr_code_token=excluded.qr_code_token,
          pairing_code=excluded.pairing_code, draft_cart_json=excluded.draft_cart_json,
          current_status=excluded.current_status, current_reservation_id=excluded.current_reservation_id,
          assigned_waiter_name=excluded.assigned_waiter_name, allows_grouping=excluded.allows_grouping,
          updated_at=CURRENT_TIMESTAMP
      `).run(tableId,restaurantId,t.area_id, t.table_code,t.table_type_id||null,Number(t.capacity_min||1),Number(t.capacity_max),t.accessible?1:0,t.active===false?0:1,t.layout_x??null,t.layout_y??null,t.notes||null,t.climate_controlled?1:0,t.heated?1:0,qrToken,pairingCode,draftCartJson,currentStatus,currentReservationId,assignedWaiterName,allowsGrouping);
    }
    for (const c of resolvedCategories) {
      await db.prepare(`
        INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, sort_order=excluded.sort_order, active=excluded.active, updated_at=CURRENT_TIMESTAMP
      `).run(c._resolvedId,restaurantId,c.name,Number(c.sort_order||0),c.active===false?0:1);
    }
    for (const product of resolvedProducts) {
      const prevProd = product._prevProd;
      const prodId = product._resolvedId;
      const manualCost = product.manual_unit_cost !== undefined ? product.manual_unit_cost : (prevProd?.manual_unit_cost ?? null);
      const costSource = product.cost_source !== undefined ? product.cost_source : (prevProd?.cost_source ?? null);
      const hasExistingPrep = prevProd && prevProd.preparation_time_target_min !== null && prevProd.preparation_time_target_min !== undefined;
      const incomingPrep = (product.preparation_time_target_min === '' || product.preparation_time_target_min === null || product.preparation_time_target_min === undefined)
        ? null
        : Number(product.preparation_time_target_min);
      const prepTarget = hasExistingPrep
        ? prevProd.preparation_time_target_min
        : (Number.isFinite(incomingPrep) ? Math.max(0, Math.min(240, Math.round(incomingPrep))) : null);
      const prepCalibrated = hasExistingPrep
        ? (prevProd.prep_time_calibrated_min ?? prevProd.preparation_time_target_min)
        : prepTarget;
      const prepInitial = hasExistingPrep
        ? (prevProd.prep_time_initial_min ?? prevProd.preparation_time_target_min)
        : prepTarget;
      const prepSamples = hasExistingPrep ? Number(prevProd.prep_time_samples_count || 0) : 0;
      const prepLastCal = hasExistingPrep ? (prevProd.prep_time_last_calibrated_at || null) : null;
      await db.prepare(`
        INSERT INTO products (id,restaurant_id,category_id,name,description,price,currency_code,preparation_time_target_min,prep_time_calibrated_min,prep_time_initial_min,prep_time_samples_count,prep_time_last_calibrated_at,availability_status,active,sales_count,allows_inclusions,is_beverage,beverage_type,manual_unit_cost,cost_source)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET
          category_id=excluded.category_id, name=excluded.name, description=excluded.description, price=excluded.price,
          currency_code=excluded.currency_code, preparation_time_target_min=excluded.preparation_time_target_min,
          prep_time_calibrated_min=excluded.prep_time_calibrated_min, prep_time_initial_min=excluded.prep_time_initial_min,
          prep_time_samples_count=excluded.prep_time_samples_count, prep_time_last_calibrated_at=excluded.prep_time_last_calibrated_at,
          availability_status=excluded.availability_status, active=excluded.active, sales_count=excluded.sales_count,
          allows_inclusions=excluded.allows_inclusions, is_beverage=excluded.is_beverage, beverage_type=excluded.beverage_type,
          manual_unit_cost=excluded.manual_unit_cost, cost_source=excluded.cost_source, updated_at=CURRENT_TIMESTAMP
      `).run(
        prodId,
        restaurantId,
        product.category_id,
        product.name,
        product.description||null,
        Number(product.price),
        product.currency_code||r.currency_code||'PYG',
        prepTarget,
        prepCalibrated,
        prepInitial,
        prepSamples,
        prepLastCal,
        product.availability_status||'available',
        product.active===false?0:1,
        Number(product.sales_count||0),
        product.allows_inclusions ? 1 : 0,
        product.is_beverage ? 1 : 0,
        product.beverage_type || null,
        manualCost,
        costSource
      );
      if (Array.isArray(product.inclusion_ids)) {
        await db.prepare('DELETE FROM product_inclusions WHERE product_id=?').run(prodId);
        for (const incId of product.inclusion_ids) {
          await db.prepare('INSERT OR IGNORE INTO product_inclusions (product_id, inclusion_id) VALUES (?,?)').run(prodId, incId);
        }
      }
    }
    if (Array.isArray(p.inclusionItems)) {
      for (const inc of p.inclusionItems) {
        await db.prepare('INSERT INTO inclusion_items (id,restaurant_id,name,price_pyg,applies_to,active,sort_order) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, price_pyg=excluded.price_pyg, applies_to=excluded.applies_to, active=excluded.active, sort_order=excluded.sort_order').run(inc.id||randomUUID(),restaurantId,inc.name,Number(inc.price_pyg||0),inc.applies_to||'both',inc.active===false?0:1,Number(inc.sort_order||0));
      }
    }
    if (Array.isArray(p.productInclusions)) {
      for (const pi of p.productInclusions) {
        await db.prepare('INSERT OR IGNORE INTO product_inclusions (product_id, inclusion_id) VALUES (?,?)').run(pi.product_id, pi.inclusion_id);
      }
    }
    for (const group of p.optionGroups || []) await db.prepare('INSERT INTO product_option_groups (id,restaurant_id,category_id,name,required,sort_order) VALUES (?,?,?,?,?,?)').run(group.id||randomUUID(),restaurantId,group.category_id,group.name,group.required?1:0,Number(group.sort_order||0));
    for (const value of p.optionValues || []) await db.prepare('INSERT INTO product_option_values (id,group_id,name,description,price_delta_pyg,sort_order,active) VALUES (?,?,?,?,?,?,?)').run(value.id||randomUUID(),value.group_id,value.name,value.description||null,Number(value.price_delta_pyg||0),Number(value.sort_order||0),value.active===false?0:1);
    for (const category of p.ingredientCategories || []) await db.prepare('INSERT INTO restaurant_ingredient_categories (id,restaurant_id,name,sort_order,active,source_category_id) VALUES (?,?,?,?,?,?)').run(category.id||randomUUID(),restaurantId,category.name,Number(category.sort_order||0),category.active===false?0:1,category.source_category_id||null);
    for (const ing of p.ingredients || []) {
      const purchasePrice = ing.purchase_price_pyg === '' || ing.purchase_price_pyg == null ? null : Number(ing.purchase_price_pyg);
      if (purchasePrice != null && (!Number.isFinite(purchasePrice) || purchasePrice < 0)) throw new Error('O custo de compra em PYG deve ser um valor positivo.');
      await db.prepare('INSERT INTO ingredients (id,restaurant_id,name,unit,active,notes,catalog_code,category_id,restaurant_category_id,specification,purchase_unit,content_quantity,content_unit,purchase_price_pyg) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(ing.id||randomUUID(),restaurantId,ing.name,ing.unit,ing.active===false?0:1,ing.notes||null,ing.catalog_code||null,ing.category_id||null,ing.restaurant_category_id||null,ing.specification||null,ing.purchase_unit||null,ing.content_quantity===''||ing.content_quantity==null?null:Number(ing.content_quantity),ing.content_unit||null,purchasePrice);
    }
    for (const image of p.images || []) {
      const uploaded = image.upload_data ? await saveUpload(image.upload_data, image.media_type) : null;
      const mediaType = uploaded?.mediaType || image.media_type || 'image';
      if (!['image','video'].includes(mediaType)) throw new Error('Tipo de mídia inválido.');
      const url = uploaded?.path || image.image_url;
      if (!url) throw new Error('Informe uma URL ou selecione um arquivo para a mídia.');
      await db.prepare('INSERT INTO product_images (id,restaurant_id,product_id,image_url,image_type,moderation_status,sort_order,is_primary,media_type) VALUES (?,?,?,?,?,?,?,?,?)').run(image.id||randomUUID(),restaurantId,image.product_id,url,image.image_type||'official',image.moderation_status||'approved',Number(image.sort_order||0),image.is_primary&&mediaType==='image'?1:0,mediaType);
    }
    for (const media of p.locationMedia || []) {
      const uploaded=media.upload_data ? await saveUpload(media.upload_data,media.media_type) : null;
      const mediaType=uploaded?.mediaType || media.media_type || 'image';
      if (!['image','video'].includes(mediaType)) throw new Error('Tipo de mídia do local inválido.');
      const url=uploaded?.path || media.media_url;
      if (!url) throw new Error('Selecione um arquivo para a mídia do local.');
      await db.prepare('INSERT INTO restaurant_media (id,restaurant_id,media_url,media_type,sort_order) VALUES (?,?,?,?,?)').run(media.id||randomUUID(),restaurantId,url,mediaType,Number(media.sort_order||0));
    }
    for (const item of p.recipes || []) await db.prepare('INSERT INTO recipe_items (id,restaurant_id,product_id,ingredient_id,option_group,quantity,kind,extra_price,notes) VALUES (?,?,?,?,?,?,?,?,?)').run(item.id||randomUUID(),restaurantId,item.product_id,item.ingredient_id,item.option_group||null,Number(item.quantity),item.kind||'fixed',Number(item.extra_price||0),item.notes||null);
    if (p.amenities !== undefined) {
      await upsertRestaurantAmenities(db, restaurantId, p.amenities);
    }
    });
  }; await save();
  try {
    await seedRestaurantBiDefaults(db, restaurantId);
    const savedProds = await db.prepare('SELECT id, price, currency_code, availability_status FROM products WHERE restaurant_id=?').all(restaurantId);
    for (const sp of savedProds) {
      await recordProductPriceHistory(db, restaurantId, sp.id, sp.price, sp.currency_code || 'PYG', 'admin');
    }
  } catch (biErr) { console.warn('[BI upsertAll]', biErr.message); }
  return {...(await profile(restaurantId)), pending};
}
async function qmap(table,id) { return await db.prepare(`SELECT * FROM ${table} WHERE restaurant_id=?`).all(id); }
function isOpenNow(hours, timezone) {
  if (!hours.length) return null;
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:timezone||'America/Asuncion',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
  const part=type=>parts.find(item=>item.type===type)?.value;
  const today={Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6,Sun:7}[part('weekday')]; const yesterday=today===1?7:today-1; const now=`${part('hour')}:${part('minute')}`;
  for (const shift of hours) {
    if (shift.is_closed || !shift.opens_at || !shift.closes_at) continue;
    const overnight=shift.closes_at<shift.opens_at;
    if (shift.weekday===today && (overnight ? now>=shift.opens_at : now>=shift.opens_at && now<shift.closes_at)) return true;
    if (shift.weekday===yesterday && overnight && now<shift.closes_at) return true;
  }
  return false;
}
async function publicRestaurants(params) {
  const queryRaw = (params.get('q') || '').trim();
  const text = slugify(queryRaw);
  const city = slugify(params.get('city') || '');
  const neighborhood = slugify(params.get('neighborhood') || '');
  const cuisineSlugs = (params.get('cuisines') || '').split(',').map(slugify).filter(Boolean);
  const pulseFilter = params.get('pulse') || '';
  const eventTypeFilter = String(params.get('event_type') || '').trim().toLowerCase();
  const minEventCapacity = Math.max(0, parseInt(params.get('min_event_capacity') || '0', 10) || 0);
  const dedicatedWaiterOnly = ['1', 'true', 'yes'].includes(String(params.get('dedicated_waiter') || '').toLowerCase());
  const kidsAreaOnly = ['1', 'true', 'yes'].includes(String(params.get('kids_area') || '').toLowerCase());
  const petFriendlyOnly = ['1', 'true', 'yes'].includes(String(params.get('pet_friendly') || '').toLowerCase());
  const experienceSlug = normalizeExperienceSlug(params.get('experience') || '');
  const minExpScore = Number(params.get('min_experience_score') || '0') || 0;
  const queryDate = params.get('date') || null;
  const queryTime = params.get('time') || null;
  const queryGuests = parseInt(params.get('guests') || '2', 10);
  const lat = parseNumericCoordinate(params.get('lat'));
  const lng = parseNumericCoordinate(params.get('lng'));
  const hasOrigin = lat !== null && lng !== null && isValidCoordinatePair(lat, lng);
  const rawRadius = parseNumericCoordinate(params.get('radius_km'));
  const radiusKm = rawRadius !== null && rawRadius > 0 ? rawRadius : null;
  const bbox = hasOrigin && radiusKm ? getBoundingBox(lat, lng, radiusKm) : null;

  const all = await db.prepare("SELECT id,name,slug,city,neighborhood,country_code,country,administrative_area,formatted_address,price_range,currency_code,lat,lng,location_confirmed,timezone,dedicated_waiter_enabled,dedicated_waiter_price,dedicated_waiter_max_concurrent,accepts_corporate_events,accepts_birthday_events,accepts_group_events,has_private_event_space,events_max_capacity,events_fixed_menu_available,events_notes FROM restaurants WHERE status='published'").all();
  const sortMode = String(params.get('sort') || '').trim().toLowerCase();
  const cuisinesByRest = new Map();
  const hoursByRest = new Map();
  const coverByRest = new Map();
  const amenitiesByRest = new Map();
  const waiterCountByRest = new Map();
  const productsByRest = new Map();
  let ratingsByRest = new Map();

  if (all.length > 0) {
    const restIds = all.map(r => r.id);
    const placeholders = restIds.map(() => '?').join(',');
    const [cuisineRows, hourRows, coverRows, amenityRowsAll, waiterRows, productRows, loadedRatings] = await Promise.all([
      db.prepare(`SELECT rc.restaurant_id, c.name, c.slug FROM cuisines c JOIN restaurant_cuisines rc ON rc.cuisine_id=c.id WHERE rc.restaurant_id IN (${placeholders}) ORDER BY c.name`).all(...restIds),
      db.prepare(`SELECT restaurant_id, weekday, opens_at, closes_at, is_closed FROM restaurant_hours WHERE restaurant_id IN (${placeholders})`).all(...restIds),
      db.prepare(`SELECT restaurant_id, media_url FROM restaurant_media WHERE restaurant_id IN (${placeholders}) AND media_type='image' ORDER BY restaurant_id, sort_order, created_at`).all(...restIds),
      db.prepare(`SELECT restaurant_id, amenity_key, name FROM restaurant_amenities WHERE restaurant_id IN (${placeholders}) AND active=1 ORDER BY amenity_key`).all(...restIds),
      db.prepare(`SELECT restaurant_id, COUNT(*) AS cnt FROM waiters WHERE restaurant_id IN (${placeholders}) AND active=1 GROUP BY restaurant_id`).all(...restIds).catch(() => []),
      db.prepare(`
        SELECT p.restaurant_id, p.id, p.name, p.description, p.price, p.currency_code, p.sales_count, c.name AS category_name,
          (SELECT pi.image_url FROM product_images pi WHERE pi.product_id=p.id AND pi.media_type='image' AND pi.moderation_status='approved' ORDER BY pi.is_primary DESC, pi.sort_order LIMIT 1) AS image_url
        FROM products p
        JOIN product_categories c ON c.id=p.category_id AND c.restaurant_id=p.restaurant_id
        WHERE p.restaurant_id IN (${placeholders}) AND p.active=1
        ORDER BY p.sales_count DESC, p.name ASC
      `).all(...restIds),
      getRestaurantRatingsMap(db, restIds)
    ]);
    ratingsByRest = loadedRatings;

    for (const row of cuisineRows) {
      if (!cuisinesByRest.has(row.restaurant_id)) cuisinesByRest.set(row.restaurant_id, []);
      cuisinesByRest.get(row.restaurant_id).push({ name: row.name, slug: row.slug });
    }
    for (const row of hourRows) {
      if (!hoursByRest.has(row.restaurant_id)) hoursByRest.set(row.restaurant_id, []);
      hoursByRest.get(row.restaurant_id).push(row);
    }
    for (const row of coverRows) {
      if (!coverByRest.has(row.restaurant_id)) coverByRest.set(row.restaurant_id, row.media_url);
    }
    for (const row of amenityRowsAll) {
      if (!amenitiesByRest.has(row.restaurant_id)) amenitiesByRest.set(row.restaurant_id, []);
      amenitiesByRest.get(row.restaurant_id).push({ amenity_key: row.amenity_key, name: row.name });
    }
    for (const row of waiterRows) {
      waiterCountByRest.set(row.restaurant_id, Number(row.cnt || 0));
    }
    for (const row of productRows) {
      if (!productsByRest.has(row.restaurant_id)) productsByRest.set(row.restaurant_id, []);
      productsByRest.get(row.restaurant_id).push(row);
    }
  }

  const items = await Promise.all(all.map(async restaurant => {
    const cuisines = cuisinesByRest.get(restaurant.id) || [];
    const hours = hoursByRest.get(restaurant.id) || [];
    const coverUrl = coverByRest.get(restaurant.id) || null;
    const amenityRows = amenitiesByRest.get(restaurant.id) || [];
    const amenityKeys = amenityRows.map(a => a.amenity_key);
    const activeWaitersCnt = waiterCountByRest.get(restaurant.id) || 0;
    const dedicatedWaiterAvailable = Boolean(
      Number(restaurant.dedicated_waiter_enabled || 0) === 1 &&
      Math.min(Number(restaurant.dedicated_waiter_max_concurrent || 0), activeWaitersCnt) > 0
    );
    const hasCoords = restaurant.lat !== null && restaurant.lng !== null && isValidCoordinatePair(restaurant.lat, restaurant.lng);
    const { timezone, ...rest } = restaurant;

    const allProducts = productsByRest.get(restaurant.id) || [];

    let matchedProducts = [];
    let nameOrCuisineMatches = false;

    if (text) {
      nameOrCuisineMatches = slugify(restaurant.name).includes(text) || cuisines.some(c => slugify(c.name).includes(text));
      matchedProducts = allProducts.filter(p => {
        const pSlug = slugify(p.name);
        const descSlug = slugify(p.description || '');
        const catSlug = slugify(p.category_name || '');
        return pSlug.includes(text) || descSlug.includes(text) || catSlug.includes(text);
      });
      if (nameOrCuisineMatches || matchedProducts.length > 0) {
        await trackPulseMetric(restaurant.id, 'searches_matched', 1);
      }
    }

    const displayedProducts = text && matchedProducts.length > 0 ? matchedProducts : allProducts.slice(0, 8);
    const pulse = await calculateRestaurantPulse(restaurant.id, queryDate, queryTime, queryGuests);
    const expProfile = await getRestaurantExperienceProfile(db, restaurant.id, pulse);
    const experience_match = experienceSlug ? (expProfile.find(e => e.slug === experienceSlug) || null) : null;
    const dist = hasOrigin && hasCoords ? calculateDistanceKm(lat, lng, restaurant.lat, restaurant.lng) : null;
    const rRatingPack = ratingsByRest.get(restaurant.id) || { restaurant: null, service: null };
    const rRating = rRatingPack.restaurant || { avg: null, count: 0, total_count: 0, band: getRatingBand(null, 0) };
    const sRating = rRatingPack.service || { avg: null, count: 0, total_count: 0, band: getRatingBand(null, 0) };

    return {
      ...rest,
      cuisines: cuisines.map(item => item.name),
      cuisine_slugs: cuisines.map(item => item.slug),
      cover_url: coverUrl,
      open_now: isOpenNow(hours, timezone),
      distance_km: dist !== null ? Math.round(dist * 10) / 10 : null,
      matched_dishes: toBasicDishList(displayedProducts),
      matched_dish_count: text ? matchedProducts.length : 0,
      menu_price_visibility: 'table_only',
      has_query_match: !text || nameOrCuisineMatches || matchedProducts.length > 0,
      amenities: amenityRows,
      amenity_keys: amenityKeys,
      dedicated_waiter_available: dedicatedWaiterAvailable,
      rating_avg: rRating.avg,
      rating_count: rRating.count,
      rating_total_count: rRating.total_count,
      rating_band: rRating.band,
      service_rating_avg: sRating.avg,
      service_rating_count: sRating.count,
      service_rating_band: sRating.band,
      pulse,
      experience_scores: expProfile.slice(0, 4).map(({ slug, name, score, classification, confidence }) => ({ slug, name, score, classification, confidence })),
      experience_match
    };
  }));

  const filtered = items.filter(item => {
    if (!item.has_query_match) return false;
    if (city && slugify(item.city || '') !== city) return false;
    if (neighborhood && slugify(item.neighborhood || '') !== neighborhood) return false;
    if (bbox) {
      if (item.lat === null || item.lng === null || item.distance_km === null) return false;
      if (item.lat < bbox.minLat || item.lat > bbox.maxLat || item.lng < bbox.minLng || item.lng > bbox.maxLng) return false;
      if (item.distance_km > radiusKm) return false;
    }
    if (cuisineSlugs.length && !cuisineSlugs.some(slug => item.cuisine_slugs.includes(slug))) return false;
    if (pulseFilter) {
      if (pulseFilter === 'tranquilo' && item.pulse?.status_code !== 'tranquilo') return false;
      if (pulseFilter === 'moderado' && item.pulse?.status_code !== 'moderado') return false;
      if (pulseFilter === 'intenso' && item.pulse?.status_code !== 'intenso') return false;
      if (pulseFilter === 'alta_demanda' && item.pulse?.status_code !== 'alta_demanda') return false;
      if (pulseFilter === 'open_now' && !item.pulse?.is_open) return false;
      if (pulseFilter === 'available_tables' && (!item.pulse || item.pulse.available_tables_count <= 0)) return false;
    }
    if (experienceSlug) {
      const requiredScore = minExpScore > 0 ? minExpScore : 50;
      if (!item.experience_match || Number(item.experience_match.score || 0) < requiredScore) return false;
    }
    if (eventTypeFilter === 'corporate' && Number(item.accepts_corporate_events || 0) !== 1) return false;
    if (eventTypeFilter === 'birthday' && Number(item.accepts_birthday_events || 0) !== 1) return false;
    if (eventTypeFilter === 'group' && Number(item.accepts_group_events || 0) !== 1) return false;
    if (eventTypeFilter === 'private_space' && Number(item.has_private_event_space || 0) !== 1) return false;
    if (minEventCapacity > 0 && Number(item.events_max_capacity || 0) < minEventCapacity) return false;
    if (dedicatedWaiterOnly && !item.dedicated_waiter_available) return false;
    if (kidsAreaOnly && !item.amenity_keys.includes('kids_area')) return false;
    if (petFriendlyOnly && !item.amenity_keys.includes('pet_friendly')) return false;
    return true;
  });

  filtered.sort((a, b) => {
    if (sortMode === 'best_rated') {
      const aHas = a.rating_count > 0 && a.rating_avg !== null;
      const bHas = b.rating_count > 0 && b.rating_avg !== null;
      if (aHas !== bHas) return bHas ? 1 : -1;
      if (aHas && bHas) {
        if (b.rating_avg !== a.rating_avg) return b.rating_avg - a.rating_avg;
        if (b.rating_count !== a.rating_count) return b.rating_count - a.rating_count;
      }
      return a.name.localeCompare(b.name);
    }
    if (experienceSlug) {
      const expDiff = (b.experience_match?.score ?? 0) - (a.experience_match?.score ?? 0);
      if (expDiff !== 0) return expDiff;
    }
    if (text) {
      const matchScoreA = (slugify(a.name).includes(text) ? 100 : 0) + a.matched_dish_count;
      const matchScoreB = (slugify(b.name).includes(text) ? 100 : 0) + b.matched_dish_count;
      if (matchScoreA !== matchScoreB) return matchScoreB - matchScoreA;
    }
    return hasOrigin
      ? ((a.distance_km ?? Infinity) - (b.distance_km ?? Infinity) || a.name.localeCompare(b.name))
      : a.name.localeCompare(b.name);
  });

  const cities = [...new Set(items.map(item => item.city).filter(Boolean))].sort();
  const neighborhoods = [...new Set(items.filter(item => item.neighborhood && (!city || slugify(item.city || '') === city)).map(item => item.neighborhood))].sort();
  return {
    restaurants: filtered.map(({ cuisine_slugs, has_query_match, ...item }) => item),
    filters: {
      cities,
      neighborhoods,
      cuisines: await db.prepare('SELECT name,slug FROM cuisines ORDER BY name').all(),
      experiences: await getActiveExperienceTypes(db),
      pulse_options: [
        { key: '', label: 'Todos os movimentos' },
        { key: 'tranquilo', label: 'Tranquilo (0% a 25%)' },
        { key: 'moderado', label: 'Moderado (25% a 50%)' },
        { key: 'intenso', label: 'Intenso (50% a 80%)' },
        { key: 'alta_demanda', label: 'Alta demanda (80% a 100%)' },
        { key: 'available_tables', label: 'Com mesas disponíveis' },
        { key: 'open_now', label: 'Aberto agora' }
      ]
    },
    total: filtered.length
  };
}
async function buildMenuForRestaurant(restaurantId) {
  const [categories, products, images, productInclusionRows, productRatingsMap] = await Promise.all([
    db.prepare('SELECT id,name,sort_order FROM product_categories WHERE restaurant_id=? AND active=1 ORDER BY sort_order,name').all(restaurantId),
    db.prepare('SELECT id,category_id,name,description,price,currency_code,sales_count,availability_status,allows_inclusions,is_beverage,beverage_type,preparation_time_target_min,prep_time_calibrated_min FROM products WHERE restaurant_id=? AND active=1 ORDER BY sales_count DESC, name').all(restaurantId),
    db.prepare(`
      SELECT id, product_id,
             CASE WHEN substr(image_url, 1, 5) = 'data:' THEN NULL ELSE image_url END AS direct_url,
             CASE WHEN substr(image_url, 1, 5) = 'data:' THEN 1 ELSE 0 END AS is_data_url,
             is_primary
      FROM product_images
      WHERE restaurant_id=? AND media_type='image' AND moderation_status='approved'
      ORDER BY is_primary DESC, sort_order
    `).all(restaurantId),
    db.prepare(`
      SELECT pi.product_id, i.id, i.name, i.price_pyg, i.applies_to
      FROM product_inclusions pi
      JOIN inclusion_items i ON i.id=pi.inclusion_id
      WHERE i.restaurant_id=? AND i.active=1
      ORDER BY i.sort_order, i.name
    `).all(restaurantId),
    getProductRatingsMap(db, restaurantId)
  ]);

  const inclusionsByProduct = new Map();
  for (const row of productInclusionRows) {
    if (!inclusionsByProduct.has(row.product_id)) inclusionsByProduct.set(row.product_id, []);
    inclusionsByProduct.get(row.product_id).push({
      id: row.id,
      name: row.name,
      price_pyg: row.price_pyg,
      applies_to: row.applies_to
    });
  }

  const imagesByProduct = new Map();
  for (const image of images) {
    const resolvedUrl = image.is_data_url ? `/api/public/product-images/${image.id}` : image.direct_url;
    if (!resolvedUrl) continue;
    if (!imagesByProduct.has(image.product_id)) imagesByProduct.set(image.product_id, []);
    const list = imagesByProduct.get(image.product_id);
    if (!list.includes(resolvedUrl)) list.push(resolvedUrl);
  }

  return categories.map(category => {
    const catProducts = products.filter(product => product.category_id === category.id);
    return {
      id: category.id,
      name: category.name,
      sort_order: Number(category.sort_order ?? 0),
      is_beverage: Boolean(catProducts.some(p => p.is_beverage)),
      products: catProducts.map(product => {
        const productImages = imagesByProduct.get(product.id) || [];
        const rawPrep = product.prep_time_calibrated_min ?? product.preparation_time_target_min;
        const prepNum = Number(rawPrep);
        const preparationTimeMin = Number.isFinite(prepNum) && prepNum > 0 ? Math.round(prepNum) : null;
        const pr = productRatingsMap.get(product.id) || { avg: null, count: 0, total_count: 0, band: getRatingBand(null, 0) };
        return {
          id: product.id,
          name: product.name,
          description: product.description,
          price: product.price,
          currency_code: product.currency_code,
          sales_count: product.sales_count,
          available: product.availability_status === 'available',
          allows_inclusions: Boolean(product.allows_inclusions),
          is_beverage: Boolean(product.is_beverage),
          beverage_type: product.beverage_type || null,
          inclusions: inclusionsByProduct.get(product.id) || [],
          image_url: productImages[0] || null,
          images: productImages,
          preparation_time_min: preparationTimeMin,
          rating_avg: pr.avg,
          rating_count: pr.count,
          rating_band: pr.band
        };
      })
    };
  }).filter(category => category.products.length);
}

async function publicRestaurantDetail(slug, { menuMode = 'basic' } = {}) {
  const r=await db.prepare("SELECT id,name,slug,phone,social_url,address,city,neighborhood,country_code,country,administrative_area,district,street,street_number,address_complement,address_reference,postal_code,formatted_address,location_confirmed,lat,lng,price_range,currency_code,timezone,layout_image_url,dedicated_waiter_enabled,dedicated_waiter_price,dedicated_waiter_max_concurrent,accepts_corporate_events,accepts_birthday_events,accepts_group_events,has_private_event_space,events_max_capacity,events_fixed_menu_available,events_notes FROM restaurants WHERE slug=? AND status='published'").get(slug);
  if (!r) return null;
  const id=r.id;
  await runCleaningSweep(id);
  const hours=await db.prepare('SELECT weekday,opens_at,closes_at,is_closed,notes FROM restaurant_hours WHERE restaurant_id=? ORDER BY weekday,opens_at').all(id);
  const {id:_id,timezone,...publicData}=r;
  const fullMenu = await buildMenuForRestaurant(id);
  const visibleMenu = menuMode === 'pre_reservation'
    ? toPreReservationMenu(fullMenu)
    : (menuMode === 'reservation_guest' ? toReservationGuestMenu(fullMenu) : toBasicMenu(fullMenu));

  const pulse = await calculateRestaurantPulse(id);
  const experience_profile = await getRestaurantExperienceProfile(db, id, pulse);
  const dedicated_waiter = await computeDedicatedWaiterAvailability(db, id);
  const ratingsMap = await getRestaurantRatingsMap(db, [id]);
  const rPack = ratingsMap.get(id) || { restaurant: null, service: null };
  const rRating = rPack.restaurant || { avg: null, count: 0, total_count: 0, band: getRatingBand(null, 0) };
  const sRating = rPack.service || { avg: null, count: 0, total_count: 0, band: getRatingBand(null, 0) };

  return {...publicData,
    id,
    pulse,
    dedicated_waiter,
    experience_profile,
    rating_avg: rRating.avg,
    rating_count: rRating.count,
    rating_total_count: rRating.total_count,
    rating_band: rRating.band,
    service_rating_avg: sRating.avg,
    service_rating_count: sRating.count,
    service_rating_band: sRating.band,
    cuisines:(await db.prepare('SELECT c.name FROM cuisines c JOIN restaurant_cuisines rc ON rc.cuisine_id=c.id WHERE rc.restaurant_id=? ORDER BY c.name').all(id)).map(item=>item.name),
    open_now:isOpenNow(hours,timezone), hours,
    amenities: await db.prepare("SELECT amenity_key, name, icon_key, description, is_free FROM restaurant_amenities WHERE restaurant_id=? AND active=1 ORDER BY name").all(id),
    special_resources: await db.prepare("SELECT id, resource_key, name, total_quantity FROM special_resources WHERE restaurant_id=? AND active=1 ORDER BY name").all(id),
    media:await db.prepare('SELECT media_url,media_type FROM restaurant_media WHERE restaurant_id=? ORDER BY sort_order,created_at').all(id),
    areas:await db.prepare("SELECT a.name,a.kind,a.climate_controlled,a.heated,(SELECT COUNT(*) FROM restaurant_tables t WHERE t.area_id=a.id AND t.restaurant_id=a.restaurant_id AND t.active=1) AS table_count,(SELECT COALESCE(SUM(t.capacity_max),0) FROM restaurant_tables t WHERE t.area_id=a.id AND t.restaurant_id=a.restaurant_id AND t.active=1) AS seats FROM dining_areas a WHERE a.restaurant_id=? AND a.active=1 ORDER BY a.name").all(id),
    table_types:await db.prepare("SELECT COALESCE(tt.name,'Mesa padrão') AS name,COUNT(*) AS count,MAX(t.capacity_max) AS capacity FROM restaurant_tables t LEFT JOIN table_types tt ON tt.id=t.table_type_id WHERE t.restaurant_id=? AND t.active=1 GROUP BY tt.id ORDER BY name").all(id),
    tables:await db.prepare("SELECT t.id, t.table_code, t.layout_x, t.layout_y, t.capacity_min, t.capacity_max, t.table_type_id, t.climate_controlled, t.heated, t.allows_grouping, t.current_status, t.qr_code_token, tt.icon_key, tt.name AS type_name, a.name AS area_name, a.kind AS area_kind FROM restaurant_tables t LEFT JOIN table_types tt ON tt.id=t.table_type_id LEFT JOIN dining_areas a ON a.id=t.area_id WHERE t.restaurant_id=? AND t.active=1 ORDER BY t.table_code").all(id),
    menu: visibleMenu,
    menu_price_visibility: menuMode === 'pre_reservation' ? 'pre_reservation' : 'table_only',
    inclusion_items: [],
    option_groups: [],
    pizza_catalog: pizzaConfiguratorCatalog
  };
}
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.webmanifest':'application/manifest+json; charset=utf-8','.json':'application/json; charset=utf-8','.bin':'application/octet-stream','.svg':'image/svg+xml','.ico':'image/x-icon','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.gif':'image/gif','.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime'};

// --- MOTOR KDS: ESTAÇÕES, ROTEAMENTO, CURSOS E TAREFAS ---
async function seedDefaultKdsStations(restaurantId) {
  const defaults = [
    { code: 'hot_kitchen', name: 'Cozinha Quente', is_expo: 0, sort_order: 1 },
    { code: 'grill', name: 'Grelha / Parrilla', is_expo: 0, sort_order: 2 },
    { code: 'fryer', name: 'Fritura', is_expo: 0, sort_order: 3 },
    { code: 'cold_kitchen', name: 'Cozinha Fria / Saladas', is_expo: 0, sort_order: 4 },
    { code: 'pizza', name: 'Forno / Pizzaria', is_expo: 0, sort_order: 5 },
    { code: 'bar', name: 'Bar & Bebidas', is_expo: 0, sort_order: 6 },
    { code: 'desserts', name: 'Sobremesas', is_expo: 0, sort_order: 7 },
    { code: 'expo', name: 'Expedição / Passe (Expo)', is_expo: 1, sort_order: 8 }
  ];

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO kds_stations (id, restaurant_id, code, name, is_expo, sort_order, active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `);

  for (const s of defaults) {
    await stmt.run(randomUUID(), restaurantId, s.code, s.name, s.is_expo, s.sort_order);
  }

  const existingRules = await db.prepare('SELECT COUNT(*) AS c FROM kds_routing_rules WHERE restaurant_id=?').get(restaurantId);
  if (!existingRules || existingRules.c === 0) {
    const hotStation = await db.prepare("SELECT id FROM kds_stations WHERE restaurant_id=? AND code='hot_kitchen'").get(restaurantId);
    const barStation = await db.prepare("SELECT id FROM kds_stations WHERE restaurant_id=? AND code='bar'").get(restaurantId);
    const grillStation = await db.prepare("SELECT id FROM kds_stations WHERE restaurant_id=? AND code='grill'").get(restaurantId);
    const pizzaStation = await db.prepare("SELECT id FROM kds_stations WHERE restaurant_id=? AND code='pizza'").get(restaurantId);
    const dessertStation = await db.prepare("SELECT id FROM kds_stations WHERE restaurant_id=? AND code='desserts'").get(restaurantId);
    const coldStation = await db.prepare("SELECT id FROM kds_stations WHERE restaurant_id=? AND code='cold_kitchen'").get(restaurantId);

    if (hotStation) {
      await db.prepare(`
        INSERT INTO kds_routing_rules (id, restaurant_id, station_id, is_default)
        VALUES (?, ?, ?, 1)
      `).run(randomUUID(), restaurantId, hotStation.id);
    }

    const categories = await db.prepare('SELECT id, name FROM product_categories WHERE restaurant_id=?').all(restaurantId);
    for (const cat of categories) {
      const lower = cat.name.toLowerCase();
      let targetId = null;
      if (lower.includes('bebida') || lower.includes('drink') || lower.includes('cerveja') || lower.includes('vinho') || lower.includes('refrigerante') || lower.includes('destilado') || lower.includes('café') || lower.includes('aperitivo')) {
        targetId = barStation?.id;
      } else if (lower.includes('carne') || lower.includes('parrilla') || lower.includes('grelha') || lower.includes('churrasco')) {
        targetId = grillStation?.id;
      } else if (lower.includes('pizza')) {
        targetId = pizzaStation?.id;
      } else if (lower.includes('sobremesa') || lower.includes('doce')) {
        targetId = dessertStation?.id;
      } else if (lower.includes('salada') || lower.includes('fria')) {
        targetId = coldStation?.id;
      }
      if (targetId) {
        await db.prepare(`
          INSERT INTO kds_routing_rules (id, restaurant_id, station_id, category_id, is_default)
          VALUES (?, ?, ?, ?, 0)
        `).run(randomUUID(), restaurantId, targetId, cat.id);
      }
    }
  }
}

function deriveItemStatusFromTasks(item, tasksForItem = []) {
  const activeTasks = tasksForItem.filter(t => t.status !== 'cancelled');
  if (!tasksForItem.length) return item.status || 'queued';
  if (!activeTasks.length) return 'cancelled';
  if (activeTasks.every(t => t.status === 'station_ready')) return 'station_ready';
  if (activeTasks.some(t => t.status === 'preparing' || t.status === 'station_ready' || Number(t.quantity_completed || 0) > 0 || Boolean(t.started_at))) {
    return 'preparing';
  }
  if (activeTasks.some(t => t.status === 'waiting_release') || item.course_status === 'held') {
    return 'waiting_release';
  }
  return 'queued';
}

function deriveEffectiveOrderKitchenState(ord, tasks = []) {
  if (ord.status === 'delivered' || ord.status === 'cancelled') {
    return { status: ord.status, kitchen_started_at: ord.kitchen_started_at || null };
  }
  const activeTasks = tasks.filter(t => t.status !== 'cancelled');
  if (!activeTasks.length) {
    return { status: ord.status, kitchen_started_at: ord.status === 'pending' ? null : (ord.kitchen_started_at || null) };
  }
  const earliestTaskStartedAt = activeTasks.map(t => t.started_at).filter(Boolean).sort()[0] || null;
  if (activeTasks.every(t => t.status === 'station_ready')) {
    return {
      status: 'ready',
      kitchen_started_at: ord.kitchen_started_at || earliestTaskStartedAt || null
    };
  }
  const startedTasks = activeTasks.filter(t =>
    t.status === 'preparing' || t.status === 'station_ready' || Number(t.quantity_completed || 0) > 0 || Boolean(t.started_at)
  );
  if (!startedTasks.length) {
    return { status: 'pending', kitchen_started_at: null };
  }
  return {
    status: 'preparing',
    kitchen_started_at: ord.kitchen_started_at || earliestTaskStartedAt || null
  };
}

async function dispatchKdsTasksForOrder(orderId) {
  const order = await db.prepare('SELECT id, restaurant_id FROM table_orders WHERE id=?').get(orderId);
  if (!order) return;
  const restId = order.restaurant_id;

  let [items, stations, rules, existingTasks] = await Promise.all([
    db.prepare(`
      SELECT oi.*, p.name AS product_name, p.category_id, p.is_beverage, p.target_station_code, p.course_default,
             c.name AS category_name, c.target_station_code AS category_target_station
      FROM table_order_items oi
      JOIN products p ON p.id = oi.product_id
      LEFT JOIN product_categories c ON c.id = p.category_id
      WHERE oi.order_id = ?
    `).all(orderId),
    db.prepare('SELECT id, code FROM kds_stations WHERE restaurant_id=? AND active=1').all(restId),
    db.prepare('SELECT station_id, product_id, category_id, is_default FROM kds_routing_rules WHERE restaurant_id=?').all(restId),
    db.prepare('SELECT order_item_id FROM kds_station_tasks WHERE order_id=?').all(orderId)
  ]);

  if (!stations.length) {
    await seedDefaultKdsStations(restId);
    [stations, rules] = await Promise.all([
      db.prepare('SELECT id, code FROM kds_stations WHERE restaurant_id=? AND active=1').all(restId),
      db.prepare('SELECT station_id, product_id, category_id, is_default FROM kds_routing_rules WHERE restaurant_id=?').all(restId)
    ]);
  }

  const stationByCode = new Map(stations.map(s => [s.code, s.id]));
  const ruleByProduct = new Map();
  const ruleByCategory = new Map();
  let defaultRuleStationId = null;
  for (const r of rules) {
    if (r.is_default) defaultRuleStationId = r.station_id;
    if (r.product_id) ruleByProduct.set(r.product_id, r.station_id);
    if (r.category_id) ruleByCategory.set(r.category_id, r.station_id);
  }
  const fallbackStationId = defaultRuleStationId || stationByCode.get('hot_kitchen') || stations[0]?.id || null;
  const existingTaskItemIds = new Set(existingTasks.map(t => t.order_item_id));
  const keywords = ['alergia', 'glúten', 'gluten', 'lactose', 'leite', 'camarão', 'camarao', 'frutos do mar', 'amendoim', 'castanha', 'ovo'];

  const batchStmts = [];
  for (const item of items) {
    const catLower = (item.category_name || '').toLowerCase();
    const prodLower = (item.product_name || '').toLowerCase();
    const notesLower = (item.notes || '').toLowerCase();
    const optionsLower = (item.options_summary || '').toLowerCase();

    // 1. Determina curso / etapa da refeição
    let course = item.course;
    if (!course || course === 'main') {
      if (item.is_beverage || catLower.includes('bebida') || catLower.includes('drink') || catLower.includes('cerveja') || catLower.includes('vinho') || catLower.includes('refrigerante') || catLower.includes('café')) {
        course = 'beverage';
      } else if (catLower.includes('entrada') || catLower.includes('petisco') || prodLower.includes('pão de alho') || prodLower.includes('salada')) {
        course = 'appetizer';
      } else if (catLower.includes('sobremesa') || prodLower.includes('petit') || prodLower.includes('sorvete') || prodLower.includes('doce') || catLower.includes('doce')) {
        course = 'dessert';
      } else {
        course = item.course_default || 'main';
      }
    }

    // 2. Determina Hold & Fire: sobremesas aguardam liberação por padrão; bebidas, entradas e principais entram direto na fila
    let courseStatus = item.course_status;
    if (!courseStatus) {
      courseStatus = (course === 'dessert') ? 'held' : 'fired';
    }
    const itemStatus = (courseStatus === 'held') ? 'waiting_release' : (item.status || 'queued');

    // 3. Extrai alerta de alergias
    let allergiesText = item.allergies_text || null;
    if (!allergiesText) {
      const allergyMatches = [];
      for (const kw of keywords) {
        if (notesLower.includes(kw) || optionsLower.includes(kw)) allergyMatches.push(kw.toUpperCase());
      }
      if (allergyMatches.length) allergiesText = allergyMatches.join(', ');
    }

    batchStmts.push({
      sql: 'UPDATE table_order_items SET course=?, course_status=?, status=?, allergies_text=? WHERE id=?',
      args: [course, courseStatus, itemStatus, allergiesText, item.id]
    });

    // 4. Roteamento da Estação (em memória)
    let targetStationId = ruleByProduct.get(item.product_id) || null;
    if (!targetStationId && item.target_station_code) {
      targetStationId = stationByCode.get(item.target_station_code) || null;
    }
    if (!targetStationId && item.category_id) {
      targetStationId = ruleByCategory.get(item.category_id) || null;
    }
    if (!targetStationId && item.category_target_station) {
      targetStationId = stationByCode.get(item.category_target_station) || null;
    }
    if (!targetStationId && (item.is_beverage || course === 'beverage')) {
      targetStationId = stationByCode.get('bar') || null;
    }
    if (!targetStationId && course === 'dessert') {
      targetStationId = stationByCode.get('desserts') || null;
    }
    if (!targetStationId) {
      targetStationId = fallbackStationId;
    }

    // 5. Cria tarefa na estação se ainda não existir
    if (!existingTaskItemIds.has(item.id) && targetStationId) {
      const taskId = randomUUID();
      const taskStatus = (courseStatus === 'held') ? 'waiting_release' : 'queued';
      batchStmts.push({
        sql: `INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, quantity_completed, status)
              VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        args: [taskId, restId, orderId, item.id, targetStationId, item.product_name, item.quantity, taskStatus]
      });
      batchStmts.push({
        sql: `INSERT INTO kds_events (id, restaurant_id, order_id, order_item_id, task_id, event_type, new_state, reason)
              VALUES (?, ?, ?, ?, ?, 'order_received', ?, 'Tarefa roteada para estação')`,
        args: [randomUUID(), restId, orderId, item.id, taskId, taskStatus]
      });
    }
  }

  if (batchStmts.length > 0) {
    await db.batch(batchStmts);
  }
}

function getClientIp(req) {
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'anonymous';
}

async function expireSingleReservationDeposit(paymentId, reservationId) {
  await db.prepare("UPDATE reservation_deposit_payments SET status='expired', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('pending','failed')").run(paymentId);
  await db.prepare("UPDATE reservations SET status='cancelled', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").run(reservationId);
  await db.prepare("UPDATE table_orders SET status='cancelled', updated_at=CURRENT_TIMESTAMP WHERE reservation_id=? AND origin='advance' AND status='pending'").run(reservationId);
  await db.prepare("UPDATE restaurant_tables SET current_status='available', current_reservation_id=NULL WHERE current_reservation_id=? AND current_status='reserved'").run(reservationId);
}

async function expirePendingReservationDeposits({ force = false } = {}) {
  const nowMs = Date.now();
  if (!force && lastDepositExpireSweepMs > 0 && (nowMs - lastDepositExpireSweepMs) < DEPOSIT_EXPIRE_THROTTLE_MS) {
    return;
  }
  lastDepositExpireSweepMs = nowMs;
  const nowIso = new Date(nowMs).toISOString();
  const expiredRows = await db.prepare("SELECT id, reservation_id FROM reservation_deposit_payments WHERE status IN ('pending','failed') AND expires_at <= ?").all(nowIso);
  for (const row of expiredRows) {
    await expireSingleReservationDeposit(row.id, row.reservation_id);
  }
}

async function approveReservationDeposit(reservationId, { approvedBy = 'sandbox_simulator', payerName = null, paidAt = new Date().toISOString() } = {}) {
  const payment = await db.prepare('SELECT id, payer_name FROM reservation_deposit_payments WHERE reservation_id=? ORDER BY created_at DESC LIMIT 1').get(reservationId);
  if (payment) {
    await db.prepare("UPDATE reservation_deposit_payments SET status='paid', paid_at=?, approved_by=?, payer_name=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(
      paidAt, approvedBy, payerName ?? payment.payer_name ?? null, payment.id
    );
  }
  await db.prepare("UPDATE reservations SET status='confirmed', deposit_status='paid', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status != 'cancelled'").run(reservationId);
  const advanceOrders = await db.prepare("SELECT id FROM table_orders WHERE reservation_id=? AND origin='advance'").all(reservationId);
  for (const ord of advanceOrders) {
    await dispatchKdsTasksForOrder(ord.id);
  }
}

async function expirePendingCheckinRequests() {
  const nowIso = new Date().toISOString();
  await db.prepare("UPDATE reservation_checkin_requests SET status='expired', resolved_at=CURRENT_TIMESTAMP WHERE status='pending' AND expires_at <= ?").run(nowIso);
}

async function resolveGuestCheckinRequest(approvalToken, decision, resolvedBy = 'owner') {
  await expirePendingCheckinRequests();
  const requestRow = await db.prepare('SELECT * FROM reservation_checkin_requests WHERE approval_token=?').get(approvalToken);
  if (!requestRow) throw new Error('Solicitação de check-in não encontrada.');
  if (requestRow.status === 'expired') throw new Error('Esta solicitação de check-in expirou.');
  if (requestRow.status !== 'pending') {
    return { request: requestRow, alreadyResolved: true, waiterCallCreated: false };
  }

  if (decision === 'approve') {
    await completeTableCleaning(db, {
      restaurantId: requestRow.restaurant_id,
      tableId: requestRow.table_id,
      waiterName: 'checkin_override',
      completionReason: 'checkin_override',
      setTableStatus: null,
      recordOperationalEvent
    }).catch(() => {});
    await db.prepare("UPDATE reservation_checkin_requests SET status='approved', resolved_by=?, resolved_at=CURRENT_TIMESTAMP WHERE id=?").run(resolvedBy, requestRow.id);
    await db.prepare("UPDATE reservations SET status='checked_in', checked_in_at=COALESCE(checked_in_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP WHERE id=? AND status != 'cancelled'").run(requestRow.reservation_id);
    await db.prepare("UPDATE restaurant_tables SET current_status='occupied', current_reservation_id=? WHERE id=?").run(requestRow.reservation_id, requestRow.table_id);
    await db.prepare("UPDATE table_orders SET table_id=? WHERE reservation_id=?").run(requestRow.table_id, requestRow.reservation_id);
    try {
      const sess = await ensureActiveTableSession(db, { restaurantId: requestRow.restaurant_id, tableId: requestRow.table_id, reservationId: requestRow.reservation_id, channel: 'reservation' });
      await recordOperationalEvent(db, { event_type: 'customer_checked_in', restaurant_id: requestRow.restaurant_id, reservation_id: requestRow.reservation_id, table_id: requestRow.table_id, table_session_id: sess?.id });
    } catch {}
    const updated = await db.prepare('SELECT * FROM reservation_checkin_requests WHERE id=?').get(requestRow.id);
    return { request: updated, alreadyResolved: false, waiterCallCreated: false };
  }

  if (decision === 'deny') {
    await db.prepare("UPDATE reservation_checkin_requests SET status='denied', resolved_by=?, resolved_at=CURRENT_TIMESTAMP WHERE id=?").run(resolvedBy, requestRow.id);
    const existingCall = await db.prepare("SELECT id FROM waiter_calls WHERE table_id=? AND status='pending' LIMIT 1").get(requestRow.table_id);
    if (!existingCall) {
      await db.prepare("INSERT INTO waiter_calls (id, restaurant_id, table_id, reservation_id, status) VALUES (?,?,?,?,'pending')").run(
        randomUUID(), requestRow.restaurant_id, requestRow.table_id, requestRow.reservation_id
      );
    }
    const updated = await db.prepare('SELECT * FROM reservation_checkin_requests WHERE id=?').get(requestRow.id);
    return { request: updated, alreadyResolved: false, waiterCallCreated: true };
  }

  throw new Error('Decisão inválida. Utilize approve ou deny.');
}

async function computeDedicatedWaiterAvailability(dbInstance, restaurantId, dateStr = null, timeStr = null, durationMin = 90) {
  const rest = await dbInstance.prepare('SELECT dedicated_waiter_enabled, dedicated_waiter_price, dedicated_waiter_max_concurrent, currency_code FROM restaurants WHERE id=?').get(restaurantId);
  const enabled = Number(rest?.dedicated_waiter_enabled || 0) === 1;
  const price = Math.max(0, Number(rest?.dedicated_waiter_price || 0));
  const configuredMax = Math.max(0, parseInt(rest?.dedicated_waiter_max_concurrent || '0', 10) || 0);
  const currencyCode = rest?.currency_code || 'PYG';
  let activeWaitersCount = 0;
  try {
    const row = await dbInstance.prepare('SELECT COUNT(*) AS cnt FROM waiters WHERE restaurant_id=? AND active=1').get(restaurantId);
    activeWaitersCount = Number(row?.cnt || 0);
  } catch {}
  const effectiveMax = enabled ? Math.min(configuredMax, activeWaitersCount) : 0;
  let usedCount = 0;
  if (enabled && effectiveMax > 0 && dateStr && timeStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && /^\d{2}:\d{2}$/.test(timeStr)) {
    const pulseSettings = await getRestaurantPulseSettings(restaurantId);
    const cleaningBuffer = Number(pulseSettings?.cleaning_buffer_min ?? 15);
    const [rH, rM] = timeStr.split(':').map(Number);
    const reqStart = (rH * 60) + (rM || 0);
    const reqEnd = reqStart + Math.max(15, Number(durationMin || 90));
    const dwResvs = await dbInstance.prepare(`
      SELECT reservation_time, expected_duration_min
      FROM reservations
      WHERE restaurant_id=? AND reservation_date=?
        AND dedicated_waiter_requested=1
        AND status IN ('pending','confirmed','on_the_way','checked_in')
    `).all(restaurantId, dateStr);
    for (const rv of dwResvs) {
      const [bH, bM] = String(rv.reservation_time || '20:00').split(':').map(Number);
      const bStart = (bH * 60) + (bM || 0);
      const bEnd = bStart + (Number(rv.expected_duration_min) || 90);
      if ((reqStart < bEnd + cleaningBuffer) && (reqEnd + cleaningBuffer > bStart)) {
        usedCount += 1;
      }
    }
  }
  const remaining = Math.max(0, effectiveMax - usedCount);
  const reason = !enabled
    ? 'Serviço não oferecido por este restaurante.'
    : activeWaitersCount === 0
      ? 'Nenhum garçom ativo cadastrado no restaurante.'
      : effectiveMax === 0
        ? 'Limite de garçons exclusivos não configurado.'
        : remaining <= 0
          ? 'Todos os garçons exclusivos já estão reservados neste horário.'
          : null;
  return {
    enabled,
    available: enabled && effectiveMax > 0 && remaining > 0,
    price,
    currency_code: currencyCode,
    configured_max_concurrent: configuredMax,
    effective_max_concurrent: effectiveMax,
    active_waiters_count: activeWaitersCount,
    used_count: usedCount,
    remaining,
    reason
  };
}

async function canAccessReservation(dbInstance, account, reservation) {
  if (!account || !reservation) return false;
  if (account.is_master) return true;
  if (account.customer_id && reservation.customer_id && String(account.customer_id) === String(reservation.customer_id)) {
    return true;
  }
  const accEmail = String(account.email || '').trim().toLowerCase();
  const resEmail = String(reservation.customer_email || '').trim().toLowerCase();
  if (accEmail && resEmail && accEmail === resEmail) {
    return true;
  }
  if (account.user_id && reservation.restaurant_id) {
    try {
      const staffRole = await dbInstance.prepare(
        'SELECT id FROM restaurant_user_roles WHERE user_id=? AND restaurant_id=? AND active=1 LIMIT 1'
      ).get(account.user_id, reservation.restaurant_id);
      if (staffRole?.id) return true;
    } catch {}
  }
  return false;
}

async function computeTableCheckoutSummary(dbInstance, table, { includeDemoFallback = false } = {}) {
  const [reservation, activeSess] = await Promise.all([
    table.current_reservation_id
      ? dbInstance.prepare('SELECT id, customer_name, customer_phone, adults_count, reservation_date, reservation_time, status, deposit_status, deposit_amount, dedicated_waiter_requested, dedicated_waiter_price, deposit_applied_to_transfer FROM reservations WHERE id=?').get(table.current_reservation_id).catch(async () => {
          return dbInstance.prepare('SELECT id, customer_name, customer_phone, adults_count, reservation_date, reservation_time, status, deposit_status, deposit_amount, dedicated_waiter_requested, dedicated_waiter_price FROM reservations WHERE id=?').get(table.current_reservation_id);
        })
      : Promise.resolve(null),
    dbInstance.prepare(`
      SELECT id, reservation_id FROM table_sessions
      WHERE restaurant_id=? AND table_id=? AND status IN ('open','bill_requested')
        AND (? IS NULL OR reservation_id IS NULL OR reservation_id=?)
      ORDER BY occupied_at DESC LIMIT 1
    `).get(table.restaurant_id, table.id, table.current_reservation_id || null, table.current_reservation_id || null)
  ]);

  const hasActiveTableContext = Boolean(
    activeSess?.id ||
    table.current_reservation_id ||
    table.current_status === 'occupied' ||
    table.current_status === 'bill_requested'
  );

  let orders = [];
  if (hasActiveTableContext) {
    if (activeSess?.id && table.current_reservation_id) {
      orders = await dbInstance.prepare(`
        SELECT o.id, o.origin, o.status, o.created_at
        FROM table_orders o
        WHERE o.restaurant_id=? AND o.status <> 'cancelled' AND o.paid_at IS NULL
          AND (o.table_session_id=? OR o.reservation_id=?)
        ORDER BY o.created_at ASC
      `).all(table.restaurant_id, activeSess.id, table.current_reservation_id);
    } else if (activeSess?.id) {
      orders = await dbInstance.prepare(`
        SELECT o.id, o.origin, o.status, o.created_at
        FROM table_orders o
        WHERE o.restaurant_id=? AND o.status <> 'cancelled' AND o.paid_at IS NULL
          AND o.table_session_id=?
        ORDER BY o.created_at ASC
      `).all(table.restaurant_id, activeSess.id);
    } else if (table.current_reservation_id) {
      orders = await dbInstance.prepare(`
        SELECT o.id, o.origin, o.status, o.created_at
        FROM table_orders o
        WHERE o.restaurant_id=? AND o.status <> 'cancelled' AND o.paid_at IS NULL
          AND o.reservation_id=?
        ORDER BY o.created_at ASC
      `).all(table.restaurant_id, table.current_reservation_id);
    } else {
      orders = await dbInstance.prepare(`
        SELECT o.id, o.origin, o.status, o.created_at
        FROM table_orders o
        WHERE o.restaurant_id=? AND o.table_id=? AND o.status <> 'cancelled' AND o.paid_at IS NULL
        ORDER BY o.created_at ASC
      `).all(table.restaurant_id, table.id);
    }
  }

  const items = [];
  if (orders.length > 0) {
    const orderIds = orders.map(o => o.id);
    const ph = orderIds.map(() => '?').join(',');
    const allOrderItems = await dbInstance.prepare(`
      SELECT oi.id, oi.order_id, oi.quantity, oi.unit_price, oi.notes, oi.options_summary, p.name AS product_name
      FROM table_order_items oi
      JOIN products p ON p.id=oi.product_id
      WHERE oi.order_id IN (${ph}) AND COALESCE(oi.status, '') <> 'cancelled'
    `).all(...orderIds);
    const itemsByOrder = new Map();
    for (const it of allOrderItems) {
      if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
      itemsByOrder.get(it.order_id).push(it);
    }
    for (const ord of orders) {
      for (const it of (itemsByOrder.get(ord.id) || [])) {
        items.push({
          id: it.id,
          product_name: it.product_name,
          quantity: it.quantity,
          unit_price: it.unit_price,
          total_price: it.quantity * it.unit_price,
          notes: it.notes,
          options_summary: it.options_summary
        });
      }
    }
  }

  if (reservation?.dedicated_waiter_requested && Number(reservation.dedicated_waiter_price || 0) > 0) {
    const dwPrice = Number(reservation.dedicated_waiter_price);
    items.push({
      id: `dedicated-waiter-${reservation.id}`,
      product_name: 'Serviço de Garçom Exclusivo',
      quantity: 1,
      unit_price: dwPrice,
      total_price: dwPrice,
      notes: 'Contratado na reserva',
      options_summary: null
    });
  }

  let totalAmount = items.reduce((sum, it) => sum + (it.total_price || 0), 0);
  if (includeDemoFallback && totalAmount === 0 && (table.current_status === 'occupied' || table.current_status === 'bill_requested')) {
    const sampleProduct = await dbInstance.prepare('SELECT name, price FROM products WHERE restaurant_id=? AND active=1 ORDER BY price DESC LIMIT 1').get(table.restaurant_id);
    if (sampleProduct) {
      items.push({
        id: randomUUID(),
        product_name: sampleProduct.name,
        quantity: 1,
        unit_price: sampleProduct.price,
        total_price: sampleProduct.price,
        notes: 'Consumo registrado na mesa',
        options_summary: null
      });
      totalAmount = sampleProduct.price;
    }
  }

  const rawDepositPaidAmount = reservation?.deposit_status === 'paid'
    ? Math.max(0, Number(reservation.deposit_amount || 0))
    : 0;
  const depositAppliedToTransfer = Math.min(rawDepositPaidAmount, Math.max(0, Number(reservation?.deposit_applied_to_transfer || 0)));
  const depositPaidAmount = Math.max(0, rawDepositPaidAmount - depositAppliedToTransfer);

  const partialData = hasActiveTableContext
    ? await listActivePartialPayments(dbInstance, {
        restaurantId: table.restaurant_id,
        tableId: table.id,
        tableSessionId: activeSess?.id || null,
        reservationId: table.current_reservation_id || null
      })
    : { confirmed: [], pending: [], confirmedTotal: 0, confirmedTipsTotal: 0, pendingTotal: 0 };

  const partialPaidAmount = partialData.confirmedTotal;
  const partialTipsAmount = partialData.confirmedTipsTotal;
  const netTotalAmount = Math.max(0, totalAmount - depositPaidAmount - partialPaidAmount);

  return {
    reservation,
    activeSess,
    hasActiveTableContext,
    orders,
    items,
    totalAmount,
    rawDepositPaidAmount,
    depositAppliedToTransfer,
    depositPaidAmount,
    partialPaidAmount,
    partialTipsAmount,
    partialPayments: partialData.confirmed,
    pendingPartialPayments: partialData.pending,
    netTotalAmount
  };
}

async function handleRequestInner(req, res) { try {
  await ensureReady();
  const u=new URL(req.url,'http://localhost');
  if (u.pathname.startsWith('/api/analytics/')) {
    const handled = await handleAnalyticsRequest(req, res, u, { db, body, json });
    if (handled) return;
  }
  if (await handleTableDeviceRequest(db, req, res, u, { body, json })) return;
  if (await handleMireRequest(db, req, res, u, { body, json })) return;
  if (await handleEstablishmentInquiryRequest(db, req, res, u, { body, json, getAuthenticatedAccount, createCustomerProfile })) return;
  if (u.pathname.startsWith('/api/customer/') || u.pathname.startsWith('/api/partner-accounts/')) {
    const handled = await handleCustomerRequest(req, res, u, { db, body, json });
    if (handled) return;
  }
  if (await handleTableDeviceRequest(db, req, res, u, { body, json })) return;
  if (u.pathname.startsWith('/api/ai/')) {
    const handled = await handleAiRequest(req, res, u, {
      db,
      body,
      json,
      publicRestaurants,
      publicRestaurantDetail,
      getClientIp
    });
    if (handled) return;
  }
  if (await handleTableDeviceRequest(db, req, res, u, { body, json })) return;
  if (u.pathname==='/api/health' && req.method==='GET') {
    const cuisinesCount = (await db.prepare('SELECT COUNT(*) AS c FROM cuisines').get())?.c || 0;
    const restaurantsCount = (await db.prepare('SELECT COUNT(*) AS c FROM restaurants').get())?.c || 0;
    return json(res, 200, { ok: true, isTurso: Boolean(db.isTurso), cuisinesCount, restaurantsCount });
  }
  if (u.pathname==='/api/config/maps' && req.method==='GET') {
    const mapsApiKey = (process.env.GEOAPIFY_MAPS_API_KEY || '').trim();
    const style = (process.env.GEOAPIFY_MAP_STYLE || 'osm-bright').trim() || 'osm-bright';
    return json(res, 200, {
      provider: 'geoapify',
      apiKey: mapsApiKey,
      style,
      hasMapsKey: Boolean(mapsApiKey),
      countries: SUPPORTED_COUNTRIES
    });
  }
  if (u.pathname==='/api/geolocation/reverse' && req.method==='POST') {
    const payloadData = await body(req);
    const provider = new GeoapifyProvider({ apiKey: process.env.GEOAPIFY_SERVER_API_KEY || '' });
    const result = await reverseGeocodeWithCache(db, provider, {
      lat: payloadData?.lat,
      lng: payloadData?.lng,
      lang: payloadData?.lang,
      clientKey: getClientIp(req)
    });
    return json(res, result.httpStatus, result.payload);
  }
  if (u.pathname==='/api/geolocation/search' && req.method==='POST') {
    const payloadData = await body(req);
    const provider = new GeoapifyProvider({ apiKey: process.env.GEOAPIFY_SERVER_API_KEY || '' });
    const result = await forwardGeocodeWithCache(db, provider, {
      text: payloadData?.text,
      city: payloadData?.city,
      countryCode: payloadData?.country_code || payloadData?.countryCode,
      lang: payloadData?.lang,
      clientKey: getClientIp(req)
    });
    return json(res, result.httpStatus, result.payload);
  }
  if (u.pathname==='/api/geolocation/parse-input' && req.method==='POST') {
    const rate = await checkRateLimit(db, `parse:${getClientIp(req)}`);
    if (!rate.allowed) return json(res, 429, { ok: false, error: 'Muitas tentativas em sequência. Aguarde um instante e tente novamente.' });
    const payloadData = await body(req);
    const parsed = await parseLocationInput(payloadData?.input);
    return json(res, parsed.ok ? 200 : 400, parsed);
  }
  if (u.pathname==='/api/public/pizza-catalog' && req.method==='GET') return json(res,200,pizzaConfiguratorCatalog);
  if (u.pathname==='/api/cuisines' && req.method==='GET') return json(res,200,await db.prepare('SELECT * FROM cuisines ORDER BY name').all());
  if (u.pathname==='/api/table-types' && req.method==='GET') return json(res,200,await db.prepare('SELECT * FROM table_types WHERE active=1 ORDER BY name COLLATE NOCASE').all());
  if (u.pathname==='/api/ingredient-catalog' && req.method==='GET') return json(res,200,{categories:await db.prepare('SELECT * FROM ingredient_categories ORDER BY name').all(), ingredients:await db.prepare("SELECT c.*, ic.name AS category_name FROM ingredient_catalog c JOIN ingredient_categories ic ON ic.id=c.category_id WHERE c.status IN ('active','ativo') ORDER BY ic.name,c.name,c.specification").all()});
  if (u.pathname==='/api/ingredient-catalog' && req.method==='POST') {
    const data = await body(req);
    const name = String(data?.name || '').trim();
    if (!name) return json(res, 400, { error: 'Informe o nome do ingrediente.' });
    const unit = String(data?.unit || 'g').trim().toLowerCase();
    if (!['g', 'kg', 'ml', 'l', 'un', 'dz'].includes(unit)) {
      return json(res, 400, { error: 'Unidade inválida. Utilize g, kg, ml, l, un ou dz.' });
    }
    const specification = String(data?.specification || '').trim() || null;
    const rawQty = data?.content_quantity === undefined || data?.content_quantity === null || data?.content_quantity === '' ? 1 : Number(data.content_quantity);
    if (!Number.isFinite(rawQty) || rawQty <= 0) {
      return json(res, 400, { error: 'A quantidade de conteúdo deve ser maior que zero.' });
    }

    const targetSlug = slugify(name);
    const existingRows = await db.prepare('SELECT code, name FROM ingredient_catalog').all();
    const duplicate = existingRows.find(row => slugify(row.name) === targetSlug);
    if (duplicate) {
      return json(res, 409, { error: `O ingrediente "${duplicate.name}" já existe na base de dados geral.` });
    }

    const requestedCategoryId = String(data?.source_category_id || data?.category_id || '').trim();
    let globalCat = requestedCategoryId
      ? await db.prepare('SELECT id, name FROM ingredient_categories WHERE id=?').get(requestedCategoryId)
      : null;
    if (!globalCat) {
      globalCat = await db.prepare("SELECT id, name FROM ingredient_categories WHERE id='bebidas-e-outros'").get()
        || await db.prepare('SELECT id, name FROM ingredient_categories ORDER BY name LIMIT 1').get();
    }
    if (!globalCat) return json(res, 400, { error: 'Nenhuma categoria global disponível na base de dados.' });

    const code = `USR-${randomUUID().slice(0, 8).toUpperCase()}`;
    const refDate = new Date().toISOString().slice(0, 10);
    await db.prepare(`
      INSERT INTO ingredient_catalog (
        code, category_id, name, specification, purchase_unit, reference_price_brl,
        content_quantity, content_unit, price_editable, status, price_type, reference_market, reference_date
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 1, 'active', 'user_created', 'Cadastro do Restaurante', ?)
    `).run(code, globalCat.id, name, specification, unit, rawQty, unit, refDate);

    const created = await db.prepare(`
      SELECT c.*, ic.name AS category_name
      FROM ingredient_catalog c
      JOIN ingredient_categories ic ON ic.id=c.category_id
      WHERE c.code=?
    `).get(code);

    return json(res, 201, { ingredient: created });
  }
  if (u.pathname==='/api/product-category-catalog' && req.method==='GET') return json(res,200,await db.prepare("SELECT DISTINCT category AS name FROM pizza_catalog_entries WHERE entry_kind='product' ORDER BY category").all());
  const productImageMatch = u.pathname.match(/^\/api\/public\/product-images\/([\w-]+)$/);
  if (productImageMatch && req.method === 'GET') {
    const imgId = productImageMatch[1];
    const row = await db.prepare("SELECT image_url FROM product_images WHERE id=? AND media_type='image' AND moderation_status='approved'").get(imgId);
    if (!row || !row.image_url) return json(res, 404, { error: 'Imagem não encontrada.' });
    const dataMatch = /^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(row.image_url);
    if (dataMatch) {
      const buf = Buffer.from(dataMatch[2].replace(/\s+/g, ''), 'base64');
      res.writeHead(200, { 'Content-Type': dataMatch[1], 'Cache-Control': 'public, max-age=3600' });
      res.end(buf);
      return;
    }
    if (row.image_url.startsWith('/') || row.image_url.startsWith('http://') || row.image_url.startsWith('https://')) {
      res.writeHead(302, { Location: row.image_url });
      res.end();
      return;
    }
    return json(res, 404, { error: 'Imagem não encontrada.' });
  }
  const publicDetailMatch=u.pathname.match(/^\/api\/public\/restaurants\/([a-z0-9-]+)$/);
  if (publicDetailMatch && req.method==='GET') {
    await runNoShowSweep();
    let menuMode = 'basic';
    if (u.searchParams.get('context') === 'reservation') {
      const account = await getAuthenticatedAccount(db, req);
      menuMode = account ? 'pre_reservation' : 'reservation_guest';
    }
    const detail=await publicRestaurantDetail(publicDetailMatch[1], { menuMode });
    return detail
      ? json(res, 200, detail, menuMode === 'basic' ? PUBLIC_CACHE_HEADERS : {})
      : json(res,404,{error:'Restaurante não encontrado.'});
  }
  if (u.pathname==='/api/public/restaurants' && req.method==='GET') {
    await runNoShowSweep();
    return json(res, 200, await publicRestaurants(u.searchParams), PUBLIC_CACHE_HEADERS);
  }
function sendJsonWithCookie(res, status, payload, cookieHeader) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (cookieHeader) headers['Set-Cookie'] = cookieHeader;
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

async function generateUniqueRestaurantSlug(name) {
  const base = slugify(name) || `restaurante-${randomUUID().slice(0, 6)}`;
  let candidate = base;
  let counter = 2;
  while (await db.prepare('SELECT id FROM restaurants WHERE slug=?').get(candidate)) {
    candidate = `${base}-${counter++}`;
  }
  return candidate;
}

  if (u.pathname==='/api/restaurants' && req.method==='GET') {
    if (u.searchParams.get('scope') === 'manage') {
      const acc = await getAuthenticatedAccount(db, req);
      if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
      if (!acc.is_restaurant_manager) return json(res, 403, { error: 'Acesso restrito a Gestores/Donos ou Master.' });
      if (acc.is_master) {
        return json(res, 200, await db.prepare('SELECT id,name,slug,status,city,updated_at FROM restaurants ORDER BY updated_at DESC').all());
      }
      const ids = Array.isArray(acc.restaurant_ids) ? acc.restaurant_ids.filter(Boolean) : [];
      if (!ids.length) return json(res, 200, []);
      const placeholders = ids.map(() => '?').join(',');
      return json(res, 200, await db.prepare(`SELECT id,name,slug,status,city,updated_at FROM restaurants WHERE id IN (${placeholders}) ORDER BY updated_at DESC`).all(...ids));
    }
    return json(res,200,await db.prepare('SELECT id,name,slug,status,city,updated_at FROM restaurants ORDER BY updated_at DESC').all());
  }
  if (u.pathname==='/api/restaurants' && req.method==='POST') return json(res,201,await upsertAll(await body(req)));

  // ---------------------------------------------------------------- Solicitações de Cadastro de Restaurante (com vídeo obrigatório + aprovação Master)
  if (u.pathname === '/api/restaurant-applications' && req.method === 'POST') {
    try {
      const data = await body(req);
      let acc = await getAuthenticatedAccount(db, req);
      let sessionCookie = null;
      if (!acc) {
        const reg = await registerAccount(db, {
          first_name: data.first_name,
          last_name: data.last_name,
          email: data.email,
          password: data.password,
          lgpd_accepted: data.lgpd_accepted
        }, 'customer');
        const sess = await createAccountSession(db, reg.userId, req);
        sessionCookie = buildAccountCookie(sess.token);
        acc = await loadAccountById(db, reg.userId);
      }
      const restaurantName = String(data.restaurant_name || '').trim();
      const city = String(data.city || '').trim();
      const address = String(data.address || '').trim();
      if (restaurantName.length < 2) return json(res, 400, { error: 'Informe o nome do restaurante.' });
      if (!city) return json(res, 400, { error: 'Informe a cidade do restaurante.' });
      if (!address) return json(res, 400, { error: 'Informe o endereço completo do restaurante.' });
      if (!data.video_data || typeof data.video_data !== 'string' || !data.video_data.startsWith('data:video/')) {
        return json(res, 400, { error: 'É obrigatório enviar um vídeo para confirmar a existência do local.' });
      }
      const savedVideo = await saveUpload(data.video_data, 'video');
      const appId = randomUUID();
      await db.prepare(`
        INSERT INTO restaurant_applications (
          id, user_id, restaurant_name, legal_name, cuisine_name, phone, city, neighborhood, address, description,
          confirmation_video_url, confirmation_video_name, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `).run(
        appId,
        acc.user_id,
        restaurantName.slice(0, 140),
        String(data.legal_name || '').trim().slice(0, 140) || null,
        String(data.cuisine_name || '').trim().slice(0, 80) || null,
        String(data.phone || '').trim().slice(0, 40) || null,
        city.slice(0, 100),
        String(data.neighborhood || '').trim().slice(0, 100) || null,
        address.slice(0, 240),
        String(data.description || '').trim().slice(0, 1000) || null,
        savedVideo.path,
        String(data.video_name || '').trim().slice(0, 160) || null
      );
      const application = await db.prepare('SELECT * FROM restaurant_applications WHERE id=?').get(appId);
      return sendJsonWithCookie(res, 201, { ok: true, application, account: acc }, sessionCookie);
    } catch (err) {
      if (err instanceof AccountError) return json(res, err.status, { error: err.message, code: err.code });
      return json(res, 400, { error: err.message || 'Não foi possível enviar a solicitação.' });
    }
  }

  if (u.pathname === '/api/restaurant-applications/mine' && req.method === 'GET') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    const rows = await db.prepare(`
      SELECT ra.*, r.slug AS approved_restaurant_slug
      FROM restaurant_applications ra
      LEFT JOIN restaurants r ON r.id = ra.approved_restaurant_id
      WHERE ra.user_id=?
      ORDER BY ra.created_at DESC
    `).all(acc.user_id);
    return json(res, 200, { applications: rows });
  }

  if (u.pathname === '/api/admin/restaurant-applications' && req.method === 'GET') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });
    const statusFilter = u.searchParams.get('status') || 'all';
    const validStatuses = ['pending', 'approved', 'rejected'];
    const whereClause = validStatuses.includes(statusFilter) ? 'WHERE ra.status = ?' : '';
    const params = validStatuses.includes(statusFilter) ? [statusFilter] : [];
    const rows = await db.prepare(`
      SELECT ra.*, u.name AS applicant_name, u.email AS applicant_email, u.phone AS applicant_phone,
             r.slug AS approved_restaurant_slug
      FROM restaurant_applications ra
      JOIN users u ON u.id = ra.user_id
      LEFT JOIN restaurants r ON r.id = ra.approved_restaurant_id
      ${whereClause}
      ORDER BY CASE ra.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, ra.created_at DESC
    `).all(...params);
    const countRows = await db.prepare('SELECT status, COUNT(*) AS c FROM restaurant_applications GROUP BY status').all();
    const counts = { pending: 0, approved: 0, rejected: 0, total: 0 };
    for (const c of countRows) {
      counts[c.status] = Number(c.c || 0);
      counts.total += Number(c.c || 0);
    }
    return json(res, 200, { applications: rows, counts });
  }

  const appApproveMatch = u.pathname.match(/^\/api\/admin\/restaurant-applications\/([\w-]+)\/approve$/);
  if (appApproveMatch && req.method === 'POST') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });
    const appId = appApproveMatch[1];
    const app = await db.prepare('SELECT * FROM restaurant_applications WHERE id=?').get(appId);
    if (!app) return json(res, 404, { error: 'Solicitação não encontrada.' });
    if (app.status !== 'pending') return json(res, 409, { error: 'Esta solicitação já foi avaliada.' });
    const payload = await body(req).catch(() => ({}));
    const reviewNotes = String(payload?.review_notes || '').trim().slice(0, 600) || null;
    const restaurantId = randomUUID();
    const slug = await generateUniqueRestaurantSlug(app.restaurant_name);
    const cuisineRow = app.cuisine_name
      ? await db.prepare('SELECT id FROM cuisines WHERE lower(name)=lower(?)').get(app.cuisine_name.trim())
      : null;

    await db.transaction(async () => {
      await db.prepare(`
        INSERT INTO restaurants (id, slug, name, legal_name, phone, address, city, neighborhood, status, currency_code, timezone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'PYG', 'America/Asuncion')
      `).run(
        restaurantId,
        slug,
        app.restaurant_name,
        app.legal_name || null,
        app.phone || null,
        app.address,
        app.city,
        app.neighborhood || null
      );
      await db.prepare(`
        INSERT INTO restaurant_media (id, restaurant_id, media_url, media_type, sort_order)
        VALUES (?, ?, ?, 'video', 1)
      `).run(randomUUID(), restaurantId, app.confirmation_video_url);
      if (cuisineRow?.id) {
        await db.prepare('INSERT OR IGNORE INTO restaurant_cuisines (restaurant_id, cuisine_id) VALUES (?, ?)')
          .run(restaurantId, cuisineRow.id);
      }
      await db.prepare(`
        INSERT INTO restaurant_user_roles (id, user_id, restaurant_id, role, active)
        VALUES (?, ?, ?, 'owner', 1)
        ON CONFLICT(user_id, restaurant_id) DO UPDATE SET role='owner', active=1, updated_at=CURRENT_TIMESTAMP
      `).run(randomUUID(), app.user_id, restaurantId);
      await db.prepare(`
        UPDATE restaurant_applications
        SET status='approved', review_notes=?, reviewed_by=?, reviewed_at=CURRENT_TIMESTAMP,
            approved_restaurant_id=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=?
      `).run(reviewNotes, acc.user_id, restaurantId, appId);
    });

    try { await seedAmenitiesAndResources(restaurantId); } catch {}
    try { await seedDefaultKdsStations(restaurantId); } catch {}

    const updated = await db.prepare('SELECT * FROM restaurant_applications WHERE id=?').get(appId);
    return json(res, 200, { ok: true, application: updated, restaurant_id: restaurantId, slug });
  }

  const appRejectMatch = u.pathname.match(/^\/api\/admin\/restaurant-applications\/([\w-]+)\/reject$/);
  if (appRejectMatch && req.method === 'POST') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });
    const appId = appRejectMatch[1];
    const app = await db.prepare('SELECT * FROM restaurant_applications WHERE id=?').get(appId);
    if (!app) return json(res, 404, { error: 'Solicitação não encontrada.' });
    if (app.status !== 'pending') return json(res, 409, { error: 'Esta solicitação já foi avaliada.' });
    const payload = await body(req).catch(() => ({}));
    const reviewNotes = String(payload?.review_notes || '').trim().slice(0, 600);
    if (!reviewNotes) return json(res, 400, { error: 'Informe o motivo da rejeição para orientar o solicitante.' });
    await db.prepare(`
      UPDATE restaurant_applications
      SET status='rejected', review_notes=?, reviewed_by=?, reviewed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(reviewNotes, acc.user_id, appId);
    const updated = await db.prepare('SELECT * FROM restaurant_applications WHERE id=?').get(appId);
    return json(res, 200, { ok: true, application: updated });
  }

  // ---------------------------------------------------------------- Gestão de Usuários Master (/api/admin/users)
  async function loadAdminUsersData() {
    const [usersRows, custRows, supRows, courRows, roleRows, sessionRows, restaurants] = await Promise.all([
      db.prepare('SELECT id, name, first_name, last_name, email, phone, role_global, active, email_verified_at, created_at, updated_at FROM users ORDER BY created_at DESC, name ASC').all(),
      db.prepare('SELECT id, user_id, phone_e164 FROM customer_profiles').all(),
      db.prepare('SELECT id, user_id, company_name, status FROM supplier_profiles').all(),
      db.prepare('SELECT id, user_id, vehicle_type, status FROM courier_profiles').all(),
      db.prepare(`
        SELECT r.id, r.user_id, r.restaurant_id, r.role, r.active, rest.name AS restaurant_name
        FROM restaurant_user_roles r
        JOIN restaurants rest ON rest.id = r.restaurant_id
        WHERE r.active = 1
        ORDER BY rest.name ASC
      `).all(),
      db.prepare("SELECT user_id, COUNT(*) AS active_sessions FROM auth_sessions WHERE expires_at > CURRENT_TIMESTAMP GROUP BY user_id").all(),
      db.prepare('SELECT id, name, slug, status FROM restaurants ORDER BY name ASC').all()
    ]);

    const custByUser = new Map(custRows.map(c => [c.user_id, c]));
    const supByUser = new Map(supRows.map(s => [s.user_id, s]));
    const courByUser = new Map(courRows.map(c => [c.user_id, c]));
    const rolesByUser = new Map();
    for (const r of roleRows) {
      if (!rolesByUser.has(r.user_id)) rolesByUser.set(r.user_id, []);
      rolesByUser.get(r.user_id).push({
        id: r.id,
        restaurant_id: r.restaurant_id,
        restaurant_name: r.restaurant_name,
        role: r.role,
        active: Boolean(r.active)
      });
    }
    const sessionsByUser = new Map(sessionRows.map(s => [s.user_id, Number(s.active_sessions || 0)]));

    const users = usersRows.map(u => {
      const cust = custByUser.get(u.id) || null;
      const sup = supByUser.get(u.id) || null;
      const cour = courByUser.get(u.id) || null;
      const restRoles = rolesByUser.get(u.id) || [];
      const access = computeAccessProfile({
        roleGlobal: u.role_global || 'user',
        customerId: cust?.id || null,
        supplierId: sup?.id || null,
        courierId: cour?.id || null,
        restaurantRoles: restRoles
      });
      const first = u.first_name || String(u.name || '').split(' ')[0] || '';
      const last = u.last_name || String(u.name || '').split(' ').slice(1).join(' ');
      return {
        id: u.id,
        name: u.name,
        first_name: first,
        last_name: last,
        email: u.email,
        phone: u.phone || cust?.phone_e164 || null,
        role_global: u.role_global || 'user',
        active: Boolean(u.active),
        email_verified: Boolean(u.email_verified_at),
        created_at: u.created_at,
        updated_at: u.updated_at,
        customer_id: cust?.id || null,
        supplier_id: sup?.id || null,
        courier_id: cour?.id || null,
        supplier_info: sup ? { company_name: sup.company_name, status: sup.status } : null,
        courier_info: cour ? { vehicle_type: cour.vehicle_type, status: cour.status } : null,
        restaurant_roles: restRoles,
        active_sessions_count: sessionsByUser.get(u.id) || 0,
        is_protected_master: isMasterEmail(u.email),
        ...access
      };
    });

    const summary = {
      total: users.length,
      active: users.filter(u => u.active).length,
      inactive: users.filter(u => !u.active).length,
      masters: users.filter(u => u.access_level === 'master').length,
      managers: users.filter(u => u.access_level === 'manager').length,
      staff: users.filter(u => u.access_level === 'staff').length,
      partners: users.filter(u => u.access_level === 'partner').length,
      customers: users.filter(u => u.access_level === 'customer').length
    };

    return { users, restaurants, summary };
  }

  async function loadAdminUserById(userId) {
    const { users } = await loadAdminUsersData();
    return users.find(u => u.id === userId) || null;
  }

  if (u.pathname === '/api/admin/users' && req.method === 'GET') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    const { users, restaurants, summary } = await loadAdminUsersData();
    const q = slugify(u.searchParams.get('q') || '');
    const level = (u.searchParams.get('level') || 'all').toLowerCase();
    const status = (u.searchParams.get('status') || 'all').toLowerCase();

    const filtered = users.filter(usr => {
      if (status === 'active' && !usr.active) return false;
      if (status === 'inactive' && usr.active) return false;
      if (level !== 'all' && usr.access_level !== level) return false;
      if (q) {
        const hay = slugify(`${usr.name || ''} ${usr.email || ''} ${usr.phone || ''} ${usr.restaurant_roles.map(r => r.restaurant_name).join(' ')}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return json(res, 200, { users: filtered, restaurants, summary });
  }

  if (u.pathname === '/api/admin/users' && req.method === 'POST') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    const payload = await body(req).catch(() => ({}));
    const firstName = String(payload?.first_name || '').trim().replace(/\s+/g, ' ');
    const lastName = String(payload?.last_name || '').trim().replace(/\s+/g, ' ');
    const email = normalizeEmail(payload?.email);
    const password = String(payload?.password || '');
    const rawPhone = String(payload?.phone || '').trim();
    const roleGlobal = payload?.role_global === 'platform_admin' ? 'platform_admin' : 'user';
    const isActive = payload?.active === false ? 0 : 1;

    if (!firstName) return json(res, 400, { error: 'Nome é obrigatório.' });
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json(res, 400, { error: 'E-mail inválido.' });
    try { validatePassword(password); } catch (err) { return json(res, err.status || 400, { error: err.message }); }

    let phoneNormalized = null;
    if (rawPhone) {
      phoneNormalized = normalizePhone(rawPhone);
      if (!phoneNormalized) return json(res, 400, { error: 'Telefone inválido. Informe com DDI e DDD (8 a 15 dígitos).' });
    }

    const existing = await db.prepare('SELECT id FROM users WHERE lower(email)=?').get(email);
    if (existing) return json(res, 409, { error: 'Já existe uma conta cadastrada com este e-mail.' });

    const incomingRoles = Array.isArray(payload?.restaurant_roles) ? payload.restaurant_roles : [];
    const allowedRestRoles = new Set(['owner', 'manager', 'financial', 'waiter']);
    const dedupRoles = new Map();
    for (const item of incomingRoles) {
      if (!item || !item.restaurant_id || !allowedRestRoles.has(item.role)) continue;
      dedupRoles.set(String(item.restaurant_id), item.role);
    }
    for (const restId of dedupRoles.keys()) {
      const restRow = await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restId);
      if (!restRow) return json(res, 400, { error: `Restaurante não encontrado: ${restId}` });
    }

    const userId = randomUUID();
    const fullName = [firstName, lastName].filter(Boolean).join(' ');
    const effectiveRoleGlobal = isMasterEmail(email) ? 'platform_admin' : roleGlobal;

    await db.prepare(`
      INSERT INTO users (id, name, first_name, last_name, email, phone, password_hash, role_global, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, fullName, firstName, lastName || null, email, phoneNormalized, hashPassword(password), effectiveRoleGlobal, isActive);

    const customerId = await createCustomerProfile(db, userId, { marketingOptIn: false });
    if (phoneNormalized) {
      await db.prepare('UPDATE customer_profiles SET phone_e164=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(phoneNormalized, customerId);
    }

    for (const [restId, role] of dedupRoles.entries()) {
      await db.prepare(`
        INSERT INTO restaurant_user_roles (id, user_id, restaurant_id, role, active)
        VALUES (?, ?, ?, ?, 1)
      `).run(randomUUID(), userId, restId, role);
    }

    await logBiAudit(db, {
      userId: acc.user_id,
      action: 'master_create_user',
      resource: 'users',
      details: { created_user_id: userId, email, role_global: effectiveRoleGlobal }
    });

    const user = await loadAdminUserById(userId);
    return json(res, 201, { user });
  }

  const adminUserMatch = u.pathname.match(/^\/api\/admin\/users\/([\w-]+)$/);
  if (adminUserMatch && req.method === 'PATCH') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    const targetId = adminUserMatch[1];
    const target = await db.prepare('SELECT id, name, first_name, last_name, email, phone, role_global, active FROM users WHERE id=?').get(targetId);
    if (!target) return json(res, 404, { error: 'Usuário não encontrado.' });

    const payload = await body(req).catch(() => ({}));
    const nextActive = payload.active !== undefined ? Boolean(payload.active) : Boolean(target.active);
    const nextRoleGlobal = payload.role_global !== undefined
      ? (payload.role_global === 'platform_admin' ? 'platform_admin' : 'user')
      : (target.role_global || 'user');

    if (target.id === acc.user_id && (!nextActive || nextRoleGlobal !== 'platform_admin')) {
      return json(res, 400, { error: 'Você não pode desativar ou remover o nível Master da sua própria conta.' });
    }
    if (isMasterEmail(target.email) && (!nextActive || nextRoleGlobal !== 'platform_admin')) {
      return json(res, 400, { error: 'A conta Master principal não pode ser desativada ou rebaixada.' });
    }
    if (target.role_global === 'platform_admin' && (!nextActive || nextRoleGlobal !== 'platform_admin')) {
      const otherMasters = await db.prepare("SELECT COUNT(*) AS c FROM users WHERE role_global='platform_admin' AND active=1 AND id <> ?").get(target.id);
      if (Number(otherMasters?.c || 0) === 0) {
        return json(res, 400, { error: 'É necessário manter pelo menos um usuário Master ativo.' });
      }
    }

    const firstName = payload.first_name !== undefined
      ? String(payload.first_name || '').trim().replace(/\s+/g, ' ')
      : (target.first_name || String(target.name || '').split(' ')[0] || '');
    const lastName = payload.last_name !== undefined
      ? String(payload.last_name || '').trim().replace(/\s+/g, ' ')
      : (target.last_name || String(target.name || '').split(' ').slice(1).join(' '));
    if (!firstName) return json(res, 400, { error: 'Nome é obrigatório.' });

    let nextPhone = target.phone;
    if (payload.phone !== undefined) {
      const rawPhone = String(payload.phone || '').trim();
      if (!rawPhone) {
        nextPhone = null;
      } else {
        const normalized = normalizePhone(rawPhone);
        if (!normalized) return json(res, 400, { error: 'Telefone inválido. Informe com DDI e DDD (8 a 15 dígitos).' });
        nextPhone = normalized;
      }
    }

    const fullName = [firstName, lastName].filter(Boolean).join(' ');
    await db.prepare(`
      UPDATE users
      SET name=?, first_name=?, last_name=?, phone=?, active=?, role_global=?, updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(fullName, firstName, lastName || null, nextPhone, nextActive ? 1 : 0, nextRoleGlobal, target.id);

    if (payload.phone !== undefined) {
      await db.prepare('UPDATE customer_profiles SET phone_e164=?, updated_at=CURRENT_TIMESTAMP WHERE user_id=?').run(nextPhone, target.id);
    }
    if (!nextActive) {
      await db.prepare('DELETE FROM auth_sessions WHERE user_id=?').run(target.id);
    }

    await logBiAudit(db, {
      userId: acc.user_id,
      action: 'master_update_user',
      resource: 'users',
      details: { target_user_id: target.id, active: nextActive, role_global: nextRoleGlobal }
    });

    const user = await loadAdminUserById(target.id);
    return json(res, 200, { user });
  }

  if (adminUserMatch && req.method === 'DELETE') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    const targetId = adminUserMatch[1];
    const target = await db.prepare('SELECT id, email, role_global FROM users WHERE id=?').get(targetId);
    if (!target) return json(res, 404, { error: 'Usuário não encontrado.' });

    if (target.id === acc.user_id) {
      return json(res, 400, { error: 'Você não pode excluir sua própria conta Master.' });
    }
    if (isMasterEmail(target.email)) {
      return json(res, 400, { error: 'A conta Master principal não pode ser excluída.' });
    }
    if (target.role_global === 'platform_admin') {
      const otherMasters = await db.prepare("SELECT COUNT(*) AS c FROM users WHERE role_global='platform_admin' AND active=1 AND id <> ?").get(target.id);
      if (Number(otherMasters?.c || 0) === 0) {
        return json(res, 400, { error: 'Não é possível excluir o único usuário Master ativo.' });
      }
    }

    await db.transaction(async () => {
      await db.prepare('UPDATE reservations SET customer_id=NULL WHERE customer_id IN (SELECT id FROM customer_profiles WHERE user_id=?)').run(target.id);
      await db.prepare('DELETE FROM auth_sessions WHERE user_id=?').run(target.id);
      await db.prepare('DELETE FROM users WHERE id=?').run(target.id);
    });

    await logBiAudit(db, {
      userId: acc.user_id,
      action: 'master_delete_user',
      resource: 'users',
      details: { deleted_user_id: target.id, deleted_email: target.email }
    });

    return json(res, 200, { ok: true, deleted_id: target.id });
  }

  const adminUserRolesMatch = u.pathname.match(/^\/api\/admin\/users\/([\w-]+)\/restaurant-roles$/);
  if (adminUserRolesMatch && req.method === 'PUT') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    const targetId = adminUserRolesMatch[1];
    const target = await db.prepare('SELECT id FROM users WHERE id=?').get(targetId);
    if (!target) return json(res, 404, { error: 'Usuário não encontrado.' });

    const payload = await body(req).catch(() => ({}));
    const rawRoles = Array.isArray(payload?.roles) ? payload.roles : [];
    const allowedRoles = new Set(['owner', 'manager', 'financial', 'waiter']);
    const dedup = new Map();
    for (const item of rawRoles) {
      if (!item || !item.restaurant_id) continue;
      if (!allowedRoles.has(item.role)) {
        return json(res, 400, { error: `Papel inválido: ${item.role}` });
      }
      dedup.set(String(item.restaurant_id), item.role);
    }

    for (const restId of dedup.keys()) {
      const rest = await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restId);
      if (!rest) return json(res, 400, { error: `Restaurante não encontrado: ${restId}` });
    }

    await db.transaction(async () => {
      await db.prepare('DELETE FROM restaurant_user_roles WHERE user_id=?').run(target.id);
      for (const [restId, role] of dedup.entries()) {
        await db.prepare(`
          INSERT INTO restaurant_user_roles (id, user_id, restaurant_id, role, active)
          VALUES (?, ?, ?, ?, 1)
        `).run(randomUUID(), target.id, restId, role);
      }
    });

    await logBiAudit(db, {
      userId: acc.user_id,
      action: 'master_update_user_roles',
      resource: 'restaurant_user_roles',
      details: { target_user_id: target.id, roles: Array.from(dedup.entries()).map(([restaurant_id, role]) => ({ restaurant_id, role })) }
    });

    const user = await loadAdminUserById(target.id);
    return json(res, 200, { user });
  }

  const adminUserResetPwMatch = u.pathname.match(/^\/api\/admin\/users\/([\w-]+)\/reset-password$/);
  if (adminUserResetPwMatch && req.method === 'POST') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    const targetId = adminUserResetPwMatch[1];
    const target = await db.prepare('SELECT id, email FROM users WHERE id=?').get(targetId);
    if (!target) return json(res, 404, { error: 'Usuário não encontrado.' });

    const payload = await body(req).catch(() => ({}));
    const newPassword = String(payload?.new_password || '');
    try { validatePassword(newPassword); } catch (err) { return json(res, err.status || 400, { error: err.message }); }

    await db.prepare('UPDATE users SET password_hash=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(hashPassword(newPassword), target.id);

    if (payload?.revoke_sessions !== false) {
      if (target.id === acc.user_id && acc.session_id) {
        await db.prepare('DELETE FROM auth_sessions WHERE user_id=? AND id <> ?').run(target.id, acc.session_id);
      } else {
        await db.prepare('DELETE FROM auth_sessions WHERE user_id=?').run(target.id);
      }
    }

    await logBiAudit(db, {
      userId: acc.user_id,
      action: 'master_reset_password',
      resource: 'users',
      details: { target_user_id: target.id }
    });

    return json(res, 200, { ok: true, message: 'Senha redefinida com sucesso.' });
  }

  const adminUserRevokeMatch = u.pathname.match(/^\/api\/admin\/users\/([\w-]+)\/revoke-sessions$/);
  if (adminUserRevokeMatch && req.method === 'POST') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    const targetId = adminUserRevokeMatch[1];
    const target = await db.prepare('SELECT id FROM users WHERE id=?').get(targetId);
    if (!target) return json(res, 404, { error: 'Usuário não encontrado.' });

    const result = (target.id === acc.user_id && acc.session_id)
      ? await db.prepare('DELETE FROM auth_sessions WHERE user_id=? AND id <> ?').run(target.id, acc.session_id)
      : await db.prepare('DELETE FROM auth_sessions WHERE user_id=?').run(target.id);

    await logBiAudit(db, {
      userId: acc.user_id,
      action: 'master_revoke_sessions',
      resource: 'auth_sessions',
      details: { target_user_id: target.id, revoked_count: Number(result?.changes || 0) }
    });

    return json(res, 200, { ok: true, revoked_count: Number(result?.changes || 0) });
  }
  const ingredientCategoryMatch=u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/ingredient-categories$/);
  if (ingredientCategoryMatch && req.method==='POST') {
    const restaurantId=ingredientCategoryMatch[1];
    if (!await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restaurantId)) return json(res,404,{error:'Restaurante não encontrado.'});
    const data=await body(req); const requested=String(data.name||'Nova categoria').trim()||'Nova categoria';
    let name=requested; let index=2;
    while (await db.prepare('SELECT id FROM restaurant_ingredient_categories WHERE restaurant_id=? AND lower(name)=lower(?)').get(restaurantId,name)) name=`${requested} ${index++}`;
    const sortOrder=((await db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 AS value FROM restaurant_ingredient_categories WHERE restaurant_id=?').get(restaurantId)).value);
    const category={id:randomUUID(),restaurant_id:restaurantId,name,sort_order:sortOrder,active:1,source_category_id:null};
    await db.prepare('INSERT INTO restaurant_ingredient_categories (id,restaurant_id,name,sort_order,active,source_category_id) VALUES (@id,@restaurant_id,@name,@sort_order,@active,@source_category_id)').run(category);
    return json(res,201,{category});
  }
  const partnerMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/partners(?:\/([\w-]+))?$/);
  if (partnerMatch) {
    const restaurantId = partnerMatch[1];
    const partnerId = partnerMatch[2];
    if (!await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restaurantId)) return json(res, 404, { error: 'Restaurante não encontrado.' });

    // Seed default examples if empty
    const count = (await db.prepare('SELECT COUNT(*) AS total FROM restaurant_partners WHERE restaurant_id=?').get(restaurantId))?.total || 0;
    if (count === 0) {
      const supDelSolId = randomUUID();
      const supSerraId = randomUUID();
      const defaultSeeds = [
        {
          id: supDelSolId, restaurant_id: restaurantId, partner_type: 'supplier',
          name: 'Distribuidora Laticínios del Sol', trade_name: 'Laticínios del Sol', document_id: '80045612-3',
          phone: '+595981123456', email: 'vendas@laticiniosdelsol.py', address: 'Av. Eusebio Ayala, 1420', city: 'Assunção',
          vehicle_type: 'Caminhão Refrigerado', vehicle_plate: 'AA123BB', categories_text: 'Queijos, Muçarela, Provolone, Requeijão, Manteiga, Bacon',
          status: 'active', notes: 'Distribuidora completa de laticínios e frios. Entregas às terças e sextas pela manhã.',
          freight_cost: 30000, min_order_value: 150000, free_shipping_min: 400000, lead_time_days: 1, delivery_days: '[2,5]'
        },
        {
          id: supSerraId, restaurant_id: restaurantId, partner_type: 'supplier',
          name: 'Cogumelos & Hortaliças da Serra', trade_name: 'Cogumelos da Serra', document_id: '80077889-1',
          phone: '+595981778899', email: 'contato@cogumelosdaserra.py', address: 'Km 14 Ruta 2', city: 'San Lorenzo',
          vehicle_type: 'Furgão Térmico', vehicle_plate: 'COG-101', categories_text: 'Cogumelos Frescos, Tomate Cereja, Ervas Hidropônicas',
          status: 'active', notes: 'Produtor rural especialista em cogumelos frescos de estufa. Entrega diária rápida.',
          freight_cost: 15000, min_order_value: 40000, free_shipping_min: 200000, lead_time_days: 1, delivery_days: '[1,2,3,4,5,6]'
        },
        {
          id: randomUUID(), restaurant_id: restaurantId, partner_type: 'delivery',
          name: 'Carlos Mendoza', trade_name: 'Mendoza Entregas Express', document_id: '4567890',
          phone: '+595982987654', email: 'carlos.mendoza@delivery.py', address: 'Bairro Recoleta', city: 'Assunção',
          vehicle_type: 'Motocicleta Honda CG 160', vehicle_plate: 'PY-MOT-402', categories_text: 'Delivery Noturno, Entregas Rápidas',
          status: 'active', notes: 'Disponibilidade de terça a domingo a partir das 18h. Mochila térmica e máquina de cartão próprias.',
          freight_cost: 12000, min_order_value: 0, free_shipping_min: null, lead_time_days: 0, delivery_days: '[2,3,4,5,6,7]'
        },
        {
          id: randomUUID(), restaurant_id: restaurantId, partner_type: 'driver',
          name: 'Marcos Benítez', trade_name: 'VIP Valet & Transfer', document_id: '3210987',
          phone: '+595983555777', email: 'marcos.valet@vipservices.py', address: 'Villa Morra', city: 'Assunção',
          vehicle_type: 'Sedan Executivo Toyota Corolla', vehicle_plate: 'ABC-990', categories_text: 'Valet Parking, Transfer de Clientes VIP',
          status: 'active', notes: 'Serviço de manobrista oficial e transfer agendado para eventos e reservas comemorativas.',
          freight_cost: 0, min_order_value: 0, free_shipping_min: null, lead_time_days: 0, delivery_days: '[1,2,3,4,5,6,7]'
        }
      ];
      for (const s of defaultSeeds) {
        await db.prepare(`INSERT INTO restaurant_partners 
          (id, restaurant_id, partner_type, name, trade_name, document_id, phone, email, address, city, vehicle_type, vehicle_plate, categories_text, status, notes, freight_cost, min_order_value, free_shipping_min, lead_time_days, delivery_days)
          VALUES (@id, @restaurant_id, @partner_type, @name, @trade_name, @document_id, @phone, @email, @address, @city, @vehicle_type, @vehicle_plate, @categories_text, @status, @notes, @freight_cost, @min_order_value, @free_shipping_min, @lead_time_days, @delivery_days)`
        ).run(s);
      }

      // Seed catalog products for suppliers
      const defaultProducts = [
        // Laticínios del Sol (Distribuidora de múltiplos itens)
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: supDelSolId, name: 'Queijo Muçarela Peça', brand: 'Lactolanda', unit: 'kg', price: 38000, currency_code: 'PYG', min_quantity: 5, notes: 'Peça de aprox. 4kg a vácuo' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: supDelSolId, name: 'Queijo Provolone Defumado', brand: 'Trébol', unit: 'kg', price: 54000, currency_code: 'PYG', min_quantity: 2, notes: 'Defumação natural em madeira nobre' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: supDelSolId, name: 'Requeijão Cremoso Culinário', brand: 'Lactolanda', unit: 'kg', price: 29000, currency_code: 'PYG', min_quantity: 2, notes: 'Bisnaga 1.5kg uso culinário' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: supDelSolId, name: 'Bacon Fatiado Defumado', brand: 'Chortitzer', unit: 'kg', price: 46000, currency_code: 'PYG', min_quantity: 3, notes: 'Fatias regulares padrão' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: supDelSolId, name: 'Tomate Pelado em Lata', brand: 'Cirio', unit: 'kg', price: 22000, currency_code: 'PYG', min_quantity: 6, notes: 'Lata 2.5kg importado' },
        
        // Cogumelos da Serra (Produtor Especialista de 1 linha)
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: supSerraId, name: 'Cogumelo Paris Fresco Inteiro', brand: 'Da Serra Orgânico', unit: 'kg', price: 42000, currency_code: 'PYG', min_quantity: 2, notes: 'Colheita diária matinal, sem conservantes' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: supSerraId, name: 'Cogumelo Shimeji Preto Fresco', brand: 'Da Serra Orgânico', unit: 'kg', price: 58000, currency_code: 'PYG', min_quantity: 1, notes: 'Bandeja 500g ou a granel' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: supSerraId, name: 'Manjericão Hidropônico Fresco', brand: 'Da Serra Orgânico', unit: 'pct', price: 8000, currency_code: 'PYG', min_quantity: 5, notes: 'Maço fresco com raiz' }
      ];
      for (const p of defaultProducts) {
        await db.prepare(`INSERT INTO supplier_products (id, restaurant_id, partner_id, name, brand, unit, price, currency_code, min_quantity, notes, active)
          VALUES (@id, @restaurant_id, @partner_id, @name, @brand, @unit, @price, @currency_code, @min_quantity, @notes, 1)`
        ).run(p);
      }

      // Seed an initial completed purchase order for baseline metrics
      const orderId = randomUUID();
      await db.prepare(`INSERT INTO purchase_orders 
        (id, restaurant_id, partner_id, order_code, status, origin, subtotal_amount, freight_cost, total_amount, currency_code, expected_delivery_date, delivered_at, checked_at, divergence_notes)
        VALUES (?, ?, ?, 'OC-202611-001', 'conferido', 'estoque_minimo', 416000, 0, 416000, 'PYG', date('now', '-3 days'), datetime('now', '-3 days'), datetime('now', '-3 days'), 'Entrega recebida 100% conforme nota.')`
      ).run(orderId, restaurantId, supDelSolId);

      await db.prepare(`INSERT INTO purchase_order_items (id, purchase_order_id, supplier_product_id, ingredient_name, unit, quantity_requested, quantity_received, unit_price, total_item_price)
        VALUES (?, ?, ?, 'Queijo Muçarela Peça', 'kg', 10, 10, 37000, 370000)`
      ).run(randomUUID(), orderId, defaultProducts[0].id);

      await db.prepare(`INSERT INTO purchase_order_items (id, purchase_order_id, supplier_product_id, ingredient_name, unit, quantity_requested, quantity_received, unit_price, total_item_price)
        VALUES (?, ?, ?, 'Bacon Fatiado Defumado', 'kg', 1, 1, 46000, 46000)`
      ).run(randomUUID(), orderId, defaultProducts[3].id);
    }

    // Ensure default suppliers have realistic freight and supplier products populated
    const prodCount = (await db.prepare('SELECT COUNT(*) AS total FROM supplier_products WHERE restaurant_id=?').get(restaurantId))?.total || 0;
    if (prodCount === 0) {
      let delSol = await db.prepare("SELECT id FROM restaurant_partners WHERE restaurant_id=? AND (lower(name) LIKE '%del sol%' OR lower(trade_name) LIKE '%del sol%')").get(restaurantId);
      if (!delSol) {
        const id = randomUUID();
        await db.prepare(`INSERT INTO restaurant_partners 
          (id, restaurant_id, partner_type, name, trade_name, phone, categories_text, status, freight_cost, min_order_value, free_shipping_min, lead_time_days)
          VALUES (?, ?, 'supplier', 'Distribuidora Laticínios del Sol', 'Laticínios del Sol', '+595981123456', 'Queijos, Muçarela, Frios, Bacon, Laticínios', 'active', 30000, 150000, 400000, 1)`
        ).run(id, restaurantId);
        delSol = { id };
      } else {
        await db.prepare('UPDATE restaurant_partners SET freight_cost=30000, min_order_value=150000, free_shipping_min=400000 WHERE id=?').run(delSol.id);
      }

      let serra = await db.prepare("SELECT id FROM restaurant_partners WHERE restaurant_id=? AND (lower(name) LIKE '%serra%' OR lower(trade_name) LIKE '%serra%')").get(restaurantId);
      if (!serra) {
        const id = randomUUID();
        await db.prepare(`INSERT INTO restaurant_partners 
          (id, restaurant_id, partner_type, name, trade_name, phone, categories_text, status, freight_cost, min_order_value, free_shipping_min, lead_time_days)
          VALUES (?, ?, 'supplier', 'Cogumelos & Hortaliças da Serra', 'Cogumelos da Serra', '+595981778899', 'Cogumelos Frescos, Tomate Cereja, Ervas Hidropônicas', 'active', 15000, 40000, 200000, 1)`
        ).run(id, restaurantId);
        serra = { id };
      } else {
        await db.prepare('UPDATE restaurant_partners SET freight_cost=15000, min_order_value=40000, free_shipping_min=200000 WHERE id=?').run(serra.id);
      }

      const defaultProducts = [
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: delSol.id, name: 'Queijo Muçarela Peça', brand: 'Lactolanda', unit: 'kg', price: 38000, currency_code: 'PYG', min_quantity: 5, notes: 'Peça de aprox. 4kg a vácuo' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: delSol.id, name: 'Queijo Provolone Defumado', brand: 'Trébol', unit: 'kg', price: 54000, currency_code: 'PYG', min_quantity: 2, notes: 'Defumação natural em madeira nobre' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: delSol.id, name: 'Requeijão Cremoso Culinário', brand: 'Lactolanda', unit: 'kg', price: 29000, currency_code: 'PYG', min_quantity: 2, notes: 'Bisnaga 1.5kg uso culinário' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: delSol.id, name: 'Bacon Fatiado Defumado', brand: 'Chortitzer', unit: 'kg', price: 46000, currency_code: 'PYG', min_quantity: 3, notes: 'Fatias regulares padrão' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: delSol.id, name: 'Tomate Pelado em Lata', brand: 'Cirio', unit: 'kg', price: 22000, currency_code: 'PYG', min_quantity: 6, notes: 'Lata 2.5kg importado' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: serra.id, name: 'Cogumelo Paris Fresco Inteiro', brand: 'Da Serra Orgânico', unit: 'kg', price: 42000, currency_code: 'PYG', min_quantity: 2, notes: 'Colheita diária matinal, sem conservantes' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: serra.id, name: 'Cogumelo Shimeji Preto Fresco', brand: 'Da Serra Orgânico', unit: 'kg', price: 58000, currency_code: 'PYG', min_quantity: 1, notes: 'Bandeja 500g ou a granel' },
        { id: randomUUID(), restaurant_id: restaurantId, partner_id: serra.id, name: 'Manjericão Hidropônico Fresco', brand: 'Da Serra Orgânico', unit: 'pct', price: 8000, currency_code: 'PYG', min_quantity: 5, notes: 'Maço fresco com raiz' }
      ];
      for (const p of defaultProducts) {
        await db.prepare(`INSERT INTO supplier_products (id, restaurant_id, partner_id, name, brand, unit, price, currency_code, min_quantity, notes, active)
          VALUES (@id, @restaurant_id, @partner_id, @name, @brand, @unit, @price, @currency_code, @min_quantity, @notes, 1)`
        ).run(p);
      }

      // Also ensure baseline purchase orders and order items for metrics
      const existingOrdersCount = (await db.prepare('SELECT COUNT(*) AS total FROM purchase_orders WHERE restaurant_id=?').get(restaurantId))?.total || 0;
      if (existingOrdersCount === 0) {
        const orderId = randomUUID();
        await db.prepare(`INSERT INTO purchase_orders 
          (id, restaurant_id, partner_id, order_code, status, origin, subtotal_amount, freight_cost, total_amount, currency_code, expected_delivery_date, delivered_at, checked_at, divergence_notes)
          VALUES (?, ?, ?, 'OC-202611-001', 'conferido', 'estoque_minimo', 416000, 0, 416000, 'PYG', date('now', '-3 days'), datetime('now', '-3 days'), datetime('now', '-3 days'), 'Entrega recebida 100% conforme nota.')`
        ).run(orderId, restaurantId, delSol.id);

        await db.prepare(`INSERT INTO purchase_order_items (id, purchase_order_id, supplier_product_id, ingredient_name, unit, quantity_requested, quantity_received, unit_price, total_item_price)
          VALUES (?, ?, ?, 'Queijo Muçarela Peça', 'kg', 10, 10, 37000, 370000)`
        ).run(randomUUID(), orderId, defaultProducts[0].id);

        await db.prepare(`INSERT INTO purchase_order_items (id, purchase_order_id, supplier_product_id, ingredient_name, unit, quantity_requested, quantity_received, unit_price, total_item_price)
          VALUES (?, ?, ?, 'Bacon Fatiado Defumado', 'kg', 1, 1, 46000, 46000)`
        ).run(randomUUID(), orderId, defaultProducts[3].id);
      }
    }

    if (req.method === 'GET' && !partnerId) {
      const type = u.searchParams.get('type');
      const q = (u.searchParams.get('q') || '').toLowerCase().trim();
      let sql = 'SELECT * FROM restaurant_partners WHERE restaurant_id=?';
      const params = [restaurantId];
      if (type && ['supplier', 'delivery', 'driver'].includes(type)) {
        sql += ' AND partner_type=?';
        params.push(type);
      }
      if (q) {
        sql += ' AND (lower(name) LIKE ? OR lower(trade_name) LIKE ? OR lower(phone) LIKE ? OR lower(document_id) LIKE ? OR lower(vehicle_plate) LIKE ? OR lower(categories_text) LIKE ?)';
        params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
      }
      sql += ' ORDER BY created_at DESC';
      return json(res, 200, await db.prepare(sql).all(...params));
    }

    if (req.method === 'POST' && !partnerId) {
      const d = await body(req);
      if (!d.name || !d.name.trim()) return json(res, 400, { error: 'O nome do parceiro é obrigatório.' });
      if (!['supplier', 'delivery', 'driver'].includes(d.partner_type)) return json(res, 400, { error: 'Tipo de parceiro inválido.' });
      const id = randomUUID();
      await db.prepare(`INSERT INTO restaurant_partners 
        (id, restaurant_id, partner_type, name, trade_name, document_id, phone, email, address, city, vehicle_type, vehicle_plate, categories_text, status, notes, freight_cost, min_order_value, free_shipping_min, lead_time_days, delivery_days)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        id, restaurantId, d.partner_type, d.name.trim(), d.trade_name?.trim() || null,
        d.document_id?.trim() || null, d.phone?.trim() || null, d.email?.trim() || null,
        d.address?.trim() || null, d.city?.trim() || null, d.vehicle_type?.trim() || null,
        d.vehicle_plate?.trim() || null, d.categories_text?.trim() || null, d.status || 'active', d.notes?.trim() || null,
        Number(d.freight_cost || 0), Number(d.min_order_value || 0),
        (d.free_shipping_min !== undefined && d.free_shipping_min !== null && d.free_shipping_min !== '') ? Number(d.free_shipping_min) : null,
        parseInt(d.lead_time_days || '1', 10),
        typeof d.delivery_days === 'string' ? d.delivery_days : JSON.stringify(d.delivery_days || [1,2,3,4,5,6])
      );
      return json(res, 201, await db.prepare('SELECT * FROM restaurant_partners WHERE id=?').get(id));
    }

    if (req.method === 'PUT' && partnerId) {
      const d = await body(req);
      if (!d.name || !d.name.trim()) return json(res, 400, { error: 'O nome do parceiro é obrigatório.' });
      await db.prepare(`UPDATE restaurant_partners SET 
        partner_type=?, name=?, trade_name=?, document_id=?, phone=?, email=?, address=?, city=?,
        vehicle_type=?, vehicle_plate=?, categories_text=?, status=?, notes=?,
        freight_cost=?, min_order_value=?, free_shipping_min=?, lead_time_days=?, delivery_days=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND restaurant_id=?`
      ).run(
        d.partner_type || 'supplier', d.name.trim(), d.trade_name?.trim() || null,
        d.document_id?.trim() || null, d.phone?.trim() || null, d.email?.trim() || null,
        d.address?.trim() || null, d.city?.trim() || null, d.vehicle_type?.trim() || null,
        d.vehicle_plate?.trim() || null, d.categories_text?.trim() || null, d.status || 'active', d.notes?.trim() || null,
        Number(d.freight_cost || 0), Number(d.min_order_value || 0),
        (d.free_shipping_min !== undefined && d.free_shipping_min !== null && d.free_shipping_min !== '') ? Number(d.free_shipping_min) : null,
        parseInt(d.lead_time_days || '1', 10),
        typeof d.delivery_days === 'string' ? d.delivery_days : JSON.stringify(d.delivery_days || [1,2,3,4,5,6]),
        partnerId, restaurantId
      );
      return json(res, 200, await db.prepare('SELECT * FROM restaurant_partners WHERE id=?').get(partnerId));
    }

    if (req.method === 'DELETE' && partnerId) {
      await db.prepare('DELETE FROM restaurant_partners WHERE id=? AND restaurant_id=?').run(partnerId, restaurantId);
      res.writeHead(204);
      res.end();
      return;
    }
  }

  // --- CATÁLOGO DE PRODUTOS DE FORNECEDORES (UPSTREAM B2B) ---
  const supProdMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/supplier-products(?:\/([\w-]+))?$/);
  if (supProdMatch) {
    const restaurantId = supProdMatch[1];
    const productId = supProdMatch[2];
    if (!await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restaurantId)) return json(res, 404, { error: 'Restaurante não encontrado.' });

    if (req.method === 'GET' && !productId) {
      const partnerId = u.searchParams.get('partner_id');
      const q = (u.searchParams.get('q') || '').toLowerCase().trim();
      let sql = `
        SELECT sp.*, p.name AS partner_name, p.trade_name AS partner_trade_name,
               p.freight_cost, p.min_order_value, p.free_shipping_min, p.phone AS partner_phone
        FROM supplier_products sp
        JOIN restaurant_partners p ON p.id = sp.partner_id
        WHERE sp.restaurant_id=?
      `;
      const params = [restaurantId];
      if (partnerId) {
        sql += ' AND sp.partner_id=?';
        params.push(partnerId);
      }
      if (q) {
        sql += ' AND (lower(sp.name) LIKE ? OR lower(COALESCE(sp.brand,"")) LIKE ?)';
        params.push(`%${q}%`, `%${q}%`);
      }
      sql += ' ORDER BY sp.name ASC';
      return json(res, 200, await db.prepare(sql).all(...params));
    }

    if (req.method === 'POST' && !productId) {
      const d = await body(req);
      if (!d.partner_id) return json(res, 400, { error: 'Fornecedor é obrigatório.' });
      if (!d.name || !d.name.trim()) return json(res, 400, { error: 'Nome do insumo é obrigatório.' });
      if (d.price === undefined || Number(d.price) < 0) return json(res, 400, { error: 'Preço inválido.' });
      const id = randomUUID();
      await db.prepare(`
        INSERT INTO supplier_products (id, restaurant_id, partner_id, ingredient_code, name, brand, unit, price, currency_code, min_quantity, notes, active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, restaurantId, d.partner_id, d.ingredient_code || null, d.name.trim(),
        d.brand?.trim() || null, d.unit || 'kg', Number(d.price), d.currency_code || 'PYG',
        Number(d.min_quantity || 1), d.notes?.trim() || null, d.active !== undefined ? (d.active ? 1 : 0) : 1
      );
      return json(res, 201, await db.prepare('SELECT * FROM supplier_products WHERE id=?').get(id));
    }

    if (req.method === 'PUT' && productId) {
      const d = await body(req);
      await db.prepare(`
        UPDATE supplier_products SET
          name=?, brand=?, unit=?, price=?, currency_code=?, min_quantity=?, notes=?, active=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND restaurant_id=?
      `).run(
        d.name.trim(), d.brand?.trim() || null, d.unit || 'kg', Number(d.price || 0),
        d.currency_code || 'PYG', Number(d.min_quantity || 1), d.notes?.trim() || null,
        d.active ? 1 : 0, productId, restaurantId
      );
      return json(res, 200, await db.prepare('SELECT * FROM supplier_products WHERE id=?').get(productId));
    }

    if (req.method === 'DELETE' && productId) {
      await db.prepare('DELETE FROM supplier_products WHERE id=? AND restaurant_id=?').run(productId, restaurantId);
      res.writeHead(204);
      res.end();
      return;
    }
  }

  // --- MOTOR DE OTIMIZAÇÃO: CESTA ÓTIMA COM FRETE ---
  const optimizeMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/purchases\/optimize-basket$/);
  if (optimizeMatch && req.method === 'POST') {
    const restaurantId = optimizeMatch[1];
    if (!await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restaurantId)) return json(res, 404, { error: 'Restaurante não encontrado.' });
    const d = await body(req);
    const requestedItems = Array.isArray(d.items) ? d.items : [];
    if (requestedItems.length === 0) return json(res, 400, { error: 'Lista de itens vazia para cotação.' });

    const allSupplierProducts = await db.prepare(`
      SELECT sp.*, p.name AS partner_name, p.trade_name AS partner_trade_name,
             p.freight_cost, p.min_order_value, p.free_shipping_min, p.phone AS partner_phone
      FROM supplier_products sp
      JOIN restaurant_partners p ON p.id=sp.partner_id
      WHERE sp.restaurant_id=? AND sp.active=1 AND p.status='active'
    `).all(restaurantId);

    const matchedItems = [];
    const unmatchedItems = [];

    for (const reqItem of requestedItems) {
      const term = (reqItem.name || '').toLowerCase().trim();
      const qty = Number(reqItem.quantity || 1);
      const unit = reqItem.unit || 'kg';

      const candidates = allSupplierProducts.filter(sp => {
        const spName = sp.name.toLowerCase();
        return spName.includes(term) || term.includes(spName);
      });

      if (candidates.length === 0) {
        unmatchedItems.push({ name: reqItem.name, quantity: qty, unit, reason: 'Nenhum fornecedor cadastrado para este insumo' });
      } else {
        matchedItems.push({
          requested: { name: reqItem.name, quantity: qty, unit },
          candidates: candidates.map(c => ({
            product_id: c.id,
            product_name: c.name,
            brand: c.brand,
            partner_id: c.partner_id,
            partner_name: c.partner_name,
            partner_phone: c.partner_phone,
            freight_cost: c.freight_cost,
            min_order_value: c.min_order_value,
            free_shipping_min: c.free_shipping_min,
            unit: c.unit,
            unit_price: c.price,
            quantity: qty,
            line_total: c.price * qty
          }))
        });
      }
    }

    if (matchedItems.length === 0) {
      return json(res, 200, {
        optimal_plan: [],
        total_cost: 0,
        total_items_cost: 0,
        total_freight: 0,
        unmatched_items: unmatchedItems,
        message: 'Nenhum dos insumos solicitados possui fornecedor cadastrado.'
      });
    }

    const supplierIds = [...new Set(matchedItems.flatMap(m => m.candidates.map(c => c.partner_id)))];

    function evaluatePlan(planObj) {
      let itemsCost = 0;
      let freightTotal = 0;
      const orders = [];
      for (const pid of Object.keys(planObj)) {
        const pData = planObj[pid];
        const subtotal = pData.items.reduce((acc, it) => acc + it.line_total, 0);
        const freeShip = pData.partner.free_shipping_min && subtotal >= pData.partner.free_shipping_min;
        const freight = freeShip ? 0 : (pData.partner.freight_cost || 0);
        itemsCost += subtotal;
        freightTotal += freight;
        orders.push({
          partner_id: pid,
          partner_name: pData.partner.partner_name,
          partner_phone: pData.partner.partner_phone,
          items: pData.items,
          subtotal,
          freight_cost: freight,
          free_shipping_applied: !!freeShip,
          min_order_value: pData.partner.min_order_value || 0,
          min_order_met: subtotal >= (pData.partner.min_order_value || 0),
          total: subtotal + freight
        });
      }
      return { orders, itemsCost, freightTotal, totalCost: itemsCost + freightTotal };
    }

    // Strategy 1: Individual Lowest Unit Price
    const strategyIndividual = {};
    for (const m of matchedItems) {
      const sorted = [...m.candidates].sort((a, b) => a.unit_price - b.unit_price);
      const best = sorted[0];
      if (!strategyIndividual[best.partner_id]) strategyIndividual[best.partner_id] = { partner: best, items: [] };
      strategyIndividual[best.partner_id].items.push(best);
    }
    const evalIndividual = evaluatePlan(strategyIndividual);

    let bestPlan = evalIndividual;
    let strategyNote = 'Combinação de especialistas pelo menor preço por quilo/unidade.';

    // Strategy 2: Consolidate with single multi-product distributor if freights make it cheaper
    for (const sid of supplierIds) {
      const canSupplyAll = matchedItems.every(m => m.candidates.some(c => c.partner_id === sid));
      if (canSupplyAll) {
        const singlePlan = { [sid]: { partner: matchedItems[0].candidates.find(c => c.partner_id === sid), items: [] } };
        for (const m of matchedItems) {
          singlePlan[sid].items.push(m.candidates.find(c => c.partner_id === sid));
        }
        const evalSingle = evaluatePlan(singlePlan);
        if (evalSingle.totalCost < bestPlan.totalCost) {
          const savings = bestPlan.totalCost - evalSingle.totalCost;
          bestPlan = evalSingle;
          strategyNote = `Economia de Frete! Concentrar a compra no fornecedor ${evalSingle.orders[0].partner_name} economizou ${savings.toLocaleString('pt-BR')} PYG eliminando múltiplos fretes.`;
        }
      }
    }

    return json(res, 200, {
      optimal_plan: bestPlan.orders,
      total_items_cost: bestPlan.itemsCost,
      total_freight: bestPlan.freightTotal,
      total_cost: bestPlan.totalCost,
      unmatched_items: unmatchedItems,
      strategy_note: strategyNote,
      comparison: {
        unconsolidated_total: evalIndividual.totalCost,
        optimal_total: bestPlan.totalCost,
        net_savings: Math.max(0, evalIndividual.totalCost - bestPlan.totalCost)
      }
    });
  }

  // --- MOTOR PREDITIVO: SUGESTÃO DE REPOSIÇÃO BASEADA EM RESERVAS ---
  const suggestMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/purchases\/suggestions$/);
  if (suggestMatch && req.method === 'GET') {
    const restaurantId = suggestMatch[1];
    if (!await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restaurantId)) return json(res, 404, { error: 'Restaurante não encontrado.' });

    const resData = await db.prepare(`
      SELECT COUNT(*) AS total_reservations,
             COALESCE(SUM(adults_count + children_count), 0) AS total_guests
      FROM reservations
      WHERE restaurant_id=? AND reservation_date >= date('now') AND reservation_date <= date('now', '+7 days')
        AND status IN ('confirmed', 'pending', 'checked_in')
    `).get(restaurantId);

    const guests = Math.max(resData.total_guests || 0, 35);

    const suggestedDemand = [
      { name: 'Queijo Muçarela Peça', quantity: Math.ceil(guests * 0.35), unit: 'kg', reason: `Previsão para ${guests} comensais nas reservas da semana` },
      { name: 'Tomate Pelado em Lata', quantity: Math.ceil(guests * 0.25), unit: 'kg', reason: 'Consumo projetado em pizzas e molhos do cardápio' },
      { name: 'Cogumelo Paris Fresco Inteiro', quantity: Math.ceil(guests * 0.12), unit: 'kg', reason: 'Insumo fresco especialista com giro rápido de 48h' },
      { name: 'Bacon Fatiado Defumado', quantity: Math.ceil(guests * 0.15), unit: 'kg', reason: 'Reposição de guarnições e recheios' },
      { name: 'Manjericão Hidropônico Fresco', quantity: Math.max(4, Math.ceil(guests * 0.08)), unit: 'pct', reason: 'Aroma fresco e finalização de pratos' }
    ];

    return json(res, 200, {
      forecast_period: 'Próximos 7 dias',
      total_reservations: resData.total_reservations || 0,
      expected_guests: guests,
      suggested_items: suggestedDemand
    });
  }

  // --- ORDENS DE COMPRA (PURCHASE ORDERS) ---
  const orderMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/purchase-orders(?:\/([\w-]+))?$/);
  if (orderMatch) {
    const restaurantId = orderMatch[1];
    const orderId = orderMatch[2];
    if (!await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restaurantId)) return json(res, 404, { error: 'Restaurante não encontrado.' });

    if (req.method === 'GET' && !orderId) {
      const orders = await db.prepare(`
        SELECT po.*, p.name AS partner_name, p.trade_name AS partner_trade_name, p.phone AS partner_phone
        FROM purchase_orders po
        JOIN restaurant_partners p ON p.id=po.partner_id
        WHERE po.restaurant_id=?
        ORDER BY po.created_at DESC
      `).all(restaurantId);

      for (const ord of orders) {
        ord.items = await db.prepare('SELECT * FROM purchase_order_items WHERE purchase_order_id=?').all(ord.id);
      }
      return json(res, 200, orders);
    }

    if (req.method === 'POST' && !orderId) {
      const d = await body(req);
      if (!d.partner_id) return json(res, 400, { error: 'Fornecedor obrigatório.' });
      const items = Array.isArray(d.items) ? d.items : [];
      if (items.length === 0) return json(res, 400, { error: 'A ordem de compra precisa conter ao menos um item.' });

      const newId = randomUUID();
      const seq = ((await db.prepare('SELECT COUNT(*) AS total FROM purchase_orders WHERE restaurant_id=?').get(restaurantId))?.total || 0) + 1;
      const orderCode = `OC-${new Date().toISOString().slice(0,7).replace('-','')}-${String(seq).padStart(3, '0')}`;

      const subtotal = items.reduce((acc, it) => acc + (Number(it.unit_price || 0) * Number(it.quantity_requested || 1)), 0);
      const freight = Number(d.freight_cost || 0);
      const total = subtotal + freight;

      await db.prepare(`
        INSERT INTO purchase_orders (id, restaurant_id, partner_id, order_code, status, origin, subtotal_amount, freight_cost, total_amount, currency_code, expected_delivery_date, divergence_notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        newId, restaurantId, d.partner_id, orderCode, d.status || 'aprovado',
        d.origin || 'manual', subtotal, freight, total, d.currency_code || 'PYG',
        d.expected_delivery_date || null, d.divergence_notes || null
      );

      for (const it of items) {
        await db.prepare(`
          INSERT INTO purchase_order_items (id, purchase_order_id, supplier_product_id, ingredient_name, unit, quantity_requested, quantity_received, unit_price, total_item_price)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          randomUUID(), newId, it.supplier_product_id || null, it.name || it.ingredient_name,
          it.unit || 'kg', Number(it.quantity_requested || it.quantity || 1),
          it.quantity_received !== undefined ? Number(it.quantity_received) : null,
          Number(it.unit_price || 0),
          Number(it.unit_price || 0) * Number(it.quantity_requested || it.quantity || 1)
        );
      }

      const created = await db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(newId);
      created.items = await db.prepare('SELECT * FROM purchase_order_items WHERE purchase_order_id=?').all(newId);
      return json(res, 201, created);
    }

    if (req.method === 'PATCH' && orderId) {
      const d = await body(req);
      const order = await db.prepare('SELECT * FROM purchase_orders WHERE id=? AND restaurant_id=?').get(orderId, restaurantId);
      if (!order) return json(res, 404, { error: 'Ordem de compra não encontrada.' });

      let newStatus = d.status || order.status;
      let deliveredAt = order.delivered_at;
      let checkedAt = order.checked_at;
      if (newStatus === 'entregue' && !deliveredAt) deliveredAt = new Date().toISOString();
      if (newStatus === 'conferido') {
        if (!deliveredAt) deliveredAt = new Date().toISOString();
        checkedAt = new Date().toISOString();
      }

      await db.prepare(`
        UPDATE purchase_orders SET
          status=?, delivered_at=?, checked_at=?, divergence_notes=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=?
      `).run(newStatus, deliveredAt, checkedAt, d.divergence_notes !== undefined ? d.divergence_notes : order.divergence_notes, orderId);

      // Update received quantities if sent
      if (Array.isArray(d.items_received)) {
        for (const ir of d.items_received) {
          if (ir.item_id) {
            await db.prepare('UPDATE purchase_order_items SET quantity_received=? WHERE id=? AND purchase_order_id=?').run(Number(ir.quantity_received), ir.item_id, orderId);
          }
        }
      }

      const updated = await db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(orderId);
      updated.items = await db.prepare('SELECT * FROM purchase_order_items WHERE purchase_order_id=?').all(orderId);
      return json(res, 200, updated);
    }
  }

  // --- MÉTRICAS DE COMPRAS E PREÇO MÉDIO PONDERADO ---
  const metricsMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/purchases\/metrics$/);
  if (metricsMatch && req.method === 'GET') {
    const restaurantId = metricsMatch[1];
    if (!await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restaurantId)) return json(res, 404, { error: 'Restaurante não encontrado.' });

    const totals = await db.prepare(`
      SELECT COUNT(*) AS total_orders,
             COALESCE(SUM(total_amount), 0) AS total_spend_pyg,
             COALESCE(SUM(freight_cost), 0) AS total_freight_pyg
      FROM purchase_orders
      WHERE restaurant_id=? AND status IN ('aprovado', 'notificado', 'entregue', 'conferido')
    `).get(restaurantId);

    const productMetrics = await db.prepare(`
      SELECT 
        poi.ingredient_name,
        poi.unit,
        COUNT(DISTINCT po.id) AS orders_count,
        SUM(poi.quantity_requested) AS total_quantity,
        SUM(poi.total_item_price) AS total_spend,
        ROUND(SUM(poi.total_item_price) / SUM(poi.quantity_requested), 2) AS weighted_avg_price,
        MIN(poi.unit_price) AS min_price,
        MAX(poi.unit_price) AS max_price
      FROM purchase_order_items poi
      JOIN purchase_orders po ON po.id = poi.purchase_order_id
      WHERE po.restaurant_id=? AND po.status IN ('aprovado', 'notificado', 'entregue', 'conferido')
      GROUP BY lower(poi.ingredient_name), poi.unit
      ORDER BY total_spend DESC
    `).all(restaurantId);

    // Calculate price spike alert for each
    const enriched = await Promise.all(productMetrics.map(async pm => {
      const latest = await db.prepare(`
        SELECT poi.unit_price, po.created_at
        FROM purchase_order_items poi
        JOIN purchase_orders po ON po.id = poi.purchase_order_id
        WHERE po.restaurant_id=? AND lower(poi.ingredient_name) = lower(?)
        ORDER BY po.created_at DESC LIMIT 1
      `).get(restaurantId, pm.ingredient_name);

      const latestPrice = latest?.unit_price || pm.weighted_avg_price;
      const spikeAlert = latestPrice > (pm.weighted_avg_price * 1.15);
      return {
        ...pm,
        latest_price: latestPrice,
        price_spike_alert: spikeAlert,
        variation_pct: pm.weighted_avg_price > 0 ? Math.round(((latestPrice - pm.weighted_avg_price) / pm.weighted_avg_price) * 100) : 0
      };
    }));

    return json(res, 200, {
      summary: {
        total_orders: totals.total_orders || 0,
        total_spend_pyg: totals.total_spend_pyg || 0,
        total_freight_pyg: totals.total_freight_pyg || 0,
        freight_ratio_pct: totals.total_spend_pyg > 0 ? Math.round((totals.total_freight_pyg / totals.total_spend_pyg) * 100) : 0
      },
      products: enriched
    });
  }

  // --- RESTAURANT PULSE ROTAS PÚBLICAS & OPERACIONAIS ---
  const pulseTrackMatch = u.pathname.match(/^\/api\/public\/restaurants\/([a-z0-9-]+)\/pulse\/track-view$/);
  if (pulseTrackMatch && req.method === 'POST') {
    const slug = pulseTrackMatch[1];
    const r = await db.prepare('SELECT id FROM restaurants WHERE slug=?').get(slug);
    if (!r) return json(res, 404, { error: 'Restaurante não encontrado.' });
    await trackPulseMetric(r.id, 'page_views', 1);
    return json(res, 200, { ok: true, message: 'Visualização registrada para IPR.' });
  }

  const pulseGetMatch = u.pathname.match(/^\/api\/public\/restaurants\/([a-z0-9-]+)\/pulse$/);
  if (pulseGetMatch && req.method === 'GET') {
    const slug = pulseGetMatch[1];
    const r = await db.prepare('SELECT id FROM restaurants WHERE slug=?').get(slug);
    if (!r) return json(res, 404, { error: 'Restaurante não encontrado.' });
    await runCleaningSweep(r.id);
    const qDate = u.searchParams.get('date');
    const qTime = u.searchParams.get('time');
    const qGuests = parseInt(u.searchParams.get('guests') || '2', 10);
    const pulse = await calculateRestaurantPulse(r.id, qDate, qTime, qGuests);
    return json(res, 200, pulse);
  }

  const pulseSettingsMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/pulse\/settings$/);
  if (pulseSettingsMatch && req.method === 'GET') {
    const restId = pulseSettingsMatch[1];
    const settings = await getRestaurantPulseSettings(restId);
    return json(res, 200, settings);
  }
  if (pulseSettingsMatch && req.method === 'PUT') {
    const restId = pulseSettingsMatch[1];
    const d = await body(req);
    const current = await getRestaurantPulseSettings(restId);
    const noShowPolicy = normalizeNoShowPolicy({
      no_show_auto_release_enabled: d.no_show_auto_release_enabled ?? current.no_show_auto_release_enabled,
      no_show_grace_confirmed_min: d.no_show_grace_confirmed_min ?? current.no_show_grace_confirmed_min,
      no_show_grace_on_the_way_min: d.no_show_grace_on_the_way_min ?? current.no_show_grace_on_the_way_min,
      no_show_grace_deposit_paid_min: d.no_show_grace_deposit_paid_min ?? current.no_show_grace_deposit_paid_min,
      no_show_warning_lead_min: d.no_show_warning_lead_min ?? current.no_show_warning_lead_min
    });
    await db.prepare(`
      UPDATE restaurant_pulse_settings SET
        threshold_tranquilo = ?,
        threshold_moderado = ?,
        threshold_intenso = ?,
        cleaning_buffer_min = ?,
        default_duration_min = ?,
        enable_pulse = ?,
        enable_ipr = ?,
        no_show_auto_release_enabled = ?,
        no_show_grace_confirmed_min = ?,
        no_show_grace_on_the_way_min = ?,
        no_show_grace_deposit_paid_min = ?,
        no_show_warning_lead_min = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE restaurant_id = ?
    `).run(
      Number(d.threshold_tranquilo ?? current.threshold_tranquilo ?? 25),
      Number(d.threshold_moderado ?? current.threshold_moderado ?? 50),
      Number(d.threshold_intenso ?? current.threshold_intenso ?? 80),
      Number(d.cleaning_buffer_min ?? current.cleaning_buffer_min ?? 15),
      Number(d.default_duration_min ?? current.default_duration_min ?? 90),
      d.enable_pulse === undefined ? (current.enable_pulse ? 1 : 0) : (d.enable_pulse === false || Number(d.enable_pulse) === 0 ? 0 : 1),
      d.enable_ipr === undefined ? (current.enable_ipr ? 1 : 0) : (d.enable_ipr === false || Number(d.enable_ipr) === 0 ? 0 : 1),
      noShowPolicy.no_show_auto_release_enabled,
      noShowPolicy.no_show_grace_confirmed_min,
      noShowPolicy.no_show_grace_on_the_way_min,
      noShowPolicy.no_show_grace_deposit_paid_min,
      noShowPolicy.no_show_warning_lead_min,
      restId
    );
    return json(res, 200, { ok: true, settings: await getRestaurantPulseSettings(restId) });
  }

  const pulseOpMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/pulse\/operational$/);
  if (pulseOpMatch && req.method === 'GET') {
    const restId = pulseOpMatch[1];
    await Promise.all([runNoShowSweep(restId), runCleaningSweep(restId)]);
    const r = await db.prepare('SELECT id, name, slug, timezone FROM restaurants WHERE id=?').get(restId);
    if (!r) return json(res, 404, { error: 'Restaurante não encontrado.' });
    const period = u.searchParams.get('period') || 'today';
    const operationalData = await getPulseOperationalData(restId, period);
    return json(res, 200, operationalData);
  }

  // --- MÓDULO DE RESERVAS & OPERAÇÃO (ETAPA 2) ---
  const availMatch = u.pathname.match(/^\/api\/public\/restaurants\/([a-z0-9-]+)\/reservation-availability$/);
  if (availMatch && req.method === 'GET') {
    await expirePendingReservationDeposits();
    const slug = availMatch[1];
    const restaurant = await db.prepare("SELECT id, name, slug, timezone FROM restaurants WHERE slug=? AND status='published'").get(slug);
    if (!restaurant) return json(res, 404, { error: 'Restaurante não encontrado.' });
    const restId = restaurant.id;
    await Promise.all([runNoShowSweep(restId), runCleaningSweep(restId)]);
    const date = u.searchParams.get('date');
    const time = u.searchParams.get('time');
    const adults = parseInt(u.searchParams.get('adults') || '2', 10);
    const children = parseInt(u.searchParams.get('children') || '0', 10);
    const babies = parseInt(u.searchParams.get('babies') || '0', 10);
    const totalGuests = adults + children + babies;
    const seatedGuests = adults + children;
    const durationMin = parseInt(u.searchParams.get('duration_min') || '90', 10);

    const tables = await db.prepare(`
      SELECT t.id, t.table_code, t.layout_x, t.layout_y, t.capacity_min, t.capacity_max,
             t.table_type_id, t.climate_controlled, t.heated, t.allows_grouping, t.current_status, t.qr_code_token,
             tt.icon_key, tt.name AS type_name, a.name AS area_name, a.kind AS area_kind
      FROM restaurant_tables t
      LEFT JOIN table_types tt ON tt.id=t.table_type_id
      LEFT JOIN dining_areas a ON a.id=t.area_id
      WHERE t.restaurant_id=? AND t.active=1
      ORDER BY t.table_code
    `).all(restId);

    const reservedTableIds = new Set();
    if (date && time) {
      const pulseSettings = await getRestaurantPulseSettings(restId);
      const cleaningBuffer = Number(pulseSettings?.cleaning_buffer_min ?? 15);
      const [reqH, reqM] = time.split(':').map(Number);
      const reqStart = (reqH * 60) + (reqM || 0);
      const reqEnd = reqStart + durationMin;

      const dateReservations = await db.prepare(`
        SELECT r.id, r.reservation_time, r.expected_duration_min, rt.table_id
        FROM reservations r
        JOIN reservation_tables rt ON rt.reservation_id=r.id
        WHERE r.restaurant_id=? AND r.reservation_date=? AND r.status IN ('pending','confirmed','on_the_way','checked_in')
      `).all(restId, date);

      for (const row of dateReservations) {
        const [h, m] = row.reservation_time.split(':').map(Number);
        const rStart = (h * 60) + (m || 0);
        const rEnd = rStart + (row.expected_duration_min || 90);
        if ((reqStart < rEnd + cleaningBuffer) && (reqEnd + cleaningBuffer > rStart)) {
          reservedTableIds.add(row.table_id);
        }
      }
    }

    const cleaningMap = await listActiveCleaningByTable(db, restId);
    const availableTables = tables.map(table => {
      const isReserved = reservedTableIds.has(table.id) || table.current_status === 'occupied';
      const isCleaning = table.current_status === 'cleaning';
      const cleanLog = cleaningMap.get(table.id) || null;
      const fitsCapacity = seatedGuests <= table.capacity_max;
      return {
        ...table,
        is_reserved_at_time: isReserved,
        is_cleaning: isCleaning,
        cleaning_started_at: cleanLog?.started_at || null,
        fits_capacity: fitsCapacity,
        status_color: table.current_status === 'occupied' ? 'red' : (isReserved ? 'blue' : 'green'),
        available: !isReserved
      };
    });

    const maxAvailableCombinedCapacity = availableTables
      .filter(t => t.available)
      .reduce((sum, t) => sum + Number(t.capacity_max || 0), 0);
    const dedicatedWaiter = await computeDedicatedWaiterAvailability(db, restId, date, time, durationMin);

    const resources = await db.prepare(`SELECT id, resource_key, name, total_quantity FROM special_resources WHERE restaurant_id=? AND active=1 ORDER BY name`).all(restId);
    const amenities = await db.prepare(`SELECT amenity_key, name, icon_key, description, is_free FROM restaurant_amenities WHERE restaurant_id=? AND active=1 ORDER BY name`).all(restId);

    return json(res, 200, {
      restaurant: { id: restaurant.id, name: restaurant.name, slug: restaurant.slug },
      date,
      time,
      total_guests: totalGuests,
      seated_guests: seatedGuests,
      max_available_combined_capacity: maxAvailableCombinedCapacity,
      duration_min: durationMin,
      tables: availableTables,
      dedicated_waiter: dedicatedWaiter,
      special_resources: resources,
      amenities
    });
  }

  const createReservationMatch = u.pathname.match(/^\/api\/public\/restaurants\/([a-z0-9-]+)\/reservations$/);
  if (createReservationMatch && req.method === 'POST') {
    await expirePendingReservationDeposits();
    const account = await getAuthenticatedAccount(db, req);
    if (!account) {
      return json(res, 401, {
        error: 'Faça login ou crie sua conta para realizar uma reserva.',
        code: 'LOGIN_REQUIRED'
      });
    }
    const customerId = account.customer_id || await createCustomerProfile(db, account.user_id);

    const slug = createReservationMatch[1];
    const restaurant = await db.prepare("SELECT id, name, slug, currency_code, timezone FROM restaurants WHERE slug=? AND status='published'").get(slug);
    if (!restaurant) return json(res, 404, { error: 'Restaurante não encontrado.' });
    const restId = restaurant.id;
    await runNoShowSweep(restId);
    const d = await body(req);

    const customerName = String(d.customer_name || account.name || '').trim();
    const customerPhone = String(d.customer_phone || account.phone || '').trim();
    const customerEmail = String(d.customer_email || account.email || '').trim().toLowerCase() || null;

    if (!customerName) return json(res, 400, { error: 'Nome do cliente é obrigatório.' });
    if (!customerPhone) return json(res, 400, { error: 'Telefone do cliente é obrigatório.' });
    if (!d.reservation_date || !d.reservation_time) return json(res, 400, { error: 'Data e horário são obrigatórios.' });

    const reservationDate = String(d.reservation_date).trim();
    const reservationTime = String(d.reservation_time).trim();
    const dateMatch = reservationDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const timeMatch = reservationTime.match(/^(\d{2}):(\d{2})$/);
    if (!dateMatch || !timeMatch) {
      return json(res, 400, { error: 'Data ou horário da reserva em formato inválido.', code: 'INVALID_RESERVATION_DATETIME' });
    }
    const reqYear = Number(dateMatch[1]);
    const reqMonth = Number(dateMatch[2]);
    const reqDay = Number(dateMatch[3]);
    const checkDate = new Date(Date.UTC(reqYear, reqMonth - 1, reqDay));
    if (
      checkDate.getUTCFullYear() !== reqYear ||
      checkDate.getUTCMonth() + 1 !== reqMonth ||
      checkDate.getUTCDate() !== reqDay
    ) {
      return json(res, 400, { error: 'Data ou horário da reserva em formato inválido.', code: 'INVALID_RESERVATION_DATETIME' });
    }
    const reqHour = Number(timeMatch[1]);
    const reqMin = Number(timeMatch[2]);
    if (reqHour < 0 || reqHour > 23 || reqMin < 0 || reqMin > 59) {
      return json(res, 400, { error: 'Data ou horário da reserva em formato inválido.', code: 'INVALID_RESERVATION_DATETIME' });
    }

    const tz = restaurant.timezone || 'America/Asuncion';
    const localParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(new Date());
    const partMap = Object.fromEntries(localParts.map(p => [p.type, p.value]));
    const todayStr = `${partMap.year}-${partMap.month}-${partMap.day}`;
    const rawNowHour = Number(partMap.hour);
    const nowMinutes = ((rawNowHour === 24 ? 0 : rawNowHour) * 60) + Number(partMap.minute);
    const reqMinutes = (reqHour * 60) + reqMin;
    const PAST_TIME_TOLERANCE_MIN = 15;
    if (reservationDate < todayStr || (reservationDate === todayStr && reqMinutes < nowMinutes - PAST_TIME_TOLERANCE_MIN)) {
      return json(res, 400, {
        error: 'Não é possível criar reserva para uma data ou horário no passado.',
        code: 'PAST_RESERVATION_DATE'
      });
    }

    const normalizedPhone = normalizePhone(customerPhone);
    const phoneUpdatePromise = normalizedPhone
      ? db.batch([
          { sql: 'UPDATE users SET phone=COALESCE(phone, ?), updated_at=CURRENT_TIMESTAMP WHERE id=?', args: [normalizedPhone, account.user_id] },
          { sql: 'UPDATE customer_profiles SET phone_e164=?, whatsapp_opt_in=?, updated_at=CURRENT_TIMESTAMP WHERE id=?', args: [normalizedPhone, d.whatsapp_opt_in === false ? 0 : 1, customerId] }
        ])
      : Promise.resolve();

    const adultsRaw = d.adults_count !== undefined && d.adults_count !== '' ? Number(d.adults_count) : 1;
    const childrenRaw = d.children_count !== undefined && d.children_count !== '' ? Number(d.children_count) : 0;
    const babiesRaw = d.babies_count !== undefined && d.babies_count !== '' ? Number(d.babies_count) : 0;
    if (!Number.isInteger(adultsRaw) || adultsRaw < 1 || !Number.isInteger(childrenRaw) || childrenRaw < 0 || !Number.isInteger(babiesRaw) || babiesRaw < 0) {
      await phoneUpdatePromise;
      return json(res, 400, { error: 'Quantidade de pessoas inválida. Informe ao menos 1 adulto e números inteiros não negativos.', code: 'INVALID_GUEST_COUNT' });
    }
    const adults = adultsRaw;
    const children = childrenRaw;
    const babies = babiesRaw;
    const maxExpected = parseInt(d.capacity_max_expected || (adults + children + babies), 10);
    const durationMin = parseInt(d.expected_duration_min || '90', 10);

    const totalGuests = adults + children + babies;
    const seatedGuests = adults + children;
    const bookingForOther = Boolean(d.booking_for_other);

    const [pulseSettings, allTables, busyTables] = await Promise.all([
      getRestaurantPulseSettings(restId),
      db.prepare(`
        SELECT t.id, t.table_code, t.capacity_max, t.capacity_min, t.current_status
        FROM restaurant_tables t
        WHERE t.restaurant_id=? AND t.active=1
        ORDER BY t.capacity_max ASC
      `).all(restId),
      db.prepare(`
        SELECT rt.table_id, r.reservation_time, r.expected_duration_min
        FROM reservations r
        JOIN reservation_tables rt ON rt.reservation_id=r.id
        WHERE r.restaurant_id=? AND r.reservation_date=? AND r.status IN ('pending','confirmed','on_the_way','checked_in')
      `).all(restId, reservationDate),
      phoneUpdatePromise
    ]);
    const cleaningBuffer = Number(pulseSettings?.cleaning_buffer_min ?? 15);

    const [rH, rM] = reservationTime.split(':').map(Number);
    const reqStart = (rH * 60) + (rM || 0);
    const reqEnd = reqStart + durationMin;

    const busySet = new Set();
    for (const b of busyTables) {
      const [bH, bM] = (b.reservation_time || '20:00').split(':').map(Number);
      const bStart = (bH * 60) + (bM || 0);
      const bEnd = bStart + (b.expected_duration_min || 90);
      if ((reqStart < bEnd + cleaningBuffer) && (reqEnd + cleaningBuffer > bStart)) {
        busySet.add(b.table_id);
      }
    }

    let tableIds = [...new Set((Array.isArray(d.table_ids) ? d.table_ids : []).map(x => String(x || '').trim()).filter(Boolean))];
    if (tableIds.length > 0) {
      const validTableIds = new Set(allTables.map(t => t.id));
      const hasInvalidTable = tableIds.some(tid => !validTableIds.has(tid));
      if (hasInvalidTable) {
        return json(res, 400, { error: 'Uma ou mais mesas selecionadas são inválidas ou estão inativas para este restaurante.' });
      }
      const conflictingTableIds = tableIds.filter(tid => busySet.has(tid));
      if (conflictingTableIds.length > 0) {
        await recordOperationalEvent(db, {
          event_type: 'reservation_unavailable',
          restaurant_id: restId,
          metadata: {
            reservation_date: reservationDate,
            reservation_time: reservationTime,
            guests: totalGuests,
            conflicting_table_ids: conflictingTableIds
          }
        });
        return json(res, 409, {
          error: 'A mesa selecionada já está reservada para este horário (incluindo intervalo de preparo/limpeza). Escolha outra mesa ou horário.',
          code: 'TABLE_ALREADY_BOOKED',
          conflicting_table_ids: conflictingTableIds
        });
      }
      const selectedTables = allTables.filter(t => tableIds.includes(t.id));
      const totalCapacity = selectedTables.reduce((sum, t) => sum + Number(t.capacity_max || 0), 0);
      if (seatedGuests > totalCapacity) {
        await recordOperationalEvent(db, {
          event_type: 'reservation_unavailable',
          restaurant_id: restId,
          metadata: { reservation_date: reservationDate, reservation_time: reservationTime, guests: totalGuests, seated_guests: seatedGuests, max_capacity: totalCapacity }
        });
        return json(res, 400, {
          error: `A capacidade das mesas selecionadas é de ${totalCapacity} lugares (para ${seatedGuests} adulto(s)/criança(s)). Selecione mais mesas ou envie uma Solicitação Especial / Corporativa.`,
          code: 'OVER_CAPACITY',
          max_capacity: totalCapacity,
          requested_seated_guests: seatedGuests
        });
      }
    } else {
      const available = allTables.filter(t => !busySet.has(t.id));
      const fittingAvailable = available.filter(t => Number(t.capacity_max || 0) >= seatedGuests);
      const bestFit = fittingAvailable[0];
      if (!bestFit && available.length > 0) {
        const maxSingle = Math.max(...available.map(t => Number(t.capacity_max || 0)));
        await recordOperationalEvent(db, {
          event_type: 'reservation_unavailable',
          restaurant_id: restId,
          metadata: { reservation_date: reservationDate, reservation_time: reservationTime, guests: totalGuests, seated_guests: seatedGuests, max_capacity: maxSingle }
        });
        return json(res, 400, {
          error: `Nenhuma mesa individual livre comporta ${seatedGuests} lugar(es). Capacidade máxima disponível por mesa: ${maxSingle}. Selecione múltiplas mesas ou envie uma Solicitação Especial / Corporativa.`,
          code: 'OVER_CAPACITY',
          max_capacity: maxSingle,
          requested_seated_guests: seatedGuests
        });
      }
      if (bestFit) {
        tableIds = [bestFit.id];
      }
    }

    if (tableIds.length === 0) {
      await recordOperationalEvent(db, {
        event_type: 'reservation_unavailable',
        restaurant_id: restId,
        metadata: { reservation_date: reservationDate, reservation_time: reservationTime, guests: totalGuests }
      });
      return json(res, 409, {
        error: 'Nenhuma mesa disponível para a quantidade de pessoas e horário selecionados.',
        code: 'TABLE_ALREADY_BOOKED'
      });
    }

    // Preços autoritativos resolvidos no servidor em lote (1 query IN)
    const rawDishes = Array.isArray(d.advance_dishes) ? d.advance_dishes : [];
    const dishProductIds = [...new Set(rawDishes.map(item => item?.product_id).filter(Boolean))];
    const dishProductMap = new Map();
    if (dishProductIds.length > 0) {
      const ph = dishProductIds.map(() => '?').join(',');
      const prodRows = await db.prepare(
        `SELECT id, price, preparation_time_target_min FROM products WHERE restaurant_id=? AND active=1 AND id IN (${ph})`
      ).all(restId, ...dishProductIds);
      for (const pr of prodRows) dishProductMap.set(pr.id, pr);
    }
    const resolvedDishes = [];
    for (const item of rawDishes) {
      if (!item?.product_id) continue;
      const prodRow = dishProductMap.get(item.product_id);
      if (!prodRow) {
        return json(res, 400, { error: 'Um dos pratos selecionados não pertence ao restaurante ou está inativo.' });
      }
      const qty = Math.max(1, parseInt(item.quantity || '1', 10) || 1);
      resolvedDishes.push({
        product_id: prodRow.id,
        quantity: qty,
        unit_price: Number(prodRow.price || 0),
        preparation_time_target_min: Number(prodRow.preparation_time_target_min || 25),
        notes: item.notes?.trim() || null,
        options_summary: item.options_summary?.trim() || null
      });
    }

    const wantsDedicatedWaiter = Boolean(d.dedicated_waiter_requested);
    let dedicatedWaiterRequested = 0;
    let dedicatedWaiterPrice = 0;
    if (wantsDedicatedWaiter) {
      const dw = await computeDedicatedWaiterAvailability(db, restId, reservationDate, reservationTime, durationMin);
      if (!dw.available) {
        return json(res, 400, {
          error: dw.reason || 'Garçom exclusivo indisponível para este horário.',
          code: 'DEDICATED_WAITER_UNAVAILABLE'
        });
      }
      dedicatedWaiterRequested = 1;
      dedicatedWaiterPrice = Number(dw.price || 0);
    }

    // Fase 1: Controle de conflito de horário entre reservas do mesmo usuário (após validar mesa/capacidade/garçom)
    if (bookingForOther) {
      const ownName = String(account.name || `${account.first_name || ''} ${account.last_name || ''}`.trim()).toLowerCase();
      const ownPhoneDigits = digitsOnly(account.profiles?.customer?.phone_e164 || account.phone || '');
      const reqName = String(customerName || '').trim().toLowerCase();
      const reqPhoneDigits = digitsOnly(customerPhone);
      if ((ownName && reqName === ownName) || (ownPhoneDigits.length >= 8 && reqPhoneDigits === ownPhoneDigits)) {
        return json(res, 400, {
          error: 'Para reservar para outra pessoa, informe nome e telefone diferentes dos seus.',
          code: 'THIRD_PARTY_SAME_AS_OWNER'
        });
      }
      const tpCount = await countThirdPartyOverlaps(db, {
        bookedByCustomerId: customerId,
        reservationDate,
        reservationTime,
        durationMin
      });
      if (tpCount >= 1) {
        return json(res, 409, {
          error: 'Você já possui 1 reserva ativa para outra pessoa neste mesmo horário.',
          code: 'THIRD_PARTY_LIMIT_REACHED'
        });
      }
    } else {
      const timeConflicts = await findCustomerTimeConflicts(db, {
        customerId,
        customerEmail,
        customerPhone,
        reservationDate,
        reservationTime,
        durationMin
      });
      if (timeConflicts.length > 0) {
        const c = timeConflicts[0];
        const sameRestaurant = String(c.restaurant_id) === String(restId);
        return json(res, 409, {
          error: sameRestaurant
            ? `Você já possui uma reserva ativa neste restaurante (${c.reservation_date} às ${c.reservation_time}). Se precisar de mais lugares, selecione várias mesas juntas ou envie uma Solicitação Especial / Grupo.`
            : `Você já possui uma reserva ativa em ${c.restaurant_name} (${c.reservation_date} às ${c.reservation_time}) em horário próximo ou conflitante (margem de deslocamento de 30 min).`,
          code: 'CUSTOMER_TIME_CONFLICT',
          same_restaurant: sameRestaurant,
          conflict: c
        });
      }
    }

    const reservationId = randomUUID();
    const hasAdvanceDishes = resolvedDishes.length > 0;
    const subtotalAdvance = hasAdvanceDishes
      ? resolvedDishes.reduce((sum, item) => sum + (item.unit_price * item.quantity), 0)
      : 0;
    const computedDeposit = subtotalAdvance > 0 ? Math.round(subtotalAdvance * 0.30) : Number(d.deposit_amount || 0);
    const depositAmount = hasAdvanceDishes ? (computedDeposit > 0 ? computedDeposit : 50000) : 0;
    const initialStatus = hasAdvanceDishes ? 'pending' : 'confirmed';
    const depositStatus = hasAdvanceDishes ? 'pending' : 'none';

    const resBatch = [{
      sql: `
        INSERT INTO reservations (
          id, restaurant_id, customer_id, original_customer_id, booking_for_other, booked_by_customer_id,
          customer_name, customer_phone, customer_email,
          adults_count, children_count, babies_count, capacity_max_expected,
          reservation_date, reservation_time, expected_duration_min,
          status, grouping_requested, grouping_target_table_code,
          deposit_status, deposit_amount, dedicated_waiter_requested, dedicated_waiter_price, special_notes
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `,
      args: [
        reservationId, restId, bookingForOther ? null : customerId, customerId, bookingForOther ? 1 : 0, bookingForOther ? customerId : null,
        customerName, customerPhone, customerEmail,
        adults, children, babies, maxExpected,
        reservationDate, reservationTime, durationMin,
        initialStatus, d.grouping_requested ? 1 : 0, d.grouping_target_table_code?.trim() || null,
        depositStatus, depositAmount, dedicatedWaiterRequested, dedicatedWaiterPrice, d.special_notes?.trim() || null
      ]
    }];

    for (const tid of tableIds) {
      resBatch.push({ sql: 'INSERT OR IGNORE INTO reservation_tables (reservation_id, table_id) VALUES (?,?)', args: [reservationId, tid] });
      resBatch.push({ sql: "UPDATE restaurant_tables SET current_status='reserved', current_reservation_id=? WHERE id=? AND current_status='available'", args: [reservationId, tid] });
    }

    if (Array.isArray(d.resources)) {
      for (const resItem of d.resources) {
        if (resItem.resource_id && resItem.quantity > 0) {
          resBatch.push({
            sql: 'INSERT OR IGNORE INTO reservation_resources (reservation_id, resource_id, quantity) VALUES (?,?,?)',
            args: [reservationId, resItem.resource_id, parseInt(resItem.quantity, 10)]
          });
        }
      }
    }

    let orderId = null;
    let depositIntentId = null;
    if (hasAdvanceDishes) {
      orderId = randomUUID();
      const primaryTableId = tableIds[0];
      const maxPrep = resolvedDishes.reduce((acc, cur) => Math.max(acc, cur.preparation_time_target_min), 20);
      resBatch.push({
        sql: `INSERT INTO table_orders (id, restaurant_id, table_id, reservation_id, origin, status, estimated_prep_time_min) VALUES (?,?,?,?,?,?,?)`,
        args: [orderId, restId, primaryTableId, reservationId, 'advance', 'pending', maxPrep]
      });

      for (const item of resolvedDishes) {
        resBatch.push({
          sql: `INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price, notes, options_summary) VALUES (?,?,?,?,?,?,?)`,
          args: [randomUUID(), orderId, item.product_id, item.quantity, item.unit_price, item.notes, item.options_summary]
        });
      }

      const paymentProvider = new MockPaymentProvider();
      const intent = await paymentProvider.createDepositIntent({
        reservationId,
        amount: depositAmount,
        currencyCode: restaurant.currency_code || 'PYG',
        method: d.payment_method || 'pix_qr',
        restaurantName: restaurant.name
      });
      depositIntentId = intent.id;

      resBatch.push({
        sql: `
          INSERT INTO reservation_deposit_payments (
            id, reservation_id, provider, method, amount, currency_code, status,
            share_token, qr_payload, payer_name, expires_at, paid_at, approved_by
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
        `,
        args: [
          intent.id, intent.reservation_id, intent.provider, intent.method,
          intent.amount, intent.currency_code, intent.status, intent.share_token,
          intent.qr_payload, intent.payer_name, intent.expires_at, intent.paid_at, intent.approved_by
        ]
      });
    }

    await db.batch(resBatch);

    const [created, assignedTables, paymentRecord] = await Promise.all([
      db.prepare('SELECT * FROM reservations WHERE id=?').get(reservationId),
      db.prepare('SELECT t.id, t.table_code, t.qr_code_token FROM restaurant_tables t JOIN reservation_tables rt ON rt.table_id=t.id WHERE rt.reservation_id=?').all(reservationId),
      depositIntentId ? db.prepare('SELECT * FROM reservation_deposit_payments WHERE id=?').get(depositIntentId) : Promise.resolve(null),
      trackPulseMetric(restId, 'reservations_count', 1),
      recordOperationalEvent(db, {
        event_type: 'reservation_created',
        restaurant_id: restId,
        reservation_id: reservationId,
        user_id: account.user_id,
        table_id: tableIds[0] || null,
        session_id: d.session_id || null,
        source: d.source || null
      }),
      initialStatus === 'confirmed'
        ? recordOperationalEvent(db, { event_type: 'reservation_confirmed', restaurant_id: restId, reservation_id: reservationId, user_id: account.user_id })
        : Promise.resolve(),
      refreshReservationMetrics(db, customerId).catch(() => {}),
      notifyCustomer(db, customerId, {
        category: 'reservation',
        title: initialStatus === 'confirmed'
          ? `Reserva confirmada em ${restaurant.name}`
          : `Pré-reserva registrada em ${restaurant.name}`,
        body: `${reservationDate} às ${reservationTime}`,
        linkUrl: '/conta.html#reservas',
        channels: ['in_app', 'whatsapp']
      }).catch(() => {})
    ]);

    return json(res, 201, {
      reservation: created,
      tables: assignedTables,
      order_id: orderId,
      payment: paymentRecord,
      message: hasAdvanceDishes
        ? 'Pré-reserva registrada! Conclua o pagamento do sinal para confirmar.'
        : 'Reserva confirmada com sucesso!'
    });
  }

  const reservationGetMatch = u.pathname.match(/^\/api\/public\/reservations\/([\w-]+)$/);
  if (reservationGetMatch && req.method === 'GET') {
    await expirePendingReservationDeposits();
    const account = await getAuthenticatedAccount(db, req);
    if (!account) {
      return json(res, 401, { error: 'Faça login para visualizar os dados desta reserva.', code: 'LOGIN_REQUIRED' });
    }
    const resId = reservationGetMatch[1];
    const reservation = await db.prepare('SELECT * FROM reservations WHERE id=?').get(resId);
    if (!reservation) return json(res, 404, { error: 'Reserva não encontrada.' });
    if (!(await canAccessReservation(db, account, reservation))) {
      return json(res, 403, { error: 'Você não tem permissão para visualizar esta reserva.', code: 'FORBIDDEN' });
    }
    const tables = await db.prepare('SELECT t.id, t.table_code, t.qr_code_token, a.name AS area_name FROM restaurant_tables t JOIN reservation_tables rt ON rt.table_id=t.id JOIN dining_areas a ON a.id=t.area_id WHERE rt.reservation_id=?').all(resId);
    const resources = await db.prepare('SELECT sr.name, rr.quantity FROM reservation_resources rr JOIN special_resources sr ON sr.id=rr.resource_id WHERE rr.reservation_id=?').all(resId);
    const orders = await db.prepare('SELECT o.id, o.origin, o.status, o.estimated_prep_time_min, o.kitchen_started_at FROM table_orders o WHERE o.reservation_id=?').all(resId);
    const populatedOrders = await Promise.all(orders.map(async ord => {
      const items = await db.prepare('SELECT oi.*, p.name AS product_name FROM table_order_items oi JOIN products p ON p.id=oi.product_id WHERE oi.order_id=?').all(ord.id);
      return { ...ord, items };
    }));
    const payment = await db.prepare('SELECT * FROM reservation_deposit_payments WHERE reservation_id=? ORDER BY created_at DESC LIMIT 1').get(resId);
    return json(res, 200, { reservation, tables, resources, orders: populatedOrders, payment: payment || null });
  }

  const depositGetMatch = u.pathname.match(/^\/api\/public\/deposit-payments\/([\w-]+)$/);
  if (depositGetMatch && req.method === 'GET') {
    await expirePendingReservationDeposits();
    const token = depositGetMatch[1];
    const payment = await db.prepare('SELECT * FROM reservation_deposit_payments WHERE share_token=? OR reservation_id=? ORDER BY created_at DESC LIMIT 1').get(token, token);
    if (!payment) return json(res, 404, { error: 'Cobrança de sinal não encontrada.' });
    const reservation = await db.prepare('SELECT * FROM reservations WHERE id=?').get(payment.reservation_id);
    const restaurant = reservation ? await db.prepare('SELECT id, name, slug, phone, address, city, currency_code FROM restaurants WHERE id=?').get(reservation.restaurant_id) : null;
    const tables = reservation ? await db.prepare('SELECT t.id, t.table_code FROM restaurant_tables t JOIN reservation_tables rt ON rt.table_id=t.id WHERE rt.reservation_id=?').all(reservation.id) : [];
    return json(res, 200, { payment, reservation, restaurant, tables });
  }

  const depositMethodMatch = u.pathname.match(/^\/api\/public\/deposit-payments\/([\w-]+)\/method$/);
  if (depositMethodMatch && req.method === 'POST') {
    await expirePendingReservationDeposits();
    const token = depositMethodMatch[1];
    const payment = await db.prepare('SELECT * FROM reservation_deposit_payments WHERE share_token=? OR reservation_id=? ORDER BY created_at DESC LIMIT 1').get(token, token);
    if (!payment) return json(res, 404, { error: 'Cobrança de sinal não encontrada.' });
    if (payment.status === 'paid') return json(res, 400, { error: 'Este sinal já foi pago.' });
    if (payment.status === 'expired') return json(res, 400, { error: 'O prazo para pagamento deste sinal expirou.' });

    const d = await body(req);
    const method = String(d?.method || '').trim();
    if (!DEPOSIT_PAYMENT_METHODS.includes(method)) {
      return json(res, 400, { error: 'Forma de pagamento inválida.' });
    }
    const payerName = d?.payer_name !== undefined ? String(d.payer_name || '').trim().slice(0, 120) || null : payment.payer_name;
    await db.prepare("UPDATE reservation_deposit_payments SET method=?, payer_name=?, status='pending', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(method, payerName, payment.id);
    const updated = await db.prepare('SELECT * FROM reservation_deposit_payments WHERE id=?').get(payment.id);
    return json(res, 200, { ok: true, payment: updated });
  }

  const depositSimulateMatch = u.pathname.match(/^\/api\/public\/deposit-payments\/([\w-]+)\/simulate$/);
  if (depositSimulateMatch && req.method === 'POST') {
    await expirePendingReservationDeposits();
    const token = depositSimulateMatch[1];
    const payment = await db.prepare('SELECT * FROM reservation_deposit_payments WHERE share_token=? OR reservation_id=? ORDER BY created_at DESC LIMIT 1').get(token, token);
    if (!payment) return json(res, 404, { error: 'Cobrança de sinal não encontrada.' });

    const d = await body(req);
    const action = String(d?.action || '').trim();
    const paymentProvider = new MockPaymentProvider();
    const outcome = await paymentProvider.simulateAction(payment, action, { payerName: d?.payer_name });

    if (outcome.paymentStatus === 'paid') {
      await approveReservationDeposit(payment.reservation_id, {
        approvedBy: outcome.approvedBy || 'sandbox_simulator',
        payerName: outcome.payerName,
        paidAt: outcome.paidAt
      });
    } else if (outcome.paymentStatus === 'failed') {
      await db.prepare("UPDATE reservation_deposit_payments SET status='failed', payer_name=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(outcome.payerName ?? payment.payer_name, payment.id);
    } else if (outcome.paymentStatus === 'expired') {
      await expireSingleReservationDeposit(payment.id, payment.reservation_id);
    }

    const updatedPayment = await db.prepare('SELECT * FROM reservation_deposit_payments WHERE id=?').get(payment.id);
    const updatedReservation = await db.prepare('SELECT * FROM reservations WHERE id=?').get(payment.reservation_id);
    return json(res, 200, {
      ok: true,
      payment: updatedPayment,
      reservation: updatedReservation
    });
  }

  const receptionConfirmDepositMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/reservations\/([\w-]+)\/confirm-deposit$/);
  if (receptionConfirmDepositMatch && req.method === 'POST') {
    await expirePendingReservationDeposits();
    const restId = receptionConfirmDepositMatch[1];
    const resId = receptionConfirmDepositMatch[2];
    const reservation = await db.prepare('SELECT * FROM reservations WHERE id=? AND restaurant_id=?').get(resId, restId);
    if (!reservation) return json(res, 404, { error: 'Reserva não encontrada para este restaurante.' });
    if (reservation.status === 'cancelled') return json(res, 400, { error: 'Esta reserva foi cancelada por expiração ou desistência.' });

    await approveReservationDeposit(resId, { approvedBy: 'reception' });
    const updatedReservation = await db.prepare('SELECT * FROM reservations WHERE id=?').get(resId);
    const updatedPayment = await db.prepare('SELECT * FROM reservation_deposit_payments WHERE reservation_id=? ORDER BY created_at DESC LIMIT 1').get(resId);
    return json(res, 200, {
      ok: true,
      reservation: updatedReservation,
      payment: updatedPayment,
      message: 'Sinal confirmado manualmente pela Recepção! Reserva confirmada.'
    });
  }

  const onTheWayMatch = u.pathname.match(/^\/api\/public\/reservations\/([\w-]+)\/on-the-way$/);
  if (onTheWayMatch && req.method === 'POST') {
    await expirePendingReservationDeposits();
    const account = await getAuthenticatedAccount(db, req);
    if (!account) {
      return json(res, 401, { error: 'Faça login para confirmar seu deslocamento.', code: 'LOGIN_REQUIRED' });
    }
    const resId = onTheWayMatch[1];
    const reservation = await db.prepare('SELECT * FROM reservations WHERE id=?').get(resId);
    if (!reservation) return json(res, 404, { error: 'Reserva não encontrada.' });
    if (!(await canAccessReservation(db, account, reservation))) {
      return json(res, 403, { error: 'Você não tem permissão para alterar esta reserva.', code: 'FORBIDDEN' });
    }
    if (reservation.status === 'cancelled') {
      return json(res, 400, { error: 'Esta reserva foi cancelada e não pode iniciar o preparo.' });
    }
    if (Number(reservation.deposit_amount || 0) > 0 && reservation.deposit_status !== 'paid') {
      return json(res, 402, {
        error: 'O sinal de confirmação ainda não foi pago. Conclua o pagamento antes de acionar a cozinha.'
      });
    }

    const [, advanceOrders] = await Promise.all([
      db.prepare("UPDATE reservations SET status='on_the_way', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(resId),
      db.prepare("SELECT id FROM table_orders WHERE reservation_id=? AND origin='advance'").all(resId)
    ]);
    await Promise.all([
      ...advanceOrders.map(ord => dispatchKdsTasksForOrder(ord.id)),
      advanceOrders.length
        ? db.prepare("UPDATE table_orders SET updated_at=CURRENT_TIMESTAMP WHERE reservation_id=? AND origin='advance' AND status='pending'").run(resId)
        : Promise.resolve()
    ]);

    return json(res, 200, {
      ok: true,
      status: 'on_the_way',
      message: 'Previsão de chegada confirmada! Seu pedido entrou na fila da cozinha e será iniciado em breve.'
    });
  }

  const tableMenuMatch = u.pathname.match(/^\/api\/public\/tables\/([\w-]+)\/menu$/);
  if (tableMenuMatch && req.method === 'GET') {
    const token = tableMenuMatch[1];
    const table = await db.prepare(`
      SELECT t.id AS table_id, t.restaurant_id, t.qr_code_token,
             r.name AS restaurant_name, r.slug AS restaurant_slug,
             r.status AS restaurant_status, r.currency_code
      FROM restaurant_tables t
      JOIN restaurants r ON r.id=t.restaurant_id
      WHERE t.qr_code_token=? AND t.active=1
    `).get(token);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada ou token inválido.' });

    const menu = await buildMenuForRestaurant(table.restaurant_id);
    return json(res, 200, {
      restaurant_id: table.restaurant_id,
      restaurant_name: table.restaurant_name,
      restaurant_slug: table.restaurant_slug,
      restaurant_status: table.restaurant_status,
      currency_code: table.currency_code || 'PYG',
      menu
    }, PUBLIC_CACHE_HEADERS);
  }

  const tableStatusMatch = u.pathname.match(/^\/api\/public\/tables\/([\w-]+)\/status$/);
  if (tableStatusMatch && req.method === 'GET') {
    const token = tableStatusMatch[1];
    const table = await db.prepare(`
      SELECT t.id, t.restaurant_id, t.table_code, t.capacity_min, t.capacity_max, t.climate_controlled, t.heated,
             t.allows_grouping, t.current_status, t.current_reservation_id, t.qr_code_token,
             a.name AS area_name, a.kind AS area_kind,
             r.name AS restaurant_name, r.slug AS restaurant_slug,
             r.status AS restaurant_status, r.currency_code AS restaurant_currency_code
      FROM restaurant_tables t
      JOIN dining_areas a ON a.id=t.area_id
      JOIN restaurants r ON r.id=t.restaurant_id
      WHERE t.qr_code_token=? AND t.active=1
    `).get(token);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada ou token inválido.' });

    await runCleaningSweep(table.restaurant_id);
    if (table.current_status === 'cleaning') {
      const refreshed = await db.prepare('SELECT current_status, current_reservation_id FROM restaurant_tables WHERE id=?').get(table.id);
      if (refreshed) {
        table.current_status = refreshed.current_status;
        table.current_reservation_id = refreshed.current_reservation_id;
      }
    }
    const [pulseSettingsStatus, cleaningMapStatus] = await Promise.all([
      getRestaurantPulseSettings(table.restaurant_id),
      listActiveCleaningByTable(db, table.restaurant_id)
    ]);
    const activeClean = cleaningMapStatus.get(table.id) || null;
    table.cleaning_started_at = activeClean?.started_at || null;
    table.cleaning_buffer_min = Number(pulseSettingsStatus?.cleaning_buffer_min ?? 15);
    table.cleaning_elapsed_min = activeClean?.started_at ? computeElapsedMinutes(activeClean.started_at) : null;

    let reservation = null;
    if (table.current_reservation_id) {
      reservation = await db.prepare('SELECT id, customer_name, customer_phone, adults_count, children_count, reservation_date, reservation_time, status, grouping_requested, grouping_target_table_code FROM reservations WHERE id=?').get(table.current_reservation_id);
    }

    const orders = await db.prepare(`
      SELECT o.id, o.origin, o.status, o.estimated_prep_time_min, o.kitchen_started_at, o.created_at
      FROM table_orders o
      WHERE (o.table_id=? OR (o.reservation_id IS NOT NULL AND o.reservation_id=?)) AND o.status IN ('pending','preparing','ready')
      ORDER BY o.created_at ASC
    `).all(table.id, table.current_reservation_id || '');

    const populatedOrders = await Promise.all(orders.map(async ord => {
      const [items, tasks] = await Promise.all([
        db.prepare(`
          SELECT oi.id, oi.quantity, oi.unit_price, oi.notes, oi.options_summary, oi.status, oi.course_status, oi.quantity_ready, p.name AS product_name
          FROM table_order_items oi
          JOIN products p ON p.id=oi.product_id
          WHERE oi.order_id=?
        `).all(ord.id),
        db.prepare(`
          SELECT order_item_id, status, started_at, quantity, quantity_completed
          FROM kds_station_tasks
          WHERE order_id=?
        `).all(ord.id)
      ]);

      const tasksByItem = new Map();
      for (const t of tasks) {
        if (!tasksByItem.has(t.order_item_id)) tasksByItem.set(t.order_item_id, []);
        tasksByItem.get(t.order_item_id).push(t);
      }

      const itemsWithStatus = items.map(item => ({
        ...item,
        status: deriveItemStatusFromTasks(item, tasksByItem.get(item.id) || [])
      }));
      const effective = deriveEffectiveOrderKitchenState(ord, tasks);

      return {
        ...ord,
        status: effective.status,
        kitchen_started_at: effective.kitchen_started_at,
        items: itemsWithStatus
      };
    }));

    const restaurantTables = await db.prepare(`
      SELECT t.id, t.table_code, t.qr_code_token, a.name AS area_name
      FROM restaurant_tables t
      LEFT JOIN dining_areas a ON a.id=t.area_id
      WHERE t.restaurant_id=? AND t.active=1
      ORDER BY t.table_code
    `).all(table.restaurant_id);

    const freeTables = await db.prepare(`
      SELECT t.id, t.table_code, t.capacity_max, a.name AS area_name, a.kind AS area_kind
      FROM restaurant_tables t
      JOIN dining_areas a ON a.id=t.area_id
      WHERE t.restaurant_id=? AND t.id!=? AND t.current_status='available' AND t.active=1
      ORDER BY t.table_code
    `).all(table.restaurant_id, table.id);

    const activeWaiterCall = await db.prepare(`
      SELECT id, status, created_at, attended_at
      FROM waiter_calls
      WHERE table_id=? AND created_at >= datetime('now', '-15 minutes')
      ORDER BY created_at DESC LIMIT 1
    `).get(table.id) || null;

    return json(res, 200, {
      table,
      reservation,
      orders: populatedOrders,
      restaurant_tables: restaurantTables,
      free_tables_for_switch: freeTables,
      active_waiter_call: activeWaiterCall
    });
  }

  const checkInMatch = u.pathname.match(/^\/api\/public\/tables\/([\w-]+)\/check-in$/);
  if (checkInMatch && req.method === 'POST') {
    const token = checkInMatch[1];
    const table = await db.prepare('SELECT id, restaurant_id, current_status, current_reservation_id FROM restaurant_tables WHERE qr_code_token=? AND active=1').get(token);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });

    if (table.current_status === 'cleaning') {
      await completeTableCleaning(db, {
        restaurantId: table.restaurant_id,
        tableId: table.id,
        waiterName: 'checkin_override',
        completionReason: 'checkin_override',
        setTableStatus: null,
        recordOperationalEvent
      }).catch(() => {});
    }

    const d = await body(req);
    const resId = d.reservation_id || table.current_reservation_id;

    if (resId) {
      await db.batch([
        { sql: "UPDATE reservations SET status='checked_in', checked_in_at=COALESCE(checked_in_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP WHERE id=?", args: [resId] },
        { sql: "UPDATE restaurant_tables SET current_status='occupied', current_reservation_id=? WHERE id=?", args: [resId, table.id] },
        { sql: "UPDATE table_orders SET table_id=? WHERE reservation_id=?", args: [table.id, resId] }
      ]);
      const [resRow, restLoc, sess] = await Promise.all([
        db.prepare('SELECT customer_id FROM reservations WHERE id=?').get(resId).catch(() => null),
        db.prepare('SELECT name, city, country_code, lat, lng FROM restaurants WHERE id=?').get(table.restaurant_id).catch(() => null),
        ensureActiveTableSession(db, {
          restaurantId: table.restaurant_id,
          tableId: table.id,
          reservationId: resId,
          channel: 'reservation'
        }).catch(() => null)
      ]);
      const postTasks = [
        () => recordOperationalEvent(db, { event_type: 'customer_checked_in', restaurant_id: table.restaurant_id, reservation_id: resId, table_id: table.id, table_session_id: sess?.id }),
        () => recordOperationalEvent(db, { event_type: 'table_occupied', restaurant_id: table.restaurant_id, table_id: table.id, table_session_id: sess?.id })
      ];
      if (resRow?.customer_id) {
        postTasks.push(
          () => refreshReservationMetrics(db, resRow.customer_id),
          () => notifyCustomer(db, resRow.customer_id, {
            category: 'checkin',
            title: `Check-in realizado em ${restLoc?.name || 'Restaurante'}`,
            body: 'Bom apetite! Aproveite o cardápio completo no tablet da mesa.',
            linkUrl: '/conta.html#reservas',
            channels: ['in_app']
          }),
          () => awardActivityPoints(db, {
            customerId: resRow.customer_id,
            restaurantId: table.restaurant_id,
            reservationId: resId,
            actionKey: 'checkin_confirmed',
            targetKey: `res:${resId}`
          })
        );
        if (restLoc?.city) {
          postTasks.push(async () => {
            try {
              const existingFreq = await db.prepare("SELECT id FROM customer_locations WHERE customer_id=? AND kind='frequented' AND lower(city)=?").get(resRow.customer_id, restLoc.city.trim().toLowerCase());
              if (existingFreq) {
                await db.prepare('UPDATE customer_locations SET visit_count=visit_count+1, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(existingFreq.id);
              } else {
                await db.prepare(`INSERT INTO customer_locations (id, customer_id, kind, label, city, country_code, lat, lng, visit_count, active)
                  VALUES (?, ?, 'frequented', ?, ?, ?, ?, ?, 1, 1)`).run(
                  randomUUID(), resRow.customer_id, restLoc.city, restLoc.city, restLoc.country_code || null, restLoc.lat ?? null, restLoc.lng ?? null
                );
              }
            } catch {}
          });
        }
      }
      // Tarefas não-críticas (BI, métricas, notificação, pontos) fora do caminho da resposta.
      await runInBackground('check-in', postTasks);
    } else {
      await db.prepare("UPDATE restaurant_tables SET current_status='occupied' WHERE id=?").run(table.id);
      try {
        const sess = await ensureActiveTableSession(db, {
          restaurantId: table.restaurant_id,
          tableId: table.id,
          reservationId: null,
          channel: 'dine_in'
        });
        await Promise.all([
          recordOperationalEvent(db, { event_type: 'customer_checked_in', restaurant_id: table.restaurant_id, reservation_id: null, table_id: table.id, table_session_id: sess?.id }),
          recordOperationalEvent(db, { event_type: 'table_occupied', restaurant_id: table.restaurant_id, table_id: table.id, table_session_id: sess?.id })
        ]);
      } catch {}
    }

    return json(res, 200, { ok: true, message: 'Check-in realizado com sucesso! Seja muito bem-vindo(a).' });
  }

  const cancelReplaceMatch = u.pathname.match(/^\/api\/public\/reservations\/([\w-]+)\/cancel-and-replace$/);
  if (cancelReplaceMatch && req.method === 'POST') {
    const account = await getAuthenticatedAccount(db, req);
    if (!account) return json(res, 401, { error: 'Faça login para cancelar a reserva anterior.', code: 'LOGIN_REQUIRED' });
    const d = await body(req);
    try {
      const out = await cancelConflictingReservation(db, {
        reservationId: cancelReplaceMatch[1],
        account,
        confirmForfeitDeposit: Boolean(d?.confirm_forfeit_deposit),
        canAccess: canAccessReservation,
        recordOperationalEvent,
        notifyCustomer
      });
      return json(res, 200, out);
    } catch (err) {
      return json(res, err.status || 400, {
        error: err.message,
        code: err.code || 'CANCEL_ERROR',
        ...(err.requires_confirmation ? {
          requires_confirmation: true,
          deposit_amount: err.deposit_amount,
          currency_code: err.currency_code,
          kds_started: err.kds_started,
          restaurant_name: err.restaurant_name
        } : {})
      });
    }
  }

  const resTransferCreateMatch = u.pathname.match(/^\/api\/public\/reservations\/([\w-]+)\/transfer$/);
  if (resTransferCreateMatch && req.method === 'POST') {
    const account = await getAuthenticatedAccount(db, req);
    if (!account) return json(res, 401, { error: 'Faça login para transferir sua reserva.', code: 'LOGIN_REQUIRED' });
    const d = await body(req);
    try {
      const out = await createOwnershipTransferLink(db, {
        reservationId: resTransferCreateMatch[1],
        account,
        depositHandling: d?.deposit_handling || 'keep_on_table',
        groupAssumesAll: Boolean(d?.group_assumes_all),
        canAccess: canAccessReservation
      });
      return json(res, 201, { ok: true, ...out });
    } catch (err) {
      return json(res, err.status || 400, { error: err.message, code: err.code || 'TRANSFER_ERROR' });
    }
  }

  const resTransferGetMatch = u.pathname.match(/^\/api\/public\/reservation-transfers\/([\w-]+)$/);
  if (resTransferGetMatch && req.method === 'GET') {
    try {
      const out = await getOwnershipTransferDetails(db, resTransferGetMatch[1]);
      return json(res, 200, out);
    } catch (err) {
      return json(res, err.status || 404, { error: err.message, code: err.code || 'TRANSFER_NOT_FOUND' });
    }
  }

  const resTransferAcceptMatch = u.pathname.match(/^\/api\/public\/reservation-transfers\/([\w-]+)\/accept$/);
  if (resTransferAcceptMatch && req.method === 'POST') {
    const account = await getAuthenticatedAccount(db, req);
    if (!account) return json(res, 401, { error: 'Faça login na sua conta para aceitar a titularidade desta mesa.', code: 'LOGIN_REQUIRED' });
    try {
      const out = await acceptOwnershipTransfer(db, {
        shareToken: resTransferAcceptMatch[1],
        account,
        notifyCustomer,
        recordOperationalEvent
      });
      return json(res, 200, out);
    } catch (err) {
      return json(res, err.status || 400, {
        error: err.message,
        code: err.code || 'TRANSFER_ACCEPT_ERROR',
        ...(err.conflict ? { conflict: err.conflict } : {})
      });
    }
  }

  const reservationGuestsMatch = u.pathname.match(/^\/api\/public\/reservations\/([\w-]+)\/guests$/);
  if (reservationGuestsMatch && req.method === 'GET') {
    const resId = reservationGuestsMatch[1];
    const reservation = await db.prepare('SELECT id, customer_name, reservation_date, reservation_time, restaurant_id FROM reservations WHERE id=?').get(resId);
    if (!reservation) return json(res, 404, { error: 'Reserva não encontrada.' });
    const restaurant = await db.prepare('SELECT id, name, slug FROM restaurants WHERE id=?').get(reservation.restaurant_id);
    const guests = await db.prepare('SELECT id, guest_name, pre_authorized, created_at FROM reservation_guests WHERE reservation_id=? ORDER BY created_at ASC').all(resId);
    return json(res, 200, { reservation, restaurant, guests });
  }
  if (reservationGuestsMatch && req.method === 'POST') {
    const resId = reservationGuestsMatch[1];
    const reservation = await db.prepare('SELECT id, status FROM reservations WHERE id=?').get(resId);
    if (!reservation) return json(res, 404, { error: 'Reserva não encontrada.' });
    if (reservation.status === 'cancelled') return json(res, 400, { error: 'Esta reserva foi cancelada.' });

    const d = await body(req);
    const guestName = String(d?.guest_name || '').trim().slice(0, 100);
    if (!guestName) return json(res, 400, { error: 'Informe o nome do convidado.' });

    const existingGuests = await db.prepare('SELECT * FROM reservation_guests WHERE reservation_id=?').all(resId);
    const existing = existingGuests.find(g => slugify(g.guest_name) === slugify(guestName));
    if (existing) {
      return json(res, 200, { ok: true, guest: existing, already_exists: true });
    }

    const guestId = randomUUID();
    await db.prepare('INSERT INTO reservation_guests (id, reservation_id, guest_name, pre_authorized) VALUES (?,?,?,1)').run(guestId, resId, guestName);
    const created = await db.prepare('SELECT * FROM reservation_guests WHERE id=?').get(guestId);
    try {
      const resOwner = await db.prepare('SELECT customer_id, restaurant_id FROM reservations WHERE id=?').get(resId);
      if (resOwner?.customer_id) {
        await awardActivityPoints(db, {
          customerId: resOwner.customer_id,
          restaurantId: resOwner.restaurant_id,
          reservationId: resId,
          actionKey: 'invite_guest',
          targetKey: `res:${resId}`
        }).catch(() => {});
      }
    } catch {}
    return json(res, 201, { ok: true, guest: created });
  }

  const guestCheckinReqMatch = u.pathname.match(/^\/api\/public\/tables\/([\w-]+)\/guest-checkin-request$/);
  if (guestCheckinReqMatch && req.method === 'POST') {
    await expirePendingCheckinRequests();
    const token = guestCheckinReqMatch[1];
    const table = await db.prepare(`
      SELECT t.id, t.restaurant_id, t.table_code, t.current_status, t.current_reservation_id,
             r.name AS restaurant_name
      FROM restaurant_tables t
      JOIN restaurants r ON r.id=t.restaurant_id
      WHERE t.qr_code_token=? AND t.active=1
    `).get(token);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });
    if (!table.current_reservation_id) {
      return json(res, 400, { error: 'Esta mesa não possui reserva ativa aguardando check-in.' });
    }

    const reservation = await db.prepare('SELECT * FROM reservations WHERE id=?').get(table.current_reservation_id);
    if (!reservation || reservation.status === 'cancelled') {
      return json(res, 400, { error: 'A reserva vinculada a esta mesa não está mais ativa.' });
    }

    const d = await body(req);
    const guestName = String(d?.guest_name || '').trim().slice(0, 100);
    if (!guestName) return json(res, 400, { error: 'Informe o seu nome para solicitar o check-in.' });

    const preGuests = await db.prepare('SELECT * FROM reservation_guests WHERE reservation_id=? AND pre_authorized=1').all(reservation.id);
    const isPreAuthorized = preGuests.some(g => slugify(g.guest_name) === slugify(guestName));

    if (isPreAuthorized) {
      if (table.current_status === 'cleaning') {
        await completeTableCleaning(db, {
          restaurantId: table.restaurant_id,
          tableId: table.id,
          waiterName: 'checkin_override',
          completionReason: 'checkin_override',
          setTableStatus: null,
          recordOperationalEvent
        }).catch(() => {});
      }
      await db.prepare("UPDATE reservations SET status='checked_in', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(reservation.id);
      await db.prepare("UPDATE restaurant_tables SET current_status='occupied', current_reservation_id=? WHERE id=?").run(reservation.id, table.id);
      await db.prepare("UPDATE table_orders SET table_id=? WHERE reservation_id=?").run(table.id, reservation.id);
      return json(res, 200, {
        ok: true,
        auto_checked_in: true,
        status: 'approved',
        message: `Bem-vindo(a), ${guestName}! Seu nome já estava pré-autorizado e o check-in na ${table.table_code} foi liberado.`
      });
    }

    const rate = await checkRateLimit(db, `guest_checkin:${getClientIp(req)}`, { maxRequests: 10 });
    if (!rate.allowed) {
      return json(res, 429, { error: 'Muitas solicitações em sequência. Aguarde um instante ou fale com a Recepção.' });
    }

    const approvalToken = `chk_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const reqId = randomUUID();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const baseOrigin = (process.env.PUBLIC_APP_URL || '').trim().replace(/\/$/, '') ||
      (req.headers?.host ? `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}` : 'http://localhost:3000');
    const approvalUrl = `${baseOrigin}/reserva.html?approve_checkin=${encodeURIComponent(approvalToken)}`;

    const waProvider = new WhatsAppCloudProvider();
    const notification = await waProvider.sendCheckinApprovalPrompt({
      toPhone: reservation.customer_phone,
      guestName,
      tableCode: table.table_code,
      restaurantName: table.restaurant_name,
      approvalToken,
      approvalUrl
    });

    await db.prepare(`
      INSERT INTO reservation_checkin_requests (
        id, reservation_id, restaurant_id, table_id, guest_name, approval_token,
        status, notification_channel, expires_at
      ) VALUES (?,?,?,?,?,?,'pending',?,?)
    `).run(reqId, reservation.id, table.restaurant_id, table.id, guestName, approvalToken, notification.channel, expiresAt);

    const requestRow = await db.prepare('SELECT * FROM reservation_checkin_requests WHERE id=?').get(reqId);
    const waShareText = `Usuário "${guestName}" deseja realizar check-in na ${table.table_code} — ${table.restaurant_name}. Permitir? Responda Sim ou Não aqui: ${approvalUrl}`;
    const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(waShareText)}`;

    return json(res, 201, {
      ok: true,
      auto_checked_in: false,
      request: requestRow,
      approval_url: approvalUrl,
      whatsapp_share_url: whatsappShareUrl,
      notification
    });
  }

  const checkinReqGetMatch = u.pathname.match(/^\/api\/public\/checkin-requests\/([\w-]+)$/);
  if (checkinReqGetMatch && req.method === 'GET') {
    await expirePendingCheckinRequests();
    const approvalToken = checkinReqGetMatch[1];
    const reqRow = await db.prepare('SELECT * FROM reservation_checkin_requests WHERE approval_token=?').get(approvalToken);
    if (!reqRow) return json(res, 404, { error: 'Solicitação de check-in não encontrada.' });
    const table = await db.prepare('SELECT id, table_code, qr_code_token FROM restaurant_tables WHERE id=?').get(reqRow.table_id);
    const restaurant = await db.prepare('SELECT id, name, slug FROM restaurants WHERE id=?').get(reqRow.restaurant_id);
    const resRow = await db.prepare('SELECT id, customer_name, reservation_date, reservation_time, status FROM reservations WHERE id=?').get(reqRow.reservation_id);
    return json(res, 200, {
      request: reqRow,
      table,
      restaurant,
      reservation_summary: resRow
    });
  }

  const checkinReqRespondMatch = u.pathname.match(/^\/api\/public\/checkin-requests\/([\w-]+)\/respond$/);
  if (checkinReqRespondMatch && req.method === 'POST') {
    const approvalToken = checkinReqRespondMatch[1];
    const d = await body(req);
    const decision = String(d?.decision || '').trim();
    const resolvedBy = String(d?.resolved_by || 'owner').trim().slice(0, 40) || 'owner';
    const result = await resolveGuestCheckinRequest(approvalToken, decision, resolvedBy);
    return json(res, 200, {
      ok: true,
      ...result,
      message: decision === 'approve'
        ? 'Check-in autorizado! A mesa foi liberada para o convidado.'
        : 'Check-in recusado. Um garçom foi acionado para verificar a mesa.'
    });
  }

  if (u.pathname === '/api/webhooks/whatsapp' && req.method === 'GET') {
    const mode = u.searchParams.get('hub.mode');
    const verifyToken = u.searchParams.get('hub.verify_token');
    const challenge = u.searchParams.get('hub.challenge') || '';
    const expectedToken = (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim();
    if (mode === 'subscribe' && expectedToken && verifyToken === expectedToken) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(challenge);
      return;
    }
    return json(res, 403, { error: 'Token de verificação inválido.' });
  }

  if (u.pathname === '/api/webhooks/whatsapp' && req.method === 'POST') {
    const webhookBody = await body(req);
    const decisions = extractWhatsAppButtonDecisions(webhookBody);
    const processed = [];
    for (const item of decisions) {
      try {
        const result = await resolveGuestCheckinRequest(item.token, item.decision, 'whatsapp_webhook');
        processed.push({ token: item.token, decision: item.decision, status: result.request.status });
      } catch (err) {
        processed.push({ token: item.token, decision: item.decision, error: err.message });
      }
    }
    return json(res, 200, { ok: true, processed });
  }

  const switchMatch = u.pathname.match(/^\/api\/public\/tables\/([\w-]+)\/switch$/);
  if (switchMatch && req.method === 'POST') {
    const token = switchMatch[1];
    const sourceTable = await db.prepare('SELECT * FROM restaurant_tables WHERE qr_code_token=? AND active=1').get(token);
    if (!sourceTable) return json(res, 404, { error: 'Mesa de origem não encontrada.' });

    const d = await body(req);
    const targetTableId = d.target_table_id;
    if (!targetTableId) return json(res, 400, { error: 'Mesa de destino é obrigatória.' });

    const targetTable = await db.prepare('SELECT * FROM restaurant_tables WHERE id=? AND restaurant_id=? AND active=1').get(targetTableId, sourceTable.restaurant_id);
    if (!targetTable) return json(res, 404, { error: 'Mesa de destino não encontrada.' });

    if (targetTable.current_status !== 'available') {
      return json(res, 400, { error: `A mesa ${targetTable.table_code} não está livre no momento. Selecione uma mesa verde (livre).` });
    }

    const resId = sourceTable.current_reservation_id;
    const prevSourceSess = await db.prepare("SELECT id FROM table_sessions WHERE restaurant_id=? AND table_id=? AND status IN ('open','bill_requested') ORDER BY occupied_at DESC LIMIT 1").get(sourceTable.restaurant_id, sourceTable.id).catch(() => null);
    const shouldCleanSource = sourceTable.current_status === 'occupied' || sourceTable.current_status === 'bill_requested';
    await db.prepare("UPDATE restaurant_tables SET current_status='available', current_reservation_id=NULL, draft_cart_json=NULL WHERE id=?").run(sourceTable.id);
    await db.prepare("UPDATE restaurant_tables SET current_status='occupied', current_reservation_id=?, draft_cart_json=COALESCE(?, draft_cart_json) WHERE id=?").run(resId || null, sourceTable.draft_cart_json || null, targetTable.id);

    if (resId) {
      await db.prepare('DELETE FROM reservation_tables WHERE reservation_id=? AND table_id=?').run(resId, sourceTable.id);
      await db.prepare('INSERT OR IGNORE INTO reservation_tables (reservation_id, table_id) VALUES (?,?)').run(resId, targetTable.id);
      await db.prepare('UPDATE table_orders SET table_id=? WHERE reservation_id=? AND paid_at IS NULL').run(targetTable.id, resId);
    }
    await db.prepare('UPDATE table_orders SET table_id=? WHERE table_id=? AND paid_at IS NULL').run(targetTable.id, sourceTable.id);
    try { await transferTableSession(db, { restaurantId: sourceTable.restaurant_id, fromTableId: sourceTable.id, toTableId: targetTable.id }); } catch {}
    if (shouldCleanSource) {
      await startTableCleaning(db, {
        restaurantId: sourceTable.restaurant_id,
        tableId: sourceTable.id,
        previousSessionId: prevSourceSess?.id || null,
        triggerSource: 'table_switch',
        recordOperationalEvent
      }).catch(() => {});
    }

    return json(res, 200, {
      ok: true,
      message: `Troca de mesa autorizada! Você agora está na mesa ${targetTable.table_code}.`,
      new_table_code: targetTable.table_code,
      new_qr_code_token: targetTable.qr_code_token
    });
  }

  const tableOrdersMatch = u.pathname.match(/^\/api\/public\/tables\/([\w-]+)\/orders$/);
  if (tableOrdersMatch && req.method === 'POST') {
    const token = tableOrdersMatch[1];
    const table = await db.prepare('SELECT * FROM restaurant_tables WHERE qr_code_token=? AND active=1').get(token);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });

    const d = await body(req);

    if (d.action === 'call_waiter') {
      const existingCall = await db.prepare("SELECT id, status, created_at FROM waiter_calls WHERE table_id=? AND status='pending' ORDER BY created_at DESC LIMIT 1").get(table.id);
      let callId = existingCall?.id;
      if (!existingCall) {
        callId = randomUUID();
        await db.prepare(`
          INSERT INTO waiter_calls (id, restaurant_id, table_id, reservation_id, status)
          VALUES (?, ?, ?, ?, 'pending')
        `).run(callId, table.restaurant_id, table.id, table.current_reservation_id || null);
        await recordOperationalEvent(db, { event_type: 'waiter_called', restaurant_id: table.restaurant_id, table_id: table.id, reservation_id: table.current_reservation_id || null });
      }
      return json(res, 200, {
        ok: true,
        call_id: callId,
        message: `Garçom solicitado para a mesa ${table.table_code}. Um atendente já está a caminho!`
      });
    }
    if (d.action === 'request_bill') {
      if (table.current_status !== 'occupied' && table.current_status !== 'bill_requested') {
        return json(res, 403, { error: 'A mesa precisa estar ocupada para solicitar a conta.' });
      }
      await db.prepare("UPDATE restaurant_tables SET current_status='bill_requested' WHERE id=?").run(table.id);
      try {
        await db.prepare("UPDATE table_sessions SET status='bill_requested', bill_requested_at=COALESCE(bill_requested_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP WHERE restaurant_id=? AND table_id=? AND status='open'").run(table.restaurant_id, table.id);
        await recordOperationalEvent(db, { event_type: 'bill_requested', restaurant_id: table.restaurant_id, table_id: table.id });
      } catch {}
      return json(res, 200, { ok: true, message: `Conta solicitada para a mesa ${table.table_code}. O atendente trará a comanda fechada.` });
    }

    if (!Array.isArray(d.items) || d.items.length === 0) {
      return json(res, 400, { error: 'Nenhum item informado para o pedido.' });
    }

    if (table.current_status !== 'occupied' && table.current_status !== 'bill_requested') {
      return json(res, 403, { error: 'A mesa precisa estar ocupada para registrar pedidos.' });
    }

    // Valida todos os produtos do pedido em 1 única query IN (zero N+1)
    const reqProductIds = [...new Set(
      d.items
        .map(it => (typeof it?.product_id === 'string' ? it.product_id.trim() : ''))
        .filter(Boolean)
    )];
    const productById = new Map();
    if (reqProductIds.length > 0) {
      const ph = reqProductIds.map(() => '?').join(',');
      const prodRows = await db.prepare(
        `SELECT id, name, price, preparation_time_target_min, active FROM products WHERE restaurant_id=? AND active=1 AND id IN (${ph})`
      ).all(table.restaurant_id, ...reqProductIds);
      for (const pr of prodRows) productById.set(pr.id, pr);
    }

    const validatedItems = [];
    for (const item of d.items) {
      const productId = typeof item?.product_id === 'string' ? item.product_id.trim() : '';
      if (!productId) {
        return json(res, 400, { error: 'Produto inválido ou indisponível para este restaurante.' });
      }
      const product = productById.get(productId);
      if (!product) {
        return json(res, 400, { error: 'Produto inválido ou indisponível para este restaurante.' });
      }

      const qty = Number(item.quantity ?? 1);
      if (!Number.isInteger(qty) || qty < 1 || qty > 100) {
        return json(res, 400, { error: 'Quantidade inválida para o item.' });
      }

      const catalogPrice = Number(product.price || 0);
      const optionsSummary = item.options_summary?.trim() || null;
      let effectivePrice = catalogPrice;
      if (item.unit_price !== undefined && item.unit_price !== null && item.unit_price !== '') {
        const clientPrice = Number(item.unit_price);
        if (!Number.isFinite(clientPrice) || clientPrice < 0 || clientPrice + 0.01 < catalogPrice) {
          return json(res, 400, { error: 'Preço do item inválido ou divergente do cardápio.' });
        }
        effectivePrice = (optionsSummary && clientPrice > catalogPrice) ? clientPrice : catalogPrice;
      }

      validatedItems.push({
        order_item_id: randomUUID(),
        product_id: product.id,
        quantity: qty,
        unit_price: effectivePrice,
        notes: item.notes?.trim() || null,
        options_summary: optionsSummary,
        preparation_time_target_min: Number(product.preparation_time_target_min || item.preparation_time_target_min || 20)
      });
    }

    const orderId = randomUUID();
    const origin = d.origin || 'tablet';
    const prepTime = validatedItems.reduce((acc, cur) => Math.max(acc, Number(cur.preparation_time_target_min || 20)), 20);
    let tableSession = null;
    try {
      tableSession = await ensureActiveTableSession(db, {
        restaurantId: table.restaurant_id,
        tableId: table.id,
        reservationId: table.current_reservation_id || null,
        waiterName: d.waiter_name || table.assigned_waiter_name || null,
        channel: table.current_reservation_id ? 'reservation' : 'dine_in'
      });
    } catch {}

    const orderBatch = [];
    if (tableSession?.id) {
      orderBatch.push({
        sql: `UPDATE table_sessions SET first_order_at = COALESCE(first_order_at, CURRENT_TIMESTAMP), last_order_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        args: [tableSession.id]
      });
    }
    orderBatch.push({
      sql: `INSERT INTO table_orders (id, restaurant_id, table_id, reservation_id, table_session_id, waiter_id, channel, origin, status, estimated_prep_time_min, kitchen_started_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,NULL)`,
      args: [orderId, table.restaurant_id, table.id, table.current_reservation_id || null, tableSession?.id || null, tableSession?.waiter_id || null, table.current_reservation_id ? 'reservation' : 'dine_in', origin, 'pending', prepTime]
    });
    for (const item of validatedItems) {
      orderBatch.push({
        sql: `INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price, notes, options_summary)
              VALUES (?,?,?,?,?,?,?)`,
        args: [item.order_item_id, orderId, item.product_id, item.quantity, item.unit_price, item.notes, item.options_summary]
      });
    }
    await db.batch(orderBatch);

    await dispatchKdsTasksForOrder(orderId);
    // BI (snapshot financeiro + eventos operacionais) fora do caminho da resposta.
    await runInBackground('order-created', [
      () => syncOrderFinancialSnapshot(db, orderId),
      () => recordOperationalEvent(db, {
        event_type: 'order_created',
        restaurant_id: table.restaurant_id,
        table_id: table.id,
        table_session_id: tableSession?.id || null,
        waiter_id: tableSession?.waiter_id || null,
        order_id: orderId
      }),
      ...validatedItems.map(item => () => recordOperationalEvent(db, {
        event_type: 'order_item_created',
        restaurant_id: table.restaurant_id,
        table_id: table.id,
        table_session_id: tableSession?.id || null,
        waiter_id: tableSession?.waiter_id || null,
        order_id: orderId,
        order_item_id: item.order_item_id,
        product_id: item.product_id
      }))
    ]);

    return json(res, 201, {
      ok: true,
      order_id: orderId,
      estimated_prep_time_min: prepTime,
      message: 'Pedido enviado para a fila da cozinha! Aguardando início do preparo.'
    });
  }

  // --- CHECKOUT & PAGAMENTO DA MESA ---
  const checkoutSummaryMatch = u.pathname.match(/^\/api\/public\/tables\/([\w-]+)\/checkout-summary$/);
  if (checkoutSummaryMatch && req.method === 'GET') {
    const token = checkoutSummaryMatch[1];
    const table = await db.prepare(`
      SELECT t.id, t.restaurant_id, t.table_code, t.capacity_min, t.capacity_max, t.current_status, t.current_reservation_id, t.qr_code_token,
             a.name AS area_name, r.name AS restaurant_name, r.slug AS restaurant_slug, r.currency_code
      FROM restaurant_tables t
      JOIN dining_areas a ON a.id=t.area_id
      JOIN restaurants r ON r.id=t.restaurant_id
      WHERE (t.qr_code_token=? OR t.id=?) AND t.active=1
    `).get(token, token);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });

    const summary = await computeTableCheckoutSummary(db, table, { includeDemoFallback: true });

    return json(res, 200, {
      ok: true,
      table,
      reservation: summary.reservation,
      items: summary.items,
      total_amount: summary.totalAmount,
      deposit_paid_amount: summary.depositPaidAmount,
      raw_deposit_paid_amount: summary.rawDepositPaidAmount,
      deposit_applied_to_transfer: summary.depositAppliedToTransfer,
      partial_paid_amount: summary.partialPaidAmount,
      partial_tips_amount: summary.partialTipsAmount,
      partial_payments: summary.partialPayments,
      pending_partial_payments: summary.pendingPartialPayments,
      net_total_amount: summary.netTotalAmount,
      currency_code: table.currency_code || 'PYG'
    });
  }

  const partialPaymentsMatch = u.pathname.match(/^\/api\/public\/tables\/([\w-]+)\/partial-payments$/);
  if (partialPaymentsMatch && (req.method === 'GET' || req.method === 'POST')) {
    const token = partialPaymentsMatch[1];
    const table = await db.prepare(`
      SELECT t.*, a.name AS area_name, r.name AS restaurant_name, r.currency_code
      FROM restaurant_tables t
      JOIN dining_areas a ON a.id=t.area_id
      JOIN restaurants r ON r.id=t.restaurant_id
      WHERE (t.qr_code_token=? OR t.id=?) AND t.active=1
    `).get(token, token);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });

    const summary = await computeTableCheckoutSummary(db, table, { includeDemoFallback: false });
    if (req.method === 'GET') {
      return json(res, 200, {
        ok: true,
        table_id: table.id,
        table_code: table.table_code,
        currency_code: table.currency_code || 'PYG',
        has_active_session: summary.hasActiveTableContext,
        items: summary.items,
        total_amount: summary.totalAmount,
        deposit_paid_amount: summary.depositPaidAmount,
        partial_paid_amount: summary.partialPaidAmount,
        partial_tips_amount: summary.partialTipsAmount,
        remaining_balance: summary.netTotalAmount,
        confirmed: summary.partialPayments,
        pending: summary.pendingPartialPayments
      });
    }

    const d = await body(req);
    const account = await getAuthenticatedAccount(db, req).catch(() => null);
    const initiatedByStaff = Boolean(d?.initiated_by_staff && (account?.is_master || account?.is_restaurant_staff));
    try {
      const out = await createTablePartialPayment(db, {
        table,
        summary,
        body: d,
        account,
        initiatedByStaff,
        recordOperationalEvent
      });
      return json(res, 201, { ok: true, ...out });
    } catch (err) {
      return json(res, err.status || 400, {
        error: err.message,
        code: err.code || 'PARTIAL_PAYMENT_ERROR',
        ...(err.remaining_balance !== undefined ? { remaining_balance: err.remaining_balance } : {})
      });
    }
  }

  const confirmPartialMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/partial-payments\/([\w-]+)\/confirm$/);
  if (confirmPartialMatch && req.method === 'POST') {
    const restId = confirmPartialMatch[1];
    const paymentId = confirmPartialMatch[2];
    const account = await getAuthenticatedAccount(db, req).catch(() => null);
    if (!account) return json(res, 401, { error: 'Autenticação de equipe necessária para confirmar recebimento na maquininha.', code: 'LOGIN_REQUIRED' });
    if (!account.is_master && !account.is_restaurant_staff) {
      return json(res, 403, { error: 'Apenas equipe do restaurante (garçom/gerente/master) pode confirmar pagamento parcial na maquininha.', code: 'FORBIDDEN' });
    }
    try {
      const out = await confirmPartialPayment(db, {
        paymentId,
        restaurantId: restId,
        confirmedBy: account.name || account.email || 'Garçom',
        recordOperationalEvent
      });
      return json(res, 200, out);
    } catch (err) {
      return json(res, err.status || 400, { error: err.message, code: err.code || 'CONFIRM_ERROR' });
    }
  }

  const checkoutCompleteMatch = u.pathname.match(/^\/api\/public\/tables\/([\w-]+)\/checkout-complete$/);
  if (checkoutCompleteMatch && req.method === 'POST') {
    const token = checkoutCompleteMatch[1];
    const table = await db.prepare('SELECT * FROM restaurant_tables WHERE (qr_code_token=? OR id=?) AND active=1').get(token, token);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });

    const summary = await computeTableCheckoutSummary(db, table, { includeDemoFallback: false });
    if (!summary.hasActiveTableContext) {
      return json(res, 409, { error: 'Mesa livre ou sem conta em aberto para fechamento.' });
    }

    const d = await body(req);
    const payments = Array.isArray(d.payments) ? d.payments : [];
    for (const p of payments) {
      const amount = Number(p?.amount);
      if (p?.amount === undefined || p?.amount === null || p?.amount === '' || !Number.isFinite(amount) || amount < 0) {
        return json(res, 400, { error: 'Valor de pagamento inválido.' });
      }
    }
    const paidSum = payments.reduce((sum, p) => sum + Number(p.amount), 0);
    const requiredAmount = summary.netTotalAmount;
    if (requiredAmount > 0 && (payments.length === 0 || paidSum + 0.01 < requiredAmount)) {
      return json(res, 400, {
        error: 'Valor pago insuficiente para quitar a conta da mesa.',
        required_amount: requiredAmount,
        paid_amount: paidSum
      });
    }
    if (d.total_amount !== undefined && d.total_amount !== null && d.total_amount !== '') {
      const claimedTotal = Number(d.total_amount);
      if (!Number.isFinite(claimedTotal) || claimedTotal + 0.01 < requiredAmount) {
        return json(res, 400, {
          error: 'Total informado diverge do valor devido pela mesa.',
          required_amount: requiredAmount
        });
      }
    }

    const totalAmount = summary.totalAmount > 0 ? summary.totalAmount : paidSum;
    const payersCount = Number(d.payers_count || 1);
    const splitType = d.split_type || 'equal';
    const combinedTipAmount = Number(d.tip_amount || 0) + Number(summary.partialTipsAmount || 0);

    const paymentId = randomUUID();
    const activeSess = summary.activeSess;
    const checkoutReservationId = table.current_reservation_id || null;

    await db.prepare(`
      INSERT INTO table_payments (id, restaurant_id, table_id, reservation_id, table_session_id, total_amount, payers_count, split_type, payments_data, tip_amount)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(paymentId, table.restaurant_id, table.id, checkoutReservationId, activeSess?.id || null, totalAmount, payersCount, splitType, JSON.stringify(payments), combinedTipAmount);

    const closeBatch = [];
    if (activeSess?.id) {
      closeBatch.push({
        sql: "UPDATE table_sessions SET departed_at=CURRENT_TIMESTAMP, status='closed', updated_at=CURRENT_TIMESTAMP WHERE id=?",
        args: [activeSess.id]
      });
    }
    if (checkoutReservationId) {
      closeBatch.push({
        sql: "UPDATE reservations SET status='completed', updated_at=CURRENT_TIMESTAMP WHERE id=?",
        args: [checkoutReservationId]
      });
    }
    // Marca como pagos apenas os pedidos efetivamente cobrados nesta conta (mesmos do checkout-summary).
    const billedOrderIds = (summary.orders || []).map(o => o.id).filter(Boolean);
    if (billedOrderIds.length > 0) {
      const phBilled = billedOrderIds.map(() => '?').join(',');
      closeBatch.push({
        sql: `UPDATE table_orders SET paid_at=COALESCE(paid_at, CURRENT_TIMESTAMP), payment_id=COALESCE(payment_id, ?) WHERE id IN (${phBilled}) AND paid_at IS NULL`,
        args: [paymentId, ...billedOrderIds]
      });
      closeBatch.push({
        sql: `UPDATE table_orders SET status='delivered' WHERE id IN (${phBilled}) AND status IN ('pending','preparing','ready')`,
        args: [...billedOrderIds]
      });
    } else if (activeSess?.id || checkoutReservationId) {
      // nada a marcar: conta sem pedidos ativos deste atendimento
    } else {
      closeBatch.push({
        sql: "UPDATE table_orders SET paid_at=COALESCE(paid_at, CURRENT_TIMESTAMP), payment_id=COALESCE(payment_id, ?) WHERE table_id=? AND paid_at IS NULL",
        args: [paymentId, table.id]
      });
    }
    if (!activeSess?.id && !checkoutReservationId) {
      closeBatch.push({
        sql: "UPDATE table_orders SET status='delivered' WHERE table_id=? AND status IN ('pending','preparing','ready')",
        args: [table.id]
      });
    }
    closeBatch.push({
      sql: "UPDATE restaurant_tables SET current_status='cleaning', current_reservation_id=NULL, draft_cart_json=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=?",
      args: [table.id]
    });

    await db.batch(closeBatch);
    await startTableCleaning(db, {
      restaurantId: table.restaurant_id,
      tableId: table.id,
      previousSessionId: activeSess?.id || null,
      triggerSource: 'checkout',
      recordOperationalEvent
    }).catch(() => {});
    // BI, eventos e pontos fora do caminho da resposta (o fechamento da conta acima é o crítico).
    await runInBackground('checkout-complete', [
      () => applyTablePaymentToSnapshots(db, {
        restaurantId: table.restaurant_id,
        tableId: table.id,
        tableSessionId: activeSess?.id || null,
        reservationId: checkoutReservationId,
        totalAmount,
        payments,
        tipAmount: Number(d.tip_amount || 0)
      }),
      () => recordOperationalEvent(db, { event_type: 'sale_recognized', restaurant_id: table.restaurant_id, table_id: table.id, table_session_id: activeSess?.id || null }),
      () => recordOperationalEvent(db, { event_type: 'payment_completed', restaurant_id: table.restaurant_id, table_id: table.id, table_session_id: activeSess?.id || null, metadata: { total_amount: totalAmount, payers_count: payersCount } }),
      checkoutReservationId
        ? async () => {
            const resOwner = await db.prepare('SELECT COALESCE(original_customer_id, customer_id) AS points_customer_id FROM reservations WHERE id=?').get(checkoutReservationId);
            if (resOwner?.points_customer_id) {
              await awardActivityPoints(db, {
                customerId: resOwner.points_customer_id,
                restaurantId: table.restaurant_id,
                reservationId: checkoutReservationId,
                actionKey: 'checkout_paid',
                targetKey: `res:${checkoutReservationId}`
              });
            }
          }
        : null
    ]);

    return json(res, 200, {
      ok: true,
      message: `Pagamento de ₲ ${Math.round(totalAmount).toLocaleString('pt-BR')} concluído com sucesso! Mesa ${table.table_code} em preparo para o próximo cliente.`,
      payment_id: paymentId,
      reservation_id: checkoutReservationId,
      table_session_id: activeSess?.id || null,
      table_status: 'cleaning'
    });
  }

  const tableRatingsMatch = u.pathname.match(/^\/api\/public\/tables\/([\w-]+)\/ratings$/);
  if (tableRatingsMatch && (req.method === 'GET' || req.method === 'POST')) {
    const token = tableRatingsMatch[1];
    const table = await db.prepare('SELECT id, restaurant_id, table_code, current_reservation_id FROM restaurant_tables WHERE qr_code_token=? AND active=1').get(token);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });

    const reqResId = u.searchParams.get('reservation_id') || null;
    const reqSessId = u.searchParams.get('table_session_id') || null;
    const activeSess = !reqSessId
      ? await db.prepare("SELECT id, reservation_id FROM table_sessions WHERE table_id=? AND status='open' ORDER BY occupied_at DESC LIMIT 1").get(table.id).catch(() => null)
      : null;
    const effectiveResId = reqResId || table.current_reservation_id || activeSess?.reservation_id || null;
    const effectiveSessId = reqSessId || activeSess?.id || null;

    if (req.method === 'GET') {
      const eligibility = await getVisitEligibleTargets(db, {
        restaurantId: table.restaurant_id,
        reservationId: effectiveResId,
        tableSessionId: effectiveSessId,
        tableId: table.id
      });
      const rMap = await getRestaurantRatingsMap(db, [table.restaurant_id]);
      const pMap = await getProductRatingsMap(db, table.restaurant_id);
      return json(res, 200, {
        restaurant_id: table.restaurant_id,
        table_id: table.id,
        reservation_id: effectiveResId,
        table_session_id: effectiveSessId,
        ...eligibility,
        restaurant_rating: rMap.get(table.restaurant_id)?.restaurant || { avg: null, count: 0, band: getRatingBand(null, 0) },
        service_rating: rMap.get(table.restaurant_id)?.service || { avg: null, count: 0, band: getRatingBand(null, 0) },
        delivered_products: eligibility.delivered_products.map(p => ({
          ...p,
          rating: pMap.get(p.product_id) || { avg: null, count: 0, band: getRatingBand(null, 0) }
        }))
      });
    }

    const d = await body(req);
    const bodyResId = d?.reservation_id || effectiveResId;
    const bodySessId = d?.table_session_id || effectiveSessId;
    const account = await getAuthenticatedAccount(db, req).catch(() => null);
    const items = Array.isArray(d?.ratings)
      ? d.ratings
      : [{ target_type: d?.target_type, target_id: d?.target_id, score: d?.score, comment: d?.comment }];

    if (!items.length) return json(res, 400, { error: 'Nenhuma avaliação informada.' });

    const visitKey = buildVisitKey({ reservationId: bodyResId, tableSessionId: bodySessId, tableId: table.id });
    const results = [];
    let totalPointsAwarded = 0;
    let totalBonusAwarded = 0;

    for (const item of items) {
      try {
        const out = await submitVisitRating(db, {
          restaurantId: table.restaurant_id,
          targetType: item?.target_type,
          targetId: item?.target_id,
          score: item?.score,
          comment: item?.comment,
          reservationId: bodyResId,
          tableSessionId: bodySessId,
          tableId: table.id,
          visitKey,
          userId: account?.user_id || null,
          customerId: account?.customer_id || null
        });
        results.push(out);
        totalPointsAwarded += Number(out.points_awarded || 0);
        totalBonusAwarded += Number(out.bonus_points_awarded || 0);
      } catch (err) {
        return json(res, err.status || 400, { error: err.message, code: err.code || 'RATING_ERROR' });
      }
    }

    return json(res, 201, {
      ok: true,
      visit_key: visitKey,
      results,
      points_awarded: totalPointsAwarded,
      bonus_points_awarded: totalBonusAwarded,
      total_points_awarded: totalPointsAwarded + totalBonusAwarded
    });
  }

  // --- MÓDULO OPERACIONAL: RECEPÇÃO, KDS E GARÇOM ---
  const operationalDashboardMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/dashboard$/);
  if (operationalDashboardMatch && req.method === 'GET') {
    await expirePendingReservationDeposits();
    await expirePendingCheckinRequests();
    await expirePendingDeviceRequests(db);
    const restId = operationalDashboardMatch[1];
    const restaurant = await db.prepare('SELECT id, name, slug, timezone, layout_image_url FROM restaurants WHERE id=?').get(restId);
    if (!restaurant) return json(res, 404, { error: 'Restaurante não encontrado.' });

    await Promise.all([runNoShowSweep(restId), runCleaningSweep(restId)]);
    const pulseSettings = await getRestaurantPulseSettings(restId);
    const cleaningBufferMin = Number(pulseSettings?.cleaning_buffer_min ?? 15);
    const cleaningMap = await listActiveCleaningByTable(db, restId);

    const tables = await db.prepare(`
      SELECT t.id, t.table_code, t.capacity_min, t.capacity_max, t.allows_grouping, t.current_status,
             t.climate_controlled, t.heated, t.layout_x, t.layout_y, t.qr_code_token, t.pairing_code, t.assigned_waiter_name,
             t.current_reservation_id,
             a.name AS area_name, a.kind AS area_kind, tt.icon_key,
             r.customer_name, r.reservation_date, r.reservation_time, r.expected_duration_min, r.status AS reservation_status,
             r.grouping_requested, r.grouping_target_table_code,
             r.dedicated_waiter_requested, r.dedicated_waiter_price
      FROM restaurant_tables t
      LEFT JOIN dining_areas a ON a.id=t.area_id
      LEFT JOIN table_types tt ON tt.id=t.table_type_id
      LEFT JOIN reservations r ON r.id=t.current_reservation_id
      WHERE t.restaurant_id=? AND t.active=1
      ORDER BY t.table_code
    `).all(restId);

    for (const t of tables) {
      if (!t.pairing_code) {
        const code = generatePairingCode(t.table_code);
        await db.prepare('UPDATE restaurant_tables SET pairing_code=? WHERE id=?').run(code, t.id);
        t.pairing_code = code;
      }
    }

    const todayReservations = await db.prepare(`
      SELECT r.id, r.customer_name, r.customer_phone, r.adults_count, r.children_count, r.babies_count,
             r.reservation_date, r.reservation_time, r.expected_duration_min, r.grace_extension_min, r.status,
             r.grouping_requested, r.grouping_target_table_code, r.deposit_status, r.deposit_amount,
             r.dedicated_waiter_requested, r.dedicated_waiter_price,
             (SELECT GROUP_CONCAT(t.table_code, ', ') FROM restaurant_tables t JOIN reservation_tables rt ON rt.table_id=t.id WHERE rt.reservation_id=r.id) AS assigned_tables,
             (SELECT p.method FROM reservation_deposit_payments p WHERE p.reservation_id=r.id ORDER BY p.created_at DESC LIMIT 1) AS payment_method,
             (SELECT p.status FROM reservation_deposit_payments p WHERE p.reservation_id=r.id ORDER BY p.created_at DESC LIMIT 1) AS payment_status,
             (SELECT p.share_token FROM reservation_deposit_payments p WHERE p.reservation_id=r.id ORDER BY p.created_at DESC LIMIT 1) AS payment_share_token,
             (SELECT p.expires_at FROM reservation_deposit_payments p WHERE p.reservation_id=r.id ORDER BY p.created_at DESC LIMIT 1) AS payment_expires_at
      FROM reservations r
      WHERE r.restaurant_id=? AND r.status NOT IN ('cancelled','completed','no_show')
      ORDER BY r.reservation_date ASC, r.reservation_time ASC
    `).all(restId);

    const alerts = [];

    // Chamados de garçom solicitados na mesa
    const pendingCalls = await db.prepare(`
      SELECT wc.id, wc.table_id, wc.created_at, t.table_code, t.qr_code_token, t.assigned_waiter_name, r.customer_name
      FROM waiter_calls wc
      JOIN restaurant_tables t ON t.id=wc.table_id
      LEFT JOIN reservations r ON r.id=wc.reservation_id
      WHERE wc.restaurant_id=? AND wc.status='pending'
      ORDER BY wc.created_at ASC
    `).all(restId);

    const pendingCallsTableIds = new Set(pendingCalls.map(c => c.table_id));

    for (const c of pendingCalls) {
      alerts.push({
        type: 'waiter_call',
        call_id: c.id,
        table_code: c.table_code,
        table_id: c.table_id,
        qr_code_token: c.qr_code_token,
        customer_name: c.customer_name || 'Cliente na Mesa',
        assigned_waiter: c.assigned_waiter_name || null,
        created_at: c.created_at,
        message: `Chamado de garçom na mesa ${c.table_code} (${c.customer_name || 'Cliente presencial'})`
      });
    }

    // Pagamentos parciais em maquininha/dinheiro aguardando confirmação do garçom
    try {
      const hasPartialTbl = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='table_partial_payments'").get();
      if (hasPartialTbl) {
        const pendingPartials = await db.prepare(`
          SELECT pp.*, t.table_code, t.qr_code_token, t.assigned_waiter_name
          FROM table_partial_payments pp
          JOIN restaurant_tables t ON t.id = pp.table_id
          WHERE pp.restaurant_id = ? AND pp.status = 'pending_waiter'
          ORDER BY pp.created_at ASC
        `).all(restId);
        for (const pp of pendingPartials) {
          alerts.push({
            type: 'partial_payment_pending',
            partial_payment_id: pp.id,
            table_code: pp.table_code,
            table_id: pp.table_id,
            qr_code_token: pp.qr_code_token,
            payer_name: pp.payer_name,
            amount: Number(pp.amount || 0),
            tip_amount: Number(pp.tip_amount || 0),
            method_name: pp.method_name,
            assigned_waiter: pp.assigned_waiter_name || null,
            created_at: pp.created_at,
            message: `💳 Maquininha — ${pp.table_code} · ${pp.payer_name}: ${Math.round(Number(pp.amount || 0)).toLocaleString('pt-BR')}${Number(pp.tip_amount || 0) > 0 ? ` (+ gorjeta ${Math.round(Number(pp.tip_amount)).toLocaleString('pt-BR')})` : ''}`
          });
        }
      }
    } catch {}

    // Pedidos Prontos para Servir na Cozinha (KDS -> Garçom)
    const readyOrders = await db.prepare(`
      SELECT o.id, o.table_id, o.reservation_id, o.kitchen_ready_at, o.created_at,
             t.table_code, t.qr_code_token, t.assigned_waiter_name,
             r.customer_name,
             (SELECT GROUP_CONCAT(p.name || ' (x' || oi.quantity || ')', ', ')
              FROM table_order_items oi
              JOIN products p ON p.id = oi.product_id
              WHERE oi.order_id = o.id) AS items_summary
      FROM table_orders o
      LEFT JOIN restaurant_tables t ON t.id = o.table_id
      LEFT JOIN reservations r ON r.id = o.reservation_id
      WHERE o.restaurant_id = ? AND o.status = 'ready'
      ORDER BY o.kitchen_ready_at ASC, o.created_at ASC
    `).all(restId);

    const readyOrderTableIds = new Set(readyOrders.filter(o => o.table_id).map(o => o.table_id));

    for (const ro of readyOrders) {
      const cleanTableCode = ro.table_code ? (ro.table_code.toLowerCase().startsWith('mesa') ? ro.table_code : `Mesa ${ro.table_code}`) : 'Balcão / Avulso';
      alerts.push({
        type: 'order_ready',
        order_id: ro.id,
        table_code: cleanTableCode,
        table_id: ro.table_id,
        qr_code_token: ro.qr_code_token,
        customer_name: ro.customer_name || 'Cliente na Mesa',
        items_summary: ro.items_summary || 'Pratos prontos',
        assigned_waiter: ro.assigned_waiter_name || null,
        created_at: ro.kitchen_ready_at || ro.created_at,
        message: `🍽 Prato Pronto para Servir — ${cleanTableCode}`
      });
    }

    // Etapas da refeição aguardando liberação pelo garçom (Hold & Fire)
    const heldItems = await db.prepare(`
      SELECT oi.id, oi.order_id, oi.course, p.name AS product_name, t.table_code, t.id AS table_id, t.assigned_waiter_name
      FROM table_order_items oi
      JOIN table_orders o ON o.id = oi.order_id
      JOIN restaurant_tables t ON t.id = o.table_id
      JOIN products p ON p.id = oi.product_id
      WHERE o.restaurant_id = ? AND oi.course_status = 'held' AND o.status NOT IN ('delivered','cancelled')
    `).all(restId);

    const heldByOrder = {};
    for (const h of heldItems) {
      if (!heldByOrder[h.order_id]) {
        heldByOrder[h.order_id] = {
          order_id: h.order_id,
          table_code: h.table_code,
          assigned_waiter: h.assigned_waiter_name,
          courses: new Set(),
          items: []
        };
      }
      heldByOrder[h.order_id].courses.add(h.course);
      heldByOrder[h.order_id].items.push(h.product_name);
    }

    for (const ordId in heldByOrder) {
      const h = heldByOrder[ordId];
      const cleanTableCode = h.table_code ? (h.table_code.toLowerCase().startsWith('mesa') ? h.table_code : `Mesa ${h.table_code}`) : 'Balcão';
      alerts.push({
        type: 'held_course',
        order_id: h.order_id,
        table_code: cleanTableCode,
        assigned_waiter: h.assigned_waiter,
        courses: Array.from(h.courses),
        items_summary: h.items.join(', '),
        message: `Sobremesa / Etapa aguardando liberação na ${cleanTableCode}`
      });
    }

    // Avisos do Bar sobre bebidas lata/garrafa não prontas (enviado somente ao Terminal do Garçom)
    const pendingBarNotices = await db.prepare(`
      SELECT bn.id, bn.order_id, bn.order_item_id, bn.task_id, bn.table_id, bn.notice_type, bn.reason_label, bn.created_at,
             oi.quantity, p.name AS product_name,
             t.table_code, t.qr_code_token, t.assigned_waiter_name,
             r.customer_name
      FROM kds_bar_notices bn
      JOIN table_orders o ON o.id = bn.order_id
      JOIN table_order_items oi ON oi.id = bn.order_item_id
      JOIN products p ON p.id = oi.product_id
      LEFT JOIN restaurant_tables t ON t.id = COALESCE(bn.table_id, o.table_id)
      LEFT JOIN reservations r ON r.id = o.reservation_id
      WHERE bn.restaurant_id = ? AND bn.status = 'pending_waiter' AND o.status NOT IN ('delivered', 'cancelled')
      ORDER BY bn.created_at ASC
    `).all(restId);

    for (const bn of pendingBarNotices) {
      const cleanTableCode = bn.table_code ? (bn.table_code.toLowerCase().startsWith('mesa') ? bn.table_code : `Mesa ${bn.table_code}`) : 'Balcão';
      alerts.push({
        type: 'bar_notice',
        notice_id: bn.id,
        notice_type: bn.notice_type,
        reason_label: bn.reason_label,
        order_id: bn.order_id,
        task_id: bn.task_id,
        table_code: cleanTableCode,
        table_id: bn.table_id,
        qr_code_token: bn.qr_code_token,
        customer_name: bn.customer_name || 'Cliente na Mesa',
        items_summary: `${bn.quantity}x ${bn.product_name}`,
        assigned_waiter: bn.assigned_waiter_name || null,
        created_at: bn.created_at,
        message: `Aviso do Bar (${bn.reason_label}) — ${bn.quantity}x ${bn.product_name} (${cleanTableCode})`
      });
    }

    for (const t of tables) {
      if (t.current_status === 'bill_requested') {
        alerts.push({
          type: 'bill',
          message: `Conta solicitada na mesa ${t.table_code}`,
          table_code: t.table_code,
          table_id: t.id,
          qr_code_token: t.qr_code_token
        });
      }
      if (t.grouping_requested && t.reservation_status !== 'checked_in') {
        alerts.push({
          type: 'grouping',
          message: `Agrupamento solicitado para ${t.table_code} (${t.grouping_target_table_code || 'com mesa adjacente'})`,
          table_code: t.table_code,
          table_id: t.id,
          qr_code_token: t.qr_code_token
        });
      }
    }

    const pendingCheckinRequests = await db.prepare(`
      SELECT cr.*, t.table_code, r.customer_name AS owner_name
      FROM reservation_checkin_requests cr
      JOIN restaurant_tables t ON t.id=cr.table_id
      JOIN reservations r ON r.id=cr.reservation_id
      WHERE cr.restaurant_id=? AND cr.status='pending'
      ORDER BY cr.created_at ASC
    `).all(restId);

    for (const cr of pendingCheckinRequests) {
      alerts.push({
        type: 'guest_checkin_request',
        approval_token: cr.approval_token,
        guest_name: cr.guest_name,
        owner_name: cr.owner_name,
        table_code: cr.table_code,
        created_at: cr.created_at,
        message: `Convidado "${cr.guest_name}" solicita check-in na ${cr.table_code} (reserva de ${cr.owner_name})`
      });
    }

    const pendingDeviceRequests = await db.prepare(`
      SELECT dr.id, dr.table_id, dr.device_label, dr.ip_address, dr.created_at, dr.expires_at, t.table_code
      FROM table_device_requests dr
      JOIN restaurant_tables t ON t.id = dr.table_id
      WHERE dr.restaurant_id = ? AND dr.status = 'pending'
      ORDER BY dr.created_at ASC
    `).all(restId);

    for (const dr of pendingDeviceRequests) {
      alerts.push({
        type: 'table_device_request',
        request_id: dr.id,
        table_id: dr.table_id,
        table_code: dr.table_code,
        device_label: dr.device_label || 'Novo dispositivo',
        created_at: dr.created_at,
        message: `Novo dispositivo (${dr.device_label || 'Tablet'}) solicita pareamento na ${dr.table_code} (substituirá o aparelho atual)`
      });
    }

    const inquiryAlerts = await getPendingInquiryAlerts(db, restId);
    alerts.push(...inquiryAlerts);

    const activeDevices = await db.prepare(`
      SELECT table_id, device_label, paired_at
      FROM table_devices
      WHERE restaurant_id = ? AND status = 'active'
    `).all(restId);
    const activeDeviceByTable = new Map(activeDevices.map(d => [d.table_id, d]));

    const { alerts: timingAlerts, reservationMetaById } = buildReceptionReservationAlerts(
      todayReservations,
      tables,
      pulseSettings,
      restaurant.timezone || 'America/Asuncion'
    );
    alerts.push(...timingAlerts);

    const reservationsWithTiming = todayReservations.map(r => ({
      ...r,
      ...(reservationMetaById[r.id] || { delay_min: 0, grace_min: 15, remaining_grace_min: 15 })
    }));

    const tablesWithCallInfo = tables.map(t => {
      const dev = activeDeviceByTable.get(t.id) || null;
      const cleanLog = cleaningMap.get(t.id) || null;
      const cleaningElapsed = (t.current_status === 'cleaning' && cleanLog?.started_at)
        ? computeElapsedMinutes(cleanLog.started_at)
        : null;
      return {
        ...t,
        has_waiter_call: pendingCallsTableIds.has(t.id),
        has_order_ready: readyOrderTableIds.has(t.id),
        device_paired: Boolean(dev),
        device_label: dev?.device_label || null,
        device_paired_at: dev?.paired_at || null,
        cleaning_started_at: t.current_status === 'cleaning' ? (cleanLog?.started_at || null) : null,
        cleaning_buffer_min: cleaningBufferMin,
        cleaning_elapsed_min: cleaningElapsed
      };
    });

    for (const t of tablesWithCallInfo) {
      if (t.current_status === 'cleaning' && t.cleaning_elapsed_min != null && t.cleaning_elapsed_min >= cleaningBufferMin) {
        alerts.push({
          type: 'table_cleaning',
          table_code: t.table_code,
          table_id: t.id,
          qr_code_token: t.qr_code_token,
          elapsed_min: t.cleaning_elapsed_min,
          buffer_min: cleaningBufferMin,
          message: `Mesa ${t.table_code} em preparo há ${Math.round(t.cleaning_elapsed_min)} min (limite ${cleaningBufferMin} min)`
        });
      }
    }

    return json(res, 200, {
      restaurant,
      tables: tablesWithCallInfo,
      reservations: reservationsWithTiming,
      pending_checkin_requests: pendingCheckinRequests,
      no_show_policy: normalizeNoShowPolicy(pulseSettings),
      alerts
    });
  }

  const manualNoShowMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/reservations\/([\w-]+)\/no-show$/);
  if (manualNoShowMatch && req.method === 'POST') {
    const restId = manualNoShowMatch[1];
    const resId = manualNoShowMatch[2];
    const reservation = await db.prepare('SELECT * FROM reservations WHERE id=? AND restaurant_id=?').get(resId, restId);
    if (!reservation) return json(res, 404, { error: 'Reserva não encontrada.' });
    if (!['confirmed', 'on_the_way'].includes(reservation.status)) {
      return json(res, 400, { error: `Reserva em status "${reservation.status}" não pode ser marcada como No-Show.` });
    }
    const outcome = await releaseReservationAsNoShow(db, reservation, {
      reason: 'manual_reception',
      notifyCustomer,
      recordOperationalEvent
    });
    return json(res, 200, {
      ok: true,
      released: outcome.released,
      released_tables: outcome.releasedTables,
      message: 'Reserva marcada como No-Show e mesa liberada!'
    });
  }

  const extendGraceMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/reservations\/([\w-]+)\/extend-grace$/);
  if (extendGraceMatch && req.method === 'POST') {
    const restId = extendGraceMatch[1];
    const resId = extendGraceMatch[2];
    const d = await body(req);
    const minutes = Math.max(5, Math.min(60, Math.round(Number(d?.minutes || 15))));
    const reservation = await db.prepare('SELECT * FROM reservations WHERE id=? AND restaurant_id=?').get(resId, restId);
    if (!reservation) return json(res, 404, { error: 'Reserva não encontrada.' });
    if (!['confirmed', 'on_the_way'].includes(reservation.status)) {
      return json(res, 400, { error: 'Somente reservas confirmadas ou a caminho podem receber prorrogação.' });
    }
    const nextExtra = Math.min(180, Number(reservation.grace_extension_min || 0) + minutes);
    await db.prepare('UPDATE reservations SET grace_extension_min=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(nextExtra, resId);
    return json(res, 200, {
      ok: true,
      grace_extension_min: nextExtra,
      message: `Tolerância prorrogada em +${minutes} min.`
    });
  }

  const cleanupRestMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/cleanup-past-reservations$/);
  if (cleanupRestMatch && req.method === 'POST') {
    const restId = cleanupRestMatch[1];
    const restaurant = await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restId);
    if (!restaurant) return json(res, 404, { error: 'Restaurante não encontrado.' });
    const summary = await cleanupPastReservationsAndCheckins(db, { restaurantId: restId });
    return json(res, 200, {
      ok: true,
      ...summary,
      message: `Limpeza concluída: ${summary.deleted_reservations} reserva(s) antiga(s) removida(s) e ${summary.released_tables} mesa(s) liberada(s).`
    });
  }

  if (u.pathname === '/api/operational/cleanup-past-reservations' && req.method === 'POST') {
    const d = await body(req);
    if (d?.confirm !== 'CLEANUP_PAST_ONLY') {
      return json(res, 400, { error: 'Confirmação inválida. Envie { "confirm": "CLEANUP_PAST_ONLY" }.' });
    }
    const summary = await cleanupPastReservationsAndCheckins(db);
    return json(res, 200, {
      ok: true,
      ...summary,
      message: `Limpeza global concluída: ${summary.deleted_reservations} reserva(s) antiga(s) removida(s) e ${summary.preserved_reservations} reserva(s) futura(s)/atual(is) preservada(s).`
    });
  }

  // --- RELATÓRIOS DE VISITAS (EXCLUSIVO MASTER) ---
  if (u.pathname === '/api/admin/visit-reports' && req.method === 'GET') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    await ensureVisitReportsTable(db);
    const rows = await db.prepare(`
      SELECT id, visit_id, run_date, booking_index, booking_type,
             restaurant_id, restaurant_slug, restaurant_name,
             customer_name, customer_email, reservation_id, table_code, waiter_name,
             visit_outcome, overall_severity, errors_count, warnings_count,
             total_amount, currency_code, file_name, local_file_path, created_at
      FROM user_booking_visit_reports
      ORDER BY created_at DESC, id DESC
    `).all();
    return json(res, 200, { reports: rows });
  }

  const visitReportPdfMatch = u.pathname.match(/^\/api\/admin\/visit-reports\/([\w-]+)\/pdf$/);
  if (visitReportPdfMatch && req.method === 'GET') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    await ensureVisitReportsTable(db);
    const row = await db.prepare('SELECT id, file_name, report_json FROM user_booking_visit_reports WHERE id=?').get(visitReportPdfMatch[1]);
    if (!row) return json(res, 404, { error: 'Relatório não encontrado.' });

    const parsed = JSON.parse(row.report_json);
    const pdfBuffer = await renderVisitReportPdfBuffer(parsed);
    const safeName = String(row.file_name || `relatorio-${row.id}.pdf`).replace(/[^\w.-]/g, '_');
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${safeName}"`,
      'Content-Length': String(pdfBuffer.length),
      'Cache-Control': 'no-store'
    });
    res.end(pdfBuffer);
    return;
  }

  const visitReportDeleteMatch = u.pathname.match(/^\/api\/admin\/visit-reports\/([\w-]+)$/);
  if (visitReportDeleteMatch && req.method === 'DELETE') {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    await ensureVisitReportsTable(db);
    const reportId = visitReportDeleteMatch[1];
    const row = await db.prepare('SELECT id, visit_id, file_name, local_file_path FROM user_booking_visit_reports WHERE id=?').get(reportId);
    if (!row) return json(res, 404, { error: 'Relatório não encontrado.' });

    await db.prepare('DELETE FROM user_booking_visit_reports WHERE id=?').run(reportId);
    if (row.visit_id) {
      await deleteAgentTracesForVisit(db, { visitId: row.visit_id });
    }
    const localFileRemoved = unlinkLocalVisitReportPdf(row.file_name, row.local_file_path);
    return json(res, 200, { ok: true, deleted_id: reportId, local_file_removed: localFileRemoved });
  }

  // --- CONTROLE DOS AGENTES AUTÔNOMOS (EXCLUSIVO MASTER) ---
  if (u.pathname === '/api/admin/agents/control' && (req.method === 'GET' || req.method === 'PATCH')) {
    const acc = await getAuthenticatedAccount(db, req);
    if (!acc) return json(res, 401, { error: 'Autenticação necessária.' });
    if (!acc.is_master) return json(res, 403, { error: 'Acesso exclusivo do usuário Master.' });

    await ensureAgentControlSchema(db);
    if (req.method === 'GET') {
      const control = await getAgentControlState(db);
      return json(res, 200, { ok: true, control });
    }
    const d = await body(req);
    try {
      const control = await updateAgentControlState(db, {
        global_mode: d?.global_mode,
        agents: d?.agents,
        updated_by: acc.email || acc.user_id || 'master'
      });
      return json(res, 200, { ok: true, control });
    } catch (err) {
      return json(res, err.status || 400, { error: err.message, code: err.code || 'AGENT_CONTROL_ERROR' });
    }
  }

  const onTheWayWaiterCallMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/waiter-calls\/([\w-]+)\/on-the-way$/);
  if (onTheWayWaiterCallMatch && req.method === 'POST') {
    const restId = onTheWayWaiterCallMatch[1];
    const callId = onTheWayWaiterCallMatch[2];
    const d = await body(req).catch(() => ({}));
    const call = await db.prepare('SELECT * FROM waiter_calls WHERE id=? AND restaurant_id=?').get(callId, restId);
    if (!call) return json(res, 404, { error: 'Chamado não encontrado.' });

    const waiterId = d?.waiter_id ? String(d.waiter_id).trim() : null;
    const waiterName = d?.waiter_name ? String(d.waiter_name).trim() : null;
    await db.prepare(`
      UPDATE waiter_calls
      SET on_the_way_at = COALESCE(on_the_way_at, CURRENT_TIMESTAMP),
          waiter_id = COALESCE(?, waiter_id),
          waiter_name = COALESCE(?, waiter_name)
      WHERE id = ? AND restaurant_id = ?
    `).run(waiterId, waiterName, callId, restId);
    await recordOperationalEvent(db, { event_type: 'waiter_on_the_way', restaurant_id: restId, table_id: call.table_id, reservation_id: call.reservation_id || null });
    return json(res, 200, { ok: true, status: call.status, on_the_way: true, message: 'Garçom sinalizado a caminho da mesa!' });
  }

  const attendWaiterCallMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/waiter-calls\/([\w-]+)\/attend$/);
  if (attendWaiterCallMatch && req.method === 'POST') {
    const restId = attendWaiterCallMatch[1];
    const callId = attendWaiterCallMatch[2];
    const d = await body(req).catch(() => ({}));
    const call = await db.prepare('SELECT * FROM waiter_calls WHERE id=? AND restaurant_id=?').get(callId, restId);
    if (!call) return json(res, 404, { error: 'Chamado não encontrado.' });

    const waiterId = d?.waiter_id ? String(d.waiter_id).trim() : null;
    const waiterName = d?.waiter_name ? String(d.waiter_name).trim() : null;
    await db.prepare(`
      UPDATE waiter_calls
      SET status='attended',
          on_the_way_at=COALESCE(on_the_way_at, CURRENT_TIMESTAMP),
          attended_at=CURRENT_TIMESTAMP,
          waiter_id=COALESCE(?, waiter_id),
          waiter_name=COALESCE(?, waiter_name)
      WHERE id=?
    `).run(waiterId, waiterName, callId);
    await recordOperationalEvent(db, { event_type: 'waiter_call_answered', restaurant_id: restId, table_id: call.table_id, reservation_id: call.reservation_id || null });
    return json(res, 200, { ok: true, message: 'Chamado atendido com sucesso!' });
  }

  const walkInMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/walk-in$/);
  if (walkInMatch && req.method === 'POST') {
    const restId = walkInMatch[1];
    const d = await body(req);
    if (!d.table_id) return json(res, 400, { error: 'Mesa é obrigatória.' });

    const table = await db.prepare('SELECT * FROM restaurant_tables WHERE id=? AND restaurant_id=?').get(d.table_id, restId);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });
    if (table.current_status !== 'available') {
      return json(res, 400, { error: 'Esta mesa não está livre para walk-in. Selecione uma mesa verde (livre).' });
    }

    await db.prepare("UPDATE restaurant_tables SET current_status='occupied', current_reservation_id=NULL WHERE id=?").run(table.id);
    try {
      const sess = await ensureActiveTableSession(db, { restaurantId: restId, tableId: table.id, waiterName: table.assigned_waiter_name, guestCount: d.adults_count || d.guest_count || table.capacity_min, channel: 'dine_in' });
      await recordOperationalEvent(db, { event_type: 'table_occupied', restaurant_id: restId, table_id: table.id, table_session_id: sess?.id });
    } catch {}
    return json(res, 200, { ok: true, message: `Mesa ${table.table_code} ocupada com sucesso!` });
  }

  const releaseMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/tables\/([\w-]+)\/release$/);
  if (releaseMatch && req.method === 'POST') {
    const restId = releaseMatch[1];
    const tableId = releaseMatch[2];
    const d = await body(req).catch(() => ({}));
    const sendToCleaning = Boolean(d?.send_to_cleaning);
    const table = await db.prepare('SELECT * FROM restaurant_tables WHERE id=? AND restaurant_id=?').get(tableId, restId);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });

    const activeSess = await db.prepare("SELECT id FROM table_sessions WHERE restaurant_id=? AND table_id=? AND status IN ('open','bill_requested','paid','cleaning') ORDER BY occupied_at DESC LIMIT 1").get(restId, table.id);

    if (table.current_reservation_id) {
      await db.prepare("UPDATE reservations SET status='completed', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(table.current_reservation_id);
    }
    if (activeSess?.id && table.current_reservation_id) {
      await db.prepare("UPDATE table_orders SET paid_at=COALESCE(paid_at, CURRENT_TIMESTAMP) WHERE restaurant_id=? AND (table_session_id=? OR reservation_id=? OR table_id=?) AND paid_at IS NULL")
        .run(table.restaurant_id, activeSess.id, table.current_reservation_id, table.id);
    } else if (activeSess?.id) {
      await db.prepare("UPDATE table_orders SET paid_at=COALESCE(paid_at, CURRENT_TIMESTAMP) WHERE restaurant_id=? AND (table_session_id=? OR table_id=?) AND paid_at IS NULL")
        .run(table.restaurant_id, activeSess.id, table.id);
    } else {
      await db.prepare("UPDATE table_orders SET paid_at=COALESCE(paid_at, CURRENT_TIMESTAMP) WHERE table_id=? AND paid_at IS NULL")
        .run(table.id);
    }
    await db.prepare("UPDATE table_orders SET status='delivered' WHERE table_id=? AND status IN ('pending','preparing','ready')").run(table.id);
    try {
      await db.prepare("UPDATE table_sessions SET departed_at=COALESCE(departed_at, CURRENT_TIMESTAMP), status='closed', updated_at=CURRENT_TIMESTAMP WHERE restaurant_id=? AND table_id=? AND status IN ('open','bill_requested','paid','cleaning')").run(restId, table.id);
      await recordOperationalEvent(db, { event_type: 'customer_checked_out', restaurant_id: restId, table_id: table.id });
    } catch {}

    if (sendToCleaning) {
      await startTableCleaning(db, {
        restaurantId: restId,
        tableId: table.id,
        previousSessionId: activeSess?.id || null,
        triggerSource: 'manual_release',
        recordOperationalEvent
      }).catch(() => {});
      return json(res, 200, { ok: true, table_status: 'cleaning', message: `Conta confirmada! Mesa ${table.table_code} enviada para preparo/limpeza.` });
    }

    await completeTableCleaning(db, {
      restaurantId: restId,
      tableId: table.id,
      waiterName: 'manual_release',
      completionReason: 'manual_release',
      setTableStatus: null,
      recordOperationalEvent
    }).catch(() => {});
    await db.prepare("UPDATE restaurant_tables SET current_status='available', current_reservation_id=NULL, draft_cart_json=NULL WHERE id=?").run(table.id);
    try {
      await recordOperationalEvent(db, { event_type: 'table_available', restaurant_id: restId, table_id: table.id });
    } catch {}
    return json(res, 200, { ok: true, table_status: 'available', message: `Pagamento confirmado com sucesso! Mesa ${table.table_code} liberada e tablet reiniciado para novos clientes.` });
  }

  const markCleanMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/tables\/([\w-]+)\/mark-clean$/);
  if (markCleanMatch && req.method === 'POST') {
    const restId = markCleanMatch[1];
    const tableId = markCleanMatch[2];
    const account = await getAuthenticatedAccount(db, req).catch(() => null);
    if (account && !account.is_master && !account.is_restaurant_staff) {
      return json(res, 403, { error: 'Apenas equipe do restaurante (garçom/recepção/gerente/master) pode liberar uma mesa em preparo.', code: 'FORBIDDEN' });
    }
    const table = await db.prepare('SELECT * FROM restaurant_tables WHERE id=? AND restaurant_id=?').get(tableId, restId);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });

    const d = await body(req).catch(() => ({}));
    const cleaningMap = await listActiveCleaningByTable(db, restId);
    if (table.current_status !== 'cleaning' && !cleaningMap.has(table.id)) {
      return json(res, 200, {
        ok: true,
        already_available: table.current_status === 'available',
        table_id: table.id,
        table_code: table.table_code,
        table_status: table.current_status,
        message: `Mesa ${table.table_code} não está em preparo.`
      });
    }

    const waiterName = String(d?.waiter_name || account?.name || account?.email || table.assigned_waiter_name || 'Equipe Salão').trim();
    let waiterId = d?.waiter_id ? String(d.waiter_id).trim() : null;
    if (!waiterId && waiterName) {
      try {
        const w = await ensureWaiterRecord(db, restId, waiterName);
        waiterId = w?.id || null;
      } catch {}
    }

    const result = await completeTableCleaning(db, {
      restaurantId: restId,
      tableId: table.id,
      waiterId,
      waiterName,
      completionReason: 'waiter',
      setTableStatus: 'available',
      recordOperationalEvent
    });

    return json(res, 200, {
      ok: true,
      table_id: table.id,
      table_code: table.table_code,
      table_status: result.table_status || 'available',
      cleaned_by_waiter_id: waiterId,
      cleaned_by_waiter_name: waiterName,
      duration_min: result.duration_min,
      message: `Mesa ${table.table_code} liberada e pronta para receber!`
    });
  }

  const assignWaiterMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/tables\/([\w-]+)\/waiter$/);
  if (assignWaiterMatch && req.method === 'PATCH') {
    const restId = assignWaiterMatch[1];
    const tableId = assignWaiterMatch[2];
    const d = await body(req);
    const waiterName = (d.assigned_waiter_name || '').trim();
    await db.prepare('UPDATE restaurant_tables SET assigned_waiter_name=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?')
      .run(waiterName || null, tableId, restId);
    try {
      const waiter = waiterName ? await ensureWaiterRecord(db, restId, waiterName) : null;
      await db.prepare("UPDATE table_sessions SET waiter_id=?, waiter_name=?, updated_at=CURRENT_TIMESTAMP WHERE restaurant_id=? AND table_id=? AND status IN ('open','bill_requested')").run(waiter?.id || null, waiterName || null, restId, tableId);
      await recordOperationalEvent(db, { event_type: waiterName ? 'waiter_assigned' : 'waiter_reassigned', restaurant_id: restId, table_id: tableId, waiter_id: waiter?.id || null });
    } catch {}
    return json(res, 200, { ok: true, assigned_waiter_name: waiterName || null, message: waiterName ? `Garçom ${waiterName} atribuído à mesa!` : 'Vínculo de garçom removido.' });
  }

  const operationalTableSummaryMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/tables\/([\w-]+)\/summary$/);
  if (operationalTableSummaryMatch && req.method === 'GET') {
    const restId = operationalTableSummaryMatch[1];
    const tableId = operationalTableSummaryMatch[2];
    await runCleaningSweep(restId);
    const table = await db.prepare(`
      SELECT t.id, t.restaurant_id, t.table_code, t.capacity_min, t.capacity_max, t.allows_grouping,
             t.climate_controlled, t.heated, t.current_status, t.current_reservation_id,
             t.qr_code_token, t.pairing_code, t.assigned_waiter_name,
             a.name AS area_name, a.kind AS area_kind,
             r.name AS restaurant_name, r.slug AS restaurant_slug, r.currency_code
      FROM restaurant_tables t
      JOIN restaurants r ON r.id = t.restaurant_id
      LEFT JOIN dining_areas a ON a.id = t.area_id
      WHERE t.id = ? AND t.restaurant_id = ? AND t.active = 1
    `).get(tableId, restId);
    if (!table) return json(res, 404, { error: 'Mesa não encontrada.' });

    let reservation = null;
    if (table.current_reservation_id) {
      reservation = await db.prepare(`
        SELECT id, customer_name, customer_phone, adults_count, children_count,
               reservation_date, reservation_time, status, deposit_status, deposit_amount
        FROM reservations
        WHERE id = ?
      `).get(table.current_reservation_id);
    }

    const activeDevice = await db.prepare(`
      SELECT id, device_label, ip_address, paired_at, last_seen_at
      FROM table_devices
      WHERE table_id = ? AND status = 'active'
      ORDER BY paired_at DESC
      LIMIT 1
    `).get(table.id) || null;

    const pendingWaiterCall = await db.prepare(`
      SELECT id, status, created_at
      FROM waiter_calls
      WHERE table_id = ? AND status = 'pending'
      ORDER BY created_at DESC
      LIMIT 1
    `).get(table.id) || null;

    const activeSession = await db.prepare(`
      SELECT id, occupied_at, status
      FROM table_sessions
      WHERE restaurant_id = ? AND table_id = ? AND status IN ('open','bill_requested')
      ORDER BY occupied_at DESC
      LIMIT 1
    `).get(restId, table.id) || null;

    let rawOrders = [];
    if (table.current_status !== 'available') {
      if (activeSession?.occupied_at) {
        rawOrders = await db.prepare(`
          SELECT o.id, o.origin, o.status, o.created_at
          FROM table_orders o
          WHERE (o.table_id = ? OR (o.reservation_id IS NOT NULL AND o.reservation_id = ?))
            AND o.status != 'cancelled'
            AND (datetime(o.created_at) >= datetime(?) OR o.status IN ('pending','preparing','ready'))
          ORDER BY o.created_at ASC
        `).all(table.id, table.current_reservation_id || '', activeSession.occupied_at);
      } else {
        rawOrders = await db.prepare(`
          SELECT o.id, o.origin, o.status, o.created_at
          FROM table_orders o
          WHERE (o.table_id = ? OR (o.reservation_id IS NOT NULL AND o.reservation_id = ?))
            AND o.status IN ('pending','preparing','ready')
          ORDER BY o.created_at ASC
        `).all(table.id, table.current_reservation_id || '');
      }
    }

    let subtotal = 0;
    const orders = await Promise.all(rawOrders.map(async ord => {
      const items = await db.prepare(`
        SELECT oi.id, p.name AS product_name, oi.quantity, oi.unit_price, oi.notes, oi.options_summary, oi.status
        FROM table_order_items oi
        JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = ?
      `).all(ord.id);
      for (const it of items) {
        subtotal += Number(it.quantity || 0) * Number(it.unit_price || 0);
      }
      return {
        ...ord,
        items: items.map(it => ({
          ...it,
          total_price: Number(it.quantity || 0) * Number(it.unit_price || 0)
        }))
      };
    }));

    const depositPaid = reservation?.deposit_status === 'paid'
      ? Math.max(0, Number(reservation.deposit_amount || 0))
      : 0;
    const netTotal = Math.max(0, subtotal - depositPaid);
    const currencyCode = table.currency_code || 'PYG';

    const availableTables = await db.prepare(`
      SELECT t.id, t.table_code, t.capacity_max, a.name AS area_name
      FROM restaurant_tables t
      LEFT JOIN dining_areas a ON a.id = t.area_id
      WHERE t.restaurant_id = ? AND t.id != ? AND t.active = 1 AND t.current_status = 'available'
      ORDER BY t.table_code
    `).all(restId, table.id);

    const [pulseSettingsSummary, cleaningMapSummary] = await Promise.all([
      getRestaurantPulseSettings(restId),
      listActiveCleaningByTable(db, restId)
    ]);
    const activeCleanSummary = cleaningMapSummary.get(table.id) || null;
    const cleaningBufferSummary = Number(pulseSettingsSummary?.cleaning_buffer_min ?? 15);

    return json(res, 200, {
      ok: true,
      table,
      restaurant: {
        id: restId,
        name: table.restaurant_name,
        currency_code: currencyCode
      },
      reservation: reservation || null,
      active_device: activeDevice,
      pending_waiter_call: pendingWaiterCall,
      active_cleaning: activeCleanSummary
        ? {
            ...activeCleanSummary,
            elapsed_min: computeElapsedMinutes(activeCleanSummary.started_at),
            buffer_min: cleaningBufferSummary
          }
        : null,
      cleaning_buffer_min: cleaningBufferSummary,
      orders,
      bill: {
        subtotal,
        deposit_paid: depositPaid,
        net_total: netTotal,
        currency_code: currencyCode
      },
      available_tables: availableTables || []
    });
  }

  const operationalTableTransferMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/tables\/([\w-]+)\/transfer$/);
  if (operationalTableTransferMatch && req.method === 'POST') {
    const restId = operationalTableTransferMatch[1];
    const sourceTableId = operationalTableTransferMatch[2];
    const d = await body(req);
    const targetTableId = String(d?.target_table_id || '').trim();
    if (!targetTableId) return json(res, 400, { error: 'Mesa de destino é obrigatória.' });

    const sourceTable = await db.prepare('SELECT * FROM restaurant_tables WHERE id=? AND restaurant_id=? AND active=1').get(sourceTableId, restId);
    if (!sourceTable) return json(res, 404, { error: 'Mesa de origem não encontrada.' });
    if (sourceTable.current_status === 'available') {
      return json(res, 400, { error: 'A mesa de origem está livre e não possui atendimento para transferir.' });
    }

    if (targetTableId === sourceTable.id) {
      return json(res, 400, { error: 'Selecione uma mesa de destino diferente da mesa atual.' });
    }
    const targetTable = await db.prepare('SELECT * FROM restaurant_tables WHERE id=? AND restaurant_id=? AND active=1').get(targetTableId, restId);
    if (!targetTable) return json(res, 404, { error: 'Mesa de destino não encontrada.' });
    if (targetTable.current_status !== 'available') {
      return json(res, 400, { error: `A mesa ${targetTable.table_code} não está livre no momento. Selecione uma mesa verde (livre).` });
    }

    const nextStatus = sourceTable.current_status;
    const resId = sourceTable.current_reservation_id || null;
    const shouldCleanSource = sourceTable.current_status === 'occupied' || sourceTable.current_status === 'bill_requested';
    const prevSourceSess = await db.prepare("SELECT id FROM table_sessions WHERE restaurant_id=? AND table_id=? AND status IN ('open','bill_requested') ORDER BY occupied_at DESC LIMIT 1").get(restId, sourceTable.id).catch(() => null);

    await db.prepare("UPDATE restaurant_tables SET current_status='available', current_reservation_id=NULL, draft_cart_json=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(sourceTable.id);
    await db.prepare("UPDATE restaurant_tables SET current_status=?, current_reservation_id=?, draft_cart_json=COALESCE(?, draft_cart_json), assigned_waiter_name=COALESCE(assigned_waiter_name, ?), updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(nextStatus, resId, sourceTable.draft_cart_json || null, sourceTable.assigned_waiter_name || null, targetTable.id);

    if (resId) {
      await db.prepare('DELETE FROM reservation_tables WHERE reservation_id=? AND table_id=?').run(resId, sourceTable.id);
      await db.prepare('INSERT OR IGNORE INTO reservation_tables (reservation_id, table_id) VALUES (?, ?)').run(resId, targetTable.id);
      await db.prepare('UPDATE table_orders SET table_id=? WHERE reservation_id=?').run(targetTable.id, resId);
    }
    await db.prepare("UPDATE table_orders SET table_id=? WHERE table_id=? AND status IN ('pending','preparing','ready')").run(targetTable.id, sourceTable.id);
    await db.prepare("UPDATE waiter_calls SET table_id=? WHERE table_id=? AND status='pending'").run(targetTable.id, sourceTable.id);
    try {
      await transferTableSession(db, { restaurantId: restId, fromTableId: sourceTable.id, toTableId: targetTable.id });
    } catch {}
    if (shouldCleanSource) {
      await startTableCleaning(db, {
        restaurantId: restId,
        tableId: sourceTable.id,
        previousSessionId: prevSourceSess?.id || null,
        triggerSource: 'table_switch',
        recordOperationalEvent
      }).catch(() => {});
    }

    return json(res, 200, {
      ok: true,
      message: `Mesa transferida de ${sourceTable.table_code} para ${targetTable.table_code}!`,
      from_table_id: sourceTable.id,
      to_table_id: targetTable.id,
      to_table_code: targetTable.table_code
    });
  }

  // 1. Estações KDS do restaurante
  const kdsStationsMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/stations$/);
  if (kdsStationsMatch && req.method === 'GET') {
    const restId = kdsStationsMatch[1];
    await seedDefaultKdsStations(restId);
    const stations = await db.prepare('SELECT * FROM kds_stations WHERE restaurant_id=? AND active=1 ORDER BY sort_order, name').all(restId);
    return json(res, 200, stations);
  }

  // 2. Tarefas e comandas ativas por estação (ou expo)
  const kdsTasksMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/station-tasks$/);
  if (kdsTasksMatch && req.method === 'GET') {
    const restId = kdsTasksMatch[1];
    await seedDefaultKdsStations(restId);

    const stationCode = u.searchParams.get('station_code') || '';
    const isExpoParam = u.searchParams.get('is_expo') === '1' || stationCode === 'expo';
    let targetStation = null;
    if (stationCode && !isExpoParam) {
      targetStation = await db.prepare('SELECT * FROM kds_stations WHERE restaurant_id=? AND code=?').get(restId, stationCode);
    }

    const activeOrders = await db.prepare(`
      SELECT o.id, o.origin, o.status, o.estimated_prep_time_min, o.kitchen_started_at, o.kitchen_ready_at, o.created_at,
             t.table_code, t.assigned_waiter_name, r.customer_name, r.status AS reservation_status,
             r.reservation_date, r.reservation_time
      FROM table_orders o
      LEFT JOIN restaurant_tables t ON t.id = o.table_id
      LEFT JOIN reservations r ON r.id = o.reservation_id
      WHERE o.restaurant_id = ? AND o.status IN ('pending', 'preparing', 'ready')
      ORDER BY o.created_at ASC
    `).all(restId);

    const nowMs = Date.now();
    const tickets = [];

    for (const ord of activeOrders) {
      const items = await db.prepare(`
        SELECT oi.id, oi.product_id, oi.quantity, oi.quantity_ready, oi.unit_price, oi.notes, oi.options_summary,
               oi.course, oi.course_status, oi.status, oi.allergies_text, p.name AS product_name,
               p.is_beverage, p.beverage_type
        FROM table_order_items oi
        JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = ?
      `).all(ord.id);

      let tasksQuery = `
        SELECT st.*, s.name AS station_name, s.code AS station_code, s.is_expo
        FROM kds_station_tasks st
        JOIN kds_stations s ON s.id = st.station_id
        WHERE st.order_id = ?
      `;
      const queryParams = [ord.id];

      if (targetStation && !isExpoParam) {
        tasksQuery += ' AND st.station_id = ?';
        queryParams.push(targetStation.id);
      }
      tasksQuery += ' ORDER BY st.created_at ASC';

      const tasks = await db.prepare(tasksQuery).all(...queryParams);

      if (targetStation && !isExpoParam && tasks.length === 0) {
        continue;
      }

      const activeNotices = await db.prepare(`
        SELECT id, task_id, notice_type, reason_label, status, created_at, resolved_by
        FROM kds_bar_notices
        WHERE order_id = ? AND status IN ('pending_waiter', 'customer_waiting')
        ORDER BY created_at DESC
      `).all(ord.id);
      const noticeByTaskId = new Map();
      for (const n of activeNotices) {
        if (!noticeByTaskId.has(n.task_id)) {
          noticeByTaskId.set(n.task_id, {
            id: n.id,
            notice_type: n.notice_type,
            reason_label: n.reason_label,
            status: n.status,
            created_at: n.created_at,
            resolved_by: n.resolved_by || null
          });
        }
      }
      for (const tk of tasks) {
        tk.bar_notice = noticeByTaskId.get(tk.id) || null;
      }

      const createdMs = new Date(ord.created_at.replace(' ', 'T') + 'Z').getTime();
      const elapsedSeconds = Math.max(0, Math.floor((nowMs - createdMs) / 1000));
      const targetSeconds = (ord.estimated_prep_time_min || 20) * 60;
      const ratio = elapsedSeconds / targetSeconds;
      let slaStatus = 'normal';
      if (ratio >= 1.0) slaStatus = 'critical';
      else if (ratio >= 0.7) slaStatus = 'warning';

      const otherTasks = await db.prepare(`
        SELECT DISTINCT s.name, s.code
        FROM kds_station_tasks st
        JOIN kds_stations s ON s.id = st.station_id
        WHERE st.order_id = ? AND st.status IN ('queued', 'preparing', 'waiting_release')
      `).all(ord.id);

      const allOrderTasks = (targetStation && !isExpoParam)
        ? await db.prepare('SELECT order_item_id, status, started_at, quantity, quantity_completed FROM kds_station_tasks WHERE order_id = ?').all(ord.id)
        : tasks;
      const effectiveOrderState = deriveEffectiveOrderKitchenState(ord, allOrderTasks);

      tickets.push({
        ...ord,
        status: effectiveOrderState.status,
        kitchen_started_at: effectiveOrderState.kitchen_started_at,
        elapsed_seconds: elapsedSeconds,
        target_seconds: targetSeconds,
        sla_status: slaStatus,
        items,
        tasks,
        other_stations: otherTasks
      });
    }

    return json(res, 200, {
      tickets,
      station: targetStation || { code: 'expo', name: 'Expedição / Passe (Expo)', is_expo: 1 }
    });
  }

  // 3. Bump de tarefa (conclusão parcial ou total por toque)
  const kdsBumpTaskMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/tasks\/([\w-]+)\/bump$/);
  if (kdsBumpTaskMatch && req.method === 'PATCH') {
    const restId = kdsBumpTaskMatch[1];
    const taskId = kdsBumpTaskMatch[2];
    const d = await body(req);

    const task = await db.prepare('SELECT * FROM kds_station_tasks WHERE id=? AND restaurant_id=?').get(taskId, restId);
    if (!task) return json(res, 404, { error: 'Tarefa não encontrada.' });

    let newStatus = task.status;
    let qtyCompleted = task.quantity_completed;
    const qtyBumped = Number(d.quantity_bumped || 0);
    const responsibleName = (d.responsible_name || 'Cozinha').trim();

    if (d.next_status === 'preparing') {
      newStatus = 'preparing';
      await db.prepare("UPDATE kds_station_tasks SET status='preparing', started_at=COALESCE(started_at, CURRENT_TIMESTAMP), ready_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(taskId);
      await db.prepare("UPDATE table_order_items SET status='preparing' WHERE id=?").run(task.order_item_id);
      await db.prepare("UPDATE table_orders SET status='preparing', kitchen_started_at=COALESCE(kitchen_started_at, CURRENT_TIMESTAMP), kitchen_ready_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('pending','ready')").run(task.order_id);
    } else {
      if (qtyBumped > 0) {
        qtyCompleted = Math.min(task.quantity, qtyCompleted + qtyBumped);
      } else {
        qtyCompleted = task.quantity;
      }

      if (qtyCompleted >= task.quantity) {
        newStatus = 'station_ready';
        await db.prepare("UPDATE kds_station_tasks SET quantity_completed=?, status='station_ready', started_at=COALESCE(started_at, CURRENT_TIMESTAMP), ready_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(qtyCompleted, taskId);
        await db.prepare("UPDATE kds_bar_notices SET status='resolved', resolved_at=COALESCE(resolved_at, CURRENT_TIMESTAMP) WHERE task_id=? AND status IN ('pending_waiter', 'customer_waiting')").run(taskId);
      } else {
        newStatus = 'preparing';
        await db.prepare("UPDATE kds_station_tasks SET quantity_completed=?, status='preparing', started_at=COALESCE(started_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP WHERE id=?").run(qtyCompleted, taskId);
      }

      await db.prepare("UPDATE table_orders SET status='preparing', kitchen_started_at=COALESCE(kitchen_started_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").run(task.order_id);

      await db.prepare("UPDATE table_order_items SET quantity_ready=? WHERE id=?").run(qtyCompleted, task.order_item_id);

      const siblingTasks = await db.prepare('SELECT status, quantity, quantity_completed FROM kds_station_tasks WHERE order_item_id=?').all(task.order_item_id);
      const allItemTasksReady = siblingTasks.every(t => t.status === 'station_ready');
      if (allItemTasksReady) {
        await db.prepare("UPDATE table_order_items SET status='station_ready' WHERE id=?").run(task.order_item_id);
        try {
          await calibrateOrderItemPrepTime(db, {
            restaurantId: restId,
            orderId: task.order_id,
            orderItemId: task.order_item_id
          });
        } catch (calErr) {
          console.warn('[KDS Prep Calibration item]', calErr.message);
        }
      }

      const orderItems = await db.prepare("SELECT status, course_status FROM table_order_items WHERE order_id=?").all(task.order_id);
      const firedItems = orderItems.filter(i => i.course_status === 'fired' && i.status !== 'cancelled');
      const allFiredReady = firedItems.length > 0 && firedItems.every(i => i.status === 'station_ready');
      if (allFiredReady) {
        await db.prepare("UPDATE table_orders SET status='ready', kitchen_ready_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('pending','preparing')").run(task.order_id);
        try {
          await calibrateOrderPrepTimes(db, {
            restaurantId: restId,
            orderId: task.order_id,
            onlyFired: true
          });
        } catch (calErr) {
          console.warn('[KDS Prep Calibration order]', calErr.message);
        }
      }
    }

    await db.prepare(`
      INSERT INTO kds_events (id, restaurant_id, order_id, order_item_id, task_id, event_type, previous_state, new_state, responsible_name, reason)
      VALUES (?, ?, ?, ?, ?, 'task_bumped', ?, ?, ?, ?)
    `).run(randomUUID(), restId, task.order_id, task.order_item_id, taskId, task.status, newStatus, responsibleName, `Bump de tarefa (${qtyCompleted}/${task.quantity})`);

    return json(res, 200, { ok: true, task_id: taskId, status: newStatus, quantity_completed: qtyCompleted });
  }

  // 4. Hold & Fire: disparar curso retido
  const kdsFireCourseMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/orders\/([\w-]+)\/fire-course$/);
  if (kdsFireCourseMatch && req.method === 'POST') {
    const restId = kdsFireCourseMatch[1];
    const orderId = kdsFireCourseMatch[2];
    const d = await body(req);
    const targetCourse = d.course || 'all';
    const responsibleName = (d.responsible_name || 'Passe / Salão').trim();

    let itemsToFire;
    if (targetCourse === 'all') {
      itemsToFire = await db.prepare("SELECT id FROM table_order_items WHERE order_id=? AND course_status='held'").all(orderId);
      await db.prepare("UPDATE table_order_items SET course_status='fired', status='queued' WHERE order_id=? AND course_status='held'").run(orderId);
    } else {
      itemsToFire = await db.prepare("SELECT id FROM table_order_items WHERE order_id=? AND course=? AND course_status='held'").all(orderId, targetCourse);
      await db.prepare("UPDATE table_order_items SET course_status='fired', status='queued' WHERE order_id=? AND course=? AND course_status='held'").run(orderId, targetCourse);
    }

    const itemIds = itemsToFire.map(i => i.id);
    for (const itemId of itemIds) {
      await db.prepare("UPDATE kds_station_tasks SET status='queued', updated_at=CURRENT_TIMESTAMP WHERE order_item_id=? AND status='waiting_release'").run(itemId);
    }

    await db.prepare("UPDATE table_orders SET status='preparing', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ready'").run(orderId);

    await db.prepare(`
      INSERT INTO kds_events (id, restaurant_id, order_id, event_type, responsible_name, reason)
      VALUES (?, ?, ?, 'course_fired', ?, ?)
    `).run(randomUUID(), restId, orderId, responsibleName, `Etapa ${targetCourse} liberada para preparo (Fire)`);

    return json(res, 200, { ok: true, fired_items_count: itemsToFire.length, course: targetCourse, message: `Etapa ${targetCourse} disparada para a cozinha!` });
  }

  // 5. Retrabalho de item/tarefa sem cobrança adicional
  const kdsReworkMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/tasks\/([\w-]+)\/rework$/);
  if (kdsReworkMatch && req.method === 'POST') {
    const restId = kdsReworkMatch[1];
    const taskId = kdsReworkMatch[2];
    const d = await body(req);
    const reason = (d.reason || 'Retrabalho solicitado').trim();
    const wasteOccurred = d.waste_occurred ? 1 : 0;
    const responsibleName = (d.responsible_name || 'Passe / Salão').trim();

    const task = await db.prepare('SELECT * FROM kds_station_tasks WHERE id=? AND restaurant_id=?').get(taskId, restId);
    if (!task) return json(res, 404, { error: 'Tarefa não encontrada.' });

    await db.prepare(`
      INSERT INTO kds_rework_logs (id, restaurant_id, order_item_id, station_id, reason, waste_occurred, responsible_name)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), restId, task.order_item_id, task.station_id, reason, wasteOccurred, responsibleName);

    await db.prepare(`
      UPDATE kds_station_tasks
      SET quantity_completed = 0, status = 'queued', rework_count = rework_count + 1, started_at = NULL, ready_at = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(taskId);

    await db.prepare("UPDATE table_order_items SET status='queued', quantity_ready=0 WHERE id=?").run(task.order_item_id);
    const activeTasks = await db.prepare("SELECT status FROM kds_station_tasks WHERE order_id=? AND status <> 'cancelled'").all(task.order_id);
    const anyStillPreparingOrReady = activeTasks.some(t => t.status === 'preparing' || t.status === 'station_ready');
    await db.prepare("UPDATE table_orders SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(anyStillPreparingOrReady ? 'preparing' : 'pending', task.order_id);

    await db.prepare(`
      INSERT INTO kds_events (id, restaurant_id, order_id, order_item_id, task_id, event_type, previous_state, new_state, responsible_name, reason, waste_occurred)
      VALUES (?, ?, ?, ?, ?, 'item_reworked', ?, 'queued', ?, ?, ?)
    `).run(randomUUID(), restId, task.order_id, task.order_item_id, taskId, task.status, responsibleName, reason, wasteOccurred);

    return json(res, 200, { ok: true, message: 'Retrabalho registrado com sucesso! Nova ordem enviada à estação.', rework_count: task.rework_count + 1 });
  }

  // Helper compartilhado para cancelar tarefa/item e recalcular status do pedido
  const cancelKdsTaskAndRecalcOrder = async (restId, task, { reason, wasteOccurred = 0, responsibleName = 'Gerência' }) => {
    await db.prepare("UPDATE kds_station_tasks SET status='cancelled', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(task.id);
    await db.prepare("UPDATE table_order_items SET status='cancelled', cancelled_at=CURRENT_TIMESTAMP, cancel_reason=? WHERE id=?").run(reason, task.order_item_id);

    const remainingTasks = await db.prepare("SELECT status FROM kds_station_tasks WHERE order_id=? AND status <> 'cancelled'").all(task.order_id);
    if (!remainingTasks.length) {
      await db.prepare("UPDATE table_orders SET status='cancelled', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(task.order_id);
    } else {
      const firedRemaining = remainingTasks.filter(t => t.status !== 'waiting_release');
      if (firedRemaining.length > 0 && firedRemaining.every(t => t.status === 'station_ready')) {
        await db.prepare("UPDATE table_orders SET status='ready', kitchen_ready_at=COALESCE(kitchen_ready_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP WHERE id=?").run(task.order_id);
      } else if (remainingTasks.some(t => t.status === 'preparing' || t.status === 'station_ready')) {
        await db.prepare("UPDATE table_orders SET status='preparing', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").run(task.order_id);
      } else {
        await db.prepare("UPDATE table_orders SET status='pending', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status <> 'cancelled'").run(task.order_id);
      }
    }

    try {
      await syncOrderFinancialSnapshot(db, task.order_id);
      await recordOperationalEvent(db, { event_type: 'order_item_cancelled', restaurant_id: restId, order_id: task.order_id, order_item_id: task.order_item_id, metadata: { reason, waste_occurred: wasteOccurred } });
    } catch {}

    await db.prepare(`
      INSERT INTO kds_events (id, restaurant_id, order_id, order_item_id, task_id, event_type, previous_state, new_state, responsible_name, reason, waste_occurred)
      VALUES (?, ?, ?, ?, ?, 'task_cancelled', ?, 'cancelled', ?, ?, ?)
    `).run(randomUUID(), restId, task.order_id, task.order_item_id, task.id, task.status, responsibleName, reason, wasteOccurred);
  };

  // 5b. Aviso do Bar para bebidas lata/garrafa não prontas -> notifica somente o Terminal do Garçom
  const BAR_NOTICE_LABELS = {
    chilling: 'Resfriando / Gelando',
    restocking: 'Reposição de estoque / adega',
    suggest_swap: 'Sem unidade gelada / sugerir troca'
  };

  const kdsBarNoticeMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/tasks\/([\w-]+)\/bar-notice$/);
  if (kdsBarNoticeMatch && req.method === 'POST') {
    const restId = kdsBarNoticeMatch[1];
    const taskId = kdsBarNoticeMatch[2];
    const d = await body(req).catch(() => ({}));
    const noticeType = String(d?.notice_type || '').trim();
    const reasonLabel = BAR_NOTICE_LABELS[noticeType];
    if (!reasonLabel) {
      return json(res, 400, { error: 'Tipo de aviso inválido. Use: chilling, restocking ou suggest_swap.' });
    }

    const task = await db.prepare('SELECT * FROM kds_station_tasks WHERE id=? AND restaurant_id=?').get(taskId, restId);
    if (!task) return json(res, 404, { error: 'Tarefa não encontrada.' });
    if (task.status === 'cancelled' || task.status === 'station_ready') {
      return json(res, 400, { error: 'Não é possível enviar aviso para um item já concluído ou cancelado.' });
    }

    const ord = await db.prepare('SELECT table_id, reservation_id FROM table_orders WHERE id=?').get(task.order_id);
    const createdBy = String(d?.responsible_name || 'Bar').trim();
    const existing = await db.prepare(`
      SELECT id FROM kds_bar_notices
      WHERE task_id=? AND status IN ('pending_waiter', 'customer_waiting')
      ORDER BY created_at DESC LIMIT 1
    `).get(taskId);

    let noticeId;
    if (existing?.id) {
      noticeId = existing.id;
      await db.prepare(`
        UPDATE kds_bar_notices
        SET notice_type=?, reason_label=?, status='pending_waiter', created_by=?, resolved_by=NULL, resolved_at=NULL, created_at=CURRENT_TIMESTAMP
        WHERE id=?
      `).run(noticeType, reasonLabel, createdBy, noticeId);
    } else {
      noticeId = randomUUID();
      await db.prepare(`
        INSERT INTO kds_bar_notices (
          id, restaurant_id, order_id, order_item_id, task_id, table_id,
          notice_type, reason_label, status, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_waiter', ?)
      `).run(noticeId, restId, task.order_id, task.order_item_id, taskId, ord?.table_id || null, noticeType, reasonLabel, createdBy);
    }

    await db.prepare(`
      INSERT INTO kds_events (id, restaurant_id, order_id, order_item_id, task_id, event_type, previous_state, new_state, responsible_name, reason)
      VALUES (?, ?, ?, ?, ?, 'bar_beverage_notice', ?, ?, ?, ?)
    `).run(randomUUID(), restId, task.order_id, task.order_item_id, taskId, task.status, task.status, createdBy, reasonLabel);

    try {
      await recordOperationalEvent(db, {
        event_type: 'bar_beverage_notice',
        restaurant_id: restId,
        table_id: ord?.table_id || null,
        reservation_id: ord?.reservation_id || null,
        order_id: task.order_id,
        order_item_id: task.order_item_id,
        metadata: { notice_type: noticeType, reason_label: reasonLabel }
      });
    } catch {}

    return json(res, 200, {
      ok: true,
      notice_id: noticeId,
      notice_type: noticeType,
      reason_label: reasonLabel,
      status: 'pending_waiter',
      message: 'Garçom notificado sobre a bebida!'
    });
  }

  // 5c. Garçom responde ao aviso do Bar (cliente aceitou aguardar ou desistiu sem cobrança)
  const resolveBarNoticeMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/operational\/bar-notices\/([\w-]+)\/resolve$/);
  if (resolveBarNoticeMatch && req.method === 'POST') {
    const restId = resolveBarNoticeMatch[1];
    const noticeId = resolveBarNoticeMatch[2];
    const d = await body(req).catch(() => ({}));
    const decision = String(d?.decision || '').trim();
    if (!['wait', 'cancel'].includes(decision)) {
      return json(res, 400, { error: 'Decisão inválida. Informe "wait" ou "cancel".' });
    }

    const notice = await db.prepare('SELECT * FROM kds_bar_notices WHERE id=? AND restaurant_id=?').get(noticeId, restId);
    if (!notice) return json(res, 404, { error: 'Aviso do Bar não encontrado.' });

    const waiterName = String(d?.waiter_name || 'Garçom no Salão').trim();
    if (decision === 'wait') {
      await db.prepare(`
        UPDATE kds_bar_notices
        SET status='customer_waiting', resolved_by=?, resolved_at=CURRENT_TIMESTAMP
        WHERE id=?
      `).run(waiterName, noticeId);
      await db.prepare(`
        INSERT INTO kds_events (id, restaurant_id, order_id, order_item_id, task_id, event_type, responsible_name, reason)
        VALUES (?, ?, ?, ?, ?, 'bar_notice_customer_waiting', ?, 'Cliente aceitou aguardar bebida')
      `).run(randomUUID(), restId, notice.order_id, notice.order_item_id, notice.task_id, waiterName);
      return json(res, 200, {
        ok: true,
        notice_id: noticeId,
        status: 'customer_waiting',
        message: 'Confirmado! O Bar foi avisado que o cliente aceitou aguardar.'
      });
    }

    await db.prepare(`
      UPDATE kds_bar_notices
      SET status='item_cancelled', resolved_by=?, resolved_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(waiterName, noticeId);

    const task = await db.prepare('SELECT * FROM kds_station_tasks WHERE id=?').get(notice.task_id);
    if (task && task.status !== 'cancelled') {
      await cancelKdsTaskAndRecalcOrder(restId, task, {
        reason: `Cliente desistiu após aviso do Bar: ${notice.reason_label}`,
        wasteOccurred: 0,
        responsibleName: waiterName
      });
    }
    return json(res, 200, {
      ok: true,
      notice_id: noticeId,
      status: 'item_cancelled',
      message: 'Bebida cancelada sem cobrança na conta da mesa!'
    });
  }

  // 6. Cancelamento de tarefa/item com motivo
  const kdsCancelTaskMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/tasks\/([\w-]+)\/cancel$/);
  if (kdsCancelTaskMatch && req.method === 'POST') {
    const restId = kdsCancelTaskMatch[1];
    const taskId = kdsCancelTaskMatch[2];
    const d = await body(req);
    const reason = (d.reason || 'Cancelado pela operação').trim();
    const wasteOccurred = d.waste_occurred ? 1 : 0;
    const responsibleName = (d.responsible_name || 'Gerência').trim();

    const task = await db.prepare('SELECT * FROM kds_station_tasks WHERE id=? AND restaurant_id=?').get(taskId, restId);
    if (!task) return json(res, 404, { error: 'Tarefa não encontrada.' });

    await cancelKdsTaskAndRecalcOrder(restId, task, { reason, wasteOccurred, responsibleName });
    return json(res, 200, { ok: true, message: 'Item cancelado com sucesso.' });
  }

  // 7. Recall / Desfazer conclusão acidental
  const kdsRecallMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/orders\/([\w-]+)\/recall$/);
  if (kdsRecallMatch && req.method === 'POST') {
    const restId = kdsRecallMatch[1];
    const orderId = kdsRecallMatch[2];
    const d = await body(req);
    const responsibleName = (d.responsible_name || 'Passe').trim();

    await db.prepare("UPDATE table_orders SET status='ready', updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?").run(orderId, restId);
    await db.prepare(`
      INSERT INTO kds_events (id, restaurant_id, order_id, event_type, responsible_name, reason)
      VALUES (?, ?, ?, 'order_recalled', ?, 'Pedido reaberto no passe / cozinha')
    `).run(randomUUID(), restId, orderId, responsibleName);

    return json(res, 200, { ok: true, message: 'Comanda recuperada com sucesso para a fila ativa!' });
  }

  // 8. Produção Agrupada (All-Day)
  const kdsAllDayMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/all-day$/);
  if (kdsAllDayMatch && req.method === 'GET') {
    const restId = kdsAllDayMatch[1];
    const stationCode = u.searchParams.get('station_code') || '';
    let targetStation = null;
    if (stationCode && stationCode !== 'expo') {
      targetStation = await db.prepare('SELECT id FROM kds_stations WHERE restaurant_id=? AND code=?').get(restId, stationCode);
    }

    let filterClause = "WHERE st.restaurant_id=? AND st.status IN ('queued', 'preparing')";
    const params = [restId];
    if (targetStation) {
      filterClause += " AND st.station_id=?";
      params.push(targetStation.id);
    }

    const aggregated = await db.prepare(`
      SELECT st.task_name, oi.options_summary, oi.course,
             SUM(st.quantity - st.quantity_completed) AS total_pending,
             SUM(CASE WHEN st.status = 'preparing' THEN (st.quantity - st.quantity_completed) ELSE 0 END) AS total_preparing,
             SUM(CASE WHEN st.status = 'queued' THEN (st.quantity - st.quantity_completed) ELSE 0 END) AS total_queued,
             COUNT(DISTINCT st.order_id) AS orders_count
      FROM kds_station_tasks st
      JOIN table_order_items oi ON oi.id = st.order_item_id
      ${filterClause}
      GROUP BY st.task_name, oi.options_summary, oi.course
      ORDER BY total_pending DESC, st.task_name ASC
    `).all(...params);

    return json(res, 200, aggregated);
  }

  // 9. Histórico recente de pedidos para o painel de Recall
  const kdsHistoryMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/history$/);
  if (kdsHistoryMatch && req.method === 'GET') {
    const restId = kdsHistoryMatch[1];
    const orders = await db.prepare(`
      SELECT o.id, o.origin, o.status, o.estimated_prep_time_min, o.kitchen_started_at, o.kitchen_ready_at, o.created_at, o.updated_at,
             t.table_code, t.assigned_waiter_name, r.customer_name
      FROM table_orders o
      LEFT JOIN restaurant_tables t ON t.id = o.table_id
      LEFT JOIN reservations r ON r.id = o.reservation_id
      WHERE o.restaurant_id = ? AND o.status IN ('delivered', 'ready', 'cancelled')
      ORDER BY o.updated_at DESC
      LIMIT 30
    `).all(restId);

    const populated = await Promise.all(orders.map(async ord => {
      const items = await db.prepare(`
        SELECT oi.id, oi.quantity, oi.quantity_ready, oi.status, oi.notes, oi.options_summary, p.name AS product_name
        FROM table_order_items oi
        JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = ?
      `).all(ord.id);
      return { ...ord, items };
    }));

    return json(res, 200, populated);
  }

  // 10. Métricas KDS
  const kdsMetricsMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/metrics$/);
  if (kdsMetricsMatch && req.method === 'GET') {
    const restId = kdsMetricsMatch[1];
    const completedOrders = await db.prepare(`
      SELECT id, estimated_prep_time_min, kitchen_started_at, kitchen_ready_at, created_at, updated_at
      FROM table_orders
      WHERE restaurant_id = ? AND status = 'delivered'
    `).all(restId);

    let totalOrders = completedOrders.length;
    let withinSlaCount = 0;
    let sumPrepSec = 0;

    completedOrders.forEach(o => {
      const startMs = new Date((o.kitchen_started_at || o.created_at).replace(' ', 'T') + 'Z').getTime();
      const readyMs = new Date((o.kitchen_ready_at || o.updated_at).replace(' ', 'T') + 'Z').getTime();
      const prepSec = Math.max(0, Math.floor((readyMs - startMs) / 1000));
      sumPrepSec += prepSec;
      const targetSec = (o.estimated_prep_time_min || 20) * 60;
      if (prepSec <= targetSec) withinSlaCount++;
    });

    const avgPrepMin = totalOrders ? Math.round(sumPrepSec / totalOrders / 60) : 0;
    const slaRate = totalOrders ? Math.round((withinSlaCount / totalOrders) * 100) : 100;

    const reworks = (await db.prepare('SELECT COUNT(*) AS total FROM kds_rework_logs WHERE restaurant_id=?').get(restId))?.total || 0;
    const cancelEvents = (await db.prepare("SELECT COUNT(*) AS total FROM kds_events WHERE restaurant_id=? AND event_type='task_cancelled'").get(restId))?.total || 0;

    return json(res, 200, {
      total_completed_orders: totalOrders,
      avg_prep_time_min: avgPrepMin,
      sla_success_rate_percent: slaRate,
      rework_count: reworks,
      cancellations_count: cancelEvents,
      sample_size: totalOrders
    });
  }

  // 11. Endpoint legado mantido para compatibilidade
  const kdsMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/orders$/);
  if (kdsMatch && req.method === 'GET') {
    const restId = kdsMatch[1];
    const orders = await db.prepare(`
      SELECT o.id, o.origin, o.status, o.estimated_prep_time_min, o.kitchen_started_at, o.kitchen_ready_at, o.created_at,
             t.table_code, t.assigned_waiter_name, r.customer_name, r.status AS reservation_status,
             r.reservation_date, r.reservation_time
      FROM table_orders o
      LEFT JOIN restaurant_tables t ON t.id=o.table_id
      LEFT JOIN reservations r ON r.id=o.reservation_id
      WHERE o.restaurant_id=? AND o.status IN ('pending','preparing','ready')
      ORDER BY o.created_at ASC
    `).all(restId);

    const populated = await Promise.all(orders.map(async ord => {
      const items = await db.prepare(`
        SELECT oi.id, oi.quantity, oi.unit_price, oi.notes, oi.options_summary, oi.course, oi.course_status, oi.status, oi.allergies_text, p.name AS product_name
        FROM table_order_items oi
        JOIN products p ON p.id=oi.product_id
        WHERE oi.order_id=?
      `).all(ord.id);
      return { ...ord, items };
    }));

    return json(res, 200, populated);
  }

  const kdsStatusMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/kds\/orders\/([\w-]+)\/status$/);
  if (kdsStatusMatch && req.method === 'PATCH') {
    const restId = kdsStatusMatch[1];
    const orderId = kdsStatusMatch[2];
    const d = await body(req);
    const newStatus = d.status;
    if (!['pending', 'preparing', 'ready', 'delivered', 'cancelled'].includes(newStatus)) {
      return json(res, 400, { error: 'Status de pedido inválido.' });
    }
    const extraSet = newStatus === 'ready'
      ? ', kitchen_ready_at=CURRENT_TIMESTAMP, kitchen_started_at=COALESCE(kitchen_started_at, CURRENT_TIMESTAMP)'
      : (newStatus === 'preparing'
        ? ', kitchen_started_at=COALESCE(kitchen_started_at, CURRENT_TIMESTAMP), kitchen_ready_at=NULL'
        : (newStatus === 'delivered'
          ? ', delivered_at=COALESCE(delivered_at, CURRENT_TIMESTAMP), delivered_by=COALESCE(?, delivered_by)'
          : ''));
    if (newStatus === 'delivered') {
      const deliveredBy = (d.delivered_by || d.responsible_name || '').trim() || null;
      await db.prepare(`UPDATE table_orders SET status=?, updated_at=CURRENT_TIMESTAMP ${extraSet} WHERE id=? AND restaurant_id=?`).run(newStatus, deliveredBy, orderId, restId);
      await db.prepare(`
        INSERT INTO kds_events (id, restaurant_id, order_id, event_type, new_state, responsible_name, reason)
        VALUES (?, ?, ?, 'order_delivered_to_table', 'delivered', ?, 'Pedido entregue na mesa')
      `).run(randomUUID(), restId, orderId, deliveredBy || 'Garçom');
    } else {
      await db.prepare(`UPDATE table_orders SET status=?, updated_at=CURRENT_TIMESTAMP ${extraSet} WHERE id=? AND restaurant_id=?`).run(newStatus, orderId, restId);
    }

    if (newStatus === 'preparing') {
      await db.prepare("UPDATE kds_station_tasks SET status='preparing', started_at=COALESCE(started_at, CURRENT_TIMESTAMP), ready_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND restaurant_id=? AND status='queued'").run(orderId, restId);
      await db.prepare("UPDATE table_order_items SET status='preparing' WHERE order_id=? AND status='queued'").run(orderId);
    } else if (newStatus === 'ready' || newStatus === 'delivered') {
      await db.prepare("UPDATE kds_station_tasks SET status='station_ready', quantity_completed=quantity, started_at=COALESCE(started_at, CURRENT_TIMESTAMP), ready_at=COALESCE(ready_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND restaurant_id=? AND status IN ('queued','preparing')").run(orderId, restId);
      await db.prepare("UPDATE table_order_items SET status='station_ready', quantity_ready=quantity WHERE order_id=? AND status IN ('queued','preparing')").run(orderId);
      await db.prepare("UPDATE kds_bar_notices SET status='resolved', resolved_at=COALESCE(resolved_at, CURRENT_TIMESTAMP) WHERE order_id=? AND status IN ('pending_waiter','customer_waiting')").run(orderId);
    }

    if (newStatus === 'ready') {
      try {
        await calibrateOrderPrepTimes(db, { restaurantId: restId, orderId });
      } catch (calErr) {
        console.warn('[KDS Prep Calibration status]', calErr.message);
      }
    }
    return json(res, 200, { ok: true, status: newStatus });
  }

  const inclusionsMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/inclusions$/);
  if (inclusionsMatch && req.method === 'GET') {
    const restId = inclusionsMatch[1];
    const items = await db.prepare('SELECT * FROM inclusion_items WHERE restaurant_id=? ORDER BY sort_order, name').all(restId);
    return json(res, 200, items);
  }
  if (inclusionsMatch && req.method === 'POST') {
    const restId = inclusionsMatch[1];
    const d = await body(req);
    if (!d.name || !d.name.trim()) return json(res, 400, { error: 'O nome do adicional é obrigatório.' });
    const id = d.id || randomUUID();
    await db.prepare(`
      INSERT INTO inclusion_items (id, restaurant_id, name, price_pyg, applies_to, active, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, price_pyg=excluded.price_pyg, applies_to=excluded.applies_to, active=excluded.active, sort_order=excluded.sort_order
    `).run(id, restId, d.name.trim(), Number(d.price_pyg || 0), d.applies_to || 'both', d.active === false ? 0 : 1, Number(d.sort_order || 0));
    return json(res, 200, { ok: true, id, message: 'Adicional salvo com sucesso.' });
  }

  const inclusionDeleteMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/inclusions\/([\w-]+)$/);
  if (inclusionDeleteMatch && req.method === 'DELETE') {
    const restId = inclusionDeleteMatch[1];
    const incId = inclusionDeleteMatch[2];
    await db.prepare('DELETE FROM inclusion_items WHERE id=? AND restaurant_id=?').run(incId, restId);
    return json(res, 200, { ok: true, message: 'Adicional removido.' });
  }

  const categoryOrderMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/categories\/order$/);
  if (categoryOrderMatch && req.method === 'PATCH') {
    const restaurantId = categoryOrderMatch[1];
    if (!await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restaurantId)) {
      return json(res, 404, { error: 'Restaurante não encontrado.' });
    }
    const data = await body(req);
    let entries = [];
    if (Array.isArray(data?.categories)) {
      entries = data.categories
        .map((item, idx) => ({
          id: String(item?.id || '').trim(),
          sort_order: Number.isFinite(Number(item?.sort_order)) ? Number(item.sort_order) : idx + 1
        }))
        .filter(item => item.id);
    } else if (Array.isArray(data?.categoryIds)) {
      entries = data.categoryIds
        .map((id, idx) => ({ id: String(id || '').trim(), sort_order: idx + 1 }))
        .filter(item => item.id);
    }
    if (!entries.length) {
      return json(res, 400, { error: 'Informe ao menos uma categoria para reordenar.' });
    }
    await db.transaction(async () => {
      for (const entry of entries) {
        await db.prepare(
          'UPDATE product_categories SET sort_order=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?'
        ).run(entry.sort_order, entry.id, restaurantId);
      }
    });
    const categories = await db.prepare(
      'SELECT * FROM product_categories WHERE restaurant_id=? ORDER BY sort_order, name'
    ).all(restaurantId);
    return json(res, 200, { ok: true, categories });
  }

  const catalogImportMatch=u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/pizza-catalog$/);
  if (catalogImportMatch && req.method==='POST') { await importPizzaCatalogForRestaurant(catalogImportMatch[1]); return json(res,200,await profile(catalogImportMatch[1])); }
  const match=u.pathname.match(/^\/api\/restaurants\/([\w-]+)$/);
  if (match && req.method==='GET') { const p=await profile(match[1]); return p ? json(res,200,p) : json(res,404,{error:'Restaurante não encontrado.'}); }
  if (match && req.method==='PUT') return json(res,200,await upsertAll(await body(req),match[1]));
  if (match && req.method==='DELETE') { await db.prepare('DELETE FROM restaurants WHERE id=?').run(match[1]); res.writeHead(204); res.end(); return; }
  if (u.pathname === '/home.html') {
    res.writeHead(302, { Location: '/principal.html', 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  const file = u.pathname === '/'
    ? 'public/principal.html'
    : ((u.pathname === '/central-telas' || u.pathname === '/central-telas/')
      ? 'public/central-telas.html'
      : join('public', u.pathname));
  const safe=join(root,file); if (!safe.startsWith(join(root,'public'))) return json(res,403,{error:'Acesso negado.'});
  const headers = {'Content-Type':mime[extname(safe)]||'application/octet-stream','Cache-Control':'no-store'};
  if (u.pathname === '/sw.js') {
    headers['Service-Worker-Allowed'] = '/';
    headers['Cache-Control'] = 'no-cache';
  } else if (u.pathname.startsWith('/models/') || u.pathname.startsWith('/vendor/')) {
    headers['Cache-Control'] = 'public, max-age=604800';
  }
  res.writeHead(200, headers); res.end(await readFile(safe));
} catch (error) { if (!res.headersSent) json(res,400,{error:error.message || 'Não foi possível concluir a operação.'}); else res.end(); } }

async function initDatabase() {
  db = await createDatabase();
  await db.exec('PRAGMA foreign_keys = ON;');

  let existingSchemaVersion = null;
  try {
    const meta = await db.prepare("SELECT value FROM app_schema_meta WHERE key='schema_version'").get();
    existingSchemaVersion = typeof meta?.value === 'string' ? meta.value : null;
  } catch {
    // Tabela app_schema_meta ainda não existe; prossegue com inicialização completa.
  }

  if (existingSchemaVersion === CURRENT_SCHEMA_VERSION) {
    return;
  }

  // Fast-path de migração incremental para evitar timeout no Turso (cold start)
  if (existingSchemaVersion && existingSchemaVersion >= '2026-12-26-v1') {
    if (existingSchemaVersion < '2026-12-26-v2') {
      await initCustomerSchema(db);
    }
    if (existingSchemaVersion < '2026-12-27-v1') {
      await ensureRatingsSchema(db);
      await ensureActivityPointsSchema(db);
    }
    if (existingSchemaVersion < '2026-12-27-v3') {
      await ensureReservationTransferSchema(db);
      await ensurePartialPaymentsSchema(db);
    }
    if (existingSchemaVersion < '2026-12-28-v1') {
      await ensureAgentControlSchema(db);
    }
    if (existingSchemaVersion < '2026-12-31-v1') {
      await ensureHotPathIndexes(db);
    }
    if (existingSchemaVersion < '2026-12-31-v2') {
      await ensureTableCleaningSchema(db);
    }
    await db.prepare(`
      INSERT INTO app_schema_meta (key, value, updated_at)
      VALUES ('schema_version', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP
    `).run(CURRENT_SCHEMA_VERSION);
    return;
  }

  pragmaColsCache = new Map();
  try {

  await db.exec(`
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, legal_name TEXT,
  phone TEXT, social_url TEXT, address TEXT, city TEXT, neighborhood TEXT,
  lat REAL, lng REAL, price_range INTEGER CHECK(price_range BETWEEN 1 AND 4),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','paused')),
  timezone TEXT NOT NULL DEFAULT 'America/Asuncion', currency_code TEXT NOT NULL DEFAULT 'PYG',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS cuisines (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, slug TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS restaurant_cuisines (restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, cuisine_id TEXT NOT NULL REFERENCES cuisines(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(restaurant_id,cuisine_id));
CREATE TABLE IF NOT EXISTS restaurant_hours (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, weekday INTEGER NOT NULL CHECK(weekday BETWEEN 1 AND 7), opens_at TEXT, closes_at TEXT, is_closed INTEGER NOT NULL DEFAULT 0 CHECK(is_closed IN (0,1)), notes TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, CHECK(is_closed=1 OR (opens_at IS NOT NULL AND closes_at IS NOT NULL)), UNIQUE(restaurant_id,weekday,opens_at));
CREATE TABLE IF NOT EXISTS dining_areas (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('indoor','outdoor','terrace')), climate_controlled INTEGER NOT NULL DEFAULT 0, heated INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(restaurant_id,name), UNIQUE(id,restaurant_id));
CREATE TABLE IF NOT EXISTS restaurant_tables (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, area_id TEXT NOT NULL, table_code TEXT NOT NULL, table_type_id TEXT, capacity_min INTEGER NOT NULL DEFAULT 1 CHECK(capacity_min >= 1), capacity_max INTEGER NOT NULL CHECK(capacity_max BETWEEN capacity_min AND 30), accessible INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, layout_x REAL, layout_y REAL, notes TEXT, climate_controlled INTEGER NOT NULL DEFAULT 0, heated INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(restaurant_id,table_code), FOREIGN KEY(area_id,restaurant_id) REFERENCES dining_areas(id,restaurant_id));
CREATE TABLE IF NOT EXISTS table_types (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, shape TEXT NOT NULL CHECK(shape IN ('round','square','custom')), height TEXT NOT NULL CHECK(height IN ('standard','high','custom')), seat_count INTEGER NOT NULL CHECK(seat_count > 0), baby_seat_count INTEGER NOT NULL DEFAULT 0 CHECK(baby_seat_count >= 0), icon_key TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS product_categories (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(restaurant_id,name), UNIQUE(id,restaurant_id));
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, category_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT, price REAL NOT NULL CHECK(price >= 0), currency_code TEXT NOT NULL DEFAULT 'PYG', preparation_time_target_min INTEGER CHECK(preparation_time_target_min BETWEEN 0 AND 240), availability_status TEXT NOT NULL DEFAULT 'available' CHECK(availability_status IN ('available','unavailable')), active INTEGER NOT NULL DEFAULT 1, sales_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(restaurant_id,name), UNIQUE(id,restaurant_id), FOREIGN KEY(category_id,restaurant_id) REFERENCES product_categories(id,restaurant_id));
CREATE TABLE IF NOT EXISTS product_images (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, product_id TEXT NOT NULL, image_url TEXT NOT NULL, image_type TEXT NOT NULL DEFAULT 'official' CHECK(image_type IN ('official','customer')), moderation_status TEXT NOT NULL DEFAULT 'pending' CHECK(moderation_status IN ('pending','approved','rejected')), sort_order INTEGER NOT NULL DEFAULT 0, is_primary INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(product_id,restaurant_id) REFERENCES products(id,restaurant_id));
CREATE TABLE IF NOT EXISTS restaurant_media (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, media_url TEXT NOT NULL, media_type TEXT NOT NULL DEFAULT 'image' CHECK(media_type IN ('image','video')), sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS ingredient_categories (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS restaurant_ingredient_categories (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, source_category_id TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(restaurant_id,name));
CREATE TABLE IF NOT EXISTS ingredient_catalog (
  code TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES ingredient_categories(id), name TEXT NOT NULL,
  specification TEXT, purchase_unit TEXT, reference_price_brl REAL, content_quantity REAL,
  content_unit TEXT, price_editable INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active',
  price_type TEXT, reference_market TEXT, reference_date TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS ingredients (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, name TEXT NOT NULL, unit TEXT NOT NULL CHECK(unit IN ('g','kg','ml','l','un','dz')), active INTEGER NOT NULL DEFAULT 1, notes TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(restaurant_id,name), UNIQUE(id,restaurant_id));
CREATE TABLE IF NOT EXISTS recipe_items (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, product_id TEXT NOT NULL, ingredient_id TEXT NOT NULL, option_group TEXT CHECK(option_group IN ('base','dough','crust','filling','side','beverage','other')), quantity REAL NOT NULL CHECK(quantity >= 0), kind TEXT NOT NULL DEFAULT 'fixed' CHECK(kind IN ('fixed','option','extra')), extra_price REAL NOT NULL DEFAULT 0 CHECK(extra_price >= 0), notes TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(product_id,restaurant_id) REFERENCES products(id,restaurant_id), FOREIGN KEY(ingredient_id,restaurant_id) REFERENCES ingredients(id,restaurant_id));
CREATE TABLE IF NOT EXISTS pizza_catalog_entries (id TEXT PRIMARY KEY, source_key TEXT NOT NULL UNIQUE, category TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, ingredients_text TEXT, format TEXT, entry_kind TEXT NOT NULL CHECK(entry_kind IN ('product','option')), sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS restaurant_catalog_imports (restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, catalog_code TEXT NOT NULL, imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(restaurant_id,catalog_code));
CREATE TABLE IF NOT EXISTS product_option_groups (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE, category_id TEXT NOT NULL, name TEXT NOT NULL, required INTEGER NOT NULL DEFAULT 0 CHECK(required IN (0,1)), sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(restaurant_id,category_id,name), FOREIGN KEY(category_id,restaurant_id) REFERENCES product_categories(id,restaurant_id));
CREATE TABLE IF NOT EXISTS product_option_values (id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES product_option_groups(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT, price_delta_pyg REAL NOT NULL DEFAULT 0 CHECK(price_delta_pyg >= 0), sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(group_id,name));
CREATE TABLE IF NOT EXISTS restaurant_partners (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  partner_type TEXT NOT NULL CHECK(partner_type IN ('supplier','delivery','driver')),
  name TEXT NOT NULL,
  trade_name TEXT,
  document_id TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  city TEXT,
  vehicle_type TEXT,
  vehicle_plate TEXT,
  categories_text TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS restaurant_amenities (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  amenity_key TEXT NOT NULL CHECK(amenity_key IN ('kids_area','pet_friendly','valet_parking','parking_lot')),
  name TEXT NOT NULL,
  icon_key TEXT NOT NULL,
  description TEXT,
  is_free INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(restaurant_id, amenity_key)
);
CREATE TABLE IF NOT EXISTS special_resources (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  resource_key TEXT NOT NULL CHECK(resource_key IN ('high_chair','stroller_space','wheelchair_access')),
  name TEXT NOT NULL,
  total_quantity INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(restaurant_id, resource_key)
);
CREATE TABLE IF NOT EXISTS reservations (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  customer_email TEXT,
  adults_count INTEGER NOT NULL DEFAULT 1,
  children_count INTEGER NOT NULL DEFAULT 0,
  babies_count INTEGER NOT NULL DEFAULT 0,
  capacity_max_expected INTEGER NOT NULL DEFAULT 1,
  reservation_date TEXT NOT NULL,
  reservation_time TEXT NOT NULL,
  expected_duration_min INTEGER NOT NULL DEFAULT 90,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('pending','confirmed','on_the_way','checked_in','completed','cancelled','no_show')),
  grouping_requested INTEGER NOT NULL DEFAULT 0,
  grouping_target_table_code TEXT,
  deposit_status TEXT NOT NULL DEFAULT 'none' CHECK(deposit_status IN ('none','pending','paid','refunded')),
  deposit_amount REAL NOT NULL DEFAULT 0,
  special_notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS reservation_tables (
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  PRIMARY KEY(reservation_id, table_id)
);
CREATE TABLE IF NOT EXISTS reservation_resources (
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  resource_id TEXT NOT NULL REFERENCES special_resources(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(reservation_id, resource_id)
);
CREATE TABLE IF NOT EXISTS reservation_deposit_payments (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'pix_qr',
  amount REAL NOT NULL,
  currency_code TEXT NOT NULL DEFAULT 'PYG',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','expired')),
  share_token TEXT NOT NULL UNIQUE,
  qr_payload TEXT,
  payer_name TEXT,
  expires_at TEXT NOT NULL,
  paid_at TEXT,
  approved_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_deposit_payments_res ON reservation_deposit_payments(reservation_id);
CREATE TABLE IF NOT EXISTS reservation_guests (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  guest_name TEXT NOT NULL,
  pre_authorized INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS reservation_checkin_requests (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  guest_name TEXT NOT NULL,
  approval_token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','denied','expired')),
  notification_channel TEXT NOT NULL DEFAULT 'fallback_link',
  resolved_by TEXT,
  expires_at TEXT NOT NULL,
  resolved_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_checkin_req_token ON reservation_checkin_requests(approval_token);
CREATE INDEX IF NOT EXISTS idx_res_guests_res ON reservation_guests(reservation_id);
CREATE TABLE IF NOT EXISTS table_orders (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT REFERENCES restaurant_tables(id),
  reservation_id TEXT REFERENCES reservations(id),
  origin TEXT NOT NULL DEFAULT 'tablet' CHECK(origin IN ('tablet','app','advance','waiter')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','preparing','ready','delivered','cancelled')),
  estimated_prep_time_min INTEGER NOT NULL DEFAULT 20,
  kitchen_started_at TEXT,
  kitchen_ready_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS table_order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES table_orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_price REAL NOT NULL DEFAULT 0,
  notes TEXT,
  options_summary TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS table_payments (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
  total_amount REAL NOT NULL,
  payers_count INTEGER NOT NULL DEFAULT 1,
  split_type TEXT NOT NULL DEFAULT 'equal',
  payments_data TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS waiter_calls (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'attended', 'cancelled')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  attended_at TEXT
);
CREATE TABLE IF NOT EXISTS inclusion_items (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price_pyg REAL NOT NULL DEFAULT 0 CHECK(price_pyg >= 0),
  applies_to TEXT NOT NULL DEFAULT 'both' CHECK(applies_to IN ('drinks', 'food', 'both')),
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(restaurant_id, name)
);
CREATE TABLE IF NOT EXISTS product_inclusions (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  inclusion_id TEXT NOT NULL REFERENCES inclusion_items(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (product_id, inclusion_id)
);
CREATE INDEX IF NOT EXISTS idx_inclusions_restaurant ON inclusion_items(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_waiter_calls_status ON waiter_calls(restaurant_id, status);
CREATE INDEX IF NOT EXISTS idx_table_payments_table ON table_payments(table_id, created_at);
CREATE INDEX IF NOT EXISTS idx_hours_restaurant ON restaurant_hours(restaurant_id, weekday);
CREATE INDEX IF NOT EXISTS idx_tables_restaurant ON restaurant_tables(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_products_restaurant ON products(restaurant_id, category_id);
CREATE INDEX IF NOT EXISTS idx_catalog_category ON ingredient_catalog(category_id, name);
CREATE INDEX IF NOT EXISTS idx_pizza_catalog_kind ON pizza_catalog_entries(entry_kind, category, sort_order);
CREATE INDEX IF NOT EXISTS idx_product_option_groups_restaurant ON product_option_groups(restaurant_id, category_id);
CREATE INDEX IF NOT EXISTS idx_restaurant_partners ON restaurant_partners(restaurant_id, partner_type, status);
CREATE INDEX IF NOT EXISTS idx_reservations_restaurant_date ON reservations(restaurant_id, reservation_date);
CREATE INDEX IF NOT EXISTS idx_table_orders_restaurant_status ON table_orders(restaurant_id, status);
CREATE TABLE IF NOT EXISTS kds_stations (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  is_expo INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(restaurant_id, code)
);
CREATE TABLE IF NOT EXISTS kds_routing_rules (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  station_id TEXT NOT NULL REFERENCES kds_stations(id) ON DELETE CASCADE,
  product_id TEXT REFERENCES products(id) ON DELETE CASCADE,
  category_id TEXT REFERENCES product_categories(id) ON DELETE CASCADE,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS kds_station_tasks (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES table_orders(id) ON DELETE CASCADE,
  order_item_id TEXT NOT NULL REFERENCES table_order_items(id) ON DELETE CASCADE,
  station_id TEXT NOT NULL REFERENCES kds_stations(id) ON DELETE CASCADE,
  task_name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  quantity_completed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('waiting_release', 'queued', 'preparing', 'station_ready', 'cancelled')),
  started_at TEXT,
  ready_at TEXT,
  rework_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS kds_events (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  order_item_id TEXT,
  task_id TEXT,
  event_type TEXT NOT NULL,
  previous_state TEXT,
  new_state TEXT,
  responsible_name TEXT,
  reason TEXT,
  waste_occurred INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS kds_rework_logs (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  order_item_id TEXT NOT NULL,
  station_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  waste_occurred INTEGER NOT NULL DEFAULT 0,
  responsible_name TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS kds_bar_notices (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES table_orders(id) ON DELETE CASCADE,
  order_item_id TEXT NOT NULL REFERENCES table_order_items(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES kds_station_tasks(id) ON DELETE CASCADE,
  table_id TEXT REFERENCES restaurant_tables(id) ON DELETE SET NULL,
  notice_type TEXT NOT NULL CHECK(notice_type IN ('chilling', 'restocking', 'suggest_swap')),
  reason_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_waiter' CHECK(status IN ('pending_waiter', 'customer_waiting', 'item_cancelled', 'resolved')),
  created_by TEXT,
  resolved_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_kds_stations_rest ON kds_stations(restaurant_id, active);
CREATE INDEX IF NOT EXISTS idx_kds_tasks_station_status ON kds_station_tasks(station_id, status);
CREATE INDEX IF NOT EXISTS idx_kds_tasks_order ON kds_station_tasks(order_id);
CREATE INDEX IF NOT EXISTS idx_kds_events_order ON kds_events(order_id, created_at);
CREATE INDEX IF NOT EXISTS idx_kds_bar_notices_rest_status ON kds_bar_notices(restaurant_id, status);
CREATE INDEX IF NOT EXISTS idx_kds_bar_notices_task ON kds_bar_notices(task_id);
`);

  await allowTerraceDiningAreas();

  await addProductColumn('allows_inclusions', 'INTEGER NOT NULL DEFAULT 0');
await addProductColumn('is_beverage', 'INTEGER NOT NULL DEFAULT 0');
await addProductColumn('beverage_type', 'TEXT');
await addProductColumn('target_station_code', 'TEXT');
await addProductColumn('course_default', 'TEXT');
await addProductColumn('prep_time_calibrated_min', 'REAL');
await addProductColumn('prep_time_initial_min', 'REAL');
await addProductColumn('prep_time_samples_count', 'INTEGER NOT NULL DEFAULT 0');
await addProductColumn('prep_time_last_calibrated_at', 'TEXT');
await addProductCategoryColumn('target_station_code', 'TEXT');
await addTableOrderItemColumn('course', "TEXT NOT NULL DEFAULT 'main'");
await addTableOrderItemColumn('course_status', "TEXT NOT NULL DEFAULT 'fired'");
await addTableOrderItemColumn('status', "TEXT NOT NULL DEFAULT 'queued'");
await addTableOrderItemColumn('quantity_ready', 'INTEGER NOT NULL DEFAULT 0');
await addTableOrderItemColumn('allergies_text', 'TEXT');
await addTableOrderItemColumn('prep_calibrated_at', 'TEXT');
await addRestaurantTableColumn('climate_controlled', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantTableColumn('heated', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantColumn('layout_image_url', 'TEXT');
await addRestaurantColumn('country_code', 'TEXT');
await addRestaurantColumn('country', 'TEXT');
await addRestaurantColumn('administrative_area', 'TEXT');
await addRestaurantColumn('district', 'TEXT');
await addRestaurantColumn('street', 'TEXT');
await addRestaurantColumn('street_number', 'TEXT');
await addRestaurantColumn('address_complement', 'TEXT');
await addRestaurantColumn('address_reference', 'TEXT');
await addRestaurantColumn('postal_code', 'TEXT');
await addRestaurantColumn('formatted_address', 'TEXT');
await addRestaurantColumn('location_source', 'TEXT');
await addRestaurantColumn('location_provider', 'TEXT');
await addRestaurantColumn('geocoding_status', 'TEXT');
await addRestaurantColumn('geocoding_confidence', 'REAL');
await addRestaurantColumn('location_confirmed', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantColumn('location_confirmed_at', 'TEXT');
await addRestaurantColumn('location_confirmed_by', 'TEXT');
await addRestaurantColumn('location_updated_at', 'TEXT');
await addRestaurantColumn('dedicated_waiter_enabled', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantColumn('dedicated_waiter_price', 'REAL NOT NULL DEFAULT 0');
await addRestaurantColumn('dedicated_waiter_max_concurrent', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantColumn('accepts_corporate_events', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantColumn('accepts_birthday_events', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantColumn('accepts_group_events', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantColumn('has_private_event_space', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantColumn('events_max_capacity', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantColumn('events_fixed_menu_available', 'INTEGER NOT NULL DEFAULT 0');
await addRestaurantColumn('events_notes', 'TEXT');
await addReservationColumn('dedicated_waiter_requested', 'INTEGER NOT NULL DEFAULT 0');
await addReservationColumn('dedicated_waiter_price', 'REAL NOT NULL DEFAULT 0');
await db.exec(`
CREATE TABLE IF NOT EXISTS geocoding_cache (
  cache_key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS geolocation_rate_limits (
  client_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_restaurants_status_coords ON restaurants(status, lat, lng);
`);
await addRestaurantTableColumn('table_type_id', 'TEXT');
await addRestaurantTableColumn('allows_grouping', 'INTEGER NOT NULL DEFAULT 1');
await addRestaurantTableColumn('current_status', "TEXT NOT NULL DEFAULT 'available'");
await addRestaurantTableColumn('current_reservation_id', 'TEXT');
await addRestaurantTableColumn('qr_code_token', 'TEXT');
await addRestaurantTableColumn('assigned_waiter_name', 'TEXT');

  await addPartnerColumn('freight_cost', 'REAL NOT NULL DEFAULT 0');
await addPartnerColumn('min_order_value', 'REAL NOT NULL DEFAULT 0');
await addPartnerColumn('free_shipping_min', 'REAL');
await addPartnerColumn('lead_time_days', 'INTEGER NOT NULL DEFAULT 1');
await addPartnerColumn('delivery_days', "TEXT DEFAULT '[1,2,3,4,5,6]'");

  await db.exec(`
CREATE TABLE IF NOT EXISTS supplier_products (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  partner_id TEXT NOT NULL REFERENCES restaurant_partners(id) ON DELETE CASCADE,
  ingredient_code TEXT,
  name TEXT NOT NULL,
  brand TEXT,
  unit TEXT NOT NULL CHECK(unit IN ('kg','g','l','ml','un','dz','cx','pct')),
  price REAL NOT NULL CHECK(price >= 0),
  currency_code TEXT NOT NULL DEFAULT 'PYG',
  min_quantity REAL NOT NULL DEFAULT 1,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  partner_id TEXT NOT NULL REFERENCES restaurant_partners(id),
  order_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sugestao' CHECK(status IN ('sugestao','aprovado','notificado','entregue','conferido','cancelado')),
  origin TEXT NOT NULL DEFAULT 'manual' CHECK(origin IN ('manual','estoque_minimo','preditiva_reservas')),
  subtotal_amount REAL NOT NULL DEFAULT 0,
  freight_cost REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  currency_code TEXT NOT NULL DEFAULT 'PYG',
  expected_delivery_date TEXT,
  delivered_at TEXT,
  checked_at TEXT,
  divergence_notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id TEXT PRIMARY KEY,
  purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  supplier_product_id TEXT REFERENCES supplier_products(id) ON DELETE SET NULL,
  ingredient_name TEXT NOT NULL,
  unit TEXT NOT NULL,
  quantity_requested REAL NOT NULL CHECK(quantity_requested > 0),
  quantity_received REAL,
  unit_price REAL NOT NULL CHECK(unit_price >= 0),
  total_item_price REAL NOT NULL CHECK(total_item_price >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_supplier_products_partner ON supplier_products(partner_id, active);
CREATE INDEX IF NOT EXISTS idx_supplier_products_name ON supplier_products(restaurant_id, lower(name));
CREATE INDEX IF NOT EXISTS idx_purchase_orders_restaurant ON purchase_orders(restaurant_id, status);
CREATE INDEX IF NOT EXISTS idx_purchase_order_items_order ON purchase_order_items(purchase_order_id);
`);

const existingTables = await db.prepare("SELECT id, table_code, qr_code_token FROM restaurant_tables").all();
for (const t of existingTables) {
  if (!t.qr_code_token) {
    const slugCode = (t.table_code || 'mesa').toLowerCase().replace(/[^a-z0-9]/g, '-');
    const token = `mesa-${slugCode}-${randomUUID().slice(0, 8)}`;
    await db.prepare('UPDATE restaurant_tables SET qr_code_token=? WHERE id=?').run(token, t.id);
  }
}

await initTableDevicesSchema(db);
await initMireSchema(db);
await initEstablishmentInquiriesSchema(db);

// --- RESTAURANT PULSE: TABELAS & INICIALIZAÇÃO ---
await db.exec(`
CREATE TABLE IF NOT EXISTS restaurant_pulse_settings (
  restaurant_id TEXT PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  threshold_tranquilo REAL NOT NULL DEFAULT 25.0,
  threshold_moderado REAL NOT NULL DEFAULT 50.0,
  threshold_intenso REAL NOT NULL DEFAULT 80.0,
  cleaning_buffer_min INTEGER NOT NULL DEFAULT 15,
  default_duration_min INTEGER NOT NULL DEFAULT 90,
  enable_pulse INTEGER NOT NULL DEFAULT 1,
  enable_ipr INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS restaurant_pulse_metrics (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  metric_date TEXT NOT NULL,
  page_views INTEGER NOT NULL DEFAULT 0,
  searches_matched INTEGER NOT NULL DEFAULT 0,
  reservations_count INTEGER NOT NULL DEFAULT 0,
  ipr_score REAL NOT NULL DEFAULT 50.0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(restaurant_id, metric_date)
);
CREATE INDEX IF NOT EXISTS idx_pulse_metrics_restaurant ON restaurant_pulse_metrics(restaurant_id, metric_date);
`);

  await addIngredientColumn('catalog_code', 'TEXT');
await addIngredientColumn('category_id', 'TEXT');
await addIngredientColumn('specification', 'TEXT');
await addIngredientColumn('purchase_unit', 'TEXT');
await addIngredientColumn('content_quantity', 'REAL');
await addIngredientColumn('content_unit', 'TEXT');
await addIngredientColumn('purchase_price_pyg', 'REAL');
await addIngredientColumn('restaurant_category_id', 'TEXT');

const addColumnIfMissingOn = async (table, col, def) => {
  await addColumnIfTableMissing(table, col, def);
};
await addColumnIfMissingOn('restaurant_pulse_settings', 'no_show_auto_release_enabled', 'INTEGER NOT NULL DEFAULT 1');
await addColumnIfMissingOn('restaurant_pulse_settings', 'no_show_grace_confirmed_min', 'INTEGER NOT NULL DEFAULT 15');
await addColumnIfMissingOn('restaurant_pulse_settings', 'no_show_grace_on_the_way_min', 'INTEGER NOT NULL DEFAULT 30');
await addColumnIfMissingOn('restaurant_pulse_settings', 'no_show_grace_deposit_paid_min', 'INTEGER NOT NULL DEFAULT 60');
await addColumnIfMissingOn('restaurant_pulse_settings', 'no_show_warning_lead_min', 'INTEGER NOT NULL DEFAULT 5');
await addColumnIfMissingOn('reservations', 'grace_extension_min', 'INTEGER NOT NULL DEFAULT 0');
await addColumnIfMissingOn('waiter_calls', 'on_the_way_at', 'TEXT');
await addColumnIfMissingOn('waiter_calls', 'waiter_id', 'TEXT');
await addColumnIfMissingOn('waiter_calls', 'waiter_name', 'TEXT');
await addColumnIfMissingOn('table_orders', 'delivered_at', 'TEXT');
await addColumnIfMissingOn('table_orders', 'delivered_by', 'TEXT');
await addColumnIfMissingOn('table_orders', 'paid_at', 'TEXT');
await addColumnIfMissingOn('table_orders', 'payment_id', 'TEXT');
await ensureVisitReportsTable(db);
await ensureAgentTracesTable(db);

const legacyIngredientCategories=await db.prepare(`SELECT DISTINCT i.restaurant_id,i.category_id,COALESCE(c.name,'Sem categoria') AS name FROM ingredients i LEFT JOIN ingredient_categories c ON c.id=i.category_id WHERE i.restaurant_category_id IS NULL`).all();
for (const item of legacyIngredientCategories) {
  const existing=await db.prepare('SELECT id FROM restaurant_ingredient_categories WHERE restaurant_id=? AND name=?').get(item.restaurant_id,item.name);
  const id=existing?.id||randomUUID();
  if (!existing) await db.prepare('INSERT INTO restaurant_ingredient_categories (id,restaurant_id,name,sort_order,source_category_id) VALUES (?,?,?,?,?)').run(id,item.restaurant_id,item.name,0,item.category_id||null);
  await db.prepare('UPDATE ingredients SET restaurant_category_id=? WHERE restaurant_id=? AND restaurant_category_id IS NULL AND (category_id=? OR (? IS NULL AND category_id IS NULL))').run(id,item.restaurant_id,item.category_id,item.category_id);
}
await addProductColumn('sales_count', 'INTEGER NOT NULL DEFAULT 0');
  await addProductMediaColumn('media_type', "TEXT NOT NULL DEFAULT 'image'");

  // Inicializa ranking de vendas para itens existentes se zerado
const unrankedProducts = (await db.prepare('SELECT COUNT(*) AS total FROM products WHERE sales_count > 0').get()).total === 0;
if (unrankedProducts) {
  const allProds = await db.prepare('SELECT id, name FROM products').all();
  let rank = 140;
  for (const p of allProds) {
    await db.prepare('UPDATE products SET sales_count=? WHERE id=?').run(rank, p.id);
    rank = Math.max(8, rank - 6);
  }
}

  // Seed cuisines (batch, skip if already populated)
  const existingCuisinesCount = (await db.prepare('SELECT COUNT(*) AS c FROM cuisines').get())?.c || 0;
  if (existingCuisinesCount < cuisines.length) {
    await db.batch(
      cuisines.map(name => ({
        sql: 'INSERT OR IGNORE INTO cuisines (id,name,slug) VALUES (?,?,?)',
        args: [randomUUID(), name, slugify(name)]
      }))
    );
  }

  // Seed table_types (batch, skip if already populated)
  const existingTableTypesCount = (await db.prepare('SELECT COUNT(*) AS c FROM table_types').get())?.c || 0;
  if (existingTableTypesCount < tableTypeSeeds.length) {
    await db.batch(
      tableTypeSeeds.map(([name, shape, height, seatCount, iconKey]) => ({
        sql: 'INSERT OR IGNORE INTO table_types (id,name,shape,height,seat_count,baby_seat_count,icon_key,active) VALUES (?,?,?,?,?,?,?,1)',
        args: [randomUUID(), name, shape, height, seatCount, 0, iconKey]
      }))
    );
  }

  // Seed ingredient_categories & ingredient_catalog (batch, skip if already populated)
  const existingIngCatCount = (await db.prepare('SELECT COUNT(*) AS c FROM ingredient_catalog').get())?.c || 0;
  if (existingIngCatCount < catalogEntries.length) {
    await db.batch(
      catalogCategories.map(name => ({
        sql: 'INSERT OR IGNORE INTO ingredient_categories (id,name) VALUES (?,?)',
        args: [slugify(name), name]
      }))
    );
    await db.batch(
      catalogEntries.map(entry => ({
        sql: 'INSERT OR IGNORE INTO ingredient_catalog (code,category_id,name,specification,purchase_unit,reference_price_brl,content_quantity,content_unit,price_editable,status,price_type,reference_market,reference_date) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        args: [
          entry.codigo, slugify(entry.categoria), entry.ingrediente, entry.especificacao || null, entry.unidade_compra || null,
          Number(entry.preco_referencia_brl), Number(entry.quantidade_conteudo), entry.unidade_conteudo || null,
          entry.preco_editavel === 'True' ? 1 : 0, entry.status || 'active', entry.tipo_preco || null, entry.mercado_referencia || null, entry.data_referencia || null
        ]
      }))
    );
  }

  // Seed pizza_catalog_entries (batch, skip if already populated)
  const existingPizzaCount = (await db.prepare('SELECT COUNT(*) AS c FROM pizza_catalog_entries').get())?.c || 0;
  if (existingPizzaCount < pizzaCatalogEntries.length) {
    await db.batch(
      pizzaCatalogEntries.map(entry => {
        const category = entry.categoria.trim();
        const name = entry.nome.trim();
        const sourceKey = `${slugify(category)}:${slugify(name)}`;
        const kind = category.startsWith('Pizza ') ? 'product' : 'option';
        return {
          sql: 'INSERT OR IGNORE INTO pizza_catalog_entries (id,source_key,category,name,description,ingredients_text,format,entry_kind,sort_order) VALUES (?,?,?,?,?,?,?,?,?)',
          args: [randomUUID(), sourceKey, category, name, entry['descrição'].trim(), entry.ingredientes.trim() || null, entry.formato.trim() || null, kind, entry.sort_order]
        };
      })
    );
  }

  const restaurantsNeedingAmenitiesOrResources = await db.prepare(`
    SELECT r.id FROM restaurants r
    WHERE NOT EXISTS (SELECT 1 FROM restaurant_amenities a WHERE a.restaurant_id = r.id)
       OR NOT EXISTS (SELECT 1 FROM special_resources s WHERE s.restaurant_id = r.id)
  `).all();
  for (const r of restaurantsNeedingAmenitiesOrResources) {
    await seedAmenitiesAndResources(r.id);
  }

  const restaurantsNeedingDrinksOrInclusions = await db.prepare(`
    SELECT r.id FROM restaurants r
    WHERE NOT EXISTS (SELECT 1 FROM inclusion_items i WHERE i.restaurant_id = r.id)
       OR NOT EXISTS (SELECT 1 FROM products p WHERE p.restaurant_id = r.id AND p.is_beverage = 1)
  `).all();
  for (const r of restaurantsNeedingDrinksOrInclusions) {
    await seedDrinksAndInclusions(r.id);
  }

  const casaAssuncao = await db.prepare('SELECT id FROM restaurants WHERE name=?').get('Casa Assunção');
  if (casaAssuncao) await importPizzaCatalogForRestaurant(casaAssuncao.id);

  try {
    const restaurantsNeedingKds = await db.prepare(`
      SELECT r.id FROM restaurants r
      WHERE NOT EXISTS (SELECT 1 FROM kds_stations k WHERE k.restaurant_id = r.id)
    `).all();
    for (const r of restaurantsNeedingKds) await seedDefaultKdsStations(r.id);
    const activeOrders = await db.prepare("SELECT id FROM table_orders WHERE status IN ('pending','preparing','ready')").all();
    for (const o of activeOrders) await dispatchKdsTasksForOrder(o.id);
  } catch (e) {
    console.warn('Erro ao inicializar KDS bootstrap:', e);
  }

  await initAnalyticsSchema(db);
  await initCustomerSchema(db);
  await ensureRatingsSchema(db);
  await ensureActivityPointsSchema(db);
  await ensureReservationTransferSchema(db);
  await ensurePartialPaymentsSchema(db);
  await ensureAgentControlSchema(db);
  await ensurePrepTimeSamplesSchema(db);
  await resetInflatedDemoBeveragePrepTimes(db).catch(err => console.warn('[PrepTime reset]', err?.message || err));

  // Bootstrap idempotente de Garçom Exclusivo e Eventos para restaurantes demo existentes
  try {
    const demoRests = await db.prepare(`
      SELECT id, slug, currency_code, dedicated_waiter_enabled, dedicated_waiter_price, dedicated_waiter_max_concurrent,
             accepts_corporate_events, accepts_birthday_events, accepts_group_events, events_max_capacity
      FROM restaurants
      WHERE slug LIKE '%-demo-%' OR slug IN ('casa-assuncao','churrascaria-brasil','brasa-lunar')
    `).all();
    for (let idx = 0; idx < demoRests.length; idx++) {
      const dr = demoRests[idx];
      const wc = await db.prepare('SELECT COUNT(*) AS cnt FROM waiters WHERE restaurant_id=? AND active=1').get(dr.id);
      if (Number(wc?.cnt || 0) === 0) {
        await db.prepare('INSERT OR IGNORE INTO waiters (id, restaurant_id, name, code, active) VALUES (?,?,?,?,1)').run(randomUUID(), dr.id, 'Garçom Salão 1', 'G1');
        await db.prepare('INSERT OR IGNORE INTO waiters (id, restaurant_id, name, code, active) VALUES (?,?,?,?,1)').run(randomUUID(), dr.id, 'Garçom Salão 2', 'G2');
      }
      if (Number(dr.dedicated_waiter_enabled || 0) === 0 && Number(dr.dedicated_waiter_price || 0) === 0 && Number(dr.dedicated_waiter_max_concurrent || 0) === 0) {
        const defaultPrice = dr.currency_code === 'BRL' ? 150 : 180000;
        await db.prepare('UPDATE restaurants SET dedicated_waiter_enabled=1, dedicated_waiter_price=?, dedicated_waiter_max_concurrent=2 WHERE id=?').run(defaultPrice, dr.id);
      }
      if (Number(dr.accepts_corporate_events || 0) === 0 && Number(dr.accepts_birthday_events || 0) === 0 && Number(dr.accepts_group_events || 0) === 0 && Number(dr.events_max_capacity || 0) === 0) {
        const isFullEvent = idx % 3 !== 2;
        const hasPrivate = idx % 2 === 0 ? 1 : 0;
        const maxCap = isFullEvent ? (40 + (idx % 4) * 10) : (20 + (idx % 3) * 5);
        await db.prepare(`
          UPDATE restaurants
          SET accepts_corporate_events=?, accepts_birthday_events=1, accepts_group_events=1,
              has_private_event_space=?, events_max_capacity=?, events_fixed_menu_available=?, events_notes=?
          WHERE id=?
        `).run(
          isFullEvent ? 1 : 0,
          hasPrivate,
          maxCap,
          isFullEvent ? 1 : 0,
          isFullEvent
            ? 'Projetor, som ambiente e menu fechado para eventos corporativos e celebrações.'
            : 'Reservas para aniversários e grupos com decoração sob consulta.',
          dr.id
        );
      }
    }
  } catch (err) {
    console.warn('[DedicatedWaiter/Events demo bootstrap]', err?.message || err);
  }

  // Índices compostos de performance para alta concorrência e controle de versão do schema
  await db.exec(`
CREATE INDEX IF NOT EXISTS idx_table_orders_rest_status_created ON table_orders(restaurant_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_table_orders_session_paid ON table_orders(table_session_id, paid_at);
CREATE INDEX IF NOT EXISTS idx_reservations_rest_date_status ON reservations(restaurant_id, reservation_date, status);
CREATE INDEX IF NOT EXISTS idx_kds_tasks_item_status ON kds_station_tasks(order_item_id, status);
CREATE INDEX IF NOT EXISTS idx_restaurant_amenities_rest_active ON restaurant_amenities(restaurant_id, active);
CREATE INDEX IF NOT EXISTS idx_waiters_rest_active ON waiters(restaurant_id, active);
CREATE INDEX IF NOT EXISTS idx_products_rest_active ON products(restaurant_id, active);
CREATE TABLE IF NOT EXISTS app_schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);
  await ensureHotPathIndexes(db);
  await ensureTableCleaningSchema(db);
  await db.prepare(`
    INSERT INTO app_schema_meta (key, value, updated_at)
    VALUES ('schema_version', ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP
  `).run(CURRENT_SCHEMA_VERSION);
  } finally {
    pragmaColsCache = null;
  }
}

// Índices dos endpoints quentes do fluxo de mesa (check-in, pedidos, checkout-summary, checkout-complete).
// Sem eles, filtros por reservation_id / table_id / order_id / qr_code_token fazem table scan.
async function ensureHotPathIndexes(dbInstance) {
  await dbInstance.exec(`
CREATE INDEX IF NOT EXISTS idx_tables_qr_token ON restaurant_tables(qr_code_token);
CREATE INDEX IF NOT EXISTS idx_tables_current_reservation ON restaurant_tables(current_reservation_id);
CREATE INDEX IF NOT EXISTS idx_table_orders_reservation ON table_orders(reservation_id, paid_at);
CREATE INDEX IF NOT EXISTS idx_table_orders_table_paid ON table_orders(table_id, paid_at);
CREATE INDEX IF NOT EXISTS idx_table_order_items_order ON table_order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_table_sessions_reservation ON table_sessions(reservation_id, status);
CREATE INDEX IF NOT EXISTS idx_table_sessions_rest_table_status ON table_sessions(restaurant_id, table_id, status, occupied_at);
CREATE INDEX IF NOT EXISTS idx_table_payments_reservation ON table_payments(reservation_id);
CREATE INDEX IF NOT EXISTS idx_waiter_calls_table_status ON waiter_calls(table_id, status);
`);
}

export default handleRequest;

// Só inicia o servidor HTTP local quando executado diretamente (`node server.js`).
// Quando importado pela função Serverless da Vercel (api/index.js), apenas exporta o handler.
const isMainModule = (() => {
  try {
    return Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isMainModule) {
  ensureReady()
    .then(() => {
      const server = createServer(handleRequest);
      server.on('error', error => console.error(`Não foi possível iniciar o servidor: ${error.message}`));
      const port = Number(process.env.PORT || 3000);
      server.listen(port, () => console.log(`Booking Restaurantes em http://localhost:${port}`));
    })
    .catch(err => {
      console.error('Erro fatal ao inicializar servidor:', err);
      process.exit(1);
    });
}

