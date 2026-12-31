import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';
import {
  ensureTableCleaningSchema,
  sweepExpiredTableCleanings
} from '../lib/table-cleaning.js';
import { getTablesAnalytics } from '../lib/analytics/modules/tables.js';
import { buildVisitDiagnosticReport } from '../lib/reports/visit-report-analyzer.js';
import { renderVisitReportPdfBuffer } from '../lib/reports/visit-report-pdf.js';
import { runWaiterAgentJob } from '../lib/agents/waiter-agent-job.js';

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
  const res = createMockRes();
  await handleRequest(createMockReq(method, url, bodyObj, headers), res);
  return res.out;
}

function wrapDb(rawDb) {
  return {
    async exec(sql) { rawDb.exec(sql); },
    prepare(sql) {
      const stmt = rawDb.prepare(sql);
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

function futureDateStr(daysAhead = 5) {
  const d = new Date(Date.now() + daysAhead * 86400000);
  return d.toISOString().slice(0, 10);
}

function cookieFrom(resOut) {
  const sc = resOut.headers['Set-Cookie'] || resOut.headers['set-cookie'];
  return sc ? String(sc).split(';')[0] : '';
}

test('Ciclo completo de preparo/limpeza de mesa (cleaning / Em Preparo)', async () => {
  await callApi('GET', '/api/health');
  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const rawDb = new DatabaseSync(dbPath);
  const wDb = wrapDb(rawDb);

  const restId = randomUUID();
  const areaId = randomUUID();
  const t1Id = randomUUID();
  const t2Id = randomUUID();
  const t3Id = randomUUID();
  const catId = randomUUID();
  const prodId = randomUUID();
  const res1Id = randomUUID();
  const slug = `clean-${restId.slice(0, 8)}`;
  const tok1 = `tok-c1-${restId.slice(0, 8)}`;
  const tok2 = `tok-c2-${restId.slice(0, 8)}`;
  const tok3 = `tok-c3-${restId.slice(0, 8)}`;
  const custEmail = `cust-clean-${restId.slice(0, 8)}@test.local`;
  const custPass = 'SenhaForte123!';

  try {
    await ensureTableCleaningSchema(wDb);

    rawDb.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,'published','America/Asuncion','PYG')").run(restId, slug, 'Rest Limpeza');
    rawDb.prepare("INSERT INTO restaurant_pulse_settings (restaurant_id, cleaning_buffer_min) VALUES (?, 15)").run(restId);
    rawDb.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,'Salão','indoor')").run(areaId, restId);
    rawDb.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status,active) VALUES (?,?,?,?,?,?,?,'available',1)").run(t1Id, restId, areaId, 'M01', 2, 4, tok1);
    rawDb.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status,active) VALUES (?,?,?,?,?,?,?,'available',1)").run(t2Id, restId, areaId, 'M02', 2, 4, tok2);
    rawDb.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status,active) VALUES (?,?,?,?,?,?,?,'available',1)").run(t3Id, restId, areaId, 'M03', 2, 4, tok3);
    rawDb.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,'Pratos')").run(catId, restId);
    rawDb.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,currency_code,active) VALUES (?,?,?,'Prato Clean',100000,'PYG',1)").run(prodId, restId, catId);
    rawDb.prepare("INSERT INTO reservations (id,restaurant_id,customer_name,customer_phone,adults_count,reservation_date,reservation_time,status) VALUES (?,?, 'Ana', '+595981111222', 2, ?, '20:00', 'confirmed')").run(res1Id, restId, futureDateStr(1));

    // Registra cliente comum para validar RBAC 403 em /mark-clean
    const regRes = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Cliente',
      last_name: 'Comum',
      email: custEmail,
      password: custPass,
      lgpd_accepted: true
    });
    assert.equal(regRes.status, 201);
    const custHeaders = { Cookie: cookieFrom(regRes) };

    // 1. Check-in -> pedido -> checkout-complete -> mesa entra em 'cleaning' e table_sessions fecha como 'closed'
    let r = await callApi('POST', `/api/public/tables/${tok1}/check-in`, { reservation_id: res1Id });
    assert.equal(r.status, 200);
    r = await callApi('POST', `/api/public/tables/${tok1}/orders`, { origin: 'tablet', items: [{ product_id: prodId, quantity: 1 }] });
    assert.equal(r.status, 201);

    const payRes = await callApi('POST', `/api/public/tables/${tok1}/checkout-complete`, {
      total_amount: 100000, payers_count: 1, split_type: 'equal', tip_amount: 10000,
      payments: [{ payer_index: 1, method: 'cash', method_name: 'Dinheiro', amount: 100000 }]
    });
    assert.equal(payRes.status, 200);
    assert.equal(payRes.json.table_status, 'cleaning');

    const t1State = rawDb.prepare('SELECT current_status, current_reservation_id FROM restaurant_tables WHERE id=?').get(t1Id);
    assert.equal(t1State.current_status, 'cleaning');
    assert.equal(t1State.current_reservation_id, null);

    const sess1 = rawDb.prepare('SELECT id, status FROM table_sessions WHERE reservation_id=?').get(res1Id);
    assert.equal(sess1.status, 'closed');

    const log1 = rawDb.prepare("SELECT * FROM table_cleaning_logs WHERE table_id=? AND status='cleaning'").get(t1Id);
    assert.ok(log1);
    assert.equal(log1.trigger_source, 'checkout');
    assert.equal(log1.previous_session_id, sess1.id);

    // 2. Durante 'cleaning': pedidos e request_bill retornam 403, mas call_waiter retorna 200
    const blockedOrder = await callApi('POST', `/api/public/tables/${tok1}/orders`, { origin: 'tablet', items: [{ product_id: prodId, quantity: 1 }] });
    assert.equal(blockedOrder.status, 403);
    const blockedBill = await callApi('POST', `/api/public/tables/${tok1}/orders`, { action: 'request_bill' });
    assert.equal(blockedBill.status, 403);
    const callRes = await callApi('POST', `/api/public/tables/${tok1}/orders`, { action: 'call_waiter' });
    assert.equal(callRes.status, 200);
    assert.ok(callRes.json.call_id);

    // 3. Durante 'cleaning': disponível para reserva (5B) e criar reserva NÃO sobrescreve status 'cleaning'
    const resDate = futureDateStr(2);
    const availRes = await callApi('GET', `/api/public/restaurants/${slug}/reservation-availability?date=${resDate}&time=20:00&adults=2`);
    assert.equal(availRes.status, 200);
    const m1Avail = availRes.json.tables.find(t => t.id === t1Id);
    assert.equal(m1Avail.available, true);
    assert.equal(m1Avail.is_cleaning, true);
    assert.equal(m1Avail.status_color, 'green');

    const bookWhileClean = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Futuro',
      customer_phone: '+595981999888',
      reservation_date: resDate,
      reservation_time: '20:00',
      adults_count: 2,
      table_ids: [t1Id]
    }, custHeaders);
    assert.equal(bookWhileClean.status, 201);
    assert.equal(rawDb.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(t1Id).current_status, 'cleaning');

    // 4. RBAC: cliente comum recebe 403 em /mark-clean; equipe libera com sucesso
    const forbiddenClean = await callApi('POST', `/api/restaurants/${restId}/operational/tables/${t1Id}/mark-clean`, { waiter_name: 'Hacker' }, custHeaders);
    assert.equal(forbiddenClean.status, 403);

    const markCleanRes = await callApi('POST', `/api/restaurants/${restId}/operational/tables/${t1Id}/mark-clean`, { waiter_name: 'Carlos Garçom' });
    assert.equal(markCleanRes.status, 200);
    assert.equal(markCleanRes.json.table_status, 'available');
    assert.equal(markCleanRes.json.cleaned_by_waiter_name, 'Carlos Garçom');

    const log1Done = rawDb.prepare('SELECT * FROM table_cleaning_logs WHERE id=?').get(log1.id);
    assert.equal(log1Done.status, 'completed');
    assert.equal(log1Done.completion_reason, 'waiter');
    assert.equal(log1Done.cleaned_by_waiter_name, 'Carlos Garçom');
    assert.ok(log1Done.duration_min >= 0);

    // 5. Switch e Transfer de mesa ocupada enviam origem para 'cleaning' (table_switch)
    await callApi('POST', `/api/public/tables/${tok1}/check-in`, {});
    const swRes = await callApi('POST', `/api/public/tables/${tok1}/switch`, { target_table_id: t2Id });
    assert.equal(swRes.status, 200);
    assert.equal(rawDb.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(t1Id).current_status, 'cleaning');
    const swLog = rawDb.prepare("SELECT * FROM table_cleaning_logs WHERE table_id=? AND status='cleaning'").get(t1Id);
    assert.equal(swLog.trigger_source, 'table_switch');

    const trRes = await callApi('POST', `/api/restaurants/${restId}/operational/tables/${t2Id}/transfer`, { target_table_id: t3Id });
    assert.equal(trRes.status, 200);
    assert.equal(rawDb.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(t2Id).current_status, 'cleaning');

    // 6. Auto-timeout (4B): log mais antigo que cleaning_buffer_min (15 min) é liberado automaticamente
    const oldStart = new Date(Date.now() - 25 * 60000).toISOString();
    rawDb.prepare('UPDATE table_cleaning_logs SET started_at=? WHERE id=?').run(oldStart, swLog.id);
    const sweepOut = await sweepExpiredTableCleanings(wDb, { restaurantId: restId });
    assert.ok(sweepOut.releasedTableIds.includes(t1Id));
    assert.equal(rawDb.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(t1Id).current_status, 'available');
    const swLogDone = rawDb.prepare('SELECT completion_reason, cleaned_by_waiter_name FROM table_cleaning_logs WHERE id=?').get(swLog.id);
    assert.equal(swLogDone.completion_reason, 'auto_timeout');
    assert.equal(swLogDone.cleaned_by_waiter_name, 'auto_timeout');

    // 7. Check-in em mesa ainda em 'cleaning' (t2) encerra com checkin_override
    const ciOverride = await callApi('POST', `/api/public/tables/${tok2}/check-in`, {});
    assert.equal(ciOverride.status, 200);
    assert.equal(rawDb.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(t2Id).current_status, 'occupied');
    const t2Log = rawDb.prepare("SELECT completion_reason FROM table_cleaning_logs WHERE table_id=? ORDER BY created_at DESC LIMIT 1").get(t2Id);
    assert.equal(t2Log.completion_reason, 'checkin_override');

    // 8. /release com send_to_cleaning: true vs false
    const relClean = await callApi('POST', `/api/restaurants/${restId}/operational/tables/${t2Id}/release`, { send_to_cleaning: true });
    assert.equal(relClean.status, 200);
    assert.equal(relClean.json.table_status, 'cleaning');
    const relDirect = await callApi('POST', `/api/restaurants/${restId}/operational/tables/${t3Id}/release`, {});
    assert.equal(relDirect.status, 200);
    assert.equal(relDirect.json.table_status, 'available');

    // 9. waiter-agent detecta mesa em 'cleaning' e chama POST .../mark-clean via HTTP
    const calledUrls = [];
    const mockFetch = async (url, init = {}) => {
      calledUrls.push({ url: String(url), method: init.method || 'GET' });
      const u = new URL(url);
      const mockRes = await callApi(init.method || 'GET', u.pathname + u.search, init.body ? JSON.parse(init.body) : null);
      return new Response(JSON.stringify(mockRes.json || {}), { status: mockRes.status, headers: { 'Content-Type': 'application/json' } });
    };
    const todayKey = new Date().toISOString().slice(0, 10);
    const hasVisitsTbl = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_booking_visits'").get();
    if (!hasVisitsTbl) {
      rawDb.exec(`
        CREATE TABLE user_booking_visits (
          id TEXT PRIMARY KEY, run_date TEXT, booking_index INTEGER, booking_type TEXT, status TEXT, phase TEXT,
          restaurant_id TEXT, restaurant_slug TEXT, restaurant_name TEXT, reservation_id TEXT, table_id TEXT, state_json TEXT
        )
      `);
    } else {
      const cols = rawDb.prepare('PRAGMA table_info(user_booking_visits)').all().map(c => c.name);
      if (!cols.includes('phase')) rawDb.exec('ALTER TABLE user_booking_visits ADD COLUMN phase TEXT');
      if (!cols.includes('table_id')) rawDb.exec('ALTER TABLE user_booking_visits ADD COLUMN table_id TEXT');
      if (!cols.includes('state_json')) rawDb.exec('ALTER TABLE user_booking_visits ADD COLUMN state_json TEXT');
    }
    const visitIdForClean = `v-clean-${restId.slice(0, 8)}`;
    rawDb.prepare(`
      INSERT INTO user_booking_visits (id, run_date, booking_index, booking_type, status, phase, restaurant_id, restaurant_slug, restaurant_name, reservation_id)
      VALUES (?, ?, 1, 'full_visit', 'completed', 'completed', ?, ?, 'Rest Limpeza', ?)
    `).run(visitIdForClean, todayKey, restId, slug, res1Id);

    const nightUtc = new Date(`${todayKey}T23:00:00Z`);
    const agentOut = await runWaiterAgentJob({
      db: wDb,
      baseUrl: 'http://localhost:3000',
      now: nightUtc,
      dateKey: todayKey,
      ignoreWindow: true,
      fetchFn: mockFetch
    });
    assert.ok(calledUrls.some(c => c.method === 'POST' && c.url.includes(`/operational/tables/${t2Id}/mark-clean`)), `waiter-agent deve chamar /mark-clean via HTTP. agentOut=${JSON.stringify(agentOut)} called=${JSON.stringify(calledUrls)}`);
    assert.equal(rawDb.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(t2Id).current_status, 'available');

    // 10. BI contabiliza limpezas a partir de table_cleaning_logs; Relatório de Visita NÃO exibe mais "Tempo de Limpeza da Mesa"
    const bi = await getTablesAnalytics(wDb, restId, { startDate: todayKey, endDate: todayKey });
    assert.ok(bi.cleaning_summary.total_cleanings >= 3);
    assert.ok(bi.kpis.avg_prep_time_min != null);

    const diag = await buildVisitDiagnosticReport(wDb, {
      visit: {
        id: 'v-no-clean', run_date: todayKey, booking_index: 1, booking_type: 'full_visit',
        status: 'completed', phase: 'completed', restaurant_id: restId, reservation_id: res1Id,
        table_id: t1Id, table_code: 'M01', state_json: JSON.stringify({ checkoutSummary: { total_amount: 100000, currency_code: 'PYG' } })
      },
      dateKey: todayKey
    });
    assert.equal(diag.stages.stage2.cleaningMin, undefined);
    const pdfBuf = await renderVisitReportPdfBuffer(diag);
    assert.ok(!pdfBuf.toString('latin1').includes('Tempo de Limpeza da Mesa'), 'PDF não deve mais conter o rótulo Tempo de Limpeza da Mesa');
  } finally {
    rawDb.prepare('DELETE FROM user_booking_visits WHERE restaurant_id=?').run(restId);
    rawDb.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
    rawDb.prepare('DELETE FROM users WHERE email=?').run(custEmail);
    rawDb.close();
  }
});
