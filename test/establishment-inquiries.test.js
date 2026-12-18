import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';

function createMockReq(method, url, bodyObj = null) {
  const payload = bodyObj !== null ? JSON.stringify(bodyObj) : '';
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: 'localhost:3000', 'content-type': 'application/json' };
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

async function callRoute(method, url, bodyObj = null) {
  const req = createMockReq(method, url, bodyObj);
  const res = createMockRes();
  await handleRequest(req, res);
  return res.result;
}

test('Consulta de encaixe Q9: cria consulta pública, alerta recepção no dashboard e retorna resposta ao Concierge', async () => {
  await callRoute('GET', '/api/health');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000998';
  const slug = 'teste-concierge-encaixe-q9';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);

  try {
    db.prepare(`
      INSERT INTO restaurants (id, name, slug, city, neighborhood, price_range, status, location_confirmed)
      VALUES (?, 'Bistrô Encaixe Teste', ?, 'Assunção', 'Centro', 3, 'published', 1)
    `).run(restId, slug);

    const createRes = await callRoute('POST', `/api/public/restaurants/${slug}/availability-inquiries`, {
      reservation_date: '2026-12-25',
      reservation_time: '20:30',
      party_size: 6,
      customer_name: 'Carlos Pereira',
      customer_phone: '+595981223344',
      notes: 'Mesa para aniversário'
    });

    assert.equal(createRes.statusCode, 201);
    assert.equal(createRes.json.ok, true);
    const inquiryId = createRes.json.inquiry.id;
    assert.equal(createRes.json.inquiry.status, 'pending');

    const dashRes = await callRoute('GET', `/api/restaurants/${restId}/operational/dashboard`);
    assert.equal(dashRes.statusCode, 200);
    const alert = (dashRes.json.alerts || []).find(a => a.type === 'concierge_inquiry' && a.inquiry_id === inquiryId);
    assert.ok(alert, 'Alerta concierge_inquiry deve aparecer no painel da recepção');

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

    const pollRes = await callRoute('GET', `/api/public/availability-inquiries/${inquiryId}`);
    assert.equal(pollRes.statusCode, 200);
    assert.equal(pollRes.json.inquiry.status, 'suggested_alternative');
    assert.equal(pollRes.json.inquiry.suggested_time, '21:15');
    assert.match(pollRes.json.inquiry.response_message, /21:15/);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
    db.close();
  }
});
