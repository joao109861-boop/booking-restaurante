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

async function callRoute(method, url, bodyObj = null, headers = {}) {
  const req = createMockReq(method, url, bodyObj, headers);
  const res = createMockRes();
  await handleRequest(req, res);
  return res.result;
}

function futureDateStr(daysAhead = 3) {
  const dt = new Date(Date.now() + daysAhead * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Asuncion', year: 'numeric', month: '2-digit', day: '2-digit' }).format(dt);
}

test('Solicitação Especial / Corporativa / Encaixe: exige login, salva localização no mapa, aparece na Recepção e em Minhas Reservas', async () => {
  await callRoute('GET', '/api/health');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000998';
  const slug = 'teste-concierge-encaixe-q9';
  const custEmail = 'cliente.solicitacao.especial@example.com';
  const targetDate = futureDateStr(3);

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare('DELETE FROM users WHERE email=?').run(custEmail);

  try {
    db.prepare(`
      INSERT INTO restaurants (id, name, slug, city, neighborhood, price_range, status, location_confirmed, timezone)
      VALUES (?, 'Bistrô Encaixe Teste', ?, 'Assunção', 'Centro', 3, 'published', 1, 'America/Asuncion')
    `).run(restId, slug);

    // 1. Sem login -> 401 LOGIN_REQUIRED
    const anonRes = await callRoute('POST', `/api/public/restaurants/${slug}/availability-inquiries`, {
      reservation_date: targetDate,
      reservation_time: '20:30',
      party_size: 25
    });
    assert.equal(anonRes.statusCode, 401);
    assert.equal(anonRes.json.code, 'LOGIN_REQUIRED');

    // Registra cliente
    const regRes = await callRoute('POST', '/api/customer/auth/register', {
      first_name: 'Carlos',
      last_name: 'Pereira',
      email: custEmail,
      phone: '+595981223344',
      password: 'Password123',
      lgpd_accepted: true
    });
    assert.equal(regRes.statusCode, 201, regRes.rawBody);
    const authHeaders = { Authorization: `Bearer ${regRes.json.token}` };

    // 2. Data passada -> 400 PAST_RESERVATION_DATE
    const pastRes = await callRoute('POST', `/api/public/restaurants/${slug}/availability-inquiries`, {
      reservation_date: '2020-01-01',
      reservation_time: '20:00',
      party_size: 20,
      request_type: 'corporativa'
    }, authHeaders);
    assert.equal(pastRes.statusCode, 400);
    assert.equal(pastRes.json.code, 'PAST_RESERVATION_DATE');

    // 3. Solicitação corporativa autenticada com localização no mapa -> 201 com protocolo
    const createRes = await callRoute('POST', `/api/public/restaurants/${slug}/availability-inquiries`, {
      request_type: 'corporativa',
      reservation_date: targetDate,
      reservation_time: '20:30',
      adults_count: 24,
      children_count: 2,
      babies_count: 1,
      party_size: 27,
      company_or_occasion: 'Jantar ACME Corp',
      preferred_contact: 'whatsapp',
      desired_area_name: 'Salão Principal',
      desired_table_codes: 'Mesa 01, Mesa 02',
      desired_map_x: 42.5,
      desired_map_y: 68.3,
      notes: 'Precisamos de projetor e menu fechado.'
    }, authHeaders);

    assert.equal(createRes.statusCode, 201, createRes.rawBody);
    assert.equal(createRes.json.ok, true);
    const inquiry = createRes.json.inquiry;
    const inquiryId = inquiry.id;
    assert.equal(inquiry.status, 'pending');
    assert.equal(inquiry.request_type, 'corporativa');
    assert.ok(String(inquiry.protocol_code || '').startsWith('SOL-'));
    assert.equal(inquiry.company_or_occasion, 'Jantar ACME Corp');
    assert.equal(inquiry.desired_area_name, 'Salão Principal');
    assert.equal(inquiry.desired_table_codes, 'Mesa 01, Mesa 02');
    assert.equal(inquiry.desired_map_x, 42.5);
    assert.equal(inquiry.desired_map_y, 68.3);

    // 4. Painel da Recepção exibe o card completo
    const dashRes = await callRoute('GET', `/api/restaurants/${restId}/operational/dashboard`);
    assert.equal(dashRes.statusCode, 200);
    const alert = (dashRes.json.alerts || []).find(a => a.type === 'concierge_inquiry' && a.inquiry_id === inquiryId);
    assert.ok(alert, 'Alerta concierge_inquiry deve aparecer no painel da recepção');
    assert.equal(alert.request_type, 'corporativa');
    assert.equal(alert.company_or_occasion, 'Jantar ACME Corp');
    assert.equal(alert.preferred_contact, 'whatsapp');
    assert.equal(alert.desired_map_x, 42.5);

    // 5. Marcar como Em atendimento ('in_progress') mantém visível na Recepção
    const progressRes = await callRoute(
      'POST',
      `/api/restaurants/${restId}/availability-inquiries/${inquiryId}/respond`,
      { action: 'in_progress' }
    );
    assert.equal(progressRes.statusCode, 200, progressRes.rawBody);
    assert.equal(progressRes.json.inquiry.status, 'in_progress');

    const dashAfterProgress = await callRoute('GET', `/api/restaurants/${restId}/operational/dashboard`);
    const alertInProg = (dashAfterProgress.json.alerts || []).find(a => a.type === 'concierge_inquiry' && a.inquiry_id === inquiryId);
    assert.ok(alertInProg, 'Solicitação em atendimento deve continuar visível na Recepção');
    assert.equal(alertInProg.status, 'in_progress');

    // 6. Sugerir horário alternativo
    const respondRes = await callRoute(
      'POST',
      `/api/restaurants/${restId}/availability-inquiries/${inquiryId}/respond`,
      {
        action: 'suggest',
        suggested_time: '21:15',
        response_message: 'Conseguimos encaixe às 21:15 no terraço.'
      }
    );
    assert.equal(respondRes.statusCode, 200);
    assert.equal(respondRes.json.inquiry.status, 'suggested_alternative');
    assert.equal(respondRes.json.inquiry.suggested_time, '21:15');

    // 7. Consulta pública por ID reflete status
    const pollRes = await callRoute('GET', `/api/public/availability-inquiries/${inquiryId}`);
    assert.equal(pollRes.statusCode, 200);
    assert.equal(pollRes.json.inquiry.status, 'suggested_alternative');
    assert.match(pollRes.json.inquiry.response_message, /21:15/);

    // 8. Área "Minhas Reservas" da conta do cliente retorna a solicitação em inquiries
    const myRes = await callRoute('GET', '/api/customer/reservations', null, authHeaders);
    assert.equal(myRes.statusCode, 200, myRes.rawBody);
    const mine = (myRes.json.inquiries || []).find(i => i.id === inquiryId);
    assert.ok(mine, 'Solicitação deve aparecer em GET /api/customer/reservations -> inquiries');
    assert.equal(mine.status, 'suggested_alternative');
    assert.equal(mine.protocol_code, inquiry.protocol_code);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
    db.prepare('DELETE FROM users WHERE email=?').run(custEmail);
    db.close();
  }
});
