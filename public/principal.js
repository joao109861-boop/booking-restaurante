import { RestaurantLocationMap } from '/components/restaurant-location-map.js';
import { createAiConcierge } from '/components/ai-concierge.js';
import {
  clearSessionOriginOverride,
  estimateTravelMinutes,
  fetchSavedCustomerLocations,
  formatDistanceKm,
  formatDurationDHM,
  getProximityColors,
  requestBrowserGps,
  resolveUserOrigin,
  setSessionOriginOverride
} from '/components/user-location-resolver.js';

const $ = id => document.getElementById(id);
const state = {
  q: '',
  city: '',
  neighborhood: '',
  cuisines: new Set(),
  pulse: '',
  eventType: '',
  minEventCap: '',
  dedicatedWaiter: false,
  kidsArea: false,
  petFriendly: false,
  sort: '',
  origin: null,
  savedLocations: { loggedIn: false, travelModeEnabled: false, home: null, travels: [] },
  radiusKm: '',
  selectedRestaurantId: null
};
let currentRestaurants = [];
let timer;
let globalMapComponent = null;
let globalMapReady = false;
let globalMapInitPromise = null;
let filtersOpen = false;
let aiConcierge = null;
const cuisineNameBySlug = new Map();
const PULSE_LABELS = {
  tranquilo: 'Tranquilo',
  moderado: 'Moderado',
  intenso: 'Intenso',
  alta_demanda: 'Alta demanda',
  available_tables: 'Com mesas disponíveis',
  open_now: 'Aberto agora'
};

function setFiltersOpen(open) {
  filtersOpen = Boolean(open);
  const panel = $('searchPanel');
  const toggleBtn = $('toggleFiltersBtn');
  const drawer = $('filtersDrawer');
  if (panel) panel.classList.toggle('is-filters-open', filtersOpen);
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(filtersOpen));
  if (drawer) drawer.setAttribute('aria-hidden', String(!filtersOpen));
  updateActiveFiltersUi();
}

function getActiveFilterItems() {
  const items = [];
  if (state.city) {
    items.push({
      label: `Cidade: ${state.city}`,
      remove: () => {
        state.city = '';
        state.neighborhood = '';
        if ($('filterCity')) $('filterCity').value = '';
        if ($('filterNeighborhood')) $('filterNeighborhood').value = '';
        load(false);
      }
    });
  }
  if (state.neighborhood) {
    items.push({
      label: `Bairro: ${state.neighborhood}`,
      remove: () => {
        state.neighborhood = '';
        if ($('filterNeighborhood')) $('filterNeighborhood').value = '';
        load(false);
      }
    });
  }
  if (state.pulse) {
    items.push({
      label: PULSE_LABELS[state.pulse] || state.pulse,
      remove: () => {
        state.pulse = '';
        if ($('filterPulse')) $('filterPulse').value = '';
        load(false);
      }
    });
  }
  if (state.origin && state.radiusKm) {
    items.push({
      label: `Até ${state.radiusKm} km`,
      remove: () => {
        state.radiusKm = '';
        if ($('filterRadius')) $('filterRadius').value = '';
        load(false);
      }
    });
  }
  for (const slug of state.cuisines) {
    items.push({
      label: cuisineNameBySlug.get(slug) || slug,
      remove: () => {
        state.cuisines.delete(slug);
        load(false);
      }
    });
  }
  const eventLabels = {
    corporate: 'Corporativo',
    birthday: 'Aniversários',
    group: 'Confraternizações',
    private_space: 'Espaço Privativo'
  };
  if (state.eventType) {
    items.push({
      label: `Evento: ${eventLabels[state.eventType] || state.eventType}`,
      remove: () => { state.eventType = ''; if ($('filterEventType')) $('filterEventType').value = ''; load(false); }
    });
  }
  if (state.minEventCap) {
    items.push({
      label: `Evento ${state.minEventCap}+ lug.`,
      remove: () => { state.minEventCap = ''; if ($('filterMinEventCap')) $('filterMinEventCap').value = ''; load(false); }
    });
  }
  if (state.dedicatedWaiter) {
    items.push({
      label: 'Garçom Exclusivo',
      remove: () => { state.dedicatedWaiter = false; if ($('filterDedicatedWaiter')) $('filterDedicatedWaiter').checked = false; load(false); }
    });
  }
  if (state.kidsArea) {
    items.push({
      label: 'Área Kids',
      remove: () => { state.kidsArea = false; if ($('filterKidsArea')) $('filterKidsArea').checked = false; load(false); }
    });
  }
  if (state.petFriendly) {
    items.push({
      label: 'Área Pets',
      remove: () => { state.petFriendly = false; if ($('filterPetFriendly')) $('filterPetFriendly').checked = false; load(false); }
    });
  }
  return items;
}

