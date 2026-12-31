// ==========================================================================
// APLICATIVO DO TABLET DE MESA — AUTOATENDIMENTO (ETAPA 2)
// ==========================================================================

const $ = id => document.getElementById(id);

const DEVICE_TOKEN_STORAGE_KEY = 'booking_table_device_token';

const urlParams = new URLSearchParams(location.search);

const state = {
  paired: false,
  device: null,
  pairCodeParam: urlParams.get('pair') || '',
  tokenParam: urlParams.get('token') || '',
  restaurantSlug: '',
  token: '',
  table: null,
  reservation: null,
  pendingCheckinToken: null,
  orders: [],
  freeTables: [],
  cart: [],
  menu: [],
  menuRestaurantId: null,
  menuStatus: 'idle', // 'idle' | 'loading' | 'loaded' | 'error'
  menuError: '',
  activeMenuTab: 'food',
  userChoseMenuTab: false,
  menuSearchQuery: '',
  selectedCategoryId: 'all',
  expandedCategoryIds: new Set(),
  hasUserToggledCategories: false,
  selectedInclusionProduct: null,
  selectedInclusions: new Set(),
  pollTimer: null,
  pendingApprovalTimer: null,
  pendingRequest: null,
  draftSyncTimer: null,
  qrScanStream: null,
  qrScanRaf: null,
  logoutMode: 'pin',
  isLoadingStatus: false,
  waiterCooldownUntil: 0,
  cooldownInterval: null,
  lastAttendedCallId: null
};

