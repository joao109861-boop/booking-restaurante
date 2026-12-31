import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';
import { runKdsAgentJob, isCannedOrBottledDrink } from '../lib/agents/kds-agent-job.js';
import { runWaiterAgentJob } from '../lib/agents/waiter-agent-job.js';
import { repairLegacyDemoDrinksCurrency, formatDemoCurrency } from '../lib/agents/daily-restaurant-job.js';
import { ensureAgentTracesTable, recordAgentTrace } from '../lib/agents/agent-trace.js';
import { buildVisitDiagnosticReport } from '../lib/reports/visit-report-analyzer.js';
import { renderVisitReportPdfBuffer, toPdfSafeText } from '../lib/reports/visit-report-pdf.js';
import {
  generateAndPersistVisitReport,
  syncMissingLocalVisitReports,
  unlinkLocalVisitReportPdf
} from '../lib/reports/visit-report-service.js';

function createDb() {
  const localDb = new DatabaseSync(':memory:');
  return {
    async exec(sql) { localDb.exec(sql); },
    prepare(sql) {
      const stmt = localDb.prepare(sql);
      return {
        async get(...args) { return stmt.get(...args); },
        async all(...args) { return stmt.all(...args); },
        async run(...args) {
          const r = stmt.run(...args);
          return { changes: Number(r.changes || 0), lastInsertRowid: Number(r.lastInsertRowid || 0) };
        }
      };
    }
  };
}

function jsonRes(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

test('kds-agent e waiter-agent retornam idle fora do horário ou sem reservas confirmadas', async () => {
  const db = createDb();
  const noonUtc = new Date('2026-12-22T15:00:00Z'); // 12:00 America/Asuncion
  const nightUtc = new Date('2026-12-22T23:00:00Z'); // 20:00 America/Asuncion

  const kdsNoon = await runKdsAgentJob({ db, now: noonUtc, fetchFn: async () => { throw new Error('no fetch'); } });
  assert.equal(kdsNoon.action, 'idle');
  assert.equal(kdsNoon.reason, 'outside_operating_hours');

  const waiterNoon = await runWaiterAgentJob({ db, now: noonUtc, fetchFn: async () => { throw new Error('no fetch'); } });
  assert.equal(waiterNoon.action, 'idle');
  assert.equal(waiterNoon.reason, 'outside_operating_hours');

  const kdsNightEmpty = await runKdsAgentJob({ db, now: nightUtc, fetchFn: async () => { throw new Error('no fetch'); } });
  assert.equal(kdsNightEmpty.action, 'idle');
  assert.equal(kdsNightEmpty.reason, 'no_confirmed_reservations');

  const waiterNightEmpty = await runWaiterAgentJob({ db, now: nightUtc, fetchFn: async () => { throw new Error('no fetch'); } });
  assert.equal(waiterNightEmpty.action, 'idle');
  assert.equal(waiterNightEmpty.reason, 'no_confirmed_reservations');
});

test('kds-agent e waiter-agent executam ciclo completo (iniciar -> pronto -> passe -> a caminho -> atendido -> entregue -> limpeza)', async () => {
  const db = createDb();
  await db.exec(`
    CREATE TABLE user_booking_visits (
      id TEXT PRIMARY KEY, run_date TEXT, booking_index INTEGER, booking_type TEXT, status TEXT, phase TEXT,
      restaurant_id TEXT, restaurant_slug TEXT, restaurant_name TEXT, reservation_id TEXT, table_id TEXT, table_code TEXT,
      state_json TEXT, updated_at TEXT
    );
    CREATE TABLE waiters (id TEXT PRIMARY KEY, restaurant_id TEXT, name TEXT, code TEXT, active INTEGER DEFAULT 1);
    CREATE TABLE waiter_shifts (id TEXT PRIMARY KEY, restaurant_id TEXT, waiter_id TEXT, shift_name TEXT, started_at TEXT, ended_at TEXT, worked_minutes INTEGER, notes TEXT);
    CREATE TABLE waiter_calls (id TEXT PRIMARY KEY, restaurant_id TEXT, table_id TEXT, reservation_id TEXT, status TEXT, created_at TEXT, on_the_way_at TEXT, attended_at TEXT, waiter_id TEXT, waiter_name TEXT);
    CREATE TABLE table_sessions (id TEXT PRIMARY KEY, restaurant_id TEXT, table_id TEXT, reservation_id TEXT, occupied_at TEXT, status TEXT, cleaning_started_at TEXT, cleaning_completed_at TEXT, updated_at TEXT);
  `);

  const t0 = new Date('2026-12-22T22:30:00Z'); // 19:30 America/Asuncion
  await db.prepare(`INSERT INTO user_booking_visits (id, run_date, booking_index, booking_type, status, phase, restaurant_id, restaurant_slug, restaurant_name, reservation_id, table_id, table_code, state_json) VALUES ('v1','2026-12-22',1,'full_visit','active','checked_in_round_1','r1','casa-demo-01','Casa Demo 01','res1','t1','M01','{}')`).run();
  await db.prepare(`INSERT INTO waiters (id, restaurant_id, name, code, active) VALUES ('w1','r1','Lucas Almeida','G01',1)`).run();
  await db.prepare(`INSERT INTO waiter_calls (id, restaurant_id, table_id, reservation_id, status, created_at) VALUES ('wc1','r1','t1','res1','pending',?)`).run(t0.toISOString());

  const orderState = { id: 'o1', origin: 'tablet', status: 'pending', estimated_prep_time_min: 10, kitchen_started_at: null, tasks: [{ id: 'tk1', status: 'queued', started_at: null, rework_count: 0 }] };
  const callsLog = [];

  const fetchFn = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : {};
    callsLog.push({ method: init.method || 'GET', path, body });

    if (path.endsWith('/kds/station-tasks')) {
      return jsonRes(200, { tickets: orderState.status === 'delivered' ? [] : [orderState] });
    }
    if (path.endsWith('/kds/tasks/tk1/bump')) {
      if (body.next_status === 'preparing') {
        orderState.status = 'preparing';
        orderState.kitchen_started_at = t0.toISOString();
        orderState.tasks[0].status = 'preparing';
        orderState.tasks[0].started_at = t0.toISOString();
      } else {
        orderState.tasks[0].status = 'station_ready';
        orderState.status = 'ready';
      }
      return jsonRes(200, { ok: true });
    }
    if (path.endsWith('/kds/orders/o1/status')) {
      orderState.status = body.status;
      return jsonRes(200, { ok: true, status: body.status });
    }
    if (path.endsWith('/operational/waiter-calls/wc1/on-the-way')) {
      await db.prepare('UPDATE waiter_calls SET on_the_way_at=?, waiter_id=?, waiter_name=? WHERE id=?').run(t0.toISOString(), body.waiter_id, body.waiter_name, 'wc1');
      return jsonRes(200, { ok: true });
    }
    if (path.endsWith('/operational/waiter-calls/wc1/attend')) {
      await db.prepare("UPDATE waiter_calls SET status='attended', attended_at=? WHERE id=?").run(new Date(t0.getTime() + 3 * 60000).toISOString(), 'wc1');
      return jsonRes(200, { ok: true });
    }
    return jsonRes(200, { ok: true });
  };

  // Tick 1: inicia KDS + garçom atribui e marca "a caminho"
  const kds1 = await runKdsAgentJob({ db, now: t0, fetchFn });
  assert.equal(kds1.totalStarted, 1);
  assert.equal(orderState.status, 'preparing');

  const w1 = await runWaiterAgentJob({ db, now: t0, fetchFn });
  assert.equal(w1.totalOnTheWay, 1);
  assert.equal(w1.totalAttended, 0);

  // Tick 2 (+6 min): KDS finaliza -> Passe ready; Garçom atende chamado e entrega na mesa
  const t2 = new Date(t0.getTime() + 6 * 60000);
  const kds2 = await runKdsAgentJob({ db, now: t2, fetchFn });
  assert.equal(kds2.totalCompleted, 1);
  assert.equal(orderState.status, 'ready');

  const w2 = await runWaiterAgentJob({ db, now: t2, fetchFn });
  assert.equal(w2.totalAttended, 1);
  assert.equal(w2.totalDelivered, 1);
  assert.equal(orderState.status, 'delivered');

  const callRow = await db.prepare('SELECT status, on_the_way_at, attended_at, waiter_name FROM waiter_calls WHERE id=?').get('wc1');
  assert.equal(callRow.status, 'attended');
  assert.ok(callRow.on_the_way_at);
  assert.ok(callRow.attended_at);
  assert.equal(callRow.waiter_name, 'Lucas Almeida');
});

