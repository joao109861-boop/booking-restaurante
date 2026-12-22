import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_WAITERS_PER_RESTAURANT,
  DEFAULT_WAITER_COMMISSION_PCT,
  MAX_DEMO_RESTAURANTS,
  RESTAURANT_SLOTS,
  WAITER_NAME_POOLS,
  generateRandomFictionalWaiters,
  getCatalogSummary,
  getRestaurantSlot
} from '../lib/agents/restaurant-catalog.js';
import {
  ensureAutomationRunsTable,
  ensureWaitersTable,
  repairLegacyDemoWaiters,
  runDailyRestaurantJob
} from '../lib/agents/daily-restaurant-job.js';
import { POST as schedulePostHandler } from '../api/schedules/daily-restaurant.js';

function createAsyncSqliteAdapter() {
  const localDb = new DatabaseSync(':memory:');
  localDb.exec('PRAGMA foreign_keys = ON;');
  let inTx = false;

  const adapter = {
    async exec(sql) {
      localDb.exec(sql);
    },
    prepare(sql) {
      const stmt = localDb.prepare(sql);
      return {
        async get(...args) { return stmt.get(...args); },
        async all(...args) { return stmt.all(...args); },
        async run(...args) {
          const res = stmt.run(...args);
          return {
            changes: Number(res.changes || 0),
            lastInsertRowid: res.lastInsertRowid != null ? Number(res.lastInsertRowid) : 0
          };
        }
      };
    },
    async transaction(fn) {
      if (inTx) return fn();
      inTx = true;
      localDb.exec('BEGIN');
      try {
        const result = await fn();
        localDb.exec('COMMIT');
        return result;
      } catch (err) {
        try { localDb.exec('ROLLBACK'); } catch {}
        throw err;
      } finally {
        inTx = false;
      }
    }
  };

  adapter.exec(`
    CREATE TABLE restaurants (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      legal_name TEXT,
      phone TEXT,
      social_url TEXT,
      address TEXT,
      city TEXT,
      neighborhood TEXT,
      country_code TEXT,
      country TEXT,
      street TEXT,
      street_number TEXT,
      formatted_address TEXT,
      location_confirmed INTEGER DEFAULT 0,
      lat REAL,
      lng REAL,
      price_range INTEGER CHECK(price_range BETWEEN 1 AND 4),
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','paused')),
      timezone TEXT NOT NULL DEFAULT 'America/Asuncion',
      currency_code TEXT NOT NULL DEFAULT 'PYG',
      layout_image_url TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE cuisines (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE
    );
    CREATE TABLE restaurant_cuisines (
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      cuisine_id TEXT NOT NULL REFERENCES cuisines(id),
      PRIMARY KEY(restaurant_id, cuisine_id)
    );
    CREATE TABLE restaurant_hours (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      weekday INTEGER NOT NULL CHECK(weekday BETWEEN 1 AND 7),
      opens_at TEXT,
      closes_at TEXT,
      is_closed INTEGER NOT NULL DEFAULT 0 CHECK(is_closed IN (0,1)),
      notes TEXT,
      UNIQUE(restaurant_id, weekday, opens_at)
    );
    CREATE TABLE dining_areas (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('indoor','outdoor','terrace')),
      climate_controlled INTEGER NOT NULL DEFAULT 0,
      heated INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      UNIQUE(restaurant_id, name),
      UNIQUE(id, restaurant_id)
    );
    CREATE TABLE table_types (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      shape TEXT NOT NULL,
      height TEXT NOT NULL,
      seat_count INTEGER NOT NULL,
      baby_seat_count INTEGER NOT NULL DEFAULT 0,
      icon_key TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE restaurant_tables (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      area_id TEXT NOT NULL,
      table_code TEXT NOT NULL,
      table_type_id TEXT,
      capacity_min INTEGER NOT NULL DEFAULT 1,
      capacity_max INTEGER NOT NULL,
      accessible INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      layout_x REAL,
      layout_y REAL,
      notes TEXT,
      climate_controlled INTEGER NOT NULL DEFAULT 0,
      heated INTEGER NOT NULL DEFAULT 0,
      allows_grouping INTEGER NOT NULL DEFAULT 1,
      current_status TEXT NOT NULL DEFAULT 'available',
      qr_code_token TEXT,
      UNIQUE(restaurant_id, table_code),
      FOREIGN KEY(area_id, restaurant_id) REFERENCES dining_areas(id, restaurant_id)
    );
    CREATE TABLE restaurant_media (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      media_url TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'image',
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE product_categories (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      UNIQUE(restaurant_id, name),
      UNIQUE(id, restaurant_id)
    );
    CREATE TABLE products (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      category_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      price REAL NOT NULL,
      currency_code TEXT NOT NULL DEFAULT 'PYG',
      preparation_time_target_min INTEGER,
      prep_time_calibrated_min REAL,
      prep_time_initial_min REAL,
      prep_time_samples_count INTEGER NOT NULL DEFAULT 0,
      prep_time_last_calibrated_at TEXT,
      availability_status TEXT NOT NULL DEFAULT 'available',
      active INTEGER NOT NULL DEFAULT 1,
      UNIQUE(id, restaurant_id),
      FOREIGN KEY(category_id, restaurant_id) REFERENCES product_categories(id, restaurant_id)
    );
    CREATE TABLE ingredients (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      unit TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      UNIQUE(restaurant_id, name),
      UNIQUE(id, restaurant_id)
    );
    CREATE TABLE recipe_items (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL,
      ingredient_id TEXT NOT NULL,
      option_group TEXT,
      quantity REAL NOT NULL,
      kind TEXT NOT NULL DEFAULT 'fixed',
      extra_price REAL NOT NULL DEFAULT 0
    );
    CREATE TABLE product_images (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL,
      image_url TEXT NOT NULL,
      image_type TEXT NOT NULL DEFAULT 'official',
      moderation_status TEXT NOT NULL DEFAULT 'pending',
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_primary INTEGER NOT NULL DEFAULT 0,
      media_type TEXT NOT NULL DEFAULT 'image'
    );
    CREATE TABLE product_option_groups (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      category_id TEXT NOT NULL,
      name TEXT NOT NULL,
      required INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      UNIQUE(restaurant_id, category_id, name)
    );
    CREATE TABLE product_option_values (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES product_option_groups(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      price_delta_pyg REAL NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      UNIQUE(group_id, name)
    );
  `);

  const cuisines = [
    'Parrilla e carnes', 'Pizzaria', 'Culinária brasileira', 'Culinária paraguaia',
    'Peixes e frutos do mar', 'Italiana', 'Japonesa', 'Hamburgueria',
    'Vegetariana', 'Cafeteria e padaria', 'Bar e petiscos', 'Internacional', 'Outros'
  ];
  for (const name of cuisines) {
    localDb.prepare('INSERT INTO cuisines (id, name, slug) VALUES (?, ?, ?)').run(
      randomUUID(),
      name,
      name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')
    );
  }

  const tableTypeSeeds = [
    ['Redonda Alta - 2 assentos', 'round', 'high', 2, 'round-high-2'],
    ['Redonda Alta - 4 assentos', 'round', 'high', 4, 'round-high-4'],
    ['Redonda - 2 assentos', 'round', 'standard', 2, 'round-2'],
    ['Redonda - 4 assentos', 'round', 'standard', 4, 'round-4'],
    ['Redonda - 6 assentos', 'round', 'standard', 6, 'round-6'],
    ['Quadrada - 2 assentos', 'square', 'standard', 2, 'square-2'],
    ['Quadrada - 4 assentos', 'square', 'standard', 4, 'square-4'],
    ['Quadrada - 6 assentos', 'square', 'standard', 6, 'square-6']
  ];
  for (const [name, shape, height, seats, icon] of tableTypeSeeds) {
    localDb.prepare('INSERT INTO table_types (id, name, shape, height, seat_count, icon_key, active) VALUES (?, ?, ?, ?, ?, ?, 1)')
      .run(randomUUID(), name, shape, height, seats, icon);
  }

  return adapter;
}

