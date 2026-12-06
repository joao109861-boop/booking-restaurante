let mapsConfigPromise = null;

/**
 * Carrega a configuração pública de mapas (chave de tiles Geoapify, estilo e países)
 * a partir do backend, evitando expor segredos no código-fonte.
 */
export async function loadMapsConfig() {
  if (!mapsConfigPromise) {
    mapsConfigPromise = fetch('/api/config/maps')
      .then((res) => {
        if (!res.ok) throw new Error('Falha ao carregar configuração de mapas.');
        return res.json();
      })
      .catch((err) => {
        mapsConfigPromise = null;
        throw err;
      });
  }
  return mapsConfigPromise;
}

const DEFAULT_CENTER = [-25.2637, -57.5759];
const DEFAULT_ZOOM = 12;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidCoord(lat, lng) {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Componente reutilizável de mapas baseado em Leaflet + Geoapify.
 * Modos suportados:
 *  - EDIT: inserção e movimentação manual do marcador (cadastro/edição)
 *  - VIEW: visualização pública de um único estabelecimento
 *  - MULTI_MARKER: visualização de múltiplos estabelecimentos (vitrine/busca)
 */
export class RestaurantLocationMap {
  constructor(container, options = {}) {
    this.container = typeof container === 'string' ? document.querySelector(container) : container;
    this.mode = options.mode || 'VIEW'; // 'EDIT' | 'VIEW' | 'MULTI_MARKER'
    this.style = options.style || null;
    this.scrollWheelZoom = options.scrollWheelZoom ?? (this.mode === 'EDIT');
    this.minZoom = options.minZoom ?? 2;
    this.maxZoom = options.maxZoom ?? 19;
    this.onCoordinatesChange = typeof options.onCoordinatesChange === 'function' ? options.onCoordinatesChange : null;
    this.onDrag = typeof options.onDrag === 'function' ? options.onDrag : null;
    this.onTileError = typeof options.onTileError === 'function' ? options.onTileError : null;

    this.map = null;
    this.marker = null;
    this.markerGroup = null;
    this.auxLayers = [];
    this.config = null;
    this.tileErrorCount = 0;

    this._wrapperEl = null;
    this._canvasEl = null;
    this._loadingEl = null;
    this._errorEl = null;
  }

  async init({ lat = null, lng = null, zoom = null, countryCode = 'PY', popupHtml = null } = {}) {
    if (!this.container) return false;

    this._buildDom();
    this.setLoading(true);

    if (!window.L) {
      this.setLoading(false);
      this.setError('A biblioteca de mapas não pôde ser carregada. Você pode informar as coordenadas manualmente.');
      return false;
    }

    try {
      this.config = await loadMapsConfig();
    } catch {
      this.config = { provider: 'geoapify', apiKey: '', style: 'osm-bright', hasMapsKey: false, countries: [] };
    }

    const countryCfg = (this.config.countries || []).find((c) => c.code === countryCode) || null;
    const hasInitial = lat !== null && lng !== null && isValidCoord(Number(lat), Number(lng));
    const initialCenter = hasInitial
      ? [Number(lat), Number(lng)]
      : countryCfg
        ? [countryCfg.lat, countryCfg.lng]
        : DEFAULT_CENTER;
    const initialZoom = zoom ?? (hasInitial ? 16 : countryCfg?.zoom || DEFAULT_ZOOM);

    if (!this.map) {
      this.map = window.L.map(this._canvasEl, {
        zoomControl: true,
        attributionControl: true,
        scrollWheelZoom: this.scrollWheelZoom,
        minZoom: this.minZoom,
        maxZoom: this.maxZoom
      }).setView(initialCenter, initialZoom);

      this._attachGeoapifyTileLayer();

      if (this.mode === 'EDIT') {
        this.map.on('click', (event) => {
          const { lat: clickedLat, lng: clickedLng } = event.latlng;
          this.setMarker(clickedLat, clickedLng, { center: false, emitChange: true, source: 'MANUAL_MAP' });
        });
      }
    }

    if (hasInitial && (this.mode === 'EDIT' || this.mode === 'VIEW')) {
      this.setMarker(Number(lat), Number(lng), { center: true, zoom: initialZoom, emitChange: false, popupHtml });
    }

    this.setLoading(false);
    setTimeout(() => this.invalidateSize(), 120);
    return true;
  }

  _buildDom() {
    this.container.innerHTML = '';
    this.container.classList.add('rlm-host');

    const wrapper = document.createElement('div');
    wrapper.className = 'rlm-wrapper';

    const canvas = document.createElement('div');
    canvas.className = 'rlm-canvas';
    canvas.setAttribute('role', 'application');
    canvas.setAttribute('aria-label', this.mode === 'EDIT'
      ? 'Mapa interativo para definir a localização do restaurante'
      : 'Mapa interativo de localização');

    const loading = document.createElement('div');
    loading.className = 'rlm-loading';
    loading.hidden = true;
    loading.innerHTML = '<span class="rlm-spinner" aria-hidden="true"></span><span>Carregando mapa...</span>';

    const errorBanner = document.createElement('div');
    errorBanner.className = 'rlm-error';
    errorBanner.hidden = true;
    errorBanner.setAttribute('role', 'alert');

    wrapper.append(canvas, loading, errorBanner);
    this.container.append(wrapper);

    this._wrapperEl = wrapper;
    this._canvasEl = canvas;
    this._loadingEl = loading;
    this._errorEl = errorBanner;
  }

  _attachGeoapifyTileLayer() {
    const apiKey = (this.config?.apiKey || '').trim();
    const style = (this.style || this.config?.style || 'osm-bright').trim();

    if (!apiKey) {
      this.setError('Mapa visual temporariamente indisponível (chave pública Geoapify não configurada). Você ainda pode informar coordenadas ou importar um link.');
      return;
    }

    const isRetina = typeof window !== 'undefined' && window.devicePixelRatio > 1;
    const tileUrl = `https://maps.geoapify.com/v1/tile/${encodeURIComponent(style)}/{z}/{x}/{y}${isRetina ? '@2x' : ''}.png?apiKey=${encodeURIComponent(apiKey)}`;

    const layer = window.L.tileLayer(tileUrl, {
      maxZoom: 20,
      attribution:
        'Powered by <a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">Geoapify</a> | &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors'
    });

    layer.on('tileerror', () => {
      this.tileErrorCount += 1;
      if (this.tileErrorCount >= 4) {
        this.setError('Não foi possível carregar os blocos do mapa no momento. As coordenadas manuais continuam funcionando normalmente.');
        if (this.onTileError) this.onTileError();
      }
    });

    layer.on('load', () => {
      this.tileErrorCount = 0;
      this.clearError();
    });

    layer.addTo(this.map);
  }

  _createSingleMarkerIcon() {
    return window.L.divIcon({
      className: 'rlm-pin-wrapper',
      html: `<div class="rlm-pin ${this.mode === 'EDIT' ? 'is-draggable' : ''}">📍</div>`,
      iconSize: [36, 36],
      iconAnchor: [18, 34],
      popupAnchor: [0, -34]
    });
  }

  setMarker(lat, lng, { center = true, zoom = 16, emitChange = false, source = 'MANUAL_MAP', popupHtml = null } = {}) {
    if (!this.map || !window.L) return false;
    const numLat = Number(lat);
    const numLng = Number(lng);
    if (!isValidCoord(numLat, numLng)) return false;

    const point = [numLat, numLng];
    const draggable = this.mode === 'EDIT';

    if (!this.marker) {
      this.marker = window.L.marker(point, {
        draggable,
        icon: this._createSingleMarkerIcon(),
        alt: 'Localização do restaurante'
      }).addTo(this.map);

      if (draggable) {
        this.marker.bindPopup('<b>Localização do estabelecimento</b><br><small>Arraste o marcador para ajustar o ponto exato</small>');
        this.marker.on('drag', (event) => {
          const pos = event.target.getLatLng();
          if (this.onDrag) {
            this.onDrag({ lat: pos.lat, lng: pos.lng });
          }
        });
        this.marker.on('dragend', (event) => {
          const pos = event.target.getLatLng();
          if (this.onCoordinatesChange) {
            this.onCoordinatesChange({ lat: pos.lat, lng: pos.lng, source: 'MANUAL_MAP' });
          }
        });
      }
    } else {
      this.marker.setLatLng(point);
    }

    if (popupHtml) {
      this.marker.bindPopup(popupHtml);
    }

    if (center) {
      this.map.setView(point, zoom ?? Math.max(this.map.getZoom() || 15, 15));
    }

    if (emitChange && this.onCoordinatesChange) {
      this.onCoordinatesChange({ lat: numLat, lng: numLng, source });
    }

    return true;
  }

  clearMarker() {
    if (this.marker && this.map) {
      this.map.removeLayer(this.marker);
      this.marker = null;
    }
  }

  centerOnMarker(zoom = 16) {
    if (!this.map || !this.marker) return false;
    const pos = this.marker.getLatLng();
    this.map.setView(pos, Math.max(this.map.getZoom() || 12, zoom));
    return true;
  }

  setView(lat, lng, zoom = 12) {
    if (!this.map || !isValidCoord(Number(lat), Number(lng))) return false;
    this.map.setView([Number(lat), Number(lng)], zoom);
    return true;
  }

  setViewByCountry(countryCode) {
    if (!this.map) return false;
    const cfg = (this.config?.countries || []).find((c) => c.code === String(countryCode || '').toUpperCase());
    if (!cfg) return false;
    this.map.setView([cfg.lat, cfg.lng], cfg.zoom || 11);
    return true;
  }

  /**
   * Modo MULTI_MARKER: renderiza múltiplos estabelecimentos com popups e ajusta o enquadramento.
   */
  setMarkers(items = [], { createPopupHtml = null, createIcon = null } = {}) {
    if (!this.map || !window.L) return 0;

    if (this.markerGroup) {
      this.map.removeLayer(this.markerGroup);
      this.markerGroup = null;
    }

    const valid = items.filter((item) => isValidCoord(Number(item.lat), Number(item.lng)));
    if (!valid.length) return 0;

    this.markerGroup = window.L.featureGroup().addTo(this.map);

    for (const item of valid) {
      const icon = createIcon
        ? createIcon(item)
        : window.L.divIcon({
            className: 'map-custom-pin',
            html: '<div class="map-marker-pin"></div>',
            iconSize: [32, 32],
            iconAnchor: [16, 32],
            popupAnchor: [0, -32]
          });

      const marker = window.L.marker([Number(item.lat), Number(item.lng)], {
        icon,
        alt: escapeHtml(item.name || 'Restaurante')
      });

      const popup = createPopupHtml ? createPopupHtml(item) : `<b>${escapeHtml(item.name || 'Restaurante')}</b>`;
      if (popup) {
        marker.bindPopup(popup, { maxWidth: 280, minWidth: 240 });
      }
      this.markerGroup.addLayer(marker);
    }

    if (valid.length > 1) {
      this.map.fitBounds(this.markerGroup.getBounds().pad(0.18));
    } else {
      this.map.setView([Number(valid[0].lat), Number(valid[0].lng)], 14);
    }

    return valid.length;
  }

  addAuxiliaryLayer(layer) {
    if (!this.map || !layer) return null;
    layer.addTo(this.map);
    this.auxLayers.push(layer);
    return layer;
  }

  clearAuxiliaryLayers() {
    if (!this.map) return;
    for (const layer of this.auxLayers) {
      this.map.removeLayer(layer);
    }
    this.auxLayers = [];
  }

  setLoading(isLoading) {
    if (this._loadingEl) {
      this._loadingEl.hidden = !isLoading;
    }
  }

  setError(message) {
    if (!this._errorEl) return;
    if (!message) {
      this._errorEl.hidden = true;
      this._errorEl.textContent = '';
      return;
    }
    this._errorEl.textContent = message;
    this._errorEl.hidden = false;
  }

  clearError() {
    this.setError('');
  }

  invalidateSize() {
    if (this.map) {
      this.map.invalidateSize();
    }
  }

  destroy() {
    this.clearAuxiliaryLayers();
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
    this.marker = null;
    this.markerGroup = null;
  }
}
