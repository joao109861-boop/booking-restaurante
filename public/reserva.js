// ==========================================================================
// RESERVA DE MESA — CLIENT FLOW (ETAPA 2)
// ==========================================================================

const $ = id => document.getElementById(id);

const urlParams = new URLSearchParams(location.search);
const preselectedTableIds = urlParams.get('tables')?.split(',').filter(Boolean) || (urlParams.get('table_id') ? [urlParams.get('table_id')] : []);
const preAdults = parseInt(urlParams.get('adults') || '0', 10);
const preDate = urlParams.get('date');
const preTime = urlParams.get('time');
const preDuration = parseInt(urlParams.get('duration_min') || urlParams.get('duration') || '90', 10);

const state = {
  slug: urlParams.get('slug') || 'casa-assuncao',
  step: 1,
  restaurant: null,
  date: preDate || new Date().toISOString().split('T')[0],
  time: preTime || '20:00',
  durationMin: preDuration > 0 ? preDuration : 90,
  adults: preAdults > 0 ? preAdults : 2,
  children: 0,
  babies: 0,
  maxCapacity: preAdults > 0 ? preAdults : 2,
  tables: [],
  selectedTables: [], // Array de mesas selecionadas (permite selecionar múltiplas mesas)
  specialResources: [],
  selectedResources: {}, // { resource_id: quantity }
  groupingRequested: false,
  groupingTarget: '',
  dedicatedWaiterRequested: false,
  dedicatedWaiter: null,
  maxAvailableCombinedCapacity: 0,
  specialNotes: '',
  specialReq: {
    tableIds: [],
    tableCodes: [],
    mapX: null,
    mapY: null
  },
  menuProducts: [],
  cartDishes: [], // [{ product, quantity, notes }]
  dishSearchQuery: '',
  expandedDishId: undefined,
  lightbox: {
    images: [],
    index: 0,
    title: ''
  },
  customer: {
    name: '',
    phone: '',
    email: ''
  },
  confirmedReservation: null,
  primaryTableToken: null,
  depositPayment: null,
  depositMethod: 'pix_qr',
  depositTimerId: null,
  depositPollId: null
};

function formatCurrency(amount, currency = 'PYG') {
  return `${Math.round(amount || 0).toLocaleString('pt-BR')} ${currency}`;
}

function notice(msg, isError = true) {
  const n = $('notice');
  if (!n) return;
  n.innerHTML = msg ? `<div class="notice ${isError ? 'error' : 'success'}">${msg}</div>` : '';
}

// Inicialização dos Contadores de Convidados
function initGuestCounters() {
  document.querySelectorAll('.btn-counter').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.target;
      const delta = parseInt(btn.dataset.delta, 10);
      const input = $(targetId);
      if (!input) return;
      let val = parseInt(input.value || '0', 10) + delta;
      const min = parseInt(input.min || '0', 10);
      const max = parseInt(input.max || '30', 10);
      if (val < min) val = min;
      if (val > max) val = max;
      input.value = val;

      // Sincroniza estado
      if (targetId === 'adultsCount') state.adults = val;
      if (targetId === 'childrenCount') state.children = val;
      if (targetId === 'babiesCount') state.babies = val;

      const totalExpected = state.adults + state.children + state.babies;
      if (targetId !== 'maxCapacityCount') {
        state.maxCapacity = Math.max(state.maxCapacity, totalExpected);
        if ($('maxCapacityCount')) $('maxCapacityCount').value = state.maxCapacity;
      } else {
        state.maxCapacity = Math.max(val, totalExpected);
        input.value = state.maxCapacity;
      }

      updateStep1Summary();
    });
  });

  if ($('adultsCount')) $('adultsCount').value = state.adults;
  if ($('maxCapacityCount')) $('maxCapacityCount').value = state.maxCapacity;

  const todayIso = new Date().toISOString().split('T')[0];
  if ($('resDate')) {
    $('resDate').value = state.date;
    $('resDate').min = todayIso;
    $('resDate').addEventListener('change', e => { state.date = e.target.value; });
  }
  if ($('resTime')) {
    $('resTime').value = state.time;
    $('resTime').addEventListener('change', e => { state.time = e.target.value; });
  }
  if ($('resDuration')) {
    $('resDuration').value = state.durationMin;
    $('resDuration').addEventListener('change', e => { state.durationMin = parseInt(e.target.value, 10); });
  }

  updateStep1Summary();
}

function updateStep1Summary() {
  const total = state.adults + state.children + state.babies;
  const guestSummary = $('summaryGuestCount');
  if (guestSummary) {
    guestSummary.textContent = `${total} ${total === 1 ? 'pessoa' : 'pessoas'} (${state.adults} adultos${state.children ? ', ' + state.children + ' crianças' : ''}${state.babies ? ', ' + state.babies + ' bebês' : ''})`;
  }
  const maxCap = $('summaryMaxCapacity');
  if (maxCap) {
    maxCap.textContent = state.maxCapacity;
  }
}

// Navegação entre Passos (1 a 6)
function setStep(newStep) {
  const depositPane = $('stepDepositPayment');
  const approvePane = $('stepApproveCheckin');
  const invitePane = $('stepGuestInvite');
  const isSpecial = ['deposit', 'approve_checkin', 'invite'].includes(newStep);

  if (depositPane) depositPane.hidden = (newStep !== 'deposit');
  if (approvePane) approvePane.hidden = (newStep !== 'approve_checkin');
  if (invitePane) invitePane.hidden = (newStep !== 'invite');

  if (isSpecial) {
    state.step = newStep === 'deposit' ? 5 : 6;
    document.querySelectorAll('.res-step').forEach(btn => {
      const s = parseInt(btn.dataset.step, 10);
      btn.classList.toggle('active', s === state.step);
      btn.classList.toggle('completed', s < state.step);
    });
    document.querySelectorAll('.res-step-pane').forEach(pane => pane.classList.remove('active'));
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }

  state.step = newStep;
  document.querySelectorAll('.res-step').forEach(btn => {
    const s = parseInt(btn.dataset.step, 10);
    btn.classList.toggle('active', s === newStep);
    btn.classList.toggle('completed', s < newStep);
  });

  document.querySelectorAll('.res-step-pane').forEach((pane, idx) => {
    pane.classList.toggle('active', idx + 1 === newStep);
  });

  window.scrollTo({ top: 0, behavior: 'smooth' });

  if (newStep === 2) renderStep2Layout();
  if (newStep === 3) renderSpecialResources();
  if (newStep === 4) renderDishesCatalog();
  if (newStep === 5) renderStep5Summary();
}

// Ícone SVG Geométrico das Mesas por Tipo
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

// Alocação Automática e Disponibilidade de Mesas
async function ensureTableAssigned() {
  try {
    const url = `/api/public/restaurants/${encodeURIComponent(state.slug)}/reservation-availability?date=${state.date}&time=${state.time}&adults=${state.adults}&children=${state.children}&babies=${state.babies}&duration_min=${state.durationMin}`;
    const res = await fetch(url);
    const data = await res.json();
    if (!res.ok) return;

    state.tables = data.tables || [];
    state.dedicatedWaiter = data.dedicated_waiter || null;
    state.maxAvailableCombinedCapacity = Number(data.max_available_combined_capacity || 0);
    if (!state.dedicatedWaiter?.available) {
      state.dedicatedWaiterRequested = false;
    }

    // 1. Se vieram mesas pré-selecionadas na URL (ex: vindas do layout de detalhe.html)
    if (preselectedTableIds.length > 0 && state.selectedTables.length === 0) {
      state.selectedTables = state.tables.filter(t => preselectedTableIds.includes(t.id) && t.status_color === 'green');
    }

    // 2. Se nenhuma mesa estiver selecionada, seleciona a melhor mesa livre por padrão (bebês não ocupam lugar)
    if (state.selectedTables.length === 0 && state.tables.length > 0) {
      const seatedGuests = state.adults + state.children;
      const available = state.tables.filter(t => t.status_color === 'green');
      const sorted = [...available].sort((a, b) => (a.capacity_max || 4) - (b.capacity_max || 4));
      const bestFit = sorted.find(t => (t.capacity_max || 4) >= seatedGuests) || sorted[sorted.length - 1] || null;
      if (bestFit && bestFit.status_color === 'green' && (bestFit.capacity_max || 4) >= seatedGuests) {
        state.selectedTables = [bestFit];
      }
    }
    updateOverCapacityBanners();
    renderDedicatedWaiterCard();
  } catch (err) {
    console.warn('Erro ao verificar disponibilidade de mesas:', err);
  }
}