test('relatório em 6 etapas detecta erros críticos/alertas, gera PDF válido e sincroniza/exclui em pasta temporária', async () => {
  const db = createDb();
  await db.exec(`
    CREATE TABLE restaurants (id TEXT PRIMARY KEY, name TEXT, slug TEXT, city TEXT, country_code TEXT, currency_code TEXT, timezone TEXT);
    CREATE TABLE reservations (id TEXT PRIMARY KEY, restaurant_id TEXT, customer_name TEXT, customer_email TEXT, adults_count INTEGER, reservation_date TEXT, reservation_time TEXT, status TEXT, deposit_amount REAL, deposit_status TEXT);
    CREATE TABLE table_orders (id TEXT PRIMARY KEY, restaurant_id TEXT, reservation_id TEXT, origin TEXT, status TEXT, estimated_prep_time_min INTEGER, kitchen_started_at TEXT, kitchen_ready_at TEXT, created_at TEXT, delivered_at TEXT, delivered_by TEXT);
    CREATE TABLE table_order_items (id TEXT PRIMARY KEY, order_id TEXT, product_id TEXT, quantity INTEGER, unit_price REAL);
    CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, preparation_time_target_min INTEGER);
    CREATE TABLE kds_station_tasks (id TEXT PRIMARY KEY, order_id TEXT, status TEXT, rework_count INTEGER, created_at TEXT);
    CREATE TABLE kds_rework_logs (id TEXT PRIMARY KEY, order_item_id TEXT, reason TEXT, waste_occurred INTEGER, created_at TEXT);
    CREATE TABLE waiter_calls (id TEXT PRIMARY KEY, restaurant_id TEXT, table_id TEXT, reservation_id TEXT, status TEXT, created_at TEXT, on_the_way_at TEXT, attended_at TEXT, waiter_name TEXT);
    CREATE TABLE table_payments (id TEXT PRIMARY KEY, reservation_id TEXT, total_amount REAL, payers_count INTEGER, tip_amount REAL, created_at TEXT);
    CREATE TABLE user_booking_fault_probes (id TEXT PRIMARY KEY, run_date TEXT, probe_key TEXT, restaurant_slug TEXT, expected_outcome TEXT, actual_http_status INTEGER, verdict TEXT, response_excerpt TEXT, created_at TEXT);
  `);

  await db.prepare("INSERT INTO restaurants VALUES ('r1','Casa Teste','casa-teste-demo-01','Assunção','PY','PYG','America/Asuncion')").run();
  await db.prepare("INSERT INTO reservations VALUES ('res1','r1','João Silva','joao@example.com',2,'2026-12-22','20:00','completed',25000,'paid')").run();
  await db.prepare("INSERT INTO products VALUES ('p1','Picanha',15)").run();
  await db.prepare("INSERT INTO table_orders VALUES ('o1','r1','res1','tablet','ready',15,'2026-12-22T23:10:00Z','2026-12-22T23:45:00Z','2026-12-22T23:00:00Z',NULL,NULL)").run();
  await db.prepare("INSERT INTO table_order_items VALUES ('oi1','o1','p1',1,100000)").run();
  await db.prepare("INSERT INTO kds_station_tasks VALUES ('tk1','o1','station_ready',1,'2026-12-22T23:00:00Z')").run();
  await db.prepare("INSERT INTO kds_rework_logs VALUES ('rw1','oi1','Ponto da carne',1,'2026-12-22T23:20:00Z')").run();
  await db.prepare("INSERT INTO waiter_calls VALUES ('wc1','r1','t1','res1','pending','2026-12-22T23:15:00Z','2026-12-22T23:18:00Z',NULL,'Lucas Almeida')").run();
  await db.prepare("INSERT INTO table_payments VALUES ('pay1','res1',100000,1,10000,'2026-12-23T00:00:00Z')").run();
  await db.prepare("INSERT INTO user_booking_fault_probes VALUES ('pr1','2026-12-22','double_booking_same_table','casa-teste-demo-01','blocked_409',201,'bug_exposed','{}','2026-12-22T23:00:00Z')").run();

  const visit = {
    id: 'visit-crit-1',
    run_date: '2026-12-22',
    booking_index: 1,
    booking_type: 'full_visit',
    status: 'completed',
    phase: 'completed',
    user_email: 'joao@example.com',
    restaurant_id: 'r1',
    restaurant_slug: 'casa-teste-demo-01',
    restaurant_name: 'Casa Teste',
    reservation_id: 'res1',
    table_id: 't1',
    table_code: 'M01',
    planned_dishes: 1,
    planned_drinks: 0,
    ordered_dishes: 1,
    ordered_drinks: 0,
    started_at: '2026-12-22T22:30:00Z',
    completed_at: '2026-12-23T00:00:00Z',
    state_json: JSON.stringify({
      waiterName: 'Lucas Almeida',
      depositAmount: 25000,
      checkoutSummary: { total_amount: 100000, deposit_paid_amount: 25000, currency_code: 'PYG' },
      paymentId: 'pay1',
      apiTelemetry: { totalRequests: 10, failedRequests: 1, slowRequests: 0, maxLatencyMs: 320, anomalies: [{ method: 'POST', path: '/api/x', status: 500, ok: false, durationMs: 320 }] }
    })
  };

  assert.equal(toPdfSafeText('₲ 100.000 → ✓'), 'PYG  100.000 -> [OK]');

  const diag = await buildVisitDiagnosticReport(db, { visit, dateKey: '2026-12-22' });
  assert.equal(diag.overallSeverity, 'CRITICO');
  const codes = new Set(diag.findings.map(f => f.code));
  assert.ok(codes.has('waiter_stuck_on_the_way'));
  assert.ok(codes.has('order_left_at_expo'));
  assert.ok(codes.has('dish_prep_late'));
  assert.ok(codes.has('kds_rework_detected'));
  assert.ok(codes.has('api_errors_detected'));
  assert.ok(codes.has('probe_double_booking_same_table'));

  const pdfBuf = await renderVisitReportPdfBuffer(diag);
  assert.ok(pdfBuf.length > 1000);
  assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

  const tmpDir = mkdtempSync(join(tmpdir(), 'visit-reports-test-'));
  try {
    const saved = await generateAndPersistVisitReport(db, { visit, dateKey: '2026-12-22', reportsDir: tmpDir, writeLocalPdf: true });
    assert.ok(existsSync(saved.localFilePath));
    assert.equal(unlinkLocalVisitReportPdf(saved.fileName, saved.localFilePath, { reportsDir: tmpDir }), true);
    assert.equal(existsSync(saved.localFilePath), false);

    const synced = await syncMissingLocalVisitReports(db, { reportsDir: tmpDir });
    assert.equal(synced.written, 1);
    assert.ok(existsSync(join(tmpDir, saved.fileName)));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('vercel.json configura kds-agent e waiter-agent a cada 15 min entre 19:00 e 23:59 e includeFiles de reports', () => {
  const vercelConfig = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(vercelConfig.functions['api/schedules/user-booking.js'].includeFiles, '{db-adapter.js,lib/agents/**,lib/reports/**}');
  assert.deepEqual(vercelConfig.schedules['kds-agent'], {
    schedule: '*/15 19-23 * * *',
    timezone: 'America/Asuncion',
    function: 'api/schedules/kds-agent'
  });
  assert.deepEqual(vercelConfig.schedules['waiter-agent'], {
    schedule: '*/15 19-23 * * *',
    timezone: 'America/Asuncion',
    function: 'api/schedules/waiter-agent'
  });
});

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

async function callServerApi(method, url, bodyObj = null, headers = {}) {
  const req = createMockReq(method, url, bodyObj, headers);
  const res = createMockRes();
  await handleRequest(req, res);
  return res.out;
}

function cookieHeaderFrom(resOut) {
  const setCookie = resOut.headers['Set-Cookie'] || resOut.headers['set-cookie'];
  return setCookie ? String(setCookie).split(';')[0] : '';
}

test('HTTP /relatorios-visitas.html e /api/admin/visit-reports aplicam RBAC Master, ordenação, PDF e exclusão', async () => {
  await callServerApi('GET', '/api/health');

  // 1. Página HTML dedicada existe e exige papel Master
  const pageRes = await callServerApi('GET', '/relatorios-visitas.html');
  assert.equal(pageRes.status, 200);
  assert.ok(pageRes.text.includes('data-required-role="master"'));

  // 2. Sem autenticação -> 401
  const unauthRes = await callServerApi('GET', '/api/admin/visit-reports');
  assert.equal(unauthRes.status, 401);

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);
  const uid = randomUUID().slice(0, 8);
  const regularEmail = `cust-vr-${uid}@test.local`;
  const masterEmail = `master-vr-${uid}@test.local`;
  const oldReportId = `vr-old-${uid}`;
  const newReportId = `vr-new-${uid}`;

  try {
    // 3. Cliente comum -> 403
    const regUser = await callServerApi('POST', '/api/customer/auth/register', {
      first_name: 'Cliente',
      last_name: 'Comum',
      email: regularEmail,
      password: 'Password123',
      lgpd_accepted: true
    });
    assert.equal(regUser.status, 201);
    const userCookie = cookieHeaderFrom(regUser);
    const forbiddenRes = await callServerApi('GET', '/api/admin/visit-reports', null, { Cookie: userCookie });
    assert.equal(forbiddenRes.status, 403);

    // 4. Master temporário -> 200
    const regMaster = await callServerApi('POST', '/api/customer/auth/register', {
      first_name: 'Admin',
      last_name: 'Master',
      email: masterEmail,
      password: 'MasterPassword123',
      lgpd_accepted: true
    });
    assert.equal(regMaster.status, 201);
    db.prepare("UPDATE users SET role_global='platform_admin' WHERE lower(email)=?").run(masterEmail);
    const masterCookie = cookieHeaderFrom(regMaster);

    const makePayload = (id, name, sev, date, createdAt) => ({
      generatedAt: createdAt,
      runDate: date,
      visitId: `v-${id}`,
      bookingIndex: 1,
      bookingType: 'full_visit',
      visitOutcome: 'completed',
      visitPhase: 'completed',
      overallSeverity: sev,
      errorsCount: sev === 'CRITICO' ? 1 : 0,
      warningsCount: 0,
      fileName: `${date}_${id}_visita-1_${sev}.pdf`,
      restaurant: { id: 'r1', slug: id, name, city: 'Assunção', currencyCode: 'PYG' },
      customer: { name: 'Teste', email: regularEmail, tableCode: 'M01', waiterName: 'Lucas' },
      financial: { currencyCode: 'PYG', expectedItemsTotal: 100000, summaryTotal: 100000, depositPaid: 0, netExpected: 100000, tipAmount: 10000, paidTotal: 100000, payersCount: 1, visitDurationMin: 90, cleaningMin: 5 },
      slas: { waiterAckMin: 18, waiterAttendMin: 22, kdsQueueMin: 20, dishToleranceMin: 15, apiSlowMs: 2000 },
      findings: [],
      recommendations: [{ priority: 'BAIXA', stage: 'Geral', action: 'OK' }],
      stages: {
        stage1: { title: 'Etapa 1 - Reserva, Sinal e Pré-chegada', items: [{ label: 'Status', value: 'completed' }] },
        stage2: { title: 'Etapa 2 - Check-in, Salão e Garçom', waiterName: 'Lucas', shiftStatus: 'Encerrado', switchedTable: false, cleaningMin: 5, calls: [] },
        stage3: { title: 'Etapa 3 - Cozinha e KDS (Pedidos e Tempos)', plannedDishes: 1, plannedDrinks: 0, orderedDishes: 1, orderedDrinks: 0, drinksFallbackUsed: false, orders: [] },
        stage4: { title: 'Etapa 4 - Conta, Pagamento e Conferência Financeira', currencyCode: 'PYG', expectedItemsTotal: 100000, summaryTotal: 100000, depositPaid: 0, netExpected: 100000, tipAmount: 10000, paidTotal: 100000, payersCount: 1, visitDurationMin: 90 },
        stage5: { title: 'Etapa 5 - Auditoria Técnica, API, Segurança e BI', apiTelemetry: { totalRequests: 5, failedRequests: 0, slowRequests: 0, maxLatencyMs: 50, anomalies: [] }, probes: [], bi: {} },
        stage6: { title: 'Etapa 6 - Ações Recomendadas', recommendations: [{ priority: 'BAIXA', stage: 'Geral', action: 'OK' }] }
      }
    });

    const pOld = makePayload(oldReportId, 'Antigo Rest', 'OK', '2026-12-20', '2026-12-20T22:00:00Z');
    const pNew = makePayload(newReportId, 'Novo Rest', 'CRITICO', '2026-12-22', '2026-12-22T22:00:00Z');

    const ins = db.prepare(`
      INSERT INTO user_booking_visit_reports (
        id, visit_id, run_date, booking_index, booking_type, restaurant_id, restaurant_slug, restaurant_name,
        customer_name, customer_email, table_code, waiter_name, visit_outcome, overall_severity,
        errors_count, warnings_count, total_amount, currency_code, file_name, local_file_path, report_json, created_at
      ) VALUES (?, ?, ?, 1, 'full_visit', 'r1', ?, ?, 'Teste', ?, 'M01', 'Lucas', 'completed', ?, ?, 0, 100000, 'PYG', ?, NULL, ?, ?)
    `);
    ins.run(oldReportId, `v-${oldReportId}`, '2026-12-20', oldReportId, 'Antigo Rest', regularEmail, 'OK', 0, pOld.fileName, JSON.stringify(pOld), '2026-12-20T22:00:00Z');
    ins.run(newReportId, `v-${newReportId}`, '2026-12-22', newReportId, 'Novo Rest', regularEmail, 'CRITICO', 1, pNew.fileName, JSON.stringify(pNew), '2026-12-22T22:00:00Z');

    // Ordenação: mais recente primeiro
    const listRes = await callServerApi('GET', '/api/admin/visit-reports', null, { Cookie: masterCookie });
    assert.equal(listRes.status, 200);
    const ids = listRes.json.reports.map(r => r.id);
    assert.ok(ids.includes(oldReportId) && ids.includes(newReportId));
    assert.ok(ids.indexOf(newReportId) < ids.indexOf(oldReportId), 'Relatório mais recente deve vir antes do mais antigo');

    // Download PDF
    const pdfRes = await callServerApi('GET', `/api/admin/visit-reports/${newReportId}/pdf`, null, { Cookie: masterCookie });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers['Content-Type'], 'application/pdf');
    assert.equal(pdfRes.body.subarray(0, 5).toString('ascii'), '%PDF-');

    // Delete individual
    const delRes = await callServerApi('DELETE', `/api/admin/visit-reports/${newReportId}`, null, { Cookie: masterCookie });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.ok, true);
    const afterDel = db.prepare('SELECT id FROM user_booking_visit_reports WHERE id=?').get(newReportId);
    assert.equal(afterDel, undefined);
  } finally {
    db.prepare('DELETE FROM user_booking_visit_reports WHERE id IN (?, ?)').run(oldReportId, newReportId);
    const users = db.prepare('SELECT id FROM users WHERE lower(email) IN (?, ?)').all(regularEmail, masterEmail);
    for (const u of users) {
      try { db.prepare('DELETE FROM user_sessions WHERE user_id=?').run(u.id); } catch {}
      try { db.prepare('DELETE FROM customer_profiles WHERE user_id=?').run(u.id); } catch {}
      try { db.prepare('DELETE FROM users WHERE id=?').run(u.id); } catch {}
    }
  }
});

