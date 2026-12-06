import { lookup as defaultDnsLookup } from 'node:dns/promises';
import net from 'node:net';
import { isValidCoordinatePair, parseNumericCoordinate, roundCoordinate } from './distance.js';

const ALLOWED_GOOGLE_HOSTS = new Set([
  'maps.app.goo.gl',
  'goo.gl',
  'google.com',
  'www.google.com',
  'maps.google.com'
]);

const SHORT_GOOGLE_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl']);

function buildCoordinateResult(lat, lng, source, extra = {}) {
  return {
    ok: true,
    lat: roundCoordinate(lat, 6),
    lng: roundCoordinate(lng, 6),
    source,
    isApproximate: Boolean(extra.isApproximate),
    warning: extra.warning || null
  };
}

function parseCoordinatePairStrings(latStr, lngStr) {
  const lat = parseNumericCoordinate(latStr);
  const lng = parseNumericCoordinate(lngStr);
  if (lat === null || lng === null || !isValidCoordinatePair(lat, lng)) {
    return null;
  }
  return { lat, lng };
}

/**
 * Interpreta coordenadas diretas no formato "lat, lng" ou "lat; lng".
 */
export function parseDirectCoordinates(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Aceita apenas entrada que seja estritamente um par numérico separado por vírgula ou ponto-e-vírgula
  const match = trimmed.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*[,;]\s*([+-]?\d+(?:\.\d+)?)\s*$/);
  if (!match) return null;

  const pair = parseCoordinatePairStrings(match[1], match[2]);
  if (!pair) return null;

  return buildCoordinateResult(pair.lat, pair.lng, 'COORDINATES_INPUT', {
    isApproximate: false
  });
}

function extractPairFromText(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/([+-]?\d{1,3}(?:\.\d+)?)\s*,\s*([+-]?\d{1,3}(?:\.\d+)?)/);
  if (!match) return null;
  return parseCoordinatePairStrings(match[1], match[2]);
}

