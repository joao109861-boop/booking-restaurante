import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  MAX_DEMO_RESTAURANTS,
  RESTAURANT_SLOTS,
  getCatalogSummary,
  getRestaurantSlot
} from '../lib/agents/restaurant-catalog.js';
import {
  ensureAutomationRunsTable,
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

test('catálogo possui exatamente 30 slots (10 Assunção, 10 Paraguai, 10 Brasil) intercalados e únicos', () => {
  const summary = getCatalogSummary();
  assert.equal(MAX_DEMO_RESTAURANTS, 30);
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

  const count = await db.prepare('SELECT COUNT(*) AS c FROM restaurants').get();
  assert.equal(count.c, 0);
});

test('execução sequencial cria Dia 1 Assunção (PYG), Dia 2 Paraguai (PYG) e Dia 3 Brasil (BRL) com estrutura completa', async () => {
  const db = createAsyncSqliteAdapter();

  const r1 = await runDailyRestaurantJob({ db, dateKey: '2026-12-14', executionId: 'exec-1', mediaResolver: mockMediaResolver });
  const r2 = await runDailyRestaurantJob({ db, dateKey: '2026-12-15', executionId: 'exec-2', mediaResolver: mockMediaResolver });
  const r3 = await runDailyRestaurantJob({ db, dateKey: '2026-12-16', executionId: 'exec-3', mediaResolver: mockMediaResolver });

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
    assert.equal(areas.c, 2);
    assert.equal(tables.c, 8);
    assert.equal(media.c, 3);
    assert.equal(cats.c, 3);
    assert.equal(prods.c, 8);
    assert.equal(ings.c, 8);
    assert.equal(recipes.c, 8);
    assert.equal(prodImgs.c, 8);
    assert.equal(optGroups.c, 1);
    assert.equal(optVals.c, 2);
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

test('respeita a cota exata de 30 restaurantes e interrompe na 31ª execução', async () => {
  const db = createAsyncSqliteAdapter();
  const baseDate = new Date('2027-01-01T12:00:00Z');

  for (let i = 0; i < 30; i++) {
    const d = new Date(baseDate.getTime() + i * 86400000).toISOString().slice(0, 10);
    const res = await runDailyRestaurantJob({
      db,
      dateKey: d,
      executionId: `exec-batch-${i + 1}`,
      mediaResolver: mockMediaResolver
    });
    assert.equal(res.action, 'created');
    assert.equal(res.slotIndex, i);
  }

  const thirtyFirst = await runDailyRestaurantJob({
    db,
    dateKey: '2027-02-15',
    executionId: 'exec-batch-31',
    mediaResolver: mockMediaResolver
  });
  assert.equal(thirtyFirst.action, 'skipped');
  assert.equal(thirtyFirst.reason, 'quota_reached');
  assert.equal(thirtyFirst.totalQuota, 30);

  const byCountry = await db.prepare('SELECT country_code, COUNT(*) AS c FROM restaurants GROUP BY country_code').all();
  const counts = Object.fromEntries(byCountry.map(r => [r.country_code, r.c]));
  assert.deepEqual(counts, { PY: 20, BR: 10 });

  const asuncionCount = await db.prepare("SELECT COUNT(*) AS c FROM restaurants WHERE city='Assunção'").get();
  assert.equal(asuncionCount.c, 10);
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
