import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';

import {
  calculateDistanceKm,
  getBoundingBox,
  isValidCoordinatePair,
  roundCoordinate
} from '../lib/geolocation/distance.js';
import {
  expandShortGoogleMapsUrl,
  extractCoordinatesFromGoogleMapsUrl,
  isPrivateOrReservedIp,
  parseDirectCoordinates,
  parseLocationInput,
  validateExternalUrlForSsrf
} from '../lib/geolocation/location-parser.js';
import { GeoapifyProvider } from '../lib/geolocation/geoapify-provider.js';
import {
  checkRateLimit,
  forwardGeocodeWithCache,
  reverseGeocodeWithCache,
  validateAndPrepareLocation
} from '../lib/geolocation/service.js';
import {
  estimateTravelMinutes,
  formatDistanceKm,
  formatDurationDHM,
  getProximityColors
} from '../public/components/user-location-resolver.js';
import { handleRequest } from '../server.js';

function createMockReq(method, url, bodyObj = null, headers = {}) {
  const payload = bodyObj !== null ? JSON.stringify(bodyObj) : '';
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: 'localhost:3000', ...headers };
  stream.socket = { remoteAddress: '203.0.113.10' };
  return stream;
}

function createMockRes() {
  let statusCode = 200;
  let headers = {};
  let rawBody = '';
  return {
    headersSent: false,
    writeHead(code, hdrs = {}) {
      statusCode = code;
      headers = { ...headers, ...hdrs };
      this.headersSent = true;
    },
    end(chunk = '') {
      rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    },
    get result() {
      let json = null;
      try {
        json = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        json = null;
      }
      return { statusCode, headers, rawBody, json };
    }
  };
}

test('calculateDistanceKm calcula distâncias Haversine e valida coordenadas incluindo 0,0', () => {
  assert.equal(isValidCoordinatePair(0, 0), true);
  assert.equal(isValidCoordinatePair(-90, 180), true);
  assert.equal(isValidCoordinatePair(90.0001, 0), false);
  assert.equal(isValidCoordinatePair(0, -180.0001), false);
  assert.equal(isValidCoordinatePair('', ''), false);
  assert.equal(isValidCoordinatePair(null, null), false);
  assert.equal(isValidCoordinatePair(NaN, 10), false);
  assert.equal(isValidCoordinatePair(Infinity, 10), false);

  assert.equal(calculateDistanceKm(0, 0, 0, 0), 0);
  assert.equal(calculateDistanceKm(null, 0, -25.29, -57.57), null);

  // Assunção -> São Paulo (~1.115 km em linha reta)
  const pyToBr = calculateDistanceKm(-25.2637, -57.5759, -23.5505, -46.6333);
  assert.ok(pyToBr > 1050 && pyToBr < 1200, `Distância inesperada PY->BR: ${pyToBr}`);

  // Nova York -> Tóquio (~10.850 km)
  const usToJp = calculateDistanceKm(40.7128, -74.006, 35.6762, 139.6503);
  assert.ok(usToJp > 10500 && usToJp < 11200, `Distância inesperada US->JP: ${usToJp}`);

  const bbox = getBoundingBox(-25.2908, -57.5791, 5);
  assert.ok(bbox.minLat < -25.2908 && bbox.maxLat > -25.2908);
  assert.ok(bbox.minLng < -57.5791 && bbox.maxLng > -57.5791);
});

