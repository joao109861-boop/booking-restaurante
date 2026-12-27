import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';

function createMockReq(method, url, bodyObj = null, extraHeaders = {}) {
  const payload = bodyObj !== null ? JSON.stringify(bodyObj) : '';
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: 'localhost:3000', 'content-type': 'application/json', ...extraHeaders };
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

async function callApi(method, url, bodyObj = null, headers = {}) {
  const res = createMockRes();
  await handleRequest(createMockReq(method, url, bodyObj, headers), res);
  return { status: res.result.statusCode, json: res.result.json, rawBody: res.result.rawBody };
}

function getLocalParts(timeZone = 'America/Asuncion', offsetMs = 0) {
  const dt = new Date(Date.now() + offsetMs);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(dt);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const hourNum = Number(map.hour) === 24 ? 0 : Number(map.hour);
  const hourStr = String(hourNum).padStart(2, '0');
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    timeStr: `${hourStr}:${map.minute}`,
    hourNum,
    minNum: Number(map.minute)
  };
}

function futureDateStr(daysAhead, timeZone = 'America/Asuncion') {
  return getLocalParts(timeZone, daysAhead * 86400000).dateKey;
}

test('segurança de reservas: double_booking_same_table e janela de limpeza', async () => {
  await callApi('GET', '/api/public/restaurants');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000981';
  const slug = 'teste-double-booking-security';
  const areaId = '00000000-0000-4000-8000-000000000982';
  const tableId = '00000000-0000-4000-8000-000000000983';
  const qrToken = 'mesa-db-sec-001';
  const custEmail = 'cliente.doublebooking@example.com';
  const targetDate = futureDateStr(2);

  db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
  db.prepare('DELETE FROM users WHERE email=?').run(custEmail);

  try {
    db.prepare(`
      INSERT INTO restaurants (id, slug, name, status, timezone, currency_code)
      VALUES (?, ?, ?, 'published', 'America/Asuncion', 'PYG')
    `).run(restId, slug, 'Restaurante Teste Double Booking');
    db.prepare(`
      INSERT INTO restaurant_pulse_settings (restaurant_id, cleaning_buffer_min)
      VALUES (?, 15)
    `).run(restId);
    db.prepare(`
      INSERT INTO dining_areas (id, restaurant_id, name, kind)
      VALUES (?, ?, 'Salão', 'indoor')
    `).run(areaId, restId);
    db.prepare(`
      INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, qr_code_token, current_status, active)
      VALUES (?, ?, ?, 'Mesa 01', 1, 4, ?, 'available', 1)
    `).run(tableId, restId, areaId, qrToken);

    const regRes = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Cliente',
      last_name: 'Reserva',
      email: custEmail,
      phone: '+595981111222',
      password: 'Password123',
      lgpd_accepted: true
    });
    assert.equal(regRes.status, 201, `Registro falhou: ${regRes.rawBody}`);
    const authHeaders = { Authorization: `Bearer ${regRes.json.token}` };

    // 1. Primeira reserva na Mesa 01 em targetDate às 20:00 (duração 90 min -> até 21:30)
    const firstRes = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Reserva',
      customer_phone: '+595981111222',
      reservation_date: targetDate,
      reservation_time: '20:00',
      expected_duration_min: 90,
      adults_count: 2,
      table_ids: [tableId]
    }, authHeaders);
    assert.equal(firstRes.status, 201, `Primeira reserva falhou: ${firstRes.rawBody}`);
    const firstResId = firstRes.json.reservation.id;

    // 2. Double-booking explícito no mesmo horário -> 409
    const dupSameTime = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Outro Cliente',
      customer_phone: '+595981333444',
      reservation_date: targetDate,
      reservation_time: '20:00',
      expected_duration_min: 90,
      adults_count: 2,
      table_ids: [tableId]
    }, authHeaders);
    assert.equal(dupSameTime.status, 409, `Esperado 409 no mesmo horário, veio ${dupSameTime.status}`);
    assert.equal(dupSameTime.json.code, 'TABLE_ALREADY_BOOKED');

    // 3. Conflito parcial dentro da janela 20:00–21:30 (21:00) -> 409
    const partialOverlap = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Outro Cliente',
      customer_phone: '+595981333444',
      reservation_date: targetDate,
      reservation_time: '21:00',
      expected_duration_min: 90,
      adults_count: 2,
      table_ids: [tableId]
    }, authHeaders);
    assert.equal(partialOverlap.status, 409);

    // 4. Conflito dentro do cleaning_buffer_min de 15 min após 21:30 (21:35) -> 409
    const bufferOverlap = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Outro Cliente',
      customer_phone: '+595981333444',
      reservation_date: targetDate,
      reservation_time: '21:35',
      expected_duration_min: 90,
      adults_count: 2,
      table_ids: [tableId]
    }, authHeaders);
    assert.equal(bufferOverlap.status, 409);

    // 5. GET reservation-availability às 21:35 deve refletir indisponibilidade pelo buffer
    const availBuffer = await callApi('GET', `/api/public/restaurants/${slug}/reservation-availability?date=${targetDate}&time=21:35&adults=2&duration_min=90`);
    assert.equal(availBuffer.status, 200);
    assert.equal(availBuffer.json.tables[0].available, false);

    // 6. Alocação automática sem table_ids quando a única mesa está ocupada -> 409 (sem fallback para allTables[0])
    const autoOverlap = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Auto',
      customer_phone: '+595981555666',
      reservation_date: targetDate,
      reservation_time: '20:00',
      expected_duration_min: 90,
      adults_count: 2
    }, authHeaders);
    assert.equal(autoOverlap.status, 409);
    assert.equal(autoOverlap.json.code, 'TABLE_ALREADY_BOOKED');

    // 7. table_id inválido -> 400
    const invalidTableRes = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Inválido',
      customer_phone: '+595981777888',
      reservation_date: targetDate,
      reservation_time: '20:00',
      adults_count: 2,
      table_ids: ['mesa-inexistente']
    }, authHeaders);
    assert.equal(invalidTableRes.status, 400);

    // 8. Horário válido após o cleaning_buffer_min (21:45) por outro cliente -> 201
    const email2 = `pos-buffer-${Date.now()}@example.com`;
    const regRes2 = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Cliente',
      last_name: 'Buffer',
      email: email2,
      password: 'Password123',
      lgpd_accepted: true
    });
    assert.equal(regRes2.status, 201, regRes2.rawBody);
    const afterBuffer = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Pós Buffer',
      customer_phone: '+595981999000',
      reservation_date: targetDate,
      reservation_time: '21:45',
      expected_duration_min: 60,
      adults_count: 2,
      table_ids: [tableId]
    }, { Authorization: `Bearer ${regRes2.json.token}` });
    assert.equal(afterBuffer.status, 201, `Reserva após buffer falhou: ${afterBuffer.rawBody}`);
    db.prepare('DELETE FROM users WHERE lower(email)=?').run(email2.toLowerCase());

    // 9. Após cancelar a reserva das 20:00, o horário volta a ficar disponível -> 201
    db.prepare("UPDATE reservations SET status='cancelled' WHERE id=?").run(firstResId);
    const rebook = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Reagendado',
      customer_phone: '+595981222333',
      reservation_date: targetDate,
      reservation_time: '20:00',
      expected_duration_min: 90,
      adults_count: 2,
      table_ids: [tableId]
    }, authHeaders);
    assert.equal(rebook.status, 201, `Reagendamento após cancelamento falhou: ${rebook.rawBody}`);

    // Confirma que a reserva original das 20:00 ainda continua cancelada e não houve sobrescrita indevida
    const activeAt2000 = db.prepare(`
      SELECT COUNT(*) AS cnt FROM reservations
      WHERE restaurant_id=? AND reservation_date=? AND reservation_time='20:00'
        AND status IN ('pending','confirmed','on_the_way','checked_in')
    `).get(restId, targetDate);
    assert.equal(Number(activeAt2000.cnt), 1);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
    db.prepare('DELETE FROM users WHERE email=?').run(custEmail);
    db.close();
  }
});