function getStoredDeviceToken() {
  try {
    return localStorage.getItem(DEVICE_TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function setStoredDeviceToken(token) {
  try {
    if (token) localStorage.setItem(DEVICE_TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(DEVICE_TOKEN_STORAGE_KEY);
  } catch {}
}

function deviceHeaders(extra = {}) {
  const headers = { ...extra };
  const tok = getStoredDeviceToken();
  if (tok) headers['X-Table-Device-Token'] = tok;
  return headers;
}

async function deviceApi(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...opts,
    headers: deviceHeaders({ 'Content-Type': 'application/json', ...(opts.headers || {}) })
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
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

function resetMenuState(clearCart = false) {
  state.menu = [];
  state.menuRestaurantId = null;
  state.menuStatus = 'idle';
  state.menuError = '';
  state.userChoseMenuTab = false;
  state.activeMenuTab = 'food';
  state.menuSearchQuery = '';
  state.selectedCategoryId = 'all';
  state.expandedCategoryIds = new Set();
  state.hasUserToggledCategories = false;
  if (clearCart) {
    state.cart = [];
    updateTabletCartView(true);
  }
}

function formatCurrency(amount, currency = 'PYG') {
  return `${Math.round(amount || 0).toLocaleString('pt-BR')} ${currency}`;
}

function notice(msg, isError = true) {
  const n = $('notice');
  if (!n) return;
  n.innerHTML = msg ? `<div class="notice ${isError ? 'error' : 'success'}" style="margin-bottom: 1rem;">${msg}</div>` : '';
}

function restoreDraftCart(serverItems) {
  if (!Array.isArray(serverItems) || !serverItems.length) {
    state.cart = [];
    updateTabletCartView(true);
    return;
  }
  const currency = state.table?.currency_code || state.table?.restaurant_currency_code || 'PYG';
  state.cart = serverItems.map(item => ({
    product: {
      id: item.product_id,
      name: item.name,
      price: Number(item.price || 0),
      currency_code: currency
    },
    quantity: Number(item.quantity || 1),
    notes: item.notes || '',
    options_summary: item.options_summary || '',
    unit_price: Number(item.price || 0)
  }));
  updateTabletCartView(true);
}

function syncDraftCart() {
  if (!state.paired) return;
  clearTimeout(state.draftSyncTimer);
  state.draftSyncTimer = setTimeout(async () => {
    try {
      const items = (state.cart || []).map(c => ({
        product_id: c.product?.id || '',
        name: c.product?.name || '',
        price: c.unit_price != null ? c.unit_price : (c.product?.price || 0),
        quantity: c.quantity || 1,
        notes: c.notes || '',
        options_summary: c.options_summary || ''
      }));
      await deviceApi('/api/public/table-device/draft-cart', {
        method: 'PUT',
        body: JSON.stringify({ items })
      });
    } catch {}
  }, 350);
}

function hideAllKioskViews() {
  ['unpairedScreen', 'pendingApprovalScreen', 'standbyScreen', 'activeScreen'].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.hidden = true;
    el.style.setProperty('display', 'none', 'important');
  });
}

function enterUnpairedMode(message = '', isError = false) {
  clearInterval(state.pollTimer);
  state.pollTimer = null;
  clearInterval(state.pendingApprovalTimer);
  state.pendingApprovalTimer = null;
  state.pendingRequest = null;
  state.paired = false;
  state.device = null;
  state.table = null;
  state.token = '';
  state.restaurantSlug = '';
  state.orders = [];
  state.reservation = null;
  resetMenuState(true);

  if ($('boundRestaurantName')) $('boundRestaurantName').textContent = 'Aguardando vínculo...';
  if ($('boundTableCode')) $('boundTableCode').textContent = '—';
  if ($('tableAreaSub')) $('tableAreaSub').textContent = 'Aponte para o QR Code da mesa para vincular';
  if ($('liveStatusPill')) $('liveStatusPill').hidden = true;
  if ($('btnTabletLogout')) $('btnTabletLogout').hidden = true;

  hideAllKioskViews();
  const unpaired = $('unpairedScreen');
  if (unpaired) {
    unpaired.hidden = false;
    unpaired.style.setProperty('display', 'flex', 'important');
  }
  notice(message, isError);
}

function showPendingApprovalMode(info) {
  clearInterval(state.pollTimer);
  state.pollTimer = null;
  state.paired = false;
  state.pendingRequest = info;

  if ($('boundRestaurantName')) $('boundRestaurantName').textContent = info.table?.restaurant_name || 'Restaurante';
  if ($('boundTableCode')) $('boundTableCode').textContent = info.table?.table_code || 'Mesa';
  if ($('tableAreaSub')) $('tableAreaSub').textContent = `${info.table?.area_name || 'Salão'} · Aguardando autorização`;
  if ($('liveStatusPill')) $('liveStatusPill').hidden = true;
  if ($('btnTabletLogout')) $('btnTabletLogout').hidden = true;

  const detailsEl = $('pendingApprovalDetails');
  if (detailsEl) {
    const existingName = info.existing_device?.device_label ? ` (${escapeHtml(info.existing_device.device_label)})` : '';
    detailsEl.innerHTML = `A <strong>${escapeHtml(info.table?.table_code || 'mesa')}</strong> de <strong>${escapeHtml(info.table?.restaurant_name || 'restaurante')}</strong> já possui um equipamento ativo${existingName}. Solicite à Recepção ou ao Gestor que clique em <strong>Autorizar e substituir</strong>.`;
  }

  hideAllKioskViews();
  const pendingEl = $('pendingApprovalScreen');
  if (pendingEl) {
    pendingEl.hidden = false;
    pendingEl.style.setProperty('display', 'flex', 'important');
  }
  notice('');

  clearInterval(state.pendingApprovalTimer);
  state.pendingApprovalTimer = setInterval(pollPendingPairRequest, 2500);
}

async function pollPendingPairRequest() {
  if (!state.pendingRequest) return;
  const { request_id, request_secret } = state.pendingRequest;
  try {
    const { res, data } = await deviceApi(
      `/api/public/table-device/pair-requests/${encodeURIComponent(request_id)}?secret=${encodeURIComponent(request_secret)}`
    );
    if (!res.ok) {
      clearInterval(state.pendingApprovalTimer);
      state.pendingApprovalTimer = null;
      enterUnpairedMode(data.error || 'Solicitação expirada ou inválida.', true);
      return;
    }
    if (data.status === 'paired') {
      clearInterval(state.pendingApprovalTimer);
      state.pendingApprovalTimer = null;
      state.pendingRequest = null;
      if (data.device_token) setStoredDeviceToken(data.device_token);
      await enterPairedMode(data, 'Dispositivo autorizado e vinculado com sucesso!');
    } else if (data.status === 'rejected') {
      clearInterval(state.pendingApprovalTimer);
      state.pendingApprovalTimer = null;
      enterUnpairedMode('A solicitação de substituição foi recusada pela Recepção/Gestor.', true);
    } else if (data.status === 'expired') {
      clearInterval(state.pendingApprovalTimer);
      state.pendingApprovalTimer = null;
      enterUnpairedMode('O tempo da solicitação de pareamento expirou. Leia o QR Code novamente.', true);
    }
  } catch {}
}

async function enterPairedMode(data, successNotice = '') {
  clearInterval(state.pendingApprovalTimer);
  state.pendingApprovalTimer = null;
  state.pendingRequest = null;
  stopQrScanner();

  state.paired = true;
  state.device = data.device || null;
  state.table = data.table || null;
  state.token = data.table?.qr_code_token || '';
  state.restaurantSlug = data.table?.restaurant_slug || '';

  if ($('unpairedScreen')) {
    $('unpairedScreen').hidden = true;
    $('unpairedScreen').style.setProperty('display', 'none', 'important');
  }
  if ($('pendingApprovalScreen')) {
    $('pendingApprovalScreen').hidden = true;
    $('pendingApprovalScreen').style.setProperty('display', 'none', 'important');
  }
  if ($('liveStatusPill')) $('liveStatusPill').hidden = false;
  if ($('btnTabletLogout')) $('btnTabletLogout').hidden = false;

  if ($('boundRestaurantName')) {
    $('boundRestaurantName').textContent = state.table?.restaurant_name || 'Restaurante';
  }
  if ($('boundTableCode')) {
    $('boundTableCode').textContent = state.table?.table_code || 'Mesa';
  }

  restoreDraftCart(data.draft_cart || []);
  if (successNotice) notice(successNotice, false);

  await loadTableStatus();
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(pollBoundTableTick, 4000);
}

async function pairTableWithCode(rawCode) {
  const clean = String(rawCode || '').trim();
  if (!clean) {
    notice('Informe ou escaneie o código da mesa.', true);
    return;
  }
  try {
    const { res, data } = await deviceApi('/api/public/table-device/pair', {
      method: 'POST',
      body: JSON.stringify({ pairing_code: clean })
    });
    if (!res.ok) {
      throw new Error(data.error || 'Não foi possível vincular este dispositivo à mesa.');
    }
    if (data.status === 'paired') {
      if (data.device_token) setStoredDeviceToken(data.device_token);
      await enterPairedMode(data, data.already_paired ? '' : `Equipamento vinculado à ${data.table?.table_code || 'mesa'}!`);
      return;
    }
    if (data.status === 'pending_approval') {
      showPendingApprovalMode(data);
    }
  } catch (err) {
    enterUnpairedMode(err.message, true);
  }
}

async function verifyDeviceIntegrity() {
  if (!state.paired) return false;
  try {
    const { res, data } = await deviceApi('/api/public/table-device/me');
    if (res.ok && !data.paired) {
      setStoredDeviceToken('');
      const msg = data.revoke_reason === 'replaced'
        ? 'Este equipamento foi substituído por outro dispositivo na mesa.'
        : 'Este equipamento foi desvinculado da mesa.';
      enterUnpairedMode(msg, true);
      return false;
    }
  } catch {}
  return true;
}

async function pollBoundTableTick() {
  const ok = await verifyDeviceIntegrity();
  if (ok) {
    await loadTableStatus();
    if (typeof pollPendingGuestCheckin === 'function') {
      pollPendingGuestCheckin();
    }
  }
}

// Carregar Status da Mesa
async function loadTableStatus() {
  if (!state.paired || !state.token) return;
  if (state.isLoadingStatus) return;
  state.isLoadingStatus = true;

  try {
    const res = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/status`);
    const data = await res.json().catch(() => ({}));
    if (res.status === 404) {
      await verifyDeviceIntegrity();
      return;
    }
    if (!res.ok) throw new Error(data.error || 'Erro ao carregar status da mesa.');

    const prevRestaurantId = state.table?.restaurant_id || null;
    state.table = data.table;
    state.reservation = data.reservation;
    state.orders = data.orders || [];
    state.freeTables = data.free_tables_for_switch || [];

    if (prevRestaurantId && state.table?.restaurant_id && prevRestaurantId !== state.table.restaurant_id) {
      resetMenuState(true);
    } else if (state.menuRestaurantId && state.table?.restaurant_id && state.menuRestaurantId !== state.table.restaurant_id) {
      resetMenuState(false);
    }

    // Notifica cliente se o chamado de garçom foi atendido pelo terminal
    if (data.active_waiter_call?.status === 'attended') {
      const callId = data.active_waiter_call.id;
      if (state.lastAttendedCallId !== callId) {
        state.lastAttendedCallId = callId;
        notice('✓ Chamado atendido! O garçom está a caminho da sua mesa.', false);
      }
    }

    // Restaura cooldown se houver registro salvo para esta mesa
    if (!state.waiterCooldownUntil && state.token) {
      const savedCooldown = Number(localStorage.getItem(`waiter_cooldown_${state.token}`) || 0);
      if (savedCooldown > Date.now()) {
        state.waiterCooldownUntil = savedCooldown;
        updateWaiterCooldownButton();
      }
    }

    if (state.table?.restaurant_slug) {
      state.restaurantSlug = state.table.restaurant_slug;
    }

    updateUI();
  } catch (err) {
    notice(err.message);
  } finally {
    state.isLoadingStatus = false;
  }
}

// Atualizar Interface conforme Status
function updateUI() {
  const table = state.table;
  if (!table || !state.paired) return;

  if ($('boundRestaurantName')) $('boundRestaurantName').textContent = table.restaurant_name || 'Restaurante';
  if ($('boundTableCode')) $('boundTableCode').textContent = table.table_code || 'Mesa';
  $('tableAreaSub').textContent = `${table.area_name || 'Salão'} · Capacidade: ${table.capacity_max} lugares`;

  const status = table.current_status; // 'available', 'occupied', 'reserved', 'bill_requested'
  const isCheckedIn = (status === 'occupied' || status === 'bill_requested');

  // Atualiza Pill do Cabeçalho
  const pill = $('liveStatusPill');
  const pillText = $('statusPillText');
  if (pill) {
    pill.hidden = false;
    pill.className = 'live-status-pill';

    if (status === 'available') {
      pill.classList.add('status-green');
      pillText.textContent = '🟢 Livre';
    } else if (status === 'cleaning') {
      pill.classList.add('status-cleaning');
      pillText.textContent = '🧹 Em Preparo';
    } else if (status === 'reserved') {
      pill.classList.add('status-blue');
      pillText.textContent = '🔵 Reservada';
    } else if (status === 'bill_requested') {
      pill.classList.add('status-orange');
      pillText.textContent = '🟠 Conta Solicitada';
    } else {
      pill.classList.add('status-red');
      pillText.textContent = '🔴 Ocupada';
    }
  }

  // Alterna entre Standby (Pré-Check-in) e Ativo (Pós-Check-in)
  const standbyScreen = $('standbyScreen');
  const activeScreen = $('activeScreen');
  const banner = $('activeCustomerBanner');
  const billNotice = $('activeBillNotice');

  if (!isCheckedIn) {
    if (standbyScreen) {
      standbyScreen.hidden = false;
      standbyScreen.style.setProperty('display', 'flex', 'important');
    }
    if (activeScreen) {
      activeScreen.hidden = true;
      activeScreen.style.setProperty('display', 'none', 'important');
    }
    if (banner) {
      banner.hidden = true;
      banner.style.setProperty('display', 'none', 'important');
    }
    if (billNotice) {
      billNotice.hidden = true;
      billNotice.style.setProperty('display', 'none', 'important');
    }

    standbyScreen.className = 'standby-screen';

    if (status === 'cleaning') {
      standbyScreen.classList.add('status-cleaning');
      const elapsedMin = Math.max(0, Math.floor(Number(table.cleaning_elapsed_min || 0)));
      $('standbyHeadline').textContent = '🧹 Mesa em Preparo';
      $('standbySubhead').textContent = 'Nossa equipe está higienizando e preparando esta mesa. Aguarde a liberação para acessar o cardápio.';
      $('standbyReservationInfo').hidden = true;
      $('standbyReservationInfo').style.setProperty('display', 'none', 'important');
      if ($('guestCheckinSection')) {
        $('guestCheckinSection').hidden = true;
        $('guestCheckinSection').style.setProperty('display', 'none', 'important');
      }
      if ($('standbyCheckInBox')) {
        $('standbyCheckInBox').hidden = true;
        $('standbyCheckInBox').style.setProperty('display', 'none', 'important');
      }
      if ($('standbyCleaningBox')) {
        $('standbyCleaningBox').hidden = false;
        $('standbyCleaningBox').style.setProperty('display', 'block', 'important');
      }
      if ($('cleaningTimerText')) {
        $('cleaningTimerText').textContent = `Em preparo há ${elapsedMin} min (previsão até ${Number(table.cleaning_buffer_min || 15)} min). Precisa de auxílio?`;
      }
    } else if (status === 'reserved') {
      if ($('standbyCheckInBox')) {
        $('standbyCheckInBox').hidden = false;
        $('standbyCheckInBox').style.setProperty('display', 'block', 'important');
      }
      if ($('standbyCleaningBox')) {
        $('standbyCleaningBox').hidden = true;
        $('standbyCleaningBox').style.setProperty('display', 'none', 'important');
      }
      standbyScreen.classList.add('status-blue');
      $('standbyHeadline').textContent = `Mesa Reservada para ${state.reservation?.customer_name || 'Cliente'}`;
      $('standbySubhead').textContent = `Horário agendado: ${state.reservation?.reservation_time || 'Hoje'}. Faça o check-in ao sentar.`;

      $('standbyReservationInfo').hidden = false;
      $('standbyReservationInfo').style.setProperty('display', 'block', 'important');
      $('standbyGuestName').textContent = `Cliente: ${state.reservation?.customer_name || 'Convidado'}`;
      $('standbyResTime').textContent = `Horário: ${state.reservation?.reservation_time || ''} · ${state.reservation?.adults_count || 1} Adultos`;

      if (state.reservation?.status === 'on_the_way') {
        $('standbyOnTheWayBadge').hidden = false;
        $('standbyOnTheWayBadge').style.setProperty('display', 'block', 'important');
      } else {
        $('standbyOnTheWayBadge').hidden = true;
        $('standbyOnTheWayBadge').style.setProperty('display', 'none', 'important');
      }
      if ($('guestCheckinSection')) {
        $('guestCheckinSection').hidden = false;
        $('guestCheckinSection').style.setProperty('display', 'block', 'important');
      }
    } else {
      if ($('standbyCheckInBox')) {
        $('standbyCheckInBox').hidden = false;
        $('standbyCheckInBox').style.setProperty('display', 'block', 'important');
      }
      if ($('standbyCleaningBox')) {
        $('standbyCleaningBox').hidden = true;
        $('standbyCleaningBox').style.setProperty('display', 'none', 'important');
      }
      standbyScreen.classList.add('status-green');
      $('standbyHeadline').textContent = 'Mesa Livre e Pronta para Receber';
      $('standbySubhead').textContent = 'Acomode-se confortavelmente. Toque no botão abaixo para desbloquear o cardápio digital.';
      $('standbyReservationInfo').hidden = true;
      $('standbyReservationInfo').style.setProperty('display', 'none', 'important');
      if ($('guestCheckinSection')) {
        $('guestCheckinSection').hidden = true;
        $('guestCheckinSection').style.setProperty('display', 'none', 'important');
      }
    }
  } else {
    // Mesa Ocupada ou Conta Solicitada (Pós-Check-in)
    if (standbyScreen) {
      standbyScreen.hidden = true;
      standbyScreen.style.setProperty('display', 'none', 'important');
    }
    if (activeScreen) {
      activeScreen.hidden = false;
      activeScreen.style.setProperty('display', 'flex', 'important');
    }

    if (banner) {
      banner.hidden = false;
      banner.style.setProperty('display', 'flex', 'important');
    }

    const title = $('bannerCustomerTitle');
    const meta = $('bannerCustomerMeta');
    const badge = $('bannerStatusBadge');
    const label = $('bannerStatusLabel');

    if (state.reservation) {
      if (title) title.textContent = `Cliente: ${state.reservation.customer_name || 'Convidado'}`;
      if (meta) meta.textContent = `Reserva: ${state.reservation.reservation_time || ''} (${state.reservation.adults_count || 1} Adultos) · Mesa Ocupada`;
    } else {
      if (title) title.textContent = 'Cliente Presencial (Walk-in)';
      if (meta) meta.textContent = 'Mesa Ocupada · Atendimento em andamento';
    }

    if (status === 'bill_requested') {
      if (billNotice) {
        billNotice.hidden = false;
        billNotice.style.setProperty('display', 'flex', 'important');
      }
      const btnBannerCheckout = $('btnBannerCheckout');
      if (btnBannerCheckout) btnBannerCheckout.href = `/checkout.html?token=${encodeURIComponent(state.token)}&origin=tablet`;
      if (badge) badge.className = 'customer-banner-badge status-orange';
      if (label) label.textContent = 'Conta Solicitada';
    } else {
      if (billNotice) {
        billNotice.hidden = true;
        billNotice.style.setProperty('display', 'none', 'important');
      }
      if (badge) badge.className = 'customer-banner-badge';
      if (label) label.textContent = 'Atendimento Ativo';
    }

    renderKitchenOrders();
    if (state.menuStatus === 'idle' || (table.restaurant_id && state.menuRestaurantId !== table.restaurant_id)) {
      loadRestaurantMenu();
    }
  }
}

function syncMenuTabButtons() {
  const tabFood = $('tabFood');
  const tabDrinks = $('tabDrinks');
  if (tabFood && tabDrinks) {
    if (state.activeMenuTab === 'drinks') {
      tabFood.classList.remove('active');
      tabDrinks.classList.add('active');
    } else {
      tabFood.classList.add('active');
      tabDrinks.classList.remove('active');
    }
  }
}

// Alternar Aba de Cardápio (Pratos vs Drinks)
function switchMenuTab(tab, fromUser = true) {
  state.activeMenuTab = tab;
  if (fromUser) state.userChoseMenuTab = true;
  state.selectedCategoryId = 'all';
  state.expandedCategoryIds = new Set();
  state.hasUserToggledCategories = false;
  syncMenuTabButtons();
  renderTabletMenu();
}

function getCategoryIcon(catName, isBeverage) {
  if (!isBeverage) return '🍽️';
  const n = (catName || '').toLowerCase();
  if (n.includes('água') || n.includes('agua')) return '💧';
  if (n.includes('refrigerante')) return '🥤';
  if (n.includes('suco')) return '🧃';
  if (n.includes('regional') || n.includes('tereré') || n.includes('mate')) return '🧉';
  if (n.includes('chá') || n.includes('cha')) return '🍵';
  if (n.includes('café') || n.includes('cafe')) return '☕';
  if (n.includes('chocolate')) return '🍫';
  if (n.includes('cremosa') || n.includes('shake') || n.includes('smoothie')) return '🥤';
  if (n.includes('energético') || n.includes('energetico') || n.includes('isotônico')) return '⚡';
  if (n.includes('cerveja') || n.includes('chope')) return '🍺';
  if (n.includes('vinho')) return '🍷';
  if (n.includes('espumante') || n.includes('sidra')) return '🍾';
  if (n.includes('destilado')) return '🥃';
  if (n.includes('licor') || n.includes('aperitivo')) return '🍸';
  if (n.includes('coquet')) return '🍹';
  return '🍸';
}

// Carregar Cardápio do Restaurante para o Tablet
async function loadRestaurantMenu(force = false) {
  if (!state.token && !state.table?.restaurant_slug) return;
  if (state.menuStatus === 'loading' && !force) return;

  state.menuStatus = 'loading';
  state.menuError = '';
  renderTabletMenu();

  const endpoint = state.token
    ? `/api/public/tables/${encodeURIComponent(state.token)}/menu`
    : `/api/public/restaurants/${encodeURIComponent(state.table.restaurant_slug)}`;

  try {
    const res = await fetch(endpoint);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Falha ao carregar o cardápio (HTTP ${res.status}).`);
    }

    state.menu = Array.isArray(data.menu) ? data.menu : [];
    state.menuRestaurantId = data.restaurant_id || state.table?.restaurant_id || null;
    state.menuStatus = 'loaded';
    renderTabletMenu();
  } catch (e) {
    console.warn('Erro ao carregar cardápio:', e);
    state.menuStatus = 'error';
    state.menuError = e?.message || 'Não foi possível carregar o cardápio.';
    renderTabletMenu();
  }
}

function isProductBeverage(prod, cat) {
  return prod?.is_beverage != null ? Boolean(prod.is_beverage) : Boolean(cat?.is_beverage);
}

function syncToggleAllButton(visibleCategories, isSearching) {
  const btn = $('btnToggleAllCategories');
  if (!btn) return;
  if (!visibleCategories.length || visibleCategories.length <= 1 || isSearching) {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  const allExpanded = visibleCategories.every(cat => state.expandedCategoryIds.has(cat.id));
  btn.textContent = allExpanded ? 'Recolher todas' : 'Expandir todas';
}

function renderTabletMenu() {
  const container = $('tabletMenuGrid');
  const pillsEl = $('menuCategoryPills');
  const toggleAllBtn = $('btnToggleAllCategories');
  const searchInput = $('tabletMenuSearch');
  const searchClearBtn = $('tabletMenuSearchClear');
  if (!container) return;
  container.innerHTML = '';

  if (searchInput && searchInput.value !== state.menuSearchQuery) {
    searchInput.value = state.menuSearchQuery;
  }
  if (searchClearBtn) {
    searchClearBtn.hidden = !state.menuSearchQuery;
  }

  if (state.menuStatus === 'loading') {
    if (pillsEl) pillsEl.hidden = true;
    if (toggleAllBtn) toggleAllBtn.hidden = true;
    container.innerHTML = '<div style="padding:2rem; text-align:center; color:#94a3b8;">⏳ Carregando cardápio...</div>';
    return;
  }

  if (state.menuStatus === 'error') {
    if (pillsEl) pillsEl.hidden = true;
    if (toggleAllBtn) toggleAllBtn.hidden = true;
    container.innerHTML = `
      <div style="padding:2rem; text-align:center; color:#fca5a5; background:rgba(127,29,29,0.22); border:1px solid #ef4444; border-radius:12px;">
        <div style="font-size:1.5rem; margin-bottom:0.5rem;">⚠️</div>
        <div style="font-weight:700; margin-bottom:0.35rem;">Erro ao carregar o cardápio</div>
        <div style="font-size:0.88rem; color:#fecaca; margin-bottom:1rem;">${escapeHtml(state.menuError || 'Tente novamente em instantes.')}</div>
        <button type="button" class="button primary small" id="btnRetryMenu">↻ Tentar novamente</button>
      </div>`;
    const retryBtn = $('btnRetryMenu');
    if (retryBtn) retryBtn.onclick = () => loadRestaurantMenu(true);
    return;
  }

  if (!state.menu || !state.menu.length) {
    const foodBadge = $('foodCountBadge');
    const drinksBadge = $('drinksCountBadge');
    if (foodBadge) foodBadge.textContent = '0';
    if (drinksBadge) drinksBadge.textContent = '0';
    if (pillsEl) pillsEl.hidden = true;
    if (toggleAllBtn) toggleAllBtn.hidden = true;
    container.innerHTML = '<div style="padding:2rem; text-align:center; color:#94a3b8;">Nenhum produto disponível no cardápio no momento.</div>';
    return;
  }

  // Contagem precisa por item para os badges das abas
  let foodCount = 0;
  let drinksCount = 0;
  state.menu.forEach(cat => {
    (cat.products || []).forEach(prod => {
      if (isProductBeverage(prod, cat)) {
        drinksCount += 1;
      } else {
        foodCount += 1;
      }
    });
  });

  const foodBadge = $('foodCountBadge');
  const drinksBadge = $('drinksCountBadge');
  if (foodBadge) foodBadge.textContent = foodCount;
  if (drinksBadge) drinksBadge.textContent = drinksCount;

  // Se não houver pratos cadastrados mas houver bebidas, seleciona a aba de bebidas automaticamente
  if (!state.userChoseMenuTab && state.activeMenuTab === 'food' && foodCount === 0 && drinksCount > 0) {
    state.activeMenuTab = 'drinks';
    syncMenuTabButtons();
  }

  // Categorias da aba selecionada
  const isDrinksTab = state.activeMenuTab === 'drinks';
  const tabCategories = state.menu
    .map(cat => ({
      ...cat,
      products: (cat.products || []).filter(prod => isDrinksTab ? isProductBeverage(prod, cat) : !isProductBeverage(prod, cat))
    }))
    .filter(cat => cat.products.length > 0);

  if (!tabCategories.length) {
    if (pillsEl) pillsEl.hidden = true;
    if (toggleAllBtn) toggleAllBtn.hidden = true;
    container.innerHTML = `
      <div style="padding:2.5rem 1rem; text-align:center; color:#94a3b8;">
        <div style="font-size:2rem; margin-bottom:0.5rem;">${isDrinksTab ? '🍸' : '🍽️'}</div>
        Nenhum item disponível nesta seção no momento.
      </div>`;
    return;
  }

  if (state.selectedCategoryId !== 'all' && !tabCategories.some(cat => cat.id === state.selectedCategoryId)) {
    state.selectedCategoryId = 'all';
  }

  // Pills de atalho por categoria
  if (pillsEl) {
    pillsEl.innerHTML = '';
    if (tabCategories.length > 1) {
      pillsEl.hidden = false;
      const totalTabItems = tabCategories.reduce((acc, c) => acc + c.products.length, 0);

      const allPill = document.createElement('button');
      allPill.type = 'button';
      allPill.className = `category-pill-btn${state.selectedCategoryId === 'all' ? ' active' : ''}`;
      allPill.innerHTML = `<span>Todas</span><span class="category-pill-count">${totalTabItems}</span>`;
      allPill.onclick = () => {
        state.selectedCategoryId = 'all';
        state.hasUserToggledCategories = false;
        state.expandedCategoryIds = new Set();
        renderTabletMenu();
      };
      pillsEl.appendChild(allPill);

      tabCategories.forEach(cat => {
        const icon = getCategoryIcon(cat.name, isDrinksTab || cat.is_beverage);
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = `category-pill-btn${state.selectedCategoryId === cat.id ? ' active' : ''}`;
        pill.innerHTML = `<span>${icon} ${escapeHtml(cat.name)}</span><span class="category-pill-count">${cat.products.length}</span>`;
        pill.onclick = () => {
          state.selectedCategoryId = cat.id;
          state.expandedCategoryIds.add(cat.id);
          renderTabletMenu();
        };
        pillsEl.appendChild(pill);
      });
    } else {
      pillsEl.hidden = true;
    }
  }

  const normalizedQuery = normalizeSearchText(state.menuSearchQuery);
  const isSearching = Boolean(normalizedQuery);

  let visibleCategories = state.selectedCategoryId === 'all'
    ? tabCategories
    : tabCategories.filter(cat => cat.id === state.selectedCategoryId);

  if (isSearching) {
    visibleCategories = visibleCategories
      .map(cat => ({
        ...cat,
        products: cat.products.filter(prod => {
          const haystack = normalizeSearchText(`${prod.name || ''} ${prod.description || ''} ${prod.beverage_type || ''} ${cat.name || ''}`);
          return haystack.includes(normalizedQuery);
        })
      }))
      .filter(cat => cat.products.length > 0);
  }

  if (!visibleCategories.length) {
    syncToggleAllButton([], isSearching);
    const emptyBox = document.createElement('div');
    emptyBox.className = 'menu-empty-search';
    emptyBox.innerHTML = `
      <p>Nenhum item encontrado para <strong>"${escapeHtml(state.menuSearchQuery)}"</strong>.</p>
      <button type="button" class="button ghost small" id="btnResetTabletSearch">Limpar busca</button>
    `;
    emptyBox.querySelector('#btnResetTabletSearch').onclick = () => {
      state.menuSearchQuery = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      renderTabletMenu();
    };
    container.appendChild(emptyBox);
    return;
  }

  const forceOpenAll = isSearching || state.selectedCategoryId !== 'all';
  if (!forceOpenAll && !state.hasUserToggledCategories) {
    state.expandedCategoryIds = new Set([visibleCategories[0].id]);
  }

  syncToggleAllButton(visibleCategories, isSearching);

  const fallbackCurrency = state.table?.restaurant_currency_code || 'PYG';

  visibleCategories.forEach((cat, catIdx) => {
    const products = cat.products || [];
    if (!products.length) return;

    const isExpanded = forceOpenAll || state.expandedCategoryIds.has(cat.id);
    const section = document.createElement('div');
    section.className = 'menu-category-section';

    const countText = `${products.length} ${products.length === 1 ? 'item' : 'itens'}`;
    const catIcon = getCategoryIcon(cat.name, isDrinksTab || cat.is_beverage);

    section.innerHTML = `
      <button type="button" class="category-header-btn" id="catBtn_${catIdx}" aria-expanded="${isExpanded ? 'true' : 'false'}">
        <div class="category-header-title">
          <span class="category-icon">${catIcon}</span>
          <span class="category-name">${escapeHtml(cat.name)}</span>
          <span class="category-count-badge">${countText}</span>
        </div>
        <span class="category-toggle-arrow">▼</span>
      </button>
      <div class="category-items-grid" id="catGrid_${catIdx}"></div>
    `;

    const btn = section.querySelector('.category-header-btn');
    const itemsGrid = section.querySelector('.category-items-grid');
    itemsGrid.hidden = !isExpanded;

    btn.onclick = () => {
      const currentlyExpanded = btn.getAttribute('aria-expanded') === 'true';
      const nextExpanded = !currentlyExpanded;
      btn.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false');
      itemsGrid.hidden = !nextExpanded;
      if (!forceOpenAll) {
        state.hasUserToggledCategories = true;
        if (nextExpanded) state.expandedCategoryIds.add(cat.id);
        else state.expandedCategoryIds.delete(cat.id);
        syncToggleAllButton(visibleCategories, isSearching);
      }
    };

    products.forEach(prod => {
      const card = document.createElement('div');
      card.className = 'tablet-dish-card';

      const prodIsBev = isProductBeverage(prod, cat);
      const hasImage = Boolean(prod.image_url);
      const placeholderIcon = prodIsBev ? '🍸' : '🍲';
      const placeholderText = prodIsBev ? (prod.beverage_type || 'Bebida Especial') : 'Prato Especial';

      const mediaHtml = hasImage
        ? `<img src="${escapeHtml(prod.image_url)}" alt="${escapeHtml(prod.name)}" class="dish-media-img" loading="lazy">`
        : `<div class="dish-media-placeholder">
             <span class="placeholder-icon">${placeholderIcon}</span>
             <span class="placeholder-text">${escapeHtml(placeholderText)}</span>
           </div>`;

      const descText = prod.description || 'Receita artesanal exclusiva preparada com ingredientes selecionados.';
      const typeBadge = prod.beverage_type ? `<span class="beverage-type-badge">${escapeHtml(prod.beverage_type)}</span>` : '';
      const allowsInclusions = Boolean(prod.allows_inclusions && prod.inclusions && prod.inclusions.length > 0);
      const priceLabel = formatCurrency(prod.price, prod.currency_code || fallbackCurrency);

      card.innerHTML = `
        <div class="dish-card-left">
          <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap; margin-bottom:0.35rem;">
            <h4 class="dish-title" style="margin:0;">${escapeHtml(prod.name)}</h4>
            ${typeBadge}
          </div>
          <div class="dish-media-wrapper">
            ${mediaHtml}
          </div>
        </div>
        <div class="dish-card-right">
          <div class="dish-desc-content">
            <p class="tablet-dish-desc">${escapeHtml(descText)}</p>
          </div>
          <div class="tablet-dish-bottom">
            <span class="tablet-dish-price">${priceLabel}</span>
            <div class="tablet-dish-actions">
              <button type="button" class="button ghost small btn-customize-dish" data-id="${escapeHtml(prod.id)}" title="Exceto / Inclua / Ao invés de">✏️ Exceto/Inclua</button>
              ${allowsInclusions ? `<button type="button" class="button secondary small btn-include" data-id="${escapeHtml(prod.id)}">+ Incluir</button>` : ''}
              <button type="button" class="button primary small btn-add" data-id="${escapeHtml(prod.id)}">+ Pedir</button>
            </div>
          </div>
        </div>
      `;

      const mediaImg = card.querySelector('.dish-media-img');
      if (mediaImg) {
        mediaImg.addEventListener('error', () => {
          const wrapper = mediaImg.parentElement;
          if (!wrapper) return;
          wrapper.innerHTML = `
            <div class="dish-media-placeholder">
              <span class="placeholder-icon">${placeholderIcon}</span>
              <span class="placeholder-text">${escapeHtml(placeholderText)}</span>
            </div>`;
        }, { once: true });
      }

      if (allowsInclusions) {
        card.querySelector('.btn-include').addEventListener('click', () => {
          openInclusionModal(prod);
        });
      }

      card.querySelector('.btn-customize-dish')?.addEventListener('click', () => {
        openDishCustomizeModal(prod);
      });

      card.querySelector('.btn-add').addEventListener('click', () => {
        addToTabletCart(prod);
      });

      itemsGrid.appendChild(card);
    });

    container.appendChild(section);
  });
}

// Modal de Inclusões / Adicionais
function openInclusionModal(prod) {
  state.selectedInclusionProduct = prod;
  state.selectedInclusions = new Set();

  const currency = state.table?.restaurant_currency_code || prod.currency_code || 'PYG';
  $('incModalProdName').textContent = prod.name;
  $('incModalProdBasePrice').textContent = `Preço base: ${formatCurrency(prod.price, currency)}`;
  $('incNotesInput').value = '';

  const list = $('incModalItemsList');
  list.innerHTML = '';

  const inclusions = prod.inclusions || [];
  if (!inclusions.length) {
    list.innerHTML = '<p class="help" style="grid-column:1/-1;">Nenhum item adicional disponível para este produto.</p>';
  } else {
    inclusions.forEach(inc => {
      const label = document.createElement('label');
      label.className = 'inclusion-option-item';
      const priceDelta = Number(inc.price_pyg || 0);
      const priceText = priceDelta > 0 ? `+ ${formatCurrency(priceDelta, currency)}` : 'Sem custo';

      label.innerHTML = `
        <input type="checkbox" data-inc-id="${escapeHtml(inc.id)}">
        <span class="inclusion-option-name">${escapeHtml(inc.name)}</span>
        <span class="inclusion-option-price">${priceText}</span>
      `;

      const chk = label.querySelector('input');
      chk.onchange = () => {
        if (chk.checked) {
          state.selectedInclusions.add(inc);
          label.classList.add('selected');
        } else {
          for (const item of state.selectedInclusions) {
            if (item.id === inc.id) state.selectedInclusions.delete(item);
          }
          label.classList.remove('selected');
        }
        updateInclusionModalTotal();
      };

      list.appendChild(label);
    });
  }

  updateInclusionModalTotal();

  const modal = $('inclusionModal');
  modal.hidden = false;
  modal.style.removeProperty('display');
}

function updateInclusionModalTotal() {
  if (!state.selectedInclusionProduct) return;
  const currency = state.table?.restaurant_currency_code || state.selectedInclusionProduct.currency_code || 'PYG';
  let total = state.selectedInclusionProduct.price || 0;
  for (const item of state.selectedInclusions) {
    total += Number(item.price_pyg || 0);
  }
  $('incModalTotalPreview').textContent = formatCurrency(total, currency);
}

function closeInclusionModal() {
  const modal = $('inclusionModal');
  if (modal) {
    modal.hidden = true;
    modal.style.setProperty('display', 'none', 'important');
  }
  state.selectedInclusionProduct = null;
  state.selectedInclusions.clear();
}

function confirmInclusion() {
  if (!state.selectedInclusionProduct) return;
  const prod = state.selectedInclusionProduct;
  const selectedList = Array.from(state.selectedInclusions);

  let optionsSummary = '';
  let extraPrice = 0;
  if (selectedList.length > 0) {
    optionsSummary = selectedList.map(i => i.name).join(', ');
    extraPrice = selectedList.reduce((acc, i) => acc + Number(i.price_pyg || 0), 0);
  }

  const notes = ($('incNotesInput').value || '').trim();
  const unitPrice = (prod.price || 0) + extraPrice;

  addToTabletCart(prod, optionsSummary, unitPrice, notes);
  closeInclusionModal();
}

let dishCustomizeProd = null;
function openDishCustomizeModal(prod) {
  dishCustomizeProd = prod;
  if ($('dishCustomizeTitle')) $('dishCustomizeTitle').textContent = `Personalizar: ${prod.name}`;
  if ($('dishCustomExcept')) $('dishCustomExcept').value = '';
  if ($('dishCustomInclude')) $('dishCustomInclude').value = '';
  if ($('dishCustomInstead')) $('dishCustomInstead').value = '';
  const modal = $('dishCustomizeModal');
  if (modal) modal.hidden = false;
  $('dishCustomExcept')?.focus();
}

function closeDishCustomizeModal() {
  dishCustomizeProd = null;
  const modal = $('dishCustomizeModal');
  if (modal) modal.hidden = true;
}

function confirmDishCustomize() {
  if (!dishCustomizeProd) return;
  const ex = ($('dishCustomExcept')?.value || '').trim();
  const inc = ($('dishCustomInclude')?.value || '').trim();
  const ins = ($('dishCustomInstead')?.value || '').trim();
  const parts = [];
  if (ex) parts.push(`Exceto: ${ex}`);
  if (inc) parts.push(`Inclua: ${inc}`);
  if (ins) parts.push(`Ao invés de: ${ins}`);
  addToTabletCart(dishCustomizeProd, parts.join(' | '));
  closeDishCustomizeModal();
}

function addToTabletCart(prod, optionsSummary = '', unitPrice = null, notes = '') {
  const effectivePrice = unitPrice !== null ? unitPrice : (prod.price || 0);
  const cleanSummary = (optionsSummary || '').trim();
  const cleanNotes = (notes || '').trim();

  const existing = state.cart.find(c =>
    c.product.id === prod.id &&
    (c.options_summary || '') === cleanSummary &&
    (c.notes || '') === cleanNotes &&
    c.unit_price === effectivePrice
  );

  if (existing) {
    existing.quantity += 1;
  } else {
    state.cart.push({
      product: prod,
      quantity: 1,
      unit_price: effectivePrice,
      options_summary: cleanSummary,
      notes: cleanNotes
    });
  }
  updateTabletCartView();
}

function updateTabletCartView(skipSync = false) {
  const list = $('tabletCartItems');
  const footer = $('tabletCartFooter');
  if (!list || !footer) return;
  list.innerHTML = '';

  if (!state.cart.length) {
    list.innerHTML = '<p class="help" style="margin:0.5rem 0;">Selecione itens ao lado para adicionar ao pedido.</p>';
    footer.hidden = true;
    if (!skipSync) syncDraftCart();
    return;
  }

  footer.hidden = false;
  let total = 0;
  const currency = state.table?.restaurant_currency_code || 'PYG';

  state.cart.forEach((item, index) => {
    const itemCurrency = item.product.currency_code || currency;
    const itemTotal = (item.unit_price != null ? item.unit_price : item.product.price) * item.quantity;
    total += itemTotal;

    const row = document.createElement('div');
    row.className = 't-cart-row';

    const optHtml = item.options_summary ? `<div style="font-size:0.75rem; color:#F4A261; margin-top:2px;">🍋 + ${escapeHtml(item.options_summary)}</div>` : '';
    const notesHtml = item.notes ? `<div style="font-size:0.75rem; color:#A8C0BA; font-style:italic; margin-top:2px;">Obs: ${escapeHtml(item.notes)}</div>` : '';

    row.innerHTML = `
      <div style="flex:1;">
        <strong>${item.quantity}x ${escapeHtml(item.product.name)}</strong>
        ${optHtml}
        ${notesHtml}
        <div style="font-size:0.78rem; color:#F4A261; font-weight:600; margin-top:2px;">${formatCurrency(itemTotal, itemCurrency)}</div>
      </div>
      <button type="button" class="btn-remove-dish" data-idx="${index}" style="color:#ef4444; border:none; background:none; cursor:pointer; font-weight:700; font-size:1.15rem; padding:0 4px;" title="Remover item">×</button>
    `;

    row.querySelector('.btn-remove-dish').addEventListener('click', () => {
      state.cart.splice(index, 1);
      updateTabletCartView();
    });

    list.appendChild(row);
  });

  $('tabletCartTotal').textContent = formatCurrency(total, currency);
  if (!skipSync) syncDraftCart();
}

// Renderizar Pedidos na Cozinha (Fila, Em preparo com cronômetro após início no KDS, e Prontos)
function renderKitchenOrders() {
  const list = $('kitchenOrdersList');
  list.innerHTML = '';

  const activeOrders = state.orders.filter(o => o.status !== 'delivered' && o.status !== 'cancelled');
  $('comandaItemCount').textContent = `${activeOrders.length} ${activeOrders.length === 1 ? 'pedido' : 'pedidos'}`;

  if (!activeOrders.length) {
    list.innerHTML = '<div class="empty-orders-text">Nenhum pedido na cozinha no momento.</div>';
    return;
  }

  const itemStatusMeta = (rawStatus, orderStatus) => {
    const st = orderStatus === 'ready' && rawStatus !== 'cancelled' ? 'station_ready' : (rawStatus || 'queued');
    if (st === 'station_ready') return { cls: 'is-ready', label: 'Pronto' };
    if (st === 'preparing') return { cls: 'is-preparing', label: 'Em preparo' };
    if (st === 'waiting_release') return { cls: 'is-waiting', label: 'Aguardando' };
    if (st === 'cancelled') return { cls: 'is-cancelled', label: 'Cancelado' };
    return { cls: 'is-queued', label: 'Na fila' };
  };

  activeOrders.forEach(ord => {
    const itemEl = document.createElement('div');
    let orderClass = 'status-pending';
    let statusText = '📥 Na fila da cozinha';

    if (ord.status === 'ready') {
      orderClass = 'status-ready';
      statusText = '✓ Pronto para servir! Garçom a caminho';
    } else if (ord.status === 'preparing') {
      orderClass = 'status-preparing';
      let elapsedMin = 0;
      if (ord.kitchen_started_at) {
        const started = new Date(ord.kitchen_started_at.replace(' ', 'T') + 'Z').getTime();
        if (Number.isFinite(started)) {
          elapsedMin = Math.max(0, Math.floor((Date.now() - started) / 60000));
        }
      }
      const remainingMin = Math.max(0, (ord.estimated_prep_time_min || 20) - elapsedMin);
      statusText = `🔥 Em preparo (~${remainingMin} min restantes)`;
    }

    itemEl.className = `k-order-item ${orderClass}`;

    const itemsRowsHtml = (ord.items || []).map(i => {
      const meta = itemStatusMeta(i.status, ord.status);
      const optPart = i.options_summary ? ` <span class="k-order-item-extra">(${escapeHtml(i.options_summary)})</span>` : '';
      const notePart = i.notes ? ` <span class="k-order-item-extra">[${escapeHtml(i.notes)}]</span>` : '';
      return `
        <div class="k-order-item-row">
          <span class="k-order-item-name">${Number(i.quantity || 1)}x ${escapeHtml(i.product_name)}${optPart}${notePart}</span>
          <span class="k-item-status-badge ${meta.cls}">${meta.label}</span>
        </div>
      `;
    }).join('');

    itemEl.innerHTML = `
      <div class="k-order-head">
        <span>Pedido #${escapeHtml(ord.id.slice(0, 4).toUpperCase())}</span>
        <span class="k-order-countdown">${statusText}</span>
      </div>
      <div class="k-order-items-list">${itemsRowsHtml || '<div class="k-order-item-row"><span class="k-order-item-name">Itens diversos</span></div>'}</div>
    `;

    list.appendChild(itemEl);
  });

  renderMesaDeliveredRatingsPanel();
}

let mesaRatingsCache = { loadedFor: null, data: null };
async function renderMesaDeliveredRatingsPanel() {
  const list = $('kitchenOrdersList');
  if (!list || !state.token) return;
  const hasDelivered = state.orders.some(o => o.status === 'delivered');
  if (!hasDelivered) return;

  const existingPanel = $('mesaRatingsPanel');
  if (existingPanel) existingPanel.remove();

  const resId = state.reservation?.id || '';
  const cacheKey = `${state.token}:${resId}:${state.orders.filter(o => o.status === 'delivered').length}`;
  try {
    if (mesaRatingsCache.loadedFor !== cacheKey) {
      const r = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/ratings${resId ? `?reservation_id=${encodeURIComponent(resId)}` : ''}`);
      if (!r.ok) return;
      mesaRatingsCache = { loadedFor: cacheKey, data: await r.json() };
    }
  } catch { return; }

  const rData = mesaRatingsCache.data;
  if (!rData || !rData.visit_eligible) return;

  const panel = document.createElement('div');
  panel.id = 'mesaRatingsPanel';
  panel.className = 'rate-widget-box dark';
  const existingMap = rData.existing_map || {};
  const makeBtns = (type, targetId, currentScore) => [0, 1, 2, 3, 4, 5].map(sc => `
    <button type="button" class="rate-score-btn ${currentScore === sc ? 'active' : ''}" data-score="${sc}" data-rtype="${type}" data-rtid="${escapeHtml(targetId)}">${sc}</button>
  `).join('');

  const restScore = existingMap[`restaurant:${rData.restaurant_id}`]?.score;
  const svcScore = existingMap[`service:${rData.restaurant_id}`]?.score;
  const prodRows = (rData.delivered_products || []).map(p => {
    const pScore = existingMap[`product:${p.product_id}`]?.score;
    return `
      <div class="rate-widget-row">
        <span class="rate-widget-label">🍽️ ${escapeHtml(p.name)}</span>
        <span class="rate-btn-group">${makeBtns('product', p.product_id, pScore)}</span>
      </div>
    `;
  }).join('');

  panel.innerHTML = `
    <div style="font-weight:800;font-size:13.5px;">Avaliar itens entregues e visita (0 a 5)</div>
    <div class="rate-widget-row">
      <span class="rate-widget-label">🏠 Restaurante</span>
      <span class="rate-btn-group">${makeBtns('restaurant', rData.restaurant_id, restScore)}</span>
    </div>
    <div class="rate-widget-row">
      <span class="rate-widget-label">🤝 Atendimento${rData.waiter_name ? ` (${escapeHtml(rData.waiter_name)})` : ''}</span>
      <span class="rate-btn-group">${makeBtns('service', rData.restaurant_id, svcScore)}</span>
    </div>
    ${prodRows}
    <small id="mesaRateFeedback" style="color:#4ade80;min-height:14px;"></small>
  `;

  panel.querySelectorAll('.rate-score-btn').forEach(btn => {
    btn.onclick = async () => {
      const target_type = btn.dataset.rtype;
      const target_id = btn.dataset.rtid;
      const score = Number(btn.dataset.score);
      try {
        const resp = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/ratings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            reservation_id: rData.reservation_id || undefined,
            table_session_id: rData.table_session_id || undefined,
            target_type,
            target_id,
            score
          })
        });
        const out = await resp.json();
        if (!resp.ok) throw new Error(out.error || 'Erro ao avaliar.');
        btn.parentElement.querySelectorAll('.rate-score-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (!mesaRatingsCache.data.existing_map) mesaRatingsCache.data.existing_map = {};
        mesaRatingsCache.data.existing_map[`${target_type}:${target_id}`] = { score };
        const fb = panel.querySelector('#mesaRateFeedback');
        if (fb) {
          fb.textContent = out.total_points_awarded > 0
            ? `Avaliação salva! +${out.total_points_awarded} pts no seu Índice de Atividade.`
            : `Avaliação ${score}/5 salva!`;
        }
      } catch (err) {
        notice(err.message);
      }
    };
  });

  list.appendChild(panel);
}

// Ações do Usuário
async function checkIn() {
  try {
    $('btnStandbyCheckIn').disabled = true;
    $('btnStandbyCheckIn').textContent = 'Confirmando check-in...';

    const res = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reservation_id: state.reservation?.id })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao realizar check-in.');

    notice(data.message, false);
    state.pendingCheckinToken = null;
    loadTableStatus();
  } catch (err) {
    notice(err.message);
  } finally {
    $('btnStandbyCheckIn').disabled = false;
    $('btnStandbyCheckIn').textContent = '✓ Fazer Check-in nesta Mesa';
  }
}

async function requestGuestCheckin() {
  const guestName = ($('guestCheckinName')?.value || '').trim();
  if (!guestName) {
    notice('Informe o seu nome para solicitar o check-in como convidado.');
    return;
  }
  const btn = $('btnRequestGuestCheckin');
  try {
    if (btn) { btn.disabled = true; btn.textContent = 'Enviando...'; }
    const res = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/guest-checkin-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guest_name: guestName })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao solicitar check-in.');

    if (data.auto_checked_in) {
      notice(data.message, false);
      state.pendingCheckinToken = null;
      await loadTableStatus();
      return;
    }

    state.pendingCheckinToken = data.request.approval_token;
    const box = $('guestCheckinPendingBox');
    const txt = $('guestCheckinStatusText');
    const waBtn = $('btnGuestShareWhatsapp');
    if (box) {
      box.hidden = false;
      box.style.setProperty('display', 'block', 'important');
    }
    if (txt) {
      txt.textContent = data.notification?.sent
        ? `Mensagem enviada via WhatsApp oficial ao titular! Aguardando resposta Sim/Não (ou encaminhe pelo seu WhatsApp abaixo).`
        : `Solicitação enviada para a Recepção! Você também pode encaminhar o pedido de aprovação direto pelo seu WhatsApp abaixo:`;
    }
    if (waBtn && data.whatsapp_share_url) {
      waBtn.href = data.whatsapp_share_url;
      waBtn.hidden = false;
    }
  } catch (err) {
    notice(err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Solicitar Check-in'; }
  }
}

async function pollPendingGuestCheckin() {
  if (!state.pendingCheckinToken) return;
  try {
    const res = await fetch(`/api/public/checkin-requests/${encodeURIComponent(state.pendingCheckinToken)}`);
    const data = await res.json();
    if (!res.ok || !data.request) return;
    if (data.request.status === 'approved') {
      state.pendingCheckinToken = null;
      notice('Check-in autorizado pelo titular! Seja bem-vindo(a).', false);
      await loadTableStatus();
    } else if (data.request.status === 'denied') {
      state.pendingCheckinToken = null;
      const txt = $('guestCheckinStatusText');
      if (txt) txt.textContent = 'Solicitação recusada. Um garçom foi acionado para atender a mesa.';
      const waBtn = $('btnGuestShareWhatsapp');
      if (waBtn) waBtn.hidden = true;
    } else if (data.request.status === 'expired') {
      state.pendingCheckinToken = null;
      const txt = $('guestCheckinStatusText');
      if (txt) txt.textContent = 'Solicitação expirada. Peça novamente ou fale com a Recepção.';
    }
  } catch (_) {}
}

async function sendOrder() {
  if (!state.cart.length) return;

  const itemsPayload = state.cart.map(c => ({
    product_id: c.product.id,
    quantity: c.quantity,
    unit_price: c.unit_price != null ? c.unit_price : c.product.price,
    notes: c.notes || '',
    options_summary: c.options_summary || ''
  }));

  try {
    $('btnSendOrderToKitchen').disabled = true;
    $('btnSendOrderToKitchen').textContent = 'Enviando...';

    const res = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: itemsPayload, origin: 'tablet' })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao enviar pedido.');

    notice(data.message, false);
    state.cart = [];
    updateTabletCartView();
    loadTableStatus();
  } catch (err) {
    notice(err.message);
  } finally {
    $('btnSendOrderToKitchen').disabled = false;
    $('btnSendOrderToKitchen').textContent = 'Enviar Pedido para a Cozinha →';
  }
}

async function callWaiter() {
  const btn = $('btnCallWaiter');
  if (btn && btn.disabled) return;

  try {
    const res = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'call_waiter' })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao solicitar garçom.');

    notice(data.message, false);

    // Inicia bloqueio com contagem regressiva de 2 minutos (120 segundos)
    startWaiterCooldown(120);
  } catch (e) {
    notice(e.message);
  }
}

function startWaiterCooldown(seconds) {
  state.waiterCooldownUntil = Date.now() + (seconds * 1000);
  if (state.token) {
    localStorage.setItem(`waiter_cooldown_${state.token}`, state.waiterCooldownUntil);
  }
  updateWaiterCooldownButton();
}

function updateWaiterCooldownButton() {
  const buttons = [$('btnCallWaiter'), $('btnCleaningCallWaiter')].filter(Boolean);
  if (!buttons.length) return;

  const now = Date.now();
  const remainingMs = (state.waiterCooldownUntil || 0) - now;

  if (remainingMs > 0) {
    const remainingSec = Math.ceil(remainingMs / 1000);
    const m = Math.floor(remainingSec / 60);
    const s = remainingSec % 60;
    const timeStr = `${m}:${s < 10 ? '0' : ''}${s}`;
    for (const btn of buttons) {
      btn.disabled = true;
      btn.textContent = `🔔 Garçom Chamado (${timeStr})`;
      btn.style.opacity = '0.7';
      btn.style.cursor = 'not-allowed';
    }

    if (!state.cooldownInterval) {
      state.cooldownInterval = setInterval(updateWaiterCooldownButton, 1000);
    }
  } else {
    for (const btn of buttons) {
      btn.disabled = false;
      btn.textContent = '🔔 Chamar Garçom';
      btn.style.opacity = '1';
      btn.style.cursor = 'pointer';
    }
    if (state.cooldownInterval) {
      clearInterval(state.cooldownInterval);
      state.cooldownInterval = null;
    }
    if (state.token) {
      localStorage.removeItem(`waiter_cooldown_${state.token}`);
    }
  }
}

async function requestBill() {
  try {
    await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'request_bill' })
    });
  } catch (e) {}
  location.href = `/checkout.html?token=${encodeURIComponent(state.token)}&origin=tablet`;
}

// Modal de Troca de Mesa (Acionado exclusivamente por botão)
function openSwitchModal() {
  const modal = $('switchModal');
  const sel = $('selModalFreeTables');
  const btnConfirm = $('btnConfirmSwitch');
  sel.innerHTML = '<option value="">Selecione uma mesa verde livre...</option>';

  if (!state.freeTables.length) {
    sel.innerHTML = '<option value="" disabled selected>Nenhuma outra mesa livre no momento</option>';
    btnConfirm.disabled = true;
  } else {
    btnConfirm.disabled = false;
    state.freeTables.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = `${t.table_code} (${t.area_name}) — Até ${t.capacity_max} lugares`;
      sel.appendChild(opt);
    });
  }

  modal.hidden = false;
}

function closeSwitchModal() {
  $('switchModal').hidden = true;
}

async function executeSwitch() {
  const targetId = $('selModalFreeTables').value;
  if (!targetId) { notice('Selecione uma mesa livre para transferir.'); return; }

  try {
    const res = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_table_id: targetId })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro na troca de mesa.');

    state.cart = [];
    updateTabletCartView(true);
    closeSwitchModal();
    await loadTableStatus();
    notice(`Troca concluída! Sua comanda foi transferida para ${data.new_table_code}. Dirija-se ao tablet da nova mesa.`, false);
  } catch (e) {
    notice(e.message);
  }
}

async function startQrScanner() {
  const box = $('qrScannerBox');
  const video = $('qrScannerVideo');
  const hint = $('qrScannerHint');
  if (!box || !video) return;

  if (!navigator.mediaDevices?.getUserMedia) {
    notice('Seu navegador não permite acesso à câmera aqui. Use a câmera nativa do aparelho ou digite o código manual.', true);
    return;
  }

  try {
    stopQrScanner();
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    state.qrScanStream = stream;
    video.srcObject = stream;
    await video.play();
    box.hidden = false;

    if (!('BarcodeDetector' in window)) {
      if (hint) hint.textContent = 'Leitura automática indisponível neste navegador. Use a câmera nativa ou digite o código abaixo.';
      return;
    }

    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    if (hint) hint.textContent = 'Aponte a câmera para o QR Code da mesa...';

    const scanFrame = async () => {
      if (!state.qrScanStream) return;
      try {
        const codes = await detector.detect(video);
        if (codes && codes.length && codes[0].rawValue) {
          const rawValue = codes[0].rawValue;
          stopQrScanner();
          await pairTableWithCode(rawValue);
          return;
        }
      } catch {}
      state.qrScanRaf = requestAnimationFrame(scanFrame);
    };
    state.qrScanRaf = requestAnimationFrame(scanFrame);
  } catch {
    notice('Não foi possível acessar a câmera. Verifique as permissões ou digite o código manual.', true);
  }
}

function stopQrScanner() {
  if (state.qrScanRaf) {
    cancelAnimationFrame(state.qrScanRaf);
    state.qrScanRaf = null;
  }
  if (state.qrScanStream) {
    state.qrScanStream.getTracks().forEach(t => t.stop());
    state.qrScanStream = null;
  }
  const video = $('qrScannerVideo');
  if (video) video.srcObject = null;
  const box = $('qrScannerBox');
  if (box) box.hidden = true;
}

function switchLogoutMode(mode) {
  state.logoutMode = mode === 'creds' ? 'creds' : 'pin';
  const isPin = state.logoutMode === 'pin';
  $('logoutPinTab')?.classList.toggle('active', isPin);
  $('logoutCredsTab')?.classList.toggle('active', !isPin);
  if ($('logoutPinPanel')) $('logoutPinPanel').hidden = !isPin;
  if ($('logoutCredsPanel')) $('logoutCredsPanel').hidden = isPin;
  if ($('logoutErrorMsg')) $('logoutErrorMsg').hidden = true;
}

function openLogoutModal() {
  const modal = $('logoutModal');
  if (!modal) return;
  if ($('logoutPinInput')) $('logoutPinInput').value = '';
  if ($('logoutEmailInput')) $('logoutEmailInput').value = '';
  if ($('logoutPasswordInput')) $('logoutPasswordInput').value = '';
  if ($('logoutErrorMsg')) $('logoutErrorMsg').hidden = true;
  switchLogoutMode('pin');
  modal.hidden = false;
  requestAnimationFrame(() => $('logoutPinInput')?.focus());
}

function closeLogoutModal() {
  const modal = $('logoutModal');
  if (modal) modal.hidden = true;
}

async function submitLogout(e) {
  e.preventDefault();
  const errEl = $('logoutErrorMsg');
  const btn = $('btnConfirmLogout');
  if (errEl) errEl.hidden = true;

  const payload = state.logoutMode === 'pin'
    ? { pin: ($('logoutPinInput')?.value || '').trim() }
    : {
        email: ($('logoutEmailInput')?.value || '').trim(),
        password: $('logoutPasswordInput')?.value || ''
      };

  try {
    if (btn) btn.disabled = true;
    const { res, data } = await deviceApi('/api/public/table-device/logout', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(data.error || 'Não foi possível desvincular o equipamento.');
    setStoredDeviceToken('');
    closeLogoutModal();
    enterUnpairedMode('Equipamento desvinculado com sucesso. Leia o QR Code de uma mesa para vincular novamente.', false);
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function init() {
  // Ações dos Botões
  $('btnStandbyCheckIn').onclick = checkIn;
  if ($('btnRequestGuestCheckin')) $('btnRequestGuestCheckin').onclick = requestGuestCheckin;
  $('btnSendOrderToKitchen').onclick = sendOrder;
  $('btnCallWaiter').onclick = callWaiter;
  if ($('btnCleaningCallWaiter')) $('btnCleaningCallWaiter').onclick = callWaiter;
  $('btnRequestBill').onclick = requestBill;
  if ($('btnPartialPayment')) $('btnPartialPayment').onclick = openPartialPaymentModal;
  if ($('btnTransferOwnership')) $('btnTransferOwnership').onclick = openTransferOwnershipModal;

  async function openPartialPaymentModal() {
    if (!state.token) return;
    try {
      const r = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/partial-payments`);
      const d = await r.json();
      if (!r.ok) { notice(d.error || 'Erro ao carregar saldo da mesa.'); return; }
      if (!d.has_active_session) { notice('A mesa não possui sessão ativa no momento.'); return; }

      const mode = prompt('Como deseja pagar sua parte?\n1 = Valor livre\n2 = Fração do saldo restante\n3 = Selecionar item consumido', '1');
      if (!mode) return;
      const payload = { method: 'pix_qr', tip_amount: 0 };
      if (mode === '2') {
        const den = Number(prompt('Dividir o saldo restante por quantas pessoas?', '2') || '2');
        payload.mode = 'fraction';
        payload.fraction_numerator = 1;
        payload.fraction_denominator = den;
      } else if (mode === '3' && Array.isArray(d.items) && d.items.length) {
        const listTxt = d.items.map((it, idx) => `${idx + 1}. ${it.quantity}x ${it.product_name} (${it.total_price})`).join('\n');
        const idx = Number(prompt(`Escolha o número do item:\n${listTxt}`, '1') || '1') - 1;
        const frac = Number(prompt('Fração deste item (ex.: 1 = inteiro, 0.5 = metade):', '1') || '1');
        const picked = d.items[idx];
        if (!picked) { notice('Item inválido.'); return; }
        payload.mode = 'items';
        payload.items = [{ item_id: picked.id, quantity: picked.quantity, share_fraction: frac }];
      } else {
        const val = Number(prompt(`Saldo restante: ${d.remaining_balance} ${d.currency_code}\nInforme o valor que deseja adiantar:`, String(Math.round(d.remaining_balance / 2) || d.remaining_balance)) || '0');
        payload.mode = 'custom_amount';
        payload.amount = val;
      }
      const tipRaw = prompt('Gorjeta opcional sobre sua parte (0 para nenhuma):', '0');
      payload.tip_amount = Math.max(0, Number(tipRaw || 0));
      const methodChoice = prompt('Forma de pagamento:\n1 = PIX / Cartão online (confirma na hora)\n2 = Cartão na maquininha (garçom confirma)', '1');
      payload.method = methodChoice === '2' ? 'card_machine' : 'pix_qr';

      const pRes = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/partial-payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload)
      });
      const out = await pRes.json();
      if (!pRes.ok) { notice(out.error || 'Não foi possível registrar o pagamento parcial.'); return; }
      if (out.requires_waiter_confirmation) {
        notice('Solicitação enviada! Aguarde o garçom trazer a maquininha e confirmar o recebimento.', false);
      } else if (out.balance_cleared) {
        if (confirm('Saldo atual 100% quitado! Deseja encerrar e liberar a mesa agora? (Clique Cancelar para manter a mesa aberta para novos pedidos.)')) {
          location.href = `/checkout.html?table=${encodeURIComponent(state.token)}`;
        } else {
          notice('Saldo atual quitado! A mesa permanece aberta para novos pedidos.', false);
        }
      } else {
        notice(`Pagamento parcial confirmado! Saldo restante da mesa: ${out.balance_after} ${d.currency_code}.`, false);
      }
      loadTableStatus();
    } catch (err) {
      notice(err.message);
    }
  }

  async function openTransferOwnershipModal() {
    const resId = state.reservation?.id;
    if (!resId) { notice('Apenas mesas com reserva vinculada podem ser transferidas.'); return; }
    const groupAssumesAll = confirm('O grupo assumirá 100% do saldo restante? (Se já pagou sua parte via pagamento parcial, pode clicar Cancelar.)');
    const applyDep = confirm('Se houver sinal de 30% pago, deseja ABATER na sua parte agora? (Clique Cancelar para manter 100% do sinal abatendo a conta final do grupo.)');
    try {
      const r = await fetch(`/api/public/reservations/${encodeURIComponent(resId)}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          deposit_handling: applyDep ? 'apply_to_departing_owner' : 'keep_on_table',
          group_assumes_all: groupAssumesAll
        })
      });
      const out = await r.json();
      if (!r.ok) { notice(out.error || 'Não foi possível gerar o link de transferência.'); return; }
      const fullUrl = `${location.origin}${out.share_path}`;
      try { await navigator.clipboard?.writeText?.(fullUrl); } catch {}
      prompt('Envie este link para o novo titular assumir a mesa:', fullUrl);
    } catch (err) {
      notice(err.message);
    }
  }

  // Abas do Cardápio (Pratos vs Drinks)
  const tabFood = $('tabFood');
  const tabDrinks = $('tabDrinks');
  if (tabFood) tabFood.onclick = () => switchMenuTab('food');
  if (tabDrinks) tabDrinks.onclick = () => switchMenuTab('drinks');

  // Busca e expandir/recolher todas as categorias
  const tabletMenuSearch = $('tabletMenuSearch');
  const tabletMenuSearchClear = $('tabletMenuSearchClear');
  if (tabletMenuSearch) {
    tabletMenuSearch.addEventListener('input', e => {
      state.menuSearchQuery = e.target.value;
      if (tabletMenuSearchClear) tabletMenuSearchClear.hidden = !state.menuSearchQuery;
      renderTabletMenu();
    });
  }
  if (tabletMenuSearchClear) {
    tabletMenuSearchClear.addEventListener('click', () => {
      state.menuSearchQuery = '';
      if (tabletMenuSearch) {
        tabletMenuSearch.value = '';
        tabletMenuSearch.focus();
      }
      tabletMenuSearchClear.hidden = true;
      renderTabletMenu();
    });
  }
  const btnToggleAllCategories = $('btnToggleAllCategories');
  if (btnToggleAllCategories) {
    btnToggleAllCategories.addEventListener('click', () => {
      const isDrinksTab = state.activeMenuTab === 'drinks';
      const tabCategories = (state.menu || [])
        .map(cat => ({
          ...cat,
          products: (cat.products || []).filter(prod => isDrinksTab ? isProductBeverage(prod, cat) : !isProductBeverage(prod, cat))
        }))
        .filter(cat => cat.products.length > 0);
      const visibleCategories = state.selectedCategoryId === 'all'
        ? tabCategories
        : tabCategories.filter(cat => cat.id === state.selectedCategoryId);
      const allExpanded = visibleCategories.length > 0 && visibleCategories.every(cat => state.expandedCategoryIds.has(cat.id));
      state.hasUserToggledCategories = true;
      if (allExpanded) {
        state.expandedCategoryIds = new Set();
      } else {
        state.expandedCategoryIds = new Set(visibleCategories.map(cat => cat.id));
      }
      renderTabletMenu();
    });
  }

  // Modal de Inclusões / Adicionais
  if ($('btnCloseIncModal')) $('btnCloseIncModal').onclick = closeInclusionModal;
  if ($('btnCancelInclusion')) $('btnCancelInclusion').onclick = closeInclusionModal;
  if ($('btnConfirmInclusion')) $('btnConfirmInclusion').onclick = confirmInclusion;
  if ($('inclusionModal')) $('inclusionModal').onclick = e => { if (e.target === $('inclusionModal')) closeInclusionModal(); };

  // Botões para abrir e fechar o modal de troca de mesa
  if ($('btnHeaderSwitchTable')) $('btnHeaderSwitchTable').onclick = openSwitchModal;
  $('btnOpenSwitchModal').onclick = openSwitchModal;
  $('btnCloseSwitchModal').onclick = closeSwitchModal;
  $('btnCancelSwitch').onclick = closeSwitchModal;
  $('btnConfirmSwitch').onclick = executeSwitch;
  $('switchModal').onclick = e => { if (e.target === $('switchModal')) closeSwitchModal(); };

  // Controles Modo Kiosk: Pareamento, Câmera, Cancelar solicitação e Logout
  $('btnStartQrScan')?.addEventListener('click', startQrScanner);
  $('btnStopQrScan')?.addEventListener('click', stopQrScanner);
  $('manualPairForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const code = $('manualPairCodeInput')?.value || '';
    await pairTableWithCode(code);
  });
  $('btnCancelPendingPair')?.addEventListener('click', () => {
    enterUnpairedMode('Solicitação cancelada.', false);
  });

  $('btnTabletLogout')?.addEventListener('click', openLogoutModal);
  $('btnCloseLogoutModal')?.addEventListener('click', closeLogoutModal);
  $('btnCancelLogout')?.addEventListener('click', closeLogoutModal);
  $('logoutModal')?.addEventListener('click', e => { if (e.target === $('logoutModal')) closeLogoutModal(); });
  $('logoutPinTab')?.addEventListener('click', () => switchLogoutMode('pin'));
  $('logoutCredsTab')?.addEventListener('click', () => switchLogoutMode('creds'));
  $('logoutForm')?.addEventListener('submit', submitLogout);

  $('btnCloseDishCustomizeModal')?.addEventListener('click', closeDishCustomizeModal);
  $('btnCancelDishCustomize')?.addEventListener('click', closeDishCustomizeModal);
  $('btnConfirmDishCustomize')?.addEventListener('click', confirmDishCustomize);
  $('dishCustomizeModal')?.addEventListener('click', e => { if (e.target === $('dishCustomizeModal')) closeDishCustomizeModal(); });

  // Garante que os modais estejam ocultos ao inicializar
  $('switchModal').hidden = true;
  if ($('logoutModal')) $('logoutModal').hidden = true;
  if ($('dishCustomizeModal')) $('dishCustomizeModal').hidden = true;

  // Fluxo de inicialização Kiosk: ?pair= / ?token= ou sessão persistente do equipamento
  const initialPairInput = state.pairCodeParam || state.tokenParam;
  if (initialPairInput) {
    try { history.replaceState({}, '', '/mesa.html'); } catch {}
    await pairTableWithCode(initialPairInput);
    return;
  }

  try {
    const { res, data } = await deviceApi('/api/public/table-device/me');
    if (res.ok && data.paired) {
      await enterPairedMode(data);
    } else {
      if (data.revoked) setStoredDeviceToken('');
      const msg = data.revoked
        ? 'Este equipamento foi desvinculado ou substituído. Leia o QR Code da mesa para vincular novamente.'
        : '';
      enterUnpairedMode(msg, Boolean(data.revoked));
    }
  } catch {
    enterUnpairedMode('Não foi possível verificar o vínculo deste equipamento.', true);
  }
}

init();