test('parser interpreta coordenadas diretas e URLs compatíveis do Google Maps', async () => {
  const direct = parseDirectCoordinates('-25.290800, -57.579100');
  assert.equal(direct.ok, true);
  assert.equal(direct.lat, -25.2908);
  assert.equal(direct.lng, -57.5791);
  assert.equal(direct.source, 'COORDINATES_INPUT');
  assert.equal(direct.isApproximate, false);

  const zeroDirect = parseDirectCoordinates('0, 0');
  assert.equal(zeroDirect.ok, true);
  assert.equal(zeroDirect.lat, 0);
  assert.equal(zeroDirect.lng, 0);

  const queryUrl = extractCoordinatesFromGoogleMapsUrl(
    'https://www.google.com/maps/search/?api=1&query=-25.290800,-57.579100'
  );
  assert.equal(queryUrl.ok, true);
  assert.equal(queryUrl.lat, -25.2908);
  assert.equal(queryUrl.lng, -57.5791);
  assert.equal(queryUrl.isApproximate, false);

  const placeUrl = extractCoordinatesFromGoogleMapsUrl(
    'https://www.google.com/maps/place/Test/@-23.5500,-46.6300,15z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d-23.550520!4d-46.633309'
  );
  assert.equal(placeUrl.ok, true);
  assert.equal(placeUrl.lat, -23.55052);
  assert.equal(placeUrl.lng, -46.633309);
  assert.equal(placeUrl.isApproximate, false);

  const viewportOnly = extractCoordinatesFromGoogleMapsUrl(
    'https://www.google.com/maps/@-34.603722,-58.381592,17z'
  );
  assert.equal(viewportOnly.ok, true);
  assert.equal(viewportOnly.isApproximate, true);
  assert.ok(viewportOnly.warning);

  const invalid = await parseLocationInput('texto qualquer sem coordenadas');
  assert.equal(invalid.ok, false);

  const invalidCoords = await parseLocationInput('95.123, -200.5');
  assert.equal(invalidCoords.ok, false);
});