test('kds-agent, waiter-agent e PDF de visitas tratam bebidas lata/garrafa não prontas', async () => {
  assert.equal(isCannedOrBottledDrink('Coca-Cola Tradicional (350ml)'), true);
  assert.equal(isCannedOrBottledDrink('Cerveja Pilsen Garrafa (600ml)'), true);
  assert.equal(isCannedOrBottledDrink({ task_name: 'Chopp Artesanal', station_code: 'bar' }, { is_beverage: true }), false);

  const db = createDb();
  await db.exec(`
    CREATE TABLE user_booking_visits (
      id TEXT PRIMARY KEY, run_date TEXT, booking_index INTEGER, booking_type TEXT, status TEXT, phase TEXT,
      restaurant_id TEXT, restaurant_slug TEXT, restaurant_name TEXT, reservation_id TEXT, table_id TEXT, table_code TEXT,
      state_json TEXT, updated_at TEXT
    );
    CREATE TABLE waiters (id TEXT PRIMARY KEY, restaurant_id TEXT, name TEXT, active INTEGER DEFAULT 1);
    CREATE TABLE kds_bar_notices (
      id TEXT PRIMARY KEY, restaurant_id TEXT, order_id TEXT, order_item_id TEXT, task_id TEXT, table_id TEXT,
      notice_type TEXT, reason_label TEXT, status TEXT, resolved_by TEXT, created_at TEXT
    );
    CREATE TABLE table_orders (id TEXT PRIMARY KEY, restaurant_id TEXT, reservation_id TEXT, origin TEXT, status TEXT, estimated_prep_time_min INTEGER, kitchen_started_at TEXT, kitchen_ready_at TEXT, created_at TEXT, delivered_at TEXT, delivered_by TEXT);
    CREATE TABLE table_order_items (id TEXT PRIMARY KEY, order_id TEXT, product_id TEXT, quantity INTEGER, unit_price REAL, status TEXT);
    CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, preparation_time_target_min INTEGER);
  `);

  const t0 = new Date('2026-12-22T22:30:00Z');
  await db.prepare("INSERT INTO user_booking_visits VALUES ('v-bar','2026-12-22',1,'full_visit','active','checked_in_round_1','r1','bar-demo-01','Bar Demo','res1','t1','M01','{}',NULL)").run();
  await db.prepare("INSERT INTO waiters VALUES ('w1','r1','Lucas',1)").run();
  await db.prepare("INSERT INTO products VALUES ('p1','Coca-Cola Lata (350ml)',5)").run();
  await db.prepare("INSERT INTO table_orders VALUES ('o1','r1','res1','tablet','preparing',5,?,NULL,?,NULL,NULL)").run(t0.toISOString(), t0.toISOString());
  await db.prepare("INSERT INTO table_order_items VALUES ('oi1','o1','p1',1,10000,'queued')").run();

  const barTicket = {
    id: 'o1', origin: 'tablet', status: 'pending', estimated_prep_time_min: 5,
    items: [{ id: 'oi1', product_name: 'Coca-Cola Lata (350ml)', is_beverage: 1, course: 'beverage' }],
    tasks: [{ id: 'tk-bar', order_item_id: 'oi1', station_code: 'bar', task_name: 'Coca-Cola Lata (350ml)', status: 'queued', bar_notice: null }]
  };

  const kdsRes = await runKdsAgentJob({
    db,
    now: t0,
    ignoreWindow: true,
    simulateBarNotices: true,
    barNoticeProbability: 1,
    fetchFn: async (url, init = {}) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/kds/station-tasks')) return jsonRes(200, { tickets: [barTicket] });
      if (path.endsWith('/bar-notice')) {
        const body = JSON.parse(init.body);
        await db.prepare("INSERT INTO kds_bar_notices VALUES ('bn1','r1','o1','oi1','tk-bar','t1',?,?, 'pending_waiter', NULL, ?)").run(body.notice_type, body.notice_type, t0.toISOString());
        return jsonRes(200, { ok: true, notice_id: 'bn1', reason_label: body.notice_type });
      }
      return jsonRes(200, { ok: true });
    }
  });
  assert.equal(kdsRes.totalBarNoticesSent, 1);

  // Relatório acusa alerta enquanto aviso estiver pending_waiter e gera PDF válido
  const visit = {
    id: 'v-bar', run_date: '2026-12-22', booking_index: 1, booking_type: 'full_visit',
    status: 'completed', phase: 'completed', restaurant_id: 'r1', restaurant_slug: 'bar-demo-01',
    restaurant_name: 'Bar Demo', reservation_id: 'res1', table_id: 't1', table_code: 'M01',
    started_at: t0.toISOString(), completed_at: new Date(t0.getTime() + 60 * 60000).toISOString(),
    state_json: JSON.stringify({ checkoutSummary: { total_amount: 10000, currency_code: 'PYG' } })
  };
  const diag = await buildVisitDiagnosticReport(db, { visit, dateKey: '2026-12-22' });
  assert.equal(diag.stages.stage3.barNotices.length, 1);
  assert.ok(diag.findings.some(f => f.code === 'bar_notice_unanswered'));
  const pdf = await renderVisitReportPdfBuffer(diag);
  assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');

  // waiter-agent responde ao aviso pendente
  const wRes = await runWaiterAgentJob({
    db,
    now: t0,
    ignoreWindow: true,
    fetchFn: async (url) => {
      if (new URL(url).pathname.endsWith('/resolve')) {
        await db.prepare("UPDATE kds_bar_notices SET status='customer_waiting', resolved_by='Lucas' WHERE id='bn1'").run();
        return jsonRes(200, { ok: true, status: 'customer_waiting' });
      }
      return jsonRes(200, { ok: true, tickets: [] });
    }
  });
  assert.equal(wRes.totalBarNoticesResolved, 1);
});

