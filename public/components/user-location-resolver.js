const SESSION_ORIGIN_KEY = 'booking_user_origin_override';
const EARTH_RADIUS_KM = 6371;

export function parseCoord(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(num) ? num : null;
}

export function isValidCoords(lat, lng) {
  const nLat = parseCoord(lat);
  const nLng = parseCoord(lng);
  return nLat !== null && nLng !== null && nLat >= -90 && nLat <= 90 && nLng >= -180 && nLng <= 180;
}

/**
 * Distância em linha reta (Haversine) em km.
 */
export function calculateDistanceKm(originLat, originLng, destLat, destLng) {
  const lat1 = parseCoord(originLat);
  const lng1 = parseCoord(originLng);
  const lat2 = parseCoord(destLat);
  const lng2 = parseCoord(destLng);
  if (!isValidCoords(lat1, lng1) || !isValidCoords(lat2, lng2)) return null;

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
 * Estima tempo realista de deslocamento terrestre em minutos
 * aplicando fator viário (1.28) e velocidades progressivas por trecho.
 */
export function estimateTravelMinutes(distanceKm) {
  const dist = parseCoord(distanceKm);
  if (dist === null || dist < 0) return null;

  const roadKm = dist * 1.28;
  let totalMinutes = 0;

  if (roadKm <= 15) {
    totalMinutes = (roadKm / 28) * 60;
  } else if (roadKm <= 100) {
    totalMinutes = (15 / 28) * 60 + ((roadKm - 15) / 60) * 60;
  } else {
    totalMinutes = (15 / 28) * 60 + (85 / 60) * 60 + ((roadKm - 100) / 75) * 60;
  }

  const minFloor = dist < 0.3 ? 1 : 3;
  return Math.max(minFloor, Math.round(totalMinutes));
}

/**
 * Formata uma duração em minutos no padrão Dia Hora Min (ex.: 1d 4h 25min, 2h 15min, 18 min).
 */
export function formatDurationDHM(totalMinutes) {
  const raw = parseCoord(totalMinutes);
  if (raw === null || raw < 0) return '';

  const mins = Math.max(1, Math.round(raw));
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const remMins = mins % 60;

  if (days > 0) {
    if (hours === 0 && remMins === 0) return `${days}d`;
    if (remMins === 0) return `${days}d ${hours}h`;
    return `${days}d ${hours}h ${remMins}min`;
  }
  if (hours > 0) {
    if (remMins === 0) return `${hours}h`;
    return `${hours}h ${remMins}min`;
  }
  return `${remMins} min`;
}

export function formatDistanceKm(distanceKm) {
  const dist = parseCoord(distanceKm);
  if (dist === null || dist < 0) return '';
  if (dist < 100) {
    return `${dist.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
  }
  return `${Math.round(dist).toLocaleString('pt-BR')} km`;
}

/**
 * Degradê contínuo do Verde (mais próximo, hue 145°) até o Roxo (mais distante, hue 278°)
 * usando escala logarítmica para preservar diferenciação em distâncias curtas, médias e longas.
 */
export function getProximityColors(distanceKm) {
  const dist = Math.max(0, parseCoord(distanceKm) ?? 0);
  const t = Math.max(0, Math.min(1, Math.log10(1 + dist / 2) / Math.log10(1 + 1000 / 2)));
  const hue = Math.round(145 + t * (278 - 145));
  const endHue = Math.min(285, hue + 10);

  return {
    t,
    hue,
    solidBg: `hsl(${hue}, 68%, 38%)`,
    gradientBg: `linear-gradient(135deg, hsl(${hue}, 70%, 40%), hsl(${endHue}, 68%, 31%))`,
    softBg: `linear-gradient(135deg, hsl(${hue}, 82%, 95%), hsl(${hue}, 76%, 89%))`,
    borderColor: `hsl(${hue}, 60%, 70%)`,
    textColor: `hsl(${hue}, 72%, 26%)`,
    pinColor: `hsl(${hue}, 70%, 40%)`
  };
}

export function getSessionOriginOverride() {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(SESSION_ORIGIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function setSessionOriginOverride(override) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    if (!override) {
      sessionStorage.removeItem(SESSION_ORIGIN_KEY);
      return;
    }
    sessionStorage.setItem(SESSION_ORIGIN_KEY, JSON.stringify(override));
  } catch {
    // Ignora falha de storage em navegação privada restrita
  }
}

export function clearSessionOriginOverride() {
  setSessionOriginOverride(null);
}

export async function fetchSavedCustomerLocations() {
  if (typeof fetch === 'undefined') {
    return { loggedIn: false, travelModeEnabled: false, home: null, travels: [] };
  }
  try {
    const res = await fetch('/api/customer/me', { credentials: 'same-origin' });
    if (!res.ok) {
      return { loggedIn: false, travelModeEnabled: false, home: null, travels: [] };
    }
    const data = await res.json();
    const locations = Array.isArray(data.locations) ? data.locations : [];
    const withCoords = (loc) => loc && isValidCoords(loc.lat, loc.lng);

    const homeRow = locations.find((l) => l.kind === 'home' && withCoords(l)) || null;
    const travelRows = locations.filter((l) => l.kind === 'travel' && withCoords(l));

    const toOrigin = (row, type) => ({
      id: row.id,
      type,
      lat: Number(row.lat),
      lng: Number(row.lng),
      city: row.city || '',
      countryCode: row.country_code || '',
      label: row.city
        ? `${row.city}${row.country_code ? `, ${row.country_code}` : ''}`
        : (type === 'home' ? 'Home salva' : 'Destino de viagem'),
      shortLabel: row.city || (type === 'home' ? 'sua Home' : 'seu destino')
    });

    return {
      loggedIn: Boolean(data.account),
      travelModeEnabled: Boolean(data.travel_mode_enabled),
      home: homeRow ? toOrigin(homeRow, 'home') : null,
      travels: travelRows.map((row) => toOrigin(row, 'travel'))
    };
  } catch {
    return { loggedIn: false, travelModeEnabled: false, home: null, travels: [] };
  }
}

export function requestBrowserGps({ timeoutMs = 8000, maximumAgeMs = 120000 } = {}) {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs + 500);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const lat = pos?.coords?.latitude;
        const lng = pos?.coords?.longitude;
        if (!isValidCoords(lat, lng)) {
          resolve(null);
          return;
        }
        resolve({
          id: 'gps',
          type: 'gps',
          lat: Number(lat),
          lng: Number(lng),
          city: '',
          countryCode: '',
          label: 'Localização atual (GPS)',
          shortLabel: 'você'
        });
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: maximumAgeMs }
    );
  });
}

/**
 * Resolve a origem de localização do usuário seguindo a hierarquia:
 * 1. Override manual da sessão (se houver)
 * 2. GPS atual (automático quando autoRequestGps=true)
 * 3. Destino ativo do Modo Viagem (com lat/lng)
 * 4. Home salva do perfil (com lat/lng)
 * 5. Sem origem definida (null)
 */
export async function resolveUserOrigin({ autoRequestGps = true, gpsTimeoutMs = 8000 } = {}) {
  const [saved, override] = await Promise.all([
    fetchSavedCustomerLocations(),
    Promise.resolve(getSessionOriginOverride())
  ]);

  if (override) {
    if (override.type === 'none') {
      return { origin: null, saved };
    }
    if (override.type === 'home' && saved.home) {
      return { origin: saved.home, saved };
    }
    if (override.type === 'travel') {
      const matched = saved.travels.find((t) => t.id === override.id) || saved.travels[0];
      if (matched) return { origin: matched, saved };
    }
    if ((override.type === 'home' || override.type === 'travel') && isValidCoords(override.lat, override.lng)) {
      return { origin: override, saved };
    }
    if (override.type === 'gps') {
      const gpsOrigin = await requestBrowserGps({ timeoutMs: gpsTimeoutMs });
      if (gpsOrigin) return { origin: gpsOrigin, saved };
    }
  }

  if (autoRequestGps) {
    const gpsOrigin = await requestBrowserGps({ timeoutMs: gpsTimeoutMs });
    if (gpsOrigin) {
      return { origin: gpsOrigin, saved };
    }
  }

  if (saved.travelModeEnabled && saved.travels.length > 0) {
    return { origin: saved.travels[0], saved };
  }

  if (saved.home) {
    return { origin: saved.home, saved };
  }

  return { origin: null, saved };
}
