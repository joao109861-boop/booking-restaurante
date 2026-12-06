const EARTH_RADIUS_KM = 6371;

/**
 * Converte um valor de entrada para número finito quando válido,
 * rejeitando null, undefined, string vazia, NaN e Infinity,
 * e preservando 0 como valor numérico válido.
 */
export function parseNumericCoordinate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num)) return null;
  return num;
}

export function isValidLatitude(value) {
  const num = parseNumericCoordinate(value);
  return num !== null && num >= -90 && num <= 90;
}

export function isValidLongitude(value) {
  const num = parseNumericCoordinate(value);
  return num !== null && num >= -180 && num <= 180;
}

export function isValidCoordinatePair(lat, lng) {
  return isValidLatitude(lat) && isValidLongitude(lng);
}

export function roundCoordinate(value, decimals = 6) {
  const num = parseNumericCoordinate(value);
  if (num === null) return null;
  const factor = 10 ** decimals;
  const rounded = Math.round(num * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Calcula a distância geográfica em linha reta (km) entre dois pontos
 * utilizando a fórmula de Haversine.
 */
export function calculateDistanceKm(originLat, originLng, destLat, destLng) {
  const lat1 = parseNumericCoordinate(originLat);
  const lng1 = parseNumericCoordinate(originLng);
  const lat2 = parseNumericCoordinate(destLat);
  const lng2 = parseNumericCoordinate(destLng);

  if (
    lat1 === null || lng1 === null || lat2 === null || lng2 === null ||
    !isValidCoordinatePair(lat1, lng1) || !isValidCoordinatePair(lat2, lng2)
  ) {
    return null;
  }

  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

/**
 * Calcula uma bounding box aproximada para pré-filtragem SQL/em memória
 * antes da aplicação exata da fórmula de Haversine.
 */
export function getBoundingBox(lat, lng, radiusKm) {
  const centerLat = parseNumericCoordinate(lat);
  const centerLng = parseNumericCoordinate(lng);
  const radius = parseNumericCoordinate(radiusKm);

  if (
    centerLat === null || centerLng === null || radius === null ||
    !isValidCoordinatePair(centerLat, centerLng) || radius <= 0
  ) {
    return null;
  }

  const latDelta = (radius / EARTH_RADIUS_KM) * (180 / Math.PI);
  const cosLat = Math.cos((centerLat * Math.PI) / 180);
  const lngDelta = Math.abs(cosLat) < 1e-6 ? 180 : latDelta / Math.abs(cosLat);

  return {
    minLat: Math.max(-90, centerLat - latDelta),
    maxLat: Math.min(90, centerLat + latDelta),
    minLng: Math.max(-180, centerLng - lngDelta),
    maxLng: Math.min(180, centerLng + lngDelta)
  };
}