// Passo 2: Renderização Oficial das Áreas e Layout do Restaurante
function renderStep2Layout() {
  const container = $('step2AreasAndLayout');
  if (!container) return;
  container.innerHTML = '';

  const data = state.restaurant;
  if (!data) return;

  const tables = data.tables || [];
  const kinds = { indoor: 'Ambiente interno', outdoor: 'Ambiente externo', terrace: 'Terraço' };

  // 1. Bloco de Áreas
  if (data.areas?.length) {
    const list = document.createElement('div');
    list.className = 'area-list';
    for (const area of data.areas) {
      const item = document.createElement('div');
      item.className = 'area-item';
      const info = document.createElement('div');
      const extras = [kinds[area.kind] || area.kind, area.climate_controlled ? 'Climatizado' : '', area.heated ? 'Aquecido' : ''].filter(Boolean).join(' · ');
      info.innerHTML = `<strong>${area.name}</strong><br><small style="color:#64748b;">${extras}</small>`;
      const seatsSpan = document.createElement('span');
      seatsSpan.textContent = `${area.table_count || 0} mesa(s) · ${area.seats || 0} lugares`;
      item.append(info, seatsSpan);
      list.append(item);
    }
    container.append(list);
  }

  // 2. Tipos de Mesas
  if (data.table_types?.length) {
    const types = document.createElement('div');
    types.className = 'option-values';
    types.style.cssText = 'margin-top: 12px; margin-bottom: 12px; display: flex; flex-wrap: wrap; gap: 6px;';
    for (const type of data.table_types) {
      const span = document.createElement('span');
      span.className = 'pill';
      span.style.cssText = 'background: #f8fafc; border: 1px solid #cbd5e1; padding: 4px 10px; border-radius: 12px; font-weight: 600; font-size: 0.85rem;';
      span.textContent = `${type.name} × ${type.count}`;
      types.append(span);
    }
    container.append(types);
  }

  // 3. Layout com Zoom e Mesas Interativas Oficiais
  if (data.layout_image_url) {
    const wrapper = document.createElement('div');
    wrapper.className = 'layout-viewport-wrapper';

    const toolbar = document.createElement('div');
    toolbar.className = 'layout-zoom-toolbar';
    const zoomOut = document.createElement('button');
    zoomOut.type = 'button';
    zoomOut.className = 'zoom-btn';
    zoomOut.textContent = '−';
    zoomOut.title = 'Diminuir zoom';

    const zoomLevel = document.createElement('span');
    zoomLevel.className = 'zoom-level';
    zoomLevel.textContent = '100%';

    const zoomIn = document.createElement('button');
    zoomIn.type = 'button';
    zoomIn.className = 'zoom-btn';
    zoomIn.textContent = '+';
    zoomIn.title = 'Aumentar zoom';

    const zoomReset = document.createElement('button');
    zoomReset.type = 'button';
    zoomReset.className = 'zoom-btn';
    zoomReset.textContent = '↺';
    zoomReset.title = 'Redefinir visualização';

    toolbar.append(zoomOut, zoomLevel, zoomIn, zoomReset);
    wrapper.append(toolbar);

    const scrollPane = document.createElement('div');
    scrollPane.className = 'layout-scroll-pane';
    const canvas = document.createElement('div');
    canvas.className = 'detail-layout-canvas';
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

    const img = document.createElement('img');
    img.src = data.layout_image_url;
    img.alt = 'Planta do salão';
    img.loading = 'lazy';
    canvas.append(img);

    // Mapeia disponibilidade das mesas
    const availabilityMap = new Map();
    const cleaningMap = new Map();
    (state.tables || []).forEach(t => {
      availabilityMap.set(t.id, t.status_color || (t.available ? 'green' : 'red'));
      if (t.is_cleaning || t.current_status === 'cleaning') cleaningMap.set(t.id, true);
    });

    for (let i = 0; i < tables.length; i++) {
      const table = tables[i];
      if (table.layout_x == null || table.layout_y == null) continue;

      const isCleaningNow = Boolean(cleaningMap.get(table.id) || table.current_status === 'cleaning');
      const statusColor = availabilityMap.get(table.id) || (table.current_status === 'available' || table.current_status === 'cleaning' ? 'green' : (table.current_status === 'reserved' ? 'blue' : 'red'));
      let statusClass = 'status-available';
      let statusLabel = isCleaningNow ? 'Disponível (em preparo agora)' : 'Disponível';
      if (statusColor === 'blue') {
        statusClass = 'status-reserved';
        statusLabel = 'Reservada';
      } else if (statusColor === 'red') {
        statusClass = 'status-occupied';
        statusLabel = 'Ocupada';
      }

      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = `detail-table-marker ${statusClass}`;
      marker.style.left = `${Number(table.layout_x)}%`;
      marker.style.top = `${Number(table.layout_y)}%`;
      marker.title = `${table.table_code || 'Mesa'} — ${statusLabel} · Capacidade: ${table.capacity_max || 4} lug. (Toque para selecionar)`;
      marker.setAttribute('aria-label', `${table.table_code || 'Mesa'} - ${statusLabel}`);
      marker.innerHTML = tableTypeIcon(table.icon_key);
      marker.setAttribute('data-table-id', table.id);
      if (isCleaningNow && statusColor === 'green') {
        const cleanTag = document.createElement('span');
        cleanTag.className = 'detail-table-forecast';
        cleanTag.style.cssText = 'background:#7c3aed;color:#fff;';
        cleanTag.textContent = '🧹 Em preparo agora';
        marker.append(cleanTag);
      }

      if (state.selectedTables.some(t => t.id === table.id)) {
        marker.classList.add('is-selected', 'is-multi-selected');
        const badge = document.createElement('span');
        badge.className = 'table-select-badge';
        badge.textContent = `${state.selectedTables.findIndex(t => t.id === table.id) + 1}`;
        marker.append(badge);
      }

      marker.addEventListener('click', (e) => {
        e.stopPropagation();

        if (statusColor === 'red' || statusColor === 'blue') {
          notice(`A mesa ${table.table_code || ''} está ${statusLabel.toLowerCase()} para o horário selecionado. Toque em uma mesa verde (disponível).`);
          return;
        }

        const idx = state.selectedTables.findIndex(t => t.id === table.id);
        if (idx >= 0) {
          state.selectedTables.splice(idx, 1);
          marker.classList.remove('is-selected', 'is-multi-selected');
          marker.querySelector('.table-select-badge')?.remove();
        } else {
          state.selectedTables.push(table);
          marker.classList.add('is-selected', 'is-multi-selected');
          const badge = document.createElement('span');
          badge.className = 'table-select-badge';
          badge.textContent = `${state.selectedTables.length}`;
          marker.append(badge);
        }

        // Atualiza numeração dos badges
        state.selectedTables.forEach((t, j) => {
          const btn = canvas.querySelector(`[data-table-id="${t.id}"]`);
          const b = btn?.querySelector('.table-select-badge');
          if (b) b.textContent = `${j + 1}`;
        });

        updateSelectedTablesDetailsUI();
      });

      canvas.append(marker);
    }

    scrollPane.append(canvas);
    wrapper.append(scrollPane);
    container.append(wrapper);
  }

  updateSelectedTablesDetailsUI();
}

function updateSelectedTablesDetailsUI() {
  const details = $('selectedTableDetails');
  const warning = $('mapSelectionWarning');
  if (!details || !warning) return;

  if (!state.selectedTables.length) {
    details.hidden = true;
    warning.hidden = false;
    return;
  }

  details.hidden = false;
  warning.hidden = true;

  const totalCap = state.selectedTables.reduce((acc, t) => acc + (t.capacity_max || 4), 0);
  const totalMin = state.selectedTables.reduce((acc, t) => acc + (t.capacity_min || 1), 0);
  const codes = state.selectedTables.map(t => t.table_code || 'Mesa').join(' + ');
  const areas = [...new Set(state.selectedTables.map(t => t.area_name || 'Salão'))].join(', ');

  const badge = $('selTableBadge');
  if (badge) badge.textContent = state.selectedTables.length === 1 ? 'Mesa Selecionada' : `${state.selectedTables.length} Mesas Selecionadas (Juntas)`;

  if ($('selTableCode')) $('selTableCode').textContent = codes;
  if ($('selTableArea')) $('selTableArea').textContent = `Capacidade combinada: ${totalMin} a ${totalCap} lugares · ${areas}`;

  const tags = $('selTableTags');
  if (tags) {
    tags.innerHTML = '';
    if (state.selectedTables.some(t => t.climate_controlled)) tags.innerHTML += '<span class="pill">Climatizado</span> ';
    if (state.selectedTables.some(t => t.heated)) tags.innerHTML += '<span class="pill">Aquecido</span> ';
    if (state.selectedTables.length > 1) {
      tags.innerHTML += '<span class="pill" style="background:#eff6ff; color:#1d4ed8; border-color:#93c5fd;">Agrupamento Solicitado</span> ';
      state.groupingRequested = true;
      state.groupingTarget = `Agrupar mesas ${state.selectedTables.map(t => t.table_code).join(' e ')} para as ${state.time}`;
    }
  }

  const btn3 = $('btnGoToStep3');
  if (btn3) btn3.textContent = `Avançar com ${state.selectedTables.length === 1 ? 'esta Mesa' : state.selectedTables.length + ' Mesas'} →`;
  updateOverCapacityBanners();
}

function updateOverCapacityBanners() {
  const seatedGuests = state.adults + state.children;
  const maxCombined = state.maxAvailableCombinedCapacity || 0;
  const selectedCap = state.selectedTables.reduce((sum, t) => sum + Number(t.capacity_max || 0), 0);

  const b1 = $('overCapacityBannerStep1');
  if (b1) {
    const show1 = maxCombined > 0 && seatedGuests > maxCombined;
    b1.hidden = !show1;
    if (show1 && $('overCapacityTextStep1')) {
      $('overCapacityTextStep1').textContent = `Você solicitou ${seatedGuests} lugar(es) (adultos + crianças), mas a capacidade combinada disponível agora é de ${maxCombined} lugares. Envie uma Solicitação Especial / Corporativa para o restaurante organizar o espaço.`;
    }
  }

  const b2 = $('overCapacityBannerStep2');
  if (b2) {
    const show2 = (maxCombined > 0 && seatedGuests > maxCombined) || (state.selectedTables.length > 0 && seatedGuests > selectedCap);
    b2.hidden = !show2;
    if (show2 && $('overCapacityTextStep2')) {
      $('overCapacityTextStep2').textContent = seatedGuests > maxCombined && maxCombined > 0
        ? `A capacidade livre total (${maxCombined} lugares) é menor que seu grupo (${seatedGuests}). Envie uma Solicitação Especial / Corporativa.`
        : `As mesas selecionadas somam ${selectedCap} lugares, mas seu grupo precisa de ${seatedGuests}. Selecione mais mesas ou envie uma Solicitação Especial.`;
    }
  }
}

function renderDedicatedWaiterCard() {
  const badge = $('dedicatedWaiterBadge');
  const desc = $('dedicatedWaiterDesc');
  const chk = $('chkDedicatedWaiter');
  const lbl = $('dedicatedWaiterToggleLabel');
  if (!badge || !desc || !chk) return;

  const dw = state.dedicatedWaiter;
  if (dw && dw.available) {
    const formattedPrice = formatCurrency(dw.price, dw.currency_code || state.restaurant?.currency_code || 'PYG');
    badge.className = 'dw-badge available';
    badge.textContent = `Garçom Exclusivo Disponível — ${formattedPrice}`;
    desc.textContent = `Atendimento exclusivo dedicado à sua mesa (${dw.remaining} vaga(s) neste horário). Valor cobrado na conta final da mesa, sem sinal antecipado.`;
    chk.disabled = false;
    chk.checked = Boolean(state.dedicatedWaiterRequested);
    if (lbl) lbl.textContent = state.dedicatedWaiterRequested ? 'Selecionado' : 'Solicitar';
  } else {
    state.dedicatedWaiterRequested = false;
    chk.checked = false;
    chk.disabled = true;
    badge.className = 'dw-badge unavailable';
    badge.textContent = 'Garçom Exclusivo Indisponível';
    desc.textContent = dw?.reason || 'Serviço indisponível para o horário selecionado.';
    if (lbl) lbl.textContent = 'Indisponível';
  }

  chk.onchange = e => {
    if (chk.disabled) return;
    state.dedicatedWaiterRequested = e.target.checked;
    if (lbl) lbl.textContent = state.dedicatedWaiterRequested ? 'Selecionado' : 'Solicitar';
  };
}