test('checkout-summary isola sessão atual (sem vazar pedidos antigos), bebidas BRL são convertidas e PDF não gera páginas em branco', async () => {
  assert.equal(formatDemoCurrency(125000, 'PYG'), 'GS 125.000');
  assert.equal(formatDemoCurrency(1234.5, 'BRL'), 'R$ 1.234,50');

  // 1. Reparo de bebidas PYG em restaurante demo BRL
  const memDb = createDb();
  await memDb.exec(`
    CREATE TABLE restaurants (id TEXT PRIMARY KEY, slug TEXT, country_code TEXT, currency_code TEXT);
    CREATE TABLE products (id TEXT PRIMARY KEY, restaurant_id TEXT, name TEXT, price REAL, currency_code TEXT, is_beverage INTEGER, manual_unit_cost REAL);
    CREATE TABLE table_sessions (id TEXT PRIMARY KEY, restaurant_id TEXT, table_id TEXT, reservation_id TEXT, occupied_at TEXT, departed_at TEXT, cleaning_started_at TEXT, cleaning_completed_at TEXT);
    CREATE TABLE table_payments (id TEXT PRIMARY KEY, reservation_id TEXT, total_amount REAL, payers_count INTEGER, tip_amount REAL, created_at TEXT);
  `);
  await memDb.prepare("INSERT INTO restaurants VALUES ('r-br','brasa-curitiba-demo-06','BR','BRL')").run();
  await memDb.prepare("INSERT INTO products VALUES ('d1','r-br','Coca-Cola (350ml)',10000,'PYG',1,3000)").run();
  const repairedDrinks = await repairLegacyDemoDrinksCurrency(memDb);
  assert.equal(repairedDrinks.length, 1);
  const fixedDrink = await memDb.prepare('SELECT price, currency_code, manual_unit_cost FROM products WHERE id=?').get('d1');
  assert.equal(fixedDrink.currency_code, 'BRL');
  assert.equal(fixedDrink.price, 8);
  assert.equal(fixedDrink.manual_unit_cost, 2.4);

  // 2. Etapa 2 Check-in / Check-out / Duração / Faturamento-hora e contagem exata de páginas no PDF
  await memDb.prepare("INSERT INTO table_sessions VALUES ('ts1','r-br','t1','res1','2026-12-22T23:00:00Z','2026-12-23T00:30:00Z',NULL,NULL)").run();
  await memDb.prepare("INSERT INTO table_payments VALUES ('pay1','res1',180,1,18,'2026-12-23T00:30:00Z')").run();
  const visit = {
    id: 'v-et2', run_date: '2026-12-22', booking_index: 2, booking_type: 'full_visit',
    status: 'completed', phase: 'completed', restaurant_id: 'r-br', restaurant_slug: 'brasa-curitiba-demo-06',
    restaurant_name: 'Brasa Curitiba', reservation_id: 'res1', table_id: 't1', table_code: 'M01',
    started_at: '2026-12-22T22:45:00Z', completed_at: '2026-12-23T00:30:00Z',
    state_json: JSON.stringify({ waiterName: 'André', checkoutSummary: { total_amount: 180, currency_code: 'BRL' }, paymentId: 'pay1' })
  };
  const diag = await buildVisitDiagnosticReport(memDb, { visit, dateKey: '2026-12-22' });
  assert.ok(diag.stages.stage2.checkInTimeFormatted);
  assert.ok(diag.stages.stage2.checkOutTimeFormatted);
  assert.equal(diag.stages.stage2.tableDurationMin, 90);
  assert.equal(diag.stages.stage2.revenuePerHour, 120); // 180 / 1.5h = 120/h

  const pdfBuf = await renderVisitReportPdfBuffer(diag);
  const pageMarkers = pdfBuf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) || [];
  assert.ok(pageMarkers.length >= 2 && pageMarkers.length <= 3, `PDF com Agent Tracking deve ter 2-3 páginas sem páginas em branco extras (gerou ${pageMarkers.length})`);

  // 3. HTTP /checkout-summary isola sessão atual após troca de mesa e pagamento
  await callServerApi('GET', '/api/health');
  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);
  const restId = randomUUID();
  const areaId = randomUUID();
  const t1Id = randomUUID();
  const t2Id = randomUUID();
  const catId = randomUUID();
  const prodId = randomUUID();
  const tok1 = `tok-iso1-${restId.slice(0, 8)}`;
  const tok2 = `tok-iso2-${restId.slice(0, 8)}`;

  try {
    db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, `iso-${restId.slice(0, 8)}`, 'Iso Test', 'published', 'America/Sao_Paulo', 'BRL');
    db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status) VALUES (?,?,?,?,?,?,?,'occupied')").run(t1Id, restId, areaId, 'M01', 2, 4, tok1);
    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status) VALUES (?,?,?,?,?,?,?,'available')").run(t2Id, restId, areaId, 'M02', 2, 4, tok2);
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catId, restId, 'Pratos');
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,currency_code) VALUES (?,?,?,?,?,'BRL')").run(prodId, restId, catId, 'Prato Teste', 50);

    // Simula pedido antigo preso em M02 sem paid_at (de uma sessão antiga fechada)
    db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, table_session_id, origin, status) VALUES (?, ?, ?, 'old-closed-sess', 'tablet', 'delivered')").run(randomUUID(), restId, t2Id);
    const oldOrd = db.prepare("SELECT id FROM table_orders WHERE table_id=? AND table_session_id='old-closed-sess'").get(t2Id);
    db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, 1, 999)").run(randomUUID(), oldOrd.id, prodId);

    // Cliente atual em M01 faz pedido de R$ 50 e troca para M02
    const ordRes = await callServerApi('POST', `/api/public/tables/${tok1}/orders`, {
      origin: 'tablet',
      items: [{ product_id: prodId, quantity: 1, unit_price: 50 }]
    });
    assert.equal(ordRes.status, 201);

    const swRes = await callServerApi('POST', `/api/public/tables/${tok1}/switch`, { target_table_id: t2Id });
    assert.equal(swRes.status, 200);

    const sumAfterSwitch = await callServerApi('GET', `/api/public/tables/${tok2}/checkout-summary`);
    assert.equal(sumAfterSwitch.status, 200);
    assert.equal(sumAfterSwitch.json.total_amount, 50, 'Não deve vazar o pedido antigo de 999 da M02');

    const payRes = await callServerApi('POST', `/api/public/tables/${tok2}/checkout-complete`, {
      total_amount: 50, payers_count: 1, split_type: 'equal', tip_amount: 5,
      payments: [{ payer_index: 1, method: 'pix_qr', method_name: 'PIX', amount: 50 }]
    });
    assert.equal(payRes.status, 200);

    const sumFree = await callServerApi('GET', `/api/public/tables/${tok2}/checkout-summary`);
    assert.equal(sumFree.status, 200);
    assert.equal(sumFree.json.total_amount, 0, 'Mesa livre após pagamento deve retornar total_amount = 0');
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  }
});

