import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ensureBookingAgentUsersTable } from '../lib/agents/daily-restaurant-booking-job.js';
import { runKdsAgentJob } from '../lib/agents/kds-agent-job.js';
import { runWaiterAgentJob } from '../lib/agents/waiter-agent-job.js';
import {
  BROWSER_USER_AGENT,
  DEFAULT_CONCURRENT_BOOKINGS,
  DEFAULT_USER_BOOKING_BASE_URL,
  MAX_DISHES_PER_VISIT,
  MAX_DRINKS_PER_VISIT,
  classifyMenuItems,
  decideKdsTaskAction,
  ensureDemoProductUnitCosts,
  ensureUserBookingTables,
  resolveDynamicReservationTime,
  runUserBookingJob,
  selectCustomerAccountsForBatch,
  splitCountAcrossRounds
} from '../lib/agents/user-booking-job.js';
import { POST as userBookingScheduleHandler } from '../api/schedules/user-booking.js';

function createAsyncSqliteAdapter() {
  const localDb = new DatabaseSync(':memory:');
  localDb.exec('PRAGMA foreign_keys = ON;');
  let inTx = false;

  return {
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
}

function makeJsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function createStatefulMockServer({ simulateNoShowRelease = true } = {}) {
  let mockNow = new Date('2026-12-18T22:30:00Z');
  const setMockNow = (d) => { mockNow = d; };
  const restaurants = [
    { id: 'r1', slug: 'casa-parrilla', name: 'Casa Parrilla', city: 'Assunção', country_code: 'PY', currency_code: 'PYG' },
    { id: 'r2', slug: 'bistro-lago', name: 'Bistrô do Lago', city: 'Foz do Iguaçu', country_code: 'BR', currency_code: 'BRL' },
    { id: 'r3', slug: 'forno-central', name: 'Forno Central', city: 'Ciudad del Este', country_code: 'PY', currency_code: 'PYG' },
    { id: 'r4', slug: 'cantina-sul', name: 'Cantina Sul', city: 'Encarnación', country_code: 'PY', currency_code: 'PYG' },
    { id: 'r5', slug: 'terraza-norte', name: 'Terraza Norte', city: 'Luque', country_code: 'PY', currency_code: 'PYG' },
    { id: 'r6', slug: 'brasa-oeste', name: 'Brasa Oeste', city: 'Curitiba', country_code: 'BR', currency_code: 'BRL' }
  ];

  const tablesBySlug = new Map();
  for (const r of restaurants) {
    tablesBySlug.set(r.slug, [
      { id: `${r.id}-t1`, table_code: 'M01', capacity_max: 4, status_color: 'green', available: true, fits_capacity: true, qr_code_token: `${r.id}-tok-1`, area_name: 'Salão' },
      { id: `${r.id}-t2`, table_code: 'M02', capacity_max: 4, status_color: 'green', available: true, fits_capacity: true, qr_code_token: `${r.id}-tok-2`, area_name: 'Terraço' }
    ]);
  }

  const menuBySlug = (slug) => [
    {
      name: 'Pratos Principais',
      products: [
        { id: `${slug}-p1`, name: 'Picanha na Brasa', price: 85000, preparation_time_target_min: 25, availability_status: 'available' },
        { id: `${slug}-p2`, name: 'Risoto de Funghi', price: 65000, preparation_time_target_min: 20, availability_status: 'available' }
      ]
    },
    {
      name: 'Bebidas',
      products: [
        { id: `${slug}-d1`, name: 'Água com Gás', price: 12000, is_beverage: true, preparation_time_target_min: 5, availability_status: 'available' },
        { id: `${slug}-d2`, name: 'Chopp Artesanal', price: 22000, is_beverage: true, preparation_time_target_min: 5, availability_status: 'available' }
      ]
    }
  ];

  const reservations = new Map();
  const payments = new Map();
  const orders = new Map();
  const waiterCalls = new Map();
  const tableOrdersTotalByToken = new Map();
  const calls = [];
  let seq = 1;

  const findTableByToken = (tok) => {
    for (const [slug, list] of tablesBySlug.entries()) {
      const t = list.find(item => item.qr_code_token === tok);
      if (t) return { slug, table: t };
    }
    return null;
  };

  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname;
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    const auth = init.headers?.Authorization || init.headers?.authorization || null;
    const userAgent = init.headers?.['User-Agent'] || init.headers?.['user-agent'] || null;
    calls.push({ method, path, search: u.search, auth, userAgent, body });

    if (path === '/principal.html' || path === '/detalhe.html' || path === '/reserva.html') {
      return new Response('<html>ok</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    if (path === '/api/analytics/events' && method === 'POST') {
      return makeJsonResponse(200, { ok: true, results: (body?.events || []).map(() => ({ ok: true })) });
    }

    const waiterAssignMatch = path.match(/^\/api\/restaurants\/([\w-]+)\/operational\/tables\/([\w-]+)\/waiter$/);
    if (waiterAssignMatch && method === 'PATCH') {
      return makeJsonResponse(200, { ok: true, assigned_waiter_name: body?.assigned_waiter_name || null });
    }

    if (path === '/api/customer/auth/login' && method === 'POST') {
      return makeJsonResponse(200, {
        token: `tok-${body.email}`,
        account: { user_id: `uid-${body.email}`, customer_id: `cid-${body.email}`, email: body.email, name: body.email }
      });
    }

    if (path === '/api/customer/favorites' && method === 'POST') return makeJsonResponse(201, { ok: true });
    if (path === '/api/customer/locations' && method === 'POST') return makeJsonResponse(201, { ok: true });
    if (path === '/api/customer/travel-mode' && method === 'PATCH') return makeJsonResponse(200, { ok: true, travel_mode_enabled: true });

    if (path === '/api/public/restaurants' && method === 'GET') {
      return makeJsonResponse(200, { restaurants });
    }

    const availMatch = path.match(/^\/api\/public\/restaurants\/([\w-]+)\/reservation-availability$/);
    if (availMatch && method === 'GET') {
      const slug = availMatch[1];
      if (simulateNoShowRelease) {
        for (const resv of reservations.values()) {
          if (resv.slug === slug && resv.special_notes?.includes('[NO-SHOW-TEST]')) {
            resv.status = 'no_show';
          }
        }
      }
      return makeJsonResponse(200, {
        restaurant: restaurants.find(r => r.slug === slug),
        tables: tablesBySlug.get(slug) || [],
        special_resources: [{ id: `sr-${slug}`, name: 'Cadeirão', total_quantity: 4 }]
      });
    }

    const detailMatch = path.match(/^\/api\/public\/restaurants\/([\w-]+)$/);
    if (detailMatch && method === 'GET') {
      const slug = detailMatch[1];
      const rest = restaurants.find(r => r.slug === slug);
      return makeJsonResponse(200, {
        ...rest,
        menu_price_visibility: u.searchParams.get('context') === 'reservation' && auth ? 'pre_reservation' : 'table_only',
        menu: menuBySlug(slug)
      });
    }

    const resCreateMatch = path.match(/^\/api\/public\/restaurants\/([\w-]+)\/reservations$/);
    if (resCreateMatch && method === 'POST') {
      const slug = resCreateMatch[1];
      const rest = restaurants.find(r => r.slug === slug);
      const id = `resv-${seq++}`;
      const tables = tablesBySlug.get(slug) || [];
      const chosen = (body.table_ids?.length ? tables.find(t => t.id === body.table_ids[0]) : tables[0]) || tables[0];
      const hasAdvance = Array.isArray(body.advance_dishes) && body.advance_dishes.length > 0;
      const subtotal = hasAdvance ? body.advance_dishes.reduce((s, d) => s + d.unit_price * d.quantity, 0) : 0;
      const depositAmount = hasAdvance ? Math.round(subtotal * 0.3) : 0;
      const resv = {
        id,
        slug,
        restaurant_id: rest.id,
        table_id: chosen.id,
        table_token: chosen.qr_code_token,
        table_code: chosen.table_code,
        status: hasAdvance ? 'pending' : 'confirmed',
        deposit_status: hasAdvance ? 'pending' : 'none',
        deposit_amount: depositAmount,
        special_notes: body.special_notes || ''
      };
      reservations.set(id, resv);

      let payment = null;
      let orderId = null;
      if (hasAdvance) {
        orderId = `ord-${seq++}`;
        const taskId = `task-${seq++}`;
        orders.set(orderId, {
          id: orderId,
          restaurant_id: rest.id,
          status: 'pending',
          origin: 'advance',
          estimated_prep_time_min: 25,
          reservation_id: id,
          reservation_status: resv.status,
          reservation_date: body.reservation_date,
          reservation_time: body.reservation_time,
          total: subtotal,
          tasks: [{ id: taskId, order_id: orderId, status: 'queued', started_at: null, quantity: 1 }]
        });
        tableOrdersTotalByToken.set(chosen.qr_code_token, (tableOrdersTotalByToken.get(chosen.qr_code_token) || 0) + subtotal);
        const shareToken = `pay-${id}`;
        payment = { id: `pm-${id}`, share_token: shareToken, reservation_id: id, status: 'pending', amount: depositAmount };
        payments.set(shareToken, payment);
      }

      // Simula bug real: retorna 201 mesmo para double-booking, data passada, capacidade e recurso inválido
      return makeJsonResponse(201, {
        reservation: resv,
        tables: [chosen],
        order_id: orderId,
        payment
      });
    }

    const guestsMatch = path.match(/^\/api\/public\/reservations\/([\w-]+)\/guests$/);
    if (guestsMatch && method === 'POST') return makeJsonResponse(201, { ok: true });

    const simMatch = path.match(/^\/api\/public\/deposit-payments\/([\w-]+)\/simulate$/);
    if (simMatch && method === 'POST') {
      const p = payments.get(simMatch[1]);
      if (!p) return makeJsonResponse(404, { error: 'Not found' });
      const r = reservations.get(p.reservation_id);
      if (body.action === 'decline') p.status = 'failed';
      if (body.action === 'approve') {
        p.status = 'paid';
        r.status = 'confirmed';
        r.deposit_status = 'paid';
      }
      return makeJsonResponse(200, { ok: true, payment: p, reservation: r });
    }

    const otwMatch = path.match(/^\/api\/public\/reservations\/([\w-]+)\/on-the-way$/);
    if (otwMatch && method === 'POST') {
      const r = reservations.get(otwMatch[1]);
      if (!r) return makeJsonResponse(404, { error: 'Not found' });
      if (r.deposit_amount > 0 && r.deposit_status !== 'paid') {
        return makeJsonResponse(402, { error: 'Sinal pendente' });
      }
      r.status = 'on_the_way';
      for (const ord of orders.values()) {
        if (ord.reservation_id === r.id) ord.reservation_status = 'on_the_way';
      }
      // Bug real: não exige auth
      return makeJsonResponse(200, { ok: true, status: 'on_the_way' });
    }

    const resGetMatch = path.match(/^\/api\/public\/reservations\/([\w-]+)$/);
    if (resGetMatch && method === 'GET') {
      const r = reservations.get(resGetMatch[1]);
      if (!r) return makeJsonResponse(404, { error: 'Not found' });
      // Bug real: não exige auth e expõe reserva
      return makeJsonResponse(200, { reservation: r });
    }

    const checkInMatch = path.match(/^\/api\/public\/tables\/([\w-]+)\/check-in$/);
    if (checkInMatch && method === 'POST') {
      return makeJsonResponse(200, { ok: true });
    }

    const menuMatch = path.match(/^\/api\/public\/tables\/([\w-]+)\/menu$/);
    if (menuMatch && method === 'GET') {
      const found = findTableByToken(menuMatch[1]);
      return makeJsonResponse(200, { menu: menuBySlug(found.slug), currency_code: 'PYG' });
    }

    const tableStatusMatch = path.match(/^\/api\/public\/tables\/([\w-]+)\/status$/);
    if (tableStatusMatch && method === 'GET') {
      const found = findTableByToken(tableStatusMatch[1]);
      const others = (tablesBySlug.get(found.slug) || []).filter(t => t.qr_code_token !== menuMatch?.at(1) && t.id !== found.table.id);
      return makeJsonResponse(200, { table: found.table, free_tables_for_switch: others });
    }

    const switchMatch = path.match(/^\/api\/public\/tables\/([\w-]+)\/switch$/);
    if (switchMatch && method === 'POST') {
      const found = findTableByToken(switchMatch[1]);
      const target = (tablesBySlug.get(found.slug) || []).find(t => t.id === body.target_table_id);
      const oldTotal = tableOrdersTotalByToken.get(switchMatch[1]) || 0;
      tableOrdersTotalByToken.set(target.qr_code_token, (tableOrdersTotalByToken.get(target.qr_code_token) || 0) + oldTotal);
      return makeJsonResponse(200, { ok: true, new_table_code: target.table_code, new_qr_code_token: target.qr_code_token });
    }

    const ordersMatch = path.match(/^\/api\/public\/tables\/([\w-]+)\/orders$/);
    if (ordersMatch && method === 'POST') {
      const tok = ordersMatch[1];
      if (body.action === 'call_waiter') {
        const callId = `wc-${seq++}`;
        waiterCalls.set(callId, { status: 'pending' });
        return makeJsonResponse(200, { ok: true, call_id: callId });
      }
      if (body.action === 'request_bill') {
        return makeJsonResponse(200, { ok: true });
      }
      const orderId = `ord-${seq++}`;
      const ordTotal = (body.items || []).reduce((s, it) => s + Number(it.unit_price || 0) * Number(it.quantity || 1), 0);
      const restIdForTok = restaurants.find(r => r.slug === findTableByToken(tok)?.slug)?.id || null;
      const tasks = (body.items || []).map(() => ({
        id: `task-${seq++}`,
        order_id: orderId,
        status: 'queued',
        started_at: null,
        quantity: 1
      }));
      tableOrdersTotalByToken.set(tok, (tableOrdersTotalByToken.get(tok) || 0) + ordTotal);
      orders.set(orderId, {
        id: orderId,
        restaurant_id: restIdForTok,
        status: 'pending',
        origin: body.origin || 'tablet',
        estimated_prep_time_min: 18,
        total: ordTotal,
        tasks
      });
      // Bug real: aceita unit_price manipulado / mesa livre
      return makeJsonResponse(201, { ok: true, order_id: orderId });
    }

    const onTheWayCallMatch = path.match(/^\/api\/restaurants\/([\w-]+)\/operational\/waiter-calls\/([\w-]+)\/on-the-way$/);
    if (onTheWayCallMatch && method === 'POST') {
      const c = waiterCalls.get(onTheWayCallMatch[2]);
      if (c) c.on_the_way_at = mockNow.toISOString();
      return makeJsonResponse(200, { ok: true, on_the_way: true });
    }

    const attendMatch = path.match(/^\/api\/restaurants\/([\w-]+)\/operational\/waiter-calls\/([\w-]+)\/attend$/);
    if (attendMatch && method === 'POST') {
      const c = waiterCalls.get(attendMatch[2]);
      if (c) c.status = 'attended';
      return makeJsonResponse(200, { ok: true });
    }

    const kdsBoardMatch = path.match(/^\/api\/restaurants\/([\w-]+)\/kds\/station-tasks$/);
    if (kdsBoardMatch && method === 'GET') {
      const restId = kdsBoardMatch[1];
      const tickets = [...orders.values()]
        .filter(o => o.restaurant_id === restId && ['pending', 'preparing', 'ready'].includes(o.status))
        .map(o => ({ ...o }));
      return makeJsonResponse(200, { tickets, station: { code: 'expo', is_expo: 1 } });
    }

    const kdsBumpMatch = path.match(/^\/api\/restaurants\/([\w-]+)\/kds\/tasks\/([\w-]+)\/bump$/);
    if (kdsBumpMatch && method === 'PATCH') {
      const taskId = kdsBumpMatch[2];
      for (const ord of orders.values()) {
        const task = (ord.tasks || []).find(t => t.id === taskId);
        if (!task) continue;
        if (body?.next_status === 'preparing') {
          task.status = 'preparing';
          task.started_at = task.started_at || mockNow.toISOString();
          ord.status = 'preparing';
          return makeJsonResponse(200, { ok: true, task_id: taskId, status: 'preparing' });
        }
        task.status = 'station_ready';
        if ((ord.tasks || []).every(t => t.status === 'station_ready')) {
          ord.status = 'ready';
        }
        return makeJsonResponse(200, { ok: true, task_id: taskId, status: 'station_ready' });
      }
      return makeJsonResponse(404, { error: 'Tarefa não encontrada' });
    }

    const kdsStatusMatch = path.match(/^\/api\/restaurants\/([\w-]+)\/kds\/orders\/([\w-]+)\/status$/);
    if (kdsStatusMatch && method === 'PATCH') {
      const o = orders.get(kdsStatusMatch[2]);
      if (o) o.status = body.status;
      return makeJsonResponse(200, { ok: true, status: body.status });
    }

    const sumMatch = path.match(/^\/api\/public\/tables\/([\w-]+)\/checkout-summary$/);
    if (sumMatch && method === 'GET') {
      const total = tableOrdersTotalByToken.get(sumMatch[1]) || 0;
      // Simula bug real: não filtra pedidos antigos após checkout
      return makeJsonResponse(200, {
        ok: true,
        items: total > 0 ? [{ id: 'it-1', total_price: total }] : [],
        total_amount: total,
        deposit_paid_amount: 0,
        net_total_amount: total,
        currency_code: 'PYG'
      });
    }

    const completeMatch = path.match(/^\/api\/public\/tables\/([\w-]+)\/checkout-complete$/);
    if (completeMatch && method === 'POST') {
      // Simula bug real: aceita checkout subpago / em mesa livre
      return makeJsonResponse(200, { ok: true, payment_id: `tp-${seq++}` });
    }

    const markCleanMatch = path.match(/^\/api\/restaurants\/([\w-]+)\/operational\/tables\/([\w-]+)\/mark-clean$/);
    if (markCleanMatch && method === 'POST') {
      return makeJsonResponse(200, { ok: true, table_id: markCleanMatch[2], table_status: 'available' });
    }

    return makeJsonResponse(404, { error: `Rota não mockada: ${method} ${path}` });
  };

  return { fetchFn, calls, reservations, waiterCalls, orders, setMockNow };
}

test('classifyMenuItems e splitCountAcrossRounds classificam e distribuem corretamente', () => {
  const { dishes, drinks } = classifyMenuItems([
    { name: 'Entradas', products: [{ id: 'p1', name: 'Bruschetta', price: 30000 }] },
    { name: 'Bebidas', products: [{ id: 'd1', name: 'Suco Natural', price: 15000 }, { id: 'd2', name: 'Água', price: 8000, availability_status: 'unavailable' }] }
  ]);
  assert.equal(dishes.length, 1);
  assert.equal(drinks.length, 1);
  assert.equal(drinks[0].id, 'd1');

  for (let n = 1; n <= 10; n++) {
    const parts = splitCountAcrossRounds(n, 3);
    assert.equal(parts.reduce((a, b) => a + b, 0), n);
    assert.ok(parts[0] >= 1);
  }
});

test('runUserBookingJob em dryRun não chama fetch nem cria tabelas', async () => {
  const db = createAsyncSqliteAdapter();
  let fetchCalled = false;

  const result = await runUserBookingJob({
    db,
    dryRun: true,
    now: new Date('2026-12-18T22:30:00Z'), // 19:30 America/Asuncion
    fetchFn: async () => {
      fetchCalled = true;
      throw new Error('fetch não deve rodar em dryRun');
    }
  });

  assert.equal(fetchCalled, false);
  assert.equal(result.action, 'dry_run');
  assert.equal(result.concurrentBookings, DEFAULT_CONCURRENT_BOOKINGS);
  assert.equal(result.includeNoShow, true);
  assert.equal(result.visitDurationMin, 90);
  assert.equal(result.phaseIntervalMin, 15);
  assert.equal(result.timelinePhases.length, 7);
  assert.ok(result.faultProbesPlanned.includes('double_booking_same_table'));
  assert.ok(result.faultProbesPlanned.includes('no_show_auto_release'));

  const tbl = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_booking_visits'").get();
  assert.equal(tbl, undefined);
});

test('runUserBookingJob retorna idle fora da janela de início sem visitas ativas', async () => {
  const db = createAsyncSqliteAdapter();
  const result = await runUserBookingJob({
    db,
    now: new Date('2026-12-18T17:00:00Z'), // 14:00 America/Asuncion
    fetchFn: async () => { throw new Error('não deve chamar fetch'); }
  });

  assert.equal(result.action, 'idle');
  assert.equal(result.activeVisitsCount, 0);
});

test('ciclo completo de 1h30 (5 reservas simultâneas + rodízio + no-show + kds/waiter-agent + PDF reports)', async () => {
  const db = createAsyncSqliteAdapter();
  await ensureBookingAgentUsersTable(db);
  await db.prepare(`
    INSERT INTO booking_agent_users (id, run_date, slot_number, execution_id, user_id, customer_id, first_name, last_name, email, base_url, status)
    VALUES (?, '2026-12-18', 1, 'seed', 'u-1', 'c-1', 'Aline', 'Rocha', 'aline.rocha.8025@example.com', ?, 'ok')
  `).run(randomUUID(), DEFAULT_USER_BOOKING_BASE_URL);

  const mock = createStatefulMockServer({ simulateNoShowRelease: true });
  const t0 = new Date('2026-12-18T22:30:00Z'); // 19:30 America/Asuncion
  mock.setMockNow(t0);

  assert.equal(DEFAULT_CONCURRENT_BOOKINGS, 5);

  // Tick 0: T+0 (19:30)
  const start = await runUserBookingJob({
    db,
    now: t0,
    executionId: 'exec-tick-0',
    demoOnly: false,
    writeLocalPdf: false,
    fetchFn: mock.fetchFn
  });
  assert.equal(start.action, 'started');
  assert.equal(start.launchedCount, 5);
  assert.equal(start.failedCount, 0);
  const slugs = new Set(start.visits.map(v => v.restaurantSlug));
  assert.equal(slugs.size, 5, 'As 5 reservas devem ser em restaurantes distintos');
  assert.ok(start.noShowTest?.reservationId);
  assert.ok(start.bugsExposedCount >= 6, `Esperava >= 6 bugs expostos, obteve ${start.bugsExposedCount}`);

  // Idempotência por executionId
  const dup = await runUserBookingJob({
    db,
    now: t0,
    executionId: 'exec-tick-0',
    writeLocalPdf: false,
    fetchFn: mock.fetchFn
  });
  assert.equal(dup.action, 'skipped');
  assert.equal(dup.reason, 'duplicate_execution');

  // Tick 1..6 (T+15, T+30, T+45, T+60, T+75, T+90) com kds-agent e waiter-agent intercalados
  const offsets = [15, 30, 45, 60, 75, 90];
  for (let i = 0; i < offsets.length; i++) {
    const kdsWaiterTick1 = new Date(t0.getTime() + (offsets[i] - 10) * 60 * 1000);
    mock.setMockNow(kdsWaiterTick1);
    await runKdsAgentJob({ db, now: kdsWaiterTick1, ignoreWindow: true, fetchFn: mock.fetchFn });
    await runWaiterAgentJob({ db, now: kdsWaiterTick1, ignoreWindow: true, fetchFn: mock.fetchFn });

    const tickTime = new Date(t0.getTime() + offsets[i] * 60 * 1000);
    mock.setMockNow(tickTime);
    const tickRes = await runUserBookingJob({
      db,
      now: tickTime,
      executionId: `exec-tick-${i + 1}`,
      writeLocalPdf: false,
      fetchFn: mock.fetchFn
    });
    assert.equal(tickRes.action, 'advanced', `Tick T+${offsets[i]} deve avançar visitas`);
  }

  const allVisits = await db.prepare('SELECT * FROM user_booking_visits ORDER BY booking_index').all();
  assert.equal(allVisits.length, 6);
  const fullVisits = allVisits.filter(v => v.booking_type === 'full_visit');
  const noShowVisit = allVisits.find(v => v.booking_type === 'no_show_test');

  for (const v of fullVisits) {
    assert.equal(v.phase, 'completed');
    assert.equal(v.status, 'completed');
    assert.ok(v.ordered_dishes >= 1 && v.ordered_dishes <= MAX_DISHES_PER_VISIT);
    assert.ok(v.ordered_drinks >= 1 && v.ordered_drinks <= MAX_DRINKS_PER_VISIT);
  }
  assert.equal(noShowVisit.phase, 'no_show_verified');
  assert.equal(noShowVisit.status, 'completed');

  // Verifica que os relatórios de visita foram persistidos no banco
  const reports = await db.prepare('SELECT * FROM user_booking_visit_reports').all();
  assert.equal(reports.length, 6, 'Deve gerar relatório para as 5 visitas completas + 1 no-show');

  // Verifica split bill na visita #1 e troca de mesa na visita #2
  const checkoutCalls = mock.calls.filter(c => c.path.endsWith('/checkout-complete') && c.body?.total_amount > 10);
  assert.ok(checkoutCalls.some(c => c.body.payers_count === 2), 'Deve exercitar split bill com 2 pagantes');
  assert.ok(mock.calls.some(c => c.path.endsWith('/switch')), 'Deve exercitar troca de mesa');
  assert.ok(mock.calls.some(c => c.path === '/api/customer/favorites'), 'Deve favoritar restaurante');
  assert.ok(mock.calls.some(c => c.path === '/api/customer/travel-mode'), 'Deve ativar Modo Viagem');

  // Verifica sondas pós-checkout e no-show
  const probes = await db.prepare('SELECT probe_key, verdict FROM user_booking_fault_probes').all();
  const byKey = new Map(probes.map(p => [p.probe_key, p.verdict]));
  assert.equal(byKey.get('on_the_way_before_deposit'), 'expected_blocked');
  assert.equal(byKey.get('no_show_auto_release'), 'expected_blocked');
  assert.equal(byKey.get('double_booking_same_table'), 'bug_exposed');
  assert.equal(byKey.get('past_date_reservation'), 'bug_exposed');
  assert.equal(byKey.get('over_capacity_reservation'), 'bug_exposed');
  assert.equal(byKey.get('invalid_resource_stock'), 'bug_exposed');
  assert.equal(byKey.get('unauthenticated_on_the_way'), 'bug_exposed');
  assert.equal(byKey.get('unauthenticated_reservation_read'), 'bug_exposed');
  assert.equal(byKey.get('checkout_summary_leaks_past_orders'), 'bug_exposed');
  assert.equal(byKey.get('tampered_order_price'), 'bug_exposed');
  assert.equal(byKey.get('underpaid_checkout_on_free_table'), 'bug_exposed');

  // Verifica telemetria digital (User-Agent de navegador, funil completo + sessões de navegação e vínculo com reserva)
  const analyticsCalls = mock.calls.filter(c => c.path === '/api/analytics/events' && c.method === 'POST');
  assert.ok(analyticsCalls.length >= 3, 'Deve enviar lotes de eventos digitais para /api/analytics/events');
  assert.ok(analyticsCalls.every(c => c.userAgent === BROWSER_USER_AGENT), 'Todos os eventos digitais devem usar User-Agent de navegador');
  const allEvents = analyticsCalls.flatMap(c => c.body?.events || []);
  for (const evType of ['search_performed', 'restaurant_impression', 'restaurant_viewed', 'menu_viewed', 'product_viewed', 'product_added_to_cart', 'reservation_clicked', 'reservation_started']) {
    assert.ok(allEvents.some(e => e.event_type === evType), `Evento digital esperado ausente: ${evType}`);
  }
  assert.ok(allEvents.every(e => e.metadata?.is_test !== true), 'Nunca deve marcar eventos com is_test=true');
  // Verifica que o KDS iniciou tarefas em um tick e concluiu em outro (com tempo entre iniciar e pronto)
  const kdsBumpCalls = mock.calls.filter(c => c.path.includes('/kds/tasks/') && c.path.endsWith('/bump'));
  const startBumps = kdsBumpCalls.filter(c => c.body?.next_status === 'preparing');
  const finishBumps = kdsBumpCalls.filter(c => c.body?.next_status !== 'preparing');
  assert.ok(startBumps.length >= 3, 'Deve iniciar tarefas no KDS via bump next_status=preparing');
  assert.ok(finishBumps.length >= 3, 'Deve concluir tarefas no KDS em tick posterior após tempo de preparo');

  const resCreateCalls = mock.calls.filter(c => c.path.endsWith('/reservations') && c.method === 'POST' && !String(c.body?.special_notes || '').includes('FAULT-PROBE') && !String(c.body?.special_notes || '').includes('NO-SHOW-TEST'));
  assert.ok(resCreateCalls.every(c => Boolean(c.body?.session_id) && Boolean(c.body?.source)), 'Reservas principais devem carregar session_id e source da sessão digital');
});

test('decideKdsTaskAction decide quando iniciar prato antecipado e respeita tempo entre iniciar e pronto', () => {
  const baseNow = new Date('2026-12-18T22:00:00Z'); // 19:00 America/Asuncion

  // Prato antecipado com reserva confirmada às 21:00 (2h depois) e cliente ainda não está a caminho -> WAIT
  const earlyAdvance = decideKdsTaskAction(
    { origin: 'advance', reservation_status: 'confirmed', reservation_date: '2026-12-18', reservation_time: '21:00', estimated_prep_time_min: 20 },
    { id: 't1', status: 'queued' },
    { now: baseNow }
  );
  assert.equal(earlyAdvance.action, 'wait');

  // Cliente avisou que está a caminho -> START
  const onTheWayAdvance = decideKdsTaskAction(
    { origin: 'advance', reservation_status: 'on_the_way', reservation_date: '2026-12-18', reservation_time: '21:00', estimated_prep_time_min: 20 },
    { id: 't1', status: 'queued' },
    { now: baseNow }
  );
  assert.equal(onTheWayAdvance.action, 'start');

  // Janela de preparo (faltam 15 min para reserva de 20 min) -> START
  const prepWindowAdvance = decideKdsTaskAction(
    { origin: 'advance', reservation_status: 'confirmed', reservation_date: '2026-12-18', reservation_time: '19:15', estimated_prep_time_min: 20 },
    { id: 't1', status: 'queued' },
    { now: baseNow }
  );
  assert.equal(prepWindowAdvance.action, 'start');

  // Iniciado há apenas 2 min -> WAIT (não pode pular direto para pronto!)
  const tooEarlyFinish = decideKdsTaskAction(
    { origin: 'advance', estimated_prep_time_min: 20 },
    { id: 't1', status: 'preparing', started_at: new Date(baseNow.getTime() - 2 * 60 * 1000).toISOString() },
    { now: baseNow }
  );
  assert.equal(tooEarlyFinish.action, 'wait');

  // Iniciado há 15 min -> COMPLETE
  const readyToFinish = decideKdsTaskAction(
    { origin: 'advance', estimated_prep_time_min: 20 },
    { id: 't1', status: 'preparing', started_at: new Date(baseNow.getTime() - 15 * 60 * 1000).toISOString() },
    { now: baseNow }
  );
  assert.equal(readyToFinish.action, 'complete');
});

test('BI: ensureDemoProductUnitCosts, atribuição/turno de garçom, limpeza de mesa e biMetrics sem metas/custos fixos falsos', async () => {
  const db = createAsyncSqliteAdapter();
  await db.exec(`
    CREATE TABLE restaurants (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL);
    CREATE TABLE products (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL, name TEXT NOT NULL, price REAL NOT NULL, manual_unit_cost REAL, cost_source TEXT);
    CREATE TABLE waiters (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE waiter_shifts (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL, waiter_id TEXT NOT NULL, shift_name TEXT, started_at TEXT NOT NULL, ended_at TEXT, worked_minutes INTEGER, notes TEXT);
    CREATE TABLE table_sessions (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL, table_id TEXT NOT NULL, reservation_id TEXT, occupied_at TEXT NOT NULL, cleaning_started_at TEXT, cleaning_completed_at TEXT, updated_at TEXT);
    CREATE TABLE waiter_calls (id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL, table_id TEXT NOT NULL, waiter_id TEXT, status TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  `);

  await db.prepare("INSERT INTO restaurants (id, slug, name) VALUES ('r1', 'casa-demo-01', 'Casa Demo 01')").run();
  await db.prepare("INSERT INTO restaurants (id, slug, name) VALUES ('r-real', 'restaurante-real', 'Restaurante Real')").run();
  await db.prepare("INSERT INTO products (id, restaurant_id, name, price, manual_unit_cost, cost_source) VALUES ('p1', 'r1', 'Picanha', 100000, NULL, NULL)").run();
  await db.prepare("INSERT INTO products (id, restaurant_id, name, price, manual_unit_cost, cost_source) VALUES ('p2', 'r1', 'Vinho', 80000, 35000, 'manual')").run();
  await db.prepare("INSERT INTO products (id, restaurant_id, name, price, manual_unit_cost, cost_source) VALUES ('p3', 'r-real', 'Real Dish', 90000, NULL, NULL)").run();
  await db.prepare("INSERT INTO waiters (id, restaurant_id, name, active) VALUES ('w1', 'r1', 'Lucas Almeida', 1)").run();

  const updatedDemo = await ensureDemoProductUnitCosts(db, 'r1');
  assert.equal(updatedDemo, 1, 'Deve atualizar apenas produto demo sem manual_unit_cost');
  const p1 = await db.prepare('SELECT manual_unit_cost, cost_source FROM products WHERE id=?').get('p1');
  assert.ok(p1.manual_unit_cost >= 26000 && p1.manual_unit_cost <= 38000);
  assert.equal(p1.cost_source, 'manual');
  const p2 = await db.prepare('SELECT manual_unit_cost FROM products WHERE id=?').get('p2');
  assert.equal(p2.manual_unit_cost, 35000, 'Não deve sobrescrever custo manual existente');

  const updatedReal = await ensureDemoProductUnitCosts(db, 'r-real');
  assert.equal(updatedReal, 0, 'Nunca deve alterar custos de restaurante não-demo');
  const p3 = await db.prepare('SELECT manual_unit_cost FROM products WHERE id=?').get('p3');
  assert.equal(p3.manual_unit_cost, null);

  // Roda ciclo completo no r1 para verificar garçom, turno, limpeza e biMetrics
  await ensureBookingAgentUsersTable(db);
  await db.prepare(`
    INSERT INTO booking_agent_users (id, run_date, slot_number, execution_id, user_id, customer_id, first_name, last_name, email, base_url, status)
    VALUES (?, '2026-12-18', 1, 'seed', 'u-1', 'c-1', 'Aline', 'Rocha', 'aline.bi@example.com', ?, 'ok')
  `).run(randomUUID(), DEFAULT_USER_BOOKING_BASE_URL);

  const mock = createStatefulMockServer({ simulateNoShowRelease: true });
  const t0 = new Date('2026-12-18T22:30:00Z');
  const started = await runUserBookingJob({
    db,
    now: t0,
    count: 1,
    includeNoShow: false,
    runProbes: false,
    demoOnly: false,
    writeLocalPdf: false,
    fetchFn: async (url, init) => {
      if (new URL(url).pathname === '/api/public/restaurants') {
        return makeJsonResponse(200, { restaurants: [{ id: 'r1', slug: 'casa-parrilla', name: 'Casa Parrilla', city: 'Assunção', country_code: 'PY' }] });
      }
      return mock.fetchFn(url, init);
    }
  });
  assert.equal(started.launchedCount, 1);

  // waiter-agent é quem atribui o garçom e abre o turno quando há visita ativa
  await runWaiterAgentJob({
    db,
    now: t0,
    ignoreWindow: true,
    fetchFn: mock.fetchFn
  });

  const waiterPatch = mock.calls.find(c => c.path.endsWith('/waiter') && c.method === 'PATCH');
  assert.ok(waiterPatch, 'waiter-agent deve atribuir garçom à mesa via PATCH .../waiter');
  assert.equal(waiterPatch.body.assigned_waiter_name, 'Lucas Almeida');

  // Simula table_session aberta pelo servidor durante check-in
  const visitRow = await db.prepare("SELECT * FROM user_booking_visits WHERE booking_type='full_visit'").get();
  await db.prepare("INSERT INTO table_sessions (id, restaurant_id, table_id, reservation_id, occupied_at) VALUES ('ts-1', 'r1', ?, ?, ?)").run(
    visitRow.table_id, visitRow.reservation_id, t0.toISOString()
  );

  // Completa todas as fases restantes (com kds-agent & waiter-agent intercalados + limpeza pós-checkout)
  const done = await runUserBookingJob({
    db,
    now: new Date(t0.getTime() + 90 * 60 * 1000),
    completeNow: true,
    runProbes: false,
    writeLocalPdf: false,
    fetchFn: mock.fetchFn
  });
  const finalStep = done.results.find(r => r.phase === 'completed');
  assert.ok(finalStep, 'Deve concluir visita');

  const shiftRow = await db.prepare('SELECT ended_at, worked_minutes FROM waiter_shifts WHERE waiter_id=?').get('w1');
  assert.ok(shiftRow.ended_at);
  assert.ok(shiftRow.worked_minutes >= 90);

  // Simula mesa em preparo (table_cleaning_logs) e valida que o waiter-agent chama POST /mark-clean via HTTP
  await db.exec(`
    CREATE TABLE IF NOT EXISTS table_cleaning_logs (
      id TEXT PRIMARY KEY, restaurant_id TEXT, table_id TEXT, status TEXT, started_at TEXT
    );
    INSERT INTO table_cleaning_logs (id, restaurant_id, table_id, status, started_at)
    VALUES ('cl-1', 'r1', '${visitRow.table_id}', 'cleaning', '${new Date(t0.getTime() + 170 * 60 * 1000).toISOString()}');
  `);
  await runWaiterAgentJob({
    db,
    now: new Date(t0.getTime() + 180 * 60 * 1000),
    ignoreWindow: true,
    fetchFn: mock.fetchFn
  });
  assert.ok(mock.calls.some(c => c.method === 'POST' && c.path.includes(`/operational/tables/${visitRow.table_id}/mark-clean`)), 'waiter-agent deve chamar POST /mark-clean via HTTP');

  // Confirma que NÃO criou tabelas de metas/custos fixos falsos
  const goalsTbl = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='financial_goals'").get();
  const costsTbl = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='financial_cost_entries'").get();
  assert.equal(goalsTbl, undefined);
  assert.equal(costsTbl, undefined);
});

test('selectCustomerAccountsForBatch escolhe 3 contas distintas quando há >= 3 em booking_agent_users', async () => {
  const db = createAsyncSqliteAdapter();
  await ensureBookingAgentUsersTable(db);
  for (let i = 1; i <= 5; i++) {
    await db.prepare(`
      INSERT INTO booking_agent_users (id, run_date, slot_number, execution_id, user_id, customer_id, first_name, last_name, email, base_url, status)
      VALUES (?, '2026-12-18', ?, 'seed', ?, ?, 'Nome', 'Teste', ?, ?, 'ok')
    `).run(randomUUID(), i, `u-${i}`, `c-${i}`, `user.${i}@example.com`, DEFAULT_USER_BOOKING_BASE_URL);
  }

  const picked = await selectCustomerAccountsForBatch(db, 3, {
    baseUrl: DEFAULT_USER_BOOKING_BASE_URL,
    fetchFn: async () => { throw new Error('não deveria cadastrar'); },
    timeoutMs: 5000
  });
  assert.equal(picked.length, 3);
  assert.equal(new Set(picked.map(p => p.email)).size, 3);
});

test('detecta falha de no-show quando servidor não libera a reserva após 45 min', async () => {
  const db = createAsyncSqliteAdapter();
  await ensureBookingAgentUsersTable(db);
  await db.prepare(`
    INSERT INTO booking_agent_users (id, run_date, slot_number, execution_id, user_id, customer_id, first_name, last_name, email, base_url, status)
    VALUES (?, '2026-12-18', 1, 'seed', 'u-1', 'c-1', 'Aline', 'Rocha', 'aline.ns@example.com', ?, 'ok')
  `).run(randomUUID(), DEFAULT_USER_BOOKING_BASE_URL);

  const mock = createStatefulMockServer({ simulateNoShowRelease: false });
  const t0 = new Date('2026-12-18T22:30:00Z');

  await runUserBookingJob({
    db,
    now: t0,
    count: 1,
    runProbes: false,
    includeNoShow: true,
    demoOnly: false,
    writeLocalPdf: false,
    fetchFn: mock.fetchFn
  });

  // Avança direto para T+50 min
  const late = await runUserBookingJob({
    db,
    now: new Date(t0.getTime() + 50 * 60 * 1000),
    advanceNow: true,
    runProbes: false,
    writeLocalPdf: false,
    fetchFn: mock.fetchFn
  });
  assert.equal(late.action, 'advanced');

  const nsRow = await db.prepare("SELECT phase, status FROM user_booking_visits WHERE booking_type='no_show_test'").get();
  assert.equal(nsRow.phase, 'no_show_failed');
  assert.equal(nsRow.status, 'failed');

  const probe = await db.prepare("SELECT verdict FROM user_booking_fault_probes WHERE probe_key='no_show_auto_release'").get();
  assert.equal(probe.verdict, 'bug_exposed');
});

test('handler privado do Vercel Schedules e vercel.json estão configurados para user-booking', async () => {
  assert.equal(typeof userBookingScheduleHandler, 'function');
  const response = await userBookingScheduleHandler(
    new Request('https://restaurante-eight-kappa.vercel.app/api/schedules/user-booking', { method: 'POST' })
  );
  assert.ok(response.status >= 400 && response.status < 500, `Esperado erro 4xx, recebido ${response.status}`);

  const vercelConfig = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(
    vercelConfig.functions?.['api/schedules/user-booking.js']?.experimentalTriggers,
    [{ type: 'schedule/v1beta' }]
  );
  assert.deepEqual(
    vercelConfig.schedules?.['user-booking'],
    {
      schedule: '*/15 * * * *',
      timezone: 'America/Asuncion',
      function: 'api/schedules/user-booking'
    }
  );
});

test('user-booking faz 1 retry automático em timeout no /check-in e envia lat/lng em /api/customer/locations', async () => {
  const db = createAsyncSqliteAdapter();
  await ensureBookingAgentUsersTable(db);
  await db.prepare(`
    INSERT INTO booking_agent_users (id, run_date, slot_number, execution_id, user_id, customer_id, first_name, last_name, email, base_url, status)
    VALUES (?, '2026-12-27', 1, 'seed', 'u-retry', 'c-retry', 'Laura', 'Retry', 'laura.retry@example.com', ?, 'ok')
  `).run(randomUUID(), DEFAULT_USER_BOOKING_BASE_URL);

  const mock = createStatefulMockServer();
  const locationBodies = [];
  let checkInAttempts = 0;

  const wrappedFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/api/public/restaurants') && (init.method || 'GET') === 'GET') {
      const resp = await mock.fetchFn(url, init);
      const data = await resp.json();
      if (Array.isArray(data.restaurants)) {
        data.restaurants = data.restaurants.map((r, idx) => ({
          ...r,
          lat: -27.3305 + idx * 0.01,
          lng: -55.8667 + idx * 0.01
        }));
      }
      return makeJsonResponse(resp.status, data);
    }
    if (u.endsWith('/api/customer/locations') && (init.method || 'GET') === 'POST') {
      locationBodies.push(JSON.parse(init.body || '{}'));
      return makeJsonResponse(201, { ok: true });
    }
    if (/\/check-in(?:\?|$)/.test(u) && (init.method || 'GET') === 'POST') {
      checkInAttempts += 1;
      if (checkInAttempts === 1) {
        const err = new Error('Timeout após 20000ms ao acessar ' + u);
        err.name = 'AbortError';
        throw err;
      }
    }
    return mock.fetchFn(url, init);
  };

  const t0 = new Date('2026-12-27T22:30:00Z');
  await runUserBookingJob({
    db,
    now: t0,
    count: 1,
    runProbes: false,
    includeNoShow: false,
    demoOnly: false,
    writeLocalPdf: false,
    fetchFn: wrappedFetch
  });

  const homeLoc = locationBodies.find(b => b.kind === 'home');
  const travelLoc = locationBodies.find(b => b.kind === 'travel');
  assert.ok(homeLoc && Number.isFinite(homeLoc.lat) && Number.isFinite(homeLoc.lng), 'home location must include lat/lng');
  assert.ok(travelLoc && Number.isFinite(travelLoc.lat) && Number.isFinite(travelLoc.lng), 'travel location must include restaurant lat/lng');

  const adv = await runUserBookingJob({
    db,
    now: new Date(t0.getTime() + 15 * 60 * 1000),
    advanceNow: true,
    runProbes: false,
    writeLocalPdf: false,
    fetchFn: wrappedFetch
  });
  assert.equal(adv.action, 'advanced');
  assert.equal(checkInAttempts, 2, 'check-in must retry once after a timeout and succeed on attempt 2');
  const vRow = await db.prepare("SELECT status, phase FROM user_booking_visits WHERE booking_type='full_visit' LIMIT 1").get();
  assert.notEqual(vRow.status, 'failed');
  assert.equal(vRow.phase, 'checked_in_round_1');
});