// Passo 3: Recursos Especiais com Estoque Garantido
function renderSpecialResources() {
  const container = $('specialResourcesList');
  container.innerHTML = '';

  const resources = state.restaurant?.special_resources || [
    { id: 'res-baby', resource_key: 'high_chair', name: 'Cadeira para Bebê (Cadeirão)', total_quantity: 4 },
    { id: 'res-stroller', resource_key: 'stroller_space', name: 'Espaço para Carrinho de Bebê', total_quantity: 6 },
    { id: 'res-wheelchair', resource_key: 'wheelchair_access', name: 'Acesso para Cadeira de Rodas / Acessibilidade', total_quantity: 8 }
  ];

  resources.forEach(r => {
    const card = document.createElement('div');
    card.className = 'resource-card';
    const currentQty = state.selectedResources[r.id] || 0;

    card.innerHTML = `
      <div class="resource-card-info">
        <span class="resource-name">${r.name}</span>
        <span class="resource-stock">${r.total_quantity} disponíveis no restaurante</span>
      </div>
      <div class="counter-ctrls">
        <button type="button" class="btn-counter res-ctrl" data-id="${r.id}" data-delta="-1">-</button>
        <span id="qty-${r.id}" style="font-weight: 700; min-width: 20px; text-align: center;">${currentQty}</span>
        <button type="button" class="btn-counter res-ctrl" data-id="${r.id}" data-delta="1">+</button>
      </div>
    `;

    container.appendChild(card);
  });

  container.querySelectorAll('.res-ctrl').forEach(b => {
    b.addEventListener('click', () => {
      const id = b.dataset.id;
      const delta = parseInt(b.dataset.delta, 10);
      const resObj = resources.find(x => x.id === id);
      let curr = state.selectedResources[id] || 0;
      curr += delta;
      if (curr < 0) curr = 0;
      if (resObj && curr > resObj.total_quantity) curr = resObj.total_quantity;
      state.selectedResources[id] = curr;
      const span = document.getElementById(`qty-${id}`);
      if (span) span.textContent = curr;
    });
  });

  // Agrupamento
  $('chkGrouping').checked = state.groupingRequested;
  $('groupingFields').hidden = !state.groupingRequested;
  $('chkGrouping').onchange = e => {
    state.groupingRequested = e.target.checked;
    $('groupingFields').hidden = !state.groupingRequested;
    if (state.groupingRequested && !$('groupingTargetCode').value && state.selectedTable) {
      $('groupingTargetCode').value = `Para a mesa ${state.selectedTable.table_code}, agendar com agrupamento para as ${state.time}`;
    }
  };
  $('groupingTargetCode').value = state.groupingTarget;
  $('groupingTargetCode').oninput = e => { state.groupingTarget = e.target.value; };
  $('specialNotes').value = state.specialNotes;
  $('specialNotes').oninput = e => { state.specialNotes = e.target.value; };
  renderDedicatedWaiterCard();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function getDishImages(prod) {
  const raw = Array.isArray(prod?.images) && prod.images.length
    ? prod.images
    : (prod?.image_url ? [prod.image_url] : []);
  const seen = new Set();
  return raw.filter(url => {
    if (typeof url !== 'string' || !url.trim() || seen.has(url)) return false;
    seen.add(url);
    return true;
  });
}

function openDishLightbox(images, startIndex = 0, title = '') {
  if (!Array.isArray(images) || !images.length) return;
  const safeIndex = ((startIndex % images.length) + images.length) % images.length;
  state.lightbox = { images, index: safeIndex, title: title || 'Foto do prato' };
  renderDishLightbox();
  const modal = $('dishLightboxModal');
  if (modal) {
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
  }
}

function renderDishLightbox() {
  const { images, index, title } = state.lightbox;
  if (!images.length) return;
  const imgEl = $('dishLightboxImg');
  const titleEl = $('dishLightboxTitle');
  const counterEl = $('dishLightboxCounter');
  const prevBtn = $('btnLightboxPrev');
  const nextBtn = $('btnLightboxNext');

  if (imgEl) {
    imgEl.src = images[index];
    imgEl.alt = `${title} — foto ${index + 1}`;
  }
  if (titleEl) titleEl.textContent = title;
  if (counterEl) counterEl.textContent = `${index + 1} / ${images.length}`;
  const hasMultiple = images.length > 1;
  if (prevBtn) prevBtn.hidden = !hasMultiple;
  if (nextBtn) nextBtn.hidden = !hasMultiple;
}

function stepDishLightbox(delta) {
  const { images, index } = state.lightbox;
  if (images.length <= 1) return;
  state.lightbox.index = (index + delta + images.length) % images.length;
  renderDishLightbox();
}

function closeDishLightbox() {
  const modal = $('dishLightboxModal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  document.body.style.overflow = '';
  const imgEl = $('dishLightboxImg');
  if (imgEl) imgEl.src = '';
}

// Passo 4: Pratos Antecipados & Sinal
function renderDishesCatalog({ preserveScroll = false } = {}) {
  const dishesList = $('dishesList');
  if (!dishesList) return;
  const prevScrollTop = dishesList.scrollTop;
  dishesList.innerHTML = '';

  const searchInput = $('dishSearchInput');
  const searchClearBtn = $('dishSearchClear');
  if (searchInput && searchInput.value !== state.dishSearchQuery) {
    searchInput.value = state.dishSearchQuery;
  }
  if (searchClearBtn) {
    searchClearBtn.hidden = !state.dishSearchQuery;
  }

  const menu = state.restaurant?.menu || [];
  const allProducts = [];
  menu.forEach(cat => {
    (cat.products || []).forEach(p => {
      allProducts.push({ ...p, category_name: cat.name });
    });
  });

  if (!allProducts.length) {
    dishesList.innerHTML = '<div style="padding: 1rem; color: #64748b;">Nenhum prato disponível no cardápio online.</div>';
    updateCartView();
    return;
  }

  const canSeePrePrices = state.restaurant?.menu_price_visibility === 'pre_reservation';
  if (!canSeePrePrices) {
    const gate = document.createElement('div');
    gate.style.cssText = 'padding:12px 14px;margin-bottom:12px;border:1px solid #f2c997;background:#fff8ef;border-radius:12px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;';
    gate.innerHTML = `
      <span style="font-size:13px;color:#0F2A26;font-weight:600;">🔒 Entre ou crie sua conta para visualizar valores da pré-reserva e antecipar pratos.</span>
      <button type="button" class="button small" id="btnLoginForPreRes">Entrar / Criar conta</button>
    `;
    gate.querySelector('#btnLoginForPreRes').onclick = () => window.CustomerAuth?.openModal?.('login', 'Faça login para visualizar valores de pré-reserva e confirmar sua mesa.');
    dishesList.appendChild(gate);
  }

  const normalizedQuery = normalizeSearchText(state.dishSearchQuery);
  const filteredProducts = normalizedQuery
    ? allProducts.filter(prod => {
        const haystack = normalizeSearchText(`${prod.name || ''} ${prod.category_name || ''} ${prod.description || ''}`);
        return haystack.includes(normalizedQuery);
      })
    : allProducts;

  if (!filteredProducts.length) {
    const emptyBox = document.createElement('div');
    emptyBox.className = 'dish-empty-search';
    emptyBox.innerHTML = `
      <p>Nenhum prato encontrado para <strong>"${escapeHtml(state.dishSearchQuery)}"</strong>.</p>
      <button type="button" class="button ghost small" id="btnResetDishSearch">Limpar busca</button>
    `;
    emptyBox.querySelector('#btnResetDishSearch').addEventListener('click', () => {
      state.dishSearchQuery = '';
      state.expandedDishId = undefined;
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      renderDishesCatalog();
    });
    dishesList.appendChild(emptyBox);
    updateCartView();
    return;
  }

  if (state.expandedDishId === undefined || (state.expandedDishId !== null && !filteredProducts.some(p => p.id === state.expandedDishId))) {
    state.expandedDishId = filteredProducts[0].id;
  }

  filteredProducts.forEach(prod => {
    const isExpanded = state.expandedDishId === prod.id;
    const images = getDishImages(prod);
    const prepMin = Number(prod.preparation_time_min) > 0 ? Math.round(Number(prod.preparation_time_min)) : 25;
    const isAvailable = prod.available !== false;

    const card = document.createElement('article');
    card.className = `dish-card ${isExpanded ? 'is-expanded' : 'is-collapsed'}${!isAvailable ? ' is-unavailable' : ''}`;

    const priceHtml = canSeePrePrices && prod.price !== undefined
      ? `<span class="dish-price">${formatCurrency(prod.price, state.restaurant?.currency_code)}</span>`
      : `<span class="dish-price" style="color:#746f67;font-size:12px;">🔒 Login p/ pré-reserva</span>`;

    const thumbHtml = !isExpanded && images.length > 0
      ? `<img class="dish-thumb" src="${escapeHtml(images[0])}" alt="${escapeHtml(prod.name)}" loading="lazy">`
      : '';

    const categoryBadge = prod.category_name
      ? `<span class="dish-category-pill">${escapeHtml(prod.category_name)}</span>`
      : '';

    const unavailableBadge = !isAvailable
      ? '<span class="dish-unavailable-pill">Indisponível</span>'
      : '';

    const descPreviewHtml = !isExpanded && prod.description
      ? `<p class="dish-desc-preview">${escapeHtml(prod.description)}</p>`
      : '';

    const photoCountHtml = !isExpanded && images.length > 0
      ? `<span class="dish-photo-count">📷 ${images.length} ${images.length === 1 ? 'foto' : 'fotos'}</span>`
      : '';

    const expandHintHtml = !isExpanded
      ? '<span class="dish-expand-hint">Toque para ver mais ▾</span>'
      : '';

    const actionHtml = canSeePrePrices
      ? `<div class="dish-card-actions"><button type="button" class="button secondary small btn-add-dish" data-id="${escapeHtml(prod.id)}"${!isAvailable ? ' disabled' : ''}>+ Adicionar</button></div>`
      : '';

    let expandedHtml = '';
    if (isExpanded) {
      const descFullHtml = prod.description
        ? `<p class="dish-desc-full">${escapeHtml(prod.description)}</p>`
        : '';

      const galleryHtml = images.length > 0
        ? `<div class="dish-gallery" aria-label="Fotos de ${escapeHtml(prod.name)}">
            ${images.map((url, idx) => `
              <button type="button" class="dish-gallery-item" data-img-index="${idx}" aria-label="Ampliar foto ${idx + 1} de ${escapeHtml(prod.name)}">
                <img src="${escapeHtml(url)}" alt="${escapeHtml(prod.name)} — foto ${idx + 1}" loading="lazy">
                <span class="dish-gallery-zoom">🔍 Ampliar</span>
              </button>
            `).join('')}
          </div>`
        : '';

      expandedHtml = `
        <div class="dish-card-expanded">
          ${descFullHtml}
          ${galleryHtml}
          <div class="dish-expanded-footer">
            <button type="button" class="dish-collapse-btn">Recolher ▴</button>
          </div>
        </div>
      `;
    }

    card.innerHTML = `
      <div class="dish-card-top">
        <div class="dish-card-main" role="button" tabindex="0" aria-expanded="${isExpanded ? 'true' : 'false'}">
          ${thumbHtml}
          <div class="dish-info">
            <div class="dish-title-row">
              <h4>${escapeHtml(prod.name)}</h4>
              ${categoryBadge}
              ${unavailableBadge}
            </div>
            ${descPreviewHtml}
            <div class="dish-meta">
              ${priceHtml}
              <span>⏱ ~${prepMin} min preparo</span>
              ${photoCountHtml}
            </div>
            ${expandHintHtml}
          </div>
        </div>
        ${actionHtml}
      </div>
      ${expandedHtml}
    `;

    const toggleExpand = () => {
      state.expandedDishId = isExpanded ? null : prod.id;
      renderDishesCatalog({ preserveScroll: true });
    };

    const mainEl = card.querySelector('.dish-card-main');
    if (mainEl) {
      mainEl.addEventListener('click', toggleExpand);
      mainEl.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleExpand();
        }
      });
    }

    const addBtn = card.querySelector('.btn-add-dish');
    if (addBtn) {
      addBtn.addEventListener('click', e => {
        e.stopPropagation();
        if (!isAvailable) return;
        addDishToCart(prod);
      });
    }

    card.querySelectorAll('.dish-gallery-item').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.imgIndex || '0', 10);
        openDishLightbox(images, idx, prod.name);
      });
    });

    const collapseBtn = card.querySelector('.dish-collapse-btn');
    if (collapseBtn) {
      collapseBtn.addEventListener('click', e => {
        e.stopPropagation();
        state.expandedDishId = null;
        renderDishesCatalog({ preserveScroll: true });
      });
    }

    dishesList.appendChild(card);
  });

  dishesList.scrollTop = preserveScroll ? prevScrollTop : 0;
  updateCartView();
}

