// ==========================================================================
// APLICATIVO DO TABLET DE MESA — AUTOATENDIMENTO (ETAPA 2)
// ==========================================================================

const $ = id => document.getElementById(id);

const urlParams = new URLSearchParams(location.search);

const state = {
  restaurantSlug: urlParams.get('restaurant') || '',
  token: urlParams.get('token') || '',
  publishedRestaurants: [],
  restaurantTables: [],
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
  isLoadingStatus: false,
  waiterCooldownUntil: 0,
  cooldownInterval: null,
  lastAttendedCallId: null
};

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
    updateTabletCartView();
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

// Carrega Restaurantes Publicados para a Caixa de Seleção no Cabeçalho
async function loadPublishedRestaurants() {
  const sel = $('selPublishedRestaurants');
  sel.innerHTML = '<option value="">Carregando restaurantes...</option>';

  try {
    const res = await fetch('/api/public/restaurants');
    const data = await res.json();
    state.publishedRestaurants = data.restaurants || [];

    sel.innerHTML = '';
    if (!state.publishedRestaurants.length) {
      sel.innerHTML = '<option value="">Nenhum restaurante publicado</option>';
      return;
    }

    state.publishedRestaurants.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.slug;
      opt.textContent = `${r.name} (${r.neighborhood || r.city || 'Assunção'})`;
      sel.appendChild(opt);
    });

    // Se temos restaurantSlug na URL, seleciona
    if (state.restaurantSlug && state.publishedRestaurants.some(r => r.slug === state.restaurantSlug)) {
      sel.value = state.restaurantSlug;
    } else if (state.table?.restaurant_slug) {
      sel.value = state.table.restaurant_slug;
      state.restaurantSlug = state.table.restaurant_slug;
    } else {
      sel.value = state.publishedRestaurants[0].slug;
      state.restaurantSlug = sel.value;
    }

    sel.onchange = () => {
      const selectedSlug = sel.value;
      if (!selectedSlug) return;
      state.restaurantSlug = selectedSlug;
      state.token = ''; // Limpa token atual para carregar Mesa 01 do novo restaurante
      state.restaurantTables = [];
      resetMenuState(true);
      history.pushState(null, '', `?restaurant=${encodeURIComponent(selectedSlug)}`);
      loadRestaurantAndTable(selectedSlug);
    };
  } catch (e) {
    console.warn('Erro ao carregar restaurantes publicados:', e);
  }
}

