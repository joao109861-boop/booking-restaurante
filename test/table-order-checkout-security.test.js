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
  stream.headers = { host: 'localhost:3000', 'content-type': 'application/json' };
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

async function callApi(method, url, bodyObj = null) {
  const res = createMockRes();
  await handleRequest(createMockReq(method, url, bodyObj), res);
  return { status: res.result.statusCode, json: res.result.json, rawBody: res.result.rawBody };
}

test('segurança de pedidos e checkout: tampered_order_price, underpaid_checkout_on_free_table e checkout_summary_leaks_past_orders', async () => {
  // Garante inicialização do schema antes de criar registros isolados
  await callApi('GET', '/api/public/restaurants');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000991';
  const slug = 'teste-seguranca-pedidos-checkout';
  const areaId = '00000000-0000-4000-8000-000000000992';
  const tableId = '00000000-0000-4000-8000-000000000993';
  const qrToken = 'mesa-sec-test-001';
  const catId = '00000000-0000-4000-8000-000000000994';
  const prodId = '00000000-0000-4000-8000-000000000995';
  const resvId = '00000000-0000-4000-8000-000000000996';

  db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);

  try {
    db.prepare(`
      INSERT INTO restaurants (id, slug, name, status, timezone, currency_code)
      VALUES (?, ?, ?, 'published', 'America/Asuncion', 'PYG')
    `).run(restId, slug, 'Restaurante Teste Segurança');
    db.prepare(`
      INSERT INTO dining_areas (id, restaurant_id, name, kind)
      VALUES (?, ?, 'Salão', 'indoor')
    `).run(areaId, restId);
    db.prepare(`
      INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, qr_code_token, current_status, active)
      VALUES (?, ?, ?, 'Mesa SEC', 1, 4, ?, 'available', 1)
    `).run(tableId, restId, areaId, qrToken);
    db.prepare(`
      INSERT INTO product_categories (id, restaurant_id, name, sort_order, active)
      VALUES (?, ?, 'Cortes', 1, 1)
    `).run(catId, restId);
    db.prepare(`
      INSERT INTO products (id, restaurant_id, category_id, name, price, currency_code, availability_status, active, preparation_time_target_min)
      VALUES (?, ?, ?, 'Bife Ancho', 85000, 'PYG', 'available', 1, 18)
    `).run(prodId, restId, catId);
    db.prepare(`
      INSERT INTO reservations (id, restaurant_id, customer_name, customer_phone, adults_count, reservation_date, reservation_time, status, deposit_status, deposit_amount)
      VALUES (?, ?, 'Cliente Auditoria', '+595981000000', 2, '2026-12-22', '20:00', 'confirmed', 'paid', 25000)
    `).run(resvId, restId);
    db.prepare(`
      INSERT INTO reservation_tables (reservation_id, table_id)
      VALUES (?, ?)
    `).run(resvId, tableId);

    // --- 1. tampered_order_price ---
    // 1a. Mesa livre deve bloquear criação de pedido com 403
    const orderOnFree = await callApi('POST', `/api/public/tables/${qrToken}/orders`, {
      origin: 'tablet',
      items: [{ product_id: prodId, quantity: 1, unit_price: 85000 }]
    });
    assert.equal(orderOnFree.status, 403, `Esperado 403 em mesa livre, veio ${orderOnFree.status}: ${orderOnFree.rawBody}`);

    // 1b. underpaid_checkout_on_free_table: mesa livre deve bloquear checkout com 409 e não gravar pagamento
    const checkoutOnFree = await callApi('POST', `/api/public/tables/${qrToken}/checkout-complete`, {
      total_amount: 1,
      payers_count: 1,
      payments: [{ method: 'cash', amount: 1 }]
    });
    assert.equal(checkoutOnFree.status, 409, `Esperado 409 em mesa livre, veio ${checkoutOnFree.status}: ${checkoutOnFree.rawBody}`);
    const paymentsAfterFree = db.prepare('SELECT COUNT(*) AS cnt FROM table_payments WHERE restaurant_id=?').get(restId);
    assert.equal(Number(paymentsAfterFree.cnt), 0, 'Nenhum pagamento pode ser gravado em mesa livre');

    // Ocupa a mesa com a reserva que já possui sinal pago de 25.000
    db.prepare("UPDATE restaurant_tables SET current_status='occupied', current_reservation_id=? WHERE id=?").run(resvId, tableId);

    // 1c. Preço adulterado abaixo do catálogo deve retornar 400
    const tamperedPriceRes = await callApi('POST', `/api/public/tables/${qrToken}/orders`, {
      origin: 'tablet',
      items: [{ product_id: prodId, quantity: 1, unit_price: 0.01 }]
    });
    assert.equal(tamperedPriceRes.status, 400, `Esperado 400 para unit_price adulterado, veio ${tamperedPriceRes.status}`);

    // 1d. Quantidade inválida ou produto inexistente devem retornar 400
    const invalidQtyRes = await callApi('POST', `/api/public/tables/${qrToken}/orders`, {
      origin: 'tablet',
      items: [{ product_id: prodId, quantity: 0, unit_price: 85000 }]
    });
    assert.equal(invalidQtyRes.status, 400);

    const unknownProdRes = await callApi('POST', `/api/public/tables/${qrToken}/orders`, {
      origin: 'tablet',
      items: [{ product_id: 'produto-inexistente', quantity: 1, unit_price: 85000 }]
    });
    assert.equal(unknownProdRes.status, 400);

    // 1e. Pedido com preço oficial do catálogo -> 201 (85.000)
    const validOrderRes = await callApi('POST', `/api/public/tables/${qrToken}/orders`, {
      origin: 'tablet',
      items: [{ product_id: prodId, quantity: 1, unit_price: 85000 }]
    });
    assert.equal(validOrderRes.status, 201, `Pedido válido falhou: ${validOrderRes.rawBody}`);

    // 1f. Pedido com adicional/inclusão paga (90.000 com options_summary) -> 201
    const inclusionOrderRes = await callApi('POST', `/api/public/tables/${qrToken}/orders`, {
      origin: 'tablet',
      items: [{ product_id: prodId, quantity: 1, unit_price: 90000, options_summary: 'Molho extra (+5.000)' }]
    });
    assert.equal(inclusionOrderRes.status, 201, `Pedido com adicional falhou: ${inclusionOrderRes.rawBody}`);

    // Confirma resumo no servidor: 85.000 + 90.000 = 175.000; sinal pago = 25.000; líquido = 150.000
    const summaryBeforePay = await callApi('GET', `/api/public/tables/${qrToken}/checkout-summary`);
    assert.equal(summaryBeforePay.status, 200);
    assert.equal(summaryBeforePay.json.total_amount, 175000);
    assert.equal(summaryBeforePay.json.deposit_paid_amount, 25000);
    assert.equal(summaryBeforePay.json.net_total_amount, 150000);

    // --- 2. Checkout subpago em mesa ocupada ---
    const underpaidRes = await callApi('POST', `/api/public/tables/${qrToken}/checkout-complete`, {
      total_amount: 1,
      payers_count: 1,
      payments: [{ method: 'cash', amount: 1 }]
    });
    assert.equal(underpaidRes.status, 400, `Esperado 400 para checkout subpago, veio ${underpaidRes.status}`);
    const tableStillOccupied = db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(tableId);
    assert.equal(tableStillOccupied.current_status, 'occupied', 'Mesa deve permanecer ocupada após pagamento insuficiente');

    // Pagamento dividido legítimo cobrindo o líquido devido (80.000 + 70.000 = 150.000) -> 200
    const validPayRes = await callApi('POST', `/api/public/tables/${qrToken}/checkout-complete`, {
      total_amount: 150000,
      payers_count: 2,
      split_type: 'equal',
      payments: [
        { method: 'card', amount: 80000 },
        { method: 'pix', amount: 70000 }
      ]
    });
    assert.equal(validPayRes.status, 200, `Checkout legítimo falhou: ${validPayRes.rawBody}`);

    const tableAfterPay = db.prepare('SELECT current_status, current_reservation_id FROM restaurant_tables WHERE id=?').get(tableId);
    assert.equal(tableAfterPay.current_status, 'available');
    assert.equal(tableAfterPay.current_reservation_id, null);

    const unpaidCount = db.prepare('SELECT COUNT(*) AS cnt FROM table_orders WHERE restaurant_id=? AND paid_at IS NULL').get(restId);
    assert.equal(Number(unpaidCount.cnt), 0, 'Todos os pedidos devem ter paid_at preenchido após pagamento');

    // --- 3. checkout_summary_leaks_past_orders ---
    const summaryAfterPay = await callApi('GET', `/api/public/tables/${qrToken}/checkout-summary`);
    assert.equal(summaryAfterPay.status, 200);
    assert.deepEqual(summaryAfterPay.json.items, []);
    assert.equal(summaryAfterPay.json.total_amount, 0);
    assert.equal(summaryAfterPay.json.net_total_amount, 0);

    // --- 4. Liberação manual pela Recepção (regressão: activeSess/paymentId is not defined) ---
    db.prepare("UPDATE restaurant_tables SET current_status='occupied', current_reservation_id=NULL WHERE id=?").run(tableId);
    const walkInOrd = await callApi('POST', `/api/public/tables/${qrToken}/orders`, {
      origin: 'tablet',
      items: [{ product_id: prodId, quantity: 1, unit_price: 85000 }]
    });
    assert.equal(walkInOrd.status, 201);

    const releaseRes = await callApi('POST', `/api/restaurants/${restId}/operational/tables/${tableId}/release`);
    assert.equal(releaseRes.status, 200, `Release falhou: ${releaseRes.rawBody}`);

    const tableAfterRelease = db.prepare('SELECT current_status, current_reservation_id FROM restaurant_tables WHERE id=?').get(tableId);
    assert.equal(tableAfterRelease.current_status, 'available');
    assert.equal(tableAfterRelease.current_reservation_id, null);

    const openSessionsAfterRelease = db.prepare("SELECT COUNT(*) AS cnt FROM table_sessions WHERE restaurant_id=? AND table_id=? AND status IN ('open','bill_requested','paid','cleaning')").get(restId, tableId);
    assert.equal(Number(openSessionsAfterRelease.cnt), 0);

    const unpaidAfterRelease = db.prepare('SELECT COUNT(*) AS cnt FROM table_orders WHERE restaurant_id=? AND paid_at IS NULL').get(restId);
    assert.equal(Number(unpaidAfterRelease.cnt), 0);

    const summaryAfterRelease = await callApi('GET', `/api/public/tables/${qrToken}/checkout-summary`);
    assert.equal(summaryAfterRelease.status, 200);
    assert.equal(summaryAfterRelease.json.total_amount, 0);
    assert.deepEqual(summaryAfterRelease.json.items, []);

    // --- 5. Pulse operacional não conta walk-in sem reserva como mesa reservada ---
    db.prepare("UPDATE restaurant_tables SET current_status='occupied', current_reservation_id=NULL WHERE id=?").run(tableId);
    const pulseRes = await callApi('GET', `/api/restaurants/${restId}/pulse/operational?period=today`);
    assert.equal(pulseRes.status, 200);
    assert.equal(pulseRes.json.kpis.mesas_ocupadas, 1);
    assert.equal(pulseRes.json.kpis.mesas_reservadas, 0);
    assert.equal(pulseRes.json.kpis.iod_projetado, 0);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
    db.close();
  }
});
