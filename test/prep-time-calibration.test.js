import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';
import { calcCalibratedPrepTime } from '../lib/prep-time-calibration.js';

function createMockReq(method, url, bodyObj = null, headers = {}) {
  const payload = bodyObj !== null ? JSON.stringify(bodyObj) : '';
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: 'localhost:3000', ...headers };
  return stream;
}

function createMockRes() {
  const out = { status: 200, headers: {}, body: Buffer.alloc(0) };
  const chunks = [];
  return {
    writeHead(status, headers = {}) {
      out.status = status;
      out.headers = { ...out.headers, ...headers };
    },
    end(data = '') {
      if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
      out.body = Buffer.concat(chunks);
      out.text = out.body.toString('utf8');
      try { out.json = JSON.parse(out.text); } catch { out.json = null; }
    },
    out
  };
}

async function callApi(method, url, bodyObj = null, headers = {}) {
  const req = createMockReq(method, url, bodyObj, headers);
  const res = createMockRes();
  await handleRequest(req, res);
  return res.out;
}

test('calcCalibratedPrepTime calcula média consecutiva e rejeita intervalos inválidos', () => {
  assert.deepEqual(calcCalibratedPrepTime(20, 30), { calibratedMin: 25, targetMin: 25 });
  assert.deepEqual(calcCalibratedPrepTime(25, 15), { calibratedMin: 20, targetMin: 20 });
  assert.deepEqual(calcCalibratedPrepTime(21, 22), { calibratedMin: 21.5, targetMin: 22 });
  assert.deepEqual(calcCalibratedPrepTime(null, 18.4), { calibratedMin: 18.4, targetMin: 18 });
  assert.equal(calcCalibratedPrepTime(20, -1), null);
  assert.equal(calcCalibratedPrepTime(20, 241), null);
  assert.equal(calcCalibratedPrepTime(20, NaN), null);
});