test('reteste agendado de 2026-12-28 às 22:00 roda uma única vez com horário dinâmico e booking_index >= 7', async () => {
  assert.equal(resolveDynamicReservationTime('20:00', 22 * 60), '22:30');
  assert.equal(resolveDynamicReservationTime('20:30', 19 * 60 + 30), '20:30');

  const db = createAsyncSqliteAdapter();
  await ensureBookingAgentUsersTable(db);
  await ensureUserBookingTables(db);
  await db.prepare(`
    INSERT INTO booking_agent_users (id, run_date, slot_number, execution_id, user_id, customer_id, first_name, last_name, email, base_url, status)
    VALUES (?, '2026-12-28', 1, 'seed', 'u-rerun', 'c-rerun', 'Paulo', 'Reteste', 'paulo.reteste@example.com', ?, 'ok')
  `).run(randomUUID(), DEFAULT_USER_BOOKING_BASE_URL);

  // Simula 6 visitas já concluídas hoje (2026-12-28)
  for (let i = 1; i <= 6; i++) {
    await db.prepare(`
      INSERT INTO user_booking_visits (id, run_date, booking_index, booking_type, phase, status, user_email, restaurant_id, restaurant_slug, restaurant_name, state_json)
      VALUES (?, '2026-12-28', ?, 'full_visit', 'completed', 'completed', ?, ?, ?, ?, '{}')
    `).run(`old-v-${i}`, i, `old${i}@example.com`, `old-r-${i}`, `old-slug-${i}`, `Old Rest ${i}`);
  }

  const mock = createStatefulMockServer();
  const at2200 = new Date('2026-12-29T01:00:00Z'); // 2026-12-28 22:00 America/Asuncion
  const firstRun = await runUserBookingJob({
    db,
    now: at2200,
    dateKey: '2026-12-28',
    count: 1,
    includeNoShow: false,
    runProbes: false,
    demoOnly: false,
    writeLocalPdf: false,
    fetchFn: mock.fetchFn
  });
  assert.equal(firstRun.action, 'started');
  assert.equal(firstRun.visits?.length, 1);
  assert.equal(firstRun.visits[0].bookingIndex, 7);
  assert.equal(firstRun.visits[0].reservationTime, '22:30');

  const v7 = await db.prepare('SELECT id, state_json FROM user_booking_visits WHERE booking_index = 7').get();
  assert.ok(v7);
  const v7State = JSON.parse(v7.state_json);
  assert.equal(v7State.rerunBatch, '2026-12-28-22h');
  assert.ok(Boolean(v7State.authToken), 'launchFullVisit deve persistir authToken no state_json');

  // Marca visita #7 como concluída e confirma que às 22:15 NÃO dispara novamente
  await db.prepare("UPDATE user_booking_visits SET status='completed', phase='completed' WHERE id=?").run(v7.id);
  const secondRun = await runUserBookingJob({
    db,
    now: new Date('2026-12-29T01:15:00Z'), // 2026-12-28 22:15 America/Asuncion
    dateKey: '2026-12-28',
    count: 1,
    includeNoShow: false,
    runProbes: false,
    writeLocalPdf: false,
    fetchFn: mock.fetchFn
  });
  assert.equal(secondRun.action, 'skipped');
  assert.equal(secondRun.reason, 'already_ran_today');
});

