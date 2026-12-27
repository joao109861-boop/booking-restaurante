import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';
import {
  PREP_TIME_FIFO_SIZE,
  evaluateFifoPrepSample,
  calcCalibratedPrepTime,
  resetInflatedDemoBeveragePrepTimes
} from '../lib/prep-time-calibration.js';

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

test('evaluateFifoPrepSample aplica filtro estatístico (max 5 min, 25%, 2*sd), âncora < 10 e FIFO-10 pura', () => {
  assert.equal(PREP_TIME_FIFO_SIZE, 10);

  // 1ª amostra em bebida (5 min): margem = max(5, 1.25, 0) = 5 -> aceita 9, rejeita 30
  const drinkOk = evaluateFifoPrepSample([], 5, 9);
  assert.equal(drinkOk.accepted, true);
  assert.equal(drinkOk.calibratedMin, 7); // (5 + 9) / 2
  const drinkOutlier = evaluateFifoPrepSample([], 5, 30);
  assert.equal(drinkOutlier.accepted, false);
  assert.equal(drinkOutlier.isOutlier, true);

  // 1ª amostra em prato (30 min): margem = max(5, 7.5, 0) = 7.5 -> aceita 37, rejeita 45
  const dishOk = evaluateFifoPrepSample([], 30, 37);
  assert.equal(dishOk.accepted, true);
  assert.equal(dishOk.calibratedMin, 33.5);
  const dishOutlier = evaluateFifoPrepSample([], 30, 45);
  assert.equal(dishOutlier.accepted, false);
  assert.equal(dishOutlier.isOutlier, true);

  // Âncora incluída enquanto houver < 10 amostras válidas
  assert.deepEqual(calcCalibratedPrepTime(20, 24), { calibratedMin: 22, targetMin: 22 });
  assert.equal(calcCalibratedPrepTime(20, 60), null);
  assert.equal(calcCalibratedPrepTime(20, -1), null);
  assert.equal(calcCalibratedPrepTime(20, 241), null);
  assert.equal(calcCalibratedPrepTime(20, NaN), null);

  // Com 9 amostras válidas -> ao entrar a 10ª, a âncora (50) é descartada e usa apenas as 10 reais
  const nineValid = [20, 20, 20, 20, 20, 20, 20, 20, 20];
  const tenth = evaluateFifoPrepSample(nineValid, 20, 22);
  assert.equal(tenth.accepted, true);
  assert.equal(tenth.window.length, 10);
  assert.equal(tenth.calibratedMin, 20.2); // (9*20 + 22) / 10

  // Com 10 amostras válidas (sendo a 1ª = 18) -> ao entrar a 11ª = 22, a 1ª (18) sai (FIFO)
  const tenValid = [18, 20, 20, 20, 20, 20, 20, 20, 20, 20];
  const eleventh = evaluateFifoPrepSample(tenValid, 20, 22);
  assert.equal(eleventh.accepted, true);
  assert.equal(eleventh.window.length, 10);
  assert.equal(eleventh.window[0], 20);
  assert.equal(eleventh.window[9], 22);
  assert.equal(eleventh.calibratedMin, 20.2); // (9*20 + 22) / 10 (18 saiu!)
});