test('expansão de links curtos e proteção SSRF bloqueiam hosts internos e redirecionamentos maliciosos', async () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.1.2.3'), true);
  assert.equal(isPrivateOrReservedIp('172.16.0.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.50'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  await assert.rejects(
    () => validateExternalUrlForSsrf('http://maps.app.goo.gl/abc', async () => [{ address: '142.250.0.1' }]),
    /HTTPS/i
  );
  await assert.rejects(
    () => validateExternalUrlForSsrf('https://127.0.0.1/maps', async () => [{ address: '127.0.0.1' }]),
    /locais ou IPs/i
  );
  await assert.rejects(
    () => validateExternalUrlForSsrf('https://evil.example.com/maps', async () => [{ address: '93.184.216.34' }]),
    /não autorizado/i
  );
  await assert.rejects(
    () => validateExternalUrlForSsrf('https://maps.app.goo.gl/test', async () => [{ address: '169.254.169.254' }]),
    /bloqueado/i
  );

  // Redirecionamento seguro de link curto até URL com coordenadas
  const expanded = await expandShortGoogleMapsUrl('https://maps.app.goo.gl/demo123', {
    dnsLookupFn: async () => [{ address: '142.250.79.14' }],
    fetchFn: async () => ({
      status: 302,
      headers: {
        get: (h) =>
          h.toLowerCase() === 'location'
            ? 'https://www.google.com/maps/search/?api=1&query=-25.290800,-57.579100'
            : null
      }
    })
  });
  assert.equal(expanded.extracted.lat, -25.2908);
  assert.equal(expanded.extracted.lng, -57.5791);

  // Redirecionamento malicioso para metadata AWS/GCP é bloqueado
  await assert.rejects(
    () =>
      expandShortGoogleMapsUrl('https://maps.app.goo.gl/ssrf', {
        dnsLookupFn: async (host) =>
          host === 'maps.app.goo.gl' ? [{ address: '142.250.79.14' }] : [{ address: '169.254.169.254' }],
        fetchFn: async () => ({
          status: 302,
          headers: { get: () => 'https://169.254.169.254/latest/meta-data/' }
        })
      }),
    /locais ou IPs|não autorizado|bloqueado/i
  );
});

test('GeoapifyProvider suporta localidades internacionais e trata falhas sem vazar apiKey', async () => {
  const secretKey = 'super-secret-geoapify-key-123';
  const localities = [
    { name: 'Assunção', result: { country_code: 'py', country: 'Paraguay', state: 'Asunción', city: 'Asunción', suburb: 'Villa Morra', street: 'Avenida Mariscal López', housenumber: '1234', postcode: '001410', formatted: 'Av. Mcal. López 1234, Asunción', rank: { confidence: 0.95 }, result_type: 'building' } },
    { name: 'São Paulo', result: { country_code: 'br', country: 'Brasil', state: 'São Paulo', city: 'São Paulo', suburb: 'Bela Vista', street: 'Avenida Paulista', housenumber: '1578', postcode: '01310-200', formatted: 'Av. Paulista 1578, São Paulo - SP', rank: { confidence: 0.99 }, result_type: 'building' } },
    { name: 'Buenos Aires', result: { country_code: 'ar', country: 'Argentina', state: 'Ciudad Autónoma de Buenos Aires', city: 'Buenos Aires', suburb: 'Palermo', street: 'Avenida Santa Fe', postcode: 'C1425', formatted: 'Av. Santa Fe, Palermo, CABA' } },
    { name: 'Nova York', result: { country_code: 'us', country: 'United States', state: 'New York', city: 'New York', district: 'Manhattan', street: '5th Avenue', housenumber: '350', postcode: '10118', formatted: '350 5th Ave, New York, NY 10118' } },
    { name: 'Madri', result: { country_code: 'es', country: 'España', state: 'Comunidad de Madrid', city: 'Madrid', district: 'Centro', street: 'Gran Vía', housenumber: '28', postcode: '28013', formatted: 'Gran Vía 28, 28013 Madrid' } },
    { name: 'Nova Délhi', result: { country_code: 'in', country: 'India', state: 'Delhi', city: 'New Delhi', district: 'New Delhi', suburb: 'Connaught Place', street: 'Janpath', postcode: '110001', formatted: 'Janpath, Connaught Place, New Delhi 110001' } },
    { name: 'Tóquio', result: { country_code: 'jp', country: '日本', state: '東京都', city: '渋谷区', suburb: '道玄坂', street: '道玄坂二丁目', postcode: '150-0043', formatted: '〒150-0043 東京都渋谷区道玄坂二丁目' } }
  ];

  for (const loc of localities) {
    const provider = new GeoapifyProvider({
      apiKey: secretKey,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ results: [loc.result] })
      })
    });
    const out = await provider.reverseGeocode({ lat: -25.29, lng: -57.57 });
    assert.equal(out.status, 'resolved', `Falha em ${loc.name}`);
    assert.equal(out.address.country_code, loc.result.country_code.toUpperCase());
    assert.equal(out.address.country, loc.result.country);
    assert.equal(out.address.street, loc.result.street);
  }

  // Sem resultados (endereço não identificado)
  const notFoundProvider = new GeoapifyProvider({
    apiKey: secretKey,
    fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ results: [] }) })
  });
  assert.equal((await notFoundProvider.reverseGeocode({ lat: 0, lng: 0 })).status, 'not_found');

  // Erros HTTP 401, 429, 500 e falha de rede
  for (const [httpCode, expectedStatus] of [
    [400, 'bad_request'],
    [401, 'auth_error'],
    [403, 'auth_error'],
    [429, 'quota_exceeded'],
    [500, 'unavailable']
  ]) {
    const errProvider = new GeoapifyProvider({
      apiKey: secretKey,
      fetchFn: async () => ({ ok: false, status: httpCode })
    });
    const res = await errProvider.reverseGeocode({ lat: -25.29, lng: -57.57 });
    assert.equal(res.status, expectedStatus);
    assert.equal(res.message.includes(secretKey), false);
  }

  const netErrProvider = new GeoapifyProvider({
    apiKey: secretKey,
    fetchFn: async () => {
      throw new Error(`request failed for apiKey=${secretKey}`);
    }
  });
  const netRes = await netErrProvider.reverseGeocode({ lat: -25.29, lng: -57.57 });
  assert.equal(netRes.status, 'unavailable');
  assert.equal(netRes.message.includes(secretKey), false);
});