function addDishToCart(prod) {
  const existing = state.cartDishes.find(item => item.product.id === prod.id);
  if (existing) {
    existing.quantity += 1;
  } else {
    state.cartDishes.push({ product: prod, quantity: 1, notes: '' });
  }
  updateCartView();
}

function updateCartView() {
  const container = $('cartItems');
  const totalsBox = $('cartTotalsBox');
  container.innerHTML = '';

  if (!state.cartDishes.length) {
    container.innerHTML = '<div class="empty-cart-msg">Nenhum prato antecipado ainda. Você também pode pedir na mesa pelo Tablet ou com o Garçom.</div>';
    totalsBox.hidden = true;
    return;
  }

  totalsBox.hidden = false;
  let subtotal = 0;

  state.cartDishes.forEach((item, index) => {
    const itemTotal = item.product.price * item.quantity;
    subtotal += itemTotal;

    const row = document.createElement('div');
    row.className = 'cart-item-row';
    row.innerHTML = `
      <div>
        <div class="cart-item-name">${item.quantity}x ${item.product.name}</div>
        <small style="color: #64748b;">${formatCurrency(itemTotal, state.restaurant?.currency_code)}</small>
      </div>
      <button type="button" class="btn-remove-dish" title="Remover item" data-index="${index}">×</button>
    `;

    row.querySelector('.btn-remove-dish').addEventListener('click', () => {
      state.cartDishes.splice(index, 1);
      updateCartView();
    });

    container.appendChild(row);
  });

  const deposit = Math.round(subtotal * 0.30); // 30% sinal acordado
  $('cartSubtotal').textContent = formatCurrency(subtotal, state.restaurant?.currency_code);
  $('cartDeposit').textContent = formatCurrency(deposit, state.restaurant?.currency_code);
}

// Passo 5: Resumo e Confirmação
function renderStep5Summary() {
  $('sumRestName').textContent = state.restaurant?.name || 'Restaurante';
  $('sumDateTime').textContent = `${state.date} às ${state.time} (${state.durationMin} min)`;
  $('sumTable').textContent = state.selectedTables.length
    ? state.selectedTables.map(t => `${t.table_code} (${t.area_name || 'Salão'} · até ${t.capacity_max || 4} lug.)`).join(', ')
    : 'Mesa garantida';
  $('sumGuests').textContent = `${state.adults} Adultos, ${state.children} Crianças, ${state.babies} Bebês (Máx. esperado: ${state.maxCapacity})`;

  const specials = [];
  const resources = state.restaurant?.special_resources || [];
  for (const [rid, qty] of Object.entries(state.selectedResources)) {
    if (qty > 0) {
      const resObj = resources.find(r => r.id === rid);
      specials.push(`${qty}x ${resObj ? resObj.name : 'Recurso'}`);
    }
  }
  if (state.dedicatedWaiterRequested && state.dedicatedWaiter?.available) {
    specials.push(`⭐ Garçom Exclusivo (${formatCurrency(state.dedicatedWaiter.price, state.dedicatedWaiter.currency_code || state.restaurant?.currency_code)} — cobrado na conta final, sem sinal)`);
  }
  if (state.groupingRequested) {
    specials.push(`Agrupamento: "${state.groupingTarget || 'Solicitado'}"`);
  }
  $('sumSpecials').textContent = specials.length ? specials.join(' · ') : 'Nenhum pedido especial';

  if (state.cartDishes.length) {
    const dishCount = state.cartDishes.reduce((a, b) => a + b.quantity, 0);
    const subtotal = state.cartDishes.reduce((a, b) => a + (b.product.price * b.quantity), 0);
    const deposit = Math.round(subtotal * 0.30);
    $('sumDishes').textContent = `${dishCount} itens (${formatCurrency(subtotal, state.restaurant?.currency_code)})`;
    $('sumDepositRow').hidden = false;
    $('sumDeposit').textContent = `${formatCurrency(deposit, state.restaurant?.currency_code)} (Sinal obrigatório 30%)`;
    $('btnConfirmReservation').textContent = 'Ir para Pagamento do Sinal (30%) →';
  } else {
    $('sumDishes').textContent = 'Nenhum prato antecipado (pedir na mesa)';
    $('sumDepositRow').hidden = true;
    $('btnConfirmReservation').textContent = 'Confirmar Reserva Imediatamente ✓';
  }
}

// Execução da Confirmação da Reserva
async function submitReservation() {
  notice('');
  const acc = await window.CustomerAuth?.require?.('Entre ou crie sua conta para confirmar sua reserva.');
  if (!acc) return;
  syncCustomerFieldsFromAccount(acc);

  const custName = $('custName').value.trim();
  const custPhone = $('custPhone').value.trim();
  const custEmail = $('custEmail').value.trim();

  if (!custName) { notice('Por favor, informe seu nome completo.'); return; }
  if (!custPhone) { notice('Por favor, informe seu telefone/WhatsApp de contato.'); return; }

  if (!state.selectedTables.length) {
    await ensureTableAssigned();
  }

  const resourcesPayload = [];
  for (const [resource_id, quantity] of Object.entries(state.selectedResources)) {
    if (quantity > 0) resourcesPayload.push({ resource_id, quantity });
  }

  const advanceDishesPayload = state.cartDishes.map(item => ({
    product_id: item.product.id,
    quantity: item.quantity,
    unit_price: item.product.price,
    notes: item.notes || '',
    options_summary: ''
  }));

  const subtotal = state.cartDishes.reduce((a, b) => a + (b.product.price * b.quantity), 0);
  const depositAmount = Math.round(subtotal * 0.30);

  const payload = {
    customer_name: custName,
    customer_phone: custPhone,
    customer_email: custEmail,
    adults_count: state.adults,
    children_count: state.children,
    babies_count: state.babies,
    capacity_max_expected: state.maxCapacity,
    reservation_date: state.date,
    reservation_time: state.time,
    expected_duration_min: state.durationMin,
    table_ids: state.selectedTables.map(t => t.id),
    grouping_requested: state.groupingRequested,
    grouping_target_table_code: state.groupingTarget,
    dedicated_waiter_requested: Boolean(state.dedicatedWaiterRequested && state.dedicatedWaiter?.available),
    special_notes: state.specialNotes,
    resources: resourcesPayload,
    advance_dishes: advanceDishesPayload,
    deposit_amount: depositAmount,
    booking_for_other: Boolean($('chkBookingForOther')?.checked)
  };

  try {
    $('btnConfirmReservation').disabled = true;
    $('btnConfirmReservation').textContent = 'Confirmando reserva...';

    const res = await fetch(`/api/public/restaurants/${encodeURIComponent(state.slug)}/reservations`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (res.status === 401 && data.code === 'LOGIN_REQUIRED') {
      window.CustomerAuth?.openModal?.('login', data.error);
      return;
    }
    if (!res.ok) {
      if (data.code === 'OVER_CAPACITY') {
        notice(`${escapeHtml(data.error)} <button type="button" class="button small primary" style="margin-left:8px;" id="btnNoticeOpenSpecial">Solicitar Reserva Especial</button>`);
        $('btnNoticeOpenSpecial')?.addEventListener('click', () => openSpecialRequestModal());
        return;
      }
      if (data.code === 'CUSTOMER_TIME_CONFLICT' && data.conflict) {
        const c = data.conflict;
        if (data.same_restaurant) {
          notice(`${escapeHtml(data.error)} <button type="button" class="button small primary" style="margin-left:8px;" id="btnConflictOpenSpecial">Solicitação Especial / Grupo</button>`);
          $('btnConflictOpenSpecial')?.addEventListener('click', () => openSpecialRequestModal());
        } else {
          const depWarn = c.deposit_status === 'paid' ? ` (sinal pago de ${escapeHtml(c.currency_code || 'PYG')} ${Math.round(Number(c.deposit_amount || 0)).toLocaleString('pt-BR')})` : '';
          notice(`${escapeHtml(data.error)}${depWarn}<br><div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;"><button type="button" class="button small secondary" id="btnConflictPickOther">Escolher outro horário</button><button type="button" class="button small primary" id="btnConflictReplace">Cancelar anterior e reservar aqui</button></div>`);
          $('btnConflictPickOther')?.addEventListener('click', () => { notice(''); setStep(1); });
          $('btnConflictReplace')?.addEventListener('click', async () => {
            const doReplace = async (confirmForfeit = false) => {
              const rCancel = await fetch(`/api/public/reservations/${encodeURIComponent(c.id)}/cancel-and-replace`, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ confirm_forfeit_deposit: confirmForfeit })
              });
              const out = await rCancel.json();
              if (rCancel.status === 409 && out.code === 'DEPOSIT_FORFEIT_CONFIRMATION_REQUIRED') {
                if (confirm(out.message)) {
                  return doReplace(true);
                }
                return false;
              }
              if (!rCancel.ok) {
                notice(out.error || 'Não foi possível cancelar a reserva anterior.');
                return false;
              }
              return true;
            };
            const replaced = await doReplace(false);
            if (replaced) {
              notice('');
              await submitReservation();
            }
          });
        }
        return;
      }
      throw new Error(data.error || 'Não foi possível confirmar a reserva.');
    }

    state.confirmedReservation = data.reservation;
    const assigned = (data.tables && data.tables[0]) || state.selectedTables[0] || { table_code: 'Mesa Confirmada', area_name: 'Salão' };
    state.primaryTableToken = assigned?.qr_code_token || 'mesa-01-token';

    if (data.reservation?.deposit_status === 'pending' && data.payment) {
      openDepositCheckout({
        payment: data.payment,
        reservation: data.reservation,
        restaurant: state.restaurant,
        tables: data.tables || state.selectedTables
      });
      setStep('deposit');
      return;
    }

    setupStep6Success(data.reservation, assigned);
    setStep(6);
  } catch (err) {
    notice(err.message);
  } finally {
    $('btnConfirmReservation').disabled = false;
    $('btnConfirmReservation').textContent = state.cartDishes.length
      ? 'Ir para Pagamento do Sinal (30%) →'
      : 'Confirmar Reserva Imediatamente ✓';
  }
}

