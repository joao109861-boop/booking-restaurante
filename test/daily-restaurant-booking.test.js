import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  BR_CUSTOMER_NAME_POOL,
  DEFAULT_BOOKING_BASE_URL,
  DEFAULT_BOOKING_USER_PASSWORD,
  DEFAULT_DAILY_BOOKING_USERS,
  MAX_BOOKING_AGENT_USERS,
  ensureBookingAgentUsersTable,
  generateBrazilianBookingUser,
  runDailyRestaurantBookingJob,
  slugifyNamePart
} from '../lib/agents/daily-restaurant-booking-job.js';
import { POST as bookingSchedulePostHandler } from '../api/schedules/daily-restaurant-booking.js';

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

test('generateBrazilianBookingUser gera nomes brasileiros, e-mail ASCII @example.com e senha fixa', () => {
  assert.equal(DEFAULT_BOOKING_USER_PASSWORD, 'xxxxxxxx');
  assert.equal(DEFAULT_DAILY_BOOKING_USERS, 2);
  assert.equal(MAX_BOOKING_AGENT_USERS, 50);

  const allowedFirst = new Set(BR_CUSTOMER_NAME_POOL.firstNames);
  const allowedLast = new Set(BR_CUSTOMER_NAME_POOL.lastNames);
  const emailRe = /^[a-z]+\.[a-z]+\.\d{4}@example\.com$/;
  const generated = new Set();

  for (let i = 0; i < 40; i++) {
    const user = generateBrazilianBookingUser(generated);
    assert.ok(allowedFirst.has(user.firstName), `Primeiro nome fora do pool: ${user.firstName}`);
    assert.ok(allowedLast.has(user.lastName), `Sobrenome fora do pool: ${user.lastName}`);
    assert.match(user.email, emailRe);
    assert.ok(!generated.has(user.email), `E-mail duplicado gerado: ${user.email}`);
    assert.equal(user.password, 'xxxxxxxx');
    assert.equal(user.lgpdAccepted, true);
    assert.equal(user.marketingOptIn, true);
    generated.add(user.email);
  }

  assert.equal(slugifyNamePart('Letícia'), 'leticia');
  assert.equal(slugifyNamePart('Gonçalves'), 'goncalves');
  assert.equal(slugifyNamePart('Araújo'), 'araujo');
  assert.equal(slugifyNamePart('Vinícius'), 'vinicius');
  assert.ok(generated.size === 40);
});

test('runDailyRestaurantBookingJob em dryRun não chama fetch nem cria tabela no banco', async () => {
  const db = createAsyncSqliteAdapter();
  let fetchCalled = false;

  const result = await runDailyRestaurantBookingJob({
    db,
    dateKey: '2026-12-18',
    executionId: 'exec-dry-1',
    dryRun: true,
    fetchFn: async () => {
      fetchCalled = true;
      throw new Error('fetch não deve ser chamado em dryRun');
    }
  });

  assert.equal(fetchCalled, false);
  assert.equal(result.action, 'dry_run');
  assert.equal(result.plannedCount, 2);
  assert.equal(result.totalCreated, 0);
  assert.equal(result.totalQuota, 50);
  assert.equal(result.remainingQuota, 50);
  assert.equal(result.principalUrl, `${DEFAULT_BOOKING_BASE_URL}/principal.html`);
  assert.equal(result.registerUrl, `${DEFAULT_BOOKING_BASE_URL}/api/customer/auth/register`);
  assert.equal(result.usersPreview.length, 2);
  assert.match(result.usersPreview[0].email, /^[a-z]+\.[a-z]+\.\d{4}@example\.com$/);
  assert.equal(result.usersPreview[0].slotNumber, 1);
  assert.equal('password' in result.usersPreview[0], false);

  const tableRow = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='booking_agent_users'").get();
  assert.equal(tableRow, undefined);
});

