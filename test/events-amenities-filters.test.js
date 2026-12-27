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

test('Bloco 2: cadastro e filtros de eventos, comodidades reais (kids/pets) e garçom exclusivo', async () => {
  await callApi('GET', '/api/public/restaurants');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000951';
  const slug = 'teste-eventos-comodidades-filtros';
  const waiterId = '00000000-0000-4000-8000-000000000952';

  db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);

  try {
    db.prepare(`
      INSERT INTO restaurants (
        id, slug, name, city, neighborhood, status, timezone, currency_code,
        dedicated_waiter_enabled, dedicated_waiter_price, dedicated_waiter_max_concurrent,
        accepts_corporate_events, accepts_birthday_events, accepts_group_events,
        has_private_event_space, events_max_capacity, events_fixed_menu_available, events_notes
      ) VALUES (
        ?, ?, 'Bistrô Eventos & Kids', 'Assunção', 'Centro', 'published', 'America/Asuncion', 'PYG',
        1, 200000, 1,
        1, 1, 1, 1, 50, 1, 'Projetor 4K e menu fechado.'
      )
    `).run(restId, slug);

    db.prepare(`
      INSERT INTO waiters (id, restaurant_id, name, code, active) VALUES (?, ?, 'Garçom Evento', 'GE1', 1)
    `).run(waiterId, restId);

    // Somente Área Kids, Valet e Estacionamento ativos — Área Pets DESATIVADA
    db.prepare(`INSERT INTO restaurant_amenities (id, restaurant_id, amenity_key, name, icon_key, description, is_free, active) VALUES ('00000000-0000-4000-8000-000000000953', ?, 'kids_area', 'Área Kids', 'kids_area', 'Espaço kids', 1, 1)`).run(restId);
    db.prepare(`INSERT INTO restaurant_amenities (id, restaurant_id, amenity_key, name, icon_key, description, is_free, active) VALUES ('00000000-0000-4000-8000-000000000954', ?, 'pet_friendly', 'Área Pets', 'pet_friendly', 'Pets', 1, 0)`).run(restId);
    db.prepare(`INSERT INTO restaurant_amenities (id, restaurant_id, amenity_key, name, icon_key, description, is_free, active) VALUES ('00000000-0000-4000-8000-000000000955', ?, 'valet_parking', 'Valet', 'valet_parking', 'Valet', 1, 1)`).run(restId);
    db.prepare(`INSERT INTO restaurant_amenities (id, restaurant_id, amenity_key, name, icon_key, description, is_free, active) VALUES ('00000000-0000-4000-8000-000000000956', ?, 'parking_lot', 'Estacionamento', 'parking_lot', 'Estac', 1, 1)`).run(restId);

    // 1. Filtro combinado que DEVE incluir o restaurante
    const matchRes = await callApi(
      'GET',
      '/api/public/restaurants?event_type=corporate&min_event_capacity=40&kids_area=1&dedicated_waiter=1'
    );
    assert.equal(matchRes.status, 200);
    const found = (matchRes.json.restaurants || []).find(r => r.id === restId);
    assert.ok(found, 'Restaurante deveria aparecer no filtro combinado');
    assert.equal(found.accepts_corporate_events, 1);
    assert.equal(found.events_max_capacity, 50);
    assert.equal(found.dedicated_waiter_available, true);
    assert.equal(found.amenity_keys.includes('kids_area'), true);
    assert.equal(found.amenity_keys.includes('pet_friendly'), false);

    // 2. Filtro pet_friendly=1 DEVE excluir o restaurante
    const petRes = await callApi('GET', '/api/public/restaurants?pet_friendly=1');
    assert.equal(petRes.status, 200);
    assert.equal((petRes.json.restaurants || []).some(r => r.id === restId), false);

    // 3. Filtro min_event_capacity=60 DEVE excluir o restaurante (capacidade 50)
    const capRes = await callApi('GET', '/api/public/restaurants?min_event_capacity=60');
    assert.equal(capRes.status, 200);
    assert.equal((capRes.json.restaurants || []).some(r => r.id === restId), false);

    // 4. Detalhe público expõe eventos, garçom exclusivo e apenas comodidades ativas
    const detailRes = await callApi('GET', `/api/public/restaurants/${slug}`);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.json.accepts_corporate_events, 1);
    assert.equal(detailRes.json.events_max_capacity, 50);
    assert.equal(detailRes.json.events_fixed_menu_available, 1);
    assert.equal(detailRes.json.events_notes, 'Projetor 4K e menu fechado.');
    assert.equal(detailRes.json.dedicated_waiter.available, true);
    assert.equal(detailRes.json.dedicated_waiter.price, 200000);
    const activeAmenityKeys = (detailRes.json.amenities || []).map(a => a.amenity_key);
    assert.equal(activeAmenityKeys.includes('kids_area'), true);
    assert.equal(activeAmenityKeys.includes('pet_friendly'), false);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);
    db.close();
  }
});
