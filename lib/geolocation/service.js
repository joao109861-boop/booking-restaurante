import { isValidCoordinatePair, parseNumericCoordinate, roundCoordinate } from './distance.js';
import { isValidCountryCode, normalizeCountryCode } from './countries.js';
import { emptyNormalizedAddress } from './provider.js';

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 dias
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minuto
const DEFAULT_RATE_LIMIT_MAX = 30;

export const VALID_LOCATION_SOURCES = new Set([
  'MANUAL_MAP',
  'COORDINATES_INPUT',
  'GOOGLE_MAPS_LINK'
]);

export const VALID_LOCATION_PROVIDERS = new Set([
  'GEOAPIFY',
  'USER_INPUT'
]);

function cleanText(value, maxLength = 255) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}

export function buildFormattedAddress(parts) {
  const streetLine = [parts.street, parts.street_number].filter(Boolean).join(', ');
  const fullLine = [
    streetLine,
    parts.address_complement,
    parts.neighborhood,
    parts.district,
    parts.city,
    parts.administrative_area,
    parts.postal_code,
    parts.country
  ].filter(Boolean);

  return fullLine.length ? fullLine.join(' - ') : null;
}

/**
 * Controle de taxa persistente (compatível com serverless Vercel + Turso/SQLite).
 */
export async function checkRateLimit(
  db,
  clientKey,
  { windowMs = DEFAULT_RATE_LIMIT_WINDOW_MS, maxRequests = DEFAULT_RATE_LIMIT_MAX, nowMs = Date.now() } = {}
) {
  if (!db) return { allowed: true, remaining: maxRequests };

  const key = String(clientKey || 'anonymous').slice(0, 128);
  const existing = await db
    .prepare('SELECT window_start, request_count FROM geolocation_rate_limits WHERE client_key = ?')
    .get(key);

  if (!existing || nowMs - Number(existing.window_start) >= windowMs) {
    await db
      .prepare(
        `INSERT INTO geolocation_rate_limits (client_key, window_start, request_count)
         VALUES (?, ?, 1)
         ON CONFLICT(client_key) DO UPDATE SET window_start = excluded.window_start, request_count = 1`
      )
      .run(key, nowMs);
    return { allowed: true, remaining: maxRequests - 1 };
  }

  const nextCount = Number(existing.request_count) + 1;
  if (nextCount > maxRequests) {
    return { allowed: false, remaining: 0 };
  }

  await db
    .prepare('UPDATE geolocation_rate_limits SET request_count = ? WHERE client_key = ?')
    .run(nextCount, key);

  return { allowed: true, remaining: Math.max(0, maxRequests - nextCount) };
}

/**
 * Executa geocodificação reversa com rate limit e cache persistente no banco de dados.
 */
