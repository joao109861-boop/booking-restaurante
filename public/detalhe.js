import { RestaurantLocationMap } from '/components/restaurant-location-map.js';
import {
  calculateDistanceKm,
  estimateTravelMinutes,
  formatDistanceKm,
  formatDurationDHM,
  getProximityColors,
  resolveUserOrigin
} from '/components/user-location-resolver.js';

const $ = id => document.getElementById(id);
const days = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function section(title) {
  const panel = el('section', 'panel');
  panel.append(el('h2', '', title));
  return panel;
}
function notice(message) {
  $('notice').replaceChildren();
  if (message) $('notice').append(el('div', 'notice error', message));
}
function openModal(media) {
  const content = $('mediaModalContent');
  content.replaceChildren();
  const node = el(media.media_type === 'video' ? 'video' : 'img');
  node.src = media.media_url;
  if (media.media_type === 'video') node.controls = true; else node.alt = 'Foto do restaurante';
  content.append(node);
  $('mediaModal').hidden = false;
}
function closeModal() { $('mediaModal').hidden = true; $('mediaModalContent').replaceChildren(); }
function closeOpenWith() { const modal = $('openWithModal'); if (modal) modal.hidden = true; }
function closePizzaConfig() {
  const modal = $('pizzaConfigModal');
  if (modal) modal.hidden = true;
  document.body.style.overflow = '';
}
$('mediaModal').addEventListener('click', event => { if (event.target === $('mediaModal') || event.target.closest('.media-modal-close')) closeModal(); });
$('openWithModal')?.addEventListener('click', event => { if (event.target === $('openWithModal') || event.target.closest('#closeOpenWithModal')) closeOpenWith(); });
$('pizzaConfigModal')?.addEventListener('click', event => { if (event.target === $('pizzaConfigModal') || event.target.closest('#closePizzaConfigModal')) closePizzaConfig(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') { closeModal(); closeOpenWith(); closePizzaConfig(); } });

function gallery(media) {
  const wrap = el('div', 'gallery');
  const shown = media.slice(0, 5);
  shown.forEach((item, index) => {
    const tile = el('button', 'tile'); tile.type = 'button'; tile.setAttribute('aria-label', 'Ampliar mídia');
    const node = el(item.media_type === 'video' ? 'video' : 'img');
    node.src = item.media_url; if (item.media_type === 'video') node.muted = true; else { node.alt = ''; node.loading = 'lazy'; }
    tile.append(node);
    if (index === shown.length - 1 && media.length > shown.length) tile.append(el('span', 'more', `+${media.length - shown.length}`));
    tile.addEventListener('click', () => openModal(item));
    wrap.append(tile);
  });
  return wrap;
}

function hoursPanel(data) {
  const panel = section('Horários de funcionamento');
  const list = el('ul', 'hours-list');
  const todayIndex = (new Date().getDay() + 6) % 7 + 1;
  for (let weekday = 1; weekday <= 7; weekday++) {
    const shifts = data.hours.filter(item => item.weekday === weekday);
    const closed = !shifts.length || shifts.every(item => item.is_closed);
    const text = closed ? (shifts.length ? 'Fechado' : 'Não informado') : shifts.filter(item => !item.is_closed).map(item => `${item.opens_at} – ${item.closes_at}`).join(' · ');
    const li = el('li', weekday === todayIndex ? 'today' : '');
    li.append(el('span', '', days[weekday - 1]), el('span', '', text));
    list.append(li);
  }
  panel.append(list);
  return panel;
}

function formatarTempo(segundos) {
  return formatDurationDHM(Number(segundos) / 60);
}

let currentUserLocation = null;

function openWithApps(data) {
  const modal = $('openWithModal');
  const list = $('openWithOptionsList');
  if (!modal || !list) return;

  const lat = data.lat;
  const lng = data.lng;
  const name = data.name || 'Restaurante';
  const address = [data.address, data.neighborhood, data.city].filter(Boolean).join(', ') || name;

  const gmapsUrl = currentUserLocation
    ? `https://www.google.com/maps/dir/?api=1&origin=${currentUserLocation.lat},${currentUserLocation.lng}&destination=${lat},${lng}&travelmode=driving`
    : `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;

  const apps = [
    {
      name: 'Uber',
      desc: 'Pedir viagem no aplicativo Uber',
      iconClass: 'uber',
      iconText: '🚗',
      url: `https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff[latitude]=${lat}&dropoff[longitude]=${lng}&dropoff[nickname]=${encodeURIComponent(name)}&dropoff[formatted_address]=${encodeURIComponent(address)}`
    },
    {
      name: 'Bolt',
      desc: 'Solicitar motorista pelo Bolt',
      iconClass: 'bolt',
      iconText: '⚡',
      url: `https://bolt.eu/`
    },
    {
      name: 'Muv',
      desc: 'Pedir viagem no Muv (Paraguai)',
      iconClass: 'muv',
      iconText: '🚙',
      url: `https://muvapp.com/`
    },
    {
      name: 'Google Maps',
      desc: 'Navegação GPS e direções no Google Maps',
      iconClass: 'gmaps',
      iconText: '🗺️',
      url: gmapsUrl
    },
    {
      name: 'Waze',
      desc: 'Navegar com rotas no Waze',
      iconClass: 'waze',
      iconText: '🧭',
      url: `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`
    }
  ];

  list.replaceChildren();
  for (const app of apps) {
    const item = el('a', 'open-with-item');
    item.href = app.url;
    item.target = '_blank';
    item.rel = 'noopener noreferrer';

    const icon = el('span', `app-icon ${app.iconClass}`, app.iconText);
    const info = el('div', 'app-info');
    info.append(el('span', 'app-name', app.name));
    info.append(el('span', 'app-desc', app.desc));
    const arrow = el('span', 'app-arrow', '→');

    item.append(icon, info, arrow);
    item.addEventListener('click', closeOpenWith);
    list.append(item);
  }

  modal.hidden = false;
}

function contactPanel(data) {
  const panel = section('Contato e localização');
  const list = el('ul', 'contact-list');
  const place = data.formatted_address || [data.address, data.neighborhood, data.city, data.country].filter(Boolean).join(', ');
  if (place) list.append(el('li', '', `📍 ${place}`));
  if (data.address_reference) list.append(el('li', '', `🧭 Ref.: ${data.address_reference}`));
  if (data.phone) { const li = el('li'); const a = el('a', '', data.phone); a.href = `tel:${data.phone}`; li.append('📞 ', a); list.append(li); }
  if (data.social_url && /^https?:\/\//.test(data.social_url)) { const li = el('li'); const a = el('a', '', 'Rede social'); a.href = data.social_url; a.target = '_blank'; a.rel = 'noopener noreferrer'; li.append('🔗 ', a); list.append(li); }
  const hasCoords = data.lat !== null && data.lng !== null && Number.isFinite(Number(data.lat)) && Number.isFinite(Number(data.lng));
  if (!list.children.length && !hasCoords) return null;
  panel.append(list);

  if (hasCoords) {
    const tempoEl = el('div');
    panel.append(tempoEl);

    const mapContainer = el('div', 'vis-map-container');
    const map = el('div'); map.id = 'detailMap';
    mapContainer.append(map);
    panel.append(mapContainer);

    const openWithBtn = el('button', 'vis-open-maps-btn', '🚗 Abrir com...');
    openWithBtn.type = 'button';
    openWithBtn.addEventListener('click', () => openWithApps(data));
    panel.append(openWithBtn);

    setTimeout(async () => {
      const viewMap = new RestaurantLocationMap(map, {
        mode: 'VIEW',
        scrollWheelZoom: false
      });

      const ok = await viewMap.init({
        lat: Number(data.lat),
        lng: Number(data.lng),
        zoom: 16,
        popupHtml: `<b>${data.name}</b><br>${place || ''}`
      });
      if (!ok || !viewMap.map) return;

      const invalidate = () => viewMap.invalidateSize();
      setTimeout(invalidate, 150);
      setTimeout(invalidate, 450);
      window.addEventListener('resize', invalidate);

      const renderTempoBadge = (text, distanceKm) => {
        const colors = getProximityColors(distanceKm);
        const badge = el('div', 'vis-tempo-estimado', text);
        badge.style.background = colors.softBg;
        badge.style.borderColor = colors.borderColor;
        badge.style.color = colors.textColor;
        tempoEl.replaceChildren(badge);
      };

      const { origin } = await resolveUserOrigin({ autoRequestGps: true });
      if (!origin) return;

      currentUserLocation = { lat: origin.lat, lng: origin.lng };
      const originRef = origin.type === 'gps'
        ? 'de você'
        : `de ${origin.city || origin.shortLabel || origin.label}`;
      const straightKm = calculateDistanceKm(origin.lat, origin.lng, Number(data.lat), Number(data.lng));
      if (straightKm === null) return;

      if (straightKm > 150) {
        const estText = formatDurationDHM(estimateTravelMinutes(straightKm));
        renderTempoBadge(`📍 ~${estText} · ~${formatDistanceKm(straightKm)} ${originRef}`, straightKm);
        return;
      }

      try {
        const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${origin.lng},${origin.lat};${data.lng},${data.lat}?overview=full&geometries=geojson`;
        const rotaRes = await fetch(osrmUrl, { signal: AbortSignal.timeout(6000) });
        const rotaData = await rotaRes.json();
        if (rotaData.routes && rotaData.routes.length > 0 && window.L) {
          const rota = rotaData.routes[0];
          const duracaoSeg = rota.duration;
          const distanciaKm = rota.distance / 1000;
          const coords = rota.geometry.coordinates;
          const latLngs = coords.map(c => [c[1], c[0]]);

          const proximity = getProximityColors(distanciaKm);
          const polyline = window.L.polyline(latLngs, { color: proximity.pinColor, weight: 5, opacity: 0.85 });
          viewMap.addAuxiliaryLayer(polyline);

          const originEmoji = origin.type === 'home' ? '🏠' : (origin.type === 'travel' ? '✈️' : '👤');
          const iconeOrigem = window.L.divIcon({
            html: `<div style="background:${proximity.pinColor};color:white;border-radius:50%;width:28px;height:28px;display:flex;align-items:center;justify-content:center;font-size:14px;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,0.3)">${originEmoji}</div>`,
            className: '',
            iconSize: [28, 28],
            iconAnchor: [14, 14]
          });

          const originMarker = window.L.marker([origin.lat, origin.lng], { icon: iconeOrigem })
            .bindPopup(`<b>${origin.label}</b>`);
          viewMap.addAuxiliaryLayer(originMarker);

          viewMap.map.fitBounds(polyline.getBounds(), { padding: [30, 30] });

          const tempoStr = formatarTempo(duracaoSeg);
          renderTempoBadge(`🚗 ${tempoStr} · ${formatDistanceKm(distanciaKm)} ${originRef}`, distanciaKm);
          return;
        }
      } catch (e) {
        console.warn('Erro ao calcular rota:', e);
      }

      const fallbackText = formatDurationDHM(estimateTravelMinutes(straightKm));
      renderTempoBadge(`🚗 ~${fallbackText} · ~${formatDistanceKm(straightKm)} ${originRef}`, straightKm);
    }, 60);
  }
  return panel;
}

let currentPizzaCatalog = null;
let currentRestaurantData = null;

const pizzaConfigState = {
  step: 1,
  size: null,
  flavors: [],
  flavorCategoryFilter: 'all',
  flavorSearchQuery: '',
  format: null,
  doughStyle: null,
  doughThickness: null,
  doughComposition: null,
  doughFermentation: null,
  crustType: null,
  hasCrustFilling: false,
  crustFillingType: 'salgado',
  crustFilling: null
};

function formatCurrency(amount, currency = 'PYG') {
  return `${Math.round(amount || 0).toLocaleString('pt-BR')} ${currency}`;
}

function calculatePizzaTotal() {
  const currency = currentRestaurantData?.currency_code || 'PYG';
  const base = pizzaConfigState.size ? (pizzaConfigState.size.base_price_pyg || 65000) : 65000;
  let crustExtra = 0;
  if (pizzaConfigState.hasCrustFilling && pizzaConfigState.crustFilling) {
    crustExtra = pizzaConfigState.crustFilling.extra_price_pyg || (pizzaConfigState.crustFillingType === 'doce' ? 18000 : 15000);
  }
  return { total: base + crustExtra, base, crustExtra, currency };
}

function updateFooterSummary() {
  const { total, currency } = calculatePizzaTotal();
  const priceEl = $('configFooterPrice');
  if (priceEl) priceEl.textContent = formatCurrency(total, currency);

  const miniEl = $('configFooterMiniSummary');
  if (miniEl) {
    const sizeName = pizzaConfigState.size?.name || 'Tamanho não escolhido';
    const flavorsCount = pizzaConfigState.flavors.length;
    const maxFlavors = pizzaConfigState.size?.max_flavors || 1;
    const flavorText = flavorsCount === 0 ? 'Nenhum sabor escolhido' : `${flavorsCount}/${maxFlavors} ${flavorsCount === 1 ? 'sabor' : 'sabores'}`;
    const crustText = pizzaConfigState.hasCrustFilling && pizzaConfigState.crustFilling
      ? ` • Borda: ${pizzaConfigState.crustFilling.name}`
      : (pizzaConfigState.crustType ? ` • Borda: ${pizzaConfigState.crustType.name}` : '');
    miniEl.textContent = `${sizeName} • ${flavorText}${crustText}`;
  }

  const prevBtn = $('configPrevBtn');
  const nextBtn = $('configNextBtn');
  const finishBtn = $('configFinishBtn');

  if (prevBtn) prevBtn.style.display = pizzaConfigState.step > 1 ? 'inline-flex' : 'none';

  if (pizzaConfigState.step === 5) {
    if (nextBtn) nextBtn.style.display = 'none';
    if (finishBtn) finishBtn.style.display = 'inline-flex';
  } else {
    if (nextBtn) {
      nextBtn.style.display = 'inline-flex';
      const nextLabels = {
        1: 'Avançar para Sabores →',
        2: 'Avançar para Massa & Formato →',
        3: 'Avançar para Borda →',
        4: 'Ver Resumo da Pizza →'
      };
      nextBtn.textContent = nextLabels[pizzaConfigState.step] || 'Avançar →';

      if (pizzaConfigState.step === 2 && pizzaConfigState.flavors.length === 0) {
        nextBtn.disabled = true;
        nextBtn.title = 'Selecione ao menos 1 sabor para prosseguir';
      } else {
        nextBtn.disabled = false;
        nextBtn.title = '';
      }
    }
    if (finishBtn) finishBtn.style.display = 'none';
  }

  const stepperBtns = document.querySelectorAll('#configStepper .step-btn');
  stepperBtns.forEach(btn => {
    const s = Number(btn.getAttribute('data-step'));
    btn.classList.toggle('active', s === pizzaConfigState.step);
    btn.classList.toggle('completed', s < pizzaConfigState.step);
  });
}

function goToStep(stepNumber) {
  if (stepNumber < 1 || stepNumber > 5) return;
  if (stepNumber > 2 && pizzaConfigState.flavors.length === 0) {
    notice('Por favor, selecione ao menos um sabor no Passo 2 antes de avançar.');
    return;
  }
  pizzaConfigState.step = stepNumber;
  renderStepContent(stepNumber);
  updateFooterSummary();
  const bodyEl = $('pizzaConfigBody');
  if (bodyEl) bodyEl.scrollTop = 0;
}

function renderStepContent(step) {
  const container = $('pizzaConfigBody');
  if (!container) return;
  container.replaceChildren();

  if (step === 1) renderSizeStep(container);
  else if (step === 2) renderFlavorsStep(container);
  else if (step === 3) renderDoughStep(container);
  else if (step === 4) renderCrustStep(container);
  else if (step === 5) renderSummaryStep(container);
}

function renderSizeStep(container) {
  const wrap = el('div', 'config-step-pane');
  const head = el('div', 'config-pane-head');
  head.append(el('h3', '', '1. Escolha o Tamanho da Pizza'));
  head.append(el('p', 'step-desc', 'Selecione a quantidade de fatias. O tamanho determina quantos sabores você pode combinar.'));
  wrap.append(head);

  const grid = el('div', 'sizes-grid');
  const sizes = currentPizzaCatalog?.sizes || [];
  const currency = currentRestaurantData?.currency_code || 'PYG';

  for (const size of sizes) {
    const isSelected = pizzaConfigState.size?.name === size.name;
    const card = el('button', `size-card ${isSelected ? 'selected' : ''}`);
    card.type = 'button';

    const cardHead = el('div', 'size-card-head');
    cardHead.append(el('span', 'size-icon', '🍕'));
    cardHead.append(el('strong', 'size-name', size.name));

    const badges = el('div', 'size-badges');
    badges.append(el('span', 'size-badge', `${size.pieces} ${size.pieces === 1 ? 'pedaço' : 'pedaços'}`));
    badges.append(el('span', 'size-badge accent', `Até ${size.max_flavors} ${size.max_flavors === 1 ? 'sabor' : 'sabores'}`));

    const price = el('div', 'size-price', `A partir de ${formatCurrency(size.base_price_pyg, currency)}`);

    card.append(cardHead, badges, price);
    card.addEventListener('click', () => {
      pizzaConfigState.size = size;
      if (pizzaConfigState.flavors.length > size.max_flavors) {
        pizzaConfigState.flavors = pizzaConfigState.flavors.slice(0, size.max_flavors);
      }
      renderStepContent(1);
      updateFooterSummary();
    });
    grid.append(card);
  }

  wrap.append(grid);
  container.append(wrap);
}

function renderFlavorsStep(container) {
  const wrap = el('div', 'config-step-pane');
  const maxFlavors = pizzaConfigState.size?.max_flavors || 1;
  const currentCount = pizzaConfigState.flavors.length;

  const head = el('div', 'config-pane-head');
  head.append(el('h3', '', `2. Selecione os Sabores (${currentCount}/${maxFlavors})`));
  head.append(el('p', 'step-desc', `Tamanho ${pizzaConfigState.size?.name || 'Média'}: combine até ${maxFlavors} ${maxFlavors === 1 ? 'sabor' : 'sabores diferentes'}.`));
  wrap.append(head);

  // Selected Flavors Chips Bar
  const selectedBar = el('div', 'selected-flavors-bar');
  const counterInfo = el('div', 'selected-counter');
  counterInfo.innerHTML = `<strong>${currentCount} de ${maxFlavors}</strong> sabores selecionados`;
  selectedBar.append(counterInfo);

  const chipsWrap = el('div', 'flavor-chips');
  if (currentCount === 0) {
    chipsWrap.append(el('span', 'flavor-chips-empty', 'Nenhum sabor adicionado ainda. Escolha na lista abaixo:'));
  } else {
    const fractionLabel = currentCount === 1 ? '1/1' : currentCount === 2 ? '1/2' : currentCount === 3 ? '1/3' : '1/4';
    pizzaConfigState.flavors.forEach((flavor, idx) => {
      const chip = el('div', 'flavor-chip');
      chip.innerHTML = `<span class="flavor-fraction">${fractionLabel}</span> <span class="flavor-name">${flavor.name}</span>`;
      const removeBtn = el('button', 'flavor-chip-remove', '×');
      removeBtn.type = 'button';
      removeBtn.setAttribute('aria-label', `Remover sabor ${flavor.name}`);
      removeBtn.addEventListener('click', () => {
        pizzaConfigState.flavors = pizzaConfigState.flavors.filter((_, i) => i !== idx);
        renderStepContent(2);
        updateFooterSummary();
      });
      chip.append(removeBtn);
      chipsWrap.append(chip);
    });
  }
  selectedBar.append(chipsWrap);
  wrap.append(selectedBar);

  // Filters Bar (Search + Tabs)
  const filterBar = el('div', 'flavor-filter-bar');
  const searchInput = el('input', 'flavor-search');
  searchInput.type = 'search';
  searchInput.placeholder = '🔍 Buscar sabor por nome ou ingredientes...';
  searchInput.value = pizzaConfigState.flavorSearchQuery;
  searchInput.addEventListener('input', (e) => {
    pizzaConfigState.flavorSearchQuery = e.target.value;
    updateFlavorListUI();
  });
  filterBar.append(searchInput);

  const allFlavors = [
    ...(currentPizzaCatalog?.flavors?.salgadas || []),
    ...(currentPizzaCatalog?.flavors?.doces || []),
    ...(currentPizzaCatalog?.flavors?.sorvete || [])
  ];

  const tabsWrap = el('div', 'flavor-tabs');
  const tabDefs = [
    { key: 'all', label: `Todas (${allFlavors.length})` },
    { key: 'salgadas', label: `Salgadas (${currentPizzaCatalog?.flavors?.salgadas?.length || 0})` },
    { key: 'doces', label: `Doces (${currentPizzaCatalog?.flavors?.doces?.length || 0})` },
    { key: 'sorvete', label: `Sorvete (${currentPizzaCatalog?.flavors?.sorvete?.length || 0})` }
  ];

  for (const t of tabDefs) {
    const tabBtn = el('button', `flavor-tab ${pizzaConfigState.flavorCategoryFilter === t.key ? 'active' : ''}`, t.label);
    tabBtn.type = 'button';
    tabBtn.addEventListener('click', () => {
      pizzaConfigState.flavorCategoryFilter = t.key;
      renderStepContent(2);
    });
    tabsWrap.append(tabBtn);
  }
  filterBar.append(tabsWrap);
  wrap.append(filterBar);

  // Flavors Grid
  const gridContainer = el('div', 'flavors-grid-container');
  wrap.append(gridContainer);

  function updateFlavorListUI() {
    gridContainer.replaceChildren();
    const query = (pizzaConfigState.flavorSearchQuery || '').toLowerCase().trim();
    let pool = [];
    if (pizzaConfigState.flavorCategoryFilter === 'salgadas') pool = currentPizzaCatalog?.flavors?.salgadas || [];
    else if (pizzaConfigState.flavorCategoryFilter === 'doces') pool = currentPizzaCatalog?.flavors?.doces || [];
    else if (pizzaConfigState.flavorCategoryFilter === 'sorvete') pool = currentPizzaCatalog?.flavors?.sorvete || [];
    else pool = allFlavors;

    if (query) {
      pool = pool.filter(f => f.name.toLowerCase().includes(query) || (f.ingredients && f.ingredients.toLowerCase().includes(query)));
    }

    if (pool.length === 0) {
      gridContainer.append(el('div', 'empty-flavors', 'Nenhum sabor encontrado para o filtro pesquisado.'));
      return;
    }

    const grid = el('div', 'flavors-grid');
    for (const flavor of pool) {
      const isSelected = pizzaConfigState.flavors.some(f => f.name === flavor.name);
      const isFull = pizzaConfigState.flavors.length >= maxFlavors;
      const card = el('div', `flavor-card ${isSelected ? 'selected' : ''} ${isFull && !isSelected ? 'disabled' : ''}`);

      const header = el('div', 'flavor-card-head');
      header.append(el('strong', 'flavor-card-title', flavor.name));
      const catBadge = el('span', 'flavor-cat-badge', flavor.category || 'Pizza');
      header.append(catBadge);

      const ingredients = el('p', 'flavor-ingredients', flavor.ingredients ? `Ingredientes: ${flavor.ingredients}` : (flavor.description || ''));

      const actionBtn = el('button', `button small ${isSelected ? 'flavor-btn-selected' : 'secondary'}`, isSelected ? '✓ Selecionado' : '+ Escolher sabor');
      actionBtn.type = 'button';
      actionBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isSelected) {
          pizzaConfigState.flavors = pizzaConfigState.flavors.filter(f => f.name !== flavor.name);
        } else {
          if (pizzaConfigState.flavors.length >= maxFlavors) {
            alert(`O tamanho ${pizzaConfigState.size.name} permite no máximo ${maxFlavors} sabores. Remova um sabor antes de adicionar outro.`);
            return;
          }
          pizzaConfigState.flavors.push(flavor);
        }
        renderStepContent(2);
        updateFooterSummary();
      });

      card.append(header, ingredients, actionBtn);
      grid.append(card);
    }
    gridContainer.append(grid);
  }

  updateFlavorListUI();
  container.append(wrap);
}

function renderDoughStep(container) {
  const wrap = el('div', 'config-step-pane');
  const head = el('div', 'config-pane-head');
  head.append(el('h3', '', '3. Formato, Estilo e Espessura da Massa'));
  head.append(el('p', 'step-desc', 'Personalize a arquitetura da sua pizza: formato, estilo da receita e espessura artesanal.'));
  wrap.append(head);

  // 1. Formato
  const formatSection = el('div', 'option-section');
  formatSection.append(el('h4', 'option-section-title', 'Formato da Pizza'));
  const formatsGrid = el('div', 'option-pills-grid');
  for (const fmt of currentPizzaCatalog?.formats || []) {
    const isSelected = pizzaConfigState.format?.name === fmt.name;
    const btn = el('button', `option-pill ${isSelected ? 'active' : ''}`);
    btn.type = 'button';
    btn.innerHTML = `<span class="pill-name">${fmt.name}</span>`;
    btn.addEventListener('click', () => {
      pizzaConfigState.format = fmt;
      renderStepContent(3);
      updateFooterSummary();
    });
    formatsGrid.append(btn);
  }
  formatSection.append(formatsGrid);
  wrap.append(formatSection);

  // 2. Estilo da Massa
  const styleSection = el('div', 'option-section');
  styleSection.append(el('h4', 'option-section-title', 'Estilo da Massa'));
  const stylesGrid = el('div', 'option-pills-grid');
  for (const st of currentPizzaCatalog?.dough?.styles || []) {
    const isSelected = pizzaConfigState.doughStyle?.name === st.name;
    const btn = el('button', `option-pill ${isSelected ? 'active' : ''}`);
    btn.type = 'button';
    btn.innerHTML = `<span class="pill-name">${st.name}</span>`;
    btn.addEventListener('click', () => {
      pizzaConfigState.doughStyle = st;
      renderStepContent(3);
      updateFooterSummary();
    });
    stylesGrid.append(btn);
  }
  styleSection.append(stylesGrid);
  wrap.append(styleSection);

  // 3. Espessura da Massa
  const thickSection = el('div', 'option-section');
  thickSection.append(el('h4', 'option-section-title', 'Espessura da Massa'));
  const thickGrid = el('div', 'option-pills-grid');
  for (const th of currentPizzaCatalog?.dough?.thicknesses || []) {
    const isSelected = pizzaConfigState.doughThickness?.name === th.name;
    const btn = el('button', `option-pill ${isSelected ? 'active' : ''}`);
    btn.type = 'button';
    btn.innerHTML = `<span class="pill-name">${th.name}</span>`;
    btn.addEventListener('click', () => {
      pizzaConfigState.doughThickness = th;
      renderStepContent(3);
      updateFooterSummary();
    });
    thickGrid.append(btn);
  }
  thickSection.append(thickGrid);
  wrap.append(thickSection);

  // 4. Composição da Massa
  const compSection = el('div', 'option-section');
  compSection.append(el('h4', 'option-section-title', 'Composição da Massa'));
  const compGrid = el('div', 'option-pills-grid');
  for (const cp of currentPizzaCatalog?.dough?.compositions || []) {
    const isSelected = pizzaConfigState.doughComposition?.name === cp.name;
    const btn = el('button', `option-pill ${isSelected ? 'active' : ''}`);
    btn.type = 'button';
    btn.innerHTML = `<span class="pill-name">${cp.name}</span>`;
    btn.addEventListener('click', () => {
      pizzaConfigState.doughComposition = cp;
      renderStepContent(3);
      updateFooterSummary();
    });
    compGrid.append(btn);
  }
  compSection.append(compGrid);
  wrap.append(compSection);

  // 5. Fermentação (se houver)
  if (currentPizzaCatalog?.dough?.fermentations?.length) {
    const fermSection = el('div', 'option-section');
    fermSection.append(el('h4', 'option-section-title', 'Fermentação da Massa'));
    const fermGrid = el('div', 'option-pills-grid');
    for (const fm of currentPizzaCatalog.dough.fermentations) {
      const isSelected = pizzaConfigState.doughFermentation?.name === fm.name;
      const btn = el('button', `option-pill ${isSelected ? 'active' : ''}`);
      btn.type = 'button';
      btn.innerHTML = `<span class="pill-name">${fm.name}</span>`;
      btn.addEventListener('click', () => {
        pizzaConfigState.doughFermentation = fm;
        renderStepContent(3);
        updateFooterSummary();
      });
      fermGrid.append(btn);
    }
    fermSection.append(fermGrid);
    wrap.append(fermSection);
  }

  container.append(wrap);
}

function renderCrustStep(container) {
  const wrap = el('div', 'config-step-pane');
  const head = el('div', 'config-pane-head');
  head.append(el('h3', '', '4. Tipo de Borda e Recheios'));
  head.append(el('p', 'step-desc', 'Escolha o tipo da borda. Se escolher uma borda recheada, selecione entre recheios doces ou salgados.'));
  wrap.append(head);

  // Section 1: Tipo de borda
  const typeSection = el('div', 'option-section');
  typeSection.append(el('h4', 'option-section-title', '1º Tipo de Borda'));
  const typesGrid = el('div', 'crust-types-grid');

  for (const cType of currentPizzaCatalog?.crusts?.types || []) {
    const isSelected = pizzaConfigState.crustType?.name === cType.name;
    const card = el('button', `crust-type-card ${isSelected ? 'selected' : ''}`);
    card.type = 'button';
    card.innerHTML = `
      <strong class="crust-title">${cType.name}</strong>
      <span class="crust-badge">${cType.requiresFilling ? 'Recheada Obrigatória' : (cType.allowsFilling ? 'Permite Recheio' : 'Simples')}</span>
    `;
    card.addEventListener('click', () => {
      pizzaConfigState.crustType = cType;
      if (cType.requiresFilling) {
        pizzaConfigState.hasCrustFilling = true;
        if (!pizzaConfigState.crustFilling) {
          pizzaConfigState.crustFilling = currentPizzaCatalog?.crusts?.fillings_savory?.[0] || null;
        }
      }
      renderStepContent(4);
      updateFooterSummary();
    });
    typesGrid.append(card);
  }
  typeSection.append(typesGrid);
  wrap.append(typeSection);

  // Section 2: Recheio Condicional
  const currentCrust = pizzaConfigState.crustType;
  const isMandatoryFilling = currentCrust?.requiresFilling;

  if (currentCrust?.allowsFilling) {
    const fillingSection = el('div', 'option-section crust-filling-box');

    // Toggle: Com ou Sem recheio (se não for obrigatório)
    if (!isMandatoryFilling) {
      const toggleRow = el('div', 'crust-toggle-row');
      toggleRow.append(el('h4', 'option-section-title', 'Deseja adicionar recheio nesta borda?'));
      const toggleGroup = el('div', 'toggle-btn-group');

      const noBtn = el('button', `toggle-btn ${!pizzaConfigState.hasCrustFilling ? 'active' : ''}`, 'Sem recheio');
      noBtn.type = 'button';
      noBtn.addEventListener('click', () => {
        pizzaConfigState.hasCrustFilling = false;
        pizzaConfigState.crustFilling = null;
        renderStepContent(4);
        updateFooterSummary();
      });

      const yesBtn = el('button', `toggle-btn ${pizzaConfigState.hasCrustFilling ? 'active' : ''}`, 'Com recheio');
      yesBtn.type = 'button';
      yesBtn.addEventListener('click', () => {
        pizzaConfigState.hasCrustFilling = true;
        if (!pizzaConfigState.crustFilling) {
          pizzaConfigState.crustFilling = currentPizzaCatalog?.crusts?.fillings_savory?.[0] || null;
        }
        renderStepContent(4);
        updateFooterSummary();
      });

      toggleGroup.append(noBtn, yesBtn);
      toggleRow.append(toggleGroup);
      fillingSection.append(toggleRow);
    }

    // Se com recheio: abas Salgado / Doce e lista de sabores
    if (pizzaConfigState.hasCrustFilling) {
      const fillingsContainer = el('div', 'fillings-selector-wrap');
      const fillingTypeRow = el('div', 'filling-type-row');
      fillingTypeRow.append(el('strong', '', 'Escolha a categoria do recheio da borda:'));

      const typeTabs = el('div', 'filling-type-tabs');
      const savoryBtn = el('button', `filling-tab ${pizzaConfigState.crustFillingType === 'salgado' ? 'active' : ''}`, '🧀 Recheio Salgado (+15.000 PYG)');
      savoryBtn.type = 'button';
      savoryBtn.addEventListener('click', () => {
        pizzaConfigState.crustFillingType = 'salgado';
        pizzaConfigState.crustFilling = currentPizzaCatalog?.crusts?.fillings_savory?.[0] || null;
        renderStepContent(4);
        updateFooterSummary();
      });

      const sweetBtn = el('button', `filling-tab ${pizzaConfigState.crustFillingType === 'doce' ? 'active' : ''}`, '🍫 Recheio Doce (+18.000 PYG)');
      sweetBtn.type = 'button';
      sweetBtn.addEventListener('click', () => {
        pizzaConfigState.crustFillingType = 'doce';
        pizzaConfigState.crustFilling = currentPizzaCatalog?.crusts?.fillings_sweet?.[0] || null;
        renderStepContent(4);
        updateFooterSummary();
      });

      typeTabs.append(savoryBtn, sweetBtn);
      fillingTypeRow.append(typeTabs);
      fillingsContainer.append(fillingTypeRow);

      // List of filling options
      const fillingsList = pizzaConfigState.crustFillingType === 'salgado'
        ? (currentPizzaCatalog?.crusts?.fillings_savory || [])
        : (currentPizzaCatalog?.crusts?.fillings_sweet || []);

      const currency = currentRestaurantData?.currency_code || 'PYG';
      const fillingsGrid = el('div', 'fillings-grid');

      for (const fItem of fillingsList) {
        const isSelected = pizzaConfigState.crustFilling?.name === fItem.name;
        const itemBtn = el('button', `filling-card ${isSelected ? 'selected' : ''}`);
        itemBtn.type = 'button';
        itemBtn.innerHTML = `
          <strong class="filling-name">${fItem.name}</strong>
          <span class="filling-extra">+${formatCurrency(fItem.extra_price_pyg || 15000, currency)}</span>
        `;
        itemBtn.addEventListener('click', () => {
          pizzaConfigState.crustFilling = fItem;
          renderStepContent(4);
          updateFooterSummary();
        });
        fillingsGrid.append(itemBtn);
      }

      fillingsContainer.append(fillingsGrid);
      fillingSection.append(fillingsContainer);
    }

    wrap.append(fillingSection);
  }

  container.append(wrap);
}

function renderSummaryStep(container) {
  const wrap = el('div', 'config-step-pane summary-pane');
  const head = el('div', 'config-pane-head');
  head.append(el('h3', '', '5. Resumo da sua Pizza Personalizada'));
  head.append(el('p', 'step-desc', 'Confira os detalhes da sua pizza montada com a combinação escolhida.'));
  wrap.append(head);

  const { total, currency } = calculatePizzaTotal();
  const summaryCard = el('div', 'config-summary-card');

  // 1. Tamanho
  const sizeRow = el('div', 'summary-row');
  sizeRow.innerHTML = `
    <span class="summary-label">📏 Tamanho & Fatias</span>
    <span class="summary-value"><strong>${pizzaConfigState.size?.name || 'Média'}</strong> (${pizzaConfigState.size?.pieces || 8} pedaços)</span>
  `;
  summaryCard.append(sizeRow);

  // 2. Sabores
  const flavorsRow = el('div', 'summary-row');
  const fractionLabel = pizzaConfigState.flavors.length === 1 ? '1/1' : pizzaConfigState.flavors.length === 2 ? '1/2' : pizzaConfigState.flavors.length === 3 ? '1/3' : '1/4';
  const flavorsListHtml = pizzaConfigState.flavors.map(f => `
    <div class="summary-flavor-item">
      <span class="summary-flavor-fraction">${fractionLabel}</span>
      <strong>${f.name}</strong>
      ${f.ingredients ? `<small class="summary-flavor-ing">(${f.ingredients})</small>` : ''}
    </div>
  `).join('');
  flavorsRow.innerHTML = `
    <span class="summary-label">🍕 Sabores (${pizzaConfigState.flavors.length})</span>
    <div class="summary-value">${flavorsListHtml || '<em>Nenhum sabor selecionado</em>'}</div>
  `;
  summaryCard.append(flavorsRow);

  // 3. Formato
  const formatRow = el('div', 'summary-row');
  formatRow.innerHTML = `
    <span class="summary-label">📐 Formato</span>
    <span class="summary-value">${pizzaConfigState.format?.name || 'Aberta redonda'}</span>
  `;
  summaryCard.append(formatRow);

  // 4. Massa
  const doughRow = el('div', 'summary-row');
  const doughDetails = [
    pizzaConfigState.doughStyle?.name ? `Estilo ${pizzaConfigState.doughStyle.name}` : null,
    pizzaConfigState.doughThickness?.name ? `Espessura ${pizzaConfigState.doughThickness.name}` : null,
    pizzaConfigState.doughComposition?.name || null,
    pizzaConfigState.doughFermentation?.name || null
  ].filter(Boolean).join(' • ');
  doughRow.innerHTML = `
    <span class="summary-label">🌾 Massa Artesanal</span>
    <span class="summary-value">${doughDetails || 'Tradicional'}</span>
  `;
  summaryCard.append(doughRow);

  // 5. Borda
  const crustRow = el('div', 'summary-row');
  let crustText = pizzaConfigState.crustType?.name || 'Tradicional';
  if (pizzaConfigState.hasCrustFilling && pizzaConfigState.crustFilling) {
    const extraVal = formatCurrency(pizzaConfigState.crustFilling.extra_price_pyg || 15000, currency);
    crustText += ` • Recheio ${pizzaConfigState.crustFillingType === 'doce' ? 'Doce' : 'Salgado'} (${pizzaConfigState.crustFilling.name} +${extraVal})`;
  } else {
    crustText += ' (Sem recheio)';
  }
  crustRow.innerHTML = `
    <span class="summary-label">🧀 Borda</span>
    <span class="summary-value">${crustText}</span>
  `;
  summaryCard.append(crustRow);

  // Total
  const totalRow = el('div', 'summary-row summary-total-row');
  totalRow.innerHTML = `
    <span class="summary-label total">Preço Final Estimado</span>
    <strong class="summary-total-val">${formatCurrency(total, currency)}</strong>
  `;
  summaryCard.append(totalRow);
  wrap.append(summaryCard);

  // Action Buttons
  const actionsWrap = el('div', 'summary-actions-bar');
  const copyBtn = el('button', 'button secondary copy-summary-btn', '📋 Copiar Resumo do Pedido');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', () => {
    const summaryText = `🍕 Pedido de Pizza Personalizada — ${currentRestaurantData?.name || 'Booking Restaurantes'}
📏 Tamanho: ${pizzaConfigState.size?.name || 'Média'} (${pizzaConfigState.size?.pieces || 8} pedaços)
🍕 Sabores:
${pizzaConfigState.flavors.map(f => ` - [${fractionLabel}] ${f.name} (${f.ingredients || f.description || ''})`).join('\n')}
📐 Formato: ${pizzaConfigState.format?.name || 'Aberta redonda'}
🌾 Massa: ${doughDetails}
🧀 Borda: ${crustText}
💰 Preço Final: ${formatCurrency(total, currency)}`;

    navigator.clipboard.writeText(summaryText).then(() => {
      copyBtn.textContent = '✓ Resumo Copiado!';
      setTimeout(() => { copyBtn.textContent = '📋 Copiar Resumo do Pedido'; }, 2500);
    }).catch(() => {
      alert('Resumo:\n\n' + summaryText);
    });
  });

  const finishSummaryBtn = el('button', 'button finish-summary-btn', '✨ Concluir Montagem');
  finishSummaryBtn.type = 'button';
  finishSummaryBtn.addEventListener('click', onFinishPizzaConfig);

  actionsWrap.append(copyBtn, finishSummaryBtn);
  wrap.append(actionsWrap);

  container.append(wrap);
}

function onFinishPizzaConfig() {
  const container = $('pizzaConfigBody');
  if (!container) return;
  const { total, currency } = calculatePizzaTotal();

  container.replaceChildren();
  const successBox = el('div', 'config-success-box');
  successBox.innerHTML = `
    <div class="success-icon">🎉</div>
    <h3>Pizza Montada com Sucesso!</h3>
    <p class="success-msg">Sua pizza personalizada de <strong>${formatCurrency(total, currency)}</strong> foi configurada com todos os sabores e acabamentos escolhidos.</p>
    <div class="success-hint">
      <strong>💡 Próxima funcionalidade:</strong> Em breve estará disponível o novo <strong>Dashboard de Check-in</strong>, permitindo salvar suas criações, repetir compras anteriores e pedir online com coleta no restaurante!
    </div>
    <div class="success-actions">
      <button type="button" class="button" id="successCloseBtn">Fechar Personalizador</button>
    </div>
  `;
  successBox.querySelector('#successCloseBtn').addEventListener('click', closePizzaConfig);
  container.append(successBox);

  // Hide nav buttons
  const prevBtn = $('configPrevBtn');
  const nextBtn = $('configNextBtn');
  const finishBtn = $('configFinishBtn');
  if (prevBtn) prevBtn.style.display = 'none';
  if (nextBtn) nextBtn.style.display = 'none';
  if (finishBtn) finishBtn.style.display = 'none';
}

function setupPizzaConfigEvents() {
  const prevBtn = $('configPrevBtn');
  const nextBtn = $('configNextBtn');
  const finishBtn = $('configFinishBtn');

  if (prevBtn) {
    prevBtn.addEventListener('click', () => {
      if (pizzaConfigState.step > 1) goToStep(pizzaConfigState.step - 1);
    });
  }

  if (nextBtn) {
    nextBtn.addEventListener('click', () => {
      if (pizzaConfigState.step < 5) goToStep(pizzaConfigState.step + 1);
    });
  }

  if (finishBtn) {
    finishBtn.addEventListener('click', onFinishPizzaConfig);
  }

  const stepper = $('configStepper');
  if (stepper) {
    stepper.addEventListener('click', (e) => {
      const btn = e.target.closest('.step-btn');
      if (btn) {
        const targetStep = Number(btn.getAttribute('data-step'));
        goToStep(targetStep);
      }
    });
  }
}

async function openPizzaConfigurator(initialProduct, data) {
  currentRestaurantData = data;
  if (!currentPizzaCatalog) {
    if (data.pizza_catalog) {
      currentPizzaCatalog = data.pizza_catalog;
    } else {
      try {
        const resp = await fetch('/api/public/pizza-catalog');
        currentPizzaCatalog = await resp.json();
      } catch (err) {
        notice('Não foi possível carregar as opções de pizza.');
        return;
      }
    }
  }

  // Setup defaults
  const defaultSize = currentPizzaCatalog.sizes.find(s => s.name.toLowerCase().includes('média - 8')) || currentPizzaCatalog.sizes[0];
  pizzaConfigState.size = defaultSize;

  pizzaConfigState.format = currentPizzaCatalog.formats.find(f => f.name.toLowerCase().includes('redonda')) || currentPizzaCatalog.formats[0];
  pizzaConfigState.doughStyle = currentPizzaCatalog.dough.styles[0];
  pizzaConfigState.doughThickness = currentPizzaCatalog.dough.thicknesses.find(t => t.name.toLowerCase().includes('fina')) || currentPizzaCatalog.dough.thicknesses[0];
  pizzaConfigState.doughComposition = currentPizzaCatalog.dough.compositions[0];
  pizzaConfigState.doughFermentation = currentPizzaCatalog.dough.fermentations?.[0] || null;

  pizzaConfigState.crustType = currentPizzaCatalog.crusts.types[0];
  pizzaConfigState.hasCrustFilling = false;
  pizzaConfigState.crustFillingType = 'salgado';
  pizzaConfigState.crustFilling = null;

  // Initial flavor
  pizzaConfigState.flavors = [];
  if (initialProduct) {
    const all = [
      ...(currentPizzaCatalog.flavors.salgadas || []),
      ...(currentPizzaCatalog.flavors.doces || []),
      ...(currentPizzaCatalog.flavors.sorvete || [])
    ];
    const match = all.find(f => f.name.toLowerCase() === initialProduct.name.toLowerCase());
    if (match) {
      pizzaConfigState.flavors = [match];
    } else {
      pizzaConfigState.flavors = [{
        name: initialProduct.name,
        category: 'Pizza',
        ingredients: initialProduct.description || '',
        description: initialProduct.description || ''
      }];
    }
  }

  pizzaConfigState.step = 1;
  renderStepContent(1);
  updateFooterSummary();

  const modal = $('pizzaConfigModal');
  if (modal) {
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
  }
}

function menuPanel(data) {
  if (!data.menu.length) return null;
  const panel = el('section', 'panel menu-panel');
  const panelHead = el('div', 'menu-panel-head');
  panelHead.append(el('h2', '', 'Cardápio'));

  let toggleAllBtn = null;
  if (data.menu.length > 1) {
    toggleAllBtn = el('button', 'menu-toggle-all-btn', 'Expandir todas');
    toggleAllBtn.type = 'button';
    panelHead.append(toggleAllBtn);
  }
  panel.append(panelHead);

  const categoryControls = [];
  let hasRenderedPizzaBanner = false;

  function syncToggleAllButton() {
    if (!toggleAllBtn) return;
    const allExpanded = categoryControls.length > 0 && categoryControls.every(ctrl => ctrl.isExpanded());
    toggleAllBtn.textContent = allExpanded ? 'Minimizar todas' : 'Expandir todas';
  }

  for (let catIndex = 0; catIndex < data.menu.length; catIndex++) {
    const category = data.menu[catIndex];
    const isPizzaCategory = category.name.toLowerCase().includes('pizza');
    let expanded = catIndex === 0;

    const block = el('div', `menu-category${expanded ? ' is-open' : ''}`);
    const headerBtn = el('button', 'menu-category-toggle');
    headerBtn.type = 'button';
    headerBtn.id = `menuCatBtn_${catIndex}`;
    headerBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    headerBtn.setAttribute('aria-controls', `menuCatBody_${catIndex}`);
    headerBtn.setAttribute('aria-label', `${expanded ? 'Minimizar' : 'Expandir'} categoria ${category.name}`);

    const titleWrap = el('div', 'menu-category-title');
    titleWrap.append(el('h3', 'menu-category-name', category.name));
    const countLabel = `${category.products.length} ${category.products.length === 1 ? 'item' : 'itens'}`;
    titleWrap.append(el('span', 'menu-category-count', countLabel));

    const arrow = el('span', 'menu-category-arrow', '▾');
    arrow.setAttribute('aria-hidden', 'true');
    headerBtn.append(titleWrap, arrow);

    const body = el('div', 'menu-category-body');
    body.id = `menuCatBody_${catIndex}`;
    body.hidden = !expanded;

    // Prominent Pizza Builder Banner inside Pizza category body
    if (isPizzaCategory && !hasRenderedPizzaBanner) {
      hasRenderedPizzaBanner = true;
      const banner = el('div', 'pizza-builder-banner');
      banner.innerHTML = `
        <div class="pizza-builder-content">
          <span class="pizza-builder-badge">🍕 Personalizador de Pizza</span>
          <h3 class="pizza-builder-title">Monte sua Pizza do seu jeito</h3>
          <p class="pizza-builder-desc">Escolha tamanho, sabores divididos, formato, estilo da massa e bordas recheadas doces ou salgadas.</p>
        </div>
        <button type="button" class="button pizza-builder-btn">🍕 Montar Pizza</button>
      `;
      banner.querySelector('.pizza-builder-btn').addEventListener('click', () => {
        openPizzaConfigurator(null, data);
      });
      body.append(banner);
    }

    const items = el('div', 'menu-items');

    for (const product of category.products) {
      const item = el('div', 'menu-item');
      if (product.image_url) {
        const img = el('img');
        img.src = product.image_url;
        img.alt = product.name;
        img.loading = 'lazy';
        item.append(img);
      }
      const info = el('div');
      const titleRow = el('div', '');
      titleRow.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;';
      titleRow.append(el('strong', '', product.name));
      if (Number(product.rating_count || 0) > 0 && product.rating_avg !== null && product.rating_avg !== undefined) {
        const pAvg = Number(product.rating_avg);
        const pBadge = el('span', `rating-pill rating-pill-sm rating-band-${product.rating_band?.key || 'none'}`);
        pBadge.innerHTML = `${pAvg.toFixed(1).replace('.', ',')} <span class="rating-count">(${product.rating_count})</span>`;
        titleRow.append(pBadge);
      }
      const pShareBtn = el('button', 'share-inline-btn', '🔗 Compartilhar');
      pShareBtn.type = 'button';
      pShareBtn.addEventListener('click', async ev => {
        ev.stopPropagation();
        await shareTargetLink({
          title: `${product.name} — ${data.name}`,
          url: `${location.origin}/detalhe.html?slug=${encodeURIComponent(data.slug)}`,
          target_type: 'product',
          target_id: product.id,
          restaurant_id: data.id,
          btn: pShareBtn
        });
      });
      titleRow.append(pShareBtn);
      info.append(titleRow);
      const isPriceLocked = Boolean(product.price_hidden || product.price === undefined || product.price === null);
      if (!isPriceLocked && product.description) info.append(el('p', '', product.description));
      const price = el('div', 'price-line');
      if (!product.available) {
        price.append(el('span', 'unavailable', 'Indisponível'));
      } else if (isPriceLocked) {
        const badge = el('span', 'menu-price-locked-pill', '🔒 Preços e ingredientes disponíveis no tablet da mesa');
        price.append(badge);
      } else {
        price.textContent = product.price > 0 ? `${Math.round(product.price).toLocaleString('pt-BR')} ${product.currency_code}` : 'Preço sob consulta';
      }
      info.append(price);

      // If category is pizza, add personalizer button
      if (isPizzaCategory && !isPriceLocked) {
        const customBtn = el('button', 'button small secondary pizza-customize-btn', '🍕 Personalizar / Montar');
        customBtn.type = 'button';
        customBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openPizzaConfigurator(product, data);
        });
        info.append(customBtn);
      }

      item.append(info);
      items.append(item);
    }
    body.append(items);

    function setExpanded(next) {
      expanded = Boolean(next);
      headerBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      headerBtn.setAttribute('aria-label', `${expanded ? 'Minimizar' : 'Expandir'} categoria ${category.name}`);
      block.classList.toggle('is-open', expanded);
      body.hidden = !expanded;
    }

    headerBtn.addEventListener('click', () => {
      setExpanded(!expanded);
      syncToggleAllButton();
    });

    categoryControls.push({ isExpanded: () => expanded, setExpanded });
    block.append(headerBtn, body);
    panel.append(block);
  }

  if (toggleAllBtn) {
    syncToggleAllButton();
    toggleAllBtn.addEventListener('click', () => {
      const shouldExpandAll = !categoryControls.every(ctrl => ctrl.isExpanded());
      for (const ctrl of categoryControls) ctrl.setExpanded(shouldExpandAll);
      syncToggleAllButton();
    });
  }

  return panel;
}

function tableTypeIcon(key) {
  const k = key || 'round-4';
  const square = k.startsWith('square');
  const count = Number(k.match(/-(\d)$/)?.[1] || 4);
  const seats = {
    2: [[27, 3], [27, 51]],
    4: [[27, 3], [51, 27], [27, 51], [3, 27]],
    6: [[27, 2], [47, 14], [47, 41], [27, 53], [7, 41], [7, 14]]
  }[count] || [[27, 3], [51, 27], [27, 51], [3, 27]];
  const surface = square
    ? '<rect x="17" y="17" width="30" height="30" rx="3" fill="#ffffff" stroke="currentColor" stroke-width="3"/>'
    : '<circle cx="32" cy="32" r="17" fill="#ffffff" stroke="currentColor" stroke-width="3"/>';
  const chairs = seats.map(([x, y]) => `<rect x="${x}" y="${y}" width="10" height="10" rx="2" fill="currentColor"/>`).join('');
  const high = k.includes('-high-') ? '<path d="M22 32h20M32 15v34" stroke="currentColor" stroke-width="2" stroke-dasharray="3 3"/>' : '';
  return `<svg viewBox="0 0 64 64" aria-hidden="true">${surface}${chairs}${high}</svg>`;
}

function getMockStatusForTable(table, index) {
  const presets = [
    { status: 'available', label: 'Disponível', class: 'status-available' },
    { status: 'occupied', label: 'Ocupada', class: 'status-occupied', forecastMin: 25 },
    { status: 'reserved', label: 'Reservado', class: 'status-reserved' },
    { status: 'bill_requested', label: 'Conta solicitada', class: 'status-bill' },
    { status: 'occupied', label: 'Ocupada', class: 'status-occupied', forecastMin: 40 },
    { status: 'available', label: 'Disponível', class: 'status-available' },
    { status: 'occupied', label: 'Ocupada', class: 'status-occupied', forecastMin: 15 },
    { status: 'reserved', label: 'Reservado', class: 'status-reserved' }
  ];
  return presets[index % presets.length];
}

function tablesPanel(data) {
  const tables = data.tables || [];
  if (!data.areas.length && !data.table_types.length && !tables.length) return null;
  const panel = section('Áreas e mesas');
  const kinds = { indoor: 'Ambiente interno', outdoor: 'Ambiente externo', terrace: 'Terraço' };
  const list = el('div', 'area-list');
  for (const area of data.areas) {
    const item = el('div', 'area-item');
    const info = el('div'); info.append(el('strong', '', area.name));
    const extras = [kinds[area.kind] || area.kind, area.climate_controlled ? 'Climatizado' : '', area.heated ? 'Aquecido' : ''].filter(Boolean).join(' · ');
    info.append(el('small', '', extras));
    item.append(info, el('span', '', `${area.table_count} mesa(s) · ${area.seats} lugares`));
    list.append(item);
  }
  panel.append(list);
  if (data.table_types.length) {
    const types = el('div', 'option-values'); types.style.marginTop = '12px';
    for (const type of data.table_types) types.append(el('span', '', `${type.name} × ${type.count}`));
    panel.append(types);
  }
  if (data.layout_image_url) {
    const wrapper = el('div', 'layout-viewport-wrapper');

    const toolbar = el('div', 'layout-zoom-toolbar');
    const zoomOut = el('button', 'zoom-btn', '−');
    zoomOut.type = 'button';
    zoomOut.title = 'Diminuir zoom';
    zoomOut.setAttribute('aria-label', 'Diminuir zoom');

    const zoomLevel = el('span', 'zoom-level', '100%');

    const zoomIn = el('button', 'zoom-btn', '+');
    zoomIn.type = 'button';
    zoomIn.title = 'Aumentar zoom';
    zoomIn.setAttribute('aria-label', 'Aumentar zoom');

    const zoomReset = el('button', 'zoom-btn', '↺');
    zoomReset.type = 'button';
    zoomReset.title = 'Redefinir visualização';
    zoomReset.setAttribute('aria-label', 'Redefinir visualização');

    toolbar.append(zoomOut, zoomLevel, zoomIn, zoomReset);
    wrapper.append(toolbar);

    const scrollPane = el('div', 'layout-scroll-pane');
    const canvas = el('div', 'detail-layout-canvas');
    let currentZoom = 100;

    function applyZoom(newZoom) {
      currentZoom = Math.min(250, Math.max(100, newZoom));
      zoomLevel.textContent = `${currentZoom}%`;
      canvas.style.width = currentZoom === 100 ? '100%' : `${currentZoom}%`;
    }

    zoomIn.addEventListener('click', (e) => { e.stopPropagation(); applyZoom(currentZoom + 25); });
    zoomOut.addEventListener('click', (e) => { e.stopPropagation(); applyZoom(currentZoom - 25); });
    zoomReset.addEventListener('click', (e) => {
      e.stopPropagation();
      applyZoom(100);
      scrollPane.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
    });

    const img = el('img');
    img.src = data.layout_image_url;
    img.alt = 'Planta do salão';
    img.loading = 'lazy';
    canvas.append(img);

    let selectedTables = [];
    const multiBar = el('div', 'multi-tables-bar');
    multiBar.hidden = true;

    function updateMultiBar() {
      if (selectedTables.length === 0) {
        multiBar.hidden = true;
        return;
      }
      multiBar.hidden = false;
      const totalSeats = selectedTables.reduce((acc, t) => acc + (t.capacity_max || 4), 0);
      const codes = selectedTables.map(t => t.table_code || 'Mesa').join(', ');
      const tIds = selectedTables.map(t => t.id).join(',');

      multiBar.innerHTML = `
        <div class="multi-tables-info">
          <span class="multi-tables-title">✨ ${selectedTables.length} ${selectedTables.length === 1 ? 'mesa selecionada' : 'mesas selecionadas'}: ${codes}</span>
          <span class="multi-tables-meta">Capacidade combinada: até ${totalSeats} pessoas</span>
        </div>
        <div class="multi-tables-actions">
          <button type="button" class="btn-clear-multi" id="btnClearMulti">Desmarcar</button>
          <a href="/reserva.html?slug=${encodeURIComponent(data.slug)}&tables=${encodeURIComponent(tIds)}&adults=${totalSeats}" class="btn-reserve-multi" id="btnMultiReserveLink">
            Reservar ${selectedTables.length > 1 ? selectedTables.length + ' Mesas' : ''}? →
          </a>
        </div>
      `;

      multiBar.querySelector('#btnClearMulti')?.addEventListener('click', () => {
        selectedTables = [];
        canvas.querySelectorAll('.detail-table-marker').forEach(btn => {
          btn.classList.remove('is-selected', 'is-multi-selected');
          btn.querySelector('.table-reserve-prompt')?.remove();
          btn.querySelector('.table-select-badge')?.remove();
        });
        updateMultiBar();
      });
    }

    for (let i = 0; i < tables.length; i++) {
      const table = tables[i];
      if (table.layout_x == null || table.layout_y == null) continue;

      let statusInfo = getMockStatusForTable(table, i);
      if (table.current_status === 'available') {
        statusInfo = { status: 'available', label: 'Disponível', class: 'status-available' };
      } else if (table.current_status === 'cleaning') {
        statusInfo = { status: 'cleaning', label: 'Em Preparo (disponível para reserva)', class: 'status-cleaning' };
      } else if (table.current_status === 'occupied') {
        statusInfo = { status: 'occupied', label: 'Ocupada', class: 'status-occupied', forecastMin: 25 };
      } else if (table.current_status === 'reserved') {
        statusInfo = { status: 'reserved', label: 'Reservada', class: 'status-reserved' };
      } else if (table.current_status === 'bill_requested') {
        statusInfo = { status: 'bill_requested', label: 'Conta solicitada', class: 'status-bill' };
      }

      const marker = el('button', `detail-table-marker ${statusInfo.class}`);
      marker.type = 'button';
      marker.style.left = `${Number(table.layout_x)}%`;
      marker.style.top = `${Number(table.layout_y)}%`;
      marker.title = `${table.table_code || 'Mesa'} — ${statusInfo.label} (Toque para selecionar e reservar)`;
      marker.setAttribute('aria-label', `${table.table_code || 'Mesa'} - ${statusInfo.label}`);
      marker.innerHTML = tableTypeIcon(table.icon_key);

      if (statusInfo.status === 'occupied') {
        const forecast = el('span', 'detail-table-forecast', `Previsão: ${statusInfo.forecastMin || 25} min`);
        marker.append(forecast);
      }

      marker.addEventListener('click', (e) => {
        e.stopPropagation();

        if (statusInfo.status !== 'available' && statusInfo.status !== 'cleaning') {
          notice(`A mesa ${table.table_code || ''} está ${statusInfo.label.toLowerCase()}. Toque em uma mesa verde (disponível) ou em preparo para reservar.`);
          return;
        }

        const idx = selectedTables.findIndex(t => t.id === table.id);
        if (idx >= 0) {
          selectedTables.splice(idx, 1);
          marker.classList.remove('is-selected', 'is-multi-selected');
          marker.querySelector('.table-reserve-prompt')?.remove();
          marker.querySelector('.table-select-badge')?.remove();
        } else {
          selectedTables.push(table);
          marker.classList.add('is-selected', 'is-multi-selected');

          const badge = el('span', 'table-select-badge', `${selectedTables.length}`);
          marker.append(badge);

          canvas.querySelectorAll('.table-reserve-prompt').forEach(p => p.remove());

          const prompt = el('a', 'table-reserve-prompt', 'Reservar?');
          const tIds = selectedTables.map(t => t.id).join(',');
          const totalSeats = selectedTables.reduce((acc, t) => acc + (t.capacity_max || 4), 0);
          prompt.href = `/reserva.html?slug=${encodeURIComponent(data.slug)}&tables=${encodeURIComponent(tIds)}&adults=${totalSeats}`;
          prompt.addEventListener('click', (ev) => {
            ev.stopPropagation();
          });
          marker.append(prompt);
        }

        selectedTables.forEach((t, j) => {
          const btn = canvas.querySelector(`[data-table-id="${t.id}"]`);
          const b = btn?.querySelector('.table-select-badge');
          if (b) b.textContent = `${j + 1}`;
        });

        updateMultiBar();
      });

      marker.setAttribute('data-table-id', table.id);
      canvas.append(marker);
    }

    canvas.addEventListener('click', (e) => {
      if (!e.target.closest('.detail-table-marker') && !e.target.closest('.table-reserve-prompt')) {
        // Preserva seleção ativa
      }
    });

    scrollPane.append(canvas);
    wrapper.append(scrollPane);
    wrapper.append(multiBar);
    panel.append(wrapper);
  }
  return panel;
}

const PULSE_REFRESH_INTERVAL_MS = 10 * 60 * 1000;
let pulseRefreshTimer = null;
let pulseVisibilityHandler = null;

function pulseSection(data) {
  if (pulseRefreshTimer) {
    clearInterval(pulseRefreshTimer);
    pulseRefreshTimer = null;
  }
  if (pulseVisibilityHandler) {
    document.removeEventListener('visibilitychange', pulseVisibilityHandler);
    pulseVisibilityHandler = null;
  }

  const panel = el('section', 'panel pulse-detail-panel');
  
  const header = el('div', 'pulse-detail-header');
  const titleBox = el('div');
  const eyebrow = el('p', 'eyebrow', 'RESTAURANT PULSE');
  const h2 = el('h2', 'pulse-detail-title', 'Movimento Gastronômico em Tempo Real');
  const sub = el('p', 'help', 'Consulte a ocupação atual ou projete a disponibilidade de mesas para o horário desejado.');
  titleBox.append(eyebrow, h2, sub);

  const liveBadge = el('div', 'pulse-live-badge');
  liveBadge.innerHTML = '<span class="pulse-live-dot"></span> Ao vivo';
  header.append(titleBox, liveBadge);
  panel.append(header);

  const bodyGrid = el('div', 'pulse-detail-grid');
  const statusCard = el('div', 'pulse-status-card');
  statusCard.id = 'pulseStatusCard';

  function renderStatusCard(pulse) {
    statusCard.innerHTML = `
      <div class="pulse-card-top">
        <div class="pulse-state-pill" style="background:${pulse.bg_color};color:${pulse.color};border:1.5px solid ${pulse.border_color}">
          <span class="dot" style="background:${pulse.color}"></span>
          <span>${pulse.label}</span>
        </div>
        ${pulse.ipr_badge ? `<span class="pulse-ipr-pill">${pulse.ipr_badge}</span>` : ''}
      </div>

      <div class="pulse-meter-container">
        <div class="pulse-meter-val" style="color:${pulse.color}">${pulse.occupancy_rate}%</div>
        <div class="pulse-meter-info">
          <strong>Índice de Ocupação Dinâmica (${pulse.query_time ? 'Projetado' : 'Atual'})</strong>
          <span>${pulse.mesas_ocupadas || pulse.mesas_comprometidas} de ${pulse.total_tables} mesas comprometidas</span>
        </div>
      </div>

      <div class="pulse-progress-track large">
        <div class="pulse-progress-bar" style="width:${Math.max(4, Math.min(100, pulse.occupancy_rate))}%;background:${pulse.color}"></div>
      </div>

      <div class="pulse-scarcity-box ${pulse.scarcity_level || 'available'}">
        <span class="pulse-scarcity-icon">ℹ️</span>
        <span class="pulse-scarcity-text"><strong>${pulse.scarcity_message}</strong> (${pulse.available_tables_count} mesas livres no salão)</span>
      </div>
      <small style="color:var(--muted);font-size:11.5px;margin-top:4px">Última atualização: ${pulse.last_updated} · Atualização automática a cada 10 min</small>
    `;
  }

  const initialPulse = data.pulse || {
    label: 'Moderado', color: '#d97706', bg_color: '#fef3c7', border_color: '#fde68a',
    occupancy_rate: 33, mesas_ocupadas: 1, total_tables: 3, available_tables_count: 2,
    scarcity_message: 'Restam apenas 2 mesas', scarcity_level: 'warning', last_updated: 'Agora'
  };
  renderStatusCard(initialPulse);

  const simCard = el('div', 'pulse-sim-card');
  const todayStr = new Date().toISOString().slice(0, 10);
  simCard.innerHTML = `
    <h3 style="margin:0 0 10px;font-size:16px;color:var(--forest)">Simular Disponibilidade Futura</h3>
    <p class="help" style="margin-bottom:12px">Escolha os detalhes da sua visita para recalcular a projeção de ocupação (IOD Projetado):</p>
    <div class="pulse-sim-form">
      <label>Data da Visita
        <input type="date" id="simDate" value="${todayStr}" min="${todayStr}">
      </label>
      <label>Horário Previsto
        <input type="time" id="simTime" value="20:00" step="900">
      </label>
      <label>Pessoas (Adultos + Crianças)
        <select id="simGuests">
          <option value="1">1 Pessoa</option>
          <option value="2" selected>2 Pessoas</option>
          <option value="3">3 Pessoas</option>
          <option value="4">4 Pessoas</option>
          <option value="5">5 Pessoas</option>
          <option value="6">6 Pessoas</option>
          <option value="8">8 Pessoas</option>
        </select>
      </label>
    </div>
    <div class="pulse-sim-actions" style="margin-top:14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <a id="btnPulseGoReserve" href="/reserva.html?slug=${encodeURIComponent(data.slug)}&date=${todayStr}&time=20:00&adults=2" class="button small" style="background:var(--copper);text-decoration:none;display:inline-flex;align-items:center;justify-content:center;min-height:38px">Reservar no Mapa →</a>
    </div>
  `;

  let hasUserSimulated = false;
  let lastPulseFetchAt = Date.now();

  setTimeout(() => {
    async function fetchCurrentPulse() {
      try {
        const res = await fetch(`/api/public/restaurants/${encodeURIComponent(data.slug)}/pulse`);
        if (res.ok) {
          const updatedPulse = await res.json();
          lastPulseFetchAt = Date.now();
          renderStatusCard(updatedPulse);
        }
      } catch (err) {
        console.error('Erro na atualização automática do pulse:', err);
      }
    }

    async function doSimulation() {
      const date = $('simDate')?.value;
      const time = $('simTime')?.value;
      const guests = $('simGuests')?.value || '2';
      if (!date || !time) return;

      const btnReserve = $('btnPulseGoReserve');
      if (btnReserve) {
        btnReserve.href = `/reserva.html?slug=${encodeURIComponent(data.slug)}&date=${encodeURIComponent(date)}&time=${encodeURIComponent(time)}&adults=${encodeURIComponent(guests)}`;
      }

      try {
        const res = await fetch(`/api/public/restaurants/${encodeURIComponent(data.slug)}/pulse?date=${encodeURIComponent(date)}&time=${encodeURIComponent(time)}&guests=${encodeURIComponent(guests)}`);
        if (res.ok) {
          const updatedPulse = await res.json();
          lastPulseFetchAt = Date.now();
          renderStatusCard(updatedPulse);
        }
      } catch (err) {
        console.error('Erro na simulação do pulse:', err);
      }
    }

    async function refreshPulse() {
      if (!document.body.contains(statusCard)) {
        if (pulseRefreshTimer) {
          clearInterval(pulseRefreshTimer);
          pulseRefreshTimer = null;
        }
        if (pulseVisibilityHandler) {
          document.removeEventListener('visibilitychange', pulseVisibilityHandler);
          pulseVisibilityHandler = null;
        }
        return;
      }
      if (hasUserSimulated) {
        await doSimulation();
      } else {
        await fetchCurrentPulse();
      }
    }

    const onSimChange = () => {
      hasUserSimulated = true;
      doSimulation();
    };

    $('simDate')?.addEventListener('change', onSimChange);
    $('simTime')?.addEventListener('change', onSimChange);
    $('simGuests')?.addEventListener('change', onSimChange);

    pulseRefreshTimer = setInterval(() => {
      if (!document.hidden) refreshPulse();
    }, PULSE_REFRESH_INTERVAL_MS);

    pulseVisibilityHandler = () => {
      if (!document.hidden && Date.now() - lastPulseFetchAt >= PULSE_REFRESH_INTERVAL_MS) {
        refreshPulse();
      }
    };
    document.addEventListener('visibilitychange', pulseVisibilityHandler);
  }, 100);

  bodyGrid.append(statusCard, simCard);
  panel.append(bodyGrid);
  return panel;
}

function render(data) {
  document.title = `${data.name} — Booking Restaurantes`;
  const root = $('detail');
  root.replaceChildren();
  if (data.media.length) root.append(gallery(data.media));
  const head = el('div', 'detail-head');
  head.append(el('h1', '', data.name));
  const meta = el('div', 'meta');
  const status = data.open_now === true ? ['open', 'Aberto agora'] : data.open_now === false ? ['closed', 'Fechado agora'] : ['unknown', 'Horário não informado'];
  meta.append(el('span', `pill ${status[0]}`, status[1]));
  if (data.price_range) meta.append(el('span', 'price', '$'.repeat(data.price_range)));
  for (const name of data.cuisines) meta.append(el('span', 'pill', name));
  head.append(meta);

  // Comodidades com iconografia profissional (Área Kids, Área Pets, Valet, Estacionamento)
  if (data.amenities && data.amenities.length) {
    const amenBox = el('div', 'detail-amenities-box');
    amenBox.style.cssText = 'display:flex; flex-wrap:wrap; gap:0.5rem; margin-top:0.6rem;';
    const icons = {
      kids_area: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="7" r="4"/><path d="M6 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><circle cx="17" cy="11" r="2"/></svg>`,
      pet_friendly: `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 13c-2 0-3.5 1.5-3.5 3.5 0 1.3.8 2.4 1.9 2.8.5.2 1 .2 1.6.2.5 0 1.1 0 1.6-.2 1.1-.4 1.9-1.5 1.9-2.8 0-2-1.5-3.5-3.5-3.5zm-5-2a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm10 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM4.5 14a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6zm15 0a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z"/></svg>`,
      valet_parking: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="9" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/><circle cx="12" cy="15" r="1"/></svg>`,
      parking_lot: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 16V8h4a3 3 0 0 1 0 6H9"/></svg>`
    };
    for (const a of data.amenities) {
      const b = el('span', 'pill amenity-pill');
      b.style.cssText = 'display:inline-flex; align-items:center; gap:0.4rem; background:#f1f5f9; color:#334155; border:1px solid #cbd5e1; font-weight:600; font-size:0.85rem; padding:0.25rem 0.65rem; border-radius:16px;';
      b.innerHTML = `${icons[a.amenity_key] || ''} <span>${a.name}</span>`;
      amenBox.append(b);
    }
    head.append(amenBox);
  }

  // Bloco Eventos & Estrutura + Garçom Exclusivo
  const eventTags = [];
  if (Number(data.accepts_corporate_events || 0) === 1) eventTags.push('🏢 Eventos Corporativos');
  if (Number(data.accepts_birthday_events || 0) === 1) eventTags.push('🎂 Aniversários');
  if (Number(data.accepts_group_events || 0) === 1) eventTags.push('🥂 Confraternizações');
  if (Number(data.has_private_event_space || 0) === 1) eventTags.push('🚪 Espaço Privativo / VIP');
  if (Number(data.events_fixed_menu_available || 0) === 1) eventTags.push('📋 Menu fechado / pacotes');
  if (eventTags.length || Number(data.events_max_capacity || 0) > 0 || data.dedicated_waiter?.enabled) {
    const evtCard = el('div', 'detail-events-box');
    evtCard.style.cssText = 'margin-top:0.75rem;padding:0.85rem 1rem;border-radius:12px;border:1px solid #cbd5e1;background:#f8fafc;';
    const parts = [];
    if (eventTags.length) parts.push(`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;">${eventTags.map(t => `<span style="background:#e0f2fe;color:#075985;padding:2px 9px;border-radius:999px;font-size:0.8rem;font-weight:700;">${t}</span>`).join('')}</div>`);
    if (Number(data.events_max_capacity || 0) > 0) parts.push(`<div style="font-size:0.85rem;color:#334155;">👥 Capacidade máxima para eventos: <strong>${data.events_max_capacity} lugares</strong></div>`);
    if (data.events_notes) parts.push(`<div style="font-size:0.83rem;color:#475569;margin-top:3px;">${data.events_notes}</div>`);
    if (data.dedicated_waiter?.enabled) {
      const dwStatus = data.dedicated_waiter.available
        ? `<span style="color:#166534;font-weight:700;">⭐ Garçom Exclusivo Disponível</span> (${Math.round(data.dedicated_waiter.price || 0).toLocaleString('pt-BR')} ${data.dedicated_waiter.currency_code || data.currency_code || 'PYG'})`
        : `<span style="color:#991b1b;font-weight:700;">Garçom Exclusivo Indisponível no momento</span>`;
      parts.push(`<div style="font-size:0.84rem;margin-top:5px;">${dwStatus}</div>`);
    }
    parts.push(`<div style="margin-top:8px;"><a href="/reserva.html?slug=${encodeURIComponent(data.slug)}&special=1" class="button small primary" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px;">✨ Solicitar Evento / Reserva Especial</a></div>`);
    evtCard.innerHTML = parts.join('');
    head.append(evtCard);
  }

  // Ações do cliente (Favoritar + Compartilhar + Avaliações 0–5)
  const ratingRow = el('div', '');
  ratingRow.style.cssText = 'margin-top:0.5rem;display:flex;gap:8px;flex-wrap:wrap;align-items:center;';
  const rCount = Number(data.rating_count || 0);
  const rPill = el('span', `rating-pill rating-band-${data.rating_band?.key || 'none'}`);
  if (rCount > 0 && data.rating_avg !== null && data.rating_avg !== undefined) {
    rPill.innerHTML = `Restaurante ${Number(data.rating_avg).toFixed(1).replace('.', ',')} <span class="rating-count">(${rCount})</span>`;
  } else {
    rPill.textContent = 'Sem avaliações';
  }
  ratingRow.append(rPill);
  if (Number(data.service_rating_count || 0) > 0 && data.service_rating_avg !== null) {
    const sPill = el('span', `rating-pill rating-pill-sm rating-band-${data.service_rating_band?.key || 'none'}`);
    sPill.innerHTML = `Atendimento ${Number(data.service_rating_avg).toFixed(1).replace('.', ',')} <span class="rating-count">(${data.service_rating_count})</span>`;
    ratingRow.append(sPill);
  }
  head.append(ratingRow);

  const partnersBox = el('div', 'detail-partners-action');
  partnersBox.style.cssText = 'margin-top:0.75rem;display:flex;gap:10px;flex-wrap:wrap;align-items:center;';

  const favBtn = el('button', 'fav-rest-btn', '♡ Favoritar');
  favBtn.type = 'button';
  favBtn.id = 'btnFavRestaurant';
  let isFavorited = false;
  async function syncFavState() {
    const acc = window.CustomerAuth?.getAccount?.();
    if (!acc) { isFavorited = false; favBtn.classList.remove('active'); favBtn.textContent = '♡ Favoritar'; return; }
    try {
      const r = await fetch('/api/customer/favorites', { credentials: 'same-origin' });
      if (!r.ok) return;
      const j = await r.json();
      isFavorited = (j.favorites || []).some(f => f.id === data.id);
      favBtn.classList.toggle('active', isFavorited);
      favBtn.textContent = isFavorited ? '♥ Favoritado' : '♡ Favoritar';
    } catch {}
  }
  favBtn.addEventListener('click', async () => {
    const acc = await window.CustomerAuth?.require?.('Entre ou crie sua conta para salvar este restaurante nos favoritos.');
    if (!acc) return;
    const method = isFavorited ? 'DELETE' : 'POST';
    const url = isFavorited ? `/api/customer/favorites/${encodeURIComponent(data.id)}` : '/api/customer/favorites';
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: isFavorited ? undefined : JSON.stringify({ restaurant_id: data.id })
    });
    if (res.ok) await syncFavState();
  });
  window.addEventListener('customer-auth:changed', syncFavState);
  syncFavState();
  partnersBox.append(favBtn);
  const shareRestBtn = el('button', 'share-inline-btn', '🔗 Compartilhar restaurante');
  shareRestBtn.type = 'button';
  shareRestBtn.addEventListener('click', () => shareTargetLink({
    title: data.name,
    url: `${location.origin}/detalhe.html?slug=${encodeURIComponent(data.slug)}`,
    target_type: 'restaurant',
    target_id: data.id,
    restaurant_id: data.id,
    btn: shareRestBtn
  }));
  partnersBox.append(shareRestBtn);
  head.append(partnersBox);

  async function shareTargetLink({ title, url, target_type, target_id, restaurant_id, btn }) {
    const acc = window.CustomerAuth?.getAccount?.();
    const refUrl = acc?.user_id ? `${url}${url.includes('?') ? '&' : '?'}ref=${encodeURIComponent(acc.user_id)}` : url;
    try {
      if (navigator.share) {
        await navigator.share({ title, url: refUrl }).catch(() => {});
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(refUrl).catch(() => {});
      }
      if (acc) {
        const res = await fetch('/api/customer/shares', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ target_type, target_id, restaurant_id })
        });
        const out = await res.json().catch(() => ({}));
        if (btn) {
          const orig = btn.textContent;
          btn.textContent = out.awarded ? `✓ Compartilhado (+${out.points} pts)` : '✓ Link copiado';
          setTimeout(() => { btn.textContent = orig; }, 2200);
        }
      } else if (btn) {
        const orig = btn.textContent;
        btn.textContent = '✓ Link copiado';
        setTimeout(() => { btn.textContent = orig; }, 1800);
      }
    } catch {}
  }

  root.append(head);
  root.append(pulseSection(data));
  const grid = el('div', 'detail-grid');
  const main = el('div'); const side = el('div');
  for (const panel of [menuPanel(data), tablesPanel(data)]) if (panel) main.append(panel);
  if (data.hours.length) side.append(hoursPanel(data));
  const contact = contactPanel(data); if (contact) side.append(contact);
  if (main.children.length) grid.append(main);
  if (side.children.length) grid.append(side);
  if (grid.children.length === 1) grid.style.gridTemplateColumns = '1fr';
  if (grid.children.length) root.append(grid);
}

async function load() {
  const slug = new URLSearchParams(location.search).get('slug');
  setupPizzaConfigEvents();
  if (!slug) { notice('Restaurante não informado. Volte à busca e escolha um restaurante.'); return; }
  try {
    const response = await fetch(`/api/public/restaurants/${encodeURIComponent(slug)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Não foi possível carregar o restaurante.');
    render(data);
    const kdsNav = document.querySelector('.bottom-nav a[href*="kds.html"]');
    if (kdsNav && data.id) kdsNav.href = `/kds.html?restaurant_id=${encodeURIComponent(data.id)}`;
    const recNav = document.querySelector('.bottom-nav a[href*="recepcao.html"]');
    if (recNav && data.id) recNav.href = `/recepcao.html?restaurant_id=${encodeURIComponent(data.id)}`;
    const resNav = document.querySelector('.bottom-nav a[href*="reserva.html"]');
    if (resNav && data.slug) resNav.href = `/reserva.html?slug=${encodeURIComponent(data.slug)}`;
    // Telemetria IPR do Restaurant Pulse
    fetch(`/api/public/restaurants/${encodeURIComponent(slug)}/pulse/track-view`, { method: 'POST' }).catch(() => {});
  } catch (error) { notice(error.message); }
}
load();