test('Calibração de tempo de preparo: bloqueio pós-cadastro e média pela liberação KDS', async () => {
  await callApi('GET', '/api/health');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = randomUUID();
  const slug = `prep-cal-${restId.slice(0, 6)}`;
  const areaId = randomUUID();
  const tableId = randomUUID();
  const catId = randomUUID();
  const prodId = randomUUID();
  const stationId = randomUUID();
  let createdRestId = null;

  try {
    const basePayload = {
      restaurant: {
        slug,
        name: 'Prep Calibration Test',
        status: 'draft',
        timezone: 'America/Asuncion',
        currency_code: 'PYG'
      },
      cuisines: [],
      hours: [],
      areas: [{ id: areaId, name: 'Salão', kind: 'indoor', active: true }],
      tables: [{ id: tableId, area_id: areaId, table_code: 'M1', capacity_min: 2, capacity_max: 4, active: true }],
      categories: [{ id: catId, name: 'Pratos', sort_order: 1, active: true }],
      products: [{
        id: prodId,
        category_id: catId,
        name: 'Picanha Calibrada',
        price: 85000,
        preparation_time_target_min: 20,
        availability_status: 'available',
        active: true
      }],
      images: [],
      locationMedia: [],
      ingredientCategories: [],
      ingredients: [],
      recipes: [],
      optionGroups: [],
      optionValues: []
    };

    // 1. Cadastra produto com tempo inicial 20 min
    const createRes = await callApi('POST', '/api/restaurants', basePayload);
    assert.equal(createRes.status, 201, createRes.text);
    createdRestId = createRes.json.restaurant.id;
    let prod = db.prepare('SELECT preparation_time_target_min, prep_time_calibrated_min, prep_time_initial_min, prep_time_samples_count FROM products WHERE id=?').get(prodId);
    assert.equal(prod.preparation_time_target_min, 20);
    assert.equal(prod.prep_time_calibrated_min, 20);
    assert.equal(prod.prep_time_initial_min, 20);
    assert.equal(prod.prep_time_samples_count, 0);

    // 2. Tentativa de edição manual posterior via PUT não altera o tempo já preenchido
    const tamperedPayload = {
      ...basePayload,
      restaurant: { ...basePayload.restaurant, id: createdRestId },
      products: [{ ...basePayload.products[0], preparation_time_target_min: 99 }]
    };
    const editRes = await callApi('PUT', `/api/restaurants/${createdRestId}`, tamperedPayload);
    assert.equal(editRes.status, 200, editRes.text);
    prod = db.prepare('SELECT preparation_time_target_min, prep_time_calibrated_min FROM products WHERE id=?').get(prodId);
    assert.equal(prod.preparation_time_target_min, 20);
    assert.equal(prod.prep_time_calibrated_min, 20);

    // 3. Pedido criado há 30 min liberado via PATCH /kds/orders/:id/status -> média (20 + 30)/2 = ~25 min
    const order1Id = randomUUID();
    const item1Id = randomUUID();
    const created30MinAgo = new Date(Date.now() - 30 * 60000).toISOString();
    db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, origin, status, created_at) VALUES (?, ?, ?, 'tablet', 'preparing', ?)")
      .run(order1Id, createdRestId, tableId, created30MinAgo);
    db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price, status, course_status) VALUES (?, ?, ?, 1, 85000, 'preparing', 'fired')")
      .run(item1Id, order1Id, prodId);

    const readyRes = await callApi('PATCH', `/api/restaurants/${createdRestId}/kds/orders/${order1Id}/status`, { status: 'ready' });
    assert.equal(readyRes.status, 200, readyRes.text);

    prod = db.prepare('SELECT preparation_time_target_min, prep_time_calibrated_min, prep_time_initial_min, prep_time_samples_count FROM products WHERE id=?').get(prodId);
    assert.equal(prod.prep_time_initial_min, 20);
    assert.equal(prod.prep_time_samples_count, 1);
    assert.ok(prod.prep_time_calibrated_min >= 24.9 && prod.prep_time_calibrated_min <= 25.2);
    assert.equal(prod.preparation_time_target_min, 25);

    // 4. Reenvio de status='ready' no mesmo pedido é idempotente
    await callApi('PATCH', `/api/restaurants/${createdRestId}/kds/orders/${order1Id}/status`, { status: 'ready' });
    prod = db.prepare('SELECT prep_time_samples_count FROM products WHERE id=?').get(prodId);
    assert.equal(prod.prep_time_samples_count, 1);

    // 5. Segundo pedido criado há 15 min liberado via bump de tarefa KDS -> média (~25 + 15)/2 = ~20 min
    db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name, is_expo) VALUES (?, ?, 'grill', 'Grelha', 0)")
      .run(stationId, createdRestId);
    const order2Id = randomUUID();
    const item2Id = randomUUID();
    const task2Id = randomUUID();
    const created15MinAgo = new Date(Date.now() - 15 * 60000).toISOString();
    db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, origin, status, created_at) VALUES (?, ?, ?, 'tablet', 'preparing', ?)")
      .run(order2Id, createdRestId, tableId, created15MinAgo);
    db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price, status, course_status) VALUES (?, ?, ?, 1, 85000, 'preparing', 'fired')")
      .run(item2Id, order2Id, prodId);
    db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, quantity_completed, status) VALUES (?, ?, ?, ?, ?, 'Picanha Calibrada', 1, 0, 'preparing')")
      .run(task2Id, createdRestId, order2Id, item2Id, stationId);

    const bumpRes = await callApi('PATCH', `/api/restaurants/${createdRestId}/kds/tasks/${task2Id}/bump`, {});
    assert.equal(bumpRes.status, 200, bumpRes.text);

    prod = db.prepare('SELECT preparation_time_target_min, prep_time_calibrated_min, prep_time_samples_count FROM products WHERE id=?').get(prodId);
    assert.equal(prod.prep_time_samples_count, 2);
    assert.ok(prod.prep_time_calibrated_min >= 19.9 && prod.prep_time_calibrated_min <= 20.2);
    assert.equal(prod.preparation_time_target_min, 20);

    // 6. Novo PUT /api/restaurants/:id preserva o valor calibrado e contador de amostras
    const afterSaveRes = await callApi('PUT', `/api/restaurants/${createdRestId}`, {
      ...basePayload,
      restaurant: { ...basePayload.restaurant, id: createdRestId },
      products: [{ ...basePayload.products[0], preparation_time_target_min: 10 }]
    });
    assert.equal(afterSaveRes.status, 200, afterSaveRes.text);
    prod = db.prepare('SELECT preparation_time_target_min, prep_time_calibrated_min, prep_time_samples_count FROM products WHERE id=?').get(prodId);
    assert.equal(prod.prep_time_samples_count, 2);
    assert.equal(prod.preparation_time_target_min, 20);
  } finally {
    db.prepare('DELETE FROM kds_station_tasks WHERE restaurant_id IN (?, ?)').run(restId, createdRestId || restId);
    db.prepare('DELETE FROM table_order_items WHERE order_id IN (SELECT id FROM table_orders WHERE restaurant_id IN (?, ?))').run(restId, createdRestId || restId);
    db.prepare('DELETE FROM table_orders WHERE restaurant_id IN (?, ?)').run(restId, createdRestId || restId);
    db.prepare('DELETE FROM restaurants WHERE id IN (?, ?)').run(restId, createdRestId || restId);
  }
});
