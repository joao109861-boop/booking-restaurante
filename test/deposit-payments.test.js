import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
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
  let statusCode = 200;
  let rawBody = '';
  return {
    headersSent: false,
    writeHead(code) {
      statusCode = code;
      this.headersSent = true;
    },
    end(chunk = '') {
      rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    },
    get result() {
      return {
        statusCode,
        json: rawBody ? JSON.parse(rawBody) : null
      };
    }
  };
}

test('fluxo completo de sinal: pré-reserva, bloqueio KDS, link compartilhado, simulador (recusa/aprovação/expiração), recepção e abatimento no checkout', async () => {
  const db = new DatabaseSync(new URL('../data/booking-restaurantes.sqlite', import.meta.url).pathname);
  const restId = '00000000-0000-4000-8000-000000000901';
  const slug = 'teste-sinal-simulador';
  const areaId = '00000000-0000-4000-8000-000000000902';
  const tableId = '00000000-0000-4000-8000-000000000903';
  const qrToken = 'token-teste-sinal-m1';
  const catId = '00000000-0000-4000-8000-000000000904';
  const prodId = '00000000-0000-4000-8000-000000000905';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(
    restId, slug, 'Restaurante Sinal Teste', 'published', 'America/Asuncion', 'PYG'
  );
  db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,current_status,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,1)").run(
    tableId, restId, areaId, 'M-90', 2, 4, 'available', qrToken
  );
  db.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,1)").run(catId, restId, 'Carnes', 1);
  db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,active) VALUES (?,?,?,?,?,1)").run(prodId, restId, catId, 'Bife Ancho', 100000);

  const testEmail = 'deposit-test-cust@test.local';
  let custToken = null;
  try {
    // 0. Registrar cliente para autenticar reservas
    db.prepare('DELETE FROM users WHERE email=?').run(testEmail);
    const regRes = createMockRes();
    await handleRequest(
      createMockReq('POST', '/api/customer/auth/register', {
        first_name: 'Cliente',
        last_name: 'Sinal',
        email: testEmail,
        password: 'Password123',
        lgpd_accepted: true
      }),
      regRes
    );
    assert.equal(regRes.result.statusCode, 201);
    custToken = regRes.result.json.token;
    const custHeaders = { Authorization: `Bearer ${custToken}` };

    const futureDateStr = (daysAhead) => {
      const dt = new Date(Date.now() + daysAhead * 86400000);
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Asuncion', year: 'numeric', month: '2-digit', day: '2-digit' }).format(dt);
    };

    // 1. Criar reserva com prato antecipado -> status 'pending', deposit_status 'pending', 30% = 30.000
    const createRes = createMockRes();
    await handleRequest(
      createMockReq('POST', `/api/public/restaurants/${slug}/reservations`, {
        customer_name: 'Ana Pagadora',
        customer_phone: '+595981000111',
        reservation_date: futureDateStr(1),
        reservation_time: '20:00',
        adults_count: 2,
        table_ids: [tableId],
        advance_dishes: [{ product_id: prodId, quantity: 1, unit_price: 100000 }]
      }, custHeaders),
      createRes
    );
    assert.equal(createRes.result.statusCode, 201);
    const res1 = createRes.result.json.reservation;
    const pay1 = createRes.result.json.payment;
    assert.equal(res1.status, 'pending');
    assert.equal(res1.deposit_status, 'pending');
    assert.equal(res1.deposit_amount, 30000);
    assert.ok(pay1.share_token.startsWith('pay_'));

    // 2. Tentar acionar cozinha (on-the-way) antes de pagar sinal -> 402 bloqueado
    const blockedOtwRes = createMockRes();
    await handleRequest(createMockReq('POST', `/api/public/reservations/${res1.id}/on-the-way`, null, custHeaders), blockedOtwRes);
    assert.equal(blockedOtwRes.result.statusCode, 402);

    // 3. Terceiro acessa pelo share_token, troca método para espécie (cash) e simula recusa -> mantém reserva pending
    const getShareRes = createMockRes();
    await handleRequest(createMockReq('GET', `/api/public/deposit-payments/${pay1.share_token}`), getShareRes);
    assert.equal(getShareRes.result.statusCode, 200);
    assert.equal(getShareRes.result.json.restaurant.slug, slug);

    const methodRes = createMockRes();
    await handleRequest(
      createMockReq('POST', `/api/public/deposit-payments/${pay1.share_token}/method`, {
        method: 'cash',
        payer_name: 'Carlos Amigo'
      }),
      methodRes
    );
    assert.equal(methodRes.result.statusCode, 200);
    assert.equal(methodRes.result.json.payment.method, 'cash');
    assert.equal(methodRes.result.json.payment.payer_name, 'Carlos Amigo');

    const declineRes = createMockRes();
    await handleRequest(
      createMockReq('POST', `/api/public/deposit-payments/${pay1.share_token}/simulate`, { action: 'decline' }),
      declineRes
    );
    assert.equal(declineRes.result.statusCode, 200);
    assert.equal(declineRes.result.json.payment.status, 'failed');
    assert.equal(declineRes.result.json.reservation.status, 'pending');

    // 4. Simular aprovação -> confirma reserva e libera on-the-way + abatimento no checkout
    const approveRes = createMockRes();
    await handleRequest(
      createMockReq('POST', `/api/public/deposit-payments/${pay1.share_token}/simulate`, { action: 'approve' }),
      approveRes
    );
    assert.equal(approveRes.result.statusCode, 200);
    assert.equal(approveRes.result.json.payment.status, 'paid');
    assert.equal(approveRes.result.json.reservation.status, 'confirmed');
    assert.equal(approveRes.result.json.reservation.deposit_status, 'paid');

    const otwRes = createMockRes();
    await handleRequest(createMockReq('POST', `/api/public/reservations/${res1.id}/on-the-way`, null, custHeaders), otwRes);
    assert.equal(otwRes.result.statusCode, 200);
    assert.equal(otwRes.result.json.status, 'on_the_way');

    const checkoutSumRes = createMockRes();
    await handleRequest(createMockReq('GET', `/api/public/tables/${qrToken}/checkout-summary`), checkoutSumRes);
    assert.equal(checkoutSumRes.result.statusCode, 200);
    assert.equal(checkoutSumRes.result.json.total_amount, 100000);
    assert.equal(checkoutSumRes.result.json.deposit_paid_amount, 30000);
    assert.equal(checkoutSumRes.result.json.net_total_amount, 70000);

    // 5. Segunda reserva: simular expiração -> cancela reserva e libera mesa
    db.prepare("UPDATE restaurant_tables SET current_status='available', current_reservation_id=NULL WHERE id=?").run(tableId);
    const create2Res = createMockRes();
    await handleRequest(
      createMockReq('POST', `/api/public/restaurants/${slug}/reservations`, {
        customer_name: 'Beatriz Expirada',
        customer_phone: '+595981000222',
        reservation_date: futureDateStr(2),
        reservation_time: '21:00',
        adults_count: 2,
        table_ids: [tableId],
        advance_dishes: [{ product_id: prodId, quantity: 1, unit_price: 100000 }]
      }, custHeaders),
      create2Res
    );
    assert.equal(create2Res.result.statusCode, 201);
    const pay2 = create2Res.result.json.payment;

    const expireRes = createMockRes();
    await handleRequest(
      createMockReq('POST', `/api/public/deposit-payments/${pay2.share_token}/simulate`, { action: 'expire' }),
      expireRes
    );
    assert.equal(expireRes.result.statusCode, 200);
    assert.equal(expireRes.result.json.payment.status, 'expired');
    assert.equal(expireRes.result.json.reservation.status, 'cancelled');
    const freedTable = db.prepare('SELECT current_status, current_reservation_id FROM restaurant_tables WHERE id=?').get(tableId);
    assert.equal(freedTable.current_status, 'available');
    assert.equal(freedTable.current_reservation_id, null);

    // 6. Terceira reserva: aprovação manual pela Recepção (confirm-deposit)
    const create3Res = createMockRes();
    await handleRequest(
      createMockReq('POST', `/api/public/restaurants/${slug}/reservations`, {
        customer_name: 'Pedro Espécie',
        customer_phone: '+595981000333',
        reservation_date: futureDateStr(3),
        reservation_time: '19:30',
        adults_count: 2,
        table_ids: [tableId],
        payment_method: 'cash',
        advance_dishes: [{ product_id: prodId, quantity: 1, unit_price: 100000 }]
      }, custHeaders),
      create3Res
    );
    assert.equal(create3Res.result.statusCode, 201);
    const res3 = create3Res.result.json.reservation;

    const receptionRes = createMockRes();
    await handleRequest(
      createMockReq('POST', `/api/restaurants/${restId}/reservations/${res3.id}/confirm-deposit`),
      receptionRes
    );
    assert.equal(receptionRes.result.statusCode, 200);
    assert.equal(receptionRes.result.json.reservation.status, 'confirmed');
    assert.equal(receptionRes.result.json.reservation.deposit_status, 'paid');
    assert.equal(receptionRes.result.json.payment.approved_by, 'reception');
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
    db.prepare('DELETE FROM users WHERE email=?').run(testEmail);
    db.close();
  }
});