async function mockMediaResolver(slotSpec) {
  const base = `https://images.example.org/${slotSpec.slug}`;
  const productImages = {};
  slotSpec.products.forEach((p, idx) => {
    productImages[idx] = [{
      url: `${base}/dish-${idx + 1}.jpg`,
      provider: 'openverse',
      license: 'cc-by-4.0',
      title: p.name
    }];
  });
  return {
    layoutImage: { url: `${base}/layout.jpg`, provider: 'openverse', license: 'cc-by-4.0', title: 'layout' },
    galleryImages: [0, 1, 2].map(i => ({ url: `${base}/gallery-${i + 1}.jpg`, provider: 'openverse', license: 'cc-by-4.0', title: `ambient-${i + 1}` })),
    productImages,
    sourcesSummary: { openverse: 12 }
  };
}

test('catálogo possui 30 slots (10 Assunção, 10 Paraguai, 10 Brasil) intercalados e cota máxima de 25 demo', () => {
  const summary = getCatalogSummary();
  assert.equal(MAX_DEMO_RESTAURANTS, 25);
  assert.equal(summary.total, 30);
  assert.deepEqual(summary.byRegion, { asuncion: 10, paraguay: 10, brazil: 10 });
  assert.deepEqual(RESTAURANT_SLOTS.slice(0, 6).map(s => s.regionGroup), [
    'asuncion', 'paraguay', 'brazil', 'asuncion', 'paraguay', 'brazil'
  ]);

  const names = new Set();
  const slugs = new Set();
  const coords = new Set();
  for (let i = 0; i < 30; i++) {
    const slot = getRestaurantSlot(i);
    assert.ok(!names.has(slot.name), `Nome duplicado: ${slot.name}`);
    assert.ok(!slugs.has(slot.slug), `Slug duplicado: ${slot.slug}`);
    assert.ok(!coords.has(`${slot.lat},${slot.lng}`), `Coord duplicada: ${slot.lat},${slot.lng}`);
    names.add(slot.name);
    slugs.add(slot.slug);
    coords.add(`${slot.lat},${slot.lng}`);

    if (slot.country === 'BR') {
      assert.equal(slot.currencyCode, 'BRL');
      assert.equal(slot.timezone, 'America/Sao_Paulo');
    } else {
      assert.equal(slot.currencyCode, 'PYG');
      assert.equal(slot.timezone, 'America/Asuncion');
    }
  }
});

