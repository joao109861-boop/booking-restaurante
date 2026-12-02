const $ = id => document.getElementById(id);
const state = { q: '', city: '', neighborhood: '', cuisines: new Set(), pulse: '', origin: null, selectedRestaurantId: null };
let currentRestaurants = [];
let timer;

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

function getEtaMinutes(item) {
  if (item.distance_km !== null && item.distance_km !== undefined) {
    return Math.max(3, Math.round(item.distance_km * 2.2));
  }
  let hash = 0;
  const str = item.name || item.slug || 'restaurante';
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) % 1000;
  return 12 + (hash % 16);
}

function formatCurrency(price) {
  return `₲ ${Number(price || 0).toLocaleString('pt-BR')}`;
}

function dishItemMarkup(dish, restaurantSlug) {
  const thumb = dish.image_url
    ? `<div class="dish-thumb"><img src="${dish.image_url}" alt="${dish.name}"></div>`
    : `<div class="dish-thumb">🍽️</div>`;
  const isPopular = dish.sales_count && Number(dish.sales_count) > 0;
  const popularBadge = isPopular ? `<span class="dish-badge-popular">🔥 Mais pedido</span>` : '';
  const desc = dish.description ? `<p class="dish-desc">${dish.description}</p>` : '';
  const category = dish.category_name ? `<span class="dish-category">${dish.category_name}</span>` : '';

  return `
    <article class="dish-item">
      ${thumb}
      <div class="dish-details">
        <div class="dish-title-row">
          <h4 class="dish-name" title="${dish.name}">${dish.name}</h4>
          ${popularBadge}
        </div>
        ${category}
        ${desc}
        <div class="dish-price-row">
          <span class="dish-price">${formatCurrency(dish.price)}</span>
          <a href="/detalhe.html?slug=${encodeURIComponent(restaurantSlug)}" class="button small secondary dish-action">Pedir / Detalhes</a>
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

  const cover = el('div', 'card-cover');
  if (item.cover_url) {
    const img = el('img');
    img.src = item.cover_url; img.alt = `Foto de ${item.name}`; img.loading = 'lazy';
    cover.append(img);
  } else cover.append('⌖');
  const status = item.open_now === true ? ['open', 'Aberto agora'] : item.open_now === false ? ['closed', 'Fechado agora'] : ['unknown', 'Horário não informado'];
  cover.append(el('span', `status-tag ${status[0]}`, status[1]));
  if (item.distance_km !== null && item.distance_km !== undefined) cover.append(el('span', 'distance-tag', `${item.distance_km.toLocaleString('pt-BR')} km`));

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
  titles.append(nameRow);

  const place = [item.neighborhood, item.city].filter(Boolean).join(' · ');
  titles.append(el('p', 'card-place', place || 'Localização não informada'));
  headRow.append(titles);
  const eta = getEtaMinutes(item);
  headRow.append(el('span', 'card-eta', `${eta} Min de você`));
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
  footer.append(tags);

  const button = el('a', 'button secondary card-detail-button', 'Ver detalhes');
  button.href = `/detalhe.html?slug=${encodeURIComponent(item.slug)}`;
  footer.append(button);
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
  if (state.cuisines.size) params.set('cuisines', [...state.cuisines].join(','));
  if (state.origin) { params.set('lat', state.origin.lat); params.set('lng', state.origin.lng); }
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
    const chip = el('button', 'chip', cuisine.name);
    chip.type = 'button'; chip.setAttribute('aria-pressed', String(state.cuisines.has(cuisine.slug)));
    chip.addEventListener('click', () => {
      if (state.cuisines.has(cuisine.slug)) state.cuisines.delete(cuisine.slug); else state.cuisines.add(cuisine.slug);
      chip.setAttribute('aria-pressed', String(state.cuisines.has(cuisine.slug)));
      load(false);
    });
    chips.append(chip);
  }
}

function renderResults(data) {
  currentRestaurants = data.restaurants || [];
  $('resultCount').textContent = data.total === 1 ? '1 restaurante encontrado' : `${data.total} restaurantes encontrados`;
  const list = $('results');
  list.replaceChildren();

  if (!currentRestaurants.length) {
    list.append(el('p', 'empty', 'Nenhum restaurante ou prato encontrado. Tente outros termos de busca ou filtros.'));
    renderDishesPanel(null);
    return;
  }

  if (!currentRestaurants.some(r => r.id === state.selectedRestaurantId)) {
    state.selectedRestaurantId = currentRestaurants[0].id;
  }

  for (const item of currentRestaurants) list.append(card(item));

  const selected = currentRestaurants.find(r => r.id === state.selectedRestaurantId) || currentRestaurants[0];
  renderDishesPanel(selected);
}

$('searchText').addEventListener('input', event => {
  clearTimeout(timer);
  timer = setTimeout(() => { state.q = event.target.value.trim(); load(false); }, 250);
});
$('filterCity').addEventListener('change', event => { state.city = event.target.value; state.neighborhood = ''; load(false); });
$('filterNeighborhood').addEventListener('change', event => { state.neighborhood = event.target.value; load(false); });
$('filterPulse')?.addEventListener('change', event => { state.pulse = event.target.value; load(false); });
$('nearMe').addEventListener('click', event => {
  const button = event.currentTarget;
  if (state.origin) { state.origin = null; button.setAttribute('aria-pressed', 'false'); load(false); return; }
  if (!navigator.geolocation) { notice('Seu navegador não permite obter a localização.'); return; }
  navigator.geolocation.getCurrentPosition(position => {
    state.origin = { lat: position.coords.latitude, lng: position.coords.longitude };
    button.setAttribute('aria-pressed', 'true'); load(false);
  }, () => notice('Permita o acesso à localização para ver a distância até os restaurantes.'));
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
let globalMap = null;

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function initRestaurantsMap() {
  const mapContainer = $('restaurantsMap');
  if (!mapContainer || typeof L === 'undefined') return;

  try {
    // Buscar todos os restaurantes cadastrados (estático no mapa)
    const res = await fetch('/api/public/restaurants');
    const data = await res.json();
    const restaurants = data.restaurants || [];

    const validRestaurants = restaurants.filter(
      r => Number.isFinite(r.lat) && Number.isFinite(r.lng)
    );

    const badge = $('mapBadgeCount');
    if (badge) {
      badge.textContent = `${validRestaurants.length} ${validRestaurants.length === 1 ? 'restaurante no mapa' : 'restaurantes no mapa'}`;
    }

    if (!validRestaurants.length) {
      mapContainer.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--muted);font-weight:600">Nenhum restaurante com localização cadastrada.</div>';
      return;
    }

    const initialLat = validRestaurants[0].lat;
    const initialLng = validRestaurants[0].lng;

    globalMap = L.map('restaurantsMap', {
      scrollWheelZoom: false
    }).setView([initialLat, initialLng], 13);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(globalMap);

    const markerGroup = L.featureGroup().addTo(globalMap);

    const customPinIcon = L.divIcon({
      className: 'map-custom-pin',
      html: '<div class="map-marker-pin"></div>',
      iconSize: [32, 32],
      iconAnchor: [16, 32],
      popupAnchor: [0, -32]
    });

    for (const item of validRestaurants) {
      const marker = L.marker([item.lat, item.lng], { icon: customPinIcon });

      const coverHtml = item.cover_url
        ? `<img src="${escapeHtml(item.cover_url)}" alt="${escapeHtml(item.name)}">`
        : '<span>⌖</span>';

      const status = item.open_now === true
        ? '<span class="status-tag open" style="position:static;font-size:10.5px;padding:2px 8px">Aberto</span>'
        : item.open_now === false
        ? '<span class="status-tag closed" style="position:static;font-size:10.5px;padding:2px 8px">Fechado</span>'
        : '';

      const place = [item.neighborhood, item.city].filter(Boolean).join(' · ') || 'Localização não informada';

      const cuisinesHtml = (item.cuisines || [])
        .slice(0, 3)
        .map(c => `<span class="map-popup-tag">${escapeHtml(c)}</span>`)
        .join('');

      const popupHtml = `
        <div class="map-popup-card">
          <div class="map-popup-cover">
            ${coverHtml}
            ${status ? `<div class="map-popup-badge">${status}</div>` : ''}
          </div>
          <div class="map-popup-body">
            <h4 class="map-popup-title">${escapeHtml(item.name)}</h4>
            <p class="map-popup-place">📍 ${escapeHtml(place)}</p>
            ${cuisinesHtml ? `<div class="map-popup-cuisines">${cuisinesHtml}</div>` : ''}
            <a href="/detalhe.html?slug=${encodeURIComponent(item.slug)}" class="map-popup-btn">Ver detalhes →</a>
          </div>
        </div>
      `;

      marker.bindPopup(popupHtml, { maxWidth: 280, minWidth: 240 });
      markerGroup.addLayer(marker);
    }

    if (validRestaurants.length > 1) {
      globalMap.fitBounds(markerGroup.getBounds().pad(0.18));
    } else {
      globalMap.setView([validRestaurants[0].lat, validRestaurants[0].lng], 14);
    }

    setTimeout(() => {
      if (globalMap) globalMap.invalidateSize();
    }, 250);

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
    if (globalMap) {
      setTimeout(() => globalMap.invalidateSize(), 300);
    }
  }
});

load();
initRestaurantsMap();