test('runDailyRestaurantBookingJob acessa principal.html, cadastra cliente via API e persiste no banco', async () => {
  const db = createAsyncSqliteAdapter();
  const calls = [];

  const fetchFn = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/principal.html')) {
      return new Response('<html><body>Booking Restaurantes</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      });
    }
    if (url.endsWith('/api/customer/auth/register')) {
      return makeJsonResponse(201, {
        account: { user_id: 'user-1', customer_id: 'cust-1' },
        linked_reservations: 0
      });
    }
    throw new Error(`URL inesperada: ${url}`);
  };

  const result = await runDailyRestaurantBookingJob({
    db,
    dateKey: '2026-12-18',
    executionId: 'exec-live-1',
    fetchFn
  });

  assert.equal(result.action, 'created');
  assert.equal(result.createdCount, 2);
  assert.equal(result.totalCreated, 2);
  assert.equal(result.totalQuota, 50);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, `${DEFAULT_BOOKING_BASE_URL}/principal.html`);
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, `${DEFAULT_BOOKING_BASE_URL}/api/customer/auth/register`);
  assert.equal(calls[1].body.password, 'xxxxxxxx');
  assert.equal(calls[1].body.lgpd_accepted, true);
  assert.equal(calls[1].body.marketing_opt_in, true);
  assert.match(calls[1].body.email, /^[a-z]+\.[a-z]+\.\d{4}@example\.com$/);

  const row = await db.prepare('SELECT * FROM booking_agent_users').get();
  assert.equal(row.slot_number, 1);
  assert.equal(row.user_id, 'user-1');
  assert.equal(row.customer_id, 'cust-1');
  assert.equal(row.run_date, '2026-12-18');
  assert.equal(row.execution_id, 'exec-live-1');
  assert.equal(row.email, calls[1].body.email);
  assert.equal(row.status, 'ok');
});

test('runDailyRestaurantBookingJob faz retry com novo e-mail quando API retorna 409 EMAIL_EXISTS', async () => {
  const db = createAsyncSqliteAdapter();
  const attemptedEmails = [];
  let postCount = 0;

  const fetchFn = async (url, init = {}) => {
    if (url.endsWith('/principal.html')) {
      return new Response('<html>ok</html>', { status: 200 });
    }
    postCount++;
    const payload = JSON.parse(init.body);
    attemptedEmails.push(payload.email);
    if (postCount === 1) {
      return makeJsonResponse(409, { error: 'Este e-mail já possui conta.', code: 'EMAIL_EXISTS' });
    }
    return makeJsonResponse(201, {
      account: { user_id: 'user-retry', customer_id: 'cust-retry' }
    });
  };

  const result = await runDailyRestaurantBookingJob({
    db,
    dateKey: '2026-12-18',
    executionId: 'exec-retry-1',
    count: 1,
    fetchFn
  });

  assert.equal(postCount, 2);
  assert.notEqual(attemptedEmails[0], attemptedEmails[1]);
  assert.equal(result.action, 'created');
  assert.equal(result.users[0].email, attemptedEmails[1]);

  const row = await db.prepare('SELECT email FROM booking_agent_users').get();
  assert.equal(row.email, attemptedEmails[1]);
});

test('runDailyRestaurantBookingJob propaga erros HTTP de principal.html e do cadastro sem gravar sucesso', async () => {
  const db = createAsyncSqliteAdapter();

  await assert.rejects(
    () => runDailyRestaurantBookingJob({
      db,
      dateKey: '2026-12-18',
      fetchFn: async () => new Response('erro', { status: 503 })
    }),
    /HTTP 503/
  );
  assert.equal((await db.prepare('SELECT COUNT(*) AS c FROM booking_agent_users').get()).c, 0);

  await assert.rejects(
    () => runDailyRestaurantBookingJob({
      db,
      dateKey: '2026-12-18',
      fetchFn: async (url) => {
        if (url.endsWith('/principal.html')) return new Response('ok', { status: 200 });
        return makeJsonResponse(500, { error: 'Falha interna' });
      }
    }),
    /HTTP 500/
  );
  assert.equal((await db.prepare("SELECT COUNT(*) AS c FROM booking_agent_users WHERE status='ok'").get()).c, 0);
});