function clearAllFilters() {
  state.city = '';
  state.neighborhood = '';
  state.pulse = '';
  state.radiusKm = '';
  state.eventType = '';
  state.minEventCap = '';
  state.dedicatedWaiter = false;
  state.kidsArea = false;
  state.petFriendly = false;
  state.cuisines.clear();
  if ($('filterCity')) $('filterCity').value = '';
  if ($('filterNeighborhood')) $('filterNeighborhood').value = '';
  if ($('filterPulse')) $('filterPulse').value = '';
  if ($('filterRadius')) $('filterRadius').value = '';
  if ($('filterEventType')) $('filterEventType').value = '';
  if ($('filterMinEventCap')) $('filterMinEventCap').value = '';
  if ($('filterDedicatedWaiter')) $('filterDedicatedWaiter').checked = false;
  if ($('filterKidsArea')) $('filterKidsArea').checked = false;
  if ($('filterPetFriendly')) $('filterPetFriendly').checked = false;
  state.sort = '';
  if ($('filterSort')) $('filterSort').value = '';
  $('cuisineChips')?.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', 'false'));
  updateActiveFiltersUi();
  load(false);
}

function updateActiveFiltersUi() {
  const items = getActiveFilterItems();
  const count = items.length;
  const badge = $('activeFiltersBadge');
  const toggleBtn = $('toggleFiltersBtn');
  const bar = $('activeFiltersBar');
  const clearBtn = $('clearFiltersBtn');
  const panel = $('searchPanel');

  if (badge) {
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }
  if (toggleBtn) toggleBtn.classList.toggle('has-active-filters', count > 0);
  if (clearBtn) clearBtn.hidden = count === 0;

  const showBar = !filtersOpen && count > 0;
  if (panel) panel.classList.toggle('has-active-tags', showBar);
  if (!bar) return;

  bar.replaceChildren();
  bar.hidden = !showBar;
  if (!showBar) return;

  for (const item of items) {
    const tag = el('span', 'active-filter-tag');
    const txt = el('span', '', item.label);
    const rm = el('button', 'active-filter-remove', '×');
    rm.type = 'button';
    rm.setAttribute('aria-label', `Remover filtro ${item.label}`);
    rm.addEventListener('click', () => {
      item.remove();
      updateActiveFiltersUi();
    });
    tag.append(txt, rm);
    bar.append(tag);
  }
  const clearAllLink = el('button', 'active-filters-clear-link', 'Limpar tudo');
  clearAllLink.type = 'button';
  clearAllLink.addEventListener('click', clearAllFilters);
  bar.append(clearAllLink);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function notice(message) {
  const box = $('notice');
  box.replaceChildren();
  if (message) box.append(Object.assign(el('div', 'notice error', message)));
}

function fillSelect(select, values, current) {
  const first = select.options[0];
  select.replaceChildren(first);
  for (const value of values) select.append(new Option(value, value));
  select.value = values.includes(current) ? current : '';
}

function getOriginShortLabel() {
  if (!state.origin) return 'você';
  if (state.origin.type === 'gps') return 'de você';
  return `de ${state.origin.city || state.origin.shortLabel || state.origin.label}`;
}

function updateLocationContextUi() {
  const pill = $('activeOriginPill');
  const selector = $('originSelector');
  const nearMeBtn = $('nearMe');
  const radiusSelect = $('filterRadius');
  const legend = $('proximityLegend');

  const hasOrigin = Boolean(state.origin);
  if (nearMeBtn) nearMeBtn.setAttribute('aria-pressed', String(hasOrigin));
  if (radiusSelect) {
    radiusSelect.hidden = !hasOrigin;
    if (!hasOrigin) radiusSelect.value = '';
  }
  if (legend) legend.hidden = !hasOrigin;
  aiConcierge?.updateContext?.();

  if (pill) {
    pill.classList.toggle('is-active', hasOrigin);
    if (!hasOrigin) {
      pill.textContent = '📍 Sem localização de referência';
    } else if (state.origin.type === 'gps') {
      pill.textContent = '📍 Localização atual (GPS)';
    } else if (state.origin.type === 'travel') {
      pill.textContent = `✈️ Modo Viagem: ${state.origin.label}`;
    } else {
      pill.textContent = `🏠 Home: ${state.origin.label}`;
    }
  }

  if (selector) {
    selector.replaceChildren();
    selector.append(new Option('📍 Usar localização atual (GPS)', 'gps'));
    if (state.savedLocations.home) {
      selector.append(new Option(`🏠 Home: ${state.savedLocations.home.label}`, 'home'));
    }
    for (const tr of state.savedLocations.travels || []) {
      selector.append(new Option(`✈️ Viagem: ${tr.label}`, `travel:${tr.id}`));
    }
    selector.append(new Option('🌐 Sem referência de distância', 'none'));

    if (!state.origin) selector.value = 'none';
    else if (state.origin.type === 'gps') selector.value = 'gps';
    else if (state.origin.type === 'home') selector.value = 'home';
    else if (state.origin.type === 'travel') selector.value = `travel:${state.origin.id}`;
  }
}

function formatCurrency(price) {
  return `₲ ${Number(price || 0).toLocaleString('pt-BR')}`;
}

function dishItemMarkup(dish, restaurantSlug) {
  const safeName = escapeHtml(dish.name);
  const thumb = dish.image_url
    ? `<div class="dish-thumb"><img src="${escapeHtml(dish.image_url)}" alt="${safeName}"></div>`
    : `<div class="dish-thumb">🍽️</div>`;
  const isPopular = dish.sales_count && Number(dish.sales_count) > 0;
  const popularBadge = isPopular ? `<span class="dish-badge-popular">🔥 Mais pedido</span>` : '';
  const isPriceLocked = Boolean(dish.price_hidden || dish.price === undefined || dish.price === null);
  const desc = !isPriceLocked && dish.description ? `<p class="dish-desc">${escapeHtml(dish.description)}</p>` : '';
  const category = dish.category_name ? `<span class="dish-category">${escapeHtml(dish.category_name)}</span>` : '';
  const priceMarkup = isPriceLocked
    ? `<span class="menu-price-locked-pill dish-price-locked">🔒 Preço na reserva / mesa</span>`
    : `<span class="dish-price">${formatCurrency(dish.price)}</span>`;

  return `
    <article class="dish-item">
      ${thumb}
      <div class="dish-details">
        <div class="dish-title-row">
          <h4 class="dish-name" title="${safeName}">${safeName}</h4>
          ${popularBadge}
        </div>
        ${category}
        ${desc}
        <div class="dish-price-row">
          ${priceMarkup}
          <a href="/detalhe.html?slug=${encodeURIComponent(restaurantSlug)}" class="button small secondary dish-action">Ver detalhes</a>
        </div>
      </div>
    </article>
  `;
}

function renderDishesContent(restaurant) {
  if (!restaurant) {
    return `
      <div class="dishes-empty">
        <p>Selecione um restaurante para visualizar os pratos do cardápio.</p>
      </div>
    `;
  }

  const isSearchActive = Boolean(state.q);
  const dishes = restaurant.matched_dishes || [];
  const subtitle = isSearchActive
    ? `Pratos correspondentes a “${state.q}” (${dishes.length})`
    : `Pratos mais pedidos e em destaque`;

  if (!dishes.length) {
    return `
      <div class="dishes-panel-head">
        <h3>${restaurant.name}</h3>
        <p>${subtitle}</p>
      </div>
      <div class="dishes-empty">
        <p>Nenhum prato deste restaurante correspondeu à pesquisa.</p>
        <a href="/detalhe.html?slug=${encodeURIComponent(restaurant.slug)}" class="button secondary small">Ver cardápio completo</a>
      </div>
    `;
  }

  return `
    <div class="dishes-panel-head">
      <div>
        <h3>${restaurant.name}</h3>
        <p>${subtitle}</p>
      </div>
      <a href="/detalhe.html?slug=${encodeURIComponent(restaurant.slug)}" class="text-button">Ver tudo →</a>
    </div>
    <div class="dishes-list">
      ${dishes.map(d => dishItemMarkup(d, restaurant.slug)).join('')}
    </div>
  `;
}

function renderDishesPanel(restaurant) {
  const panel = $('dishesPanel');
  if (!panel) return;
  panel.innerHTML = renderDishesContent(restaurant);
}

function openBottomSheet(restaurant) {
  const sheet = $('dishBottomSheet');
  const header = $('bottomSheetHeaderContent');
  const body = $('bottomSheetBody');
  if (!sheet || !header || !body || !restaurant) return;

  const isSearchActive = Boolean(state.q);
  const dishes = restaurant.matched_dishes || [];
  const subtitle = isSearchActive
    ? `Pratos correspondentes a “${state.q}” (${dishes.length})`
    : `Pratos mais pedidos do cardápio`;

  header.innerHTML = `
    <h3 style="margin:0;font-size:17px;color:var(--forest)">${restaurant.name}</h3>
    <small style="color:var(--muted)">${subtitle}</small>
  `;
  body.innerHTML = dishes.length
    ? `<div class="dishes-list">${dishes.map(d => dishItemMarkup(d, restaurant.slug)).join('')}</div>`
    : `<div class="dishes-empty"><p>Nenhum prato correspondeu à pesquisa.</p></div>`;

  sheet.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeBottomSheet() {
  const sheet = $('dishBottomSheet');
  if (sheet) sheet.hidden = true;
  document.body.style.overflow = '';
}

function selectRestaurant(restaurant) {
  if (!restaurant) return;
  state.selectedRestaurantId = restaurant.id;
  document.querySelectorAll('.card').forEach(c => {
    c.classList.toggle('selected', c.dataset.restaurantId === restaurant.id);
  });

  if (window.innerWidth <= 800) {
    openBottomSheet(restaurant);
  } else {
    renderDishesPanel(restaurant);
  }
}

function card(item) {
  const article = el('article', `card ${item.id === state.selectedRestaurantId ? 'selected' : ''}`);
  article.setAttribute('data-restaurant-id', item.id);

  const hasDistance = Boolean(state.origin) && item.distance_km !== null && item.distance_km !== undefined;
  const proximity = hasDistance ? getProximityColors(item.distance_km) : null;
  if (proximity) {
    article.classList.add('has-proximity');
    article.style.setProperty('--proximity-color', proximity.solidBg);
  }

  const cover = el('div', 'card-cover');
  if (item.cover_url) {
    const img = el('img');
    img.src = item.cover_url; img.alt = `Foto de ${item.name}`; img.loading = 'lazy';
    cover.append(img);
  } else cover.append('⌖');
  const status = item.open_now === true ? ['open', 'Aberto agora'] : item.open_now === false ? ['closed', 'Fechado agora'] : ['unknown', 'Horário não informado'];
  cover.append(el('span', `status-tag ${status[0]}`, status[1]));
  if (hasDistance) {
    const distTag = el('span', 'distance-tag', `~${formatDistanceKm(item.distance_km)}`);
    distTag.style.background = proximity.gradientBg;
    cover.append(distTag);
  }

  const body = el('div', 'card-body');
  const headRow = el('div', 'card-head-row');
  const titles = el('div', 'card-titles');

  const nameRow = el('div', 'card-name-row');
  nameRow.append(el('h2', '', item.name));
  if (item.pulse) {
    const pBadge = el('span', 'pulse-badge', item.pulse.label);
    pBadge.style.backgroundColor = item.pulse.bg_color;
    pBadge.style.color = item.pulse.color;
    pBadge.style.borderColor = item.pulse.border_color;
    nameRow.append(pBadge);

    if (item.pulse.ipr_badge) {
      nameRow.append(el('span', 'pulse-ipr-badge', item.pulse.ipr_badge));
    }
  }
  const rCount = Number(item.rating_count || 0);
  const rAvg = item.rating_avg !== null && item.rating_avg !== undefined ? Number(item.rating_avg) : null;
  const rBandKey = item.rating_band?.key || 'none';
  const ratingBadge = el('span', `rating-pill rating-band-${rBandKey}`);
  if (rCount > 0 && rAvg !== null) {
    ratingBadge.innerHTML = `${rAvg.toFixed(1).replace('.', ',')} <span class="rating-count">(${rCount})</span>`;
    ratingBadge.title = `Nota média FIFO-10 do restaurante: ${rAvg.toFixed(1)} de 5 (${rCount} avaliação(ões))`;
  } else {
    ratingBadge.textContent = 'Sem avaliações';
  }
  nameRow.append(ratingBadge);
  if (Number(item.service_rating_count || 0) > 0 && item.service_rating_avg !== null) {
    const sAvg = Number(item.service_rating_avg);
    const sBadge = el('span', `rating-pill rating-pill-sm rating-band-${item.service_rating_band?.key || 'none'}`);
    sBadge.innerHTML = `Atend. ${sAvg.toFixed(1).replace('.', ',')} <span class="rating-count">(${item.service_rating_count})</span>`;
    nameRow.append(sBadge);
  }
  titles.append(nameRow);

  const place = [item.neighborhood, item.city, item.country_code].filter(Boolean).join(' · ');
  titles.append(el('p', 'card-place', place || 'Localização não informada'));
  headRow.append(titles);
  if (hasDistance) {
    const etaMins = estimateTravelMinutes(item.distance_km);
    const etaStr = formatDurationDHM(etaMins);
    const labelText = item.distance_km <= 100
      ? `~${etaStr} ${getOriginShortLabel()}`
      : `~${etaStr} · ${item.country_code || item.city || formatDistanceKm(item.distance_km)}`;
    const etaBadge = el('span', 'card-eta', labelText);
    etaBadge.style.background = proximity.softBg;
    etaBadge.style.borderColor = proximity.borderColor;
    etaBadge.style.color = proximity.textColor;
    headRow.append(etaBadge);
  }
  body.append(headRow);

  // Bloco Restaurant Pulse com visual inspirado na referência
  if (item.pulse) {
    const pulseBlock = el('div', 'card-pulse-block');
    const scarcityRow = el('div', 'pulse-scarcity-row');
    const scarcitySpan = el('span', `pulse-scarcity ${item.pulse.scarcity_level || 'available'}`, item.pulse.scarcity_message);
    scarcityRow.append(scarcitySpan);

    const liveSpan = el('span', 'pulse-live-indicator');
    liveSpan.innerHTML = '<span class="pulse-live-dot"></span> Ao vivo';
    scarcityRow.append(liveSpan);
    pulseBlock.append(scarcityRow);

    const track = el('div', 'pulse-progress-track');
    const bar = el('div', 'pulse-progress-bar');
    bar.style.width = `${Math.max(4, Math.min(100, item.pulse.occupancy_rate || 0))}%`;
    bar.style.backgroundColor = item.pulse.color || '#157f3d';
    track.append(bar);
    pulseBlock.append(track);

    const occRow = el('div', 'pulse-occupancy-row');
    occRow.append(el('span', 'pulse-occupancy-text', `${item.pulse.occupancy_rate ?? 0}% de ocupação`));
    occRow.append(el('span', 'pulse-iod-type', `IOD ${item.pulse.query_time ? 'Projetado' : 'Atual'}`));
    pulseBlock.append(occRow);

    body.append(pulseBlock);
  }

  if (item.matched_dish_count > 0) {
    const dishBadge = el('div', 'card-dish-badge', `🍽️ ${item.matched_dish_count} ${item.matched_dish_count === 1 ? 'prato encontrado' : 'pratos encontrados'} no cardápio`);
    body.append(dishBadge);
  }

  if (item.price_range) body.append(el('span', 'price', '$'.repeat(item.price_range)));

  const footer = el('div', 'card-footer');
  const tags = el('div', 'card-tags');
  if (item.cuisines && item.cuisines.length) {
    for (const name of item.cuisines) tags.append(el('span', '', name));
  }
  if (Number(item.accepts_corporate_events || 0) === 1) tags.append(el('span', '', '🏢 Corporativo'));
  if (Number(item.accepts_birthday_events || 0) === 1) tags.append(el('span', '', '🎂 Aniversários'));
  if (Number(item.events_max_capacity || 0) > 0) tags.append(el('span', '', `👥 até ${item.events_max_capacity}`));
  if (item.dedicated_waiter_available) tags.append(el('span', '', '⭐ Garçom Exclusivo'));
  if (Array.isArray(item.amenity_keys) && item.amenity_keys.includes('kids_area')) tags.append(el('span', '', '🧸 Kids'));
  if (Array.isArray(item.amenity_keys) && item.amenity_keys.includes('pet_friendly')) tags.append(el('span', '', '🐾 Pets'));
  footer.append(tags);

  const actions = el('div', 'card-actions');
  const button = el('a', 'button secondary card-detail-button', 'Ver detalhes');
  button.href = `/detalhe.html?slug=${encodeURIComponent(item.slug)}`;
  const reserveButton = el('a', 'button card-reserve-button', 'Reservar no Mapa →');
  reserveButton.href = `/reserva.html?slug=${encodeURIComponent(item.slug)}`;
  actions.append(button, reserveButton);
  footer.append(actions);
  body.append(footer);
  article.append(cover, body);

  article.addEventListener('click', e => {
    if (e.target.closest('a')) return;
    selectRestaurant(item);
  });

  return article;
}

async function load(refreshFilters = true) {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.city) params.set('city', state.city);
  if (state.neighborhood) params.set('neighborhood', state.neighborhood);
  if (state.pulse) params.set('pulse', state.pulse);
  if (state.eventType) params.set('event_type', state.eventType);
  if (state.minEventCap) params.set('min_event_capacity', state.minEventCap);
  if (state.dedicatedWaiter) params.set('dedicated_waiter', '1');
  if (state.kidsArea) params.set('kids_area', '1');
  if (state.petFriendly) params.set('pet_friendly', '1');
  if (state.sort) params.set('sort', state.sort);
  if (state.cuisines.size) params.set('cuisines', [...state.cuisines].join(','));
  if (state.origin) {
    params.set('lat', state.origin.lat);
    params.set('lng', state.origin.lng);
    if (state.radiusKm) params.set('radius_km', state.radiusKm);
  }
  try {
    const response = await fetch(`/api/public/restaurants?${params}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Não foi possível buscar os restaurantes.');
    notice('');
    if (refreshFilters) renderFilters(data.filters);
    else fillSelect($('filterNeighborhood'), data.filters.neighborhoods, state.neighborhood);
    renderResults(data);
  } catch (error) { notice(error.message); }
}

function renderFilters(filters) {
  fillSelect($('filterCity'), filters.cities, state.city);
  fillSelect($('filterNeighborhood'), filters.neighborhoods, state.neighborhood);
  const chips = $('cuisineChips');
  chips.replaceChildren();
  for (const cuisine of filters.cuisines) {
    cuisineNameBySlug.set(cuisine.slug, cuisine.name);
    const chip = el('button', 'chip', cuisine.name);
    chip.type = 'button'; chip.setAttribute('aria-pressed', String(state.cuisines.has(cuisine.slug)));
    chip.addEventListener('click', () => {
      if (state.cuisines.has(cuisine.slug)) state.cuisines.delete(cuisine.slug); else state.cuisines.add(cuisine.slug);
      chip.setAttribute('aria-pressed', String(state.cuisines.has(cuisine.slug)));
      updateActiveFiltersUi();
      load(false);
    });
    chips.append(chip);
  }
  updateActiveFiltersUi();
}

function renderResults(data) {
  currentRestaurants = data.restaurants || [];
  $('resultCount').textContent = data.total === 1 ? '1 restaurante encontrado' : `${data.total} restaurantes encontrados`;
  const list = $('results');
  list.replaceChildren();

  if (!currentRestaurants.length) {
    list.append(el('p', 'empty', 'Nenhum restaurante ou prato encontrado. Tente outros termos de busca ou filtros.'));
    renderDishesPanel(null);
    syncRestaurantsMap([]);
    return;
  }

  if (!currentRestaurants.some(r => r.id === state.selectedRestaurantId)) {
    state.selectedRestaurantId = currentRestaurants[0].id;
  }

  for (const item of currentRestaurants) list.append(card(item));

  const selected = currentRestaurants.find(r => r.id === state.selectedRestaurantId) || currentRestaurants[0];
  renderDishesPanel(selected);
  syncRestaurantsMap(currentRestaurants);
}

$('toggleFiltersBtn')?.addEventListener('click', () => setFiltersOpen(!filtersOpen));
$('closeFiltersBtn')?.addEventListener('click', () => setFiltersOpen(false));
$('clearFiltersBtn')?.addEventListener('click', clearAllFilters);
$('searchText').addEventListener('input', event => {
  clearTimeout(timer);
  timer = setTimeout(() => { state.q = event.target.value.trim(); load(false); }, 250);
});
$('filterCity').addEventListener('change', event => { state.city = event.target.value; state.neighborhood = ''; updateActiveFiltersUi(); load(false); });
$('filterNeighborhood').addEventListener('change', event => { state.neighborhood = event.target.value; updateActiveFiltersUi(); load(false); });
$('filterPulse')?.addEventListener('change', event => { state.pulse = event.target.value; updateActiveFiltersUi(); load(false); });
$('filterEventType')?.addEventListener('change', event => { state.eventType = event.target.value; updateActiveFiltersUi(); load(false); });
$('filterMinEventCap')?.addEventListener('change', event => { state.minEventCap = event.target.value; updateActiveFiltersUi(); load(false); });
$('filterDedicatedWaiter')?.addEventListener('change', event => { state.dedicatedWaiter = Boolean(event.target.checked); updateActiveFiltersUi(); load(false); });
$('filterKidsArea')?.addEventListener('change', event => { state.kidsArea = Boolean(event.target.checked); updateActiveFiltersUi(); load(false); });
$('filterPetFriendly')?.addEventListener('change', event => { state.petFriendly = Boolean(event.target.checked); updateActiveFiltersUi(); load(false); });
$('filterSort')?.addEventListener('change', event => { state.sort = event.target.value; load(false); });
$('nearMe').addEventListener('click', async () => {
  if (state.origin) {
    state.origin = null;
    state.radiusKm = '';
    setSessionOriginOverride({ type: 'none' });
    updateLocationContextUi();
    updateActiveFiltersUi();
    load(false);
    return;
  }
  if (!navigator.geolocation) { notice('Seu navegador não permite obter a localização.'); return; }
  const gps = await requestBrowserGps();
  if (!gps) {
    notice('Permita o acesso à localização ou configure sua Home na sua conta.');
    return;
  }
  clearSessionOriginOverride();
  state.origin = gps;
  notice('');
  updateLocationContextUi();
  updateActiveFiltersUi();
  load(false);
});
$('originSelector')?.addEventListener('change', async event => {
  const val = event.target.value;
  if (val === 'none') {
    state.origin = null;
    state.radiusKm = '';
    setSessionOriginOverride({ type: 'none' });
    updateLocationContextUi();
    updateActiveFiltersUi();
    load(false);
    return;
  }
  if (val === 'gps') {
    const gps = await requestBrowserGps();
    if (!gps) {
      notice('Não foi possível obter o GPS. Verifique a permissão no navegador.');
      updateLocationContextUi();
      return;
    }
    setSessionOriginOverride({ type: 'gps' });
    state.origin = gps;
    notice('');
    updateLocationContextUi();
    updateActiveFiltersUi();
    load(false);
    return;
  }
  if (val === 'home' && state.savedLocations.home) {
    state.origin = state.savedLocations.home;
    setSessionOriginOverride(state.origin);
    notice('');
    updateLocationContextUi();
    updateActiveFiltersUi();
    load(false);
    return;
  }
  if (val.startsWith('travel:')) {
    const tid = val.slice(7);
    const found = (state.savedLocations.travels || []).find(t => t.id === tid);
    if (found) {
      state.origin = found;
      setSessionOriginOverride(found);
      notice('');
      updateLocationContextUi();
      updateActiveFiltersUi();
      load(false);
    }
  }
});
$('filterRadius')?.addEventListener('change', event => {
  state.radiusKm = event.target.value;
  updateActiveFiltersUi();
  if (state.origin) load(false);
});

$('bottomSheetClose')?.addEventListener('click', closeBottomSheet);
$('bottomSheetBackdrop')?.addEventListener('click', closeBottomSheet);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeBottomSheet(); });

window.addEventListener('resize', () => {
  if (window.innerWidth > 800) {
    closeBottomSheet();
    const selected = currentRestaurants.find(r => r.id === state.selectedRestaurantId) || currentRestaurants[0];
    if (selected) renderDishesPanel(selected);
  }
});

/* Map Functionality */
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function ensureRestaurantsMap(validRestaurants) {
  const mapContainer = $('restaurantsMap');
  if (!mapContainer) return false;
  if (globalMapReady && globalMapComponent?.map) return true;
  if (globalMapInitPromise) return globalMapInitPromise;

  globalMapInitPromise = (async () => {
    globalMapComponent = new RestaurantLocationMap(mapContainer, {
      mode: 'MULTI_MARKER',
      scrollWheelZoom: false
    });
    const initLat = state.origin?.lat ?? (validRestaurants.length ? Number(validRestaurants[0].lat) : null);
    const initLng = state.origin?.lng ?? (validRestaurants.length ? Number(validRestaurants[0].lng) : null);
    const ok = await globalMapComponent.init({
      lat: initLat,
      lng: initLng,
      zoom: initLat !== null ? 13 : 12,
      countryCode: state.origin?.countryCode || validRestaurants[0]?.country_code || 'BR'
    });
    globalMapReady = Boolean(ok && globalMapComponent.map);
    return globalMapReady;
  })();

  return globalMapInitPromise;
}

async function syncRestaurantsMap(restaurants = currentRestaurants) {
  const mapContainer = $('restaurantsMap');
  if (!mapContainer) return;

  try {
    const validRestaurants = (restaurants || []).filter(
      r => r.lat !== null && r.lat !== undefined && r.lat !== '' &&
           r.lng !== null && r.lng !== undefined && r.lng !== '' &&
           Number.isFinite(Number(r.lat)) && Number.isFinite(Number(r.lng))
    );

    const badge = $('mapBadgeCount');
    if (badge) {
      badge.textContent = `${validRestaurants.length} ${validRestaurants.length === 1 ? 'restaurante no mapa' : 'restaurantes no mapa'}`;
    }

    const ok = await ensureRestaurantsMap(validRestaurants);
    if (!ok || !globalMapComponent?.map) return;

    globalMapComponent.clearAuxiliaryLayers();

    if (validRestaurants.length) {
      globalMapComponent.setMarkers(validRestaurants, {
        createIcon: (item) => {
          const hasDist = Boolean(state.origin) && item.distance_km !== null && item.distance_km !== undefined;
          const pinStyle = hasDist ? ` style="background:${getProximityColors(item.distance_km).pinColor}"` : '';
          return window.L.divIcon({
            className: 'map-custom-pin',
            html: `<div class="map-marker-pin"${pinStyle}></div>`,
            iconSize: [32, 32],
            iconAnchor: [16, 32],
            popupAnchor: [0, -32]
          });
        },
        createPopupHtml: (item) => {
          const coverHtml = item.cover_url
            ? `<img src="${escapeHtml(item.cover_url)}" alt="${escapeHtml(item.name)}">`
            : '<span>⌖</span>';

          const status = item.open_now === true
            ? '<span class="status-tag open" style="position:static;font-size:10.5px;padding:2px 8px">Aberto</span>'
            : item.open_now === false
            ? '<span class="status-tag closed" style="position:static;font-size:10.5px;padding:2px 8px">Fechado</span>'
            : '';

          const place = [item.neighborhood, item.city, item.country_code].filter(Boolean).join(' · ') || 'Localização não informada';
          const hasDist = Boolean(state.origin) && item.distance_km !== null && item.distance_km !== undefined;
          const distHtml = hasDist
            ? `<p class="map-popup-place" style="font-weight:700;color:${getProximityColors(item.distance_km).textColor}">🚗 ~${escapeHtml(formatDurationDHM(estimateTravelMinutes(item.distance_km)))} · ~${escapeHtml(formatDistanceKm(item.distance_km))}</p>`
            : '';

          const cuisinesHtml = (item.cuisines || [])
            .slice(0, 3)
            .map(c => `<span class="map-popup-tag">${escapeHtml(c)}</span>`)
            .join('');

          return `
            <div class="map-popup-card">
              <div class="map-popup-cover">
                ${coverHtml}
                ${status ? `<div class="map-popup-badge">${status}</div>` : ''}
              </div>
              <div class="map-popup-body">
                <h4 class="map-popup-title">${escapeHtml(item.name)}</h4>
                <p class="map-popup-place">📍 ${escapeHtml(place)}</p>
                ${distHtml}
                ${cuisinesHtml ? `<div class="map-popup-cuisines">${cuisinesHtml}</div>` : ''}
                <a href="/detalhe.html?slug=${encodeURIComponent(item.slug)}" class="map-popup-btn">Ver detalhes →</a>
              </div>
            </div>
          `;
        }
      });
    } else if (globalMapComponent.markerGroup) {
      globalMapComponent.map.removeLayer(globalMapComponent.markerGroup);
      globalMapComponent.markerGroup = null;
    }

    if (state.origin && window.L) {
      const originEmoji = state.origin.type === 'home' ? '🏠' : (state.origin.type === 'travel' ? '✈️' : '👤');
      const originIcon = window.L.divIcon({
        html: `<div style="background:#0F2A26;color:#fff;border-radius:50%;width:30px;height:30px;display:flex;align-items:center;justify-content:center;font-size:15px;border:2.5px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35)">${originEmoji}</div>`,
        className: '',
        iconSize: [30, 30],
        iconAnchor: [15, 15]
      });
      const originMarker = window.L.marker([state.origin.lat, state.origin.lng], { icon: originIcon })
        .bindPopup(`<b>Origem ativa</b><br>${escapeHtml(state.origin.label)}`);
      globalMapComponent.addAuxiliaryLayer(originMarker);

      const nearby = validRestaurants.filter(r => r.distance_km !== null && r.distance_km !== undefined && r.distance_km <= 100);
      if (nearby.length > 0) {
        const bounds = window.L.latLngBounds([[state.origin.lat, state.origin.lng], ...nearby.map(r => [Number(r.lat), Number(r.lng)])]);
        globalMapComponent.map.fitBounds(bounds.pad(0.18));
      } else if (!validRestaurants.length) {
        globalMapComponent.setView(state.origin.lat, state.origin.lng, 12);
      }
    }

    setTimeout(() => globalMapComponent?.invalidateSize(), 250);
  } catch (err) {
    console.error('Erro ao inicializar o mapa:', err);
    if ($('mapBadgeCount')) $('mapBadgeCount').textContent = 'Erro ao carregar';
  }
}

// Botão 'Mapa' na barra de navegação inferior
$('btnNavMap')?.addEventListener('click', () => {
  const mapSec = $('mapSection');
  if (mapSec) {
    mapSec.scrollIntoView({ behavior: 'smooth' });
    if (globalMapComponent) {
      setTimeout(() => globalMapComponent.invalidateSize(), 300);
    }
  }
});

async function bootstrapDiscover() {
  updateLocationContextUi();
  await load();
  const resolved = await resolveUserOrigin({ autoRequestGps: true });
  state.savedLocations = resolved.saved || state.savedLocations;
  if (resolved.origin) {
    state.origin = resolved.origin;
    updateLocationContextUi();
    await load(false);
  } else {
    updateLocationContextUi();
  }
}

window.addEventListener('customer-auth:changed', async () => {
  const saved = await fetchSavedCustomerLocations();
  state.savedLocations = saved;
  if (!state.origin) {
    const resolved = await resolveUserOrigin({ autoRequestGps: false });
    if (resolved.origin) {
      state.origin = resolved.origin;
      updateLocationContextUi();
      load(false);
      return;
    }
  }
  updateLocationContextUi();
});

aiConcierge = createAiConcierge({
  triggerBtn: $('voiceAiBtn'),
  modal: $('aiConciergeModal'),
  backdrop: $('aiConciergeBackdrop'),
  closeBtn: $('aiConciergeClose'),
  resetBtn: $('aiConciergeReset'),
  subtitleEl: $('aiConciergeSubtitle'),
  messagesEl: $('aiConciergeMessages'),
  voiceBannerEl: $('aiVoiceBanner'),
  voiceStatusTextEl: $('aiVoiceStatusText'),
  voiceCancelBtn: $('aiVoiceCancelBtn'),
  formEl: $('aiConciergeForm'),
  inputEl: $('aiChatInput'),
  micBtn: $('aiChatMicBtn'),
  sendBtn: $('aiChatSendBtn'),
  formatDistanceKm,
  getContext: () => ({
    origin: state.origin,
    activeFilters: {
      q: state.q,
      city: state.city,
      neighborhood: state.neighborhood,
      pulse: state.pulse,
      cuisines: [...state.cuisines],
      radiusKm: state.radiusKm
    },
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Asuncion'
  }),
  onApplyFilters: filters => {
    if (!filters) return;
    state.q = filters.q || '';
    state.city = filters.city || '';
    state.neighborhood = filters.neighborhood || '';
    state.pulse = filters.pulse || '';
    state.radiusKm = state.origin && filters.radius_km ? String(filters.radius_km) : '';
    state.cuisines = new Set(Array.isArray(filters.cuisines) ? filters.cuisines : []);
    if ($('searchText')) $('searchText').value = state.q;
    if ($('filterCity')) $('filterCity').value = state.city;
    if ($('filterNeighborhood')) $('filterNeighborhood').value = state.neighborhood;
    if ($('filterPulse')) $('filterPulse').value = state.pulse;
    if ($('filterRadius')) $('filterRadius').value = state.radiusKm;
    $('cuisineChips')?.querySelectorAll('.chip').forEach(chip => {
      const slug = [...cuisineNameBySlug.entries()].find(([, name]) => name === chip.textContent)?.[0];
      chip.setAttribute('aria-pressed', String(Boolean(slug && state.cuisines.has(slug))));
    });
    updateActiveFiltersUi();
    load(false);
    $('searchPanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  onSelectRestaurant: item => {
    const existing = currentRestaurants.find(r => r.slug === item.slug || r.id === item.id) || item;
    selectRestaurant(existing);
    const cardEl = document.querySelector(`.card[data-restaurant-id="${existing.id}"]`);
    if (cardEl) cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },
  onFocusOnMap: item => {
    const mapSec = $('mapSection');
    if (mapSec) mapSec.scrollIntoView({ behavior: 'smooth' });
    if (globalMapComponent?.map && Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lng))) {
      setTimeout(() => {
        globalMapComponent.invalidateSize();
        globalMapComponent.setView(Number(item.lat), Number(item.lng), 15);
      }, 320);
    }
  }
});

bootstrapDiscover();