test('segurança de reservas: past_date_reservation (data passada, horário passado hoje e formato inválido)', async () => {
  await callApi('GET', '/api/public/restaurants');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000984';
  const slug = 'teste-past-date-security';
  const areaId = '00000000-0000-4000-8000-000000000985';
  const tableId = '00000000-0000-4000-8000-000000000986';
  const qrToken = 'mesa-pd-sec-001';
  const custEmail = 'cliente.pastdate@example.com';

  db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
  db.prepare('DELETE FROM users WHERE email=?').run(custEmail);

  try {
    db.prepare(`
      INSERT INTO restaurants (id, slug, name, status, timezone, currency_code)
      VALUES (?, ?, ?, 'published', 'America/Asuncion', 'PYG')
    `).run(restId, slug, 'Restaurante Teste Past Date');
    db.prepare(`
      INSERT INTO dining_areas (id, restaurant_id, name, kind)
      VALUES (?, ?, 'Salão', 'indoor')
    `).run(areaId, restId);
    db.prepare(`
      INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, qr_code_token, current_status, active)
      VALUES (?, ?, ?, 'Mesa 01', 1, 4, ?, 'available', 1)
    `).run(tableId, restId, areaId, qrToken);

    const regRes = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Cliente',
      last_name: 'Datas',
      email: custEmail,
      phone: '+595981000999',
      password: 'Password123',
      lgpd_accepted: true
    });
    assert.equal(regRes.status, 201, `Registro falhou: ${regRes.rawBody}`);
    const authHeaders = { Authorization: `Bearer ${regRes.json.token}` };

    // 1. Data muito antiga (sonda do user-booking) -> 400 PAST_RESERVATION_DATE
    const oldDate = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Datas',
      customer_phone: '+595981000999',
      reservation_date: '2020-01-01',
      reservation_time: '03:00',
      adults_count: 2
    }, authHeaders);
    assert.equal(oldDate.status, 400);
    assert.equal(oldDate.json.code, 'PAST_RESERVATION_DATE');

    // 2. Data de ontem -> 400 PAST_RESERVATION_DATE
    const yesterday = futureDateStr(-1);
    const yesterdayRes = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Datas',
      customer_phone: '+595981000999',
      reservation_date: yesterday,
      reservation_time: '20:00',
      adults_count: 2
    }, authHeaders);
    assert.equal(yesterdayRes.status, 400);
    assert.equal(yesterdayRes.json.code, 'PAST_RESERVATION_DATE');

    // 3. Data inexistente no calendário (2026-02-31) e hora inválida (25:99) -> 400 INVALID_RESERVATION_DATETIME
    const invalidCalendarDate = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Datas',
      customer_phone: '+595981000999',
      reservation_date: '2026-02-31',
      reservation_time: '20:00',
      adults_count: 2
    }, authHeaders);
    assert.equal(invalidCalendarDate.status, 400);
    assert.equal(invalidCalendarDate.json.code, 'INVALID_RESERVATION_DATETIME');

    const invalidTime = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Datas',
      customer_phone: '+595981000999',
      reservation_date: futureDateStr(2),
      reservation_time: '25:99',
      adults_count: 2
    }, authHeaders);
    assert.equal(invalidTime.status, 400);
    assert.equal(invalidTime.json.code, 'INVALID_RESERVATION_DATETIME');

    // 4. Horário passado no mesmo dia (2 horas atrás) -> 400 PAST_RESERVATION_DATE
    const nowAsuncion = getLocalParts('America/Asuncion');
    if (nowAsuncion.hourNum >= 2) {
      const twoHoursAgo = getLocalParts('America/Asuncion', -2 * 3600000);
      const pastTodayRes = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
        customer_name: 'Cliente Datas',
        customer_phone: '+595981000999',
        reservation_date: nowAsuncion.dateKey,
        reservation_time: twoHoursAgo.timeStr,
        adults_count: 2
      }, authHeaders);
      assert.equal(pastTodayRes.status, 400);
      assert.equal(pastTodayRes.json.code, 'PAST_RESERVATION_DATE');
    } else {
      // Caso rode entre 00:00 e 01:59 em Assunção, testa com fuso UTC (onde hora local é >= 3)
      const nowUtc = getLocalParts('UTC');
      db.prepare("UPDATE restaurants SET timezone='UTC' WHERE id=?").run(restId);
      const twoHoursAgoUtc = getLocalParts('UTC', -2 * 3600000);
      const pastTodayRes = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
        customer_name: 'Cliente Datas',
        customer_phone: '+595981000999',
        reservation_date: nowUtc.dateKey,
        reservation_time: twoHoursAgoUtc.timeStr,
        adults_count: 2
      }, authHeaders);
      assert.equal(pastTodayRes.status, 400);
      assert.equal(pastTodayRes.json.code, 'PAST_RESERVATION_DATE');
      db.prepare("UPDATE restaurants SET timezone='America/Asuncion' WHERE id=?").run(restId);
    }

    // 5. Reserva para "agora" (dentro da tolerância de 15 min) -> 201
    const rightNowRes = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Agora',
      customer_phone: '+595981000999',
      reservation_date: nowAsuncion.dateKey,
      reservation_time: nowAsuncion.timeStr,
      adults_count: 2
    }, authHeaders);
    assert.equal(rightNowRes.status, 201, `Reserva imediata falhou: ${rightNowRes.rawBody}`);

    // 6. Reserva futura (+2 dias às 20:00) -> 201
    const futureRes = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Futuro',
      customer_phone: '+595981000999',
      reservation_date: futureDateStr(2),
      reservation_time: '20:00',
      adults_count: 2
    }, authHeaders);
    assert.equal(futureRes.status, 201, `Reserva futura falhou: ${futureRes.rawBody}`);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
    db.prepare('DELETE FROM users WHERE email=?').run(custEmail);
    db.close();
  }
});