export async function reverseGeocodeWithCache(
  db,
  provider,
  { lat, lng, lang = '', clientKey = 'anonymous', nowMs = Date.now() } = {}
) {
  const parsedLat = parseNumericCoordinate(lat);
  const parsedLng = parseNumericCoordinate(lng);

  if (parsedLat === null || parsedLng === null || !isValidCoordinatePair(parsedLat, parsedLng)) {
    return {
      httpStatus: 400,
      payload: {
        status: 'bad_request',
        provider: provider?.name || 'GEOAPIFY',
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Coordenadas geográficas inválidas.'
      }
    };
  }

  const rate = await checkRateLimit(db, `reverse:${clientKey}`, { nowMs });
  if (!rate.allowed) {
    return {
      httpStatus: 429,
      payload: {
        status: 'quota_exceeded',
        provider: provider?.name || 'GEOAPIFY',
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Muitas consultas em sequência. Aguarde um instante ou preencha o endereço manualmente.'
      }
    };
  }

  const cleanLang = typeof lang === 'string' && /^[a-z]{2}(?:-[A-Z]{2})?$/i.test(lang.trim())
    ? lang.trim()
    : '';

  const roundedLat = roundCoordinate(parsedLat, 5);
  const roundedLng = roundCoordinate(parsedLng, 5);
  const cacheKey = `${roundedLat}:${roundedLng}:${cleanLang || 'default'}`;

  if (db) {
    const cached = await db
      .prepare('SELECT payload_json, expires_at FROM geocoding_cache WHERE cache_key = ?')
      .get(cacheKey);

    if (cached && cached.expires_at && Date.parse(cached.expires_at) > nowMs) {
      try {
        const parsed = JSON.parse(cached.payload_json);
        return { httpStatus: 200, payload: { ...parsed, cached: true } };
      } catch {
        // Ignora cache corrompido e consulta novamente
      }
    }
  }

  const result = await provider.reverseGeocode({ lat: parsedLat, lng: parsedLng, lang: cleanLang });

  // Somente armazena em cache resultados válidos ou não encontrados (não cacheia falhas temporárias/auth/quota)
  if (db && (result.status === 'resolved' || result.status === 'not_found')) {
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + CACHE_TTL_MS).toISOString();
    await db
      .prepare(
        `INSERT INTO geocoding_cache (cache_key, payload_json, created_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           payload_json = excluded.payload_json,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`
      )
      .run(cacheKey, JSON.stringify(result), createdAt, expiresAt);
  }

  return { httpStatus: 200, payload: { ...result, cached: false } };
}

/**
 * Executa geocodificação direta (texto/cidade -> coordenadas) com rate limit e cache persistente.
 */
export async function forwardGeocodeWithCache(
  db,
  provider,
  { text = '', city = '', countryCode = '', lang = '', clientKey = 'anonymous', nowMs = Date.now() } = {}
) {
  const cleanText = cleanTextValue(text, 240);
  const cleanCity = cleanTextValue(city, 120);
  const rawCc = cleanTextValue(countryCode, 8);
  const cleanCountry = rawCc && /^[a-z]{2}$/i.test(rawCc) ? rawCc.toUpperCase() : '';
  const query = cleanText || [cleanCity, cleanCountry].filter(Boolean).join(', ');

  if (!query) {
    return {
      httpStatus: 400,
      payload: {
        status: 'bad_request',
        provider: provider?.name || 'GEOAPIFY',
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Informe um endereço ou cidade para busca.'
      }
    };
  }

  const rate = await checkRateLimit(db, `forward:${clientKey}`, { nowMs });
  if (!rate.allowed) {
    return {
      httpStatus: 429,
      payload: {
        status: 'quota_exceeded',
        provider: provider?.name || 'GEOAPIFY',
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Muitas consultas em sequência. Aguarde um instante ou marque o ponto no mapa.'
      }
    };
  }

  const cleanLang = typeof lang === 'string' && /^[a-z]{2}(?:-[A-Z]{2})?$/i.test(lang.trim())
    ? lang.trim()
    : '';

  const cacheKey = `forward:${query.toLowerCase()}:${cleanCountry || 'any'}:${cleanLang || 'default'}`;

  if (db) {
    const cached = await db
      .prepare('SELECT payload_json, expires_at FROM geocoding_cache WHERE cache_key = ?')
      .get(cacheKey);

    if (cached && cached.expires_at && Date.parse(cached.expires_at) > nowMs) {
      try {
        const parsed = JSON.parse(cached.payload_json);
        return { httpStatus: 200, payload: { ...parsed, cached: true } };
      } catch {
        // Ignora cache corrompido e consulta novamente
      }
    }
  }

  const result = await provider.forwardGeocode({
    text: query,
    city: cleanCity || '',
    countryCode: cleanCountry,
    lang: cleanLang
  });

  if (db && (result.status === 'resolved' || result.status === 'not_found')) {
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + CACHE_TTL_MS).toISOString();
    await db
      .prepare(
        `INSERT INTO geocoding_cache (cache_key, payload_json, created_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           payload_json = excluded.payload_json,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`
      )
      .run(cacheKey, JSON.stringify(result), createdAt, expiresAt);
  }

  return { httpStatus: 200, payload: { ...result, cached: false } };
}