function stopDepositTimers() {
  if (state.depositTimerId) { clearInterval(state.depositTimerId); state.depositTimerId = null; }
  if (state.depositPollId) { clearInterval(state.depositPollId); state.depositPollId = null; }
}

function renderDepositMethodDetails(payment, restaurant) {
  const box = $('depositMethodDetails');
  if (!box || !payment) return;
  const m = state.depositMethod || payment.method || 'pix_qr';
  const amountStr = formatCurrency(payment.amount, payment.currency_code);
  const shareUrl = `${location.origin}/reserva.html?pay=${encodeURIComponent(payment.share_token)}`;

  if (m === 'pix_qr') {
    const qrSrc = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(payment.qr_payload || shareUrl)}`;
    box.innerHTML = `
      <div class="deposit-pix-box">
        <img src="${qrSrc}" alt="QR Code PIX/SIPAP de teste">
        <div class="deposit-pix-code">
          <p class="help" style="margin:0 0 6px"><strong>PIX / QR SIPAP (Sandbox):</strong> Escaneie ou copie o código abaixo e utilize os botões de simulação ao lado.</p>
          <textarea readonly aria-label="Código PIX copia e cola">${payment.qr_payload || ''}</textarea>
        </div>
      </div>
    `;
  } else if (m === 'card') {
    box.innerHTML = `
      <p class="help" style="margin:0 0 8px"><strong>Cartão de Crédito / Débito (Sandbox):</strong> Valor de <strong>${amountStr}</strong>. Preencha dados fictícios ou clique diretamente em <em>Simular Pagamento Aprovado</em>.</p>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <input type="text" placeholder="4111 •••• •••• 1111 (Cartão Teste)" style="padding:8px;border:1px solid #cbd5e1;border-radius:8px;grid-column:1/-1">
        <input type="text" placeholder="12/30" style="padding:8px;border:1px solid #cbd5e1;border-radius:8px">
        <input type="text" placeholder="123" style="padding:8px;border:1px solid #cbd5e1;border-radius:8px">
      </div>
    `;
  } else if (m === 'manual_whatsapp') {
    const restPhone = (restaurant?.phone || '').replace(/[^\d+]/g, '');
    const waText = encodeURIComponent(`Olá! Estou enviando o comprovante do sinal de ${amountStr} da reserva de ${state.confirmedReservation?.customer_name || 'cliente'} (${shareUrl}).`);
    const waHref = restPhone ? `https://wa.me/${restPhone.replace('+', '')}?text=${waText}` : `https://wa.me/?text=${waText}`;
    box.innerHTML = `
      <p class="help" style="margin:0 0 10px"><strong>Manual Assistido (WhatsApp / Recepção):</strong> Envie o comprovante de transferência/PIX para o restaurante. A Recepção pode aprovar no painel (<code>recepcao.html</code>) ou você pode testar via simulador.</p>
      <a href="${waHref}" target="_blank" rel="noopener noreferrer" class="button secondary small">💬 Enviar comprovante no WhatsApp do restaurante</a>
    `;
  } else {
    box.innerHTML = `
      <p class="help" style="margin:0"><strong>Pagamento em Espécie (Dinheiro):</strong> Realize o pagamento de <strong>${amountStr}</strong> diretamente na Recepção do estabelecimento. Assim que o atendente clicar em <strong>Confirmar Sinal</strong> no painel da Recepção (ou usando o simulador ao lado), sua reserva será confirmada e liberada para a cozinha.</p>
    `;
  }
}

function updateDepositStatusUi(payment) {
  const pill = $('depositStatusPill');
  const feedback = $('depositFeedback');
  const simBtns = [$('btnSimApprove'), $('btnSimDecline'), $('btnSimExpire')];

  if (pill) {
    pill.className = `deposit-status-pill ${payment.status}`;
    const labels = {
      pending: '⏳ Aguardando pagamento',
      paid: '✓ Sinal Pago e Confirmado',
      failed: '✕ Pagamento recusado — tente novamente',
      expired: '⏱ Prazo expirado — mesa liberada'
    };
    pill.textContent = labels[payment.status] || payment.status;
  }

  const isFinal = payment.status === 'paid' || payment.status === 'expired';
  simBtns.forEach(btn => { if (btn) btn.disabled = isFinal; });
  document.querySelectorAll('[data-deposit-method]').forEach(btn => { btn.disabled = isFinal; });

  if (feedback) {
    if (payment.status === 'failed') {
      feedback.hidden = false;
      feedback.textContent = 'O pagamento simulado foi recusado. Escolha outro meio ou tente novamente antes do término do prazo.';
    } else if (payment.status === 'expired') {
      feedback.hidden = false;
      feedback.textContent = 'O tempo limite de 15 minutos expirou. A reserva foi cancelada e a mesa foi liberada automaticamente.';
    } else {
      feedback.hidden = true;
      feedback.textContent = '';
    }
  }
}

function openDepositCheckout({ payment, reservation, restaurant, tables = [] }) {
  stopDepositTimers();
  state.depositPayment = payment;
  state.confirmedReservation = reservation;
  state.depositMethod = payment.method || 'pix_qr';

  if (restaurant) {
    state.restaurant = restaurant;
    if ($('restaurantName')) $('restaurantName').textContent = restaurant.name;
  }

  const primaryTable = tables[0] || { table_code: 'Mesa reservada', area_name: 'Salão', qr_code_token: state.primaryTableToken };
  if (primaryTable.qr_code_token) state.primaryTableToken = primaryTable.qr_code_token;

  $('depositRestaurantInfo').textContent = `${restaurant?.name || 'Restaurante'} · Conclua o sinal para confirmar a mesa e liberar os pratos antecipados.`;
  $('depositAmountDisplay').textContent = formatCurrency(payment.amount, payment.currency_code);
  $('depositGuestInfo').textContent = `${reservation.customer_name} · ${reservation.reservation_date} às ${reservation.reservation_time} · ${primaryTable.table_code || 'Mesa'}`;
  if ($('depositPayerName')) $('depositPayerName').value = payment.payer_name || '';

  const shareUrl = `${location.origin}/reserva.html?pay=${encodeURIComponent(payment.share_token)}`;
  $('depositShareLink').value = shareUrl;
  $('btnShareWhatsapp').href = `https://wa.me/?text=${encodeURIComponent(`Olá! Segue o link para pagar o sinal de ${formatCurrency(payment.amount, payment.currency_code)} da reserva em ${restaurant?.name || 'Restaurante'}: ${shareUrl}`)}`;

  document.querySelectorAll('[data-deposit-method]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.depositMethod === state.depositMethod);
  });

  renderDepositMethodDetails(payment, restaurant);
  updateDepositStatusUi(payment);

  const updateClock = () => {
    const el = $('depositCountdown');
    if (!el || !state.depositPayment) return;
    if (state.depositPayment.status === 'paid') { el.textContent = 'PAGO'; return; }
    if (state.depositPayment.status === 'expired') { el.textContent = '00:00'; return; }
    const diffMs = Math.max(0, Date.parse(state.depositPayment.expires_at) - Date.now());
    const totalSec = Math.floor(diffMs / 1000);
    const min = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const sec = String(totalSec % 60).padStart(2, '0');
    el.textContent = `${min}:${sec}`;
    if (totalSec === 0) {
      refreshDepositStatus();
    }
  };
  updateClock();
  state.depositTimerId = setInterval(updateClock, 1000);
  state.depositPollId = setInterval(() => {
    if (state.depositPayment?.status === 'pending' || state.depositPayment?.status === 'failed') {
      refreshDepositStatus(true);
    }
  }, 5000);
}

async function refreshDepositStatus(silent = false) {
  const token = state.depositPayment?.share_token || state.confirmedReservation?.id;
  if (!token) return;
  try {
    const r = await fetch(`/api/public/deposit-payments/${encodeURIComponent(token)}`);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Falha ao verificar status do sinal.');
    state.depositPayment = d.payment;
    state.confirmedReservation = d.reservation;
    updateDepositStatusUi(d.payment);
    if (d.payment.status === 'paid') {
      stopDepositTimers();
      const table = (d.tables && d.tables[0]) || state.selectedTables[0] || { table_code: 'Mesa Confirmada', area_name: 'Salão' };
      setupStep6Success(d.reservation, table);
      setStep(6);
    }
  } catch (err) {
    if (!silent) notice(err.message);
  }
}

async function selectDepositMethod(method) {
  if (!state.depositPayment) return;
  state.depositMethod = method;
  document.querySelectorAll('[data-deposit-method]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.depositMethod === method);
  });
  renderDepositMethodDetails(state.depositPayment, state.restaurant);

  try {
    const r = await fetch(`/api/public/deposit-payments/${encodeURIComponent(state.depositPayment.share_token)}/method`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        method,
        payer_name: $('depositPayerName')?.value?.trim() || null
      })
    });
    const d = await r.json();
    if (r.ok && d.payment) {
      state.depositPayment = d.payment;
      updateDepositStatusUi(d.payment);
    }
  } catch (_) {}
}

