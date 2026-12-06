import { RestaurantLocationMap, loadMapsConfig } from '/components/restaurant-location-map.js';

const ADDRESS_FIELD_NAMES = [
  'country_code',
  'country',
  'administrative_area',
  'city',
  'district',
  'neighborhood',
  'street',
  'street_number',
  'address_complement',
  'postal_code',
  'address',
  'formatted_address'
];

const STATUS_META = {
  unset: { label: 'Localização não definida', cls: 'status-unset' },
  positioned: { label: 'Localização posicionada', cls: 'status-positioned' },
  loading: { label: 'Consultando endereço', cls: 'status-loading' },
  suggested: { label: 'Endereço sugerido', cls: 'status-suggested' },
  pending: { label: 'Localização pendente de confirmação', cls: 'status-pending' },
  confirmed: { label: 'Localização confirmada', cls: 'status-confirmed' },
  not_found: { label: 'Endereço não identificado', cls: 'status-error' },
  unavailable: { label: 'Serviço temporariamente indisponível', cls: 'status-unavailable' }
};

function formatCoord(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num.toFixed(6) : '';
}

function isValidPair(lat, lng) {
  return (
    lat !== null &&
    lng !== null &&
    lat !== '' &&
    lng !== '' &&
    Number.isFinite(Number(lat)) &&
    Number.isFinite(Number(lng)) &&
    Number(lat) >= -90 &&
    Number(lat) <= 90 &&
    Number(lng) >= -180 &&
    Number(lng) <= 180
  );
}