function cleanTextValue(value, maxLength = 255) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

function coordsMatch(latA, lngA, latB, lngB, tolerance = 1e-6) {
  if (!isValidCoordinatePair(latA, lngA) || !isValidCoordinatePair(latB, lngB)) return false;
  return Math.abs(latA - latB) <= tolerance && Math.abs(lngA - lngB) <= tolerance;
}

/**
 * Valida coordenadas, campos internacionais de endereço e integridade da confirmação no backend.
 * Não confia apenas em um booleano enviado pelo frontend.
 */
export function validateAndPrepareLocation(incoming = {}, existing = null, { actorId = 'admin_panel', nowIso = new Date().toISOString() } = {}) {
  const hasLatInput = incoming.lat !== undefined && incoming.lat !== null && incoming.lat !== '';
  const hasLngInput = incoming.lng !== undefined && incoming.lng !== null && incoming.lng !== '';

  if (hasLatInput !== hasLngInput) {
    throw new Error('Informe tanto a latitude quanto a longitude do estabelecimento.');
  }

  let lat = null;
  let lng = null;

  if (hasLatInput && hasLngInput) {
    const parsedLat = parseNumericCoordinate(incoming.lat);
    const parsedLng = parseNumericCoordinate(incoming.lng);
    if (parsedLat === null || parsedLng === null || !isValidCoordinatePair(parsedLat, parsedLng)) {
      throw new Error('Coordenadas inválidas. Latitude deve estar entre -90 e 90 e longitude entre -180 e 180.');
    }
    lat = roundCoordinate(parsedLat, 6);
    lng = roundCoordinate(parsedLng, 6);
  }

  const rawCountryCode = cleanText(incoming.country_code, 8);
  let countryCode = null;
  if (rawCountryCode) {
    const normalizedCode = normalizeCountryCode(rawCountryCode);
    if (!isValidCountryCode(normalizedCode)) {
      throw new Error('Código de país inválido. Utilize padrão ISO 3166-1 alpha-2 (ex.: PY, BR, AR).');
    }
    countryCode = normalizedCode;
  }

  const fields = {
    country_code: countryCode,
    country: cleanText(incoming.country, 120),
    administrative_area: cleanText(incoming.administrative_area, 120),
    city: cleanText(incoming.city, 120),
    district: cleanText(incoming.district, 120),
    neighborhood: cleanText(incoming.neighborhood, 120),
    street: cleanText(incoming.street, 200),
    street_number: cleanText(incoming.street_number, 40),
    address_complement: cleanText(incoming.address_complement, 160),
    address_reference: cleanText(incoming.address_reference, 200),
    postal_code: cleanText(incoming.postal_code, 32),
    formatted_address: cleanText(incoming.formatted_address, 400)
  };

  // Preserva compatibilidade com campo legado `address`
  let legacyAddress = cleanText(incoming.address, 400);
  const composedShortAddress = [fields.street, fields.street_number, fields.address_complement].filter(Boolean).join(', ');
  if (!legacyAddress) {
    legacyAddress = composedShortAddress || fields.formatted_address || null;
  }
  if (!fields.formatted_address) {
    fields.formatted_address = buildFormattedAddress(fields) || legacyAddress;
  }

  const rawSource = cleanText(incoming.location_source, 40);
  const locationSource = rawSource && VALID_LOCATION_SOURCES.has(rawSource)
    ? rawSource
    : (existing?.location_source || (lat !== null ? 'MANUAL_MAP' : null));

  const rawProvider = cleanText(incoming.location_provider, 40);
  const locationProvider = rawProvider && VALID_LOCATION_PROVIDERS.has(rawProvider)
    ? rawProvider
    : (existing?.location_provider || (lat !== null ? 'USER_INPUT' : null));

  const geocodingStatus = cleanText(incoming.geocoding_status, 40) ?? (existing?.geocoding_status || null);
  const parsedConfidence = parseNumericCoordinate(incoming.geocoding_confidence);
  const geocodingConfidence = parsedConfidence !== null && parsedConfidence >= 0 && parsedConfidence <= 1
    ? parsedConfidence
    : (existing?.geocoding_confidence ?? null);

  // Lógica rigorosa de confirmação no backend
  let locationConfirmed = 0;
  let locationConfirmedAt = null;
  let locationConfirmedBy = null;

  const clientClaimsConfirmed = incoming.location_confirmed === true || incoming.location_confirmed === 1 || incoming.location_confirmed === '1';
  const confirmedLat = parseNumericCoordinate(incoming.confirmed_lat);
  const confirmedLng = parseNumericCoordinate(incoming.confirmed_lng);

  const existingLat = parseNumericCoordinate(existing?.lat);
  const existingLng = parseNumericCoordinate(existing?.lng);
  const existingWasConfirmed = Boolean(existing && Number(existing.location_confirmed) === 1);
  const sameAsExistingConfirmed =
    existingWasConfirmed &&
    lat !== null &&
    lng !== null &&
    existingLat !== null &&
    existingLng !== null &&
    coordsMatch(lat, lng, existingLat, existingLng);

  if (lat === null || lng === null) {
    locationConfirmed = 0;
  } else if (clientClaimsConfirmed) {
    // Se o cliente enviou confirmação explícita, confirmed_lat/confirmed_lng precisam corresponder ao par salvo
    const pairVerified =
      confirmedLat !== null &&
      confirmedLng !== null &&
      coordsMatch(lat, lng, confirmedLat, confirmedLng);

    if (pairVerified) {
      locationConfirmed = 1;
      locationConfirmedAt = sameAsExistingConfirmed && existing.location_confirmed_at
        ? existing.location_confirmed_at
        : nowIso;
      locationConfirmedBy = sameAsExistingConfirmed && existing.location_confirmed_by
        ? existing.location_confirmed_by
        : actorId;
    } else if (sameAsExistingConfirmed) {
      locationConfirmed = 1;
      locationConfirmedAt = existing.location_confirmed_at || nowIso;
      locationConfirmedBy = existing.location_confirmed_by || actorId;
    } else {
      throw new Error('A confirmação da localização não corresponde às coordenadas atuais. Confirme novamente a posição no mapa.');
    }
  } else if (sameAsExistingConfirmed && incoming.location_confirmed === undefined) {
    // Edição de outros campos sem reenviar o flag explícito preserva a confirmação das mesmas coordenadas
    locationConfirmed = 1;
    locationConfirmedAt = existing.location_confirmed_at || nowIso;
    locationConfirmedBy = existing.location_confirmed_by || actorId;
  }

  // Exige confirmação obrigatória ao publicar quando o restaurante possui coordenadas definidas ou é novo cadastro
  const isNewRestaurant = !existing;
  if (incoming.status === 'published') {
    if (lat !== null && lng !== null && locationConfirmed !== 1) {
      throw new Error('Confirme a localização do estabelecimento no mapa antes de publicar.');
    }
    if (isNewRestaurant && (lat === null || lng === null)) {
      throw new Error('Defina e confirme a localização do estabelecimento no mapa antes de publicar.');
    }
  }

  return {
    ...fields,
    address: legacyAddress,
    lat,
    lng,
    location_source: locationSource,
    location_provider: locationProvider,
    geocoding_status: geocodingStatus,
    geocoding_confidence: geocodingConfidence,
    location_confirmed: locationConfirmed,
    location_confirmed_at: locationConfirmedAt,
    location_confirmed_by: locationConfirmedBy,
    location_updated_at: lat !== null ? nowIso : (existing?.location_updated_at || null)
  };
}
