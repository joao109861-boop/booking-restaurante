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
  pollTimer: null,
  lastMapSignature: '',
  lastGridSignature: '',
  actionsModalTableId: null,
  actionsModalSummary: null,
  actionsModalLoading: false,
  actionsModalError: null,
  actionsModalWaiterDirty: false,
  actionsModalSelectedTransferId: ''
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
  state.lastMapSignature = '';
  state.lastGridSignature = '';
  state.mapZoom = 100;
  closeTableActionsModal();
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

  $('btnCloseTableActionsModal')?.addEventListener('click', closeTableActionsModal);
  $('tableActionsModal')?.addEventListener('click', ev => {
    if (ev.target === $('tableActionsModal')) closeTableActionsModal();
  });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && $('tableActionsModal') && !$('tableActionsModal').hidden) {
      closeTableActionsModal();
    }
  });

  // Delegação de eventos para evitar perda de clique durante atualização automática
  $('recTablesQrGrid')?.addEventListener('click', ev => {
    const zoomBtn = ev.target.closest('[data-card-zoom]');
    if (zoomBtn) {
      ev.preventDefault();
      const t = findTableById(zoomBtn.dataset.tableId);
      if (t) openTableQr(t);
      return;
    }
    const printBtn = ev.target.closest('[data-card-print]');
    if (printBtn) {
      ev.preventDefault();
      const t = findTableById(printBtn.dataset.tableId);
      if (t) printTableQrDirect(t, printBtn);
      return;
    }
    const actionsBtn = ev.target.closest('[data-card-actions]');
    if (actionsBtn) {
      ev.preventDefault();
      const t = findTableById(actionsBtn.dataset.tableId);
      if (t) selectTable(t, { openModal: true });
    }
  });

  const handleMapActivate = (target, stopProp) => {
    const qrMini = target.closest('.rec-table-qr-mini');
    if (qrMini) {
      if (stopProp) stopProp();
      const node = qrMini.closest('.rec-table-btn');
      const t = findTableById(node?.dataset.tableId);
      if (t) openTableQr(t);
      return;
    }
    const node = target.closest('.rec-table-btn');
    if (node) {
      const t = findTableById(node.dataset.tableId);
      if (t) selectTable(t, { openModal: true });
    }
  };

  $('recMapCanvas')?.addEventListener('click', ev => {
    handleMapActivate(ev.target, () => ev.stopPropagation());
  });
  $('recMapCanvas')?.addEventListener('keydown', ev => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    if (ev.target.closest('.rec-table-btn') && !ev.target.closest('.rec-table-qr-mini')) {
      ev.preventDefault();
      handleMapActivate(ev.target);
    }
  });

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
        selectTable(refreshed, { openModal: false });
      } else {
        state.selectedTable = null;
        if ($('recSelectedTableCard')) $('recSelectedTableCard').hidden = true;
      }
    }

    if (state.actionsModalTableId && $('tableActionsModal') && !$('tableActionsModal').hidden) {
      const refreshedModalTable = findTableById(state.actionsModalTableId);
      if (refreshedModalTable) {
        updateTableActionsHeader(refreshedModalTable);
        fetchTableActionsSummary(refreshedModalTable.id, { silent: true });
      } else {
        closeTableActionsModal();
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
        if (t) selectTable(t, { openModal: true });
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
      const isSpecial = alert.request_type && alert.request_type !== 'encaixe';
      const badgeText = alert.request_type_label || (isSpecial ? 'Solicitação Especial' : 'Encaixe');
      const statusBadge = alert.status === 'in_progress'
        ? '<span style="background:#dbeafe;color:#1d4ed8;padding:2px 8px;border-radius:999px;font-size:0.72rem;font-weight:700;">Em atendimento</span>'
        : '<span style="background:#fef3c7;color:#92400e;padding:2px 8px;border-radius:999px;font-size:0.72rem;font-weight:700;">Pendente</span>';
      const cleanPhone = String(alert.customer_phone || '').replace(/\D/g, '');
      const waLink = cleanPhone
        ? `<a href="https://wa.me/${cleanPhone}" target="_blank" rel="noopener noreferrer" class="button small" style="background:#16a34a;color:#fff;text-decoration:none;">💬 WhatsApp</a>`
        : '';
      const locInfo = [
        alert.desired_area_name ? `Área: ${esc(alert.desired_area_name)}` : '',
        alert.desired_table_codes ? `Mesas ref.: ${esc(alert.desired_table_codes)}` : '',
        (alert.desired_map_x != null && alert.desired_map_y != null) ? `Pino no mapa: (${Math.round(alert.desired_map_x)}%, ${Math.round(alert.desired_map_y)}%)` : ''
      ].filter(Boolean).join(' · ');
      const guestBreakdown = `${alert.adults_count || alert.party_size || 1} ad.${alert.children_count ? `, ${alert.children_count} cr.` : ''}${alert.babies_count ? `, ${alert.babies_count} bb.` : ''}`;
      banner.style.flexDirection = 'column';
      banner.style.alignItems = 'stretch';
      banner.style.gap = '8px';
      banner.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span>${isSpecial ? '✨' : '🤖'} <strong>${esc(badgeText)}</strong> · <code>${esc(alert.protocol_code || '')}</code> ${statusBadge}</span>
          <span style="font-size:0.82rem;color:#334155;">${esc(alert.reservation_date)} às <strong>${esc(alert.reservation_time)}</strong> · ${esc(guestBreakdown)}</span>
        </div>
        <div style="font-size:0.86rem;color:#1e293b;line-height:1.45;">
          <strong>${esc(alert.customer_name || 'Cliente autenticado')}</strong>
          ${alert.company_or_occasion ? ` · <em>${esc(alert.company_or_occasion)}</em>` : ''}
          <br>
          Contato preferencial: <strong>${esc(alert.preferred_contact || 'whatsapp')}</strong>
          ${alert.customer_phone ? ` · ${esc(alert.customer_phone)}` : ''}
          ${alert.customer_email ? ` · ${esc(alert.customer_email)}` : ''}
          ${locInfo ? `<br>📍 ${locInfo}` : ''}
          ${alert.notes ? `<br>📝 ${esc(alert.notes)}` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          ${waLink}
          ${alert.status !== 'in_progress' ? `<button type="button" class="button small" style="background:#2563eb;color:#fff;border:0;" data-inquiry-progress="${alert.inquiry_id}">📞 Em atendimento</button>` : ''}
          <button type="button" class="button small" style="background:#16a34a;color:#fff;border:0;" data-inquiry-accept="${alert.inquiry_id}">✓ Confirmar</button>
          <button type="button" class="button small" data-inquiry-suggest="${alert.inquiry_id}">🕒 Sugerir alternativa</button>
          <button type="button" class="button small ghost" data-inquiry-decline="${alert.inquiry_id}">✕ Recusar</button>
        </div>
      `;
      banner.querySelector('[data-inquiry-progress]')?.addEventListener('click', () => respondConciergeInquiryFromReception(alert.inquiry_id, 'in_progress'));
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
        const t = state.tables.find(tbl => tbl.id === alert.table_id || tbl.table_code === alert.table_code);
        if (t) selectTable(t, { openModal: true });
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
  } else if (action === 'in_progress') {
    responseMessage = 'Solicitação em atendimento pela recepção. Entraremos em contato em breve.';
  } else if (action === 'accept') {
    responseMessage = 'Solicitação confirmada pela recepção.';
  } else {
    responseMessage = 'Sem disponibilidade para esta solicitação neste turno.';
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

function findTableById(tableId) {
  if (!tableId) return null;
  return state.tables.find(t => String(t.id) === String(tableId)) || null;
}

function formatMoney(value, currencyCode = 'PYG') {
  const num = Number(value || 0);
  const code = String(currencyCode || 'PYG').toUpperCase();
  if (code === 'PYG') {
    return `₲ ${Math.round(num).toLocaleString('pt-BR')}`;
  }
  if (code === 'BRL') {
    return `R$ ${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (code === 'USD') {
    return `US$ ${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `${code} ${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatShortTime(iso) {
  if (!iso) return '—';
  const raw = String(iso);
  const d = new Date(raw.replace(' ', 'T') + (raw.includes('Z') ? '' : 'Z'));
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function getOrderStatusMeta(status) {
  switch (status) {
    case 'preparing': return { label: 'Preparando', cls: 'status-blue' };
    case 'ready': return { label: 'Pronto', cls: 'status-orange' };
    case 'delivered': return { label: 'Entregue', cls: 'status-green' };
    case 'cancelled': return { label: 'Cancelado', cls: 'status-red' };
    default: return { label: 'Pendente', cls: 'status-neutral' };
  }
}

function getTableStatusMeta(status) {
  if (status === 'occupied') return { colorClass: 'status-red', label: 'Ocupada' };
  if (status === 'bill_requested') return { colorClass: 'status-orange', label: 'Conta' };
  if (status === 'cleaning') return { colorClass: 'status-cleaning', label: 'Em Preparo' };
  if (status === 'reserved') return { colorClass: 'status-blue', label: 'Reservada' };
  return { colorClass: 'status-green', label: 'Livre' };
}

function getCleaningElapsedMin(table) {
  if (!table || table.current_status !== 'cleaning') return 0;
  if (table.cleaning_started_at) {
    const raw = String(table.cleaning_started_at);
    const norm = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw) ? raw.replace(' ', 'T') + 'Z' : raw;
    const ms = Date.parse(norm);
    if (Number.isFinite(ms)) return Math.max(0, Math.floor((Date.now() - ms) / 60000));
  }
  return Math.max(0, Math.floor(Number(table.cleaning_elapsed_min || 0)));
}

function syncActiveTableHighlight() {
  const activeId = state.selectedTable?.id ? String(state.selectedTable.id) : '';
  document.querySelectorAll('#recMapCanvas .rec-table-btn').forEach(el => {
    el.classList.toggle('is-active', Boolean(activeId && el.dataset.tableId === activeId));
  });
  document.querySelectorAll('#recTablesQrGrid .rec-table-qr-card').forEach(el => {
    el.classList.toggle('is-active', Boolean(activeId && el.dataset.tableId === activeId));
  });
}

function buildTablesRenderSignature() {
  return JSON.stringify(
    state.tables.map(t => ({
      id: t.id,
      table_code: t.table_code,
      area_name: t.area_name,
      capacity_max: t.capacity_max,
      current_status: t.current_status,
      cleaning_started_at: t.cleaning_started_at || '',
      cleaning_elapsed_min: t.cleaning_elapsed_min ?? '',
      pairing_code: t.pairing_code,
      device_paired: Boolean(t.device_paired),
      device_label: t.device_label || '',
      layout_x: t.layout_x,
      layout_y: t.layout_y,
      has_waiter_call: Boolean(t.has_waiter_call),
      has_order_ready: Boolean(t.has_order_ready),
      assigned_waiter_name: t.assigned_waiter_name || '',
      current_reservation_id: t.current_reservation_id || '',
      customer_name: t.customer_name || '',
      reservation_time: t.reservation_time || ''
    }))
  );
}

function openTableQr(table) {
  if (!table || !state.restaurantId) return;
  if (!window.TableQrModal?.open) {
    notice('Não foi possível abrir o modal de QR Code. Recarregue a página (Ctrl+F5).', true);
    return;
  }
  window.TableQrModal.open({
    restaurantId: state.restaurantId,
    tableId: table.id,
    restaurantName: state.restaurant?.name || '',
    tableCode: table.table_code,
    areaName: table.area_name || 'Salão',
    pairingCode: table.pairing_code || '',
    devicePaired: Boolean(table.device_paired),
    deviceLabel: table.device_label || '',
    onChanged: () => {
      loadDashboard(false);
      if (state.actionsModalTableId === table.id && $('tableActionsModal') && !$('tableActionsModal').hidden) {
        fetchTableActionsSummary(table.id, { silent: true });
      }
    }
  });
}

async function printTableQrDirect(table, triggerBtn = null) {
  if (!table) return;
  const pairingCode = String(table.pairing_code || '').trim();
  if (!pairingCode) {
    notice(`A ${table.table_code} ainda não possui código de pareamento para imprimir.`, true);
    return;
  }
  if (!window.TableQrModal?.printCard) {
    notice('Componente de impressão indisponível. Recarregue a página (Ctrl+F5).', true);
    return;
  }
  const pairUrl = `${location.origin}/mesa.html?pair=${encodeURIComponent(pairingCode)}`;
  const prevLabel = triggerBtn ? triggerBtn.textContent : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Imprimindo...';
  }
  try {
    await window.TableQrModal.printCard({
      pairUrl,
      pairingCode,
      restaurantName: state.restaurant?.name || 'Booking Restaurantes',
      tableCode: table.table_code,
      areaName: table.area_name || 'Salão'
    });
  } catch (err) {
    notice(err.message || 'Erro ao preparar impressão do QR Code.', true);
  } finally {
    if (triggerBtn && triggerBtn.isConnected) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = prevLabel || '🖨️ Imprimir';
    }
  }
}

// Renderiza Mapa de Mesas sobre a planta cadastrada com Contornos Coloridos e atalho QR
function renderMap() {
  const canvas = $('recMapCanvas');
  if (!canvas) return;

  const layoutUrl = state.restaurant?.layout_image_url || '';
  const toolbar = $('recMapToolbar');
  if (toolbar) toolbar.hidden = !layoutUrl;

  const sig = `${layoutUrl}::${buildTablesRenderSignature()}`;
  if (sig === state.lastMapSignature && canvas.children.length > 0) {
    applyMapZoom();
    syncActiveTableHighlight();
    return;
  }
  state.lastMapSignature = sig;

  canvas.innerHTML = '';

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
    const isCleaning = t.current_status === 'cleaning';
    const cleanMin = isCleaning ? getCleaningElapsedMin(t) : 0;
    const cleanOverdue = isCleaning && cleanMin >= Number(t.cleaning_buffer_min || 15);

    const node = document.createElement('div');
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', '0');
    node.dataset.tableId = t.id;
    node.className = `rec-table-btn ${colorClass}${cleanOverdue ? ' cleaning-overdue' : ''}`;
    if (state.selectedTable?.id === t.id) node.classList.add('is-active');

    node.style.left = `${x}%`;
    node.style.top = `${y}%`;
    node.title = `${t.table_code} (${statusLabel}${isCleaning ? ` · ${cleanMin} min` : ''}) — clique para ações ou QR`;

    node.innerHTML = `
      <span class="tbl-device-dot ${t.device_paired ? 'linked' : 'unlinked'}" title="${esc(t.device_paired ? `Tablet vinculado (${t.device_label || 'ativo'})` : 'Sem tablet vinculado')}"></span>
      <button type="button" class="rec-table-qr-mini" title="Abrir QR Code do tablet desta mesa" aria-label="Abrir QR Code da ${esc(t.table_code)}">QR</button>
      <span class="tbl-code">${esc(t.table_code)}</span>
      <span class="tbl-info">${isCleaning ? `🧹 ${cleanMin}m` : statusLabel}</span>
    `;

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

  const sig = `${location.origin}::${buildTablesRenderSignature()}`;
  if (sig === state.lastGridSignature && grid.children.length > 0) {
    syncActiveTableHighlight();
    return;
  }
  state.lastGridSignature = sig;

  grid.innerHTML = '';

  if (!state.tables.length) {
    grid.innerHTML = '<div class="empty-text">Nenhuma mesa ativa cadastrada para este restaurante.</div>';
    return;
  }

  state.tables.forEach(t => {
    const { colorClass, label: statusLabel } = getTableStatusMeta(t.current_status);
    const isCleaning = t.current_status === 'cleaning';
    const cleanMin = isCleaning ? getCleaningElapsedMin(t) : 0;
    const cleanOverdue = isCleaning && cleanMin >= Number(t.cleaning_buffer_min || 15);
    const pairingCode = t.pairing_code || '';
    const pairUrl = pairingCode
      ? `${location.origin}/mesa.html?pair=${encodeURIComponent(pairingCode)}`
      : '';
    const qrImgUrl = pairUrl
      ? `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(pairUrl)}`
      : '';

    const card = document.createElement('div');
    card.className = 'rec-table-qr-card';
    card.dataset.tableId = t.id;
    if (state.selectedTable?.id === t.id) card.classList.add('is-active');

    card.innerHTML = `
      <div class="rec-table-qr-card-head">
        <div>
          <strong>${esc(t.table_code)}</strong>
          <small>${esc(t.area_name || 'Salão')} · ${esc(t.capacity_max || 4)} lug.</small>
        </div>
        <span class="table-status-pill ${colorClass}${cleanOverdue ? ' cleaning-overdue' : ''}">${esc(isCleaning ? `🧹 ${statusLabel} (${cleanMin}m)` : statusLabel)}</span>
      </div>
      ${isCleaning ? `<button type="button" class="button primary small rec-btn-mark-clean" data-table-id="${esc(t.id)}" style="width:100%; background:#7c3aed; margin-bottom:6px;">✓ Liberar Mesa</button>` : ''}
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
        <button type="button" class="button secondary small" data-card-zoom data-table-id="${esc(t.id)}">🔍 Ampliar</button>
        <button type="button" class="button ghost small" data-card-print data-table-id="${esc(t.id)}">🖨️ Imprimir</button>
        <button type="button" class="button ghost small" data-card-actions data-table-id="${esc(t.id)}">⚙️ Ações</button>
      </div>
    `;

    const btnMarkClean = card.querySelector('.rec-btn-mark-clean');
    if (btnMarkClean) {
      btnMarkClean.addEventListener('click', async ev => {
        ev.stopPropagation();
        btnMarkClean.disabled = true;
        btnMarkClean.textContent = 'Liberando...';
        await markTableClean(t.id);
      });
    }

    grid.appendChild(card);
  });
}

// Seleciona Mesa e Configura Ações Contextuais
function selectTable(table, { openModal = false } = {}) {
  state.selectedTable = table;
  syncActiveTableHighlight();

  const card = $('recSelectedTableCard');
  card.hidden = false;

  $('recSelTableCode').textContent = `${table.table_code} — ${table.area_name || 'Salão'}`;
  const deviceStatusText = table.device_paired
    ? `📱 Tablet vinculado (${table.device_label || 'ativo'})`
    : '⚠️ Sem tablet vinculado';
  const waiterText = table.assigned_waiter_name ? ` · Garçom: ${table.assigned_waiter_name}` : '';
  $('recSelTableSub').textContent = `Capacidade: ${table.capacity_max} lugares · ${table.climate_controlled ? 'Climatizada · ' : ''}${table.heated ? 'Aquecida · ' : ''}${deviceStatusText}${waiterText}`;

  const pill = $('recSelTableStatusPill');
  const actions = $('recSelTableActions');
  actions.innerHTML = '';

  const status = table.current_status;
  pill.className = 'table-status-pill';

  if (status === 'available') {
    pill.classList.add('status-green');
    pill.textContent = '🟢 Livre';

    const btnWalkIn = document.createElement('button');
    btnWalkIn.type = 'button';
    btnWalkIn.className = 'button primary small';
    btnWalkIn.textContent = 'Check-in Walk-in (Entrada sem Reserva) →';
    btnWalkIn.onclick = () => openWalkInModal(table);
    actions.appendChild(btnWalkIn);
  } else if (status === 'cleaning') {
    const cleanMin = getCleaningElapsedMin(table);
    const cleanOverdue = cleanMin >= Number(table.cleaning_buffer_min || 15);
    pill.classList.add('status-cleaning');
    if (cleanOverdue) pill.classList.add('cleaning-overdue');
    pill.textContent = `🧹 Em Preparo (${cleanMin} min)`;

    const btnMarkClean = document.createElement('button');
    btnMarkClean.type = 'button';
    btnMarkClean.className = 'button primary small';
    btnMarkClean.style.background = '#7c3aed';
    btnMarkClean.textContent = '✓ Liberar Mesa (Pronta)';
    btnMarkClean.onclick = () => markTableClean(table.id);
    actions.appendChild(btnMarkClean);
  } else if (status === 'reserved') {
    pill.classList.add('status-blue');
    pill.textContent = '🔵 Reservada';

    const info = document.createElement('span');
    info.style.cssText = 'font-size:0.85rem; color:#0369a1; font-weight:600;';
    info.textContent = `Cliente: ${table.customer_name || 'Agendado'} às ${table.reservation_time || ''}`;
    actions.appendChild(info);

    const btnRelease = document.createElement('button');
    btnRelease.type = 'button';
    btnRelease.className = 'button secondary small';
    btnRelease.textContent = 'Cancelar / Liberar Mesa';
    btnRelease.onclick = () => releaseTable(table.id);
    actions.appendChild(btnRelease);
  } else {
    // Occupied or Bill Requested
    pill.classList.add(status === 'bill_requested' ? 'status-orange' : 'status-red');
    pill.textContent = status === 'bill_requested' ? '🟠 Conta Solicitada' : '🔴 Ocupada';

    const btnSendClean = document.createElement('button');
    btnSendClean.type = 'button';
    btnSendClean.className = 'button secondary small';
    btnSendClean.textContent = 'Encerrar → Em Preparo 🧹';
    btnSendClean.onclick = () => releaseTable(table.id, { sendToCleaning: true });
    actions.appendChild(btnSendClean);

    const btnRelease = document.createElement('button');
    btnRelease.type = 'button';
    btnRelease.className = 'button primary small';
    btnRelease.textContent = 'Liberar Imediatamente ✓';
    btnRelease.onclick = () => releaseTable(table.id, { sendToCleaning: false });
    actions.appendChild(btnRelease);
  }

  const btnShowQr = document.createElement('button');
  btnShowQr.type = 'button';
  btnShowQr.className = 'button secondary small';
  btnShowQr.textContent = '🔍 Ampliar QR';
  btnShowQr.onclick = () => openTableQr(table);
  actions.appendChild(btnShowQr);

  const btnOpenActions = document.createElement('button');
  btnOpenActions.type = 'button';
  btnOpenActions.className = 'button ghost small';
  btnOpenActions.textContent = '⚙️ Abrir Ações';
  btnOpenActions.onclick = () => openTableActionsModal(table);
  actions.appendChild(btnOpenActions);

  if (openModal) {
    openTableActionsModal(table);
  }
}

// ==========================================================================
// MODAL DEDICADO: AÇÕES DA MESA
// ==========================================================================

function updateTableActionsHeader(table) {
  const titleEl = $('tableActionsTitle');
  const subEl = $('tableActionsSub');
  const pillEl = $('tableActionsStatusPill');
  if (!table) return;

  if (titleEl) titleEl.textContent = `Ações — ${table.table_code}`;
  if (subEl) {
    const bits = [
      table.area_name || 'Salão',
      `${table.capacity_max || 4} lugares`
    ];
    if (table.climate_controlled) bits.push('Climatizada');
    if (table.heated) bits.push('Aquecida');
    subEl.textContent = bits.join(' · ');
  }
  if (pillEl) {
    const status = table.current_status;
    pillEl.className = 'table-status-pill';
    if (status === 'available') {
      pillEl.classList.add('status-green');
      pillEl.textContent = '🟢 Livre';
    } else if (status === 'cleaning') {
      pillEl.classList.add('status-cleaning');
      pillEl.textContent = `🧹 Em Preparo (${getCleaningElapsedMin(table)} min)`;
    } else if (status === 'reserved') {
      pillEl.classList.add('status-blue');
      pillEl.textContent = '🔵 Reservada';
    } else if (status === 'bill_requested') {
      pillEl.classList.add('status-orange');
      pillEl.textContent = '🟠 Conta Solicitada';
    } else {
      pillEl.classList.add('status-red');
      pillEl.textContent = '🔴 Ocupada';
    }
  }
}

function buildTableActionsScaffold() {
  const bodyEl = $('tableActionsModalBody');
  if (!bodyEl) return;
  bodyEl.innerHTML = `
    <div id="taFeedback" class="rec-actions-feedback" hidden></div>
    <section class="rec-actions-section" id="taStatusSection"></section>
    <section class="rec-actions-section rec-actions-waiter-call-banner" id="taWaiterCallSection" hidden></section>
    <section class="rec-actions-section" id="taOrdersSection"></section>
    <section class="rec-actions-section" id="taWaiterSection">
      <div class="rec-actions-section-title">🧑‍🍳 Garçom responsável</div>
      <form id="taWaiterForm" class="rec-actions-inline-form">
        <input type="text" id="taWaiterInput" placeholder="Nome do garçom responsável" maxlength="80">
        <button type="submit" class="button secondary small" id="taWaiterSaveBtn">Salvar</button>
      </form>
      <p class="help" style="margin:6px 0 0;">Deixe vazio e salve para remover o vínculo atual.</p>
    </section>
    <section class="rec-actions-section" id="taTransferSection" hidden>
      <div class="rec-actions-section-title">🔄 Trocar cliente de mesa</div>
      <div id="taTransferWrap"></div>
    </section>
    <section class="rec-actions-section" id="taDeviceSection"></section>
  `;

  const waiterInput = $('taWaiterInput');
  waiterInput?.addEventListener('input', () => {
    state.actionsModalWaiterDirty = true;
  });

  $('taWaiterForm')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const tableId = state.actionsModalTableId;
    if (!tableId || !state.restaurantId) return;
    const btn = $('taWaiterSaveBtn');
    const name = ($('taWaiterInput')?.value || '').trim();
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Salvando...';
    }
    try {
      const res = await fetch(`/api/restaurants/${encodeURIComponent(state.restaurantId)}/operational/tables/${encodeURIComponent(tableId)}/waiter`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assigned_waiter_name: name })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Erro ao atribuir garçom.');
      state.actionsModalWaiterDirty = false;
      setTableActionsFeedback(data.message || 'Garçom atualizado!', false);
      notice(data.message || 'Garçom atualizado!', false, 3000);
      await loadDashboard(false);
    } catch (err) {
      setTableActionsFeedback(err.message, true);
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.textContent = 'Salvar';
      }
    }
  });
}

