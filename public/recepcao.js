// ==========================================================================
// PAINEL DA RECEPÇÃO / HOSTESS (ETAPA 2)
// ==========================================================================

const $ = id => document.getElementById(id);

const state = {
  restaurantId:
    new URLSearchParams(location.search).get('restaurant_id') ||
    new URLSearchParams(location.search).get('id') ||
    '',
  restaurants: [],
  restaurant: null,
  tables: [],
  reservations: [],
  alerts: [],
  noShowPolicy: null,
  selectedTable: null,
  mapZoom: 100,
  isLoading: false,
  pollTimer: null
};

let noticeTimer = null;

function esc(val) {
  return String(val ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function notice(msg, isError = true, autoClearMs = 0) {
  const n = $('notice');
  if (!n) return;
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  n.innerHTML = msg ? `<div class="notice ${isError ? 'error' : 'success'}" style="margin-bottom: 1rem;">${esc(msg)}</div>` : '';
  if (msg && autoClearMs > 0) {
    noticeTimer = setTimeout(() => {
      if (n) n.innerHTML = '';
      noticeTimer = null;
    }, autoClearMs);
  }
}

function applyMapZoom() {
  const canvas = $('recMapCanvas');
  const levelEl = $('recMapZoomLevel');
  if (levelEl) levelEl.textContent = `${state.mapZoom}%`;
  if (!canvas) return;
  if (state.restaurant?.layout_image_url) {
    canvas.style.width = state.mapZoom === 100 ? '100%' : `${state.mapZoom}%`;
  } else {
    canvas.style.width = '100%';
  }
}

function populateRestaurantSelect() {
  const sel = $('recRestaurantSelect');
  if (!sel) return;
  sel.innerHTML = '';

  if (!state.restaurants.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Nenhum restaurante disponível';
    sel.appendChild(opt);
    return;
  }

  state.restaurants.forEach(r => {
    const opt = document.createElement('option');
    opt.value = r.id;
    opt.textContent = `${r.name || 'Restaurante'}${r.city ? ` (${r.city})` : ''}`;
    sel.appendChild(opt);
  });

  if (state.restaurantId && state.restaurants.some(r => r.id === state.restaurantId)) {
    sel.value = state.restaurantId;
  }
}

async function loadRestaurants() {
  let list = [];
  try {
    const res = await fetch('/api/restaurants', { credentials: 'same-origin', cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      list = Array.isArray(data) ? data : (data.restaurants || []);
    }
  } catch (e) {
    console.warn('Erro ao listar /api/restaurants:', e);
  }

  if (!list.length) {
    try {
      const resPub = await fetch('/api/public/restaurants', { credentials: 'same-origin', cache: 'no-store' });
      if (resPub.ok) {
        const dataPub = await resPub.json();
        list = Array.isArray(dataPub) ? dataPub : (dataPub.restaurants || []);
      }
    } catch (e) {
      console.warn('Erro ao listar /api/public/restaurants:', e);
    }
  }

  state.restaurants = list;
  populateRestaurantSelect();

  if (!state.restaurantId) {
    let savedId = '';
    try {
      savedId = localStorage.getItem('booking_selected_restaurant_id') || '';
    } catch (_) {}
    if (savedId && state.restaurants.some(r => r.id === savedId)) {
      state.restaurantId = savedId;
    } else if (state.restaurants.length) {
      state.restaurantId = state.restaurants[0].id;
    }
  }

  const sel = $('recRestaurantSelect');
  if (sel && state.restaurantId) {
    if (!state.restaurants.some(r => r.id === state.restaurantId)) {
      const fallbackOpt = document.createElement('option');
      fallbackOpt.value = state.restaurantId;
      fallbackOpt.textContent = 'Restaurante selecionado';
      sel.appendChild(fallbackOpt);
    }
    sel.value = state.restaurantId;
    try {
      localStorage.setItem('booking_selected_restaurant_id', state.restaurantId);
    } catch (_) {}
  }
}

async function switchRestaurant(nextId) {
  const targetId = String(nextId || '').trim();
  if (!targetId) {
    notice('Selecione um restaurante.', true);
    return;
  }
  state.restaurantId = targetId;
  state.selectedTable = null;
  state.mapZoom = 100;
  if ($('recSelectedTableCard')) $('recSelectedTableCard').hidden = true;
  if ($('recRestaurantSelect')) $('recRestaurantSelect').value = targetId;
  try {
    localStorage.setItem('booking_selected_restaurant_id', targetId);
  } catch (_) {}
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('restaurant_id', targetId);
    window.history.replaceState({}, '', url);
  } catch (_) {}
  await loadDashboard(true);
}

// Inicializa e descobre Restaurante
async function init() {
  await loadRestaurants();

  $('recRestaurantSelect')?.addEventListener('change', e => switchRestaurant(e.target.value));
  $('btnSelectRestaurant')?.addEventListener('click', () => switchRestaurant($('recRestaurantSelect')?.value));
  $('btnRefresh')?.addEventListener('click', () => loadDashboard(true));

  $('btnMapZoomOut')?.addEventListener('click', () => {
    state.mapZoom = Math.max(100, state.mapZoom - 25);
    applyMapZoom();
  });
  $('btnMapZoomIn')?.addEventListener('click', () => {
    state.mapZoom = Math.min(225, state.mapZoom + 25);
    applyMapZoom();
  });
  $('btnMapZoomReset')?.addEventListener('click', () => {
    state.mapZoom = 100;
    applyMapZoom();
  });

  $('btnCloseWalkInModal').onclick = () => { $('walkInModal').hidden = true; };
  $('btnCancelWalkIn').onclick = () => { $('walkInModal').hidden = true; };
  $('walkInForm').onsubmit = handleWalkInSubmit;

  $('btnNoShowSettings')?.addEventListener('click', openNoShowSettingsModal);
  $('btnCloseNoShowModal')?.addEventListener('click', () => { $('noShowSettingsModal').hidden = true; });
  $('btnCancelNoShow')?.addEventListener('click', () => { $('noShowSettingsModal').hidden = true; });
  $('noShowSettingsForm')?.addEventListener('submit', saveNoShowSettings);
  $('btnCleanupPast')?.addEventListener('click', cleanupPastReservations);

  await loadDashboard(false);
  state.pollTimer = setInterval(() => loadDashboard(false), 4000);
}

// Carrega o Dashboard Operacional
async function loadDashboard(manual = false) {
  if (state.isLoading && !manual) return;
  if (!state.restaurantId) {
    await loadRestaurants();
    if (!state.restaurantId) {
      renderMap();
      renderTablesQrGrid();
      renderReservations();
      notice('Nenhum restaurante cadastrado encontrado.', true);
      return;
    }
  }

  state.isLoading = true;
  const refreshBtn = $('btnRefresh');
  const prevLabel = refreshBtn ? refreshBtn.textContent : '';
  if (manual && refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = 'Atualizando...';
  }

  try {
    const res = await fetch(
      `/api/restaurants/${encodeURIComponent(state.restaurantId)}/operational/dashboard`,
      { credentials: 'same-origin', cache: 'no-store' }
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao carregar dados operacionais.');

    state.restaurant = data.restaurant;
    state.tables = data.tables || [];
    state.reservations = data.reservations || [];
    state.alerts = data.alerts || [];
    state.noShowPolicy = data.no_show_policy || state.noShowPolicy;

    const restName = data.restaurant?.name || 'Restaurante';
    if ($('restaurantTitle')) {
      $('restaurantTitle').textContent = `${restName} — Painel Recepção`;
    }
    const activeBadge = $('restaurantActiveBadge');
    if (activeBadge) {
      activeBadge.textContent = restName;
      activeBadge.hidden = !data.restaurant?.name;
    }
    document.title = `${restName} — Painel da Recepção`;

    const sel = $('recRestaurantSelect');
    if (sel) {
      if (!Array.from(sel.options).some(opt => opt.value === state.restaurantId)) {
        const opt = document.createElement('option');
        opt.value = state.restaurantId;
        opt.textContent = restName;
        sel.appendChild(opt);
      }
      sel.value = state.restaurantId;
    }

    const kdsLnk = document.querySelector('a[href*="kds.html"]');
    if (kdsLnk && state.restaurantId) kdsLnk.href = `/kds.html?restaurant_id=${encodeURIComponent(state.restaurantId)}`;
    const pulseLnk = document.querySelector('a[href*="pulse-operacao.html"]');
    if (pulseLnk && state.restaurantId) pulseLnk.href = `/pulse-operacao.html?restaurant_id=${encodeURIComponent(state.restaurantId)}`;
    const garcomLnk = document.querySelector('a[href*="garcom.html"]');
    if (garcomLnk && (data.restaurant?.slug || state.restaurantId)) garcomLnk.href = `/garcom.html?restaurant=${encodeURIComponent(data.restaurant?.slug || state.restaurantId)}`;

    renderAlerts();
    renderMap();
    renderTablesQrGrid();
    renderReservations();

    if (state.selectedTable) {
      const refreshed = state.tables.find(t => t.id === state.selectedTable.id);
      if (refreshed) {
        selectTable(refreshed, false);
      } else {
        state.selectedTable = null;
        if ($('recSelectedTableCard')) $('recSelectedTableCard').hidden = true;
      }
    }

    if (manual) {
      notice('Painel atualizado com sucesso.', false, 2500);
    } else if ($('notice')?.querySelector('.notice.error')) {
      notice('');
    }
  } catch (err) {
    notice(err.message);
  } finally {
    state.isLoading = false;
    if (manual && refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = prevLabel || 'Atualizar Agora ⟳';
    }
  }
}

// Renderiza Alertas Operacionais (Agrupamentos e Conta)
function renderAlerts() {
  const container = $('alertsContainer');
  container.innerHTML = '';

  if (!state.alerts.length) return;

  state.alerts.forEach(alert => {
    const banner = document.createElement('div');
    if (alert.type === 'no_show_warning') {
      banner.className = `alert-banner alert-no-show-warning ${alert.urgent ? 'is-urgent' : ''}`;
      banner.innerHTML = `
        <span><strong>${alert.message}</strong></span>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="button small ghost" data-extend-grace="${alert.reservation_id}">+15 min</button>
          <button type="button" class="button small" style="background:#dc2626;color:#fff;border:0;" data-mark-noshow="${alert.reservation_id}">✕ No-Show (Liberar)</button>
        </div>
      `;
      banner.querySelector('[data-extend-grace]').onclick = () => extendReservationGrace(alert.reservation_id, 15);
      banner.querySelector('[data-mark-noshow]').onclick = () => markReservationNoShow(alert.reservation_id);
      container.appendChild(banner);
      return;
    }

    if (alert.type === 'overstay_table') {
      banner.className = 'alert-banner alert-overstay';
      banner.innerHTML = `
        <span><strong>${alert.message}</strong></span>
        <button type="button" class="button small ghost btn-resolve-alert">Verificar / Liberar</button>
      `;
      banner.querySelector('.btn-resolve-alert').addEventListener('click', () => {
        const t = state.tables.find(tbl => tbl.id === alert.table_id || tbl.table_code === alert.table_code);
        if (t) selectTable(t);
      });
      container.appendChild(banner);
      return;
    }

    if (alert.type === 'table_device_request' && alert.request_id) {
      banner.className = 'alert-banner alert-device-request';
      banner.innerHTML = `
        <span>📱 <strong>${alert.message}</strong></span>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="button small" data-approve-device="${alert.request_id}">✓ Autorizar e substituir</button>
          <button type="button" class="button small ghost" data-reject-device="${alert.request_id}">✕ Recusar</button>
        </div>
      `;
      banner.querySelector('[data-approve-device]').onclick = () => respondDeviceRequestFromReception(alert.request_id, 'approve');
      banner.querySelector('[data-reject-device]').onclick = () => respondDeviceRequestFromReception(alert.request_id, 'reject');
      container.appendChild(banner);
      return;
    }

    if (alert.type === 'concierge_inquiry' && alert.inquiry_id) {
      banner.className = 'alert-banner alert-device-request';
      banner.innerHTML = `
        <span>🤖 <strong>${alert.message}</strong></span>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="button small" style="background:#16a34a;color:#fff;border:0;" data-inquiry-accept="${alert.inquiry_id}">✓ Aceitar encaixe</button>
          <button type="button" class="button small" data-inquiry-suggest="${alert.inquiry_id}">🕒 Sugerir horário</button>
          <button type="button" class="button small ghost" data-inquiry-decline="${alert.inquiry_id}">✕ Recusar</button>
        </div>
      `;
      banner.querySelector('[data-inquiry-accept]').onclick = () => respondConciergeInquiryFromReception(alert.inquiry_id, 'accept');
      banner.querySelector('[data-inquiry-suggest]').onclick = () => respondConciergeInquiryFromReception(alert.inquiry_id, 'suggest');
      banner.querySelector('[data-inquiry-decline]').onclick = () => respondConciergeInquiryFromReception(alert.inquiry_id, 'decline');
      container.appendChild(banner);
      return;
    }

    banner.className = `alert-banner alert-${alert.type}`;
    const icon = alert.type === 'bill' ? '💳' : (alert.type === 'guest_checkin_request' ? '🙋' : '👥');

    if (alert.type === 'guest_checkin_request' && alert.approval_token) {
      banner.innerHTML = `
        <span>${icon} <strong>${alert.message}</strong></span>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="button small" style="background:#16a34a;color:#fff;border:0;" data-approve-checkin="${alert.approval_token}">✓ Autorizar</button>
          <button type="button" class="button small ghost" data-deny-checkin="${alert.approval_token}">✕ Recusar (Garçom)</button>
        </div>
      `;
      banner.querySelector('[data-approve-checkin]').onclick = () => respondGuestCheckinFromReception(alert.approval_token, 'approve');
      banner.querySelector('[data-deny-checkin]').onclick = () => respondGuestCheckinFromReception(alert.approval_token, 'deny');
    } else {
      banner.innerHTML = `
        <span>${icon} <strong>${alert.message}</strong></span>
        <button type="button" class="button small ghost btn-resolve-alert">Verificar</button>
      `;

      banner.querySelector('.btn-resolve-alert').addEventListener('click', () => {
        const t = state.tables.find(tbl => tbl.table_code === alert.table_code);
        if (t) selectTable(t);
      });
    }

    container.appendChild(banner);
  });
}

async function respondGuestCheckinFromReception(token, decision) {
  try {
    const res = await fetch(`/api/public/checkin-requests/${encodeURIComponent(token)}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, resolved_by: 'reception' })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao responder solicitação.');
    notice(data.message, false);
    loadDashboard();
  } catch (err) {
    notice(err.message);
  }
}

async function respondConciergeInquiryFromReception(inquiryId, action) {
  if (!state.restaurantId) return;
  let suggestedTime = '';
  let responseMessage = '';
  if (action === 'suggest') {
    suggestedTime = (window.prompt('Informe o horário alternativo sugerido (ex.: 21:00):', '') || '').trim();
    if (!suggestedTime) return;
    responseMessage = `Recepção sugeriu horário alternativo às ${suggestedTime}.`;
  } else if (action === 'accept') {
    responseMessage = 'Encaixe confirmado pela recepção.';
  } else {
    responseMessage = 'Sem disponibilidade de encaixe neste turno.';
  }
  try {
    const res = await fetch(`/api/restaurants/${encodeURIComponent(state.restaurantId)}/availability-inquiries/${encodeURIComponent(inquiryId)}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        suggested_time: suggestedTime || null,
        response_message: responseMessage
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao responder consulta de encaixe.');
    notice(data.inquiry?.response_message || 'Consulta atualizada.', false);
    loadDashboard();
  } catch (err) {
    notice(err.message);
  }
}

function getTableStatusMeta(status) {
  if (status === 'occupied') return { colorClass: 'status-red', label: 'Ocupada' };
  if (status === 'bill_requested') return { colorClass: 'status-orange', label: 'Conta' };
  if (status === 'reserved') return { colorClass: 'status-blue', label: 'Reservada' };
  return { colorClass: 'status-green', label: 'Livre' };
}

function openTableQr(table) {
  if (!table || !state.restaurantId) return;
  window.TableQrModal?.open({
    restaurantId: state.restaurantId,
    tableId: table.id,
    restaurantName: state.restaurant?.name || '',
    tableCode: table.table_code,
    onChanged: () => loadDashboard(false)
  });
}

// Renderiza Mapa de Mesas sobre a planta cadastrada com Contornos Coloridos e atalho QR
function renderMap() {
  const canvas = $('recMapCanvas');
  if (!canvas) return;
  canvas.innerHTML = '';

  const layoutUrl = state.restaurant?.layout_image_url || '';
  const toolbar = $('recMapToolbar');
  if (toolbar) toolbar.hidden = !layoutUrl;

  if (layoutUrl) {
    canvas.classList.add('has-layout-image');
    const floorImg = document.createElement('img');
    floorImg.className = 'rec-map-floor-img';
    floorImg.src = layoutUrl;
    floorImg.alt = `Planta do salão — ${state.restaurant?.name || 'Restaurante'}`;
    floorImg.draggable = false;
    floorImg.addEventListener('error', () => {
      canvas.classList.remove('has-layout-image');
      floorImg.remove();
      if (toolbar) toolbar.hidden = true;
      canvas.style.width = '100%';
    });
    canvas.appendChild(floorImg);
  } else {
    canvas.classList.remove('has-layout-image');
  }

  applyMapZoom();

  if (!state.tables.length) {
    const empty = document.createElement('div');
    empty.className = 'rec-map-empty';
    empty.textContent = 'Nenhuma mesa ativa cadastrada para este restaurante.';
    canvas.appendChild(empty);
    return;
  }

  state.tables.forEach((t, index) => {
    const x = t.layout_x != null ? Number(t.layout_x) : ((index % 5) * 18 + 12);
    const y = t.layout_y != null ? Number(t.layout_y) : (Math.floor(index / 5) * 28 + 20);
    const { colorClass, label: statusLabel } = getTableStatusMeta(t.current_status);

    const node = document.createElement('div');
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', '0');
    node.className = `rec-table-btn ${colorClass}`;
    if (state.selectedTable?.id === t.id) node.classList.add('is-active');

    node.style.left = `${x}%`;
    node.style.top = `${y}%`;
    node.title = `${t.table_code} (${statusLabel}) — clique para ações ou QR`;

    node.innerHTML = `
      <span class="tbl-device-dot ${t.device_paired ? 'linked' : 'unlinked'}" title="${esc(t.device_paired ? `Tablet vinculado (${t.device_label || 'ativo'})` : 'Sem tablet vinculado')}"></span>
      <button type="button" class="rec-table-qr-mini" title="Abrir QR Code do tablet desta mesa" aria-label="Abrir QR Code da ${esc(t.table_code)}">QR</button>
      <span class="tbl-code">${esc(t.table_code)}</span>
      <span class="tbl-info">${statusLabel}</span>
    `;

    node.querySelector('.rec-table-qr-mini')?.addEventListener('click', e => {
      e.stopPropagation();
      openTableQr(t);
    });
    node.addEventListener('click', () => selectTable(t));
    node.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectTable(t);
      }
    });
    canvas.appendChild(node);
  });
}

// Renderiza grade de Mesas com QR Code visível para pareamento do tablet
function renderTablesQrGrid() {
  const grid = $('recTablesQrGrid');
  const badge = $('recTablesCountBadge');
  if (badge) {
    const n = state.tables.length;
    badge.textContent = `${n} ${n === 1 ? 'mesa' : 'mesas'}`;
  }
  if (!grid) return;
  grid.innerHTML = '';

  if (!state.tables.length) {
    grid.innerHTML = '<div class="empty-text">Nenhuma mesa ativa cadastrada para este restaurante.</div>';
    return;
  }

  state.tables.forEach(t => {
    const { colorClass, label: statusLabel } = getTableStatusMeta(t.current_status);
    const pairingCode = t.pairing_code || '';
    const pairUrl = pairingCode
      ? `${location.origin}/mesa.html?pair=${encodeURIComponent(pairingCode)}`
      : '';
    const qrImgUrl = pairUrl
      ? `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(pairUrl)}`
      : '';

    const card = document.createElement('div');
    card.className = 'rec-table-qr-card';
    if (state.selectedTable?.id === t.id) card.classList.add('is-active');

    card.innerHTML = `
      <div class="rec-table-qr-card-head">
        <div>
          <strong>${esc(t.table_code)}</strong>
          <small>${esc(t.area_name || 'Salão')} · ${esc(t.capacity_max || 4)} lug.</small>
        </div>
        <span class="table-status-pill ${colorClass}">${esc(statusLabel)}</span>
      </div>
      <div class="rec-table-qr-img-wrap">
        ${qrImgUrl
          ? `<img src="${esc(qrImgUrl)}" alt="QR Code ${esc(t.table_code)}" loading="lazy" width="132" height="132">`
          : `<div class="rec-table-qr-missing">Sem código</div>`}
      </div>
      <code class="rec-table-qr-code">${esc(pairingCode || 'Gerar QR')}</code>
      <div class="rec-device-pill ${t.device_paired ? 'linked' : 'unlinked'}">
        ${t.device_paired
          ? `● Tablet vinculado (${esc(t.device_label || 'ativo')})`
          : '○ Sem tablet vinculado'}
      </div>
      <div class="rec-table-qr-actions">
        <button type="button" class="button secondary small" data-card-qr>📱 Ampliar / Imprimir</button>
        <button type="button" class="button ghost small" data-card-actions>Ações</button>
      </div>
    `;

    card.querySelector('[data-card-qr]')?.addEventListener('click', () => openTableQr(t));
    card.querySelector('[data-card-actions]')?.addEventListener('click', () => {
      selectTable(t);
      $('recSelectedTableCard')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    grid.appendChild(card);
  });
}

// Seleciona Mesa e Configura Ações Contextuais
function selectTable(table, rerender = true) {
  state.selectedTable = table;
  if (rerender) {
    renderMap();
    renderTablesQrGrid();
  }

  const card = $('recSelectedTableCard');
  card.hidden = false;

  $('recSelTableCode').textContent = `${table.table_code} — ${table.area_name || 'Salão'}`;
  const deviceStatusText = table.device_paired
    ? `📱 Tablet vinculado (${table.device_label || 'ativo'})`
    : '⚠️ Sem tablet vinculado';
  $('recSelTableSub').textContent = `Capacidade: ${table.capacity_max} lugares · ${table.climate_controlled ? 'Climatizada · ' : ''}${table.heated ? 'Aquecida · ' : ''}${deviceStatusText}`;

  const pill = $('recSelTableStatusPill');
  const actions = $('recSelTableActions');
  actions.innerHTML = '';

  const status = table.current_status;
  pill.className = 'table-status-pill';

  if (status === 'available') {
    pill.classList.add('status-green');
    pill.textContent = '🟢 Livre';

    const btnWalkIn = document.createElement('button');
    btnWalkIn.className = 'button primary small';
    btnWalkIn.textContent = 'Check-in Walk-in (Entrada sem Reserva) →';
    btnWalkIn.onclick = () => openWalkInModal(table);
    actions.appendChild(btnWalkIn);
  } else if (status === 'reserved') {
    pill.classList.add('status-blue');
    pill.textContent = '🔵 Reservada';

    const info = document.createElement('span');
    info.style.cssText = 'font-size:0.85rem; color:#0369a1; font-weight:600;';
    info.textContent = `Cliente: ${table.customer_name || 'Agendado'} às ${table.reservation_time || ''}`;
    actions.appendChild(info);

    const btnRelease = document.createElement('button');
    btnRelease.className = 'button secondary small';
    btnRelease.textContent = 'Cancelar / Liberar Mesa';
    btnRelease.onclick = () => releaseTable(table.id);
    actions.appendChild(btnRelease);
  } else {
    // Occupied or Bill Requested
    pill.classList.add(status === 'bill_requested' ? 'status-orange' : 'status-red');
    pill.textContent = status === 'bill_requested' ? '🟠 Conta Solicitada' : '🔴 Ocupada';

    const btnRelease = document.createElement('button');
    btnRelease.className = 'button primary small';
    btnRelease.textContent = 'Confirmar Pagamento & Liberar Mesa ✓';
    btnRelease.onclick = () => releaseTable(table.id);
    actions.appendChild(btnRelease);
  }

  const btnShowQr = document.createElement('button');
  btnShowQr.type = 'button';
  btnShowQr.className = 'button secondary small';
  btnShowQr.textContent = '📱 Mostrar QR';
  btnShowQr.onclick = () => openTableQr(table);
  actions.appendChild(btnShowQr);
}

async function respondDeviceRequestFromReception(requestId, decision) {
  try {
    const res = await fetch(`/api/restaurants/${encodeURIComponent(state.restaurantId)}/device-requests/${encodeURIComponent(requestId)}/respond`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Erro ao responder solicitação de dispositivo.');
    notice(decision === 'approve' ? (data.message || 'Novo dispositivo autorizado!') : 'Solicitação de substituição recusada.', false);
    loadDashboard();
  } catch (err) {
    notice(err.message);
  }
}

// Modal de Walk-in
function openWalkInModal(table) {
  $('walkInModalTitle').textContent = `Check-in Walk-in (${table.table_code})`;
  $('walkInCustName').value = '';
  $('walkInGuests').value = Math.min(2, table.capacity_max);
  $('walkInGuests').max = table.capacity_max;
  $('walkInModal').hidden = false;
}

async function handleWalkInSubmit() {
  if (!state.selectedTable) return;
  const name = $('walkInCustName').value.trim();
  const guests = parseInt($('walkInGuests').value, 10);

  try {
    $('btnConfirmWalkIn').disabled = true;
    const res = await fetch(`/api/restaurants/${state.restaurantId}/operational/walk-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        table_id: state.selectedTable.id,
        customer_name: name,
        adults_count: guests
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro no walk-in.');

    notice(data.message, false);
    $('walkInModal').hidden = true;
    loadDashboard();
  } catch (err) {
    notice(err.message);
  } finally {
    $('btnConfirmWalkIn').disabled = false;
  }
}

// Liberar Mesa
async function releaseTable(tableId) {
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/operational/tables/${tableId}/release`, {
      method: 'POST'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao liberar mesa.');

    notice(data.message, false);
    loadDashboard();
  } catch (err) {
    notice(err.message);
  }
}

// Renderiza Reservas do Dia
function renderReservations() {
  const list = $('recReservationsList');
  list.innerHTML = '';
  $('reservationsCountBadge').textContent = `${state.reservations.length} reservas`;

  if (!state.reservations.length) {
    list.innerHTML = '<div class="empty-text">Nenhuma reserva agendada para hoje.</div>';
    return;
  }

  state.reservations.forEach(r => {
    const card = document.createElement('div');
    card.className = 'res-item-card';

    let statusPill = 'Confirmada';
    if (r.status === 'pending') statusPill = '⏳ Aguardando Sinal';
    if (r.status === 'on_the_way') statusPill = '🚗 A Caminho';
    if (r.status === 'checked_in') statusPill = '✓ Na Mesa';

    const depositPending = r.deposit_status === 'pending' && Number(r.deposit_amount || 0) > 0;
    const depositPaid = r.deposit_status === 'paid' && Number(r.deposit_amount || 0) > 0;
    const methodNames = {
      pix_qr: 'PIX / QR',
      card: 'Cartão',
      manual_whatsapp: 'WhatsApp',
      cash: 'Espécie'
    };
    const methodLabel = r.payment_method ? (methodNames[r.payment_method] || r.payment_method) : '';

    const dateShort = (r.reservation_date || '').split('-').reverse().slice(0, 2).join('/');
    const showDelayActions = (r.status === 'confirmed' || r.status === 'on_the_way') && Number(r.delay_min || 0) > 0;

    card.innerHTML = `
      <div class="res-item-head">
        <span class="res-guest-name">${r.customer_name}</span>
        <span class="badge">${statusPill}</span>
      </div>
      <div class="res-item-meta">
        <strong>${dateShort ? `${dateShort} · ` : ''}${r.reservation_time}</strong> · ${r.assigned_tables ? 'Mesa ' + r.assigned_tables : 'Sem mesa'} · ${r.adults_count} Adultos
      </div>
      ${showDelayActions ? `<div class="res-delay-badge">⏱ ${r.delay_min} min de atraso · libera em ${r.remaining_grace_min} min</div>` : ''}
      ${depositPending ? `<div class="res-item-deposit" style="margin-top:0.5rem;padding:0.55rem 0.65rem;border-radius:8px;background:#fff7ed;border:1px solid #fdba74;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:0.82rem;color:#9a3412;">
        <span>Sinal: <strong>₲ ${Math.round(r.deposit_amount).toLocaleString('pt-BR')}</strong>${methodLabel ? ` (${methodLabel})` : ''}</span>
        <button type="button" class="button small" style="background:#16a34a;color:#fff;border:0;" data-confirm-deposit="${r.id}">✓ Confirmar Sinal</button>
      </div>` : ''}
      ${depositPaid ? `<div style="margin-top:0.35rem;font-size:0.78rem;color:#15803d;font-weight:700;">✓ Sinal pago: ₲ ${Math.round(r.deposit_amount).toLocaleString('pt-BR')}</div>` : ''}
      ${r.grouping_requested ? `<div class="res-item-grouping">Agrupamento: ${r.grouping_target_table_code || 'Solicitado'}</div>` : ''}
      ${showDelayActions ? `<div class="res-quick-actions">
        <button type="button" class="button ghost small" data-extend-grace="${r.id}">+15 min</button>
        <button type="button" class="button small" style="background:#dc2626;color:#fff;border:0;" data-mark-noshow="${r.id}">No-Show</button>
      </div>` : ''}
    `;

    card.querySelector('[data-extend-grace]')?.addEventListener('click', () => extendReservationGrace(r.id, 15));
    card.querySelector('[data-mark-noshow]')?.addEventListener('click', () => markReservationNoShow(r.id));

    const confirmBtn = card.querySelector(`[data-confirm-deposit="${r.id}"]`);
    if (confirmBtn) {
      confirmBtn.onclick = async () => {
        try {
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Confirmando...';
          const res = await fetch(`/api/restaurants/${state.restaurantId}/reservations/${r.id}/confirm-deposit`, {
            method: 'POST'
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Erro ao confirmar sinal.');
          notice(data.message, false);
          loadDashboard();
        } catch (err) {
          notice(err.message);
          confirmBtn.disabled = false;
          confirmBtn.textContent = '✓ Confirmar Sinal';
        }
      };
    }

    list.appendChild(card);
  });
}

async function extendReservationGrace(resId, minutes = 15) {
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/reservations/${resId}/extend-grace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minutes })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao prorrogar tolerância.');
    notice(data.message, false);
    loadDashboard();
  } catch (err) {
    notice(err.message);
  }
}

async function markReservationNoShow(resId) {
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/reservations/${resId}/no-show`, {
      method: 'POST'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao marcar No-Show.');
    notice(data.message, false);
    loadDashboard();
  } catch (err) {
    notice(err.message);
  }
}

async function openNoShowSettingsModal() {
  if (!state.restaurantId) return;
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/pulse/settings`);
    const s = await res.json();
    if (!res.ok) throw new Error(s.error || 'Erro ao carregar regras.');
    $('nsAutoEnabled').checked = Number(s.no_show_auto_release_enabled ?? 1) !== 0;
    $('nsGraceConfirmed').value = Number(s.no_show_grace_confirmed_min ?? 15);
    $('nsGraceOnTheWay').value = Number(s.no_show_grace_on_the_way_min ?? 30);
    $('nsGraceDepositPaid').value = Number(s.no_show_grace_deposit_paid_min ?? 60);
    $('nsWarningLead').value = Number(s.no_show_warning_lead_min ?? 5);
    $('noShowSettingsModal').hidden = false;
  } catch (err) {
    notice(err.message);
  }
}

async function saveNoShowSettings() {
  if (!state.restaurantId) return;
  try {
    $('btnSaveNoShow').disabled = true;
    const res = await fetch(`/api/restaurants/${state.restaurantId}/pulse/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        no_show_auto_release_enabled: $('nsAutoEnabled').checked ? 1 : 0,
        no_show_grace_confirmed_min: Number($('nsGraceConfirmed').value),
        no_show_grace_on_the_way_min: Number($('nsGraceOnTheWay').value),
        no_show_grace_deposit_paid_min: Number($('nsGraceDepositPaid').value),
        no_show_warning_lead_min: Number($('nsWarningLead').value)
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao salvar regras.');
    state.noShowPolicy = data.settings;
    $('noShowSettingsModal').hidden = true;
    notice('Regras de No-Show atualizadas com sucesso!', false);
    loadDashboard();
  } catch (err) {
    notice(err.message);
  } finally {
    $('btnSaveNoShow').disabled = false;
  }
}

async function cleanupPastReservations() {
  if (!state.restaurantId) return;
  if (!window.confirm('Deseja limpar todas as reservas e check-ins de dias anteriores? Reservas de hoje e futuras serão mantidas.')) {
    return;
  }
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/operational/cleanup-past-reservations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao limpar registros antigos.');
    notice(data.message, false);
    loadDashboard();
  } catch (err) {
    notice(err.message);
  }
}

init();

