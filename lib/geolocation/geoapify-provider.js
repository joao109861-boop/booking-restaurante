import { GeocodingProvider, emptyNormalizedAddress } from './provider.js';
import { isValidCoordinatePair, parseNumericCoordinate, roundCoordinate } from './distance.js';

const GEOAPIFY_REVERSE_ENDPOINT = 'https://api.geoapify.com/v1/geocode/reverse';
const GEOAPIFY_SEARCH_ENDPOINT = 'https://api.geoapify.com/v1/geocode/search';

function firstNonEmpty(...values) {
  for (const val of values) {
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return null;
}

/**
 * Normaliza um item do payload da Geoapify Reverse Geocoding API (format=json)
 * para o modelo internacional do Booking Restaurantes sem alterar nomes oficiais.
 */
export function normalizeGeoapifyResult(item) {
  if (!item || typeof item !== 'object') {
    return {
      address: emptyNormalizedAddress(),
      confidence: null,
      resultType: null
    };
  }

  const rawCountryCode = firstNonEmpty(item.country_code);
  const countryCode = rawCountryCode ? rawCountryCode.toUpperCase() : null;

  const address = {
    country_code: countryCode,
    country: firstNonEmpty(item.country),
    administrative_area: firstNonEmpty(item.state, item.province, item.region, item.county),
    city: firstNonEmpty(item.city, item.town, item.village, item.municipality, item.hamlet),
    district: firstNonEmpty(item.district, item.city_district, item.state_district, item.borough),
    neighborhood: firstNonEmpty(item.suburb, item.neighbourhood, item.quarter, item.residential),
    street: firstNonEmpty(item.street, item.road, item.pedestrian),
    street_number: firstNonEmpty(item.housenumber),
    postal_code: firstNonEmpty(item.postcode),
    formatted_address: firstNonEmpty(item.formatted, item.address_line1 && item.address_line2 ? `${item.address_line1}, ${item.address_line2}` : item.address_line1)
  };

  const confidence = typeof item.rank?.confidence === 'number' && Number.isFinite(item.rank.confidence)
    ? item.rank.confidence
    : null;

  const resultType = firstNonEmpty(item.result_type);

  return { address, confidence, resultType };
}

export class GeoapifyProvider extends GeocodingProvider {
  constructor({ apiKey, fetchFn = globalThis.fetch, timeoutMs = 5000 } = {}) {
    super('GEOAPIFY');
    this.apiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
  }

  async reverseGeocode({ lat, lng, lang } = {}) {
    const parsedLat = parseNumericCoordinate(lat);
    const parsedLng = parseNumericCoordinate(lng);

    if (parsedLat === null || parsedLng === null || !isValidCoordinatePair(parsedLat, parsedLng)) {
      return {
        status: 'bad_request',
        provider: this.name,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Coordenadas geográficas inválidas.'
      };
    }

    if (!this.apiKey) {
      return {
        status: 'unavailable',
        provider: this.name,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Serviço de geocodificação reversa não configurado.'
      };
    }

    const url = new URL(GEOAPIFY_REVERSE_ENDPOINT);
    url.searchParams.set('lat', String(parsedLat));
    url.searchParams.set('lon', String(parsedLng));
    url.searchParams.set('format', 'json');
    if (typeof lang === 'string' && /^[a-z]{2}(?:-[A-Z]{2})?$/i.test(lang.trim())) {
      url.searchParams.set('lang', lang.trim());
    }
    url.searchParams.set('apiKey', this.apiKey);

    let response;
    try {
      response = await this.fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        },
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (error) {
      const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      return {
        status: 'unavailable',
        provider: this.name,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: isTimeout
          ? 'Tempo limite excedido ao consultar o serviço de endereços.'
          : 'Serviço de endereços temporariamente indisponível.'
      };
    }

    if (response.status === 400) {
      return {
        status: 'bad_request',
        provider: this.name,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Parâmetros inválidos na consulta de endereço.'
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        status: 'auth_error',
        provider: this.name,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Falha de autenticação com o serviço de endereços.'
      };
    }

    if (response.status === 429) {
      return {
        status: 'quota_exceeded',
        provider: this.name,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Limite temporário de consultas de endereço atingido. Preencha os campos manualmente.'
      };
    }

    if (!response.ok) {
      return {
        status: 'unavailable',
        provider: this.name,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Serviço de endereços temporariamente indisponível.'
      };
    }

    let data;
    try {
      data = await response.json();
    } catch {
      return {
        status: 'unavailable',
        provider: this.name,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Resposta inválida do serviço de endereços.'
      };
    }

    const first = Array.isArray(data?.results) ? data.results[0] : null;
    if (!first) {
      return {
        status: 'not_found',
        provider: this.name,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Endereço não identificado para estas coordenadas.'
      };
    }

    const normalized = normalizeGeoapifyResult(first);
    return {
      status: 'resolved',
      provider: this.name,
      confidence: normalized.confidence,
      resultType: normalized.resultType,
      address: normalized.address
    };
  }

  async forwardGeocode({ text = '', city = '', countryCode = '', lang = '' } = {}) {
    const cleanText = typeof text === 'string' ? text.trim() : '';
    const cleanCity = typeof city === 'string' ? city.trim() : '';
    const cleanCountry = typeof countryCode === 'string' && /^[a-z]{2}$/i.test(countryCode.trim())
      ? countryCode.trim().toUpperCase()
      : '';
    const query = cleanText || [cleanCity, cleanCountry].filter(Boolean).join(', ');

    if (!query) {
      return {
        status: 'bad_request',
        provider: this.name,
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Informe um endereço ou cidade para busca.'
      };
    }

    if (!this.apiKey) {
      return {
        status: 'unavailable',
        provider: this.name,
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Serviço de busca de endereços não configurado.'
      };
    }

    const url = new URL(GEOAPIFY_SEARCH_ENDPOINT);
    url.searchParams.set('text', query);
    url.searchParams.set('format', 'json');
    url.searchParams.set('limit', '1');
    if (cleanCountry) {
      url.searchParams.set('filter', `countrycode:${cleanCountry.toLowerCase()}`);
    }
    if (typeof lang === 'string' && /^[a-z]{2}(?:-[A-Z]{2})?$/i.test(lang.trim())) {
      url.searchParams.set('lang', lang.trim());
    }
    url.searchParams.set('apiKey', this.apiKey);

    let response;
    try {
      response = await this.fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        },
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (error) {
      const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      return {
        status: 'unavailable',
        provider: this.name,
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: isTimeout
          ? 'Tempo limite excedido ao consultar o serviço de endereços.'
          : 'Serviço de endereços temporariamente indisponível.'
      };
    }

    if (response.status === 400) {
      return {
        status: 'bad_request',
        provider: this.name,
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Parâmetros inválidos na consulta de endereço.'
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        status: 'auth_error',
        provider: this.name,
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Falha de autenticação com o serviço de endereços.'
      };
    }

    if (response.status === 429) {
      return {
        status: 'quota_exceeded',
        provider: this.name,
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Limite temporário de consultas de endereço atingido. Marque o ponto manualmente no mapa.'
      };
    }

    if (!response.ok) {
      return {
        status: 'unavailable',
        provider: this.name,
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Serviço de endereços temporariamente indisponível.'
      };
    }

    let data;
    try {
      data = await response.json();
    } catch {
      return {
        status: 'unavailable',
        provider: this.name,
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Resposta inválida do serviço de endereços.'
      };
    }

    const first = Array.isArray(data?.results) ? data.results[0] : null;
    const parsedLat = parseNumericCoordinate(first?.lat);
    const parsedLng = parseNumericCoordinate(first?.lon ?? first?.lng);
    if (!first || parsedLat === null || parsedLng === null || !isValidCoordinatePair(parsedLat, parsedLng)) {
      return {
        status: 'not_found',
        provider: this.name,
        lat: null,
        lng: null,
        confidence: null,
        resultType: null,
        address: emptyNormalizedAddress(),
        message: 'Localidade não encontrada para os termos informados.'
      };
    }

    const normalized = normalizeGeoapifyResult(first);
    return {
      status: 'resolved',
      provider: this.name,
      lat: roundCoordinate(parsedLat, 6),
      lng: roundCoordinate(parsedLng, 6),
      confidence: normalized.confidence,
      resultType: normalized.resultType,
      address: normalized.address
    };
  }
}
