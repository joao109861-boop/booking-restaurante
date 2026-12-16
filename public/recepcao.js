// ==========================================================================
// PAINEL DA RECEPÇÃO / HOSTESS (ETAPA 2)
// ==========================================================================

const $ = id => document.getElementById(id);

const state = {
  restaurantId: new URLSearchParams(location.search).get('restaurant_id') || '',
  restaurant: null,
  tables: [],
  reservations: [],
  alerts: [],
  noShowPolicy: null,
  selectedTable: null,
  pollTimer: null
};

function notice(msg, isError = true) {
  const n = $('notice');
  if (!n) return;
  n.innerHTML = msg ? `<div class="notice ${isError ? 'error' : 'success'}" style="margin-bottom: 1rem;">${msg}</div>` : '';
}

// Inicializa e descobre Restaurante
async function init() {
  if (!state.restaurantId) {
    try {
      const res = await fetch('/api/public/restaurants/casa-assuncao');
      const data = await res.json();
      state.restaurantId = data.id;
    } catch (e) {
      console.warn('Erro ao obter id do restaurante:', e);
    }
  }

  $('btnRefresh').onclick = loadDashboard;
  $('btnCloseWalkInModal').onclick = () => { $('walkInModal').hidden = true; };
  $('btnCancelWalkIn').onclick = () => { $('walkInModal').hidden = true; };
  $('walkInForm').onsubmit = handleWalkInSubmit;

  $('btnNoShowSettings')?.addEventListener('click', openNoShowSettingsModal);
  $('btnCloseNoShowModal')?.addEventListener('click', () => { $('noShowSettingsModal').hidden = true; });
  $('btnCancelNoShow')?.addEventListener('click', () => { $('noShowSettingsModal').hidden = true; });
  $('noShowSettingsForm')?.addEventListener('submit', saveNoShowSettings);
  $('btnCleanupPast')?.addEventListener('click', cleanupPastReservations);

  loadDashboard();
  state.pollTimer = setInterval(loadDashboard, 4000);
}

// Carrega o Dashboard Operacional
async function loadDashboard() {
  if (!state.restaurantId) return;
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/operational/dashboard`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao carregar dados operacionais.');

    state.restaurant = data.restaurant;
    state.tables = data.tables || [];
    state.reservations = data.reservations || [];
    state.alerts = data.alerts || [];
    state.noShowPolicy = data.no_show_policy || state.noShowPolicy;

    $('restaurantTitle').textContent = `${data.restaurant?.name || 'Restaurante'} — Painel Recepção`;
    const kdsLnk = document.querySelector('a[href*="kds.html"]');
    if (kdsLnk && state.restaurantId) kdsLnk.href = `/kds.html?restaurant_id=${encodeURIComponent(state.restaurantId)}`;
    const pulseLnk = document.querySelector('a[href*="pulse-operacao.html"]');
    if (pulseLnk && state.restaurantId) pulseLnk.href = `/pulse-operacao.html?restaurant_id=${encodeURIComponent(state.restaurantId)}`;
    const garcomLnk = document.querySelector('a[href*="garcom.html"]');
    if (garcomLnk && (data.restaurant?.slug || state.restaurantId)) garcomLnk.href = `/garcom.html?restaurant=${encodeURIComponent(data.restaurant?.slug || state.restaurantId)}`;
    renderAlerts();
    renderMap();
    renderReservations();

    if (state.selectedTable) {
      const refreshed = state.tables.find(t => t.id === state.selectedTable.id);
      if (refreshed) selectTable(refreshed);
    }
  } catch (err) {
    notice(err.message);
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

// Renderiza Mapa de Mesas com Contornos Coloridos
function renderMap() {
  const canvas = $('recMapCanvas');
  canvas.innerHTML = '';

  state.tables.forEach((t, index) => {
    const x = t.layout_x != null ? Number(t.layout_x) : ((index % 5) * 18 + 12);
    const y = t.layout_y != null ? Number(t.layout_y) : (Math.floor(index / 5) * 28 + 20);

    const btn = document.createElement('button');
    btn.type = 'button';

    let colorClass = 'status-green';
    let statusLabel = 'Livre';
    if (t.current_status === 'occupied') {
      colorClass = 'status-red';
      statusLabel = 'Ocupada';
    } else if (t.current_status === 'bill_requested') {
      colorClass = 'status-orange';
      statusLabel = 'Conta';
    } else if (t.current_status === 'reserved') {
      colorClass = 'status-blue';
      statusLabel = 'Reservada';
    }

    btn.className = `rec-table-btn ${colorClass}`;
    if (state.selectedTable?.id === t.id) btn.classList.add('is-active');

    btn.style.left = `${x}%`;
    btn.style.top = `${y}%`;
    btn.title = `${t.table_code} (${statusLabel})`;

    btn.innerHTML = `
      <span class="tbl-code">${t.table_code}</span>
      <span class="tbl-info">${statusLabel}</span>
    `;

    btn.addEventListener('click', () => selectTable(t));
    canvas.appendChild(btn);
  });
}

// Seleciona Mesa e Configura Ações Contextuais
function selectTable(table) {
  state.selectedTable = table;
  renderMap();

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
  btnShowQr.onclick = () => window.TableQrModal?.open({
    restaurantId: state.restaurantId,
    tableId: table.id,
    restaurantName: state.restaurant?.name || '',
    tableCode: table.table_code,
    onChanged: loadDashboard
  });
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