async function runDepositSimulation(action) {
  if (!state.depositPayment) return;
  try {
    const r = await fetch(`/api/public/deposit-payments/${encodeURIComponent(state.depositPayment.share_token)}/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        payer_name: $('depositPayerName')?.value?.trim() || null
      })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Erro ao simular pagamento.');
    state.depositPayment = d.payment;
    state.confirmedReservation = d.reservation;
    updateDepositStatusUi(d.payment);

    if (d.payment.status === 'paid') {
      stopDepositTimers();
      await refreshDepositStatus(true);
    } else if (d.payment.status === 'expired') {
      stopDepositTimers();
    }
  } catch (err) {
    notice(err.message);
  }
}

// Configura o Passo 6: "Estou a caminho" e QR Code de Check-in
function setupStep6Success(reservation, table) {
  $('resConfirmedId').textContent = reservation.id.slice(0, 8).toUpperCase();
  $('resConfirmedTable').textContent = `${table.table_code} (${table.area_name || 'Salão'})`;
  $('resConfirmedTime').textContent = `${reservation.reservation_date} às ${reservation.reservation_time} · ${reservation.adults_count} Adultos`;

  // QR Code para check-in imediato na mesa
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(location.origin + '/mesa.html?token=' + state.primaryTableToken)}`;
  $('qrPlaceholder').src = qrUrl;

  // Link para Tablet
  $('btnOpenTableTablet').href = `/mesa.html?token=${encodeURIComponent(state.primaryTableToken)}`;

  // Botão "Estou a caminho"
  const btnOnTheWay = $('btnOnTheWay');
  btnOnTheWay.onclick = async () => {
    try {
      btnOnTheWay.disabled = true;
      btnOnTheWay.textContent = 'Enviando aviso de deslocamento...';
      const r = await fetch(`/api/public/reservations/${reservation.id}/on-the-way`, { method: 'POST', credentials: 'same-origin' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Erro ao notificar.');

      $('onTheWayStatus').innerHTML = '<span class="status-indicator-dot active"></span> <span>A caminho! A cozinha já iniciou o preparo dos seus pratos.</span>';
      btnOnTheWay.className = 'button secondary';
      btnOnTheWay.textContent = '✓ Previsão Confirmada (A Cozinha Foi Avisada)';
      btnOnTheWay.disabled = true;
    } catch (e) {
      notice(e.message);
      btnOnTheWay.disabled = false;
      btnOnTheWay.textContent = '🚗 Estou a caminho! Iniciar preparo';
    }
  };

  // Carregar mesas livres para possível troca
  loadFreeTablesForSwitch();

  // Pré-autorização de convidados
  setupPreAuthorizedGuests(reservation);

  // Check-in Simulado
  $('btnSimulateCheckIn').onclick = async () => {
    try {
      const r = await fetch(`/api/public/tables/${state.primaryTableToken}/check-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reservation_id: reservation.id })
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Erro no check-in.');

      const fb = $('checkInFeedback');
      fb.hidden = false;
      fb.innerHTML = `✓ <strong>Check-in Realizado!</strong> Você está acomodado(a) na mesa ${table.table_code}. O cardápio digital do tablet está desbloqueado para pedidos.`;
    } catch (e) {
      notice(e.message);
    }
  };
}

// Carregar mesas livres para o select de troca
async function loadFreeTablesForSwitch() {
  const sel = $('selFreeTableSwitch');
  sel.innerHTML = '<option value="">Selecione uma mesa verde livre...</option>';
  try {
    const res = await fetch(`/api/public/tables/${state.primaryTableToken}/status`);
    const data = await res.json();
    if (!res.ok) return;

    const freeTables = data.free_tables_for_switch || [];
    if (!freeTables.length) {
      sel.innerHTML = '<option value="">Nenhuma outra mesa livre no momento</option>';
      return;
    }

    freeTables.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = `${t.table_code} (${t.area_name}) — Até ${t.capacity_max} lugares`;
      sel.appendChild(opt);
    });

    $('btnExecuteSwitch').onclick = async () => {
      const targetId = sel.value;
      if (!targetId) { notice('Selecione uma mesa para realizar a troca.'); return; }
      try {
        const swRes = await fetch(`/api/public/tables/${state.primaryTableToken}/switch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target_table_id: targetId })
        });
        const swData = await swRes.json();
        if (!swRes.ok) throw new Error(swData.error || 'Não foi possível trocar de mesa.');

        state.primaryTableToken = swData.new_qr_code_token;
        $('resConfirmedTable').textContent = swData.new_table_code;
        $('checkInFeedback').hidden = false;
        $('checkInFeedback').textContent = swData.message;
        notice('');
        loadFreeTablesForSwitch();
      } catch (err) {
        notice(err.message);
      }
    };
  } catch (e) {
    console.warn('Erro ao carregar mesas livres:', e);
  }
}

async function loadPreAuthorizedGuests(reservationId) {
  const list = $('preAuthGuestsList');
  if (!list) return;
  try {
    const res = await fetch(`/api/public/reservations/${encodeURIComponent(reservationId)}/guests`);
    const data = await res.json();
    if (!res.ok) return;
    const guests = data.guests || [];
    list.innerHTML = guests.length
      ? guests.map(g => `<span style="padding:3px 10px;border-radius:999px;background:#e0f2fe;color:#0369a1;font-size:12px;font-weight:700;">✓ ${g.guest_name}</span>`).join('')
      : '<span style="font-size:12px;color:#64748b;">Nenhum convidado pré-autorizado ainda.</span>';
  } catch (_) {}
}

function setupPreAuthorizedGuests(reservation) {
  if (!reservation?.id) return;
  const inviteUrl = `${location.origin}/reserva.html?invite=${encodeURIComponent(reservation.id)}`;
  if ($('guestInviteLink')) $('guestInviteLink').value = inviteUrl;
  if ($('btnShareInviteWhatsapp')) {
    $('btnShareInviteWhatsapp').href = `https://wa.me/?text=${encodeURIComponent(`Você foi convidado(a) para minha mesa em ${state.restaurant?.name || 'Restaurante'} (${reservation.reservation_date} às ${reservation.reservation_time})! Pré-autorize seu nome aqui para liberar seu check-in ao chegar: ${inviteUrl}`)}`;
  }
  if ($('btnCopyInviteLink')) {
    $('btnCopyInviteLink').onclick = async () => {
      try {
        await navigator.clipboard.writeText(inviteUrl);
        $('btnCopyInviteLink').textContent = '✓ Copiado!';
        setTimeout(() => { $('btnCopyInviteLink').textContent = '📋 Copiar convite'; }, 2000);
      } catch (_) {
        $('guestInviteLink')?.select();
      }
    };
  }
  if ($('btnAddPreAuthGuest')) {
    $('btnAddPreAuthGuest').onclick = async () => {
      const name = ($('guestPreAuthName')?.value || '').trim();
      if (!name) { notice('Informe o nome do convidado para pré-autorizar.'); return; }
      try {
        const res = await fetch(`/api/public/reservations/${encodeURIComponent(reservation.id)}/guests`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ guest_name: name })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Erro ao autorizar convidado.');
        $('guestPreAuthName').value = '';
        await loadPreAuthorizedGuests(reservation.id);
      } catch (err) {
        notice(err.message);
      }
    };
  }
  loadPreAuthorizedGuests(reservation.id);
}