// Carrega Mesa 01 ou primeira mesa do restaurante selecionado
async function loadRestaurantAndTable(slug) {
  notice('');
  try {
    const res = await fetch(`/api/public/restaurants/${encodeURIComponent(slug)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao carregar restaurante.');

    state.restaurantSlug = data.slug;
    const tables = data.tables || [];
    state.restaurantTables = tables;
    resetMenuState(false);

    if (!tables.length) {
      // Aviso amigável caso restaurante não tenha mesas cadastradas
      notice(`O restaurante ${data.name} está publicado, mas ainda não possui mesas ativas cadastradas. Configure as mesas no painel administrativo.`, true);
      state.table = null;
      state.token = '';
      updateTableSelector([], '');
      $('tableAreaSub').textContent = `${data.name} — Nenhuma mesa configurada`;
      $('standbyScreen').hidden = false;
      $('activeScreen').hidden = true;
      $('standbyHeadline').textContent = 'Nenhuma Mesa Cadastrada';
      $('standbySubhead').textContent = `O restaurante ${data.name} não possui mesas cadastradas no momento.`;
      $('standbyQrImg').src = '';
      return;
    }

    // Busca preferencialmente "Mesa 01", ou primeira mesa disponível
    const mesa01 = tables.find(t => {
      const code = (t.table_code || '').toLowerCase().replace(/\s+/g, '');
      return code === 'mesa01' || code === 'mesa1' || code === '01' || code === '1';
    }) || tables[0];

    state.token = mesa01.qr_code_token;
    updateTableSelector(tables, state.token);
    await loadTableStatus();
  } catch (err) {
    notice(err.message);
  }
}

// Atualiza o seletor de mesa no cabeçalho
function updateTableSelector(tables, currentToken) {
  const sel = $('selCurrentTable');
  if (!sel) return;
  sel.innerHTML = '';
  if (!tables || !tables.length) {
    sel.innerHTML = '<option value="">Sem Mesas</option>';
    return;
  }
  tables.forEach(t => {
    const opt = document.createElement('option');
    opt.value = t.qr_code_token;
    opt.textContent = `${t.table_code} (${t.area_name || 'Salão'})`;
    sel.appendChild(opt);
  });
  if (currentToken) sel.value = currentToken;

  sel.onchange = () => {
    const newToken = sel.value;
    if (!newToken) return;
    state.token = newToken;
    history.replaceState(null, '', `?token=${encodeURIComponent(newToken)}`);
    loadTableStatus();
  };
}

// Carregar Status da Mesa
async function loadTableStatus() {
  if (!state.token) {
    await loadRestaurantAndTable(state.restaurantSlug || 'casa-assuncao');
    return;
  }
  if (state.isLoadingStatus) return;
  state.isLoadingStatus = true;

  try {
    const res = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/status`);
    const data = await res.json().catch(() => ({}));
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
      const sel = $('selPublishedRestaurants');
      if (sel) {
        const hasOption = Array.from(sel.options).some(opt => opt.value === state.restaurantSlug);
        if (!hasOption) {
          const opt = document.createElement('option');
          opt.value = state.restaurantSlug;
          const statusSuffix = state.table.restaurant_status === 'draft' ? ' (Rascunho)' : '';
          opt.textContent = `${state.table.restaurant_name || state.restaurantSlug}${statusSuffix}`;
          sel.appendChild(opt);
        }
        if (sel.value !== state.restaurantSlug) {
          sel.value = state.restaurantSlug;
        }
      }

      if (Array.isArray(data.restaurant_tables) && data.restaurant_tables.length) {
        state.restaurantTables = data.restaurant_tables;
        updateTableSelector(state.restaurantTables, state.token);
      } else {
        const tableSel = $('selCurrentTable');
        if (tableSel && tableSel.value !== state.token) {
          tableSel.value = state.token;
        }
      }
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
  if (!table) return;

  const tableSel = $('selCurrentTable');
  if (tableSel && tableSel.value !== table.qr_code_token) {
    tableSel.value = table.qr_code_token;
  }

  $('tableAreaSub').textContent = `${table.area_name || 'Salão'} · Capacidade: ${table.capacity_max} lugares · ${table.restaurant_name || ''}`;

  const status = table.current_status; // 'available', 'occupied', 'reserved', 'bill_requested'
  const isCheckedIn = (status === 'occupied' || status === 'bill_requested');

  // Atualiza Pill do Cabeçalho
  const pill = $('liveStatusPill');
  const pillText = $('statusPillText');
  pill.className = 'live-status-pill';

  if (status === 'available') {
    pill.classList.add('status-green');
    pillText.textContent = '🟢 Livre';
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

    if (status === 'reserved') {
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
      standbyScreen.classList.add('status-green');
      $('standbyHeadline').textContent = 'Mesa Livre e Pronta para Receber';
      $('standbySubhead').textContent = 'Acomode-se confortavelmente. Toque no botão abaixo ou escaneie o QR Code para desbloquear o cardápio digital.';
      $('standbyReservationInfo').hidden = true;
      $('standbyReservationInfo').style.setProperty('display', 'none', 'important');
      if ($('guestCheckinSection')) {
        $('guestCheckinSection').hidden = true;
        $('guestCheckinSection').style.setProperty('display', 'none', 'important');
      }
    }

    const qrTarget = `${location.origin}/mesa.html?token=${state.token}`;
    $('standbyQrImg').src = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(qrTarget)}`;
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

function updateTabletCartView() {
  const list = $('tabletCartItems');
  const footer = $('tabletCartFooter');
  list.innerHTML = '';

  if (!state.cart.length) {
    list.innerHTML = '<p class="help" style="margin:0.5rem 0;">Selecione itens ao lado para adicionar ao pedido.</p>';
    footer.hidden = true;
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

    const optHtml = item.options_summary ? `<div style="font-size:0.75rem; color:#38bdf8; margin-top:2px;">🍋 + ${escapeHtml(item.options_summary)}</div>` : '';
    const notesHtml = item.notes ? `<div style="font-size:0.75rem; color:#94a3b8; font-style:italic; margin-top:2px;">Obs: ${escapeHtml(item.notes)}</div>` : '';

    row.innerHTML = `
      <div style="flex:1;">
        <strong>${item.quantity}x ${escapeHtml(item.product.name)}</strong>
        ${optHtml}
        ${notesHtml}
        <div style="font-size:0.78rem; color:#38bdf8; font-weight:600; margin-top:2px;">${formatCurrency(itemTotal, itemCurrency)}</div>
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
  const btn = $('btnCallWaiter');
  if (!btn) return;

  const now = Date.now();
  const remainingMs = (state.waiterCooldownUntil || 0) - now;

  if (remainingMs > 0) {
    btn.disabled = true;
    const remainingSec = Math.ceil(remainingMs / 1000);
    const m = Math.floor(remainingSec / 60);
    const s = remainingSec % 60;
    const timeStr = `${m}:${s < 10 ? '0' : ''}${s}`;
    btn.textContent = `🔔 Garçom Chamado (${timeStr})`;
    btn.style.opacity = '0.7';
    btn.style.cursor = 'not-allowed';

    if (!state.cooldownInterval) {
      state.cooldownInterval = setInterval(updateWaiterCooldownButton, 1000);
    }
  } else {
    btn.disabled = false;
    btn.textContent = '🔔 Chamar Garçom';
    btn.style.opacity = '1';
    btn.style.cursor = 'pointer';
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

    notice(data.message, false);
    state.token = data.new_qr_code_token;
    history.replaceState(null, '', `?token=${encodeURIComponent(state.token)}`);
    closeSwitchModal();
    loadTableStatus();
  } catch (e) {
    notice(e.message);
  }
}

async function init() {
  // Ações dos Botões
  $('btnStandbyCheckIn').onclick = checkIn;
  if ($('btnRequestGuestCheckin')) $('btnRequestGuestCheckin').onclick = requestGuestCheckin;
  $('btnSendOrderToKitchen').onclick = sendOrder;
  $('btnCallWaiter').onclick = callWaiter;
  $('btnRequestBill').onclick = requestBill;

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

  // Garante que o modal esteja 100% oculto ao inicializar
  $('switchModal').hidden = true;

  // Carrega lista de restaurantes publicados no seletor
  await loadPublishedRestaurants();

  // Carrega status da mesa
  await loadTableStatus();

  // Polling a cada 4 segundos
  state.pollTimer = setInterval(() => {
    loadTableStatus();
    pollPendingGuestCheckin();
  }, 4000);
}

init();


