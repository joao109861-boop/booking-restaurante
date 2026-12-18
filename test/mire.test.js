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

test('MIRE Fase 1: catálogo, auto-inferência, veto por ruído/DJ, anti-gaming e busca por experiência', async () => {
  const health = await callRoute('GET', '/api/health');
  assert.equal(health.statusCode, 200);

  const catalogRes = await callRoute('GET', '/api/mire/catalog');
  assert.equal(catalogRes.statusCode, 200);
  assert.equal(catalogRes.json.experience_types.length, 9);
  assert.ok(catalogRes.json.experience_types.some(e => e.slug === 'romantico'));
  assert.ok(catalogRes.json.attributes.some(a => a.attribute_key === 'noise_level'));

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000991';
  const slug = 'teste-mire-romantico-bistro';
  const areaId = '00000000-0000-4000-8000-000000000992';
  const tableId = '00000000-0000-4000-8000-000000000993';
  const catId = '00000000-0000-4000-8000-000000000994';
  const prodId = '00000000-0000-4000-8000-000000000995';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);

  try {
    db.prepare(`
      INSERT INTO restaurants (id, name, slug, city, neighborhood, price_range, status, location_confirmed)
      VALUES (?, 'Bistrô Teste MIRE', ?, 'Assunção', 'Villa Morra', 4, 'published', 1)
    `).run(restId, slug);

    db.prepare(`
      INSERT INTO dining_areas (id, restaurant_id, name, kind, climate_controlled, heated, active)
      VALUES (?, ?, 'Terraço Panorâmico', 'terrace', 1, 0, 1)
    `).run(areaId, restId);

    db.prepare(`
      INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, active, qr_code_token)
      VALUES (?, ?, ?, 'M01', 2, 2, 1, 'mesa-mire-01')
    `).run(tableId, restId, areaId);

    db.prepare(`
      INSERT INTO product_categories (id, restaurant_id, name, sort_order, active)
      VALUES (?, ?, 'Vinhos & Espumantes', 1, 1)
    `).run(catId, restId);

    db.prepare(`
      INSERT INTO products (id, restaurant_id, category_id, name, description, price, active)
      VALUES (?, ?, ?, 'Vinho Malbec Reserva', 'Garrafa selecionada', 220000, 1)
    `).run(prodId, restId, catId);

    // 1. Auto-inferência detecta wine_list, outdoor_area e couple_tables
    const inferRes = await callRoute('POST', `/api/restaurants/${restId}/mire/infer`);
    assert.equal(inferRes.statusCode, 200);
    assert.equal(inferRes.json.ok, true);
    const inferredMap = new Map(inferRes.json.attributes.map(a => [a.attribute_key, a]));
    assert.equal(inferredMap.get('wine_list')?.value_text, 'true');
    assert.equal(inferredMap.get('outdoor_area')?.value_text, 'terraco');
    assert.equal(inferredMap.get('couple_tables')?.value_text, 'true');

    // 2. Configura perfil romântico completo -> score alto (>= 75), confiança <= 0.55 (sem reviews verificadas)
    const putRomantic = await callRoute('PUT', `/api/restaurants/${restId}/mire`, {
      attributes: {
        lighting: 'luz_de_velas',
        privacy_level: 'alta',
        noise_level: 'baixo',
        decor: 'sofisticada',
        candlelight: true,
        music_type: 'instrumental'
      }
    });
    assert.equal(putRomantic.statusCode, 200);
    const romHigh = putRomantic.json.scores.find(s => s.slug === 'romantico');
    assert.ok(romHigh, 'Score romantico deve existir');
    assert.ok(romHigh.score >= 75, `Esperado score >= 75, obtido ${romHigh.score}`);
    assert.ok(romHigh.confidence <= 0.55, `Anti-gaming deve limitar confiança a <= 0.55, obtido ${romHigh.confidence}`);
    assert.equal(romHigh.vetoes.length, 0);

    // 3. Busca pública com ?experience=romantico retorna restaurante ranqueado com why_matched
    const searchRes = await callRoute('GET', '/api/public/restaurants?experience=romantico&min_experience_score=70');
    assert.equal(searchRes.statusCode, 200);
    const found = searchRes.json.restaurants.find(r => r.slug === slug);
    assert.ok(found, 'Restaurante deve aparecer na busca ?experience=romantico');
    assert.ok(found.experience_match);
    assert.equal(found.experience_match.slug, 'romantico');
    assert.ok(found.experience_match.why_matched.length > 0);
    assert.ok(Array.isArray(searchRes.json.filters.experiences));

    // Detalhe público expõe experience_profile
    const detailRes = await callRoute('GET', `/api/public/restaurants/${slug}`);
    assert.equal(detailRes.statusCode, 200);
    assert.ok(Array.isArray(detailRes.json.experience_profile));
    assert.ok(detailRes.json.experience_profile.some(e => e.slug === 'romantico'));

    // 4. Veto/Cap: mesmo mantendo velas e privacidade, ruído elevado + DJ limita romantico a <= 45
    const putVeto = await callRoute('PUT', `/api/restaurants/${restId}/mire`, {
      attributes: {
        noise_level: 'elevado',
        music_type: 'dj'
      }
    });
    assert.equal(putVeto.statusCode, 200);
    const romVetoed = putVeto.json.scores.find(s => s.slug === 'romantico');
    assert.ok(romVetoed.score <= 45, `Veto deveria limitar romantico a <= 45, obtido ${romVetoed.score}`);
    assert.ok(romVetoed.vetoes.length >= 1, 'Deveria registrar motivo de veto');

    // Após veto, não passa no filtro ?experience=romantico (threshold padrão 50)
    const searchAfterVeto = await callRoute('GET', '/api/public/restaurants?experience=romantico');
    assert.equal(searchAfterVeto.statusCode, 200);
    assert.equal(
      searchAfterVeto.json.restaurants.some(r => r.slug === slug),
      false,
      'Restaurante vetado não deve passar em ?experience=romantico'
    );
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
    db.close();
  }
});