test('dryRun retorna prévia sem alterar o banco de dados', async () => {
  const db = createAsyncSqliteAdapter();
  const res = await runDailyRestaurantJob({
    db,
    dateKey: '2026-12-13',
    dryRun: true,
    mediaResolver: mockMediaResolver
  });

  assert.equal(res.action, 'dry_run');
  assert.equal(res.slotIndex, 0);
  assert.equal(res.regionGroup, 'asuncion');
  assert.equal(res.currencyCode, 'PYG');
  assert.equal(res.waitersCount, DEFAULT_WAITERS_PER_RESTAURANT);
  assert.equal(res.waitersPreview.length, 5);
  assert.deepEqual(res.waitersPreview.map(w => w.code), ['G01', 'G02', 'G03', 'G04', 'G05']);
  assert.ok(res.waitersPreview.every(w => w.defaultCommissionPct === DEFAULT_WAITER_COMMISSION_PCT));

  const count = await db.prepare('SELECT COUNT(*) AS c FROM restaurants').get();
  assert.equal(count.c, 0);
  const waitersTable = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='waiters'").get();
  assert.equal(waitersTable, undefined);
});

test('execução sequencial cria Dia 1 Assunção (PYG), Dia 2 Paraguai (PYG) e Dia 3 Brasil (BRL) com estrutura completa', async () => {
  const db = createAsyncSqliteAdapter();

  const r1 = await runDailyRestaurantJob({ db, dateKey: '2026-12-14', executionId: 'exec-1', mediaResolver: mockMediaResolver });
  const r2 = await runDailyRestaurantJob({ db, dateKey: '2026-12-16', executionId: 'exec-2', mediaResolver: mockMediaResolver });
  const r3 = await runDailyRestaurantJob({ db, dateKey: '2026-12-18', executionId: 'exec-3', mediaResolver: mockMediaResolver });

  assert.equal(r1.action, 'created');
  assert.equal(r1.regionGroup, 'asuncion');
  assert.equal(r1.city, 'Assunção');
  assert.equal(r1.currencyCode, 'PYG');

  assert.equal(r2.action, 'created');
  assert.equal(r2.regionGroup, 'paraguay');
  assert.notEqual(r2.city, 'Assunção');
  assert.equal(r2.currencyCode, 'PYG');

  assert.equal(r3.action, 'created');
  assert.equal(r3.regionGroup, 'brazil');
  assert.equal(r3.country, 'BR');
  assert.equal(r3.currencyCode, 'BRL');
  assert.equal(r3.timezone, 'America/Sao_Paulo');

  for (const r of [r1, r2, r3]) {
    const rest = await db.prepare('SELECT * FROM restaurants WHERE id=?').get(r.restaurantId);
    assert.equal(rest.status, 'published');
    assert.ok(rest.layout_image_url.startsWith('https://'));

    const cuisines = await db.prepare('SELECT COUNT(*) AS c FROM restaurant_cuisines WHERE restaurant_id=?').get(r.restaurantId);
    const hours = await db.prepare('SELECT COUNT(*) AS c FROM restaurant_hours WHERE restaurant_id=?').get(r.restaurantId);
    const areas = await db.prepare('SELECT COUNT(*) AS c FROM dining_areas WHERE restaurant_id=?').get(r.restaurantId);
    const tables = await db.prepare('SELECT COUNT(*) AS c FROM restaurant_tables WHERE restaurant_id=?').get(r.restaurantId);
    const media = await db.prepare('SELECT COUNT(*) AS c FROM restaurant_media WHERE restaurant_id=?').get(r.restaurantId);
    const cats = await db.prepare('SELECT COUNT(*) AS c FROM product_categories WHERE restaurant_id=?').get(r.restaurantId);
    const prods = await db.prepare('SELECT COUNT(*) AS c FROM products WHERE restaurant_id=?').get(r.restaurantId);
    const ings = await db.prepare('SELECT COUNT(*) AS c FROM ingredients WHERE restaurant_id=?').get(r.restaurantId);
    const recipes = await db.prepare('SELECT COUNT(*) AS c FROM recipe_items WHERE restaurant_id=?').get(r.restaurantId);
    const prodImgs = await db.prepare("SELECT COUNT(*) AS c FROM product_images WHERE restaurant_id=? AND moderation_status='approved'").get(r.restaurantId);
    const optGroups = await db.prepare('SELECT COUNT(*) AS c FROM product_option_groups WHERE restaurant_id=?').get(r.restaurantId);
    const optVals = await db.prepare('SELECT COUNT(*) AS c FROM product_option_values WHERE group_id IN (SELECT id FROM product_option_groups WHERE restaurant_id=?)').get(r.restaurantId);

    assert.equal(cuisines.c, 2);
    assert.ok(hours.c >= 6);
    assert.ok(areas.c >= 2 && areas.c <= 3, `Esperado 2..3 áreas, obtido ${areas.c}`);
    assert.ok(tables.c >= 4 && tables.c <= 6, `Esperado 4..6 mesas, obtido ${tables.c}`);
    assert.equal(media.c, 3);
    assert.equal(cats.c, 3);
    assert.equal(prods.c, 8);
    assert.equal(ings.c, 8);
    assert.equal(recipes.c, 8);
    assert.equal(prodImgs.c, 8);
    assert.equal(optGroups.c, 1);
    assert.equal(optVals.c, 2);

    const tableRows = await db.prepare('SELECT * FROM restaurant_tables WHERE restaurant_id=?').all(r.restaurantId);
    assert.ok(tableRows.some(t => t.accessible === 1));
    assert.ok(tableRows.some(t => t.climate_controlled === 1));
    assert.ok(tableRows.some(t => t.climate_controlled === 0));
    assert.ok(tableRows.some(t => t.allows_grouping === 1));
    assert.ok(tableRows.some(t => t.allows_grouping === 0));
    assert.ok(tableRows.every(t => t.layout_x >= 12 && t.layout_x <= 88 && t.layout_y >= 18 && t.layout_y <= 86));
    assert.ok(tableRows.every(t => typeof t.qr_code_token === 'string' && t.qr_code_token.length > 0));
    assert.ok(tableRows.every(t => t.current_status === 'available'));

    assert.equal(r.waitersCount, 5);
    assert.equal(r.waiters.length, 5);
    const waiterRows = await db.prepare('SELECT * FROM waiters WHERE restaurant_id=? ORDER BY code').all(r.restaurantId);
    assert.equal(waiterRows.length, 5);
    assert.deepEqual(waiterRows.map(w => w.code), ['G01', 'G02', 'G03', 'G04', 'G05']);
    assert.ok(waiterRows.every(w => w.active === 1));
    assert.ok(waiterRows.every(w => w.default_commission_pct === 2));
    assert.ok(waiterRows.every(w => w.email === null));
    assert.ok(waiterRows.every(w => w.phone === null));

    const fullNames = new Set(waiterRows.map(w => w.name.toLowerCase()));
    const firstNames = new Set(waiterRows.map(w => w.name.split(' ')[0].toLowerCase()));
    assert.equal(fullNames.size, 5, 'Nomes completos dos garçons devem ser únicos');
    assert.equal(firstNames.size, 5, 'Primeiros nomes dos garçons devem ser únicos');

    const poolKey = r.country === 'BR' ? 'BR' : 'PY';
    const allowedFirst = new Set(WAITER_NAME_POOLS[poolKey].firstNames);
    const allowedLast = new Set(WAITER_NAME_POOLS[poolKey].lastNames);
    for (const w of waiterRows) {
      const [first, ...restParts] = w.name.split(' ');
      const last = restParts.join(' ');
      assert.ok(allowedFirst.has(first), `Primeiro nome fora do pool ${poolKey}: ${first}`);
      assert.ok(allowedLast.has(last), `Sobrenome fora do pool ${poolKey}: ${last}`);
    }
  }
});