test('Agent Tracking registra timeline cronológica (PROPOSITAL/FALHA_SIMULADA/OK/ERRO_REAL), renderiza página dedicada no PDF e limpa ao excluir', async () => {
  const memDb = createDb();
  await ensureAgentTracesTable(memDb);

  await recordAgentTrace(memDb, {
    visitId: 'v-track-1', restaurantId: 'r1', reservationId: 'res1', runDate: '2026-12-22',
    agentName: 'user-booking', classification: 'PROPOSITAL',
    actionName: 'Sonda inline: on_the_way_before_deposit', httpStatus: 402,
    detail: 'Bloqueado antes do sinal como esperado', occurredAt: '2026-12-22T22:30:01Z'
  });
  await recordAgentTrace(memDb, {
    visitId: 'v-track-1', restaurantId: 'r1', reservationId: 'res1', runDate: '2026-12-22',
    agentName: 'kds-agent', classification: 'FALHA_SIMULADA',
    actionName: 'Aviso do Bar enviado (Resfriando / Gelando)', routeInfo: 'POST /kds/tasks/:id/bar-notice', httpStatus: 200,
    occurredAt: '2026-12-22T22:45:02Z'
  });
  await recordAgentTrace(memDb, {
    visitId: 'v-track-1', restaurantId: 'r1', reservationId: 'res1', runDate: '2026-12-22',
    agentName: 'waiter-agent', classification: 'OK',
    actionName: 'Confirmou que cliente aceitou aguardar bebida', routeInfo: 'POST /operational/bar-notices/:id/resolve', httpStatus: 200,
    occurredAt: '2026-12-22T22:48:00Z'
  });
  await recordAgentTrace(memDb, {
    visitId: 'v-track-1', restaurantId: 'r1', reservationId: 'res1', runDate: '2026-12-22',
    agentName: 'user-booking', classification: 'ERRO_REAL',
    actionName: 'Falha HTTP inesperada', routeInfo: 'POST /api/x', httpStatus: 500,
    occurredAt: '2026-12-22T23:00:00Z'
  });

  const diag = await buildVisitDiagnosticReport(memDb, {
    visit: {
      id: 'v-track-1', run_date: '2026-12-22', booking_index: 1, booking_type: 'full_visit',
      status: 'completed', phase: 'completed', restaurant_id: 'r1', restaurant_slug: 'casa-demo-01',
      restaurant_name: 'Casa Demo 01', reservation_id: 'res1', table_code: 'M01',
      started_at: '2026-12-22T22:30:00Z', completed_at: '2026-12-23T00:00:00Z', state_json: '{}'
    },
    dateKey: '2026-12-22'
  });

  assert.equal(diag.agentTracking.summary.total, 4);
  assert.deepEqual(diag.agentTracking.summary.byClassification, {
    PROPOSITAL: 1, FALHA_SIMULADA: 1, OK: 1, ERRO_REAL: 1
  });
  assert.deepEqual(diag.agentTracking.timeline.map(t => t.agentName), [
    'user-booking', 'kds-agent', 'waiter-agent', 'user-booking'
  ]);

  const pdfBuf = await renderVisitReportPdfBuffer(diag);
  assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
  const pageMarkers = pdfBuf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) || [];
  assert.ok(pageMarkers.length >= 2, 'PDF deve conter página dedicada de Agent Tracking');

  // Testa limpeza de agent_action_traces ao excluir relatório via API Master
  await callServerApi('GET', '/api/health');
  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);
  const uid = randomUUID().slice(0, 8);
  const masterEmail = `master-tr-${uid}@test.local`;
  const repId = `rep-tr-${uid}`;
  const visitId = `vis-tr-${uid}`;

  try {
    const regMaster = await callServerApi('POST', '/api/customer/auth/register', {
      first_name: 'Master', last_name: 'Trace', email: masterEmail, password: 'MasterPassword123', lgpd_accepted: true
    });
    db.prepare("UPDATE users SET role_global='platform_admin' WHERE lower(email)=?").run(masterEmail);
    const masterCookie = cookieHeaderFrom(regMaster);

    db.prepare(`
      INSERT INTO user_booking_visit_reports (
        id, visit_id, run_date, booking_index, booking_type, restaurant_slug, restaurant_name,
        visit_outcome, overall_severity, file_name, report_json
      ) VALUES (?, ?, '2026-12-22', 1, 'full_visit', 'casa-demo', 'Casa Demo', 'completed', 'OK', 'test.pdf', '{}')
    `).run(repId, visitId);
    db.prepare(`
      INSERT INTO agent_action_traces (id, visit_id, run_date, agent_name, classification, action_name, occurred_at)
      VALUES (?, ?, '2026-12-22', 'user-booking', 'OK', 'Reserva criada', '2026-12-22T22:30:00Z')
    `).run(randomUUID(), visitId);

    const delRes = await callServerApi('DELETE', `/api/admin/visit-reports/${repId}`, null, { Cookie: masterCookie });
    assert.equal(delRes.status, 200);
    const remainingTraces = db.prepare('SELECT COUNT(*) AS c FROM agent_action_traces WHERE visit_id=?').get(visitId);
    assert.equal(remainingTraces.c, 0, 'Traces da visita devem ser excluídos junto com o relatório');
  } finally {
    db.prepare('DELETE FROM agent_action_traces WHERE visit_id=?').run(visitId);
    db.prepare('DELETE FROM user_booking_visit_reports WHERE id=?').run(repId);
    const u = db.prepare('SELECT id FROM users WHERE lower(email)=?').get(masterEmail);
    if (u) {
      try { db.prepare('DELETE FROM user_sessions WHERE user_id=?').run(u.id); } catch {}
      try { db.prepare('DELETE FROM customer_profiles WHERE user_id=?').run(u.id); } catch {}
      try { db.prepare('DELETE FROM users WHERE id=?').run(u.id); } catch {}
    }
  }
});