async function openApproveCheckinScreen(approvalToken) {
  setStep('approve_checkin');
  const qEl = $('approveCheckinQuestion');
  const metaEl = $('approveCheckinMeta');
  const actionsEl = $('approveCheckinActions');
  const fbEl = $('approveCheckinFeedback');

  try {
    const res = await fetch(`/api/public/checkin-requests/${encodeURIComponent(approvalToken)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Solicitação não encontrada.');

    const req = data.request;
    const tableCode = data.table?.table_code || 'Mesa';
    const restName = data.restaurant?.name || 'Restaurante';
    if ($('restaurantName') && data.restaurant?.name) $('restaurantName').textContent = data.restaurant.name;

    qEl.textContent = `Usuário "${req.guest_name}" deseja realizar check-in na ${tableCode} — ${restName}. Permitir?`;
    metaEl.textContent = `Reserva de ${data.reservation_summary?.customer_name || 'Titular'} em ${data.reservation_summary?.reservation_date || ''} às ${data.reservation_summary?.reservation_time || ''}`;

    if (req.status !== 'pending') {
      if (actionsEl) actionsEl.hidden = true;
      if (fbEl) {
        fbEl.hidden = false;
        fbEl.textContent = req.status === 'approved'
          ? '✓ Check-in já foi autorizado anteriormente.'
          : (req.status === 'denied' ? '✕ Solicitação recusada anteriormente (garçom acionado).' : '⏱ Esta solicitação expirou.');
      }
      return;
    }

    const respond = async (decision) => {
      try {
        $('btnApproveGuestCheckin').disabled = true;
        $('btnDenyGuestCheckin').disabled = true;
        const r = await fetch(`/api/public/checkin-requests/${encodeURIComponent(approvalToken)}/respond`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision, resolved_by: 'owner_link' })
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Erro ao enviar resposta.');
        if (actionsEl) actionsEl.hidden = true;
        if (fbEl) {
          fbEl.hidden = false;
          fbEl.textContent = d.message;
        }
      } catch (err) {
        notice(err.message);
        $('btnApproveGuestCheckin').disabled = false;
        $('btnDenyGuestCheckin').disabled = false;
      }
    };

    $('btnApproveGuestCheckin').onclick = () => respond('approve');
    $('btnDenyGuestCheckin').onclick = () => respond('deny');
  } catch (err) {
    qEl.textContent = err.message;
    if (actionsEl) actionsEl.hidden = true;
  }
}

async function openGuestInviteScreen(reservationId) {
  setStep('invite');
  try {
    const res = await fetch(`/api/public/reservations/${encodeURIComponent(reservationId)}/guests`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Convite não encontrado.');
    if ($('restaurantName') && data.restaurant?.name) $('restaurantName').textContent = data.restaurant.name;
    $('inviteTitle').textContent = `Convite para mesa em ${data.restaurant?.name || 'Restaurante'}`;
    $('inviteSubtitle').textContent = `Reserva de ${data.reservation.customer_name} em ${data.reservation.reservation_date} às ${data.reservation.reservation_time}. Confirme seu nome para check-in automático ao chegar.`;

    $('btnSubmitInviteGuest').onclick = async () => {
      const name = ($('inviteGuestNameInput')?.value || '').trim();
      if (!name) { notice('Informe seu nome para confirmar a pré-autorização.'); return; }
      try {
        $('btnSubmitInviteGuest').disabled = true;
        const r = await fetch(`/api/public/reservations/${encodeURIComponent(reservationId)}/guests`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ guest_name: name })
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Não foi possível confirmar seu nome.');
        $('inviteFeedback').hidden = false;
        $('inviteFeedback').textContent = `✓ Pronto, ${name}! Ao chegar na mesa, informe este mesmo nome no tablet para fazer check-in imediato.`;
      } catch (err) {
        notice(err.message);
        $('btnSubmitInviteGuest').disabled = false;
      }
    };
  } catch (err) {
    $('inviteTitle').textContent = err.message;
    $('btnSubmitInviteGuest').disabled = true;
  }
}

// --- MODAL DE SOLICITAÇÃO ESPECIAL / CORPORATIVA / MESA PERSONALIZADA ---
function updateSrMapSummary() {
  const el = $('srMapSummary');
  if (!el) return;
  const parts = [];
  if (state.specialReq.tableCodes.length) {
    parts.push(`Mesas ref.: ${state.specialReq.tableCodes.join(', ')}`);
  }
  if (state.specialReq.mapX != null && state.specialReq.mapY != null) {
    parts.push(`Pino: (${Math.round(state.specialReq.mapX)}%, ${Math.round(state.specialReq.mapY)}%)`);
  }
  el.textContent = parts.length ? parts.join(' · ') : 'Clique no mapa ou em mesas de referência abaixo.';
}

function renderSpecialRequestMap() {
  const areaSel = $('srAreaSelect');
  if (areaSel) {
    areaSel.innerHTML = '<option value="">Sem preferência de ambiente</option>';
    (state.restaurant?.areas || []).forEach(a => {
      const opt = document.createElement('option');
      opt.value = a.id;
      opt.textContent = a.name;
      areaSel.appendChild(opt);
    });
  }

  const wrap = $('srMapWrap');
  const img = $('srMapImg');
  const tablesBox = $('srMapTables');
  const pin = $('srMapPin');
  if (!wrap || !img || !tablesBox) return;

  if (!state.restaurant?.layout_image_url) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  img.src = state.restaurant.layout_image_url;
  tablesBox.innerHTML = '';

  if (pin) {
    if (state.specialReq.mapX != null && state.specialReq.mapY != null) {
      pin.hidden = false;
      pin.style.left = `${state.specialReq.mapX}%`;
      pin.style.top = `${state.specialReq.mapY}%`;
    } else {
      pin.hidden = true;
    }
  }

  (state.restaurant?.tables || []).forEach(t => {
    if (t.layout_x == null || t.layout_y == null) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    const isSel = state.specialReq.tableIds.includes(t.id);
    btn.className = `sr-map-table-dot${isSel ? ' selected' : ''}`;
    btn.style.left = `${t.layout_x}%`;
    btn.style.top = `${t.layout_y}%`;
    btn.textContent = t.table_code;
    btn.title = `Marcar ${t.table_code} como referência`;
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const idx = state.specialReq.tableIds.indexOf(t.id);
      if (idx >= 0) {
        state.specialReq.tableIds.splice(idx, 1);
        state.specialReq.tableCodes.splice(idx, 1);
      } else {
        state.specialReq.tableIds.push(t.id);
        state.specialReq.tableCodes.push(t.table_code);
      }
      renderSpecialRequestMap();
      updateSrMapSummary();
    });
    tablesBox.appendChild(btn);
  });
}

async function openSpecialRequestModal() {
  const modal = $('specialRequestModal');
  if (!modal) return;
  $('srFeedback').innerHTML = '';
  $('specialRequestForm').hidden = false;
  $('srSuccessPane').hidden = true;
  $('srDate').value = $('resDate')?.value || state.date;
  $('srTime').value = $('resTime')?.value || state.time;
  $('srAdults').value = Math.max(1, state.adults || 2);
  $('srChildren').value = Math.max(0, state.children || 0);
  $('srBabies').value = Math.max(0, state.babies || 0);
  renderSpecialRequestMap();
  updateSrMapSummary();
  updateSrEventPolicyBanner();
  modal.hidden = false;
}

function updateSrEventPolicyBanner() {
  const banner = $('srEventPolicyBanner');
  const title = $('srEventPolicyTitle');
  const text = $('srEventPolicyText');
  if (!banner || !title || !text || !state.restaurant) return;
  const r = state.restaurant;
  const accepted = [];
  if (Number(r.accepts_corporate_events || 0) === 1) accepted.push('Corporativos');
  if (Number(r.accepts_birthday_events || 0) === 1) accepted.push('Aniversários');
  if (Number(r.accepts_group_events || 0) === 1) accepted.push('Confraternizações');
  if (Number(r.has_private_event_space || 0) === 1) accepted.push('Espaço Privativo/VIP');
  const maxCap = Number(r.events_max_capacity || 0);
  const reqAdults = Math.max(1, parseInt($('srAdults')?.value || '1', 10));
  const reqChildren = Math.max(0, parseInt($('srChildren')?.value || '0', 10));
  const reqTotal = reqAdults + reqChildren;

  if (!accepted.length && maxCap === 0) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  const exceeds = maxCap > 0 && reqTotal > maxCap;
  banner.style.background = exceeds ? '#fffbeb' : '#eff6ff';
  banner.style.borderColor = exceeds ? '#f59e0b' : '#93c5fd';
  banner.style.color = exceeds ? '#78350f' : '#1e3a8a';
  title.textContent = exceeds
    ? `Atenção: grupo acima da lotação sugerida (${maxCap} lugares)`
    : 'Política de Eventos do Restaurante';
  const parts = [];
  if (accepted.length) parts.push(`Aceita: ${accepted.join(', ')}`);
  if (maxCap > 0) parts.push(`Lotação máx. eventos: ${maxCap} lugares`);
  if (r.events_notes) parts.push(r.events_notes);
  if (exceeds) parts.push('Você ainda pode enviar a solicitação para consulta da gerência.');
  text.textContent = parts.join(' · ');
}

function closeSpecialRequestModal() {
  const modal = $('specialRequestModal');
  if (modal) modal.hidden = true;
}

function initSpecialRequestModal() {
  $('btnOpenSpecialRequest')?.addEventListener('click', openSpecialRequestModal);
  document.querySelectorAll('[data-open-special-request]').forEach(btn => {
    btn.addEventListener('click', openSpecialRequestModal);
  });
  $('btnCloseSpecialRequest')?.addEventListener('click', closeSpecialRequestModal);
  document.querySelectorAll('[data-sr-close]').forEach(el => {
    el.addEventListener('click', closeSpecialRequestModal);
  });

  document.querySelectorAll('.sr-type-card input[name="srType"]').forEach(radio => {
    radio.addEventListener('change', () => {
      document.querySelectorAll('.sr-type-card').forEach(c => c.classList.remove('active'));
      radio.closest('.sr-type-card')?.classList.add('active');
    });
  });

  $('srMapCanvas')?.addEventListener('click', e => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    state.specialReq.mapX = Number(x.toFixed(2));
    state.specialReq.mapY = Number(y.toFixed(2));
    renderSpecialRequestMap();
    updateSrMapSummary();
  });

  $('srAdults')?.addEventListener('input', updateSrEventPolicyBanner);
  $('srChildren')?.addEventListener('input', updateSrEventPolicyBanner);
  $('btnSrClearMap')?.addEventListener('click', () => {
    state.specialReq.tableIds = [];
    state.specialReq.tableCodes = [];
    state.specialReq.mapX = null;
    state.specialReq.mapY = null;
    if ($('srAreaSelect')) $('srAreaSelect').value = '';
    renderSpecialRequestMap();
    updateSrMapSummary();
  });

  $('specialRequestForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    $('srFeedback').innerHTML = '';

    const acc = await window.CustomerAuth?.require?.('Entre ou crie sua conta para enviar uma Solicitação Especial / Corporativa.');
    if (!acc) return;

    const reqType = document.querySelector('input[name="srType"]:checked')?.value || 'especial';
    const areaSel = $('srAreaSelect');
    const selectedAreaOpt = areaSel?.selectedOptions?.[0];
    const adults = Math.max(1, parseInt($('srAdults').value || '1', 10));
    const children = Math.max(0, parseInt($('srChildren').value || '0', 10));
    const babies = Math.max(0, parseInt($('srBabies').value || '0', 10));

    const payload = {
      request_type: reqType,
      reservation_date: $('srDate').value,
      reservation_time: $('srTime').value,
      adults_count: adults,
      children_count: children,
      babies_count: babies,
      party_size: adults + children + babies,
      company_or_occasion: $('srCompany').value.trim(),
      preferred_contact: $('srContactPref').value,
      desired_area_id: areaSel?.value || null,
      desired_area_name: areaSel?.value ? (selectedAreaOpt?.textContent || null) : null,
      desired_table_ids: state.specialReq.tableIds,
      desired_table_codes: state.specialReq.tableCodes.join(', ') || null,
      desired_map_x: state.specialReq.mapX,
      desired_map_y: state.specialReq.mapY,
      notes: $('srNotes').value.trim()
    };

    const btn = $('btnSubmitSpecialRequest');
    btn.disabled = true;
    btn.textContent = 'Enviando...';
    try {
      const res = await fetch(`/api/public/restaurants/${encodeURIComponent(state.slug)}/availability-inquiries`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.status === 401 && data.code === 'LOGIN_REQUIRED') {
        window.CustomerAuth?.openModal?.('login', data.error);
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Erro ao enviar solicitação.');

      const inq = data.inquiry;
      $('srProtocolCode').textContent = inq.protocol_code || `SOL-${String(inq.id).slice(0, 6).toUpperCase()}`;
      $('srSuccessSummary').textContent = `${inq.reservation_date} às ${inq.reservation_time} · ${inq.party_size} pessoa(s)${inq.desired_area_name ? ` · ${inq.desired_area_name}` : ''}.`;
      $('specialRequestForm').hidden = true;
      $('srSuccessPane').hidden = false;
    } catch (err) {
      $('srFeedback').innerHTML = `<div class="notice error">${escapeHtml(err.message)}</div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Enviar Solicitação ao Restaurante';
    }
  });
}