test('idempotência bloqueia mesma data e mesmo executionId duplicado', async () => {
  const db = createAsyncSqliteAdapter();

  const created = await runDailyRestaurantJob({
    db,
    dateKey: '2026-12-20',
    executionId: 'exec-unique-1',
    mediaResolver: mockMediaResolver
  });
  assert.equal(created.action, 'created');

  const sameDate = await runDailyRestaurantJob({
    db,
    dateKey: '2026-12-20',
    executionId: 'exec-unique-2',
    mediaResolver: mockMediaResolver
  });
  assert.equal(sameDate.action, 'skipped');
  assert.equal(sameDate.reason, 'already_ran_today');

  const sameExec = await runDailyRestaurantJob({
    db,
    dateKey: '2026-12-21',
    executionId: 'exec-unique-1',
    mediaResolver: mockMediaResolver
  });
  assert.equal(sameExec.action, 'skipped');
  assert.equal(sameExec.reason, 'duplicate_execution');

  const total = await db.prepare('SELECT COUNT(*) AS c FROM restaurants').get();
  assert.equal(total.c, 1);
});

test('respeita intervalo mínimo de 48h (2 dias) e retenta em caso de falha ou ignora com force', async () => {
  const db = createAsyncSqliteAdapter();

  const day1 = await runDailyRestaurantJob({
    db,
    dateKey: '2027-03-01',
    executionId: 'exec-48h-1',
    mediaResolver: mockMediaResolver
  });
  assert.equal(day1.action, 'created');

  const day2 = await runDailyRestaurantJob({
    db,
    dateKey: '2027-03-02',
    executionId: 'exec-48h-2',
    mediaResolver: mockMediaResolver
  });
  assert.equal(day2.action, 'skipped');
  assert.equal(day2.reason, 'interval_not_elapsed');
  assert.equal(day2.daysElapsed, 1);
  assert.equal(day2.nextEligibleDate, '2027-03-03');

  const day3 = await runDailyRestaurantJob({
    db,
    dateKey: '2027-03-03',
    executionId: 'exec-48h-3',
    mediaResolver: mockMediaResolver
  });
  assert.equal(day3.action, 'created');

  // Registra uma execução falha no dia 2027-03-05 -> não deve bloquear o dia 2027-03-06
  await db.prepare("INSERT INTO automation_runs (run_date, restaurant_id, status, error_message) VALUES ('2027-03-05', 'err-id', 'error', 'Falha simulada')").run();
  const dayAfterFail = await runDailyRestaurantJob({
    db,
    dateKey: '2027-03-06',
    executionId: 'exec-48h-retry',
    mediaResolver: mockMediaResolver
  });
  assert.equal(dayAfterFail.action, 'created');

  // force: true ignora o cooldown de 48h
  const forcedNextDay = await runDailyRestaurantJob({
    db,
    dateKey: '2027-03-07',
    executionId: 'exec-48h-force',
    force: true,
    mediaResolver: mockMediaResolver
  });
  assert.equal(forcedNextDay.action, 'created');
});