test('Calibração FIFO-10: started_at->ready_at, outlier auditado, exclusão de retrabalho/bar-notice e reset de bebidas demo', async () => {
  await callApi('GET', '/api/health');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = randomUUID();
  const slug = `prep-fifo-demo-${restId.slice(0, 6)}`;
  const areaId = randomUUID();
  const tableId = randomUUID();
  const catId = randomUUID();
  const prodId = randomUUID();
  const drinkId = randomUUID();
  const stationId = randomUUID();
  let createdRestId = null;

  try {
    const basePayload = {
      restaurant: {
        slug,
        name: 'Prep FIFO Test',
        status: 'draft',
        timezone: 'America/Asuncion',
        currency_code: 'PYG'
      },
      cuisines: [],
      hours: [],
      areas: [{ id: areaId, name: 'Salão', kind: 'indoor', active: true }],
      tables: [{ id: tableId, area_id: areaId, table_code: 'M1', capacity_min: 2, capacity_max: 4, active: true }],
      categories: [{ id: catId, name: 'Pratos', sort_order: 1, active: true }],
      products: [
        {
          id: prodId,
          category_id: catId,
          name: 'Picanha FIFO',
          price: 85000,
          preparation_time_target_min: 20,
          availability_status: 'available',
          active: true
        },
        {
          id: drinkId,
          category_id: catId,
          name: 'Água Demo Inflada',
          price: 12000,
          preparation_time_target_min: 5,
          availability_status: 'available',
          active: true,
          is_beverage: 1
        }
      ],
      images: [],
      locationMedia: [],
      ingredientCategories: [],
      ingredients: [],
      recipes: [],
      optionGroups: [],
      optionValues: []
    };

    const createRes = await callApi('POST', '/api/restaurants', basePayload);
    assert.equal(createRes.status, 201, createRes.text);
    createdRestId = createRes.json.restaurant.id;
    db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name, is_expo) VALUES (?, ?, 'grill', 'Grelha', 0)")
      .run(stationId, createdRestId);

    // 1. Pedido criado há 40 min, mas iniciado há 24 min -> mede ~24 min (started_at), não 40!
    // Âncora 20 + amostra 24 -> média (20 + 24) / 2 = 22 min
    const o1 = randomUUID();
    const i1 = randomUUID();
    const t1 = randomUUID();
    const created40 = new Date(Date.now() - 40 * 60000).toISOString();
    const started24 = new Date(Date.now() - 24 * 60000).toISOString();
    db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, origin, status, created_at, kitchen_started_at) VALUES (?, ?, ?, 'tablet', 'preparing', ?, ?)")
      .run(o1, createdRestId, tableId, created40, started24);
    db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price, status, course_status) VALUES (?, ?, ?, 1, 85000, 'preparing', 'fired')")
      .run(i1, o1, prodId);
    db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, quantity_completed, status, started_at) VALUES (?, ?, ?, ?, ?, 'Picanha FIFO', 1, 0, 'preparing', ?)")
      .run(t1, createdRestId, o1, i1, stationId, started24);

    const bump1 = await callApi('PATCH', `/api/restaurants/${createdRestId}/kds/tasks/${t1}/bump`, {});
    assert.equal(bump1.status, 200, bump1.text);

    let prod = db.prepare('SELECT preparation_time_target_min, prep_time_calibrated_min, prep_time_samples_count FROM products WHERE id=?').get(prodId);
    assert.equal(prod.prep_time_samples_count, 1);
    assert.ok(prod.prep_time_calibrated_min >= 21.8 && prod.prep_time_calibrated_min <= 22.3, `Esperado ~22, veio ${prod.prep_time_calibrated_min}`);
    assert.equal(prod.preparation_time_target_min, 22);

    const s1 = db.prepare('SELECT measured_from, is_outlier, elapsed_min FROM product_prep_time_samples WHERE order_item_id=?').get(i1);
    assert.equal(s1.measured_from, 'started_at');
    assert.equal(s1.is_outlier, 0);
    assert.ok(s1.elapsed_min >= 23.8 && s1.elapsed_min <= 24.3);

    // 2. Outlier (60 min) -> gravado com is_outlier=1 e NÃO altera média nem contador válido
    const o2 = randomUUID();
    const i2 = randomUUID();
    const started60 = new Date(Date.now() - 60 * 60000).toISOString();
    db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, origin, status, created_at, kitchen_started_at) VALUES (?, ?, ?, 'tablet', 'preparing', ?, ?)")
      .run(o2, createdRestId, tableId, started60, started60);
    db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price, status, course_status) VALUES (?, ?, ?, 1, 85000, 'preparing', 'fired')")
      .run(i2, o2, prodId);
    await callApi('PATCH', `/api/restaurants/${createdRestId}/kds/orders/${o2}/status`, { status: 'ready' });

    prod = db.prepare('SELECT preparation_time_target_min, prep_time_samples_count FROM products WHERE id=?').get(prodId);
    assert.equal(prod.prep_time_samples_count, 1, 'Outlier não deve incrementar amostras válidas');
    assert.equal(prod.preparation_time_target_min, 22, 'Outlier não deve alterar o tempo alvo');
    const s2 = db.prepare('SELECT is_outlier, rejection_reason FROM product_prep_time_samples WHERE order_item_id=?').get(i2);
    assert.equal(s2.is_outlier, 1);
    assert.ok(String(s2.rejection_reason || '').includes('outlier'));

    // 3. Item com retrabalho (kds_rework_logs) é excluído da fila
    const o3 = randomUUID();
    const i3 = randomUUID();
    const started20 = new Date(Date.now() - 20 * 60000).toISOString();
    db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, origin, status, created_at, kitchen_started_at) VALUES (?, ?, ?, 'tablet', 'preparing', ?, ?)")
      .run(o3, createdRestId, tableId, started20, started20);
    db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price, status, course_status) VALUES (?, ?, ?, 1, 85000, 'preparing', 'fired')")
      .run(i3, o3, prodId);
    db.prepare("INSERT INTO kds_rework_logs (id, restaurant_id, order_item_id, station_id, reason) VALUES (?, ?, ?, ?, 'ponto errado')")
      .run(randomUUID(), createdRestId, i3, stationId);
    await callApi('PATCH', `/api/restaurants/${createdRestId}/kds/orders/${o3}/status`, { status: 'ready' });
    const s3 = db.prepare('SELECT COUNT(*) AS cnt FROM product_prep_time_samples WHERE order_item_id=?').get(i3);
    assert.equal(Number(s3.cnt), 0, 'Item com retrabalho não deve gerar amostra');

    // 4. Bebida com Aviso do Bar (kds_bar_notices) é excluída da fila
    const o4 = randomUUID();
    const i4 = randomUUID();
    const t4 = randomUUID();
    db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, origin, status, created_at, kitchen_started_at) VALUES (?, ?, ?, 'tablet', 'preparing', ?, ?)")
      .run(o4, createdRestId, tableId, started20, started20);
    db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price, status, course_status) VALUES (?, ?, ?, 1, 12000, 'preparing', 'fired')")
      .run(i4, o4, drinkId);
    db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, quantity_completed, status, started_at) VALUES (?, ?, ?, ?, ?, 'Água Demo Inflada', 1, 0, 'preparing', ?)")
      .run(t4, createdRestId, o4, i4, stationId, started20);
    db.prepare("INSERT INTO kds_bar_notices (id, restaurant_id, order_id, order_item_id, task_id, notice_type, reason_label, status) VALUES (?, ?, ?, ?, ?, 'chilling', 'Resfriando / Gelando', 'customer_waiting')")
      .run(randomUUID(), createdRestId, o4, i4, t4);
    await callApi('PATCH', `/api/restaurants/${createdRestId}/kds/tasks/${t4}/bump`, {});
    const s4 = db.prepare('SELECT COUNT(*) AS cnt FROM product_prep_time_samples WHERE order_item_id=?').get(i4);
    assert.equal(Number(s4.cnt), 0, 'Bebida com aviso do Bar não deve gerar amostra');

    // 5. PUT /api/restaurants/:id preserva tempo calibrado e amostras
    const afterSaveRes = await callApi('PUT', `/api/restaurants/${createdRestId}`, {
      ...basePayload,
      restaurant: { ...basePayload.restaurant, id: createdRestId },
      products: [{ ...basePayload.products[0], preparation_time_target_min: 10 }, basePayload.products[1]]
    });
    assert.equal(afterSaveRes.status, 200, afterSaveRes.text);
    prod = db.prepare('SELECT preparation_time_target_min, prep_time_samples_count FROM products WHERE id=?').get(prodId);
    assert.equal(prod.prep_time_samples_count, 1);
    assert.equal(prod.preparation_time_target_min, 22);

    // 6. resetInflatedDemoBeveragePrepTimes reseta bebida demo inflada (>10 min) sem amostras FIFO
    db.prepare("UPDATE products SET is_beverage=1, preparation_time_target_min=30, prep_time_calibrated_min=30, prep_time_initial_min=5, prep_time_samples_count=4 WHERE id=?").run(drinkId);
    const resetCount = await resetInflatedDemoBeveragePrepTimes(db);
    assert.ok(resetCount >= 1);
    const fixedDrink = db.prepare('SELECT preparation_time_target_min, prep_time_calibrated_min, prep_time_samples_count FROM products WHERE id=?').get(drinkId);
    assert.equal(fixedDrink.preparation_time_target_min, 5);
    assert.equal(fixedDrink.prep_time_calibrated_min, 5);
    assert.equal(fixedDrink.prep_time_samples_count, 0);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id IN (?, ?)').run(restId, createdRestId || restId);
    db.close();
  }
});
