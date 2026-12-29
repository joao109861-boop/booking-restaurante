import { randomUUID } from 'node:crypto';
import { createDatabase } from '../../db-adapter.js';
import { evaluateAgentGate } from './agent-control.js';
import {
  DEFAULT_WAITERS_PER_RESTAURANT,
  MAX_DEMO_RESTAURANTS,
  RESTAURANT_SLOTS,
  generateRandomFictionalWaiters,
  generateScatteredTablePositions,
  getRestaurantSlot
} from './restaurant-catalog.js';
import { resolveRestaurantMedia } from './free-image-search.js';

export const MIN_DEMO_RESTAURANT_INTERVAL_DAYS = 2;

export function getAsuncionDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Asuncion' }).format(date);
}

function parseDateKeyToUtcMs(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || '').trim());
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function daysBetweenDateKeys(olderDateKey, newerDateKey) {
  const olderMs = parseDateKeyToUtcMs(olderDateKey);
  const newerMs = parseDateKeyToUtcMs(newerDateKey);
  if (!Number.isFinite(olderMs) || !Number.isFinite(newerMs)) return Infinity;
  return Math.floor((newerMs - olderMs) / 86400000);
}

export function addDaysToDateKey(dateKey, days) {
  const baseMs = parseDateKeyToUtcMs(dateKey);
  if (!Number.isFinite(baseMs)) return dateKey;
  return new Date(baseMs + Number(days || 0) * 86400000).toISOString().slice(0, 10);
}

async function getTableColumns(db, tableName) {
  const rows = await db.prepare(`PRAGMA table_info(${tableName})`).all();
  return new Set(rows.map(r => r.name));
}

async function tableExists(db, tableName) {
  const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tableName);
  return Boolean(row);
}

async function insertFilteredRow(db, tableName, availableCols, record) {
  const entries = Object.entries(record).filter(([col, val]) => val !== undefined && (!availableCols.size || availableCols.has(col)));
  const cols = entries.map(([col]) => col);
  const placeholders = cols.map(() => '?').join(',');
  const values = entries.map(([, val]) => val);
  await db.prepare(`INSERT INTO ${tableName} (${cols.join(',')}) VALUES (${placeholders})`).run(...values);
}