test('respeita a cota exata de 25 restaurantes e interrompe na 26ª execução', async () => {
  const db = createAsyncSqliteAdapter();
  const baseDate = new Date('2027-01-01T12:00:00Z');

  for (let i = 0; i < 25; i++) {
    const d = new Date(baseDate.getTime() + i * 2 * 86400000).toISOString().slice(0, 10);
    const res = await runDailyRestaurantJob({
      db,
      dateKey: d,
      executionId: `exec-batch-${i + 1}`,
      mediaResolver: mockMediaResolver
    });
    assert.equal(res.action, 'created');
    assert.equal(res.slotIndex, i);
  }

  const twentySixth = await runDailyRestaurantJob({
    db,
    dateKey: '2027-04-15',
    executionId: 'exec-batch-26',
    mediaResolver: mockMediaResolver
  });
  assert.equal(twentySixth.action, 'skipped');
  assert.equal(twentySixth.reason, 'quota_reached');
  assert.equal(twentySixth.totalQuota, 25);

  const totalCreated = await db.prepare('SELECT COUNT(*) AS c FROM restaurants').get();
  assert.equal(totalCreated.c, 25);
});

test('ensureAutomationRunsTable migra tabela legada preservando registros anteriores', async () => {
  const db = createAsyncSqliteAdapter();
  await db.exec(`
    CREATE TABLE automation_runs (
      run_date TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO automation_runs (run_date, restaurant_id) VALUES ('2026-12-10', 'legacy-rest-1');
  `);

  await ensureAutomationRunsTable(db);
  const cols = await db.prepare('PRAGMA table_info(automation_runs)').all();
  const names = new Set(cols.map(c => c.name));
  for (const expected of ['slot_index', 'region_group', 'execution_id', 'status', 'error_message']) {
    assert.ok(names.has(expected), `Coluna ausente após migração: ${expected}`);
  }

  const legacyRow = await db.prepare('SELECT * FROM automation_runs WHERE run_date=?').get('2026-12-10');
  assert.equal(legacyRow.restaurant_id, 'legacy-rest-1');
  assert.equal(legacyRow.status, 'ok');
});