test('demoOnly=true ignora restaurantes reais e seleciona apenas restaurantes demo (-demo-)', async () => {
  const db = createAsyncSqliteAdapter();
  await ensureBookingAgentUsersTable(db);
  await db.prepare(`
    INSERT INTO booking_agent_users (id, run_date, slot_number, execution_id, user_id, customer_id, first_name, last_name, email, base_url, status)
    VALUES (?, '2026-12-28', 1, 'seed', 'u-demo', 'c-demo', 'Clara', 'Demo', 'clara.demo@example.com', ?, 'ok')
  `).run(randomUUID(), DEFAULT_USER_BOOKING_BASE_URL);

  const mock = createStatefulMockServer();
  const wrappedFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/api/public/restaurants') && (init.method || 'GET') === 'GET') {
      return makeJsonResponse(200, {
        restaurants: [
          { id: 'real-1', slug: 'restaurante-real-sp', name: 'Restaurante Real SP', city: 'São Paulo', country_code: 'BR', currency_code: 'BRL' },
          { id: 'r1', slug: 'casa-parrilla-demo-01', name: 'Casa Parrilla Demo', city: 'Assunção', country_code: 'PY', currency_code: 'PYG' }
        ]
      });
    }
    if (u.includes('/casa-parrilla-demo-01')) {
      return mock.fetchFn(u.replace('/casa-parrilla-demo-01', '/casa-parrilla'), init);
    }
    return mock.fetchFn(url, init);
  };

  const t0 = new Date('2026-12-28T22:30:00Z');
  const res = await runUserBookingJob({
    db,
    now: t0,
    count: 1,
    includeNoShow: false,
    runProbes: false,
    writeLocalPdf: false,
    fetchFn: wrappedFetch
  });
  assert.equal(res.action, 'started');
  assert.equal(res.visits.length, 1);
  assert.equal(res.visits[0].restaurantSlug, 'casa-parrilla-demo-01');
});

test('demoOnly=true retorna idle sem tocar em restaurante real quando só existem restaurantes reais', async () => {
  const db = createAsyncSqliteAdapter();
  const t0 = new Date('2026-12-28T22:30:00Z');
  const res = await runUserBookingJob({
    db,
    now: t0,
    count: 1,
    includeNoShow: false,
    runProbes: false,
    writeLocalPdf: false,
    fetchFn: async (url) => {
      if (String(url).endsWith('/principal.html')) return new Response('<html></html>', { status: 200 });
      if (String(url).endsWith('/api/public/restaurants')) {
        return makeJsonResponse(200, {
          restaurants: [{ id: 'real-1', slug: 'restaurante-real-sp', name: 'Real SP' }]
        });
      }
      throw new Error(`Não deveria chamar ${url}`);
    }
  });
  assert.equal(res.action, 'idle');
  assert.equal(res.reason, 'no_demo_restaurants_available');
});