function setTableActionsFeedback(text, isError = false) {
  const el = $('taFeedback');
  if (!el) return;
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.className = `rec-actions-feedback ${isError ? 'err' : 'ok'}`;
  el.textContent = text;
}

function renderTableActionsDynamicSections() {
  const table = findTableById(state.actionsModalTableId);
  if (!table) return;
  const summary = state.actionsModalSummary;
  const summaryTable = summary?.table?.id === table.id ? summary.table : table;
  const reservation = summary?.table?.id === table.id ? summary.reservation : null;
  const activeDevice = summary?.table?.id === table.id
    ? summary.active_device
    : (table.device_paired ? { device_label: table.device_label || 'Tablet vinculado' } : null);
  const waiterCall = summary?.table?.id === table.id ? summary.pending_waiter_call : null;
  const orders = summary?.table?.id === table.id ? (summary.orders || []) : [];
  const bill = summary?.table?.id === table.id ? summary.bill : null;
  const availableTables = summary?.table?.id === table.id ? (summary.available_tables || []) : [];
  const currencyCode = bill?.currency_code || summary?.restaurant?.currency_code || 'PYG';

  updateTableActionsHeader(summaryTable);

  // 1. Status & Ação Principal
  const statusSec = $('taStatusSection');
  if (statusSec) {
    const status = summaryTable.current_status;
    let bodyHtml = '';
    if (status === 'available') {
      bodyHtml = `
        <p class="rec-actions-meta">Esta mesa está livre para receber clientes imediatamente.</p>
        <div class="rec-actions-btn-row">
          <button type="button" class="button primary small" id="taWalkInBtn">Check-in Walk-in (Entrada sem Reserva) →</button>
        </div>
      `;
    } else if (status === 'cleaning') {
      const cleanMin = getCleaningElapsedMin(summaryTable);
      const bufferMin = Number(summary?.cleaning_buffer_min || summaryTable.cleaning_buffer_min || 15);
      bodyHtml = `
        <p class="rec-actions-meta"><strong>Mesa em preparo/limpeza</strong> há <strong>${cleanMin} min</strong> (limite configurado: ${bufferMin} min). Disponível para reserva futura.</p>
        <div class="rec-actions-btn-row">
          <button type="button" class="button primary small" id="taMarkCleanBtn" style="background:#7c3aed;">✓ Liberar Mesa (Pronta)</button>
        </div>
      `;
    } else if (status === 'reserved') {
      const guestName = reservation?.customer_name || summaryTable.customer_name || 'Cliente agendado';
      const resTime = reservation?.reservation_time || summaryTable.reservation_time || '';
      const peopleCount = reservation?.adults_count ? ` · ${reservation.adults_count} ad.` : '';
      const dwTag = (reservation?.dedicated_waiter_requested || summaryTable.dedicated_waiter_requested) ? ' <span class="pill" style="background:#fef3c7;color:#92400e;border:1px solid #fcd34d;font-size:0.72rem;padding:2px 8px;">⭐ Garçom Exclusivo</span>' : '';
      bodyHtml = `
        <p class="rec-actions-meta"><strong>Reserva:</strong> ${esc(guestName)}${resTime ? ` às ${esc(resTime)}` : ''}${esc(peopleCount)}${dwTag}</p>
        <div class="rec-actions-btn-row">
          <button type="button" class="button secondary small" id="taReleaseBtn">Cancelar / Liberar Mesa</button>
        </div>
      `;
    } else {
      const dwTag = (reservation?.dedicated_waiter_requested || summaryTable.dedicated_waiter_requested) ? ' <span class="pill" style="background:#fef3c7;color:#92400e;border:1px solid #fcd34d;font-size:0.72rem;padding:2px 8px;">⭐ Garçom Exclusivo</span>' : '';
      const guestLine = reservation?.customer_name
        ? `<p class="rec-actions-meta"><strong>Cliente:</strong> ${esc(reservation.customer_name)}${dwTag}</p>`
        : `<p class="rec-actions-meta">Mesa em atendimento presencial.${dwTag}</p>`;
      bodyHtml = `
        ${guestLine}
        <div class="rec-actions-btn-row" style="gap:6px; flex-wrap:wrap;">
          <button type="button" class="button secondary small" id="taReleaseCleanBtn">Encerrar → Em Preparo 🧹</button>
          <button type="button" class="button primary small" id="taReleaseBtn">Liberar Imediatamente ✓</button>
        </div>
      `;
    }
    statusSec.innerHTML = `<div class="rec-actions-section-title">📍 Status e operação</div>${bodyHtml}`;

    statusSec.querySelector('#taWalkInBtn')?.addEventListener('click', () => {
      state.selectedTable = table;
      closeTableActionsModal();
      openWalkInModal(table);
    });
    statusSec.querySelector('#taMarkCleanBtn')?.addEventListener('click', async ev => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      await markTableClean(table.id);
      if (state.actionsModalTableId === table.id) {
        await fetchTableActionsSummary(table.id, { silent: true });
      }
      if (btn.isConnected) btn.disabled = false;
    });
    statusSec.querySelector('#taReleaseCleanBtn')?.addEventListener('click', async ev => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      await releaseTable(table.id, { sendToCleaning: true });
      if (state.actionsModalTableId === table.id) {
        await fetchTableActionsSummary(table.id, { silent: true });
      }
      if (btn.isConnected) btn.disabled = false;
    });
    statusSec.querySelector('#taReleaseBtn')?.addEventListener('click', async ev => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      await releaseTable(table.id, { sendToCleaning: false });
      if (state.actionsModalTableId === table.id) {
        await fetchTableActionsSummary(table.id, { silent: true });
      }
      if (btn.isConnected) btn.disabled = false;
    });
  }

  // 2. Chamado de Garçom Pendente
  const wcSec = $('taWaiterCallSection');
  if (wcSec) {
    if (waiterCall?.id) {
      wcSec.hidden = false;
      wcSec.innerHTML = `
        <div class="rec-actions-waiter-call-row">
          <div>
            <strong>🔔 Chamado de garçom pendente</strong>
            <small>Solicitado às ${esc(formatShortTime(waiterCall.created_at))}</small>
          </div>
          <button type="button" class="button small" id="taAttendCallBtn">✓ Atender Chamado</button>
        </div>
      `;
      wcSec.querySelector('#taAttendCallBtn')?.addEventListener('click', async ev => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Atendendo...';
        try {
          const res = await fetch(`/api/restaurants/${encodeURIComponent(state.restaurantId)}/operational/waiter-calls/${encodeURIComponent(waiterCall.id)}/attend`, {
            method: 'POST',
            credentials: 'same-origin'
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'Erro ao atender chamado.');
          setTableActionsFeedback(data.message || 'Chamado atendido com sucesso!', false);
          await loadDashboard(false);
          await fetchTableActionsSummary(table.id, { silent: true });
        } catch (err) {
          setTableActionsFeedback(err.message, true);
          if (btn.isConnected) {
            btn.disabled = false;
            btn.textContent = '✓ Atender Chamado';
          }
        }
      });
    } else {
      wcSec.hidden = true;
      wcSec.innerHTML = '';
    }
  }

  // 3. Resumo ao Vivo de Pedidos & Conta (somente leitura)
  const ordersSec = $('taOrdersSection');
  if (ordersSec) {
    let ordersHtml = '<div class="rec-actions-section-title">🧾 Pedidos &amp; conta ao vivo (somente leitura)</div>';
    if (state.actionsModalLoading && !summary) {
      ordersHtml += '<p class="rec-actions-meta">Carregando resumo de pedidos...</p>';
    } else if (state.actionsModalError && !summary) {
      ordersHtml += `<div class="rec-actions-feedback err">${esc(state.actionsModalError)}</div>`;
    } else if (!orders.length) {
      ordersHtml += '<p class="rec-actions-meta">Nenhum pedido registrado nesta sessão da mesa.</p>';
      if (bill && bill.deposit_paid > 0) {
        ordersHtml += `
          <div class="rec-actions-bill-summary">
            <div class="rec-actions-bill-row"><span>Sinal pago</span><strong>− ${esc(formatMoney(bill.deposit_paid, currencyCode))}</strong></div>
          </div>
        `;
      }
    } else {
      const ordersListHtml = orders.map(ord => {
        const st = getOrderStatusMeta(ord.status);
        const itemsHtml = (ord.items || []).map(it => `
          <li>
            <span class="rec-actions-item-name">
              <strong>${esc(it.quantity)}×</strong> ${esc(it.product_name)}
              ${it.options_summary ? `<small>${esc(it.options_summary)}</small>` : ''}
              ${it.notes ? `<small>Obs: ${esc(it.notes)}</small>` : ''}
            </span>
            <span class="rec-actions-item-price">${esc(formatMoney(it.total_price, currencyCode))}</span>
          </li>
        `).join('');
        return `
          <div class="rec-actions-order-card">
            <div class="rec-actions-order-head">
              <span>Pedido · ${esc(formatShortTime(ord.created_at))}</span>
              <span class="rec-order-pill ${esc(st.cls)}">${esc(st.label)}</span>
            </div>
            <ul class="rec-actions-order-items">${itemsHtml}</ul>
          </div>
        `;
      }).join('');

      const subtotal = bill?.subtotal ?? 0;
      const depositPaid = bill?.deposit_paid ?? 0;
      const netTotal = bill?.net_total ?? Math.max(0, subtotal - depositPaid);

      ordersHtml += `
        <div class="rec-actions-orders-list">${ordersListHtml}</div>
        <div class="rec-actions-bill-summary">
          <div class="rec-actions-bill-row"><span>Subtotal</span><span>${esc(formatMoney(subtotal, currencyCode))}</span></div>
          ${depositPaid > 0 ? `<div class="rec-actions-bill-row is-discount"><span>Sinal pago</span><span>− ${esc(formatMoney(depositPaid, currencyCode))}</span></div>` : ''}
          <div class="rec-actions-bill-row is-total"><span>Total a pagar</span><strong>${esc(formatMoney(netTotal, currencyCode))}</strong></div>
        </div>
      `;
    }
    ordersSec.innerHTML = ordersHtml;
  }

  // 4. Garçom Responsável (preserva digitação em andamento durante polling)
  const waiterInput = $('taWaiterInput');
  if (waiterInput && !state.actionsModalWaiterDirty && document.activeElement !== waiterInput) {
    waiterInput.value = summaryTable.assigned_waiter_name || '';
  }

  // 5. Trocar Cliente de Mesa (exibida quando mesa não estiver livre)
  const transferSec = $('taTransferSection');
  const transferWrap = $('taTransferWrap');
  if (transferSec && transferWrap) {
    if (summaryTable.current_status === 'available' || summaryTable.current_status === 'cleaning') {
      transferSec.hidden = true;
    } else {
      transferSec.hidden = false;
      const currentSelect = $('taTransferSelect');
      if (currentSelect && document.activeElement === currentSelect) {
        // Não sobrescreve enquanto o usuário navega nas opções
      } else if (state.actionsModalLoading && !summary) {
        transferWrap.innerHTML = '<p class="rec-actions-meta">Carregando mesas livres...</p>';
      } else if (!availableTables.length) {
        transferWrap.innerHTML = '<p class="rec-actions-meta">Nenhuma outra mesa livre disponível para transferência no momento.</p>';
      } else {
        const selectedVal = availableTables.some(t => t.id === state.actionsModalSelectedTransferId)
          ? state.actionsModalSelectedTransferId
          : '';
        transferWrap.innerHTML = `
          <form id="taTransferForm" class="rec-actions-inline-form">
            <select id="taTransferSelect" aria-label="Selecionar mesa de destino">
              <option value="">Selecione a mesa livre de destino...</option>
              ${availableTables.map(t => `<option value="${esc(t.id)}"${t.id === selectedVal ? ' selected' : ''}>${esc(t.table_code)} — ${esc(t.area_name || 'Salão')} (${esc(t.capacity_max || 4)} lug.)</option>`).join('')}
            </select>
            <button type="submit" class="button secondary small" id="taTransferBtn">Transferir Mesa</button>
          </form>
        `;
        transferWrap.querySelector('#taTransferSelect')?.addEventListener('change', ev => {
          state.actionsModalSelectedTransferId = ev.target.value;
        });
        transferWrap.querySelector('#taTransferForm')?.addEventListener('submit', async ev => {
          ev.preventDefault();
          const targetId = ($('taTransferSelect')?.value || '').trim();
          if (!targetId) {
            setTableActionsFeedback('Selecione a mesa livre de destino.', true);
            return;
          }
          const targetMeta = availableTables.find(t => t.id === targetId);
          if (!confirm(`Transferir o atendimento da ${table.table_code} para a ${targetMeta?.table_code || 'mesa selecionada'}?`)) {
            return;
          }
          const btn = $('taTransferBtn');
          if (btn) {
            btn.disabled = true;
            btn.textContent = 'Transferindo...';
          }
          try {
            const res = await fetch(`/api/restaurants/${encodeURIComponent(state.restaurantId)}/operational/tables/${encodeURIComponent(table.id)}/transfer`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ target_table_id: targetId })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Erro ao transferir mesa.');
            notice(data.message || 'Mesa transferida com sucesso!', false, 3500);
            state.actionsModalSelectedTransferId = '';
            state.actionsModalWaiterDirty = false;
            await loadDashboard(false);
            const nextTable = findTableById(data.to_table_id || targetId);
            if (nextTable) {
              selectTable(nextTable, { openModal: true });
              setTableActionsFeedback(data.message || 'Mesa transferida com sucesso!', false);
            } else {
              closeTableActionsModal();
            }
          } catch (err) {
            setTableActionsFeedback(err.message, true);
            if (btn && btn.isConnected) {
              btn.disabled = false;
              btn.textContent = 'Transferir Mesa';
            }
          }
        });
      }
    }
  }

  // 6. Tablet Vinculado & QR Code
  const deviceSec = $('taDeviceSection');
  if (deviceSec) {
    const devLabel = activeDevice?.device_label || 'Tablet da mesa';
    deviceSec.innerHTML = `
      <div class="rec-actions-section-title">📱 Tablet vinculado &amp; QR Code</div>
      <div class="rec-actions-device-row">
        <span class="rec-device-pill ${activeDevice ? 'linked' : 'unlinked'}">
          ${activeDevice ? `● Vinculado (${esc(devLabel)})` : '○ Sem tablet vinculado'}
        </span>
        ${activeDevice ? '<button type="button" class="tqr-btn-danger" id="taUnlinkDeviceBtn">Desvincular equipamento</button>' : ''}
      </div>
      <div class="rec-actions-btn-row" style="margin-top:8px;">
        <button type="button" class="button secondary small" id="taZoomQrBtn">🔍 Ampliar QR</button>
        <button type="button" class="button ghost small" id="taPrintQrBtn">🖨️ Imprimir QR</button>
      </div>
    `;

    deviceSec.querySelector('#taZoomQrBtn')?.addEventListener('click', () => {
      closeTableActionsModal();
      openTableQr(table);
    });
    deviceSec.querySelector('#taPrintQrBtn')?.addEventListener('click', ev => {
      printTableQrDirect(table, ev.currentTarget);
    });
    deviceSec.querySelector('#taUnlinkDeviceBtn')?.addEventListener('click', async ev => {
      if (!confirm(`Deseja desvincular o tablet atual da ${table.table_code}? As reservas e pedidos da mesa serão mantidos.`)) {
        return;
      }
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Desvinculando...';
      try {
        const res = await fetch(`/api/restaurants/${encodeURIComponent(state.restaurantId)}/tables/${encodeURIComponent(table.id)}/device/unlink`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Erro ao desvincular equipamento.');
        setTableActionsFeedback(data.message || 'Equipamento desvinculado com sucesso.', false);
        await loadDashboard(false);
        await fetchTableActionsSummary(table.id, { silent: true });
      } catch (err) {
        setTableActionsFeedback(err.message, true);
        if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = 'Desvincular equipamento';
        }
      }
    });
  }
}

