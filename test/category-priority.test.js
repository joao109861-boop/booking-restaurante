import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';

function createMockReq(method, url, bodyObj = null) {
  const payload = bodyObj !== null ? JSON.stringify(bodyObj) : '';
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: 'localhost:3000' };
  stream.socket = { remoteAddress: '127.0.0.1' };
  return stream;
}

function createMockRes() {
  let statusCode = 200;
  let headers = {};
  const chunks = [];
  return {
    headersSent: false,
    writeHead(code, hdrs = {}) {
      statusCode = code;
      headers = { ...hdrs };
      this.headersSent = true;
    },
    end(chunk = '') {
      if (chunk !== undefined && chunk !== null && chunk !== '') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
    },
    get result() {
      const buffer = Buffer.concat(chunks);
      const rawBody = buffer.toString('utf8');
      let json = null;
      try { json = rawBody ? JSON.parse(rawBody) : null; } catch { json = null; }
      return { statusCode, headers, buffer, rawBody, json };
    }
  };
}

test('category priority: PATCH /api/restaurants/:id/categories/order reordena menu público e preserva vínculos', async () => {
  await handleRequest(createMockReq('GET', '/api/public/restaurants'), createMockRes());

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000991';
  const slug = 'teste-category-priority';
  const catFoodId = '00000000-0000-4000-8000-000000000992';
  const catDrinksId = '00000000-0000-4000-8000-000000000993';
  const catDessertsId = '00000000-0000-4000-8000-000000000994';
  const prodFoodId = '00000000-0000-4000-8000-000000000995';
  const prodDrinksId = '00000000-0000-4000-8000-000000000996';
  const prodDessertsId = '00000000-0000-4000-8000-000000000997';
  const stationId = '00000000-0000-4000-8000-000000000998';
  const ruleId = '00000000-0000-4000-8000-000000000999';

  db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);

  try {
    db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(
      restId, slug, 'Bar Prioridade Teste', 'published', 'America/Asuncion', 'PYG'
    );
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,1)").run(catFoodId, restId, 'Pratos', 1);
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,1)").run(catDrinksId, restId, 'Drinks', 2);
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,1)").run(catDessertsId, restId, 'Sobremesas', 3);

    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,currency_code,availability_status,active) VALUES (?,?,?,?,?,?,?,1)").run(
      prodFoodId, restId, catFoodId, 'Filé Mignon', 90000, 'PYG', 'available'
    );
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,currency_code,availability_status,active) VALUES (?,?,?,?,?,?,?,1)").run(
      prodDrinksId, restId, catDrinksId, 'Gin Tônica', 45000, 'PYG', 'available'
    );
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,currency_code,availability_status,active) VALUES (?,?,?,?,?,?,?,1)").run(
      prodDessertsId, restId, catDessertsId, 'Petit Gateau', 35000, 'PYG', 'available'
    );

    db.prepare("INSERT INTO kds_stations (id,restaurant_id,code,name,is_expo,sort_order,active) VALUES (?,?,?,?,0,1,1)").run(
      stationId, restId, 'bar', 'Bar & Bebidas'
    );
    db.prepare("INSERT INTO kds_routing_rules (id,restaurant_id,station_id,category_id,is_default) VALUES (?,?,?,?,0)").run(
      ruleId, restId, stationId, catDrinksId
    );

    // Promove Drinks -> 1º, Sobremesas -> 2º, Pratos -> 3º
    const patchRes = createMockRes();
    await handleRequest(
      createMockReq('PATCH', `/api/restaurants/${restId}/categories/order`, {
        categories: [
          { id: catDrinksId, sort_order: 1 },
          { id: catDessertsId, sort_order: 2 },
          { id: catFoodId, sort_order: 3 }
        ]
      }),
      patchRes
    );
    assert.equal(patchRes.result.statusCode, 200);
    assert.equal(patchRes.result.json.ok, true);
    assert.deepEqual(
      patchRes.result.json.categories.map(c => c.id),
      [catDrinksId, catDessertsId, catFoodId]
    );

    // Verifica ordem no detalhe público
    const detailRes = createMockRes();
    await handleRequest(createMockReq('GET', `/api/public/restaurants/${slug}`), detailRes);
    assert.equal(detailRes.result.statusCode, 200);
    assert.deepEqual(
      detailRes.result.json.menu.map(c => ({ id: c.id, name: c.name, sort_order: c.sort_order })),
      [
        { id: catDrinksId, name: 'Drinks', sort_order: 1 },
        { id: catDessertsId, name: 'Sobremesas', sort_order: 2 },
        { id: catFoodId, name: 'Pratos', sort_order: 3 }
      ]
    );

    // Verifica que vínculo de kds_routing_rules foi preservado
    const ruleRow = db.prepare('SELECT id, category_id FROM kds_routing_rules WHERE id=?').get(ruleId);
    assert.equal(ruleRow?.id, ruleId);
    assert.equal(ruleRow?.category_id, catDrinksId);

    // Casos de erro: 404 restaurante inexistente
    const notFoundRes = createMockRes();
    await handleRequest(
      createMockReq('PATCH', '/api/restaurants/00000000-0000-4000-8000-000000000000/categories/order', {
        categories: [{ id: catDrinksId, sort_order: 1 }]
      }),
      notFoundRes
    );
    assert.equal(notFoundRes.result.statusCode, 404);

    // Casos de erro: 400 payload vazio/inválido
    const badReqRes = createMockRes();
    await handleRequest(
      createMockReq('PATCH', `/api/restaurants/${restId}/categories/order`, { categories: [] }),
      badReqRes
    );
    assert.equal(badReqRes.result.statusCode, 400);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
    db.close();
  }
});