test('handler privado do Vercel Schedules rejeita chamadas diretas sem cabeçalhos CloudEvent', async () => {
  const response = await schedulePostHandler(
    new Request('https://restaurante-eight-kappa.vercel.app/api/schedules/daily-restaurant', { method: 'POST' })
  );
  assert.ok(response.status >= 400 && response.status < 500, `Esperado erro 4xx, recebido ${response.status}`);
});

test('todos os 30 slots respeitam 4..6 mesas, variedade completa, escala 0..100 e distância mínima', () => {
  for (let i = 0; i < 30; i++) {
    const slot = getRestaurantSlot(i);
    assert.ok(slot.areas.length >= 2 && slot.areas.length <= 3, `Slot ${i}: areas=${slot.areas.length}`);
    assert.ok(slot.tables.length >= 4 && slot.tables.length <= 6, `Slot ${i}: tables=${slot.tables.length}`);

    const types = slot.tables.map(t => t.tableTypeName);
    assert.ok(types.some(n => n.startsWith('Quadrada -')), `Slot ${i} sem Quadrada`);
    assert.ok(types.some(n => n.startsWith('Redonda -')), `Slot ${i} sem Redonda`);
    assert.ok(types.some(n => n.startsWith('Redonda Alta -')), `Slot ${i} sem Redonda Alta`);

    const maxCaps = slot.tables.map(t => t.capacityMax);
    assert.ok(maxCaps.includes(2), `Slot ${i} sem mesa 2 lugares`);
    assert.ok(maxCaps.includes(4), `Slot ${i} sem mesa 4 lugares`);
    assert.ok(maxCaps.includes(8), `Slot ${i} sem mesa 8 lugares`);

    assert.ok(slot.tables.some(t => t.climateControlled === 1), `Slot ${i} sem mesa climatizada`);
    assert.ok(slot.tables.some(t => t.climateControlled === 0), `Slot ${i} sem mesa não climatizada`);
    assert.ok(slot.tables.some(t => t.accessible === 1), `Slot ${i} sem mesa acessível`);
    assert.ok(slot.tables.some(t => t.allowsGrouping === 1), `Slot ${i} sem junção`);
    assert.ok(slot.tables.some(t => t.allowsGrouping === 0), `Slot ${i} sem mesa fixa`);

    for (let a = 0; a < slot.tables.length; a++) {
      const ta = slot.tables[a];
      assert.ok(ta.layoutX >= 12 && ta.layoutX <= 88, `Slot ${i} X fora: ${ta.layoutX}`);
      assert.ok(ta.layoutY >= 18 && ta.layoutY <= 86, `Slot ${i} Y fora: ${ta.layoutY}`);
      assert.ok(!(ta.layoutX > 74 && ta.layoutY < 22), `Slot ${i} sobrepõe controle de zoom`);

      for (let b = a + 1; b < slot.tables.length; b++) {
        const tb = slot.tables[b];
        const dist = Math.hypot(ta.layoutX - tb.layoutX, ta.layoutY - tb.layoutY);
        assert.ok(dist >= 16, `Slot ${i} distância insuficiente (${dist.toFixed(1)}) entre ${ta.tableCode} e ${tb.tableCode}`);
      }
    }
  }
});