async function fetchTableActionsSummary(tableId, { silent = false } = {}) {
  if (!state.restaurantId || !tableId) return;
  if (!silent) {
    state.actionsModalLoading = true;
    state.actionsModalError = null;
    renderTableActionsDynamicSections();
  }
  try {
    const res = await fetch(
      `/api/restaurants/${encodeURIComponent(state.restaurantId)}/operational/tables/${encodeURIComponent(tableId)}/summary`,
      { credentials: 'same-origin', cache: 'no-store' }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Erro ao carregar resumo da mesa.');
    if (state.actionsModalTableId !== tableId) return;
    state.actionsModalSummary = data;
    state.actionsModalError = null;
  } catch (err) {
    if (state.actionsModalTableId !== tableId) return;
    state.actionsModalError = err.message || 'Erro ao carregar resumo da mesa.';
  } finally {
    if (state.actionsModalTableId === tableId) {
      state.actionsModalLoading = false;
      renderTableActionsDynamicSections();
    }
  }
}

function openTableActionsModal(table) {
  const modal = $('tableActionsModal');
  if (!modal || !table) return;

  const isDifferentTable = state.actionsModalTableId !== table.id;
  state.actionsModalTableId = table.id;
  if (isDifferentTable) {
    state.actionsModalSummary = null;
    state.actionsModalError = null;
    state.actionsModalWaiterDirty = false;
    state.actionsModalSelectedTransferId = '';
    buildTableActionsScaffold();
  }
  setTableActionsFeedback('');
  updateTableActionsHeader(table);
  renderTableActionsDynamicSections();

  modal.hidden = false;
  document.body.style.overflow = 'hidden';

  fetchTableActionsSummary(table.id, { silent: !isDifferentTable && Boolean(state.actionsModalSummary) });
}

function closeTableActionsModal() {
  const modal = $('tableActionsModal');
  if (modal) modal.hidden = true;
  state.actionsModalTableId = null;
  state.actionsModalSummary = null;
  state.actionsModalError = null;
  state.actionsModalWaiterDirty = false;
  state.actionsModalSelectedTransferId = '';
  const qrModal = document.getElementById('tableQrModal');
  if (!qrModal || qrModal.hidden) {
    document.body.style.overflow = '';
  }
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

async function handleWalkInSubmit(ev) {
  ev?.preventDefault();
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

// Liberar Mesa (com opção de enviar para preparo ou liberar direto)
async function releaseTable(tableId, { sendToCleaning = false } = {}) {
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/operational/tables/${tableId}/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ send_to_cleaning: Boolean(sendToCleaning) })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao liberar mesa.');

    notice(data.message, false);
    loadDashboard();
  } catch (err) {
    notice(err.message);
  }
}

// Finalizar preparo/limpeza e liberar mesa (qualquer membro da equipe)
async function markTableClean(tableId) {
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/operational/tables/${tableId}/mark-clean`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Erro ao finalizar preparo da mesa.');

    notice(data.message || 'Mesa liberada e pronta!', false);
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
      ${r.dedicated_waiter_requested ? `<div style="margin-top:0.35rem;display:inline-flex;align-items:center;gap:4px;font-size:0.76rem;color:#92400e;background:#fef3c7;border:1px solid #fcd34d;padding:2px 8px;border-radius:999px;font-weight:700;">⭐ Garçom Exclusivo</div>` : ''}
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

async function saveNoShowSettings(ev) {
  ev?.preventDefault();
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