export function createRestaurantLocationController({ notice } = {}) {
  const $ = (sel) => document.querySelector(sel);

  const state = {
    lat: null,
    lng: null,
    confirmed: false,
    confirmedLat: null,
    confirmedLng: null,
    locationSource: null,
    locationProvider: null,
    geocodingStatus: null,
    geocodingConfidence: null,
    statusKey: 'unset',
    userEditedFields: new Set(),
    pendingSuggestion: null,
    countries: []
  };

  let mapComponent = null;
  let initPromise = null;
  let debounceTimer = null;
  let abortController = null;
  let requestSeq = 0;

  function setStatus(key, customHint = null) {
    state.statusKey = key;
    const meta = STATUS_META[key] || STATUS_META.unset;
    const badge = $('#locationStatusBadge');
    if (badge) {
      badge.textContent = meta.label;
      badge.className = `location-status-badge ${meta.cls}`;
    }

    const hintEl = $('#locationConfirmHint');
    if (hintEl) {
      if (customHint) {
        hintEl.textContent = customHint;
      } else if (key === 'unset') {
        hintEl.textContent = 'Posicione o marcador no mapa ou importe uma coordenada para confirmar a localização.';
      } else if (key === 'loading') {
        hintEl.textContent = 'Consultando endereço aproximado pelas coordenadas selecionadas...';
      } else if (key === 'confirmed') {
        hintEl.textContent = 'Localização confirmada para este par de coordenadas. Salve o cadastro para persistir.';
      } else if (key === 'not_found') {
        hintEl.textContent = 'Não encontramos o endereço automático, mas você pode preencher os campos manualmente e confirmar as coordenadas.';
      } else if (key === 'unavailable') {
        hintEl.textContent = 'Consulta automática indisponível no momento. Preencha o endereço manualmente e confirme as coordenadas.';
      } else {
        hintEl.textContent = 'Revise o endereço sugerido (ajuste se necessário) e clique em "Confirmar localização".';
      }
    }

    const confirmBtn = $('#btnConfirmLocation');
    if (confirmBtn) {
      const hasCoords = isValidPair(state.lat, state.lng);
      confirmBtn.disabled = !hasCoords;
      confirmBtn.textContent = state.confirmed ? '✓ Localização confirmada' : 'Confirmar localização';
    }

    const centerBtn = $('#btnCenterMarker');
    const clearBtn = $('#btnClearPin');
    const hasCoords = isValidPair(state.lat, state.lng);
    if (centerBtn) centerBtn.hidden = !hasCoords;
    if (clearBtn) clearBtn.hidden = !hasCoords;
  }

  function updateCoordInputs(lat, lng) {
    const latInput = $('[name="lat"]');
    const lngInput = $('[name="lng"]');
    if (latInput) latInput.value = lat !== null && lat !== undefined ? formatCoord(lat) : '';
    if (lngInput) lngInput.value = lng !== null && lng !== undefined ? formatCoord(lng) : '';
  }

  function hideSuggestionBanner() {
    state.pendingSuggestion = null;
    const banner = $('#addressSuggestionBanner');
    if (banner) banner.hidden = true;
  }

  function showSuggestionBanner(address) {
    state.pendingSuggestion = address;
    const banner = $('#addressSuggestionBanner');
    const preview = $('#addressSuggestionPreview');
    if (preview) {
      preview.textContent =
        address.formatted_address ||
        [address.street, address.street_number, address.neighborhood, address.city, address.country]
          .filter(Boolean)
          .join(', ') ||
        'Endereço identificado pela geocodificação.';
    }
    if (banner) banner.hidden = false;
  }

  function applyAddressSuggestion(address, { forceOverwrite = false } = {}) {
    if (!address) return;

    const shortAddress = [address.street, address.street_number].filter(Boolean).join(', ') || address.formatted_address || '';

    const valuesToApply = {
      country_code: address.country_code || '',
      country: address.country || '',
      administrative_area: address.administrative_area || '',
      city: address.city || '',
      district: address.district || '',
      neighborhood: address.neighborhood || '',
      street: address.street || '',
      street_number: address.street_number || '',
      postal_code: address.postal_code || '',
      formatted_address: address.formatted_address || '',
      address: shortAddress
    };

    for (const [field, val] of Object.entries(valuesToApply)) {
      if (!forceOverwrite && state.userEditedFields.has(field)) continue;
      const el = $(`[name="${field}"]`);
      if (!el) continue;
      if (field === 'country_code') {
        ensureCountryOption(val, valuesToApply.country);
      }
      el.value = val;
    }

    if (forceOverwrite) {
      state.userEditedFields.clear();
    }
    hideSuggestionBanner();
  }

  function ensureCountryOption(code, label = '') {
    const select = $('#countryCodeSelect');
    if (!select || !code) return;
    const upper = String(code).trim().toUpperCase();
    const exists = [...select.options].some((opt) => opt.value === upper);
    if (!exists) {
      select.append(new Option(label ? `${label} (${upper})` : upper, upper));
    }
  }

  async function populateCountries() {
    try {
      const config = await loadMapsConfig();
      state.countries = config.countries || [];
      const select = $('#countryCodeSelect');
      if (!select) return;
      const currentValue = select.value;
      const first = select.options[0];
      select.replaceChildren(first);
      for (const c of state.countries) {
        select.append(new Option(`${c.name} (${c.code})`, c.code));
      }
      if (currentValue) {
        ensureCountryOption(currentValue);
        select.value = currentValue;
      }
    } catch {
      // Silencioso; mantém opção padrão
    }
  }

  function invalidateConfirmation() {
    state.confirmed = false;
    state.confirmedLat = null;
    state.confirmedLng = null;
  }

  function cancelPendingGeocode() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
  }

  async function runReverseGeocoding(lat, lng) {
    cancelPendingGeocode();
    const seq = ++requestSeq;
    abortController = new AbortController();

    setStatus('loading');
    mapComponent?.setLoading(true);

    try {
      const response = await fetch('/api/geolocation/reverse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat, lng }),
        signal: abortController.signal
      });
      const data = await response.json();

      if (seq !== requestSeq) return; // Descarta resposta atrasada (race condition)

      state.geocodingStatus = data.status || null;
      state.geocodingConfidence = data.confidence ?? null;

      if (data.status === 'resolved' && data.address) {
        state.locationProvider = data.provider || 'GEOAPIFY';
        const hasManualEdits = state.userEditedFields.size > 0;
        if (hasManualEdits) {
          showSuggestionBanner(data.address);
          setStatus('pending', 'Novo endereço disponível na sugestão acima. Revise e confirme a localização.');
        } else {
          applyAddressSuggestion(data.address, { forceOverwrite: false });
          setStatus('suggested');
        }
      } else if (data.status === 'not_found') {
        state.locationProvider = 'USER_INPUT';
        setStatus('not_found');
      } else {
        state.locationProvider = 'USER_INPUT';
        setStatus('unavailable', data.message || null);
      }
    } catch (error) {
      if (error?.name === 'AbortError' || seq !== requestSeq) return;
      state.geocodingStatus = 'unavailable';
      state.locationProvider = 'USER_INPUT';
      setStatus('unavailable');
    } finally {
      if (seq === requestSeq) {
        mapComponent?.setLoading(false);
      }
    }
  }

  function scheduleReverseGeocoding(lat, lng, delayMs = 450) {
    cancelPendingGeocode();
    const seqAtSchedule = ++requestSeq;
    setStatus('positioned');

    debounceTimer = setTimeout(() => {
      if (seqAtSchedule !== requestSeq) return;
      runReverseGeocoding(lat, lng);
    }, delayMs);
  }

  function handleMarkerPositioned(lat, lng, source = 'MANUAL_MAP', { immediateGeocode = false } = {}) {
    state.lat = Number(Number(lat).toFixed(6));
    state.lng = Number(Number(lng).toFixed(6));
    state.locationSource = source;
    invalidateConfirmation();
    updateCoordInputs(state.lat, state.lng);

    if (immediateGeocode) {
      runReverseGeocoding(state.lat, state.lng);
    } else {
      scheduleReverseGeocoding(state.lat, state.lng, 450);
    }
  }

  async function importLocationInput() {
    const input = $('#locationImportInput');
    const feedback = $('#locationImportFeedback');
    const raw = input?.value?.trim() || '';

    if (feedback) {
      feedback.hidden = true;
      feedback.textContent = '';
    }

    if (!raw) {
      if (feedback) {
        feedback.textContent = 'Cole um link do Google Maps ou informe as coordenadas (ex.: -25.290800, -57.579100).';
        feedback.hidden = false;
      }
      return;
    }

    const importBtn = $('#btnImportLocation');
    if (importBtn) importBtn.disabled = true;

    try {
      const response = await fetch('/api/geolocation/parse-input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: raw })
      });
      const data = await response.json();

      if (!response.ok || !data.ok) {
        if (feedback) {
          feedback.textContent = data.error || 'Não foi possível interpretar a localização informada.';
          feedback.hidden = false;
        }
        return;
      }

      if (data.warning && feedback) {
        feedback.textContent = data.warning;
        feedback.hidden = false;
      }

      if (mapComponent) {
        mapComponent.setMarker(data.lat, data.lng, { center: true, zoom: data.isApproximate ? 16 : 17, emitChange: false });
      }
      handleMarkerPositioned(data.lat, data.lng, data.source || 'COORDINATES_INPUT', { immediateGeocode: true });
    } catch {
      if (feedback) {
        feedback.textContent = 'Erro de conexão ao interpretar o link. Tente colar as coordenadas diretamente.';
        feedback.hidden = false;
      }
    } finally {
      if (importBtn) importBtn.disabled = false;
    }
  }

  function confirmLocation() {
    if (!isValidPair(state.lat, state.lng)) {
      notice?.('Posicione o marcador no mapa ou importe coordenadas antes de confirmar.', true);
      return;
    }
    state.confirmed = true;
    state.confirmedLat = state.lat;
    state.confirmedLng = state.lng;
    if (!state.locationProvider) state.locationProvider = 'USER_INPUT';
    setStatus('confirmed');
    notice?.('Localização confirmada com sucesso.');
  }

  function reset() {
    cancelPendingGeocode();
    requestSeq += 1;
    state.lat = null;
    state.lng = null;
    invalidateConfirmation();
    state.locationSource = null;
    state.locationProvider = null;
    state.geocodingStatus = null;
    state.geocodingConfidence = null;
    state.userEditedFields.clear();
    hideSuggestionBanner();
    updateCoordInputs(null, null);

    const importInput = $('#locationImportInput');
    if (importInput) importInput.value = '';
    const feedback = $('#locationImportFeedback');
    if (feedback) {
      feedback.hidden = true;
      feedback.textContent = '';
    }

    mapComponent?.clearMarker();
    mapComponent?.setViewByCountry($('#countryCodeSelect')?.value || 'PY');
    setStatus('unset');
  }

  async function ensureMapInitialized() {
    const container = $('#restaurantMap');
    if (!container) return;

    if (!initPromise) {
      initPromise = (async () => {
        await populateCountries();
        mapComponent = new RestaurantLocationMap(container, {
          mode: 'EDIT',
          scrollWheelZoom: true,
          onDrag: ({ lat, lng }) => {
            // Atualiza coordenadas localmente durante o arraste sem consultar a API externa
            updateCoordInputs(lat, lng);
          },
          onCoordinatesChange: ({ lat, lng, source }) => {
            handleMarkerPositioned(lat, lng, source || 'MANUAL_MAP', { immediateGeocode: false });
          }
        });

        const countryCode = $('#countryCodeSelect')?.value || 'PY';
        await mapComponent.init({
          lat: state.lat,
          lng: state.lng,
          countryCode
        });
      })();
    }

    await initPromise;
    mapComponent?.invalidateSize();
  }

  async function loadFromRestaurant(restaurant = {}) {
    cancelPendingGeocode();
    requestSeq += 1;
    state.userEditedFields.clear();
    hideSuggestionBanner();

    const feedback = $('#locationImportFeedback');
    if (feedback) {
      feedback.hidden = true;
      feedback.textContent = '';
    }

    await ensureMapInitialized();

    const countryCode = restaurant.country_code || '';
    const countrySelect = $('#countryCodeSelect');
    if (countrySelect && countryCode) {
      ensureCountryOption(countryCode, restaurant.country || '');
      countrySelect.value = countryCode;
    }

    const hasCoords = isValidPair(restaurant.lat, restaurant.lng);
    if (hasCoords) {
      state.lat = Number(Number(restaurant.lat).toFixed(6));
      state.lng = Number(Number(restaurant.lng).toFixed(6));
      state.locationSource = restaurant.location_source || 'MANUAL_MAP';
      state.locationProvider = restaurant.location_provider || 'USER_INPUT';
      state.geocodingStatus = restaurant.geocoding_status || null;
      state.geocodingConfidence = restaurant.geocoding_confidence ?? null;
      state.confirmed = Number(restaurant.location_confirmed) === 1;
      state.confirmedLat = state.confirmed ? state.lat : null;
      state.confirmedLng = state.confirmed ? state.lng : null;

      updateCoordInputs(state.lat, state.lng);
      mapComponent?.setMarker(state.lat, state.lng, { center: true, zoom: 16, emitChange: false });
      setStatus(state.confirmed ? 'confirmed' : 'pending');
    } else {
      state.lat = null;
      state.lng = null;
      invalidateConfirmation();
      state.locationSource = null;
      state.locationProvider = null;
      state.geocodingStatus = null;
      state.geocodingConfidence = null;
      updateCoordInputs(null, null);
      mapComponent?.clearMarker();
      mapComponent?.setViewByCountry(countryCode || 'PY');
      setStatus('unset', 'Restaurante sem coordenadas cadastradas. Posicione no mapa ou importe uma coordenada.');
    }
  }

  function bindEvents() {
    document.addEventListener('click', (e) => {
      if (e.target.closest('#btnImportLocation')) {
        e.preventDefault();
        importLocationInput();
      } else if (e.target.closest('#btnConfirmLocation')) {
        e.preventDefault();
        confirmLocation();
      } else if (e.target.closest('#btnCenterMarker')) {
        e.preventDefault();
        mapComponent?.centerOnMarker(16);
      } else if (e.target.closest('#btnClearPin')) {
        e.preventDefault();
        reset();
      } else if (e.target.closest('#btnApplySuggestedAddress')) {
        e.preventDefault();
        if (state.pendingSuggestion) {
          applyAddressSuggestion(state.pendingSuggestion, { forceOverwrite: true });
          if (!state.confirmed && isValidPair(state.lat, state.lng)) {
            setStatus('suggested');
          }
        }
      } else if (e.target.closest('#btnDismissSuggestedAddress')) {
        e.preventDefault();
        hideSuggestionBanner();
      }
    });

    document.addEventListener('input', (e) => {
      const target = e.target;
      if (!target?.name) return;
      if (ADDRESS_FIELD_NAMES.includes(target.name)) {
        state.userEditedFields.add(target.name);
        if (target.name === 'address') {
          const fmt = $('[name="formatted_address"]');
          if (fmt) fmt.value = target.value;
        }
      }
    });

    document.addEventListener('change', (e) => {
      if (e.target?.id === 'countryCodeSelect') {
        const code = e.target.value;
        const countryCfg = state.countries.find((c) => c.code === code);
        const countryInput = $('[name="country"]');
        if (countryInput && countryCfg) {
          countryInput.value = countryCfg.name;
        }
        state.userEditedFields.add('country_code');
        state.userEditedFields.add('country');
        if (!isValidPair(state.lat, state.lng) && code) {
          mapComponent?.setViewByCountry(code);
        }
      }
    });
  }

  function getPayload() {
    const fields = {};
    for (const name of [...ADDRESS_FIELD_NAMES, 'address_reference']) {
      const el = $(`[name="${name}"]`);
      fields[name] = el ? el.value : '';
    }

    return {
      ...fields,
      lat: state.lat !== null ? state.lat : '',
      lng: state.lng !== null ? state.lng : '',
      location_source: state.locationSource,
      location_provider: state.locationProvider,
      geocoding_status: state.geocodingStatus,
      geocoding_confidence: state.geocodingConfidence,
      location_confirmed: state.confirmed,
      confirmed_lat: state.confirmedLat,
      confirmed_lng: state.confirmedLng
    };
  }

  function hasCoordinates() {
    return isValidPair(state.lat, state.lng);
  }

  function isConfirmed() {
    return Boolean(state.confirmed && isValidPair(state.confirmedLat, state.confirmedLng));
  }

  bindEvents();

  return {
    render: ensureMapInitialized,
    reset,
    loadFromRestaurant,
    getPayload,
    hasCoordinates,
    isConfirmed
  };
}