test('buildVisitDiagnosticReport não vaza table_session do dia anterior quando visita com reservation_id falha antes do check-in', async () => {
  const uid = randomUUID().slice(0, 8);
  const mem = new DatabaseSync(':memory:');
  mem.exec(`
    CREATE TABLE restaurants (id TEXT PRIMARY KEY, name TEXT, slug TEXT, currency_code TEXT);
    CREATE TABLE reservations (id TEXT PRIMARY KEY, restaurant_id TEXT, status TEXT, reservation_date TEXT, reservation_time TEXT, adults_count INTEGER, deposit_status TEXT, deposit_amount REAL);
    CREATE TABLE table_sessions (id TEXT PRIMARY KEY, restaurant_id TEXT, table_id TEXT, reservation_id TEXT, occupied_at TEXT, closed_at TEXT, cleaning_started_at TEXT, cleaning_completed_at TEXT);
  `);
  mem.prepare("INSERT INTO restaurants VALUES (?, 'Muelle Demo', 'muelle-demo', 'PYG')").run(`r-${uid}`);
  mem.prepare("INSERT INTO reservations VALUES (?, ?, 'on_the_way', '2026-12-26', '20:00', 2, 'paid', 38400)").run(`res-new-${uid}`, `r-${uid}`);
  // Sessão do DIA ANTERIOR na mesma mesa, de outra reserva
  mem.prepare("INSERT INTO table_sessions VALUES (?, ?, ?, ?, '2026-12-25T22:48:00.000Z', '2026-12-26T00:03:00.000Z', '2026-12-26T00:03:00.000Z', '2026-12-26T00:07:00.000Z')")
    .run(`sess-old-${uid}`, `r-${uid}`, `tbl-01-${uid}`, `res-old-${uid}`);

  const memAdapter = {
    async exec(sql) { mem.exec(sql); },
    prepare(sql) {
      const stmt = mem.prepare(sql);
      return {
        async get(...args) { return stmt.get(...args); },
        async all(...args) { return stmt.all(...args); },
        async run(...args) { const r = stmt.run(...args); return { changes: Number(r.changes || 0) }; }
      };
    }
  };

  const report = await buildVisitDiagnosticReport(memAdapter, {
    dateKey: '2026-12-26',
    visit: {
      id: `vis-fail-${uid}`,
      restaurant_id: `r-${uid}`,
      restaurant_slug: 'muelle-demo',
      reservation_id: `res-new-${uid}`,
      table_id: `tbl-01-${uid}`,
      table_code: 'Mesa 01',
      status: 'failed',
      phase: 'on_the_way',
      error_message: 'Timeout após 20000ms no check-in',
      state_json: JSON.stringify({ depositAmount: 38400 })
    }
  });

  const stage2 = report.stages?.stage2 || {};
  assert.equal(stage2.checkInAt, null, 'Visita sem check-in não deve herdar checkInAt do dia anterior');
  assert.equal(stage2.checkOutAt, null, 'Visita sem check-in não deve herdar checkOutAt do dia anterior');
  assert.equal(stage2.cleaningMin, undefined, 'Tempo de limpeza da mesa foi removido da Etapa 2 do Relatório de Visita (pertence ao BI Operacional)');
});