test('segurança de reservas: over_capacity_reservation (bebês não consomem assento + múltiplas mesas + alocação automática)', async () => {
  await callApi('GET', '/api/public/restaurants');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000987';
  const slug = 'teste-over-capacity-security';
  const areaId = '00000000-0000-4000-8000-000000000988';
  const table1Id = '00000000-0000-4000-8000-000000000989';
  const table2Id = '00000000-0000-4000-8000-000000000990';
  const custEmail = 'cliente.capacidade@example.com';
  const targetDate = futureDateStr(2);

  db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
  db.prepare('DELETE FROM users WHERE email=?').run(custEmail);

  try {
    db.prepare(`
      INSERT INTO restaurants (id, slug, name, status, timezone, currency_code)
      VALUES (?, ?, ?, 'published', 'America/Asuncion', 'PYG')
    `).run(restId, slug, 'Restaurante Teste Capacidade');
    db.prepare(`
      INSERT INTO dining_areas (id, restaurant_id, name, kind)
      VALUES (?, ?, 'Salão', 'indoor')
    `).run(areaId, restId);
    db.prepare(`
      INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, qr_code_token, current_status, active)
      VALUES (?, ?, ?, 'Mesa 01', 1, 4, 'mesa-cap-001', 'available', 1)
    `).run(table1Id, restId, areaId);
    db.prepare(`
      INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, qr_code_token, current_status, active)
      VALUES (?, ?, ?, 'Mesa 02', 1, 4, 'mesa-cap-002', 'available', 1)
    `).run(table2Id, restId, areaId);

    const regRes = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Cliente',
      last_name: 'Capacidade',
      email: custEmail,
      phone: '+595981444555',
      password: 'Password123',
      lgpd_accepted: true
    });
    assert.equal(regRes.status, 201, regRes.rawBody);
    const authHeaders = { Authorization: `Bearer ${regRes.json.token}` };

    // 1. 50 adultos em mesa de 4 -> 400 OVER_CAPACITY
    const probe50 = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Capacidade',
      customer_phone: '+595981444555',
      reservation_date: targetDate,
      reservation_time: '20:00',
      adults_count: 50,
      table_ids: [table1Id]
    }, authHeaders);
    assert.equal(probe50.status, 400);
    assert.equal(probe50.json.code, 'OVER_CAPACITY');

    // 2. 3 adultos + 2 crianças = 5 assentos em mesa de 4 -> 400 OVER_CAPACITY
    const fiveSeated = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Capacidade',
      customer_phone: '+595981444555',
      reservation_date: targetDate,
      reservation_time: '20:00',
      adults_count: 3,
      children_count: 2,
      babies_count: 0,
      table_ids: [table1Id]
    }, authHeaders);
    assert.equal(fiveSeated.status, 400);
    assert.equal(fiveSeated.json.code, 'OVER_CAPACITY');

    // 3. Alocação automática para 10 adultos quando maior mesa é 4 -> 400 OVER_CAPACITY
    const autoOver = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente Capacidade',
      customer_phone: '+595981444555',
      reservation_date: targetDate,
      reservation_time: '20:00',
      adults_count: 10
    }, authHeaders);
    assert.equal(autoOver.status, 400);
    assert.equal(autoOver.json.code, 'OVER_CAPACITY');

    // 4. 4 adultos + 0 crianças + 2 bebês em mesa de 4 -> 201 (bebês NÃO ocupam lugar)
    const withBabies = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Família Bebês',
      customer_phone: '+595981444555',
      reservation_date: targetDate,
      reservation_time: '19:00',
      adults_count: 4,
      children_count: 0,
      babies_count: 2,
      table_ids: [table1Id]
    }, authHeaders);
    assert.equal(withBabies.status, 201, `Reserva com bebês falhou: ${withBabies.rawBody}`);

    // 5. 2 mesas combinadas (4 + 4 = 8) com 6 adultos + 1 criança = 7 assentos -> 201
    const combined = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Grupo Combinado',
      customer_phone: '+595981444555',
      reservation_date: futureDateStr(3),
      reservation_time: '20:00',
      adults_count: 6,
      children_count: 1,
      table_ids: [table1Id, table2Id]
    }, authHeaders);
    assert.equal(combined.status, 201, `Reserva combinada falhou: ${combined.rawBody}`);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
    db.prepare('DELETE FROM users WHERE email=?').run(custEmail);
    db.close();
  }
});

