import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';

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

test('Booking BI Integração: RBAC, Multi-Tenant e Cenários Críticos', async () => {
  const prevAuthFlag = process.env.BI_AUTH_REQUIRED;
  process.env.BI_AUTH_REQUIRED = 'true';

  // Garante inicialização do schema
  await callApi('GET', '/api/health');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restAId = randomUUID();
  const restBId = randomUUID();
  const slugA = `bi-test-a-${restAId.slice(0, 6)}`;
  const slugB = `bi-test-b-${restBId.slice(0, 6)}`;
  const areaA = randomUUID();
  const tableA1 = randomUUID();
  const tableA2 = randomUUID();
  const tableA3 = randomUUID();
  const qr1 = `qr-${tableA1.slice(0, 8)}`;
  const qr2 = `qr-${tableA2.slice(0, 8)}`;
  const qr3 = `qr-${tableA3.slice(0, 8)}`;
  const catA = randomUUID();
  const prodPizza = randomUUID();
  const prodNew = randomUUID();
  const prodNoStock = randomUUID();
  const ownerEmail = `owner-${restAId.slice(0, 6)}@test.local`;
  const waiterEmail = `waiter-${restAId.slice(0, 6)}@test.local`;
  const custEmail = `cust-${restAId.slice(0, 6)}@test.local`;

  try {
    db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code,phone,city) VALUES (?,?,?,?,?,?,?,?)")
      .run(restAId, slugA, 'BI Test A', 'published', 'America/Asuncion', 'PYG', '595981000001', 'Asuncion');
    db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code,phone,city) VALUES (?,?,?,?,?,?,?,?)")
      .run(restBId, slugB, 'BI Test B', 'published', 'America/Asuncion', 'PYG', '595981000002', 'Asuncion');

    db.prepare("INSERT INTO restaurant_hours (id,restaurant_id,weekday,opens_at,closes_at,is_closed) VALUES (?,?,?,?,?,0)")
      .run(randomUUID(), restAId, 1, '18:00', '02:00');
    db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)")
      .run(areaA, restAId, 'Salão Principal', 'indoor');

    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status,active) VALUES (?,?,?,?,?,?,?,'available',1)")
      .run(tableA1, restAId, areaA, 'M1', 2, 4, qr1);
    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status,active) VALUES (?,?,?,?,?,?,?,'available',1)")
      .run(tableA2, restAId, areaA, 'M2', 2, 4, qr2);
    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status,active) VALUES (?,?,?,?,?,?,?,'available',1)")
      .run(tableA3, restAId, areaA, 'M3', 2, 4, qr3);

    db.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,1)")
      .run(catA, restAId, 'Pizzas', 1);
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,currency_code,availability_status,active) VALUES (?,?,?,?,?,?,?,1)")
      .run(prodPizza, restAId, catA, 'Pizza Margherita BI', 80000, 'PYG', 'available');
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,currency_code,availability_status,active) VALUES (?,?,?,?,?,?,?,1)")
      .run(prodNew, restAId, catA, 'Pizza Nova BI', 90000, 'PYG', 'available');
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,currency_code,availability_status,active) VALUES (?,?,?,?,?,?,?,1)")
      .run(prodNoStock, restAId, catA, 'Pizza Esgotada BI', 95000, 'PYG', 'unavailable');

    // 1. Login como platform_admin
    const loginAdmin = await callApi('POST', '/api/analytics/auth/login', {
      email: process.env.BI_ADMIN_EMAIL || 'admin@bookingrestaurantes.local',
      password: process.env.BI_ADMIN_PASSWORD || 'BookingBI@2026'
    });
    assert.equal(loginAdmin.status, 200);
    const adminAuth = { Authorization: `Bearer ${loginAdmin.json.token}` };

    // Cria owner do Restaurante A e garçons
    const regOwner = await callApi('POST', '/api/analytics/auth/users', {
      restaurant_id: restAId,
      name: 'Owner A',
      email: ownerEmail,
      password: 'Secret123!',
      role: 'owner'
    }, adminAuth);
    assert.equal(regOwner.status, 201);

    const waiter1Rec = await callApi('POST', '/api/analytics/waiters-manage', { restaurant_id: restAId, name: 'Garçom João' }, adminAuth);
    const waiter1Id = waiter1Rec.json.waiter.id;

    await callApi('POST', '/api/analytics/auth/users', {
      restaurant_id: restAId,
      name: 'Garçom João',
      email: waiterEmail,
      password: 'Secret123!',
      role: 'waiter',
      waiter_id: waiter1Id
    }, adminAuth);

    const loginOwner = await callApi('POST', '/api/analytics/auth/login', { email: ownerEmail, password: 'Secret123!' });
    const ownerAuth = { Authorization: `Bearer ${loginOwner.json.token}` };
    const loginWaiter = await callApi('POST', '/api/analytics/auth/login', { email: waiterEmail, password: 'Secret123!' });
    const waiterAuth = { Authorization: `Bearer ${loginWaiter.json.token}` };

    // Cenário: Sem autenticação (401), sem permissão (403), cross-tenant (403)
    assert.equal((await callApi('GET', `/api/analytics/financial?restaurant_id=${restAId}`)).status, 401);
    assert.equal((await callApi('GET', `/api/analytics/financial?restaurant_id=${restAId}`, null, waiterAuth)).status, 403);
    assert.equal((await callApi('GET', `/api/analytics/overview?restaurant_id=${restBId}`, null, ownerAuth)).status, 403);

    // Cenário: Restaurante sem vendas e sem custos (não inventa margem)
    const emptyFin = await callApi('GET', `/api/analytics/financial?restaurant_id=${restAId}&period=30d`, null, ownerAuth);
    assert.equal(emptyFin.status, 200);
    assert.equal(emptyFin.json.kpis.net_revenue, 0);
    assert.equal(emptyFin.json.kpis.cmv.available, false);
    assert.equal(emptyFin.json.kpis.gross_margin.available, false);
    assert.equal(emptyFin.json.kpis.operating_profit.available, false);

    // Cenário: Meta igual a zero
    const todayStr = new Date().toISOString().slice(0, 10);
    await callApi('POST', '/api/analytics/goals', {
      restaurant_id: restAId, kind: 'financial', period_type: 'daily', period_start: todayStr, period_end: todayStr, target_amount: 0
    }, ownerAuth);
    const zeroGoalFin = await callApi('GET', `/api/analytics/financial?restaurant_id=${restAId}&period=today`, null, ownerAuth);
    assert.equal(zeroGoalFin.json.kpis.goal.available, false);

    // Cadastra custo unitário manual de 30.000 ANTES da venda
    await callApi('POST', '/api/analytics/costs', { restaurant_id: restAId, product_id: prodPizza, manual_unit_cost: 30000 }, ownerAuth);

    // Garçom João na mesa M1 -> walk-in -> pedido -> transferência M1->M2 -> substituição para Garçom Pedro
    await callApi('PATCH', `/api/restaurants/${restAId}/operational/tables/${tableA1}/waiter`, { assigned_waiter_name: 'Garçom João' });
    await callApi('POST', `/api/restaurants/${restAId}/operational/walk-in`, { table_id: tableA1, guest_count: 4 });
    const orderRes = await callApi('POST', `/api/public/tables/${qr1}/orders`, {
      origin: 'waiter',
      items: [{ product_id: prodPizza, quantity: 2, unit_price: 80000 }]
    });
    assert.equal(orderRes.status, 201);

    const switchRes = await callApi('POST', `/api/public/tables/${qr1}/switch`, { target_table_id: tableA2 });
    assert.equal(switchRes.status, 200);

    await callApi('PATCH', `/api/restaurants/${restAId}/operational/tables/${tableA2}/waiter`, { assigned_waiter_name: 'Garçom Pedro' });

    // União de mesas M3 -> M2
    await callApi('POST', `/api/restaurants/${restAId}/operational/walk-in`, { table_id: tableA3, guest_count: 2 });
    const mergeRes = await callApi('POST', '/api/analytics/table-sessions', {
      restaurant_id: restAId, action: 'merge', source_table_id: tableA3, target_table_id: tableA2
    }, ownerAuth);
    assert.equal(mergeRes.status, 200);

    // Conta dividida (2 pagadores / 2 formas de pagamento) — não duplica receita de 160.000
    await callApi('POST', `/api/public/tables/${qr2}/checkout-complete`, {
      total_amount: 160000,
      payers_count: 2,
      split_type: 'equal',
      payments: [{ method: 'card', amount: 80000 }, { method: 'pix', amount: 80000 }]
    });

    // Alteração de custo após a venda para 75.000 NÃO altera CMV histórico (60.000)
    await callApi('POST', '/api/analytics/costs', { restaurant_id: restAId, product_id: prodPizza, manual_unit_cost: 75000 }, ownerAuth);

    const finAfter = await callApi('GET', `/api/analytics/financial?restaurant_id=${restAId}&period=30d`, null, ownerAuth);
    assert.equal(finAfter.json.kpis.net_revenue, 160000);
    assert.equal(finAfter.json.kpis.cmv.value, 60000);
    assert.equal(finAfter.json.kpis.gross_margin.value, 100000);
    assert.equal(finAfter.json.financial_integrity.received_amount, 160000);

    // Eventos duplicados e fora de ordem
    const idemKey = `ev-${randomUUID()}`;
    const ev1 = await callApi('POST', '/api/analytics/events', {
      event_type: 'product_viewed',
      restaurant_id: restAId,
      product_id: prodPizza,
      session_id: 'sess-1',
      anonymous_id: 'anon-1',
      idempotency_key: idemKey,
      occurred_at: new Date(Date.now() - 60000).toISOString()
    });
    assert.equal(ev1.json.results[0].deduplicated, false);

    const evDup = await callApi('POST', '/api/analytics/events', {
      event_type: 'product_viewed',
      restaurant_id: restAId,
      product_id: prodPizza,
      session_id: 'sess-1',
      anonymous_id: 'anon-1',
      idempotency_key: idemKey
    });
    assert.equal(evDup.json.results[0].deduplicated, true);

    // Reserva futura não entra no cálculo de no-show do período atual
    const custReg = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Cliente',
      last_name: 'Futuro',
      email: custEmail,
      password: 'Password123',
      lgpd_accepted: true
    });
    assert.equal(custReg.status, 201);
    const futureDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    await callApi('POST', `/api/public/restaurants/${slugA}/reservations`, {
      customer_name: 'Cliente Futuro',
      customer_phone: '595981999999',
      adults_count: 2,
      reservation_date: futureDate,
      reservation_time: '20:00'
    }, { Authorization: `Bearer ${custReg.json.token}` });
    const resMod = await callApi('GET', `/api/analytics/reservations?restaurant_id=${restAId}&period=today`, null, ownerAuth);
    assert.equal(resMod.json.kpis.no_show_rate_pct.available, false);

    // Demais módulos + Ranking de Reservas por Mesa + RBAC do garçom + Exportação CSV/XLSX/PDF
    const todayAsuncion = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Asuncion' }).format(new Date());
    const rTable1 = randomUUID();
    const rTable2 = randomUUID();
    const rTable3 = randomUUID();
    db.prepare('INSERT INTO reservations (id,restaurant_id,customer_name,customer_phone,adults_count,reservation_date,reservation_time,status) VALUES (?,?,?,?,?,?,?,?)')
      .run(rTable1, restAId, 'Res M1 A', '595981111111', 2, todayAsuncion, '19:30', 'confirmed');
    db.prepare('INSERT INTO reservations (id,restaurant_id,customer_name,customer_phone,adults_count,reservation_date,reservation_time,status) VALUES (?,?,?,?,?,?,?,?)')
      .run(rTable2, restAId, 'Res M1 B', '595981111112', 2, todayAsuncion, '20:30', 'checked_in');
    db.prepare('INSERT INTO reservations (id,restaurant_id,customer_name,customer_phone,adults_count,reservation_date,reservation_time,status) VALUES (?,?,?,?,?,?,?,?)')
      .run(rTable3, restAId, 'Res M2 A', '595981111113', 2, todayAsuncion, '21:00', 'confirmed');
    db.prepare('INSERT INTO reservation_tables (reservation_id, table_id) VALUES (?, ?)').run(rTable1, tableA1);
    db.prepare('INSERT INTO reservation_tables (reservation_id, table_id) VALUES (?, ?)').run(rTable2, tableA1);
    db.prepare('INSERT INTO reservation_tables (reservation_id, table_id) VALUES (?, ?)').run(rTable3, tableA2);

    const tblRes = await callApi('GET', `/api/analytics/tables?restaurant_id=${restAId}&period=30d`, null, ownerAuth);
    assert.equal(tblRes.status, 200);
    assert.equal(tblRes.json.kpis.total_table_reservations, 3);
    assert.equal(tblRes.json.kpis.most_reserved_table.table_code, 'M1');
    assert.equal(tblRes.json.kpis.most_reserved_table.count, 2);
    assert.equal(tblRes.json.kpis.least_reserved_table.table_code, 'M3');
    assert.equal(tblRes.json.kpis.least_reserved_table.count, 0);
    assert.deepEqual(tblRes.json.reservations_ranking.map(r => r.table_code), ['M1', 'M2', 'M3']);

    const tblDrillRes = await callApi('GET', `/api/analytics/drilldown?restaurant_id=${restAId}&period=30d&metric=table_reservations&entity_id=${tableA1}`, null, ownerAuth);
    assert.equal(tblDrillRes.status, 200);
    assert.equal(tblDrillRes.json.rows.length, 2);

    // Metas financeiras de mesa: padrão per_guest, específica por mesa e edição sem duplicação
    const gDefRes = await callApi('POST', '/api/analytics/goals', {
      restaurant_id: restAId,
      kind: 'table',
      scope_type: 'per_guest',
      target_per_guest: 80000,
      threshold_red_pct: 50,
      threshold_yellow_pct: 100,
      grace_period_min: 15
    }, ownerAuth);
    assert.equal(gDefRes.status, 201);

    const gTbl1Res = await callApi('POST', '/api/analytics/goals', {
      restaurant_id: restAId,
      kind: 'table',
      scope_type: 'table',
      table_id: tableA1,
      target_amount: 350000,
      threshold_red_pct: 40,
      threshold_yellow_pct: 100,
      grace_period_min: 10
    }, ownerAuth);
    assert.equal(gTbl1Res.status, 201);

    const gTbl1UpdateRes = await callApi('POST', '/api/analytics/goals', {
      id: gTbl1Res.json.id,
      restaurant_id: restAId,
      kind: 'table',
      scope_type: 'table',
      table_id: tableA1,
      target_amount: 420000,
      threshold_red_pct: 45,
      threshold_yellow_pct: 105,
      grace_period_min: 12
    }, ownerAuth);
    assert.equal(gTbl1UpdateRes.status, 201);
    assert.equal(gTbl1UpdateRes.json.id, gTbl1Res.json.id);

    const tblGoalsAfter = await callApi('GET', `/api/analytics/tables?restaurant_id=${restAId}&period=30d`, null, ownerAuth);
    assert.equal(tblGoalsAfter.status, 200);
    const m1Goal = tblGoalsAfter.json.tables.find(t => t.table_id === tableA1).goal_config;
    const m2Goal = tblGoalsAfter.json.tables.find(t => t.table_id === tableA2).goal_config;
    assert.equal(m1Goal.is_custom, true);
    assert.equal(m1Goal.target_amount, 420000);
    assert.equal(m1Goal.threshold_red_pct, 45);
    assert.equal(m2Goal.is_custom, false);
    assert.equal(m2Goal.source, 'per_guest');
    assert.equal(m2Goal.target_per_guest, 80000);
    const m1ActiveGoals = db.prepare("SELECT COUNT(*) AS cnt FROM table_goals WHERE restaurant_id=? AND scope_type='table' AND table_id=? AND active=1").get(restAId, tableA1);
    assert.equal(Number(m1ActiveGoals.cnt), 1);

    const wtrRes = await callApi('GET', `/api/analytics/waiters?restaurant_id=${restAId}&period=30d`, null, waiterAuth);
    assert.equal(wtrRes.status, 200);
    assert.ok(wtrRes.json.ranking.every(w => w.waiter_id === waiter1Id));

    const digRes = await callApi('GET', `/api/analytics/digital?restaurant_id=${restAId}&period=30d`, null, ownerAuth);
    assert.equal(digRes.json.kpis.product_views, 1);
    assert.ok(digRes.json.period?.start_date && digRes.json.period?.end_date);
    assert.equal(digRes.json.charts.daily_visits.length, 30);
    assert.equal(digRes.json.charts.daily_visits[0].date, digRes.json.period.start_date);
    assert.equal(digRes.json.charts.daily_visits[29].date, digRes.json.period.end_date);

    const dig7d = await callApi('GET', `/api/analytics/digital?restaurant_id=${restAId}&period=7d`, null, ownerAuth);
    assert.equal(dig7d.status, 200);
    assert.equal(dig7d.json.charts.daily_visits.length, 7);

    const digToday = await callApi('GET', `/api/analytics/digital?restaurant_id=${restAId}&period=today`, null, ownerAuth);
    assert.equal(digToday.status, 200);
    assert.equal(digToday.json.charts.daily_visits.length, 1);

    const menuRes = await callApi('GET', `/api/analytics/menu?restaurant_id=${restAId}&period=30d`, null, ownerAuth);
    assert.equal(menuRes.json.products_ranking.find(p => p.product_id === prodNew).views, 0);

    assert.equal((await callApi('GET', `/api/analytics/overview?restaurant_id=${restAId}&period=30d`, null, ownerAuth)).status, 200);

    const expCsv = await callApi('GET', `/api/analytics/export?restaurant_id=${restAId}&module=financial&format=csv`, null, ownerAuth);
    assert.equal(expCsv.status, 200);
    assert.ok(expCsv.text.includes('Faturamento'));

    const expXlsx = await callApi('GET', `/api/analytics/export?restaurant_id=${restAId}&module=financial&format=xlsx`, null, ownerAuth);
    assert.equal(expXlsx.status, 200);
    assert.equal(expXlsx.body.subarray(0, 2).toString(), 'PK');

    const expPdf = await callApi('GET', `/api/analytics/export?restaurant_id=${restAId}&module=financial&format=pdf`, null, ownerAuth);
    assert.equal(expPdf.status, 200);
    assert.ok(expPdf.text.startsWith('%PDF-1.4'));

    // Valida acesso aberto temporário quando BI_AUTH_REQUIRED não está 'true'
    process.env.BI_AUTH_REQUIRED = 'false';
    const openOv = await callApi('GET', `/api/analytics/overview?restaurant_id=${restAId}&period=30d`);
    assert.equal(openOv.status, 200);
    const openMe = await callApi('GET', `/api/analytics/auth/me?restaurant_id=${restAId}`);
    assert.equal(openMe.status, 200);
    assert.equal(openMe.json.temp_open_access, true);
  } finally {
    if (prevAuthFlag === undefined) delete process.env.BI_AUTH_REQUIRED;
    else process.env.BI_AUTH_REQUIRED = prevAuthFlag;
    db.prepare('DELETE FROM restaurants WHERE id IN (?, ?)').run(restAId, restBId);
    db.prepare('DELETE FROM users WHERE email IN (?, ?, ?)').run(ownerEmail, waiterEmail, custEmail);
  }
});