test('validateAndPrepareLocation valida confirmação server-side e cache/rate-limit funciona', async () => {
  // Tentativa de manipulação sem coordenadas correspondentes
  assert.throws(
    () =>
      validateAndPrepareLocation({
        lat: -25.2908,
        lng: -57.5791,
        location_confirmed: true,
        confirmed_lat: -23.55,
        confirmed_lng: -46.63,
        status: 'published'
      }),
    /não corresponde/i
  );

  // Publicar novo restaurante sem confirmação falha
  assert.throws(
    () =>
      validateAndPrepareLocation({
        lat: -25.2908,
        lng: -57.5791,
        location_confirmed: false,
        status: 'published'
      }),
    /Confirme a localização/i
  );

  // Confirmação válida
  const prepared = validateAndPrepareLocation({
    lat: -25.2908,
    lng: -57.5791,
    location_confirmed: true,
    confirmed_lat: -25.2908,
    confirmed_lng: -57.5791,
    country_code: 'py',
    city: 'Asunción',
    street: 'Av. España',
    status: 'published'
  });
  assert.equal(prepared.location_confirmed, 1);
  assert.equal(prepared.country_code, 'PY');
  assert.ok(prepared.location_confirmed_at);

  // Alterar coordenadas de registro já confirmado invalida confirmação se não reconfirmado
  const moved = validateAndPrepareLocation(
    { lat: -25.3, lng: -57.6, status: 'draft' },
    prepared
  );
  assert.equal(moved.location_confirmed, 0);
  assert.equal(moved.location_confirmed_at, null);

  // Cache e rate-limit em SQLite em memória
  const memDb = new DatabaseSync(':memory:');
  memDb.exec(`
    CREATE TABLE geocoding_cache (cache_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
    CREATE TABLE geolocation_rate_limits (client_key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, request_count INTEGER NOT NULL);
  `);
  const dbWrap = {
    prepare(sql) {
      const stmt = memDb.prepare(sql);
      return {
        get: async (...args) => stmt.get(...args),
        all: async (...args) => stmt.all(...args),
        run: async (...args) => stmt.run(...args)
      };
    }
  };

  let calls = 0;
  const countedProvider = new GeoapifyProvider({
    apiKey: 'fake-key',
    fetchFn: async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ results: [{ country_code: 'py', country: 'Paraguay', city: 'Asunción' }] })
      };
    }
  });

  const first = await reverseGeocodeWithCache(dbWrap, countedProvider, {
    lat: -25.2908,
    lng: -57.5791,
    clientKey: 'test-ip'
  });
  const second = await reverseGeocodeWithCache(dbWrap, countedProvider, {
    lat: -25.2908,
    lng: -57.5791,
    clientKey: 'test-ip'
  });
  assert.equal(calls, 1);
  assert.equal(first.payload.cached, false);
  assert.equal(second.payload.cached, true);

  const rl = await checkRateLimit(dbWrap, 'burst-ip', { maxRequests: 1 });
  const rlBlocked = await checkRateLimit(dbWrap, 'burst-ip', { maxRequests: 1 });
  assert.equal(rl.allowed, true);
  assert.equal(rlBlocked.allowed, false);
});

