import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';
import {
  buildReceptionReservationAlerts,
  cleanupPastReservationsAndCheckins,
  getLocalDateTimeParts,
  processNoShowReservations
} from '../lib/reservations/no-show.js';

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

async function callApi(method, url, bodyObj = null, headers = {}) {
  const req = createMockReq(method, url, bodyObj, headers);
  const res = createMockRes();
  await handleRequest(req, res);
  return res.out;
}

function wrapSyncDb(syncDb) {
  return {
    prepare(sql) {
      const stmt = syncDb.prepare(sql);
      return {
        get: async (...args) => stmt.get(...args),
        all: async (...args) => stmt.all(...args),
        run: async (...args) => stmt.run(...args)
      };
    }
  };
}

function addMinutesToLocal(tz, deltaMin) {
  const target = new Date(Date.now() + deltaMin * 60000);
  const p = getLocalDateTimeParts(tz, target);
  return {
    date: p.dateStr,
    time: `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
  };
}

test('No-Show diferenciado (15/30/60 min), extensão de tolerância, alertas de overstay e limpeza de antigos preservando futuras', async () => {
  await callApi('GET', '/api/health');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const rawDb = new DatabaseSync(dbPath);
  const db = wrapSyncDb(rawDb);

  const tz = 'America/Asuncion';
  const restId = randomUUID();
  const slug = `noshow-test-${restId.slice(0, 6)}`;
  const areaId = randomUUID();
  const tblConfirmed = randomUUID();
  const tblOnTheWay = randomUUID();
  const tblDepositPaid = randomUUID();
  const tblCheckedInOld = randomUUID();
  const tblFuture = randomUUID();
  const catId = randomUUID();
  const prodId = randomUUID();
  const custEmail = `noshow-${restId.slice(0, 6)}@test.local`;

  const pastDt = addMinutesToLocal(tz, -18); // 18 min atrás (passa de 15 min, não passa de 30/60)
  const veryOldDate = '2026-12-06';
  const tomorrow = addMinutesToLocal(tz, 24 * 60);

  const resConfirmedId = randomUUID();
  const resOnTheWayId = randomUUID();
  const resDepositPaidId = randomUUID();
  const resCheckedInOldId = randomUUID();
  const resFutureId = randomUUID();
  const advOrderId = randomUUID();

  try {
    rawDb.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)")
      .run(restId, slug, 'Restaurante NoShow Teste', 'published', tz, 'PYG');
    rawDb.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)")
      .run(areaId, restId, 'Salão', 'indoor');
    rawDb.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,1)")
      .run(catId, restId, 'Pratos', 1);
    rawDb.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,active) VALUES (?,?,?,?,?,1)")
      .run(prodId, restId, catId, 'Parrilla', 95000);

    // Registra cliente autenticado
    const reg = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'João', last_name: 'Teste', email: custEmail, password: 'Password123', lgpd_accepted: true
    });
    assert.equal(reg.status, 201);
    const customerId = reg.json.account.customer_id;

    // 1) Reserva confirmed com 18 min de atraso (tolerância padrão 15 -> deve expirar)
    rawDb.prepare(`INSERT INTO reservations (id,restaurant_id,customer_id,customer_name,customer_phone,reservation_date,reservation_time,status,deposit_status) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(resConfirmedId, restId, customerId, 'Atrasado Comum', '+5959810001', pastDt.date, pastDt.time, 'confirmed', 'none');

    // 2) Reserva on_the_way com 18 min de atraso (tolerância 30 -> NÃO deve expirar)
    rawDb.prepare(`INSERT INTO reservations (id,restaurant_id,customer_id,customer_name,customer_phone,reservation_date,reservation_time,status,deposit_status) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(resOnTheWayId, restId, customerId, 'Cliente A Caminho', '+5959810002', pastDt.date, pastDt.time, 'on_the_way', 'none');

    // 3) Reserva com sinal pago com 35 min de atraso (tolerância 60 -> NÃO deve expirar)
    const dt35 = addMinutesToLocal(tz, -35);
    rawDb.prepare(`INSERT INTO reservations (id,restaurant_id,customer_id,customer_name,customer_phone,reservation_date,reservation_time,status,deposit_status,deposit_amount) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(resDepositPaidId, restId, customerId, 'Cliente Sinal Pago', '+5959810003', dt35.date, dt35.time, 'confirmed', 'paid', 30000);

    // 4) Reserva checked_in antiga (06/12) -> NÃO deve ser liberada automaticamente, apenas gerar alerta overstay_table
    rawDb.prepare(`INSERT INTO reservations (id,restaurant_id,customer_id,customer_name,customer_phone,reservation_date,reservation_time,status,checked_in_at) VALUES (?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`)
      .run(resCheckedInOldId, restId, customerId, 'Mesa Esquecida 06/12', '+5959810004', veryOldDate, '20:00', 'checked_in');

    // 5) Reserva futura (amanhã) -> preservada após limpeza de antigos
    rawDb.prepare(`INSERT INTO reservations (id,restaurant_id,customer_id,customer_name,customer_phone,reservation_date,reservation_time,status) VALUES (?,?,?,?,?,?,?,?)`)
      .run(resFutureId, restId, customerId, 'Reserva Futura', '+5959810005', tomorrow.date, '20:00', 'confirmed');

    // Cria mesas vinculadas
    rawDb.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,current_status,current_reservation_id,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,1)")
      .run(tblConfirmed, restId, areaId, 'M-01', 4, 'reserved', resConfirmedId, `qr-${tblConfirmed.slice(0, 8)}`);
    rawDb.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,current_status,current_reservation_id,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,1)")
      .run(tblOnTheWay, restId, areaId, 'M-02', 4, 'reserved', resOnTheWayId, `qr-${tblOnTheWay.slice(0, 8)}`);
    rawDb.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,current_status,current_reservation_id,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,1)")
      .run(tblDepositPaid, restId, areaId, 'M-03', 4, 'reserved', resDepositPaidId, `qr-${tblDepositPaid.slice(0, 8)}`);
    rawDb.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,current_status,current_reservation_id,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,1)")
      .run(tblCheckedInOld, restId, areaId, 'M-04', 4, 'occupied', resCheckedInOldId, `qr-${tblCheckedInOld.slice(0, 8)}`);
    rawDb.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,current_status,current_reservation_id,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,1)")
      .run(tblFuture, restId, areaId, 'M-05', 4, 'reserved', resFutureId, `qr-${tblFuture.slice(0, 8)}`);

    for (const [rId, tId] of [[resConfirmedId, tblConfirmed], [resOnTheWayId, tblOnTheWay], [resDepositPaidId, tblDepositPaid], [resCheckedInOldId, tblCheckedInOld], [resFutureId, tblFuture]]) {
      rawDb.prepare('INSERT INTO reservation_tables (reservation_id,table_id) VALUES (?,?)').run(rId, tId);
    }

    // Pedido antecipado pendente na reserva comum
    rawDb.prepare("INSERT INTO table_orders (id,restaurant_id,table_id,reservation_id,origin,status) VALUES (?,?,?,?,'advance','pending')")
      .run(advOrderId, restId, tblConfirmed, resConfirmedId);

    rawDb.prepare("UPDATE customer_metrics SET reservations_count=5, checkins_count=1 WHERE customer_id=?").run(customerId);

    // Executa dashboard da recepção -> dispara lazy sweep + monta alertas
    const dash = await callApi('GET', `/api/restaurants/${restId}/operational/dashboard`);
    assert.equal(dash.status, 200);

    // M-01 deve ter virado available e resConfirmedId virado no_show
    assert.equal(rawDb.prepare('SELECT status FROM reservations WHERE id=?').get(resConfirmedId).status, 'no_show');
    assert.equal(rawDb.prepare('SELECT current_status, current_reservation_id FROM restaurant_tables WHERE id=?').get(tblConfirmed).current_status, 'available');
    assert.equal(rawDb.prepare('SELECT status FROM table_orders WHERE id=?').get(advOrderId).status, 'cancelled');
    assert.equal(rawDb.prepare('SELECT no_show_count FROM customer_metrics WHERE customer_id=?').get(customerId).no_show_count, 1);

    // M-02 (on_the_way), M-03 (sinal pago) e M-04 (checked_in antigo) devem permanecer preservadas
    assert.equal(rawDb.prepare('SELECT status FROM reservations WHERE id=?').get(resOnTheWayId).status, 'on_the_way');
    assert.equal(rawDb.prepare('SELECT status FROM reservations WHERE id=?').get(resDepositPaidId).status, 'confirmed');
    assert.equal(rawDb.prepare('SELECT status FROM reservations WHERE id=?').get(resCheckedInOldId).status, 'checked_in');
    assert.equal(rawDb.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(tblCheckedInOld).current_status, 'occupied');

    // Alertas devem incluir no_show_warning (para on_the_way / deposit_paid) e overstay_table (para M-04 de 06/12)
    assert.ok(dash.json.alerts.some(a => a.type === 'no_show_warning' && a.reservation_id === resOnTheWayId), 'Deve gerar alerta no_show_warning para reserva a caminho atrasada');
    assert.ok(dash.json.alerts.some(a => a.type === 'overstay_table' && a.table_id === tblCheckedInOld), 'Deve gerar alerta overstay_table para mesa ocupada desde 06/12');

    // Estender tolerância da reserva on_the_way em +15 min (passa de 30 para 45)
    const ext = await callApi('POST', `/api/restaurants/${restId}/reservations/${resOnTheWayId}/extend-grace`, { minutes: 15 });
    assert.equal(ext.status, 200);
    assert.equal(ext.json.grace_extension_min, 15);

    // Simular passagem do tempo (+20 min no futuro): on_the_way com 38 min totais NÃO expira porque tem 45 min após extensão;
    // mas sem extensão teria expirado.
    const sweepExt = await processNoShowReservations(db, {
      restaurantId: restId,
      nowDate: new Date(Date.now() + 20 * 60000)
    });
    assert.equal(rawDb.prepare('SELECT status FROM reservations WHERE id=?').get(resOnTheWayId).status, 'on_the_way');

    // Alterar política do restaurante (tolerância comum para 10 min e desabilitar auto-release) via PUT /pulse/settings
    const putCfg = await callApi('PUT', `/api/restaurants/${restId}/pulse/settings`, {
      no_show_auto_release_enabled: 0,
      no_show_grace_confirmed_min: 10,
      no_show_grace_on_the_way_min: 25,
      no_show_grace_deposit_paid_min: 50,
      no_show_warning_lead_min: 7
    });
    assert.equal(putCfg.status, 200);
    assert.equal(putCfg.json.settings.no_show_auto_release_enabled, 0);
    assert.equal(putCfg.json.settings.no_show_grace_confirmed_min, 10);

    // Se auto-release desabilitado, sweep não libera resDepositPaidId mesmo 120 min depois
    await processNoShowReservations(db, { restaurantId: restId, nowDate: new Date(Date.now() + 120 * 60000) });
    assert.equal(rawDb.prepare('SELECT status FROM reservations WHERE id=?').get(resDepositPaidId).status, 'confirmed');

    // Limpeza de reservas/check-ins antigos via endpoint: apaga 06/12, libera M-04, preserva reserva futura
    const cleanRes = await callApi('POST', `/api/restaurants/${restId}/operational/cleanup-past-reservations`, {});
    assert.equal(cleanRes.status, 200);
    assert.ok(cleanRes.json.deleted_reservations >= 1);
    assert.equal(rawDb.prepare('SELECT id FROM reservations WHERE id=?').get(resCheckedInOldId), undefined);
    assert.equal(rawDb.prepare('SELECT current_status, current_reservation_id FROM restaurant_tables WHERE id=?').get(tblCheckedInOld).current_status, 'available');
    assert.ok(rawDb.prepare('SELECT id FROM reservations WHERE id=?').get(resFutureId), 'Reserva futura deve permanecer preservada');

    // Check buildReceptionReservationAlerts com dados puros
    const pureAlerts = buildReceptionReservationAlerts(
      [{ id: 'r1', customer_name: 'Maria', reservation_date: veryOldDate, reservation_time: '19:00', status: 'confirmed', deposit_status: 'none' }],
      [{ id: 't1', table_code: 'M-99', current_status: 'occupied', reservation_date: veryOldDate, reservation_time: '19:00', customer_name: 'Maria', current_reservation_id: 'r1' }],
      { no_show_grace_confirmed_min: 15 },
      tz
    );
    assert.equal(pureAlerts.alerts.some(a => a.type === 'overstay_table' && a.is_past_day), true);
  } finally {
    rawDb.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
    rawDb.prepare('DELETE FROM users WHERE email=?').run(custEmail);
    rawDb.close();
  }
});