// Inicialização Geral da Página
async function init() {
  initGuestCounters();

  // Navegação dos botões de avançar/voltar (fluxo em 6 passos)
  $('btnGoToStep2').onclick = async () => {
    notice('');
    if ($('resDate')) state.date = $('resDate').value;
    if ($('resTime')) state.time = $('resTime').value;
    if ($('resDuration')) state.durationMin = parseInt($('resDuration').value, 10);
    try {
      await ensureTableAssigned();
    } catch (e) {
      console.warn('Erro ao alocar mesa:', e);
    }
    setStep(2);
  };
  $('btnBackToStep1').onclick = () => setStep(1);

  $('btnGoToStep3').onclick = () => {
    if (!state.selectedTables.length) {
      notice('Por favor, selecione ao menos uma mesa no layout para prosseguir ou envie uma Solicitação Especial / Corporativa.');
      updateOverCapacityBanners();
      return;
    }
    const seatedGuests = state.adults + state.children;
    const selectedCap = state.selectedTables.reduce((sum, t) => sum + Number(t.capacity_max || 0), 0);
    if (seatedGuests > selectedCap) {
      notice(`As mesas selecionadas comportam ${selectedCap} lugar(es) para ${seatedGuests} adulto(s)/criança(s). Selecione mais mesas ou envie uma Solicitação Especial / Corporativa.`);
      updateOverCapacityBanners();
      return;
    }
    notice('');
    setStep(3);
  };
  $('btnBackToStep2').onclick = () => setStep(2);

  $('btnGoToStep4').onclick = () => {
    state.specialNotes = $('specialNotes').value.trim();
    if ($('chkGrouping').checked) {
      state.groupingRequested = true;
      state.groupingTarget = $('groupingTargetCode').value.trim() || 'Agrupamento de mesas solicitado';
    } else {
      state.groupingRequested = false;
      state.groupingTarget = '';
    }
    setStep(4);
  };
  $('btnBackToStep3').onclick = () => setStep(3);

  $('btnGoToStep5').onclick = () => setStep(5);
  $('btnBackToStep4').onclick = () => setStep(4);
  $('btnConfirmReservation').onclick = submitReservation;

  const dishSearchInput = $('dishSearchInput');
  const dishSearchClear = $('dishSearchClear');
  if (dishSearchInput) {
    dishSearchInput.addEventListener('input', e => {
      state.dishSearchQuery = e.target.value;
      state.expandedDishId = undefined;
      if (dishSearchClear) dishSearchClear.hidden = !state.dishSearchQuery;
      renderDishesCatalog();
    });
  }
  if (dishSearchClear) {
    dishSearchClear.addEventListener('click', () => {
      state.dishSearchQuery = '';
      state.expandedDishId = undefined;
      if (dishSearchInput) {
        dishSearchInput.value = '';
        dishSearchInput.focus();
      }
      dishSearchClear.hidden = true;
      renderDishesCatalog();
    });
  }

  $('btnCloseDishLightbox')?.addEventListener('click', closeDishLightbox);
  initSpecialRequestModal();
  $('btnLightboxPrev')?.addEventListener('click', () => stepDishLightbox(-1));
  $('btnLightboxNext')?.addEventListener('click', () => stepDishLightbox(1));
  document.querySelectorAll('[data-lightbox-close]').forEach(el => {
    el.addEventListener('click', closeDishLightbox);
  });
  document.addEventListener('keydown', e => {
    const modal = $('dishLightboxModal');
    if (!modal || modal.hidden) return;
    if (e.key === 'Escape') closeDishLightbox();
    else if (e.key === 'ArrowLeft') stepDishLightbox(-1);
    else if (e.key === 'ArrowRight') stepDishLightbox(1);
  });

  document.querySelectorAll('[data-deposit-method]').forEach(btn => {
    btn.onclick = () => selectDepositMethod(btn.dataset.depositMethod);
  });
  $('btnSimApprove').onclick = () => runDepositSimulation('approve');
  $('btnSimDecline').onclick = () => runDepositSimulation('decline');
  $('btnSimExpire').onclick = () => runDepositSimulation('expire');
  $('btnRefreshDepositStatus').onclick = () => refreshDepositStatus(false);
  $('btnCopyShareLink').onclick = async () => {
    const val = $('depositShareLink')?.value;
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      $('btnCopyShareLink').textContent = '✓ Copiado!';
      setTimeout(() => { $('btnCopyShareLink').textContent = '📋 Copiar'; }, 2000);
    } catch (_) {
      $('depositShareLink')?.select();
    }
  };

  const approveCheckinParam = urlParams.get('approve_checkin');
  if (approveCheckinParam) {
    await openApproveCheckinScreen(approveCheckinParam);
    return;
  }

  const inviteParam = urlParams.get('invite');
  if (inviteParam) {
    await openGuestInviteScreen(inviteParam);
    return;
  }

  const payTokenParam = urlParams.get('pay');
  if (payTokenParam) {
    try {
      const payRes = await fetch(`/api/public/deposit-payments/${encodeURIComponent(payTokenParam)}`);
      const payData = await payRes.json();
      if (!payRes.ok) throw new Error(payData.error || 'Link de pagamento não encontrado.');
      if (payData.restaurant?.slug) state.slug = payData.restaurant.slug;
      if (payData.payment.status === 'paid') {
        const table = (payData.tables && payData.tables[0]) || { table_code: 'Mesa Confirmada', area_name: 'Salão' };
        state.confirmedReservation = payData.reservation;
        setupStep6Success(payData.reservation, table);
        setStep(6);
        return;
      }
      openDepositCheckout(payData);
      setStep('deposit');
      return;
    } catch (err) {
      notice(err.message);
    }
  }

  document.querySelectorAll('.res-step').forEach(btn => {
    btn.onclick = async () => {
      const target = parseInt(btn.dataset.step, 10);
      if (target <= state.step || state.confirmedReservation) {
        setStep(target);
      } else if (target === 2 && state.step === 1) {
        if ($('resDate')) state.date = $('resDate').value;
        if ($('resTime')) state.time = $('resTime').value;
        if ($('resDuration')) state.durationMin = parseInt($('resDuration').value, 10);
        try { await ensureTableAssigned(); } catch (_) {}
        setStep(2);
      }
    };
  });

  // Carrega dados gerais do restaurante (context=reservation para pré-reserva quando logado)
  async function loadRestaurantForReservation() {
    const res = await fetch(`/api/public/restaurants/${encodeURIComponent(state.slug)}?context=reservation`, {
      credentials: 'same-origin'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao carregar restaurante.');
    state.restaurant = data;
    if (preselectedTableIds.length > 0 && data.tables && !state.selectedTables.length) {
      state.selectedTables = data.tables.filter(t => preselectedTableIds.includes(t.id));
    }
    $('restaurantName').textContent = data.name;
    $('restaurantAddress').textContent = `${data.address || 'Endereço'}, ${data.neighborhood || ''} — ${data.city || 'Assunção'}`;
    if ($('btnBackToDetail')) $('btnBackToDetail').href = `/detalhe.html?slug=${encodeURIComponent(state.slug)}`;
    if (data.amenities && data.amenities.length) {
      renderAmenitiesBadges(data.amenities);
    }
    if (state.step === 4) renderDishesCatalog();
  }

  try {
    await loadRestaurantForReservation();
    if (urlParams.get('special') === '1') {
      openSpecialRequestModal();
    }
  } catch (err) {
    notice(err.message);
  }

  window.addEventListener('customer-auth:changed', async ev => {
    syncCustomerFieldsFromAccount(ev.detail);
    try { await loadRestaurantForReservation(); } catch {}
  });
  const transferTokenParam = urlParams.get('transfer_token');
  if (transferTokenParam) {
    renderTransferAcceptView(transferTokenParam);
  }
}

async function renderTransferAcceptView(token) {
  const main = document.querySelector('main') || document.body;
  try {
    const r = await fetch(`/api/public/reservation-transfers/${encodeURIComponent(token)}`);
    const d = await r.json();
    if (!r.ok) {
      notice(d.error || 'Link de transferência inválido.');
      return;
    }
    const card = document.createElement('section');
    card.className = 'res-card';
    card.style.cssText = 'max-width:560px;margin:24px auto;padding:24px;border:2px solid #0F2A26;border-radius:16px;background:#fffdf9;';
    const depText = d.deposit_status === 'paid'
      ? (d.deposit_handling === 'apply_to_departing_owner'
        ? `Sinal de ${d.currency_code} ${Math.round(d.deposit_applied_amount).toLocaleString('pt-BR')} abatido na parte de ${escapeHtml(d.from_owner_first_name)}.`
        : `Sinal de ${d.currency_code} ${Math.round(d.deposit_amount).toLocaleString('pt-BR')} permanece integralmente abatendo a conta final da mesa.`)
      : 'Sem sinal pago anteriormente.';
    card.innerHTML = `
      <h2 style="margin-top:0;color:#0F2A26;">🔁 Assumir Titularidade da Reserva</h2>
      <p><strong>${escapeHtml(d.from_owner_first_name)}</strong> enviou um convite para você assumir a responsabilidade da mesa:</p>
      <ul style="line-height:1.7;">
        <li><strong>Restaurante:</strong> ${escapeHtml(d.restaurant_name)}</li>
        <li><strong>Data / Hora:</strong> ${escapeHtml(d.reservation_date)} às ${escapeHtml(d.reservation_time)}${d.table_code ? ` · ${escapeHtml(d.table_code)}` : ''}</li>
        <li><strong>Pago pelo titular anterior:</strong> ${escapeHtml(d.currency_code)} ${Math.round(d.owner_paid_amount).toLocaleString('pt-BR')}${d.group_assumes_all ? ' (Grupo assume 100%)' : ''}</li>
        <li><strong>Sinal:</strong> ${depText}</li>
        <li><strong>Status do link:</strong> ${escapeHtml(d.status)}</li>
      </ul>
      <div id="transferAcceptFeedback" style="margin:10px 0;font-weight:600;"></div>
      ${d.status === 'pending' ? '<button type="button" class="button primary full-width" id="btnAcceptTransferNow">Aceitar e Assumir Mesa ✓</button>' : ''}
    `;
    main.innerHTML = '';
    main.appendChild(card);

    card.querySelector('#btnAcceptTransferNow')?.addEventListener('click', async () => {
      const fb = card.querySelector('#transferAcceptFeedback');
      const acc = await window.CustomerAuth?.require?.('Faça login na sua conta para assumir a reserva.');
      if (!acc) return;
      const resp = await fetch(`/api/public/reservation-transfers/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }
      });
      const out = await resp.json();
      if (!resp.ok) {
        fb.style.color = '#b42318';
        fb.textContent = out.error || 'Não foi possível aceitar a transferência.';
        return;
      }
      fb.style.color = '#157f3d';
      fb.textContent = `Pronto! Você agora é o titular da reserva em ${out.restaurant_name}.`;
      card.querySelector('#btnAcceptTransferNow')?.remove();
    });
  } catch (err) {
    notice(err.message || 'Erro ao carregar transferência.');
  }
}

function syncCustomerFieldsFromAccount(acc) {
  if (!acc) return;
  const fullName = acc.name || `${acc.first_name || ''} ${acc.last_name || ''}`.trim();
  if ($('custName') && !$('custName').value.trim() && fullName) $('custName').value = fullName;
  if ($('custEmail') && !$('custEmail').value.trim() && acc.email) $('custEmail').value = acc.email;
  const phone = acc.profiles?.customer?.phone_e164 || acc.phone || '';
  if ($('custPhone') && !$('custPhone').value.trim() && phone) $('custPhone').value = phone;
}

function renderAmenitiesBadges(amenities) {
  const container = $('restaurantAmenities');
  container.innerHTML = '';

  const icons = {
    kids_area: `<svg viewBox="0 0 24 24" class="amenity-svg" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="7" r="4"/><path d="M6 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><circle cx="17" cy="11" r="2"/></svg>`,
    pet_friendly: `<svg viewBox="0 0 24 24" class="amenity-svg" fill="currentColor"><path d="M12 13c-2 0-3.5 1.5-3.5 3.5 0 1.3.8 2.4 1.9 2.8.5.2 1 .2 1.6.2.5 0 1.1 0 1.6-.2 1.1-.4 1.9-1.5 1.9-2.8 0-2-1.5-3.5-3.5-3.5zm-5-2a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm10 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM4.5 14a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6zm15 0a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z"/></svg>`,
    valet_parking: `<svg viewBox="0 0 24 24" class="amenity-svg" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="9" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/><circle cx="12" cy="15" r="1"/></svg>`,
    parking_lot: `<svg viewBox="0 0 24 24" class="amenity-svg" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 16V8h4a3 3 0 0 1 0 6H9"/></svg>`
  };

  amenities.forEach(a => {
    const b = document.createElement('div');
    b.className = 'res-amenity-badge';
    b.title = a.description || a.name;
    b.innerHTML = `${icons[a.amenity_key] || ''} <span>${a.name}</span>`;
    container.appendChild(b);
  });
}

init();