test('integração HTTP preserva privacidade da chave de servidor, persiste geolocalização e filtra por raio', async () => {
  process.env.GEOAPIFY_SERVER_API_KEY = 'private-server-secret-test';
  process.env.GEOAPIFY_MAPS_API_KEY = 'public-maps-key-test';

  // 1) /api/config/maps nunca expõe GEOAPIFY_SERVER_API_KEY
  const cfgReq = createMockReq('GET', '/api/config/maps');
  const cfgRes = createMockRes();
  await handleRequest(cfgReq, cfgRes);
  assert.equal(cfgRes.result.statusCode, 200);
  assert.equal(cfgRes.result.json.apiKey, 'public-maps-key-test');
  assert.equal(cfgRes.result.rawBody.includes('private-server-secret-test'), false);

  // 2) /api/geolocation/parse-input valida entrada
  const parseReq = createMockReq('POST', '/api/geolocation/parse-input', {
    input: 'https://www.google.com/maps/search/?api=1&query=-25.290800,-57.579100'
  });
  const parseRes = createMockRes();
  await handleRequest(parseReq, parseRes);
  assert.equal(parseRes.result.statusCode, 200);
  assert.equal(parseRes.result.json.lat, roundCoordinate(-25.2908));
  assert.equal(parseRes.result.json.lng, roundCoordinate(-57.5791));

  // 3) Criar restaurante confirmado em Assunção e verificar filtro radius_km
  let createdId = null;
  try {
    const createReq = createMockReq('POST', '/api/restaurants', {
      restaurant: {
        name: 'Teste Geo Modulo',
        phone: '+595981112233',
        country_code: 'PY',
        country: 'Paraguay',
        administrative_area: 'Asunción',
        city: 'Asunción',
        neighborhood: 'Villa Morra',
        street: 'Av. Mariscal López',
        street_number: '500',
        lat: -25.2908,
        lng: -57.5791,
        location_source: 'MANUAL_MAP',
        location_provider: 'USER_INPUT',
        location_confirmed: true,
        confirmed_lat: -25.2908,
        confirmed_lng: -57.5791,
        status: 'published'
      },
      cuisines: [],
      hours: [],
      areas: [],
      tables: [],
      categories: [],
      products: [],
      images: [],
      locationMedia: [],
      ingredientCategories: [],
      ingredients: [],
      recipes: [],
      optionGroups: [],
      optionValues: []
    });
    const createRes = createMockRes();
    await handleRequest(createReq, createRes);
    assert.equal(createRes.result.statusCode, 201);
    createdId = createRes.result.json.restaurant.id;
    assert.equal(createRes.result.json.restaurant.location_confirmed, 1);
    assert.equal(createRes.result.json.restaurant.country_code, 'PY');

    // Busca com raio de 2 km ao redor de -25.2908, -57.5791 deve incluir o restaurante
    const nearReq = createMockReq('GET', '/api/public/restaurants?lat=-25.2908&lng=-57.5791&radius_km=2');
    const nearRes = createMockRes();
    await handleRequest(nearReq, nearRes);
    assert.equal(nearRes.result.statusCode, 200);
    assert.ok(nearRes.result.json.restaurants.some((r) => r.id === createdId));

    // Busca com raio de 1 km em Tóquio não deve incluir o restaurante
    const farReq = createMockReq('GET', '/api/public/restaurants?lat=35.6762&lng=139.6503&radius_km=1');
    const farRes = createMockRes();
    await handleRequest(farReq, farRes);
    assert.equal(farRes.result.statusCode, 200);
    assert.equal(farRes.result.json.restaurants.some((r) => r.id === createdId), false);
  } finally {
    if (createdId) {
      const delReq = createMockReq('DELETE', `/api/restaurants/${createdId}`);
      const delRes = createMockRes();
      await handleRequest(delReq, delRes);
    }
  }
});