export function formatDemoCurrency(amount, currencyCode = 'PYG') {
  const num = Number(amount || 0);
  if (String(currencyCode || '').toUpperCase() === 'BRL') {
    return `R$ ${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `GS ${Math.round(num).toLocaleString('pt-BR')}`;
}

export async function repairLegacyDemoDrinksCurrency(db) {
  if (!(await tableExists(db, 'restaurants')) || !(await tableExists(db, 'products'))) {
    return [];
  }

  const prodCols = await getTableColumns(db, 'products');
  if (!prodCols.has('is_beverage')) {
    return [];
  }

  // Corrige bebidas seedadas em PYG dentro de restaurantes demo do Brasil (BRL)
  const brDemoWrongDrinks = await db.prepare(`
    SELECT p.id, p.restaurant_id, r.slug, p.name, p.price, p.currency_code
    FROM products p
    JOIN restaurants r ON r.id = p.restaurant_id
    WHERE r.slug LIKE '%-demo-%'
      AND (r.currency_code = 'BRL' OR r.country_code = 'BR')
      AND (p.currency_code = 'PYG' OR p.price >= 1000)
      AND COALESCE(p.is_beverage, 0) = 1
  `).all();

  if (!brDemoWrongDrinks.length) return [];

  const hasManualCost = prodCols.has('manual_unit_cost');
  const repairedByRest = new Map();
  const applyUpdates = async () => {
    for (const d of brDemoWrongDrinks) {
      const converted = Math.max(1, Math.round((Number(d.price || 0) / 1250) * 2) / 2);
      if (hasManualCost) {
        await db.prepare("UPDATE products SET price=?, currency_code='BRL', manual_unit_cost=CASE WHEN manual_unit_cost >= 500 THEN ROUND(manual_unit_cost / 1250.0, 2) ELSE manual_unit_cost END WHERE id=?")
          .run(converted, d.id);
      } else {
        await db.prepare("UPDATE products SET price=?, currency_code='BRL' WHERE id=?")
          .run(converted, d.id);
      }
      const prev = repairedByRest.get(d.restaurant_id) || { restaurantId: d.restaurant_id, slug: d.slug, fixedCount: 0 };
      prev.fixedCount += 1;
      repairedByRest.set(d.restaurant_id, prev);
    }
  };
  if (typeof db.transaction === 'function') {
    await db.transaction(applyUpdates);
  } else {
    await applyUpdates();
  }

  return [...repairedByRest.values()];
}

export async function ensureAutomationRunsTable(db) {
  await db.exec(`CREATE TABLE IF NOT EXISTS automation_runs (
    run_date TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    slot_index INTEGER,
    region_group TEXT,
    execution_id TEXT,
    status TEXT NOT NULL DEFAULT 'ok',
    error_message TEXT
  );`);

  const cols = await getTableColumns(db, 'automation_runs');
  const expected = [
    ['slot_index', 'INTEGER'],
    ['region_group', 'TEXT'],
    ['execution_id', 'TEXT'],
    ['status', "TEXT NOT NULL DEFAULT 'ok'"],
    ['error_message', 'TEXT']
  ];
  for (const [col, def] of expected) {
    if (!cols.has(col)) {
      await db.exec(`ALTER TABLE automation_runs ADD COLUMN ${col} ${def}`);
    }
  }
}

export async function ensureWaitersTable(db) {
  await db.exec(`CREATE TABLE IF NOT EXISTS waiters (
    id TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    code TEXT,
    email TEXT,
    phone TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    default_commission_pct REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(restaurant_id, name)
  );`);
}

async function insertWaiters(db, restaurantId, waiters) {
  const waiterCols = await getTableColumns(db, 'waiters');
  for (const w of waiters) {
    await insertFilteredRow(db, 'waiters', waiterCols, {
      id: randomUUID(),
      restaurant_id: restaurantId,
      name: w.name,
      code: w.code,
      email: w.email ?? null,
      phone: w.phone ?? null,
      active: 1,
      default_commission_pct: w.defaultCommissionPct ?? 2
    });
  }
}

export async function repairLegacyDemoWaiters(db, { waitersCount = DEFAULT_WAITERS_PER_RESTAURANT } = {}) {
  if (!(await tableExists(db, 'restaurants'))) {
    return [];
  }

  await ensureWaitersTable(db);

  const demoRestaurantsWithoutWaiters = await db.prepare(`
    SELECT r.id, r.slug, r.country_code, r.currency_code
    FROM restaurants r
    WHERE r.slug LIKE '%-demo-%'
      AND NOT EXISTS (
        SELECT 1 FROM waiters w WHERE w.restaurant_id = r.id
      )
    ORDER BY r.created_at, r.slug
  `).all();

  if (!demoRestaurantsWithoutWaiters.length) return [];

  const repaired = [];
  for (const rest of demoRestaurantsWithoutWaiters) {
    const countryCode = (rest.country_code === 'BR' || rest.currency_code === 'BRL') ? 'BR' : 'PY';
    const waiters = generateRandomFictionalWaiters(countryCode, waitersCount);
    await db.transaction(async () => {
      await insertWaiters(db, rest.id, waiters);
    });
    repaired.push({
      restaurantId: rest.id,
      slug: rest.slug,
      waitersCount: waiters.length,
      waiters: waiters.map(w => ({
        name: w.name,
        code: w.code,
        defaultCommissionPct: w.defaultCommissionPct
      }))
    });
  }

  return repaired;
}

async function insertAreasAndTables(db, restaurantId, areas, tables) {
  const areaIds = [];
  for (const area of areas) {
    const areaId = randomUUID();
    areaIds.push(areaId);
    await db
      .prepare('INSERT INTO dining_areas (id, restaurant_id, name, kind, climate_controlled, heated, active) VALUES (?,?,?,?,?,?,1)')
      .run(areaId, restaurantId, area.name, area.kind, area.climateControlled, area.heated);
  }

  const tableCols = await getTableColumns(db, 'restaurant_tables');
  const fallbackTableType = await db.prepare('SELECT id FROM table_types WHERE active=1 LIMIT 1').get();
  for (const tbl of tables) {
    const tableType = await db.prepare('SELECT id FROM table_types WHERE name=?').get(tbl.tableTypeName);
    const areaId = areaIds[tbl.areaIndex] || areaIds[0];
    await insertFilteredRow(db, 'restaurant_tables', tableCols, {
      id: randomUUID(),
      restaurant_id: restaurantId,
      area_id: areaId,
      table_code: tbl.tableCode,
      table_type_id: tableType?.id || fallbackTableType?.id || null,
      capacity_min: tbl.capacityMin,
      capacity_max: tbl.capacityMax,
      accessible: tbl.accessible ? 1 : 0,
      active: 1,
      layout_x: tbl.layoutX,
      layout_y: tbl.layoutY,
      notes: tbl.notes || null,
      climate_controlled: tbl.climateControlled ? 1 : 0,
      heated: tbl.heated ? 1 : 0,
      allows_grouping: tbl.allowsGrouping != null ? (tbl.allowsGrouping ? 1 : 0) : 1,
      current_status: 'available',
      qr_code_token: randomUUID()
    });
  }
}

async function restaurantHasTableReferences(db, restaurantId) {
  const checks = [
    ['reservations', 'SELECT 1 FROM reservations WHERE restaurant_id=? LIMIT 1'],
    ['reservation_tables', 'SELECT 1 FROM reservation_tables WHERE table_id IN (SELECT id FROM restaurant_tables WHERE restaurant_id=?) LIMIT 1'],
    ['table_orders', 'SELECT 1 FROM table_orders WHERE table_id IN (SELECT id FROM restaurant_tables WHERE restaurant_id=?) LIMIT 1']
  ];
  for (const [tbl, sql] of checks) {
    if (await tableExists(db, tbl)) {
      const hit = await db.prepare(sql).get(restaurantId);
      if (hit) return true;
    }
  }
  return false;
}

export async function repairLegacyDemoTableLayouts(db) {
  if (!(await tableExists(db, 'restaurants')) || !(await tableExists(db, 'restaurant_tables'))) {
    return [];
  }

  const legacyRestaurants = await db.prepare(`
    SELECT DISTINCT r.id, r.slug
    FROM restaurants r
    JOIN restaurant_tables t ON t.restaurant_id = r.id
    WHERE r.slug LIKE '%-demo-%'
      AND (t.layout_x IS NULL OR t.layout_y IS NULL OR (t.layout_x <= 1 AND t.layout_y <= 1))
    ORDER BY r.created_at, r.slug
  `).all();

  if (!legacyRestaurants.length) return [];

  const tableCols = await getTableColumns(db, 'restaurant_tables');
  const repaired = [];

  for (const rest of legacyRestaurants) {
    const match = /-demo-(\d+)$/.exec(String(rest.slug || ''));
    const slotNum = match ? Number(match[1]) : NaN;
    const slotIndex = Number.isInteger(slotNum) && slotNum >= 1 && slotNum <= RESTAURANT_SLOTS.length
      ? slotNum - 1
      : null;
    const hasRefs = await restaurantHasTableReferences(db, rest.id);

    if (!hasRefs && slotIndex !== null) {
      const slot = getRestaurantSlot(slotIndex);
      await db.transaction(async () => {
        await db.prepare('DELETE FROM restaurant_tables WHERE restaurant_id=?').run(rest.id);
        await db.prepare('DELETE FROM dining_areas WHERE restaurant_id=?').run(rest.id);
        await insertAreasAndTables(db, rest.id, slot.areas, slot.tables);
      });
      repaired.push({
        restaurantId: rest.id,
        slug: rest.slug,
        mode: 'rebuilt',
        tablesCount: slot.tables.length
      });
    } else {
      const existingTables = await db.prepare('SELECT id FROM restaurant_tables WHERE restaurant_id=? ORDER BY table_code, id').all(rest.id);
      const seedBase = slotIndex !== null ? 1009 + slotIndex * 7919 : 4242;
      const positions = generateScatteredTablePositions(existingTables.length, seedBase);
      await db.transaction(async () => {
        for (let idx = 0; idx < existingTables.length; idx++) {
          const pos = positions[idx] || { layoutX: 20 + (idx % 3) * 26, layoutY: 30 + Math.floor(idx / 3) * 30 };
          const updates = [
            ['layout_x', pos.layoutX],
            ['layout_y', pos.layoutY],
            ['climate_controlled', idx % 2 === 0 ? 1 : 0],
            ['heated', idx % 3 === 2 ? 1 : 0],
            ['accessible', idx === 1 ? 1 : 0],
            ['allows_grouping', idx % 2 === 1 ? 1 : 0],
            ['notes', 'Layout ajustado automaticamente pelo agente diário.']
          ].filter(([col]) => tableCols.has(col));
          const setClause = updates.map(([col]) => `${col}=?`).join(', ');
          const values = updates.map(([, val]) => val);
          await db.prepare(`UPDATE restaurant_tables SET ${setClause} WHERE id=?`).run(...values, existingTables[idx].id);
        }
      });
      repaired.push({
        restaurantId: rest.id,
        slug: rest.slug,
        mode: 'repositioned',
        tablesCount: existingTables.length
      });
    }
  }

  return repaired;
}

export async function runDailyRestaurantJob(options = {}) {
  const {
    db: providedDb = null,
    dateKey = getAsuncionDateKey(),
    executionId = null,
    dryRun = false,
    force = false,
    minIntervalDays = MIN_DEMO_RESTAURANT_INTERVAL_DAYS,
    mediaResolver = resolveRestaurantMedia,
    timeoutMs = 8000
  } = options;

  const db = providedDb || await createDatabase();

  if (!dryRun) {
    const gate = await evaluateAgentGate(db, 'daily_restaurant', { hasActiveWork: false, force });
    if (!gate.allowed) {
      return {
        action: 'idle',
        reason: gate.reason,
        mode: gate.mode,
        dateKey,
        executionId
      };
    }
  }

  let hasAutomationTable = false;
  let repairedDemoRestaurants = [];
  let repairedDemoWaiters = [];
  let repairedDemoDrinks = [];
  if (!dryRun) {
    await ensureAutomationRunsTable(db);
    await ensureWaitersTable(db);
    hasAutomationTable = true;
    repairedDemoRestaurants = await repairLegacyDemoTableLayouts(db);
    repairedDemoWaiters = await repairLegacyDemoWaiters(db);
    repairedDemoDrinks = await repairLegacyDemoDrinksCurrency(db);
  } else {
    hasAutomationTable = await tableExists(db, 'automation_runs');
  }

  if (!force && hasAutomationTable) {
    if (executionId) {
      const existingExec = await db
        .prepare("SELECT run_date, restaurant_id FROM automation_runs WHERE execution_id=? AND (status='ok' OR status IS NULL)")
        .get(executionId);
      if (existingExec) {
        return {
          action: 'skipped',
          reason: 'duplicate_execution',
          dateKey,
          executionId,
          restaurantId: existingExec.restaurant_id,
          repairedDemoRestaurants,
          repairedDemoWaiters
        };
      }
    }

    const existingDate = await db
      .prepare("SELECT run_date, restaurant_id FROM automation_runs WHERE run_date=? AND (status='ok' OR status IS NULL)")
      .get(dateKey);
    if (existingDate) {
      return {
        action: 'skipped',
        reason: 'already_ran_today',
        dateKey,
        executionId,
        restaurantId: existingDate.restaurant_id,
        repairedDemoRestaurants,
        repairedDemoWaiters
      };
    }

    const parsedInterval = Number(minIntervalDays);
    if (Number.isFinite(parsedInterval) && parsedInterval > 1) {
      const lastRun = await db
        .prepare("SELECT run_date, restaurant_id FROM automation_runs WHERE (status='ok' OR status IS NULL) AND run_date < ? ORDER BY run_date DESC LIMIT 1")
        .get(dateKey);
      if (lastRun?.run_date) {
        const daysElapsed = daysBetweenDateKeys(lastRun.run_date, dateKey);
        if (daysElapsed < parsedInterval) {
          return {
            action: 'skipped',
            reason: 'interval_not_elapsed',
            minIntervalDays: parsedInterval,
            lastRunDate: lastRun.run_date,
            daysElapsed,
            nextEligibleDate: addDaysToDateKey(lastRun.run_date, parsedInterval),
            dateKey,
            executionId,
            restaurantId: lastRun.restaurant_id,
            repairedDemoRestaurants,
            repairedDemoWaiters
          };
        }
      }
    }
  }

  const usedSlots = new Set();
  if (hasAutomationTable) {
    const runRows = await db
      .prepare("SELECT slot_index FROM automation_runs WHERE slot_index IS NOT NULL AND (status='ok' OR status IS NULL)")
      .all();
    for (const r of runRows) {
      if (Number.isInteger(r.slot_index)) {
        usedSlots.add(r.slot_index);
      }
    }
  }

  const existingSlugs = new Set();
  if (await tableExists(db, 'restaurants')) {
    const slugRows = await db.prepare("SELECT slug FROM restaurants WHERE slug LIKE '%-demo-%'").all();
    for (const r of slugRows) {
      if (r.slug) existingSlugs.add(r.slug);
    }
  }

  const totalLimit = Math.min(MAX_DEMO_RESTAURANTS, RESTAURANT_SLOTS.length);
  let nextSlotIndex = null;
  for (let i = 0; i < totalLimit; i++) {
    if (usedSlots.has(i)) continue;
    const candidate = getRestaurantSlot(i);
    if (existingSlugs.has(candidate.slug)) continue;
    nextSlotIndex = i;
    break;
  }

  if (nextSlotIndex === null) {
    return {
      action: 'skipped',
      reason: 'quota_reached',
      totalQuota: MAX_DEMO_RESTAURANTS,
      dateKey,
      executionId,
      repairedDemoRestaurants,
      repairedDemoWaiters
    };
  }

  const slot = getRestaurantSlot(nextSlotIndex);
  const media = await mediaResolver(slot, { timeoutMs });
  const waiters = generateRandomFictionalWaiters(slot.country, DEFAULT_WAITERS_PER_RESTAURANT);

  if (dryRun) {
    return {
      action: 'dry_run',
      dateKey,
      executionId,
      slotIndex: slot.slotIndex,
      slotNumber: slot.slotNumber,
      totalQuota: MAX_DEMO_RESTAURANTS,
      regionGroup: slot.regionGroup,
      country: slot.country,
      city: slot.city,
      neighborhood: slot.neighborhood,
      name: slot.name,
      slug: slot.slug,
      themeKey: slot.themeKey,
      currencyCode: slot.currencyCode,
      currencyLabel: slot.currencyCode === 'BRL' ? 'Real (R$)' : 'Guarani (GS)',
      currencyFormatExample: formatDemoCurrency(slot.currencyCode === 'BRL' ? 1234.5 : 125000, slot.currencyCode),
      timezone: slot.timezone,
      areasCount: slot.areas.length,
      tablesCount: slot.tables.length,
      tablesPreview: slot.tables.map(t => ({
        code: t.tableCode,
        type: t.tableTypeName,
        capacity: `${t.capacityMin}-${t.capacityMax}`,
        area: slot.areas[t.areaIndex]?.name || 'Salão',
        climateControlled: Boolean(t.climateControlled),
        heated: Boolean(t.heated),
        accessible: Boolean(t.accessible),
        allowsGrouping: Boolean(t.allowsGrouping),
        x: t.layoutX,
        y: t.layoutY
      })),
      waitersCount: waiters.length,
      waitersPreview: waiters.map(w => ({
        name: w.name,
        code: w.code,
        defaultCommissionPct: w.defaultCommissionPct
      })),
      productsCount: slot.products.length,
      galleryCount: media.galleryImages.length,
      layoutImageUrl: media.layoutImage?.url || null,
      sampleGalleryUrls: media.galleryImages.map(i => i.url),
      sampleProductImages: slot.products.slice(0, 3).map((p, idx) => ({
        name: p.name,
        url: media.productImages?.[idx]?.[0]?.url || null
      })),
      sourcesSummary: media.sourcesSummary || {}
    };
  }

  const restaurantId = randomUUID();
  const restaurantCols = await getTableColumns(db, 'restaurants');
  const productCols = await getTableColumns(db, 'products');
  const productImageCols = await getTableColumns(db, 'product_images');

  const slotNum = Number(slot.demoNumber || 0) || (String(slot.slug || '').length);
  const acceptsCorporate = slotNum % 4 !== 3;
  const hasPrivateSpace = slotNum % 2 === 0;
  const eventsMaxCapacity = acceptsCorporate ? (35 + (slotNum % 5) * 10) : (20 + (slotNum % 3) * 5);
  const dwEnabled = slotNum % 5 !== 4 ? 1 : 0;
  const dwPrice = slot.currencyCode === 'BRL' ? 150 : 180000;
  const dwMaxConcurrent = dwEnabled ? Math.min(2, Math.max(1, waiters.length || 1)) : 0;

  await db.transaction(async () => {
    await insertFilteredRow(db, 'restaurants', restaurantCols, {
      id: restaurantId,
      slug: slot.slug,
      name: slot.name,
      legal_name: slot.legalName,
      phone: slot.phone,
      social_url: slot.socialUrl,
      address: slot.address,
      city: slot.city,
      neighborhood: slot.neighborhood,
      country_code: slot.country,
      country: slot.country === 'BR' ? 'Brasil' : 'Paraguay',
      street: slot.street,
      street_number: slot.number,
      formatted_address: `${slot.address}, ${slot.neighborhood}, ${slot.city}`,
      location_confirmed: 1,
      lat: slot.lat,
      lng: slot.lng,
      price_range: slot.priceRange,
      status: 'published',
      timezone: slot.timezone,
      currency_code: slot.currencyCode,
      layout_image_url: media.layoutImage?.url || null,
      dedicated_waiter_enabled: dwEnabled,
      dedicated_waiter_price: dwPrice,
      dedicated_waiter_max_concurrent: dwMaxConcurrent,
      accepts_corporate_events: acceptsCorporate ? 1 : 0,
      accepts_birthday_events: 1,
      accepts_group_events: 1,
      has_private_event_space: hasPrivateSpace ? 1 : 0,
      events_max_capacity: eventsMaxCapacity,
      events_fixed_menu_available: acceptsCorporate ? 1 : 0,
      events_notes: acceptsCorporate
        ? 'Projetor, som ambiente e menu fechado para eventos corporativos e celebrações.'
        : 'Espaço preparado para aniversários e confraternizações sob consulta.'
    });

    const amenityCatalog = [
      { key: 'kids_area', name: 'Área Kids', desc: 'Espaço com brinquedos educativos e monitores infantis', active: slotNum % 2 === 0 ? 1 : 0 },
      { key: 'pet_friendly', name: 'Área Pets', desc: 'Ambiente pet friendly acolhedor com água fresca e petiscos', active: slotNum % 3 !== 1 ? 1 : 0 },
      { key: 'valet_parking', name: 'Valet', desc: 'Serviço de manobrista oficial na recepção', active: slot.priceRange >= 3 ? 1 : 0 },
      { key: 'parking_lot', name: 'Estacionamento', desc: 'Estacionamento privativo e monitorado no próprio local', active: 1 }
    ];
    if (await tableExists(db, 'restaurant_amenities')) {
      for (const a of amenityCatalog) {
        await db
          .prepare('INSERT OR IGNORE INTO restaurant_amenities (id, restaurant_id, amenity_key, name, icon_key, description, is_free, active) VALUES (?,?,?,?,?,?,1,?)')
          .run(randomUUID(), restaurantId, a.key, a.name, a.key, a.desc, a.active);
      }
    }

    for (const cuisineName of slot.cuisines) {
      const cuisineRow = await db.prepare('SELECT id FROM cuisines WHERE name=?').get(cuisineName);
      if (cuisineRow?.id) {
        await db.prepare('INSERT INTO restaurant_cuisines (restaurant_id, cuisine_id) VALUES (?,?)').run(restaurantId, cuisineRow.id);
      }
    }

    for (const h of slot.hours) {
      await db
        .prepare('INSERT INTO restaurant_hours (id, restaurant_id, weekday, opens_at, closes_at, is_closed) VALUES (?,?,?,?,?,0)')
        .run(randomUUID(), restaurantId, h.weekday, h.opens_at, h.closes_at);
    }

    await insertAreasAndTables(db, restaurantId, slot.areas, slot.tables);
    await insertWaiters(db, restaurantId, waiters);

    for (let sort = 0; sort < media.galleryImages.length; sort++) {
      const img = media.galleryImages[sort];
      if (!img?.url) continue;
      await db
        .prepare("INSERT INTO restaurant_media (id, restaurant_id, media_url, media_type, sort_order) VALUES (?,?,?,'image',?)")
        .run(randomUUID(), restaurantId, img.url, sort);
    }

    const categoryMap = new Map();
    for (const cat of slot.categories) {
      const catId = randomUUID();
      categoryMap.set(cat.name, catId);
      await db
        .prepare('INSERT INTO product_categories (id, restaurant_id, name, sort_order, active) VALUES (?,?,?,?,1)')
        .run(catId, restaurantId, cat.name, cat.sortOrder);
    }

    for (let idx = 0; idx < slot.products.length; idx++) {
      const p = slot.products[idx];
      const productId = randomUUID();
      const ingredientId = randomUUID();
      const categoryId = categoryMap.get(p.category);

      await insertFilteredRow(db, 'products', productCols, {
        id: productId,
        restaurant_id: restaurantId,
        category_id: categoryId,
        name: p.name,
        description: p.description,
        price: p.price,
        currency_code: p.currencyCode,
        preparation_time_target_min: p.prepMin,
        prep_time_calibrated_min: p.prepMin,
        prep_time_initial_min: p.prepMin,
        prep_time_samples_count: 0,
        prep_time_last_calibrated_at: null,
        availability_status: 'available',
        active: 1
      });

      await db
        .prepare('INSERT INTO ingredients (id, restaurant_id, name, unit, active, notes) VALUES (?,?,?,?,1,?)')
        .run(ingredientId, restaurantId, p.ingredient, 'kg', 'Ingrediente demo gerado pelo agente diário.');

      await db
        .prepare("INSERT INTO recipe_items (id, restaurant_id, product_id, ingredient_id, option_group, quantity, kind, extra_price) VALUES (?,?,?,?,'base',0.25,'fixed',0)")
        .run(randomUUID(), restaurantId, productId, ingredientId);

      const imgs = media.productImages?.[idx] || [];
      for (let sort = 0; sort < imgs.length; sort++) {
        const img = imgs[sort];
        if (!img?.url) continue;
        await insertFilteredRow(db, 'product_images', productImageCols, {
          id: randomUUID(),
          restaurant_id: restaurantId,
          product_id: productId,
          image_url: img.url,
          image_type: 'official',
          moderation_status: 'approved',
          sort_order: sort,
          is_primary: sort === 0 ? 1 : 0,
          media_type: 'image'
        });
      }
    }

    if (slot.optionGroup && categoryMap.has(slot.optionGroup.category)) {
      const groupId = randomUUID();
      await db
        .prepare('INSERT INTO product_option_groups (id, restaurant_id, category_id, name, required, sort_order) VALUES (?,?,?,?,0,0)')
        .run(groupId, restaurantId, categoryMap.get(slot.optionGroup.category), slot.optionGroup.name);
      for (const val of slot.optionGroup.values) {
        await db
          .prepare('INSERT INTO product_option_values (id, group_id, name, description, price_delta_pyg, sort_order, active) VALUES (?,?,?,?,?,?,1)')
          .run(randomUUID(), groupId, val.name, val.description, val.priceDeltaPyg, val.sortOrder);
      }
    }

    await db
      .prepare("INSERT OR REPLACE INTO automation_runs (run_date, restaurant_id, slot_index, region_group, execution_id, status, error_message) VALUES (?,?,?,?,?,'ok',NULL)")
      .run(dateKey, restaurantId, slot.slotIndex, slot.regionGroup, executionId);
  });

  return {
    action: 'created',
    dateKey,
    executionId,
    restaurantId,
    slotIndex: slot.slotIndex,
    slotNumber: slot.slotNumber,
    totalQuota: MAX_DEMO_RESTAURANTS,
    regionGroup: slot.regionGroup,
    country: slot.country,
    city: slot.city,
    neighborhood: slot.neighborhood,
    name: slot.name,
    slug: slot.slug,
    currencyCode: slot.currencyCode,
    currencyLabel: slot.currencyCode === 'BRL' ? 'Real (R$)' : 'Guarani (GS)',
    timezone: slot.timezone,
    areasCount: slot.areas.length,
    tablesCount: slot.tables.length,
    waitersCount: waiters.length,
    waiters: waiters.map(w => ({
      name: w.name,
      code: w.code,
      defaultCommissionPct: w.defaultCommissionPct
    })),
    productsCount: slot.products.length,
    galleryCount: media.galleryImages.length,
    repairedDemoRestaurants,
    repairedDemoWaiters,
    repairedDemoDrinks,
    sourcesSummary: media.sourcesSummary || {}
  };
}