test('repairLegacyDemoTableLayouts corrige restaurante legado (0..1) automaticamente durante runDailyRestaurantJob sem duplicar', async () => {
  const db = createAsyncSqliteAdapter();
  const restId = randomUUID();
  const areaId = randomUUID();
  const tt = await db.prepare("SELECT id FROM table_types WHERE name='Quadrada - 4 assentos'").get();

  await db.prepare(`
    INSERT INTO restaurants (id, slug, name, legal_name, city, neighborhood, lat, lng, status, timezone, currency_code)
    VALUES (?, 'brava-parrilla-fogo-assuncao-demo-01', 'Brava Parrilla & Fogo', 'Brava Demo S.R.L.', 'Assunção', 'Villa Morra', -25.2918, -57.5814, 'published', 'America/Asuncion', 'PYG')
  `).run(restId);
  await db.prepare(`
    INSERT INTO dining_areas (id, restaurant_id, name, kind, climate_controlled, heated, active)
    VALUES (?, ?, 'Salão Principal', 'indoor', 1, 0, 1)
  `).run(areaId, restId);
  await db.prepare(`
    INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, table_type_id, capacity_min, capacity_max, active, layout_x, layout_y)
    VALUES (?, ?, ?, 'Mesa 01', ?, 1, 4, 1, 0.22, 0.28)
  `).run(randomUUID(), restId, areaId, tt.id);
  await db.prepare(`
    INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, table_type_id, capacity_min, capacity_max, active, layout_x, layout_y)
    VALUES (?, ?, ?, 'Mesa 02', ?, 1, 4, 1, 0.45, 0.78)
  `).run(randomUUID(), restId, areaId, tt.id);

  await ensureAutomationRunsTable(db);
  await db.prepare(`
    INSERT INTO automation_runs (run_date, restaurant_id, slot_index, region_group, execution_id, status)
    VALUES ('2026-12-13', ?, 0, 'asuncion', 'exec-old-1', 'ok')
  `).run(restId);

  const firstRun = await runDailyRestaurantJob({
    db,
    dateKey: '2026-12-13',
    executionId: 'exec-repair-1',
    mediaResolver: mockMediaResolver
  });
  assert.equal(firstRun.action, 'skipped');
  assert.equal(firstRun.reason, 'already_ran_today');
  assert.equal(firstRun.repairedDemoRestaurants.length, 1);
  assert.equal(firstRun.repairedDemoRestaurants[0].mode, 'rebuilt');
  assert.equal(firstRun.repairedDemoRestaurants[0].tablesCount, 4);
  assert.equal(firstRun.repairedDemoWaiters.length, 1);
  assert.equal(firstRun.repairedDemoWaiters[0].waitersCount, 5);

  const repairedTables = await db.prepare('SELECT * FROM restaurant_tables WHERE restaurant_id=? ORDER BY table_code').all(restId);
  assert.equal(repairedTables.length, 4);
  assert.ok(repairedTables.every(t => t.layout_x >= 12 && t.layout_x <= 88 && t.layout_y >= 18 && t.layout_y <= 86));
  assert.ok(repairedTables.some(t => t.accessible === 1));

  const repairedWaiters = await db.prepare('SELECT * FROM waiters WHERE restaurant_id=? ORDER BY code').all(restId);
  assert.equal(repairedWaiters.length, 5);
  assert.deepEqual(repairedWaiters.map(w => w.code), ['G01', 'G02', 'G03', 'G04', 'G05']);

  // Idempotente na chamada seguinte
  const secondRun = await runDailyRestaurantJob({
    db,
    dateKey: '2026-12-13',
    executionId: 'exec-repair-2',
    mediaResolver: mockMediaResolver
  });
  assert.equal(secondRun.repairedDemoRestaurants.length, 0);
  assert.equal(secondRun.repairedDemoWaiters.length, 0);
});

