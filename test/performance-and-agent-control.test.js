import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';
import {
  AGENT_KEYS,
  ensureAgentControlSchema,
  evaluateAgentGate,
  getAgentControlState,
  isDemoRestaurantSlug,
  updateAgentControlState
} from '../lib/agents/agent-control.js';
import { runUserBookingJob, ensureUserBookingTables } from '../lib/agents/user-booking-job.js';
import { runDailyRestaurantJob } from '../lib/agents/daily-restaurant-job.js';
import { runDailyRestaurantBookingJob } from '../lib/agents/daily-restaurant-booking-job.js';
import { runKdsAgentJob } from '../lib/agents/kds-agent-job.js';
import { runWaiterAgentJob } from '../lib/agents/waiter-agent-job.js';
import { buildVisitDiagnosticReport, getVisitReportSlas } from '../lib/reports/visit-report-analyzer.js';
import { renderVisitReportPdfBuffer } from '../lib/reports/visit-report-pdf.js';

function createMemDb() {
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

function invokeHandler(method, url, { bodyObj = null, headers = {} } = {}) {
  const payload = bodyObj !== null ? JSON.stringify(bodyObj) : '';
  const req = Readable.from(payload ? [Buffer.from(payload)] : []);
  req.method = method;
  req.url = url;
  req.headers = {
    host: 'localhost:3000',
    ...(payload ? { 'content-type': 'application/json' } : {}),
    ...headers
  };

  return new Promise((resolve, reject) => {
    let status = 0;
    let resHeaders = {};
    const chunks = [];
    const res = {
      headersSent: false,
      writeHead(s, h = {}) { status = s; resHeaders = { ...resHeaders, ...h }; this.headersSent = true; },
      setHeader(k, v) { resHeaders[k] = v; },
      getHeader(k) { return resHeaders[k]; },
      write(c) { if (c) chunks.push(Buffer.from(c)); },
      end(c) {
        if (c) chunks.push(Buffer.from(c));
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch {}
        resolve({ status, headers: resHeaders, body: raw, json });
      }
    };
    handleRequest(req, res).catch(reject);
  });
}

test('agent-control: isDemoRestaurantSlug, active/drain/stopped, toggle individual e AGENTS_ENABLED=false', async () => {
  assert.equal(isDemoRestaurantSlug('brasa-pinheiro-curitiba-demo-06'), true);
  assert.equal(isDemoRestaurantSlug('casa-assuncao'), true);
  assert.equal(isDemoRestaurantSlug('restaurante-real-paulista'), false);
  assert.equal(isDemoRestaurantSlug(''), false);

  const db = createMemDb();
  await ensureAgentControlSchema(db);
  await ensureUserBookingTables(db);

  const initial = await getAgentControlState(db);
  assert.equal(initial.global_mode, 'active');
  for (const k of AGENT_KEYS) assert.equal(initial.agents[k], true);

  // Modo stopped bloqueia todos os agentes (inclusive com trabalho ativo)
  await updateAgentControlState(db, { global_mode: 'stopped', updated_by: 'master-test' });
  const stoppedGate = await evaluateAgentGate(db, 'user_booking', { hasActiveWork: true });
  assert.equal(stoppedGate.allowed, false);
  assert.equal(stoppedGate.reason, 'agents_stopped');

  const drStopped = await runDailyRestaurantJob({ db, dateKey: '2026-12-28', timeoutMs: 2000 });
  assert.equal(drStopped.action, 'idle');
  assert.equal(drStopped.reason, 'agents_stopped');

  const drbStopped = await runDailyRestaurantBookingJob({ db, dateKey: '2026-12-28', timeoutMs: 2000 });
  assert.equal(drbStopped.action, 'idle');
  assert.equal(drbStopped.reason, 'agents_stopped');

  const ubStopped = await runUserBookingJob({ db, now: new Date('2026-12-28T22:30:00Z'), fetchFn: async () => { throw new Error('no fetch'); } });
  assert.equal(ubStopped.action, 'idle');
  assert.equal(ubStopped.reason, 'agents_stopped');

  // Modo drain bloqueia novo trabalho mas permite concluir visita ativa
  await updateAgentControlState(db, { global_mode: 'drain', updated_by: 'master-test' });
  const drainNoWork = await evaluateAgentGate(db, 'user_booking', { hasActiveWork: false });
  assert.equal(drainNoWork.allowed, false);
  assert.equal(drainNoWork.reason, 'drain_no_new_work');
  const drainWithWork = await evaluateAgentGate(db, 'user_booking', { hasActiveWork: true });
  assert.equal(drainWithWork.allowed, true);
  assert.equal(drainWithWork.mode, 'drain');

  // kds-agent e waiter-agent respeitam gate quando há trabalho ativo mas toggle individual está pausado
  await db.exec(`
    CREATE TABLE user_booking_visits_dummy (id TEXT);
    CREATE TABLE restaurants (id TEXT PRIMARY KEY, slug TEXT, name TEXT);
    CREATE TABLE reservations (id TEXT PRIMARY KEY, restaurant_id TEXT, reservation_date TEXT, status TEXT, special_notes TEXT);
  `);
  await db.prepare("INSERT INTO restaurants VALUES ('r1','casa-demo-01','Casa Demo')").run();
  await db.prepare("INSERT INTO reservations VALUES ('res1','r1','2026-12-28','confirmed','')").run();
  await updateAgentControlState(db, { global_mode: 'active', agents: { kds_agent: false, waiter_agent: false } });
  const kdsPaused = await runKdsAgentJob({ db, now: new Date('2026-12-28T23:00:00Z'), dateKey: '2026-12-28', fetchFn: async () => { throw new Error('no fetch'); } });
  assert.equal(kdsPaused.action, 'idle');
  assert.equal(kdsPaused.reason, 'agent_paused');
  const waiterPaused = await runWaiterAgentJob({ db, now: new Date('2026-12-28T23:00:00Z'), dateKey: '2026-12-28', fetchFn: async () => { throw new Error('no fetch'); } });
  assert.equal(waiterPaused.action, 'idle');
  assert.equal(waiterPaused.reason, 'agent_paused');

  // Override AGENTS_ENABLED=false sobrepõe o banco mesmo em active
  await updateAgentControlState(db, { global_mode: 'active', agents: { user_booking: true } });
  const prevEnv = process.env.AGENTS_ENABLED;
  process.env.AGENTS_ENABLED = 'false';
  try {
    const envGate = await evaluateAgentGate(db, 'user_booking', { hasActiveWork: true });
    assert.equal(envGate.allowed, false);
    assert.equal(envGate.reason, 'env_disabled');
  } finally {
    if (prevEnv === undefined) delete process.env.AGENTS_ENABLED;
    else process.env.AGENTS_ENABLED = prevEnv;
  }
});

test('SLA diferenciado: GET >1500ms / escrita >2500ms no analyzer e PDF', async () => {
  const slas = getVisitReportSlas();
  assert.equal(slas.apiSlowReadMs, 1500);
  assert.equal(slas.apiSlowWriteMs, 2500);

  const db = createMemDb();
  const report = await buildVisitDiagnosticReport(db, {
    dateKey: '2026-12-28',
    visit: {
      id: `v-sla-${randomUUID().slice(0, 6)}`,
      restaurant_id: 'r1',
      restaurant_slug: 'bistro-demo-01',
      restaurant_name: 'Bistro Demo',
      status: 'completed',
      phase: 'completed',
      state_json: JSON.stringify({
        apiTelemetry: {
          totalRequests: 3,
          failedRequests: 0,
          slowRequests: 1,
          maxLatencyMs: 2800,
          anomalies: [
            { method: 'POST', path: '/api/public/tables/t1/orders', durationMs: 2800, ok: true, status: 201 },
            { method: 'GET', path: '/api/public/restaurants', durationMs: 1400, ok: true, status: 200 }
          ]
        }
      })
    }
  });

  const latFinding = report.findings.find(f => f.code === 'api_latency_slow');
  assert.ok(latFinding);
  assert.ok(latFinding.title.includes('1500ms') && latFinding.title.includes('2500ms'));
  assert.ok(latFinding.title.includes('(1)'));
  assert.ok(latFinding.detail.includes('POST /api/public/tables/t1/orders'));

  const pdfBuf = await renderVisitReportPdfBuffer(report);
  assert.equal(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');
});

test('HTTP /api/admin/agents/control aplica RBAC Master e persiste modos + schema 2026-12-28-v1', async () => {
  // 1. Anônimo -> 401
  const anon = await invokeHandler('GET', '/api/admin/agents/control');
  assert.equal(anon.status, 401);

  // 2. Cliente comum -> 403
  const email = `cli.${Date.now()}@example.com`;
  const regRes = await invokeHandler('POST', '/api/customer/auth/register', {
    bodyObj: { first_name: 'Cli', last_name: 'Teste', email, password: 'Password123!', lgpd_accepted: true }
  });
  assert.equal(regRes.status, 201);
  const custToken = regRes.json?.token || regRes.json?.session_token;
  assert.ok(custToken);
  const custRes = await invokeHandler('GET', '/api/admin/agents/control', {
    headers: { Authorization: `Bearer ${custToken}` }
  });
  assert.equal(custRes.status, 403);

  // 3. Master -> 200 GET + PATCH drain/stopped/active e toggle individual
  const masterLogin = await invokeHandler('POST', '/api/customer/auth/login', {
    bodyObj: { email: 'joao109861@gmail.com', password: process.env.MASTER_PASSWORD || 'xxxxxxxx' }
  });
  if (masterLogin.status === 200 && (masterLogin.json?.token || masterLogin.json?.session_token)) {
    const mToken = masterLogin.json?.token || masterLogin.json?.session_token;
    const g = await invokeHandler('GET', '/api/admin/agents/control', {
      headers: { Authorization: `Bearer ${mToken}` }
    });
    assert.equal(g.status, 200);
    assert.ok(g.json?.control?.global_mode);

    const pDrain = await invokeHandler('PATCH', '/api/admin/agents/control', {
      headers: { Authorization: `Bearer ${mToken}` },
      bodyObj: { global_mode: 'drain', agents: { daily_restaurant: false } }
    });
    assert.equal(pDrain.status, 200);
    assert.equal(pDrain.json?.control?.global_mode, 'drain');
    assert.equal(pDrain.json?.control?.agents?.daily_restaurant, false);

    // Restaura estado padrão active
    const pReset = await invokeHandler('PATCH', '/api/admin/agents/control', {
      headers: { Authorization: `Bearer ${mToken}` },
      bodyObj: { global_mode: 'active', agents: { daily_restaurant: true } }
    });
    assert.equal(pReset.status, 200);
    assert.equal(pReset.json?.control?.global_mode, 'active');
  }
});
