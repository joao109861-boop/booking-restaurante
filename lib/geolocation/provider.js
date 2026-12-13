/**
 * Abstração para provedores de geocodificação reversa.
 * Permite substituir a Geoapify no futuro sem alterar a UI ou regras do cadastro.
 */
export class GeocodingProvider {
  constructor(name = 'UNKNOWN') {
    this.name = name;
  }

  /**
   * @param {{ lat: number, lng: number, lang?: string }} _params
   * @returns {Promise<{
   *   status: 'resolved'|'not_found'|'quota_exceeded'|'auth_error'|'bad_request'|'unavailable',
   *   provider: string,
   *   confidence: number|null,
   *   resultType: string|null,
   *   address: {
   *     country_code: string|null,
   *     country: string|null,
   *     administrative_area: string|null,
   *     city: string|null,
   *     district: string|null,
   *     neighborhood: string|null,
   *     street: string|null,
   *     street_number: string|null,
   *     postal_code: string|null,
   *     formatted_address: string|null
   *   },
   *   message?: string
   * }>}
   */
  async reverseGeocode(_params) {
    throw new Error('reverseGeocode() deve ser implementado pelo provedor.');
  }

  /**
   * @param {{ text?: string, city?: string, countryCode?: string, lang?: string }} _params
   */
  async forwardGeocode(_params) {
    throw new Error('forwardGeocode() deve ser implementado pelo provedor.');
  }
}

export function emptyNormalizedAddress() {
  return {
    country_code: null,
    country: null,
    administrative_area: null,
    city: null,
    district: null,
    neighborhood: null,
    street: null,
    street_number: null,
    postal_code: null,
    formatted_address: null
  };
}
