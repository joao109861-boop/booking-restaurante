const DEFAULT_USER_AGENT = 'BookingRestaurantesDemoAgent/1.0 (+https://restaurante-eight-kappa.vercel.app)';
const BLOCKED_EXTENSIONS = /\.(svg|gif|ico|bmp|tiff)(\?|$)/i;
const VALID_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

function isUsableHttpsImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (BLOCKED_EXTENSIONS.test(parsed.pathname)) return false;
  return true;
}

function dedupeAndFilter(candidates, { count = 1, excludeUrls = new Set() } = {}) {
  const selected = [];
  for (const item of candidates) {
    if (!item || !isUsableHttpsImageUrl(item.url)) continue;
    if (excludeUrls.has(item.url)) continue;
    excludeUrls.add(item.url);
    selected.push(item);
    if (selected.length >= count) break;
  }
  return selected;
}

async function fetchJsonWithTimeout(url, { headers = {}, timeoutMs = 8000 } = {}) {
  const response = await fetch(url, {
    headers: {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'application/json',
      ...headers
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ao consultar ${url}`);
  }
  return response.json();
}

async function queryPexels(query, { orientation = '', timeoutMs = 8000 } = {}) {
  const apiKey = (process.env.PEXELS_API_KEY || '').trim();
  if (!apiKey) return [];
  const params = new URLSearchParams({ query, per_page: '12' });
  if (orientation === 'wide') params.set('orientation', 'landscape');
  const data = await fetchJsonWithTimeout(`https://api.pexels.com/v1/search?${params.toString()}`, {
    headers: { Authorization: apiKey },
    timeoutMs
  });
  return (data.photos || []).map(p => ({
    url: p.src?.large2x || p.src?.large || p.src?.medium,
    provider: 'pexels',
    license: 'Pexels License',
    title: p.alt || query,
    width: Number(p.width || 0),
    height: Number(p.height || 0)
  }));
}

async function queryUnsplash(query, { orientation = '', timeoutMs = 8000 } = {}) {
  const accessKey = (process.env.UNSPLASH_ACCESS_KEY || '').trim();
  if (!accessKey) return [];
  const params = new URLSearchParams({ query, per_page: '12', content_filter: 'high' });
  if (orientation === 'wide') params.set('orientation', 'landscape');
  const data = await fetchJsonWithTimeout(`https://api.unsplash.com/search/photos?${params.toString()}`, {
    headers: { Authorization: `Client-ID ${accessKey}` },
    timeoutMs
  });
  return (data.results || []).map(r => ({
    url: r.urls?.regular || r.urls?.full,
    provider: 'unsplash',
    license: 'Unsplash License',
    title: r.alt_description || query,
    width: Number(r.width || 0),
    height: Number(r.height || 0)
  }));
}

async function queryOpenverse(query, { orientation = '', timeoutMs = 8000 } = {}) {
  const params = new URLSearchParams({
    q: query,
    license_type: 'commercial',
    mature: 'false',
    extension: 'jpg,jpeg,png,webp',
    page_size: '12'
  });
  if (orientation === 'wide') {
    params.set('aspect_ratio', 'wide');
  }
  const data = await fetchJsonWithTimeout(`https://api.openverse.org/v1/images/?${params.toString()}`, { timeoutMs });
  return (data.results || [])
    .filter(item => Number(item.width || 0) === 0 || Number(item.width || 0) >= 600)
    .map(item => ({
      url: item.url,
      provider: 'openverse',
      license: item.license ? `${item.license}${item.license_version ? ` ${item.license_version}` : ''}` : 'CC Commercial',
      title: item.title || query,
      width: Number(item.width || 0),
      height: Number(item.height || 0)
    }));
}

async function queryWikimediaCommons(query, { timeoutMs = 8000 } = {}) {
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: '6',
    gsrlimit: '12',
    prop: 'imageinfo',
    iiprop: 'url|mime|size',
    iiurlwidth: '1200',
    format: 'json'
  });
  const data = await fetchJsonWithTimeout(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, { timeoutMs });
  const pages = Object.values(data?.query?.pages || {});
  const results = [];
  for (const page of pages) {
    const info = page?.imageinfo?.[0];
    if (!info) continue;
    const mime = String(info.mime || '').toLowerCase();
    if (mime && !VALID_MIMES.has(mime)) continue;
    const width = Number(info.thumbwidth || info.width || 0);
    if (width > 0 && width < 600) continue;
    results.push({
      url: info.thumburl || info.url,
      provider: 'wikimedia',
      license: 'Wikimedia Commons',
      title: page.title || query,
      width,
      height: Number(info.thumbheight || info.height || 0)
    });
  }
  return results;
}

export async function searchFreeImages(query, {
  count = 1,
  orientation = '',
  excludeUrls = new Set(),
  timeoutMs = 8000,
  fallbackQueries = []
} = {}) {
  const queriesToTry = [query, ...fallbackQueries].filter(Boolean);
  const picked = [];

  const providers = [
    queryPexels,
    queryUnsplash,
    queryOpenverse,
    queryWikimediaCommons
  ];

  for (const q of queriesToTry) {
    if (picked.length >= count) break;
    for (const providerFn of providers) {
      if (picked.length >= count) break;
      try {
        const raw = await providerFn(q, { orientation, timeoutMs });
        const fresh = dedupeAndFilter(raw, { count: count - picked.length, excludeUrls });
        picked.push(...fresh);
      } catch {
        // Segue silenciosamente para o próximo provedor livre
      }
    }
  }

  return picked;
}

export async function resolveRestaurantMedia(slotSpec, { timeoutMs = 8000 } = {}) {
  const excludeUrls = new Set();
  const sourcesSummary = {};

  const trackSource = (item) => {
    if (!item?.provider) return;
    sourcesSummary[item.provider] = (sourcesSummary[item.provider] || 0) + 1;
  };

  // 1. Foto de planta/salão para layout do restaurante
  const [layoutResult] = await searchFreeImages(slotSpec.layoutQuery, {
    count: 1,
    orientation: 'wide',
    excludeUrls,
    timeoutMs,
    fallbackQueries: ['restaurant dining room interior']
  });
  trackSource(layoutResult);

  // 2. Fotos da galeria do restaurante (3 imagens)
  const galleryImages = [];
  for (const q of slotSpec.ambientQueries || []) {
    const [img] = await searchFreeImages(q, {
      count: 1,
      orientation: 'wide',
      excludeUrls,
      timeoutMs,
      fallbackQueries: ['modern restaurant interior tables', 'restaurant food dining table']
    });
    if (img) {
      galleryImages.push(img);
      trackSource(img);
    }
  }
  if (galleryImages.length === 0) {
    const fallbackGallery = await searchFreeImages('restaurant dining room interior', {
      count: 3,
      orientation: 'wide',
      excludeUrls,
      timeoutMs
    });
    fallbackGallery.forEach(trackSource);
    galleryImages.push(...fallbackGallery);
  }

  // 3. Fotos dos pratos em paralelo controlado
  const productEntries = await Promise.all(
    (slotSpec.products || []).map(async (product, idx) => {
      const imgs = await searchFreeImages(product.imageQuery, {
        count: 1,
        excludeUrls,
        timeoutMs,
        fallbackQueries: [`${product.category} restaurant dish`, 'gourmet restaurant plate']
      });
      imgs.forEach(trackSource);
      return [idx, imgs];
    })
  );

  const productImages = {};
  for (const [idx, imgs] of productEntries) {
    productImages[idx] = imgs;
  }

  return {
    layoutImage: layoutResult || galleryImages[0] || null,
    galleryImages,
    productImages,
    sourcesSummary
  };
}