test('Garçom Exclusivo: disponibilidade por turno, bloqueio ao esgotar e cobrança no checkout sem sinal antecipado', async () => {
  await callApi('GET', '/api/public/restaurants');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000971';
  const slug = 'teste-garcom-exclusivo';
  const areaId = '00000000-0000-4000-8000-000000000972';
  const table1Id = '00000000-0000-4000-8000-000000000973';
  const table2Id = '00000000-0000-4000-8000-000000000974';
  const qr1 = 'mesa-dw-001';
  const qr2 = 'mesa-dw-002';
  const custEmail = 'cliente.garcom.exclusivo@example.com';
  const targetDate = futureDateStr(2);

  db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
  db.prepare('DELETE FROM users WHERE email=?').run(custEmail);

  try {
    db.prepare(`
      INSERT INTO restaurants (
        id, slug, name, status, timezone, currency_code,
        dedicated_waiter_enabled, dedicated_waiter_price, dedicated_waiter_max_concurrent
      ) VALUES (?, ?, ?, 'published', 'America/Asuncion', 'PYG', 1, 180000, 1)
    `).run(restId, slug, 'Restaurante Garçom Exclusivo');
    db.prepare(`INSERT INTO dining_areas (id, restaurant_id, name, kind) VALUES (?, ?, 'Salão', 'indoor')`).run(areaId, restId);
    db.prepare(`INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, qr_code_token, current_status, active) VALUES (?, ?, ?, 'Mesa 01', 1, 4, ?, 'available', 1)`).run(table1Id, restId, areaId, qr1);
    db.prepare(`INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, qr_code_token, current_status, active) VALUES (?, ?, ?, 'Mesa 02', 1, 4, ?, 'available', 1)`).run(table2Id, restId, areaId, qr2);
    db.prepare(`INSERT INTO waiters (id, restaurant_id, name, code, active) VALUES (?, ?, 'Lucas VIP', 'W1', 1)`).run('00000000-0000-4000-8000-000000000975', restId);
    db.prepare(`INSERT INTO waiters (id, restaurant_id, name, code, active) VALUES (?, ?, 'Sofia Salão', 'W2', 1)`).run('00000000-0000-4000-8000-000000000976', restId);

    const regRes = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Cliente',
      last_name: 'VIP',
      email: custEmail,
      phone: '+595981666777',
      password: 'Password123',
      lgpd_accepted: true
    });
    assert.equal(regRes.status, 201, regRes.rawBody);
    const authHeaders = { Authorization: `Bearer ${regRes.json.token}` };

    // 1. Disponibilidade inicial mostra 1 vaga por 180.000
    const avail1 = await callApi('GET', `/api/public/restaurants/${slug}/reservation-availability?date=${targetDate}&time=20:00&adults=2&duration_min=90`);
    assert.equal(avail1.status, 200);
    assert.equal(avail1.json.dedicated_waiter.available, true);
    assert.equal(avail1.json.dedicated_waiter.price, 180000);
    assert.equal(avail1.json.dedicated_waiter.remaining, 1);

    // 2. Primeira reserva com Garçom Exclusivo -> 201, SEM sinal de 30%
    const r1 = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Cliente VIP',
      customer_phone: '+595981666777',
      reservation_date: targetDate,
      reservation_time: '20:00',
      expected_duration_min: 90,
      adults_count: 2,
      table_ids: [table1Id],
      dedicated_waiter_requested: true
    }, authHeaders);
    assert.equal(r1.status, 201, r1.rawBody);
    assert.equal(r1.json.reservation.deposit_amount, 0, 'Garçom exclusivo não deve exigir sinal de 30%');
    assert.equal(r1.json.reservation.dedicated_waiter_requested, 1);
    assert.equal(r1.json.reservation.dedicated_waiter_price, 180000);

    // 3. Disponibilidade no mesmo horário agora mostra indisponível
    const avail2 = await callApi('GET', `/api/public/restaurants/${slug}/reservation-availability?date=${targetDate}&time=20:00&adults=2&duration_min=90`);
    assert.equal(avail2.status, 200);
    assert.equal(avail2.json.dedicated_waiter.available, false);
    assert.equal(avail2.json.dedicated_waiter.remaining, 0);

    // 4. Segunda reserva no mesmo horário tentando forçar Garçom Exclusivo -> 400
    const r2 = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Segundo VIP',
      customer_phone: '+595981888999',
      reservation_date: targetDate,
      reservation_time: '20:00',
      expected_duration_min: 90,
      adults_count: 2,
      table_ids: [table2Id],
      dedicated_waiter_requested: true
    }, authHeaders);
    assert.equal(r2.status, 400);
    assert.equal(r2.json.code, 'DEDICATED_WAITER_UNAVAILABLE');

    // 5. Checkout summary inclui "Serviço de Garçom Exclusivo" = 180.000
    db.prepare("UPDATE restaurant_tables SET current_status='occupied', current_reservation_id=? WHERE id=?").run(r1.json.reservation.id, table1Id);
    const sumRes = await callApi('GET', `/api/public/tables/${qr1}/checkout-summary`);
    assert.equal(sumRes.status, 200);
    const dwItem = (sumRes.json.items || []).find(it => it.product_name === 'Serviço de Garçom Exclusivo');
    assert.ok(dwItem, 'Serviço de Garçom Exclusivo deve aparecer na conta final');
    assert.equal(dwItem.total_price, 180000);
    assert.equal(sumRes.json.total_amount, 180000);
    assert.equal(sumRes.json.net_total_amount, 180000);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
    db.prepare('DELETE FROM users WHERE email=?').run(custEmail);
    db.close();
  }
});

