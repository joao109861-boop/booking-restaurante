import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';

function createMockReq(method, url, bodyObj = null, headers = {}) {
  const payload = bodyObj !== null ? JSON.stringify(bodyObj) : '';
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: 'localhost:3000', ...headers };
  stream.socket = { remoteAddress: '127.0.0.1' };
  return stream;
}

function createMockRes() {
  const out = { status: 200, headers: {}, body: Buffer.alloc(0) };
  const chunks = [];
  return {
    headersSent: false,
    writeHead(status, headers = {}) {
      out.status = status;
      out.headers = { ...out.headers, ...headers };
      this.headersSent = true;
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

async function callApi(method, url, bodyObj = null) {
  const res = createMockRes();
  await handleRequest(createMockReq(method, url, bodyObj), res);
  return res.out;
}

test('Regressão: sessão aberta de visita anterior (sem checkout) não vaza pedidos na conta da próxima reserva da mesma mesa', async () => {
  await callApi('GET', '/api/health');
  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = randomUUID();
  const areaId = randomUUID();
  const tableId = randomUUID();
  const catId = randomUUID();
  const prodA = randomUUID();
  const prodB = randomUUID();
  const resA = randomUUID();
  const resB = randomUUID();
  const tok = `tok-stale-${restId.slice(0, 8)}`;

  try {
    db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, `stale-${restId.slice(0, 8)}`, 'Stale Test', 'published', 'America/Asuncion', 'PYG');
    db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status) VALUES (?,?,?,?,?,?,?,'available')").run(tableId, restId, areaId, 'Mesa 01', 2, 4, tok);
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catId, restId, 'Pratos');
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,currency_code) VALUES (?,?,?,?,?,'PYG')").run(prodA, restId, catId, 'Prato Visita Anterior', 394000);
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,currency_code) VALUES (?,?,?,?,?,'PYG')").run(prodB, restId, catId, 'Prato Visita Atual', 400000);
    const insRes = db.prepare('INSERT INTO reservations (id,restaurant_id,customer_name,customer_phone,adults_count,reservation_date,reservation_time,status) VALUES (?,?,?,?,?,?,?,?)');
    insRes.run(resA, restId, 'Cliente A', '+595900000001', 2, '2026-12-29', '19:00', 'confirmed');
    insRes.run(resB, restId, 'Cliente B', '+595900000002', 2, '2026-12-29', '20:00', 'confirmed');

    // Visita A: check-in + pedido, mas NUNCA faz checkout (sessão fica aberta)
    let r = await callApi('POST', `/api/public/tables/${tok}/check-in`, { reservation_id: resA });
    assert.equal(r.status, 200);
    // Diagnóstico de latência: resposta expõe Server-Timing (app/db) e contagem de consultas
    assert.match(String(r.headers['Server-Timing'] || ''), /app;dur=[\d.]+, db;dur=[\d.]+;desc="\d+ queries"/);
    assert.ok(Number(r.headers['X-DB-Queries']) > 0);
    r = await callApi('POST', `/api/public/tables/${tok}/orders`, { origin: 'tablet', items: [{ product_id: prodA, quantity: 1 }] });
    assert.equal(r.status, 201);
    const sessA = db.prepare("SELECT id, status FROM table_sessions WHERE reservation_id=?").get(resA);
    assert.ok(sessA, 'Visita A deve ter sessão própria');

    // Visita B: nova reserva na mesma mesa
    r = await callApi('POST', `/api/public/tables/${tok}/check-in`, { reservation_id: resB });
    assert.equal(r.status, 200);
    r = await callApi('POST', `/api/public/tables/${tok}/orders`, { origin: 'tablet', items: [{ product_id: prodB, quantity: 1 }] });
    assert.equal(r.status, 201);

    const sessB = db.prepare("SELECT id, status FROM table_sessions WHERE reservation_id=?").get(resB);
    assert.ok(sessB, 'Visita B deve ter sessão própria (check-in registrado)');
    assert.notEqual(sessB.id, sessA.id, 'Sessão da visita anterior não pode ser reaproveitada');
    assert.equal(db.prepare('SELECT status FROM table_sessions WHERE id=?').get(sessA.id).status, 'closed');

    const sum = await callApi('GET', `/api/public/tables/${tok}/checkout-summary`);
    assert.equal(sum.status, 200);
    assert.equal(sum.json.total_amount, 400000, 'Conta da visita B deve conter apenas os itens da visita B');

    const pay = await callApi('POST', `/api/public/tables/${tok}/checkout-complete`, {
      total_amount: 400000, payers_count: 1, split_type: 'equal', tip_amount: 40000,
      payments: [{ payer_index: 1, method: 'cash', method_name: 'Dinheiro', amount: 400000 }]
    });
    assert.equal(pay.status, 200);

    // O pedido da visita A não pode ser marcado como pago pelo pagamento da visita B
    const ordA = db.prepare('SELECT paid_at FROM table_orders WHERE reservation_id=?').get(resA);
    assert.equal(ordA.paid_at, null);
    const ordB = db.prepare('SELECT paid_at FROM table_orders WHERE reservation_id=?').get(resB);
    assert.ok(ordB.paid_at);

    // Sessão quitada não deve permanecer reaproveitável (nem 'open' nem 'paid')
    const sessBAfter = db.prepare('SELECT status FROM table_sessions WHERE id=?').get(sessB.id);
    assert.equal(sessBAfter.status, 'closed');
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
    db.close();
  }
});