test('runDailyRestaurantBookingJob garante idempotência por executionId e run_date e respeita force', async () => {
  const db = createAsyncSqliteAdapter();
  let fetchCount = 0;

  const fetchFn = async (url) => {
    fetchCount++;
    if (url.endsWith('/principal.html')) return new Response('ok', { status: 200 });
    return makeJsonResponse(201, {
      account: { user_id: `u-${fetchCount}`, customer_id: `c-${fetchCount}` }
    });
  };

  const first = await runDailyRestaurantBookingJob({
    db,
    dateKey: '2026-12-18',
    executionId: 'exec-abc',
    count: 1,
    fetchFn
  });
  assert.equal(first.action, 'created');
  assert.equal(first.users[0].slotNumber, 1);
  const callsAfterFirst = fetchCount;

  const dupExec = await runDailyRestaurantBookingJob({
    db,
    dateKey: '2026-12-19',
    executionId: 'exec-abc',
    count: 1,
    fetchFn
  });
  assert.equal(dupExec.action, 'skipped');
  assert.equal(dupExec.reason, 'duplicate_execution');
  assert.equal(fetchCount, callsAfterFirst);

  const dupDate = await runDailyRestaurantBookingJob({
    db,
    dateKey: '2026-12-18',
    executionId: 'exec-other',
    count: 1,
    fetchFn
  });
  assert.equal(dupDate.action, 'skipped');
  assert.equal(dupDate.reason, 'already_ran_today');
  assert.equal(fetchCount, callsAfterFirst);

  const forced = await runDailyRestaurantBookingJob({
    db,
    dateKey: '2026-12-18',
    executionId: 'exec-force',
    count: 1,
    force: true,
    fetchFn
  });
  assert.equal(forced.action, 'created');
  assert.equal(forced.users[0].slotNumber, 2);
  assert.equal(forced.totalCreated, 2);
});

test('runDailyRestaurantBookingJob respeita cota máxima de 50 usuários mesmo com count maior ou force', async () => {
  const db = createAsyncSqliteAdapter();
  await ensureBookingAgentUsersTable(db);

  for (let i = 1; i <= 49; i++) {
    const day = String(((i - 1) % 28) + 1).padStart(2, '0');
    const month = i <= 28 ? '10' : '11';
    await db.prepare(`
      INSERT INTO booking_agent_users (id, run_date, slot_number, execution_id, user_id, customer_id, first_name, last_name, email, base_url, status)
      VALUES (?, ?, ?, ?, ?, ?, 'Lucas', 'Silva', ?, ?, 'ok')
    `).run(randomUUID(), `2026-${month}-${day}`, i, `seed-${i}`, `u-${i}`, `c-${i}`, `seed.${i}@example.com`, DEFAULT_BOOKING_BASE_URL);
  }

  let fetchCount = 0;
  const fetchFn = async (url) => {
    fetchCount++;
    if (url.endsWith('/principal.html')) return new Response('ok', { status: 200 });
    return makeJsonResponse(201, {
      account: { user_id: 'u-50', customer_id: 'c-50' }
    });
  };

  const lastUser = await runDailyRestaurantBookingJob({
    db,
    dateKey: '2026-12-18',
    count: 2,
    fetchFn
  });
  assert.equal(lastUser.action, 'created');
  assert.equal(lastUser.createdCount, 1);
  assert.equal(lastUser.users[0].slotNumber, 50);
  assert.equal(lastUser.totalCreated, 50);
  assert.equal(lastUser.totalQuota, 50);

  const callsAtQuota = fetchCount;
  const skipped = await runDailyRestaurantBookingJob({
    db,
    dateKey: '2026-12-19',
    force: true,
    fetchFn
  });
  assert.equal(skipped.action, 'skipped');
  assert.equal(skipped.reason, 'quota_reached');
  assert.equal(skipped.totalCreated, 50);
  assert.equal(skipped.totalQuota, 50);
  assert.equal(fetchCount, callsAtQuota);
});

test('handler privado do Vercel Schedules e vercel.json estão configurados corretamente', async () => {
  assert.equal(typeof bookingSchedulePostHandler, 'function');
  const response = await bookingSchedulePostHandler(
    new Request('https://restaurante-eight-kappa.vercel.app/api/schedules/daily-restaurant-booking', { method: 'POST' })
  );
  assert.ok(response.status >= 400 && response.status < 500, `Esperado erro 4xx, recebido ${response.status}`);

  const vercelConfig = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(
    vercelConfig.functions?.['api/schedules/daily-restaurant-booking.js']?.experimentalTriggers,
    [{ type: 'schedule/v1beta' }]
  );
  assert.deepEqual(
    vercelConfig.schedules?.['daily-restaurant-booking'],
    {
      schedule: '0 19 * * *',
      timezone: 'America/Asuncion',
      function: 'api/schedules/daily-restaurant-booking'
    }
  );
});