test('segurança de reservas: unauthenticated_reservation_read e unauthenticated_on_the_way (401 anônimo, 403 terceiro, 200 titular e staff)', async () => {
  await callApi('GET', '/api/public/restaurants');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000961';
  const slug = 'teste-auth-reservation-security';
  const areaId = '00000000-0000-4000-8000-000000000962';
  const tableId = '00000000-0000-4000-8000-000000000963';
  const ownerEmail = 'titular.auth.res@example.com';
  const intruderEmail = 'intruso.auth.res@example.com';
  const staffEmail = 'staff.auth.res@example.com';
  const targetDate = futureDateStr(2);

  db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
  for (const em of [ownerEmail, intruderEmail, staffEmail]) {
    db.prepare('DELETE FROM users WHERE email=?').run(em);
  }

  try {
    db.prepare(`
      INSERT INTO restaurants (id, slug, name, status, timezone, currency_code)
      VALUES (?, ?, 'Restaurante Auth Segurança', 'published', 'America/Asuncion', 'PYG')
    `).run(restId, slug);
    db.prepare(`INSERT INTO dining_areas (id, restaurant_id, name, kind) VALUES (?, ?, 'Salão', 'indoor')`).run(areaId, restId);
    db.prepare(`INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, qr_code_token, current_status, active) VALUES (?, ?, ?, 'Mesa 01', 1, 4, 'mesa-auth-001', 'available', 1)`).run(tableId, restId, areaId);

    const regOwner = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Titular', last_name: 'Reserva', email: ownerEmail, phone: '+595981000101', password: 'Password123', lgpd_accepted: true
    });
    assert.equal(regOwner.status, 201, regOwner.rawBody);
    const ownerHeaders = { Authorization: `Bearer ${regOwner.json.token}` };

    const regIntruder = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Intruso', last_name: 'Terceiro', email: intruderEmail, phone: '+595981000102', password: 'Password123', lgpd_accepted: true
    });
    assert.equal(regIntruder.status, 201, regIntruder.rawBody);
    const intruderHeaders = { Authorization: `Bearer ${regIntruder.json.token}` };

    const regStaff = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Staff', last_name: 'Recepção', email: staffEmail, phone: '+595981000103', password: 'Password123', lgpd_accepted: true
    });
    assert.equal(regStaff.status, 201, regStaff.rawBody);
    const staffHeaders = { Authorization: `Bearer ${regStaff.json.token}` };
    const staffUser = db.prepare('SELECT id FROM users WHERE email=?').get(staffEmail);
    db.prepare("INSERT INTO restaurant_user_roles (id, user_id, restaurant_id, role, active) VALUES ('00000000-0000-4000-8000-000000000964', ?, ?, 'manager', 1)").run(staffUser.id, restId);

    const createRes = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Titular Reserva',
      customer_phone: '+595981000101',
      reservation_date: targetDate,
      reservation_time: '20:00',
      adults_count: 2,
      table_ids: [tableId]
    }, ownerHeaders);
    assert.equal(createRes.status, 201, createRes.rawBody);
    const resId = createRes.json.reservation.id;

    // 1. Anônimo GET /reservations/:id -> 401
    const anonGet = await callApi('GET', `/api/public/reservations/${resId}`);
    assert.equal(anonGet.status, 401);
    assert.equal(anonGet.json.code, 'LOGIN_REQUIRED');

    // 2. Anônimo POST /reservations/:id/on-the-way -> 401
    const anonOtw = await callApi('POST', `/api/public/reservations/${resId}/on-the-way`);
    assert.equal(anonOtw.status, 401);
    assert.equal(anonOtw.json.code, 'LOGIN_REQUIRED');

    // 3. Terceiro autenticado GET -> 403
    const intruderGet = await callApi('GET', `/api/public/reservations/${resId}`, null, intruderHeaders);
    assert.equal(intruderGet.status, 403);
    assert.equal(intruderGet.json.code, 'FORBIDDEN');

    // 4. Terceiro autenticado POST on-the-way -> 403
    const intruderOtw = await callApi('POST', `/api/public/reservations/${resId}/on-the-way`, null, intruderHeaders);
    assert.equal(intruderOtw.status, 403);
    assert.equal(intruderOtw.json.code, 'FORBIDDEN');

    // 5. Titular GET -> 200
    const ownerGet = await callApi('GET', `/api/public/reservations/${resId}`, null, ownerHeaders);
    assert.equal(ownerGet.status, 200);
    assert.equal(ownerGet.json.reservation.id, resId);

    // 6. Staff do restaurante GET -> 200
    const staffGet = await callApi('GET', `/api/public/reservations/${resId}`, null, staffHeaders);
    assert.equal(staffGet.status, 200);
    assert.equal(staffGet.json.reservation.id, resId);

    // 7. Titular POST on-the-way -> 200
    const ownerOtw = await callApi('POST', `/api/public/reservations/${resId}/on-the-way`, null, ownerHeaders);
    assert.equal(ownerOtw.status, 200);
    assert.equal(ownerOtw.json.status, 'on_the_way');
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
    for (const em of [ownerEmail, intruderEmail, staffEmail]) {
      db.prepare('DELETE FROM users WHERE email=?').run(em);
    }
    db.close();
  }
});
