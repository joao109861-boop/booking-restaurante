/**
 * Configurações geográficas iniciais por país (ISO 3166-1 alpha-2).
 * Usadas para centralizar o mapa no cadastro de novos estabelecimentos sem consumir API externa.
 */
export const SUPPORTED_COUNTRIES = [
  { code: 'PY', name: 'Paraguai', lat: -25.2637, lng: -57.5759, zoom: 12 },
  { code: 'BR', name: 'Brasil', lat: -23.5505, lng: -46.6333, zoom: 11 },
  { code: 'AR', name: 'Argentina', lat: -34.6037, lng: -58.3816, zoom: 11 },
  { code: 'UY', name: 'Uruguai', lat: -34.9011, lng: -56.1645, zoom: 12 },
  { code: 'CL', name: 'Chile', lat: -33.4489, lng: -70.6693, zoom: 11 },
  { code: 'CO', name: 'Colômbia', lat: 4.7110, lng: -74.0721, zoom: 11 },
  { code: 'PE', name: 'Peru', lat: -12.0464, lng: -77.0428, zoom: 11 },
  { code: 'MX', name: 'México', lat: 19.4326, lng: -99.1332, zoom: 11 },
  { code: 'US', name: 'Estados Unidos', lat: 40.7128, lng: -74.0060, zoom: 11 },
  { code: 'CA', name: 'Canadá', lat: 43.6532, lng: -79.3832, zoom: 11 },
  { code: 'ES', name: 'Espanha', lat: 40.4168, lng: -3.7038, zoom: 12 },
  { code: 'PT', name: 'Portugal', lat: 38.7223, lng: -9.1393, zoom: 12 },
  { code: 'FR', name: 'França', lat: 48.8566, lng: 2.3522, zoom: 12 },
  { code: 'DE', name: 'Alemanha', lat: 52.5200, lng: 13.4050, zoom: 11 },
  { code: 'IT', name: 'Itália', lat: 41.9028, lng: 12.4964, zoom: 12 },
  { code: 'GB', name: 'Reino Unido', lat: 51.5074, lng: -0.1278, zoom: 11 },
  { code: 'IN', name: 'Índia', lat: 28.6139, lng: 77.2090, zoom: 11 },
  { code: 'JP', name: 'Japão', lat: 35.6762, lng: 139.6503, zoom: 11 }
];

const COUNTRY_MAP = new Map(SUPPORTED_COUNTRIES.map((country) => [country.code, country]));

export function normalizeCountryCode(code) {
  if (typeof code !== 'string') return '';
  return code.trim().toUpperCase();
}

export function isValidCountryCode(code) {
  const normalized = normalizeCountryCode(code);
  return /^[A-Z]{2}$/.test(normalized);
}

export function getCountryConfig(code) {
  const normalized = normalizeCountryCode(code);
  return COUNTRY_MAP.get(normalized) || COUNTRY_MAP.get('PY');
}