function isAllowedGoogleHost(hostname) {
  if (!hostname) return false;
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (ALLOWED_GOOGLE_HOSTS.has(lower)) return true;
  // Permite domínios regionais oficiais como www.google.com.br, maps.google.com.py, google.es, etc.
  if (/^(?:www\.|maps\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(lower)) return true;
  return false;
}

function isShortGoogleUrl(urlObj) {
  const host = urlObj.hostname.toLowerCase();
  if (host === 'maps.app.goo.gl') return true;
  if (host === 'goo.gl' && urlObj.pathname.startsWith('/maps')) return true;
  return false;
}

/**
 * Extrai coordenadas de URLs completas do Google Maps sem realizar scraping.
 * Distingue coordenadas exatas (!3d!4d, query, q, ll, destination, daddr)
 * do centro de visualização (@lat,lng).
 */
export function extractCoordinatesFromGoogleMapsUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  let urlObj;
  try {
    urlObj = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (urlObj.protocol !== 'https:' || !isAllowedGoogleHost(urlObj.hostname)) {
    return null;
  }

  // 1) Parâmetros explícitos de ponto/destino
  for (const key of ['query', 'q', 'll', 'destination', 'daddr', 'saddr']) {
    const paramValue = urlObj.searchParams.get(key);
    if (paramValue) {
      const pair = extractPairFromText(paramValue);
      if (pair) {
        return buildCoordinateResult(pair.lat, pair.lng, 'GOOGLE_MAPS_LINK', {
          isApproximate: false
        });
      }
    }
  }

  // 2) Coordenadas exatas codificadas no path (!3dLAT!4dLNG)
  const decodedHref = decodeURIComponent(urlObj.href);
  const placeMatches = [...decodedHref.matchAll(/!3d([+-]?\d+(?:\.\d+)?)!4d([+-]?\d+(?:\.\d+)?)/g)];
  if (placeMatches.length > 0) {
    const last = placeMatches[placeMatches.length - 1];
    const pair = parseCoordinatePairStrings(last[1], last[2]);
    if (pair) {
      return buildCoordinateResult(pair.lat, pair.lng, 'GOOGLE_MAPS_LINK', {
        isApproximate: false
      });
    }
  }

  // 3) Fallback: centro da visualização (@lat,lng,zoom) — aproximado
  const viewportMatch = decodedHref.match(/@([+-]?\d+(?:\.\d+)?),([+-]?\d+(?:\.\d+)?)(?:,[\d.]+[a-z]?)?/i);
  if (viewportMatch) {
    const pair = parseCoordinatePairStrings(viewportMatch[1], viewportMatch[2]);
    if (pair) {
      return buildCoordinateResult(pair.lat, pair.lng, 'GOOGLE_MAPS_LINK', {
        isApproximate: true,
        warning: 'O link informado contém apenas o centro aproximado do mapa (@lat,lng). Ajuste o marcador manualmente para o ponto exato do estabelecimento.'
      });
    }
  }

  return null;
}

/**
 * Verifica se um endereço IPv4 ou IPv6 pertence a faixas privadas, loopback,
 * link-local, metadata de nuvem ou reservadas (proteção SSRF).
 */
export function isPrivateOrReservedIp(ip) {
  if (typeof ip !== 'string' || !ip.trim()) return true;
  let normalized = ip.trim().toLowerCase();

  // Remove zone id IPv6 (ex.: fe80::1%eth0)
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) normalized = normalized.slice(0, zoneIdx);

  // Trata IPv4-mapped IPv6 (::ffff:127.0.0.1 ou hex ::ffff:7f00:1)
  if (normalized.startsWith('::ffff:')) {
    const tail = normalized.slice('::ffff:'.length);
    if (net.isIPv4(tail)) {
      normalized = tail;
    } else if (/^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(tail)) {
      const [hi, lo] = tail.split(':').map((part) => parseInt(part, 16));
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      normalized = ipv4;
    }
  }

  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
    if (a >= 224) return true; // Multicast / reservado
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // fc00::/7 ULA
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true; // fe80::/10 link-local
    if (normalized.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

/**
 * Valida uma URL externa antes de qualquer requisição de expansão no backend.
 */
export async function validateExternalUrlForSsrf(urlString, dnsLookupFn = defaultDnsLookup) {
  let urlObj;
  try {
    urlObj = new URL(String(urlString || '').trim());
  } catch {
    throw new Error('URL inválida.');
  }

  if (urlObj.protocol !== 'https:') {
    throw new Error('Somente URLs HTTPS são permitidas.');
  }

  if (urlObj.username || urlObj.password) {
    throw new Error('URLs com credenciais embutidas não são permitidas.');
  }

  if (urlObj.port && urlObj.port !== '443') {
    throw new Error('Porta não autorizada na URL.');
  }

  const host = urlObj.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    net.isIP(host) !== 0
  ) {
    throw new Error('Endereços locais ou IPs diretos não são permitidos.');
  }

  if (!isAllowedGoogleHost(host)) {
    throw new Error('Domínio não autorizado. Utilize um link oficial do Google Maps ou informe as coordenadas diretamente.');
  }

  let addresses;
  try {
    addresses = await dnsLookupFn(host, { all: true });
  } catch {
    throw new Error('Não foi possível resolver o domínio informado.');
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error('Domínio sem resolução DNS válida.');
  }

  for (const entry of addresses) {
    const ip = typeof entry === 'string' ? entry : entry?.address;
    if (isPrivateOrReservedIp(ip)) {
      throw new Error('Destino bloqueado por política de segurança (rede interna ou reservada).');
    }
  }

  return urlObj;
}

/**
 * Expande um link encurtado oficial do Google Maps (ex.: maps.app.goo.gl)
 * validando cada redirecionamento contra SSRF, sem enviar cookies e sem scraping.
 */
export async function expandShortGoogleMapsUrl(
  rawUrl,
  {
    fetchFn = globalThis.fetch,
    dnsLookupFn = defaultDnsLookup,
    maxRedirects = 3,
    timeoutMs = 4000
  } = {}
) {
  let currentUrl = String(rawUrl || '').trim();
  const visited = [];

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const validatedUrl = await validateExternalUrlForSsrf(currentUrl, dnsLookupFn);
    visited.push(validatedUrl.toString());

    const directExtraction = extractCoordinatesFromGoogleMapsUrl(validatedUrl.toString());
    if (directExtraction) {
      return { finalUrl: validatedUrl.toString(), extracted: directExtraction };
    }

    if (hop === maxRedirects) {
      throw new Error('Limite máximo de redirecionamentos excedido ao expandir o link.');
    }

    if (typeof fetchFn !== 'function') {
      throw new Error('Cliente HTTP indisponível para expansão de link.');
    }

    const response = await fetchFn(validatedUrl.toString(), {
      method: 'HEAD',
      redirect: 'manual',
      credentials: 'omit',
      headers: {
        'User-Agent': 'BookingRestaurantes-LocationResolver/1.0'
      },
      signal: AbortSignal.timeout(timeoutMs)
    }).catch(async () => {
      // Alguns encurtadores podem responder apenas a GET; nunca lê o body.
      return fetchFn(validatedUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        headers: {
          'User-Agent': 'BookingRestaurantes-LocationResolver/1.0'
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
    });

    if (response && response.status >= 300 && response.status < 400) {
      const locationHeader = response.headers?.get?.('location');
      if (!locationHeader) {
        throw new Error('Redirecionamento sem cabeçalho Location.');
      }
      const nextUrl = new URL(locationHeader, validatedUrl).toString();
      currentUrl = nextUrl;
      continue;
    }

    throw new Error('Não foi possível identificar coordenadas explícitas no link informado.');
  }

  throw new Error('Não foi possível expandir o link do Google Maps.');
}

/**
 * Interpreta a entrada do usuário (coordenadas diretas, URL completa ou link curto do Google Maps).
 */
export async function parseLocationInput(rawInput, options = {}) {
  const text = String(rawInput || '').trim();
  if (!text) {
    return {
      ok: false,
      code: 'EMPTY_INPUT',
      error: 'Informe um link do Google Maps ou um par de coordenadas (ex.: -25.290800, -57.579100).'
    };
  }

  // 1) Coordenadas diretas
  const direct = parseDirectCoordinates(text);
  if (direct) return direct;

  // 2) Validação básica de URL
  let urlObj;
  try {
    urlObj = new URL(text);
  } catch {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      error: 'Formato não reconhecido. Copie as coordenadas diretamente (ex.: -25.290800, -57.579100) ou cole um link HTTPS do Google Maps.'
    };
  }

  if (urlObj.protocol !== 'https:') {
    return {
      ok: false,
      code: 'INSECURE_PROTOCOL',
      error: 'Apenas links HTTPS do Google Maps são aceitos.'
    };
  }

  if (!isAllowedGoogleHost(urlObj.hostname)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_HOST',
      error: 'Domínio não suportado. Utilize um link oficial do Google Maps ou informe as coordenadas diretamente.'
    };
  }

  // 3) Extração direta em URL completa
  const extracted = extractCoordinatesFromGoogleMapsUrl(text);
  if (extracted) return extracted;

  // 4) Expansão segura de link encurtado (maps.app.goo.gl / goo.gl/maps)
  if (isShortGoogleUrl(urlObj) || SHORT_GOOGLE_HOSTS.has(urlObj.hostname.toLowerCase())) {
    try {
      const { extracted: expandedResult } = await expandShortGoogleMapsUrl(text, options);
      if (expandedResult) return expandedResult;
    } catch (error) {
      return {
        ok: false,
        code: 'LINK_EXPANSION_FAILED',
        error: error?.message || 'Não foi possível interpretar o link curto. Copie as coordenadas no Google Maps e cole aqui, ou posicione o marcador manualmente.'
      };
    }
  }

  return {
    ok: false,
    code: 'COORDINATES_NOT_FOUND',
    error: 'Este link não contém coordenadas interpretáveis. Copie as coordenadas no Google Maps (ex.: -25.290800, -57.579100) ou posicione o marcador manualmente no mapa.'
  };
}