test('GeoapifyProvider.forwardGeocode e forwardGeocodeWithCache resolvem cidades, tratam erros e cacheiam', async () => {
  const missingKey = new GeoapifyProvider({ apiKey: '' });
  const unavail = await missingKey.forwardGeocode({ city: 'São Paulo', countryCode: 'BR' });
  assert.equal(unavail.status, 'unavailable');
  assert.equal(unavail.lat, null);

  let fetchCalls = 0;
  const mockProvider = new GeoapifyProvider({
    apiKey: 'fake-key',
    fetchFn: async (url) => {
      fetchCalls += 1;
      const u = new URL(url);
      if (u.searchParams.get('text').includes('NotFoundCity')) {
        return { status: 200, ok: true, json: async () => ({ results: [] }) };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({
          results: [{
            lat: -23.55052,
            lon: -46.633308,
            country_code: 'br',
            country: 'Brazil',
            state: 'São Paulo',
            city: 'São Paulo',
            rank: { confidence: 0.95 },
            result_type: 'city'
          }]
        })
      };
    }
  });

  const memDb = new DatabaseSync(':memory:');
  memDb.exec(`
    CREATE TABLE geocoding_cache (cache_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
    CREATE TABLE geolocation_rate_limits (client_key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, request_count INTEGER NOT NULL);
  `);
  const db = {
    prepare(sql) {
      const stmt = memDb.prepare(sql);
      return {
        get: async (...args) => stmt.get(...args),
        all: async (...args) => stmt.all(...args),
        run: async (...args) => stmt.run(...args)
      };
    }
  };
  const first = await forwardGeocodeWithCache(db, mockProvider, {
    city: 'São Paulo',
    countryCode: 'BR',
    clientKey: 'fwd-test-1'
  });
  assert.equal(first.httpStatus, 200);
  assert.equal(first.payload.status, 'resolved');
  assert.equal(first.payload.lat, -23.55052);
  assert.equal(first.payload.lng, -46.633308);
  assert.equal(first.payload.cached, false);
  assert.equal(fetchCalls, 1);

  const second = await forwardGeocodeWithCache(db, mockProvider, {
    city: 'São Paulo',
    countryCode: 'BR',
    clientKey: 'fwd-test-1'
  });
  assert.equal(second.payload.cached, true);
  assert.equal(second.payload.lat, -23.55052);
  assert.equal(fetchCalls, 1);

  const notFound = await forwardGeocodeWithCache(db, mockProvider, {
    text: 'NotFoundCity',
    clientKey: 'fwd-test-1'
  });
  assert.equal(notFound.payload.status, 'not_found');

  const bad = await forwardGeocodeWithCache(db, mockProvider, { text: '', clientKey: 'fwd-test-1' });
  assert.equal(bad.httpStatus, 400);

  const quotaProvider = new GeoapifyProvider({
    apiKey: 'fake-key',
    fetchFn: async () => ({ status: 429, ok: false, json: async () => ({}) })
  });
  const quotaRes = await quotaProvider.forwardGeocode({ text: 'Assunção' });
  assert.equal(quotaRes.status, 'quota_exceeded');

  // Rota HTTP /api/geolocation/search valida entrada vazia com 400
  const searchReq = createMockReq('POST', '/api/geolocation/search', { text: '' });
  const searchRes = createMockRes();
  await handleRequest(searchReq, searchRes);
  assert.equal(searchRes.result.statusCode, 400);
});

test('Formatação Dia Hora Min, estimativa viária realista e degradê verde -> roxo', () => {
  assert.equal(formatDurationDHM(25), '25 min');
  assert.equal(formatDurationDHM(60), '1h');
  assert.equal(formatDurationDHM(135), '2h 15min');
  assert.equal(formatDurationDHM(1440), '1d');
  assert.equal(formatDurationDHM(1455), '1d 0h 15min');
  assert.equal(formatDurationDHM(1705), '1d 4h 25min');
  assert.equal(formatDurationDHM(2880), '2d');

  const d2 = estimateTravelMinutes(2);
  const d10 = estimateTravelMinutes(10);
  const d80 = estimateTravelMinutes(80);
  const d1350 = estimateTravelMinutes(1350);
  assert.ok(d2 >= 4 && d2 <= 10, `2 km inesperado: ${d2}`);
  assert.ok(d10 >= 20 && d10 <= 35, `10 km inesperado: ${d10}`);
  assert.ok(d80 >= 80 && d80 <= 130, `80 km inesperado: ${d80}`);
  assert.ok(d1350 >= 1200 && d1350 <= 1800, `1350 km inesperado: ${d1350}`);
  assert.equal(estimateTravelMinutes(null), null);

  assert.equal(formatDistanceKm(4.26), '4,3 km');
  assert.equal(formatDistanceKm(1350.4), '1.350 km');

  const near = getProximityColors(1);
  const mid = getProximityColors(50);
  const far = getProximityColors(1350);
  assert.ok(near.hue >= 145 && near.hue <= 165, `Cor próxima deve ser verde, hue=${near.hue}`);
  assert.ok(mid.hue > near.hue && mid.hue < far.hue, `Cor intermediária deve ficar entre verde e roxo, hue=${mid.hue}`);
  assert.equal(far.hue, 278, `Cor distante deve ser roxo, hue=${far.hue}`);
});