test('Item 1: Garçom Exclusivo somado no total esperado da Etapa 4 (sem falso positivo e mantendo alerta em divergência real)', async () => {
  const uid = randomUUID().slice(0, 8);
  const mem = new DatabaseSync(':memory:');
  mem.exec(`
    CREATE TABLE restaurants (id TEXT PRIMARY KEY, name TEXT, slug TEXT, currency_code TEXT, timezone TEXT);
    CREATE TABLE reservations (
      id TEXT PRIMARY KEY, restaurant_id TEXT, customer_name TEXT, customer_email TEXT,
      status TEXT, reservation_date TEXT, reservation_time TEXT, adults_count INTEGER,
      deposit_status TEXT, deposit_amount REAL,
      dedicated_waiter_requested INTEGER DEFAULT 0, dedicated_waiter_price REAL DEFAULT 0
    );
    CREATE TABLE table_orders (
      id TEXT PRIMARY KEY, restaurant_id TEXT, reservation_id TEXT, origin TEXT, status TEXT,
      estimated_prep_time_min INTEGER, created_at TEXT, kitchen_started_at TEXT, kitchen_ready_at TEXT,
      delivered_at TEXT, delivered_by TEXT
    );
    CREATE TABLE table_order_items (
      id TEXT PRIMARY KEY, order_id TEXT, product_id TEXT, quantity INTEGER, unit_price REAL, status TEXT
    );
    CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, preparation_time_target_min INTEGER);
    CREATE TABLE table_payments (
      id TEXT PRIMARY KEY, restaurant_id TEXT, reservation_id TEXT, total_amount REAL, tip_amount REAL, payers_count INTEGER, created_at TEXT
    );
    CREATE TABLE waiter_calls (
      id TEXT PRIMARY KEY, restaurant_id TEXT, table_id TEXT, reservation_id TEXT, status TEXT,
      created_at TEXT, on_the_way_at TEXT, attended_at TEXT, waiter_name TEXT
    );
    CREATE TABLE analytics_events (id TEXT PRIMARY KEY, restaurant_id TEXT, occurred_at TEXT);
    CREATE TABLE sales_financial_snapshots (id TEXT PRIMARY KEY, restaurant_id TEXT, operational_date TEXT, gross_amount REAL, cmv_amount REAL);
  `);

  mem.prepare("INSERT INTO restaurants VALUES (?, 'Brasa Pinheiro', 'brasa-demo-06', 'BRL', 'America/Sao_Paulo')").run(`r-${uid}`);
  mem.prepare("INSERT INTO reservations VALUES (?, ?, 'Henrique Dias', 'h@example.com', 'completed', '2026-12-28', '20:30', 2, 'paid', 7, 1, 150)").run(`res-${uid}`, `r-${uid}`);
  mem.prepare("INSERT INTO products VALUES (?, 'Prato Teste', 20)").run(`p-${uid}`);
  mem.prepare("INSERT INTO table_orders VALUES (?, ?, ?, 'tablet', 'delivered', 20, '2026-12-28T22:45:00.000Z', '2026-12-28T22:50:00.000Z', '2026-12-28T23:00:00.000Z', '2026-12-28T23:02:00.000Z', 'Mariana')").run(`o-${uid}`, `r-${uid}`, `res-${uid}`);
  mem.prepare("INSERT INTO table_order_items VALUES (?, ?, ?, 1, 174, 'delivered')").run(`oi-${uid}`, `o-${uid}`, `p-${uid}`);
  mem.prepare("INSERT INTO table_payments VALUES (?, ?, ?, 324, 32, 1, '2026-12-29T00:15:00.000Z')").run(`pay-${uid}`, `r-${uid}`, `res-${uid}`);
  mem.prepare("INSERT INTO waiter_calls VALUES (?, ?, ?, ?, 'attended', '2026-12-28T23:00:00.000Z', '2026-12-28T23:02:00.000Z', '2026-12-28T23:05:00.000Z', 'Mariana')").run(`wc-${uid}`, `r-${uid}`, `t-${uid}`, `res-${uid}`);
  mem.prepare("INSERT INTO analytics_events VALUES (?, ?, '2026-12-28T22:30:00.000Z')").run(`ev-${uid}`, `r-${uid}`);
  mem.prepare("INSERT INTO sales_financial_snapshots VALUES (?, ?, '2026-12-28', 324, 90)").run(`sn-${uid}`, `r-${uid}`);

  const memAdapter = {
    async exec(sql) { mem.exec(sql); },
    prepare(sql) {
      const stmt = mem.prepare(sql);
      return {
        async get(...args) { return stmt.get(...args); },
        async all(...args) { return stmt.all(...args); },
        async run(...args) { const r = stmt.run(...args); return { changes: Number(r.changes || 0) }; }
      };
    }
  };

  // Caso A: itens (174) + Garçom Exclusivo (150) = 324 == checkoutSummary (324) -> OK
  const reportOk = await buildVisitDiagnosticReport(memAdapter, {
    dateKey: '2026-12-28',
    visit: {
      id: `v-ok-${uid}`,
      restaurant_id: `r-${uid}`,
      restaurant_slug: 'brasa-demo-06',
      restaurant_name: 'Brasa Pinheiro',
      reservation_id: `res-${uid}`,
      table_id: `t-${uid}`,
      table_code: 'Mesa 01',
      booking_index: 5,
      status: 'completed',
      phase: 'completed',
      started_at: '2026-12-28T22:30:00.000Z',
      completed_at: '2026-12-29T00:15:00.000Z',
      state_json: JSON.stringify({
        depositAmount: 7,
        waiterName: 'Mariana',
        checkoutSummary: { total_amount: 324, deposit_paid_amount: 7, currency_code: 'BRL' }
      })
    }
  });
  assert.equal(reportOk.findings.some(f => f.code === 'bill_items_divergence'), false);
  assert.equal(reportOk.overallSeverity, 'OK');
  assert.equal(reportOk.stages.stage4.dedicatedWaiterFee, 150);
  assert.equal(reportOk.stages.stage4.expectedBillTotal, 324);
  assert.ok(reportOk.stages.stage1.items.some(i => i.label === 'Garçom Exclusivo' && i.value.includes('150')));

  const pdfBuf = await renderVisitReportPdfBuffer(reportOk);
  assert.equal(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');

  // Caso B: divergência real (174 + 150 = 324 vs summary 380) -> CRITICO
  const reportDiv = await buildVisitDiagnosticReport(memAdapter, {
    dateKey: '2026-12-28',
    visit: {
      id: `v-div-${uid}`,
      restaurant_id: `r-${uid}`,
      restaurant_slug: 'brasa-demo-06',
      restaurant_name: 'Brasa Pinheiro',
      reservation_id: `res-${uid}`,
      table_id: `t-${uid}`,
      table_code: 'Mesa 01',
      booking_index: 5,
      status: 'completed',
      phase: 'completed',
      started_at: '2026-12-28T22:30:00.000Z',
      completed_at: '2026-12-29T00:15:00.000Z',
      state_json: JSON.stringify({
        depositAmount: 7,
        waiterName: 'Mariana',
        checkoutSummary: { total_amount: 380, deposit_paid_amount: 7, currency_code: 'BRL' }
      })
    }
  });
  const divFinding = reportDiv.findings.find(f => f.code === 'bill_items_divergence');
  assert.ok(divFinding, 'Divergência real deve gerar bill_items_divergence');
  assert.equal(divFinding.severity, 'CRITICO');
  assert.ok(divFinding.detail.includes('174') && divFinding.detail.includes('150') && divFinding.detail.includes('324'));
});

test('Etapa 3 lista pontos de calibração FIFO-10 (calibrado, outlier descartado e excluído por aviso de bar) e recomenda revisão de carga sem pedir calibração manual', async () => {
  const uid = randomUUID().slice(0, 8);
  const mem = new DatabaseSync(':memory:');
  mem.exec(`
    CREATE TABLE restaurants (id TEXT PRIMARY KEY, name TEXT, slug TEXT, currency_code TEXT, timezone TEXT);
    CREATE TABLE reservations (id TEXT PRIMARY KEY, restaurant_id TEXT, customer_name TEXT, customer_email TEXT, status TEXT, reservation_date TEXT, reservation_time TEXT, adults_count INTEGER, deposit_status TEXT, deposit_amount REAL);
    CREATE TABLE products (
      id TEXT PRIMARY KEY, name TEXT, preparation_time_target_min INTEGER,
      prep_time_initial_min REAL, prep_time_calibrated_min REAL, prep_time_samples_count INTEGER
    );
    CREATE TABLE table_orders (
      id TEXT PRIMARY KEY, restaurant_id TEXT, reservation_id TEXT, origin TEXT, status TEXT,
      estimated_prep_time_min INTEGER, created_at TEXT, kitchen_started_at TEXT, kitchen_ready_at TEXT,
      delivered_at TEXT, delivered_by TEXT
    );
    CREATE TABLE table_order_items (
      id TEXT PRIMARY KEY, order_id TEXT, product_id TEXT, quantity INTEGER, unit_price REAL, status TEXT
    );
    CREATE TABLE product_prep_time_samples (
      id TEXT PRIMARY KEY, restaurant_id TEXT, product_id TEXT, order_id TEXT, order_item_id TEXT,
      elapsed_min REAL, measured_from TEXT, is_outlier INTEGER, rejection_reason TEXT, created_at TEXT
    );
    CREATE TABLE kds_bar_notices (
      id TEXT PRIMARY KEY, restaurant_id TEXT, order_id TEXT, order_item_id TEXT,
      notice_type TEXT, reason_label TEXT, status TEXT, resolved_by TEXT, created_at TEXT
    );
  `);

  mem.prepare("INSERT INTO restaurants VALUES (?, 'Bistro Oliva', 'oliva-demo', 'BRL', 'America/Sao_Paulo')").run(`r-${uid}`);
  mem.prepare("INSERT INTO reservations VALUES (?, ?, 'Cliente Teste', 'c@example.com', 'completed', '2026-12-28', '20:00', 2, 'paid', 20)").run(`res-${uid}`, `r-${uid}`);
  mem.prepare("INSERT INTO products VALUES (?, 'Costelinha Laqueada', 26, 22, 26.5, 2)").run(`p1-${uid}`);
  mem.prepare("INSERT INTO products VALUES (?, 'Fanta Laranja (350ml)', 5, 5, 5, 1)").run(`p2-${uid}`);
  mem.prepare("INSERT INTO products VALUES (?, 'Ginger Ale Artesanal (350ml)', 5, 5, 5, 0)").run(`p3-${uid}`);

  mem.prepare("INSERT INTO table_orders VALUES (?, ?, ?, 'tablet', 'delivered', 20, '2026-12-28T22:00:00.000Z', '2026-12-28T22:02:00.000Z', '2026-12-28T22:46:54.000Z', '2026-12-28T22:48:00.000Z', 'Garçom')").run(`o-${uid}`, `r-${uid}`, `res-${uid}`);
  mem.prepare("INSERT INTO table_order_items VALUES (?, ?, ?, 1, 80, 'delivered')").run(`oi1-${uid}`, `o-${uid}`, `p1-${uid}`);
  mem.prepare("INSERT INTO table_order_items VALUES (?, ?, ?, 1, 10, 'delivered')").run(`oi2-${uid}`, `o-${uid}`, `p2-${uid}`);
  mem.prepare("INSERT INTO table_order_items VALUES (?, ?, ?, 2, 12, 'delivered')").run(`oi3-${uid}`, `o-${uid}`, `p3-${uid}`);

  mem.prepare("INSERT INTO product_prep_time_samples VALUES (?, ?, ?, ?, ?, 28.5, 'started_at', 0, NULL, '2026-12-28T22:30:00.000Z')").run(`s1-${uid}`, `r-${uid}`, `p1-${uid}`, `o-${uid}`, `oi1-${uid}`);
  mem.prepare("INSERT INTO product_prep_time_samples VALUES (?, ?, ?, ?, ?, 44.9, 'started_at', 1, 'outlier: |44.9 - 5| > 5', '2026-12-28T22:47:00.000Z')").run(`s2-${uid}`, `r-${uid}`, `p2-${uid}`, `o-${uid}`, `oi2-${uid}`);
  mem.prepare("INSERT INTO kds_bar_notices VALUES (?, ?, ?, ?, 'chilling', 'Resfriando / Gelando', 'resolved', 'Garçom', '2026-12-28T22:05:00.000Z')").run(`bn-${uid}`, `r-${uid}`, `o-${uid}`, `oi3-${uid}`);

  const memAdapter = {
    async exec(sql) { mem.exec(sql); },
    prepare(sql) {
      const stmt = mem.prepare(sql);
      return {
        async get(...args) { return stmt.get(...args); },
        async all(...args) { return stmt.all(...args); },
        async run(...args) { const r = stmt.run(...args); return { changes: Number(r.changes || 0) }; }
      };
    }
  };

  const report = await buildVisitDiagnosticReport(memAdapter, {
    dateKey: '2026-12-28',
    visit: {
      id: `v-cal-${uid}`,
      restaurant_id: `r-${uid}`,
      restaurant_slug: 'oliva-demo',
      restaurant_name: 'Bistro Oliva',
      reservation_id: `res-${uid}`,
      table_id: `t-${uid}`,
      table_code: 'Mesa 01',
      booking_index: 1,
      status: 'completed',
      phase: 'completed',
      started_at: '2026-12-28T22:00:00.000Z',
      completed_at: '2026-12-28T23:00:00.000Z',
      state_json: JSON.stringify({ depositAmount: 20, waiterName: 'Garçom' })
    }
  });

  const cals = report.stages?.stage3?.prepTimeCalibrations || [];
  assert.equal(cals.length, 3, 'Deve listar calibrado, outlier descartado e excluído por aviso de bar');
  assert.ok(cals.some(c => c.outcome === 'calibrated' && c.productName === 'Costelinha Laqueada'));
  assert.ok(cals.some(c => c.outcome === 'outlier_rejected' && c.productName === 'Fanta Laranja (350ml)' && c.elapsedMin === 44.9));
  assert.ok(cals.some(c => c.outcome === 'bar_notice_excluded' && c.productName === 'Ginger Ale Artesanal (350ml)'));

  const lateRec = report.recommendations.find(r => r.stage === 'Etapa 3' && r.action.includes('FIFO-10'));
  assert.ok(lateRec, 'Recomendação de atraso deve citar calibração automática FIFO-10');
  assert.equal(
    report.recommendations.some(r => r.action.includes('Calibrar tempo alvo do prato')),
    false,
    'Não deve mais recomendar calibração manual do tempo alvo'
  );

  const pdfBuf = await renderVisitReportPdfBuffer(report);
  assert.equal(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');
});

test('Prioridade 3: kdsQueueMin padrão é 25 min e pedidos retidos por aviso de bar (chilling/restocking) não disparam kds_queue_delay', async () => {
  const uid = randomUUID().slice(0, 8);
  const mem = new DatabaseSync(':memory:');
  mem.exec(`
    CREATE TABLE restaurants (id TEXT PRIMARY KEY, name TEXT, slug TEXT, currency_code TEXT, timezone TEXT);
    CREATE TABLE reservations (id TEXT PRIMARY KEY, restaurant_id TEXT, customer_name TEXT, customer_email TEXT, status TEXT, reservation_date TEXT, reservation_time TEXT, adults_count INTEGER, deposit_status TEXT, deposit_amount REAL);
    CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, preparation_time_target_min INTEGER);
    CREATE TABLE table_orders (
      id TEXT PRIMARY KEY, restaurant_id TEXT, reservation_id TEXT, origin TEXT, status TEXT,
      estimated_prep_time_min INTEGER, created_at TEXT, kitchen_started_at TEXT, kitchen_ready_at TEXT,
      delivered_at TEXT, delivered_by TEXT
    );
    CREATE TABLE table_order_items (
      id TEXT PRIMARY KEY, order_id TEXT, product_id TEXT, quantity INTEGER, unit_price REAL, status TEXT
    );
    CREATE TABLE kds_bar_notices (
      id TEXT PRIMARY KEY, restaurant_id TEXT, order_id TEXT, order_item_id TEXT,
      notice_type TEXT, reason_label TEXT, status TEXT, resolved_by TEXT, created_at TEXT
    );
  `);

  mem.prepare("INSERT INTO restaurants VALUES (?, 'Brasa Pinheiro', 'brasa-demo-06', 'BRL', 'America/Sao_Paulo')").run(`r-${uid}`);
  mem.prepare("INSERT INTO reservations VALUES (?, ?, 'Cliente Teste', 'c@example.com', 'completed', '2026-12-28', '20:30', 2, 'paid', 10)").run(`res-${uid}`, `r-${uid}`);
  mem.prepare("INSERT INTO products VALUES (?, 'Água Saborizada', 5)").run(`p1-${uid}`);
  mem.prepare("INSERT INTO products VALUES (?, 'Provoleta na Chapa', 20)").run(`p2-${uid}`);
  mem.prepare("INSERT INTO products VALUES (?, 'Bife de Chorizo', 20)").run(`p3-${uid}`);

  // Caso A: 39.2 min na fila com aviso de bar chilling -> NÃO gera kds_queue_delay
  mem.prepare("INSERT INTO table_orders VALUES (?, ?, ?, 'tablet', 'delivered', 20, '2026-12-28T22:00:00.000Z', '2026-12-28T22:39:12.000Z', '2026-12-28T22:45:00.000Z', '2026-12-28T22:46:00.000Z', 'Garçom')").run(`oA-${uid}`, `r-${uid}`, `res-${uid}`);
  mem.prepare("INSERT INTO table_order_items VALUES (?, ?, ?, 1, 12, 'delivered')").run(`oiA-${uid}`, `oA-${uid}`, `p1-${uid}`);
  mem.prepare("INSERT INTO kds_bar_notices VALUES (?, ?, ?, ?, 'chilling', 'Resfriando / Gelando', 'resolved', 'Garçom', '2026-12-28T22:05:00.000Z')").run(`bnA-${uid}`, `r-${uid}`, `oA-${uid}`, `oiA-${uid}`);

  // Caso B: 24.2 min na fila sem aviso de bar (<= 25 min) -> NÃO gera kds_queue_delay
  mem.prepare("INSERT INTO table_orders VALUES (?, ?, ?, 'tablet', 'delivered', 20, '2026-12-28T22:00:00.000Z', '2026-12-28T22:24:12.000Z', '2026-12-28T22:40:00.000Z', '2026-12-28T22:41:00.000Z', 'Garçom')").run(`oB-${uid}`, `r-${uid}`, `res-${uid}`);
  mem.prepare("INSERT INTO table_order_items VALUES (?, ?, ?, 1, 45, 'delivered')").run(`oiB-${uid}`, `oB-${uid}`, `p2-${uid}`);

  // Caso C: 31.0 min na fila sem aviso de bar (> 25 min) -> GERA [ALERTA] kds_queue_delay (SLA: 25 min)
  mem.prepare("INSERT INTO table_orders VALUES (?, ?, ?, 'tablet', 'delivered', 20, '2026-12-28T22:00:00.000Z', '2026-12-28T22:31:00.000Z', '2026-12-28T22:46:00.000Z', '2026-12-28T22:47:00.000Z', 'Garçom')").run(`oC-${uid}`, `r-${uid}`, `res-${uid}`);
  mem.prepare("INSERT INTO table_order_items VALUES (?, ?, ?, 1, 95, 'delivered')").run(`oiC-${uid}`, `oC-${uid}`, `p3-${uid}`);

  const memAdapter = {
    async exec(sql) { mem.exec(sql); },
    prepare(sql) {
      const stmt = mem.prepare(sql);
      return {
        async get(...args) { return stmt.get(...args); },
        async all(...args) { return stmt.all(...args); },
        async run(...args) { const r = stmt.run(...args); return { changes: Number(r.changes || 0) }; }
      };
    }
  };

  const report = await buildVisitDiagnosticReport(memAdapter, {
    dateKey: '2026-12-28',
    visit: {
      id: `v-kds-sla-${uid}`,
      restaurant_id: `r-${uid}`,
      restaurant_slug: 'brasa-demo-06',
      restaurant_name: 'Brasa Pinheiro',
      reservation_id: `res-${uid}`,
      table_id: `t-${uid}`,
      table_code: 'Mesa 01',
      booking_index: 1,
      status: 'completed',
      phase: 'completed',
      started_at: '2026-12-28T22:00:00.000Z',
      completed_at: '2026-12-28T23:00:00.000Z',
      state_json: JSON.stringify({ depositAmount: 10, waiterName: 'Garçom' })
    }
  });

  assert.equal(report.slas.kdsQueueMin, 25);
  const queueFindings = report.findings.filter(f => f.code === 'kds_queue_delay');
  assert.equal(queueFindings.length, 1, 'Somente Caso C (31 min sem aviso de bar) deve disparar kds_queue_delay');
  assert.equal(queueFindings[0].severity, 'ALERTA');
  assert.ok(queueFindings[0].detail.includes(`oC-${uid}`.slice(0, 8)));
  assert.ok(queueFindings[0].detail.includes('(SLA: 25 min)'));
});