test('generateRandomFictionalWaiters gera nomes únicos adaptados ao país e com aleatoriedade', () => {
  for (const country of ['PY', 'BR']) {
    const allowedFirst = new Set(WAITER_NAME_POOLS[country].firstNames);
    const allowedLast = new Set(WAITER_NAME_POOLS[country].lastNames);
    const signatures = new Set();

    for (let run = 0; run < 10; run++) {
      const waiters = generateRandomFictionalWaiters(country, 5);
      assert.equal(waiters.length, 5);
      assert.deepEqual(waiters.map(w => w.code), ['G01', 'G02', 'G03', 'G04', 'G05']);
      assert.ok(waiters.every(w => w.defaultCommissionPct === 2));
      assert.ok(waiters.every(w => w.email === null));
      assert.ok(waiters.every(w => w.phone === null));

      const fullNames = new Set(waiters.map(w => w.name.toLowerCase()));
      const firstNames = new Set(waiters.map(w => w.name.split(' ')[0].toLowerCase()));
      assert.equal(fullNames.size, 5);
      assert.equal(firstNames.size, 5);

      for (const w of waiters) {
        const [first, ...restParts] = w.name.split(' ');
        const last = restParts.join(' ');
        assert.ok(allowedFirst.has(first), `Primeiro nome fora do pool ${country}: ${first}`);
        assert.ok(allowedLast.has(last), `Sobrenome fora do pool ${country}: ${last}`);
      }

      signatures.add(waiters.map(w => w.name).join('|'));
    }

    assert.ok(signatures.size > 1, `Esperada variação aleatória para ${country}`);
  }
});

test('repairLegacyDemoWaiters preenche apenas restaurantes demo sem garçons e é idempotente', async () => {
  const db = createAsyncSqliteAdapter();
  await ensureWaitersTable(db);

  const demoPyId = randomUUID();
  const demoBrId = randomUUID();
  const demoWithWaiterId = randomUUID();
  const nonDemoId = randomUUID();

  await db.prepare(`
    INSERT INTO restaurants (id, slug, name, country_code, currency_code, status)
    VALUES (?, 'parrilla-legada-demo-01', 'Parrilla Legada', 'PY', 'PYG', 'published')
  `).run(demoPyId);
  await db.prepare(`
    INSERT INTO restaurants (id, slug, name, country_code, currency_code, status)
    VALUES (?, 'cantina-legada-demo-02', 'Cantina Legada', 'BR', 'BRL', 'published')
  `).run(demoBrId);
  await db.prepare(`
    INSERT INTO restaurants (id, slug, name, country_code, currency_code, status)
    VALUES (?, 'bistro-com-garcom-demo-03', 'Bistro com Garçom', 'PY', 'PYG', 'published')
  `).run(demoWithWaiterId);
  await db.prepare(`
    INSERT INTO restaurants (id, slug, name, country_code, currency_code, status)
    VALUES (?, 'restaurante-real-cliente', 'Restaurante Real', 'BR', 'BRL', 'published')
  `).run(nonDemoId);

  await db.prepare(`
    INSERT INTO waiters (id, restaurant_id, name, code, active, default_commission_pct)
    VALUES (?, ?, 'Garçom Manual', 'G99', 1, 5)
  `).run(randomUUID(), demoWithWaiterId);

  const repaired = await repairLegacyDemoWaiters(db);
  assert.equal(repaired.length, 2);
  assert.deepEqual(
    repaired.map(r => r.restaurantId).sort(),
    [demoPyId, demoBrId].sort()
  );

  const pyWaiters = await db.prepare('SELECT * FROM waiters WHERE restaurant_id=? ORDER BY code').all(demoPyId);
  const brWaiters = await db.prepare('SELECT * FROM waiters WHERE restaurant_id=? ORDER BY code').all(demoBrId);
  const existingWaiters = await db.prepare('SELECT * FROM waiters WHERE restaurant_id=?').all(demoWithWaiterId);
  const nonDemoWaiters = await db.prepare('SELECT * FROM waiters WHERE restaurant_id=?').all(nonDemoId);

  assert.equal(pyWaiters.length, 5);
  assert.equal(brWaiters.length, 5);
  assert.equal(existingWaiters.length, 1);
  assert.equal(existingWaiters[0].name, 'Garçom Manual');
  assert.equal(nonDemoWaiters.length, 0);

  const pyFirstAllowed = new Set(WAITER_NAME_POOLS.PY.firstNames);
  const brFirstAllowed = new Set(WAITER_NAME_POOLS.BR.firstNames);
  assert.ok(pyWaiters.every(w => pyFirstAllowed.has(w.name.split(' ')[0])));
  assert.ok(brWaiters.every(w => brFirstAllowed.has(w.name.split(' ')[0])));

  const secondRepair = await repairLegacyDemoWaiters(db);
  assert.deepEqual(secondRepair, []);
});
