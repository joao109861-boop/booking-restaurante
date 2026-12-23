// ==========================================================================
// KDS — KITCHEN DISPLAY SYSTEM PROFISSIONAL (KDS 2.0)
// ==========================================================================

const $ = id => document.getElementById(id);

const STATUS_BUCKETS = [
  { key: 'incoming', label: 'Entrada', icon: '📥' },
  { key: 'preparing', label: 'Em preparo', icon: '🔥' },
  { key: 'late', label: 'Atrasado', icon: '🔴' },
  { key: 'ready', label: 'Pronto', icon: '✅' }
];

const BAR_NOTICE_OPTIONS = [
  { value: 'chilling', label: '❄️ Resfriando / Gelando' },
  { value: 'restocking', label: '📦 Reposição de estoque / adega' },
  { value: 'suggest_swap', label: '🔄 Sem unidade gelada / sugerir troca' }
];

const KITCHEN_EXCEPTION_OPTIONS = [
  { value: 'Ponto da carne incorreto', label: 'Ponto da carne incorreto' },
  { value: 'Item queimado / passado do tempo', label: 'Item queimado / passado do tempo' },
  { value: 'Modificação / alergia não atendida', label: 'Modificação / alergia não atendida' },
  { value: 'Temperatura inadequada (frio)', label: 'Temperatura inadequada (frio)' },
  { value: 'Desistência do cliente', label: 'Desistência do cliente' },
  { value: 'Item digitado errado pelo garçom', label: 'Item digitado errado pelo garçom' },
  { value: 'Outro motivo operacional', label: 'Outro motivo operacional' }
];

function getBarNoticeIcon(noticeType) {
  if (noticeType === 'chilling') return '❄️';
  if (noticeType === 'restocking') return '📦';
  if (noticeType === 'suggest_swap') return '🔄';
  return '🍹';
}

const DEFAULT_STATIONS_FALLBACK = [
  { id: 'hot_kitchen', code: 'hot_kitchen', name: 'Cozinha Quente', is_expo: 0 },
  { id: 'grill', code: 'grill', name: 'Grelha / Parrilla', is_expo: 0 },
  { id: 'fryer', code: 'fryer', name: 'Fritura', is_expo: 0 },
  { id: 'cold_kitchen', code: 'cold_kitchen', name: 'Cozinha Fria / Saladas', is_expo: 0 },
  { id: 'pizza', code: 'pizza', name: 'Forno / Pizzaria', is_expo: 0 },
  { id: 'bar', code: 'bar', name: 'Bar & Bebidas', is_expo: 0 },
  { id: 'desserts', code: 'desserts', name: 'Sobremesas', is_expo: 0 },
  { id: 'expo', code: 'expo', name: 'Expedição / Passe (Expo)', is_expo: 1 }
];

const state = {
  restaurantId: '',
  restaurantSlug: '',
  restaurants: [],
  stations: [],
  tickets: [],
  filterCourse: 'all',
  filterSla: 'all',
  sortOrder: localStorage.getItem('kds_sort_order') === 'oldest' ? 'oldest' : 'newest',
  hideEmptyStations: false,
  columnStatusFilter: {},
  soundEnabled: localStorage.getItem('kds_sound_enabled') !== 'false',
  seenTicketIds: new Set(),
  newTicketHighlights: new Map(), // ticketId -> expiresAtMs
  isInitialLoad: true,
  pollTimer: null,
  pendingException: null // { taskId, taskName, orderId }
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function startClock() {
  setInterval(() => {
    const now = new Date();
    $('kdsClock').textContent = now.toLocaleTimeString('pt-BR');
  }, 1000);
}

function notice(msg, isSuccess = true) {
  const n = $('notice');
  if (!n) return;
  n.innerHTML = msg ? `<div class="notice ${isSuccess ? 'success' : 'error'}" style="margin-bottom: 1rem; padding: 0.75rem 1rem; border-radius:6px; background:${isSuccess ? '#ecfdf5' : '#fef2f2'}; border:1px solid ${isSuccess ? '#10b981' : '#ef4444'}; color:${isSuccess ? '#065f46' : '#991b1b'}; font-weight:700;">${msg}</div>` : '';
  if (msg) setTimeout(() => { n.innerHTML = ''; }, 4500);
}

function playKdsChime() {
  if (!state.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(523.25, ctx.currentTime); // C5
    osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.12); // E5
    osc.frequency.setValueAtTime(783.99, ctx.currentTime + 0.24); // G5
    gain.gain.setValueAtTime(0.25, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.75);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.75);
  } catch (e) {
    console.warn('Alerta sonoro do KDS bloqueado ou não suportado:', e);
  }
}

function updateNavigationLinks() {
  const lnkRecepcao = $('lnkRecepcao');
  if (lnkRecepcao && state.restaurantId) {
    lnkRecepcao.href = `/recepcao.html?restaurant_id=${encodeURIComponent(state.restaurantId)}`;
  }
  const lnkGarcom = $('lnkGarcom');
  if (lnkGarcom) {
    const slugOrId = state.restaurantSlug || state.restaurantId;
    lnkGarcom.href = `/garcom.html?restaurant=${encodeURIComponent(slugOrId)}`;
  }
}

async function loadRestaurants() {
  const sel = $('selKdsRestaurant');
  try {
    let restaurants = [];
    try {
      const res = await fetch('/api/public/restaurants');
      const data = await res.json();
      restaurants = data.restaurants || (Array.isArray(data) ? data : []);
    } catch (_) {}

    if (!restaurants.length) {
      const resAll = await fetch('/api/restaurants');
      restaurants = await resAll.json();
    }

    state.restaurants = restaurants || [];
    if (!sel) return;
    sel.innerHTML = '';

    if (!restaurants.length) {
      sel.innerHTML = '<option value="">Nenhum restaurante encontrado</option>';
      return;
    }

    restaurants.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.dataset.slug = r.slug || '';
      opt.textContent = `${r.name} (${r.neighborhood || r.city || 'Assunção'})`;
      sel.appendChild(opt);
    });

    const urlParams = new URLSearchParams(location.search);
    const paramId = urlParams.get('restaurant_id');
    const paramSlug = urlParams.get('restaurant') || urlParams.get('slug');
    const storedId = localStorage.getItem('kds_selected_restaurant_id') || localStorage.getItem('booking_selected_restaurant_id');
    const storedSlug = localStorage.getItem('waiter_selected_slug');

    let matched = null;
    if (paramId) matched = restaurants.find(r => r.id === paramId);
    if (!matched && paramSlug) matched = restaurants.find(r => r.slug === paramSlug || r.id === paramSlug);
    if (!matched && storedId) matched = restaurants.find(r => r.id === storedId);
    if (!matched && storedSlug) matched = restaurants.find(r => r.slug === storedSlug);
    if (!matched) matched = restaurants[0];

    state.restaurantId = matched.id;
    state.restaurantSlug = matched.slug || '';
    sel.value = matched.id;
    updateNavigationLinks();

    sel.onchange = async () => {
      const selectedId = sel.value;
      const found = restaurants.find(r => r.id === selectedId);
      if (found) {
        state.restaurantId = found.id;
        state.restaurantSlug = found.slug || '';
        localStorage.setItem('kds_selected_restaurant_id', found.id);
        if (found.slug) localStorage.setItem('waiter_selected_slug', found.slug);
        updateUrlParams();
        updateNavigationLinks();
        await loadStations();
        loadTickets();
        loadAllDayCount();
      }
    };
  } catch (e) {
    console.warn('Erro ao carregar restaurantes:', e);
  }
}

async function loadStations() {
  if (!state.restaurantId) return;

  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/stations`);
    const stations = await res.json();
    state.stations = (Array.isArray(stations) && stations.length) ? stations : [...DEFAULT_STATIONS_FALLBACK];
    updateBadgeMode();
  } catch (err) {
    console.warn('Erro ao carregar estações do KDS:', err);
    state.stations = [...DEFAULT_STATIONS_FALLBACK];
    updateBadgeMode();
  }
}

function updateBadgeMode() {
  const badge = $('kdsBadgeMode');
  if (!badge) return;
  const count = state.stations.length;
  badge.textContent = count > 0 ? `KDS · ${count} ESTAÇÕES` : 'KDS MULTI-ESTAÇÃO';
  badge.style.background = '#0284c7';
}

function updateUrlParams() {
  const url = new URL(location);
  if (state.restaurantId) url.searchParams.set('restaurant_id', state.restaurantId);
  url.searchParams.delete('station');
  history.replaceState(null, '', url);
}

async function loadTickets() {
  if (!state.restaurantId) return;
  try {
    $('kdsSyncStatus').textContent = '🟡 Atualizando...';
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/station-tasks?station_code=expo&is_expo=1`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao carregar comandas.');

    state.tickets = data.tickets || [];
    $('kdsSyncStatus').textContent = '🟢 Sincronizado';

    // Alerta sonoro e destaque temporário quando surgir nova comanda
    const nowMs = Date.now();
    for (const [id, exp] of state.newTicketHighlights) {
      if (exp <= nowMs) state.newTicketHighlights.delete(id);
    }
    let hasNewTicket = false;
    state.tickets.forEach(t => {
      if (!state.seenTicketIds.has(t.id)) {
        hasNewTicket = true;
        state.seenTicketIds.add(t.id);
        if (!state.isInitialLoad) {
          state.newTicketHighlights.set(t.id, nowMs + 12000);
        }
      }
    });
    if (hasNewTicket && !state.isInitialLoad) {
      playKdsChime();
    }
    state.isInitialLoad = false;

    renderBoard();
  } catch (err) {
    console.warn('Erro ao atualizar KDS:', err);
    $('kdsSyncStatus').textContent = '🔴 Falha Conexão';
  }
}

async function loadAllDayCount() {
  if (!state.restaurantId) return;
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/all-day?station_code=expo`);
    const data = await res.json();
    let total = 0;
    if (Array.isArray(data)) {
      total = data.reduce((acc, cur) => acc + (cur.total_pending || 0), 0);
    }
    $('allDayCount').textContent = total;
  } catch (_) {}
}

function formatElapsed(seconds) {
  const min = Math.floor(seconds / 60);
  const sec = seconds % 60;
  return `${min.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
}

function getCourseLabel(course) {
  switch (course) {
    case 'appetizer': return '🥗 Entrada';
    case 'main': return '🍖 Prato Principal';
    case 'dessert': return '🍨 Sobremesa';
    case 'beverage': return '🍸 Bar & Bebidas';
    default: return '🍽 Refeição';
  }
}

function getTicketsForStation(tickets, station) {
  const isExpo = Boolean(station.is_expo) || station.code === 'expo';
  if (isExpo) {
    return tickets.map(ticket => ({
      ticket,
      stationTasks: (ticket.tasks || []).filter(t => t.status !== 'cancelled'),
      stationItems: ticket.items || []
    }));
  }

  const out = [];
  for (const ticket of tickets) {
    const stationTasks = (ticket.tasks || []).filter(t =>
      t.status !== 'cancelled' && (t.station_code === station.code || t.station_id === station.id)
    );
    if (!stationTasks.length) continue;
    const itemIds = new Set(stationTasks.map(t => t.order_item_id));
    const stationItems = (ticket.items || []).filter(i => itemIds.has(i.id));
    out.push({ ticket, stationTasks, stationItems });
  }
  return out;
}

function classifyStationTicket(ticket, station, stationTasks) {
  const isExpo = Boolean(station.is_expo) || station.code === 'expo';
  const allTasksReady = stationTasks.length > 0 && stationTasks.every(t => t.status === 'station_ready');
  const anyPreparingOrDone = stationTasks.some(t =>
    t.status === 'preparing' || t.status === 'station_ready' || Number(t.quantity_completed || 0) > 0
  );

  if (isExpo) {
    if (ticket.status === 'ready' || allTasksReady) return 'ready';
    if (ticket.sla_status === 'critical') return 'late';
    if (ticket.status === 'preparing' || anyPreparingOrDone) return 'preparing';
    return 'incoming';
  }

  if (allTasksReady) return 'ready';
  if (ticket.sla_status === 'critical') return 'late';
  if (anyPreparingOrDone) return 'preparing';
  return 'incoming';
}

function parseTicketCreatedMs(ticket) {
  const raw = String(ticket?.created_at || '').trim();
  if (raw) {
    const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return parsed;
  }
  return -Number(ticket?.elapsed_seconds || 0) * 1000;
}

function compareKdsTickets(a, b, sortOrder = state.sortOrder) {
  const aMs = parseTicketCreatedMs(a);
  const bMs = parseTicketCreatedMs(b);
  if (aMs !== bMs) {
    return sortOrder === 'oldest' ? (aMs - bMs) : (bMs - aMs);
  }
  const aElapsed = Number(a?.elapsed_seconds || 0);
  const bElapsed = Number(b?.elapsed_seconds || 0);
  if (aElapsed !== bElapsed) {
    // Menor tempo decorrido = pedido mais recente
    return sortOrder === 'oldest' ? (bElapsed - aElapsed) : (aElapsed - bElapsed);
  }
  return String(b?.id || '').localeCompare(String(a?.id || ''));
}

function buildTicketCard(ticket, station, stationItems, stationTasks, bucketKey) {
  const card = document.createElement('div');
  const isAdvance = (ticket.origin === 'advance');
  const isExpo = Boolean(station.is_expo) || station.code === 'expo';
  const isNewArrival = bucketKey === 'incoming' && (
    (state.newTicketHighlights.get(ticket.id) || 0) > Date.now() ||
    Number(ticket.elapsed_seconds ?? 999) <= 15
  );
  card.className = `kds-ticket-card sla-${escapeHtml(ticket.sla_status)} ${isAdvance ? 'is-advance' : ''} ${isNewArrival ? 'is-new-arrival' : ''}`;

  // Alergias informadas
  const allAllergies = (stationItems || []).filter(i => i.allergies_text).map(i => escapeHtml(i.allergies_text));
  const allergyBannerHtml = allAllergies.length ? `
    <div class="kds-allergy-banner">
      <span>⚠️ ALERTA DE ALERGIA:</span>
      <span>${allAllergies.join(' · ')}</span>
    </div>
  ` : '';

  // Agrupamento por Cursos
  const courses = ['beverage', 'appetizer', 'main', 'dessert'];
  let itemsGroupedHtml = '';

  courses.forEach(cKey => {
    const courseItems = (stationItems || []).filter(i => i.status !== 'cancelled' && (i.course || 'main') === cKey);
    if (!courseItems.length) return;

    const isCourseHeld = courseItems.some(i => i.course_status === 'held');

    let courseBodyHtml = '';
    if (isCourseHeld) {
      courseBodyHtml = `
        <div class="kds-held-course">
          <span class="kds-held-text">⏸ Aguardando Liberação (Hold)</span>
          <button type="button" class="btn-fire-course" data-order-id="${escapeHtml(ticket.id)}" data-course="${escapeHtml(cKey)}">▶ Disparar Etapa (Fire)</button>
        </div>
      `;
    } else {
      courseBodyHtml = courseItems.map(item => {
        const task = (stationTasks || []).find(t => t.order_item_id === item.id) || null;
        const isItemReady = (item.status === 'station_ready' || (task && task.status === 'station_ready'));
        const isItemPrep = (item.status === 'preparing' || (task && task.status === 'preparing'));
        const reworkCount = (task && task.rework_count) ? task.rework_count : 0;
        const isBeverageItem = station.code === 'bar' || Boolean(item.is_beverage) || (item.course || 'main') === 'beverage';
        const barNotice = task && task.bar_notice ? task.bar_notice : null;
        let barNoticeTagHtml = '';
        if (barNotice) {
          if (barNotice.status === 'customer_waiting') {
            barNoticeTagHtml = `<div class="kds-bar-notice-tag is-confirmed">✓ Cliente aceitou aguardar (${escapeHtml(barNotice.reason_label)})</div>`;
          } else {
            barNoticeTagHtml = `<div class="kds-bar-notice-tag is-pending">${getBarNoticeIcon(barNotice.notice_type)} ${escapeHtml(barNotice.reason_label)} · Aguardando garçom</div>`;
          }
        }

        let bumpBtnHtml = '';
        if (task) {
          if (task.status === 'queued') {
            bumpBtnHtml = `<button type="button" class="btn-bump-item btn-start" data-task-id="${escapeHtml(task.id)}" data-next="preparing">▶ Iniciar</button>`;
          } else if (task.status === 'preparing') {
            if (task.quantity > 1) {
              bumpBtnHtml = `
                <button type="button" class="btn-partial-bump" data-task-id="${escapeHtml(task.id)}" data-bump-qty="1" title="Concluir 1 unidade">+1 Pronto</button>
                <button type="button" class="btn-bump-item btn-ready" data-task-id="${escapeHtml(task.id)}">✓ Tudo</button>
              `;
            } else {
              bumpBtnHtml = `<button type="button" class="btn-bump-item btn-ready" data-task-id="${escapeHtml(task.id)}">✓ Pronto</button>`;
            }
          } else if (task.status === 'station_ready') {
            bumpBtnHtml = `<span style="color:#10b981; font-weight:800; font-size:0.82rem;">✓ Pronto</span>`;
          }
        } else if (isExpo) {
          bumpBtnHtml = `<span style="color:#94a3b8; font-size:0.8rem;">${item.status === 'station_ready' ? '✓ Pronto' : 'Na Estação'}</span>`;
        }

        return `
          <div class="kds-item-card ${isItemReady ? 'is-station-ready' : isItemPrep ? 'is-preparing' : 'is-queued'}">
            <div class="kds-item-info">
              <div class="kds-item-title-row">
                <span class="kds-item-qty">${item.quantity}x</span>
                <span class="kds-item-name">${escapeHtml(item.product_name)}</span>
                ${reworkCount ? `<span class="kds-rework-tag">RETRABALHO (${reworkCount})</span>` : ''}
              </div>
              ${barNoticeTagHtml}
              ${item.notes ? `<div class="kds-item-notes">📝 ${escapeHtml(item.notes)}</div>` : ''}
              ${item.options_summary ? `<div class="kds-item-options">➕ ${escapeHtml(item.options_summary)}</div>` : ''}
            </div>
            <div class="kds-item-actions">
              ${bumpBtnHtml}
              ${task && !isItemReady ? `
                <button type="button" class="btn-item-exception" data-task-id="${escapeHtml(task.id)}" data-item-name="${escapeHtml(item.product_name)}" data-is-bar="${isBeverageItem ? '1' : '0'}" title="${isBeverageItem ? 'Avisar Garçom (Resfriando / Reposição / Troca)' : 'Ocorrência: Retrabalho ou Cancelar'}">⚠️</button>
              ` : ''}
            </div>
          </div>
        `;
      }).join('');
    }

    itemsGroupedHtml += `
      <div class="kds-course-group">
        <div class="kds-course-header">
          <span>${getCourseLabel(cKey)}</span>
          <span>${courseItems.length} ${courseItems.length === 1 ? 'item' : 'itens'}</span>
        </div>
        ${courseBodyHtml}
      </div>
    `;
  });

  // Barra de outras estações (Expo)
  const otherStationsPills = (ticket.other_stations || []).map(s => `
    <span class="kds-other-station-pill">⏳ ${escapeHtml(s.name)}</span>
  `).join('');

  // Ações de rodapé do cartão
  let footerActionsHtml = '';
  if (isExpo) {
    const isOrderFullyReady = (ticket.status === 'ready');
    footerActionsHtml = `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px; gap:6px; flex-wrap:wrap;">
        <span style="font-size:0.78rem; color:#94a3b8;">Outras estações:</span>
        <div class="kds-other-stations-bar">${otherStationsPills || '<span style="color:#10b981; font-weight:700;">Todas estações prontas!</span>'}</div>
      </div>
      <button type="button" class="btn-expo-deliver" data-order-id="${escapeHtml(ticket.id)}" data-next-status="${isOrderFullyReady ? 'delivered' : 'ready'}" ${isOrderFullyReady ? '' : 'style="background:#047857;"'}>
        ${isOrderFullyReady ? '✓ Marcar como Entregue / Finalizar' : '✓ Liberar no Passe (Pronto)'}
      </button>
    `;
  } else {
    const pendingTasks = (stationTasks || []).filter(t => t.status !== 'station_ready');
    if (pendingTasks.length > 0) {
      footerActionsHtml = `
        <button type="button" class="btn-bump-all" data-order-id="${escapeHtml(ticket.id)}">
          ✓ Concluir Todos desta Estação
        </button>
      `;
    } else if (bucketKey === 'ready') {
      footerActionsHtml = `
        <div style="text-align:center; color:#6ee7b7; font-size:0.8rem; font-weight:700;">
          ✅ Estação concluída — aguardando entrega no Passe
        </div>
      `;
    }
  }

  card.innerHTML = `
    ${allergyBannerHtml}
    <div class="kds-ticket-head">
      <div>
        <div class="kds-ticket-title">
          <span class="kds-table-badge">${escapeHtml(ticket.table_code || 'Balcão')}</span>
          ${isNewArrival ? '<span class="kds-new-badge">NOVO</span>' : ''}
          ${isAdvance ? '<span class="badge" style="background:#0284c7; font-size:0.7rem;">A CAMINHO</span>' : ''}
        </div>
        <div class="kds-meta-sub">
          ${escapeHtml(ticket.customer_name || 'Comanda Salão')} · #${escapeHtml(ticket.id.slice(0, 4).toUpperCase())}
          ${ticket.assigned_waiter_name ? ` · 👤 ${escapeHtml(ticket.assigned_waiter_name)}` : ''}
        </div>
      </div>
      <div class="kds-sla-timer" title="Tempo decorrido / Meta">
        ⏱ ${formatElapsed(ticket.elapsed_seconds)} <small style="font-size:0.75rem; opacity:0.8;">(~${ticket.estimated_prep_time_min}m)</small>
      </div>
    </div>

    <div class="kds-ticket-body">
      ${itemsGroupedHtml}
    </div>

    ${footerActionsHtml ? `<div class="kds-ticket-footer">${footerActionsHtml}</div>` : ''}
  `;

  // 1. Iniciar ou Concluir Tarefa
  card.querySelectorAll('.btn-bump-item').forEach(btn => {
    btn.onclick = async () => {
      const taskId = btn.dataset.taskId;
      const nextStatus = btn.dataset.next;
      btn.disabled = true;
      btn.textContent = '...';
      const payload = nextStatus === 'preparing' ? { next_status: 'preparing' } : {};
      await bumpTask(taskId, payload);
    };
  });

  // 2. Conclusão parcial (+1 Pronto)
  card.querySelectorAll('.btn-partial-bump').forEach(btn => {
    btn.onclick = async () => {
      const taskId = btn.dataset.taskId;
      btn.disabled = true;
      await bumpTask(taskId, { quantity_bumped: 1 });
    };
  });

  // 3. Fire Course
  card.querySelectorAll('.btn-fire-course').forEach(btn => {
    btn.onclick = async () => {
      const orderId = btn.dataset.orderId;
      const course = btn.dataset.course;
      btn.disabled = true;
      btn.textContent = 'Disparando...';
      await fireCourse(orderId, course);
    };
  });

  // 4. Ocorrência (Aviso do Bar ou Retrabalho de Cozinha)
  card.querySelectorAll('.btn-item-exception').forEach(btn => {
    btn.onclick = () => {
      const taskId = btn.dataset.taskId;
      const itemName = btn.dataset.itemName;
      const isBar = btn.dataset.isBar === '1';
      openExceptionModal(taskId, itemName, ticket.id, isBar);
    };
  });

  // 5. Concluir Todos da Estação
  const btnBumpAll = card.querySelector('.btn-bump-all');
  if (btnBumpAll) {
    btnBumpAll.onclick = async () => {
      btnBumpAll.disabled = true;
      btnBumpAll.textContent = 'Concluindo estação...';
      const tasksToBump = (stationTasks || []).filter(t => t.status !== 'station_ready');
      for (const t of tasksToBump) {
        await bumpTask(t.id, { quantity_bumped: t.quantity });
      }
      loadTickets();
    };
  }

  // 6. Liberar / Entregar no Passe (Expo)
  const btnExpo = card.querySelector('.btn-expo-deliver');
  if (btnExpo) {
    btnExpo.onclick = async () => {
      const nextStatus = btnExpo.dataset.nextStatus || 'ready';
      btnExpo.disabled = true;
      btnExpo.textContent = nextStatus === 'delivered' ? 'Finalizando...' : 'Liberando...';
      await markOrderDeliveredOrReady(ticket.id, nextStatus);
    };
  }

  return card;
}

function renderBoard() {
  const container = $('kdsTicketsGrid');
  const prevScrollByStation = new Map();
  container.querySelectorAll('.kds-station-col').forEach(colEl => {
    const code = colEl.dataset.stationCode;
    const body = colEl.querySelector('.kds-col-body');
    if (code && body) prevScrollByStation.set(code, body.scrollTop);
  });
  container.innerHTML = '';

  let filtered = [...state.tickets];

  // Filtro por Etapa
  if (state.filterCourse !== 'all') {
    filtered = filtered.filter(ticket => {
      return (ticket.items || []).some(i => i.course === state.filterCourse);
    });
  }

  // Filtro por SLA
  if (state.filterSla === 'critical') {
    filtered = filtered.filter(ticket => ticket.sla_status === 'critical');
  } else if (state.filterSla === 'warning') {
    filtered = filtered.filter(ticket => ticket.sla_status === 'warning' || ticket.sla_status === 'critical');
  } else if (state.filterSla === 'held') {
    filtered = filtered.filter(ticket => (ticket.items || []).some(i => i.course_status === 'held'));
  }

  filtered.sort((a, b) => compareKdsTickets(a, b, state.sortOrder));

  const stationsList = state.stations.length ? state.stations : DEFAULT_STATIONS_FALLBACK;
  let stationsWithQueue = 0;

  stationsList.forEach(station => {
    const entries = getTicketsForStation(filtered, station);
    if (entries.length > 0) stationsWithQueue += 1;
    if (state.hideEmptyStations && entries.length === 0) return;

    const buckets = {
      incoming: [],
      preparing: [],
      late: [],
      ready: []
    };

    entries.forEach(entry => {
      const bucketKey = classifyStationTicket(entry.ticket, station, entry.stationTasks);
      buckets[bucketKey].push({ ...entry, bucketKey });
    });

    const activeStatus = state.columnStatusFilter[station.code] || 'all';
    const isExpoCol = Boolean(station.is_expo) || station.code === 'expo';

    const col = document.createElement('section');
    col.className = `kds-station-col ${isExpoCol ? 'is-expo-col' : ''}`;
    col.dataset.stationCode = station.code;

    const statusTabsHtml = [
      `<button type="button" class="kds-col-status-btn ${activeStatus === 'all' ? 'active' : ''}" data-status-filter="all">Todos (${entries.length})</button>`,
      ...STATUS_BUCKETS.map(b => {
        const cnt = buckets[b.key].length;
        return `<button type="button" class="kds-col-status-btn status-${b.key} ${activeStatus === b.key ? 'active' : ''} ${cnt > 0 ? 'has-items' : ''}" data-status-filter="${b.key}">${b.icon} ${b.label} (${cnt})</button>`;
      })
    ].join('');

    col.innerHTML = `
      <header class="kds-col-header">
        <div class="kds-col-title-wrap">
          <h2 class="kds-col-title" title="${escapeHtml(station.name)}">${escapeHtml(station.name)}</h2>
          ${isExpoCol ? '<span class="kds-col-expo-tag">Expo</span>' : ''}
        </div>
        <span class="kds-col-count">${entries.length}</span>
      </header>
      <div class="kds-col-status-tabs" role="tablist" aria-label="Status de ${escapeHtml(station.name)}">
        ${statusTabsHtml}
      </div>
      <div class="kds-col-body"></div>
    `;

    col.querySelectorAll('[data-status-filter]').forEach(btn => {
      btn.onclick = () => {
        state.columnStatusFilter[station.code] = btn.dataset.statusFilter;
        renderBoard();
      };
    });

    const bodyEl = col.querySelector('.kds-col-body');

    if (activeStatus === 'all') {
      if (entries.length === 0) {
        bodyEl.innerHTML = '<div class="kds-col-empty">🎉 Fila livre nesta estação</div>';
      } else {
        STATUS_BUCKETS.forEach(b => {
          const list = buckets[b.key];
          if (!list.length) return;
          const sec = document.createElement('div');
          sec.className = 'kds-status-section';
          sec.innerHTML = `
            <div class="kds-status-section-head status-${b.key}">
              <span>${b.icon} ${b.label}</span>
              <span>${list.length}</span>
            </div>
          `;
          list.forEach(item => {
            sec.appendChild(buildTicketCard(item.ticket, station, item.stationItems, item.stationTasks, item.bucketKey));
          });
          bodyEl.appendChild(sec);
        });
      }
    } else {
      const selectedBucket = STATUS_BUCKETS.find(b => b.key === activeStatus);
      const list = buckets[activeStatus] || [];
      if (!list.length) {
        bodyEl.innerHTML = `<div class="kds-col-empty">Nenhum pedido em ${escapeHtml(selectedBucket ? selectedBucket.label : activeStatus)}.</div>`;
      } else {
        list.forEach(item => {
          bodyEl.appendChild(buildTicketCard(item.ticket, station, item.stationItems, item.stationTasks, item.bucketKey));
        });
      }
    }

    container.appendChild(col);
    const prevScroll = prevScrollByStation.get(station.code) || 0;
    if (prevScroll > 24) {
      bodyEl.scrollTop = prevScroll;
    }
  });

  $('kdsStationSummary').textContent = `${filtered.length} ${filtered.length === 1 ? 'comanda ativa' : 'comandas ativas'} · ${stationsWithQueue}/${stationsList.length} estações com fila`;

  if (!container.children.length) {
    container.innerHTML = `
      <div style="padding: 3rem; color: #64748b; font-style: italic; text-align: center; width: 100%; background: #111827; border-radius: 10px; border: 1px dashed #334155;">
        <div style="font-size:2rem; margin-bottom:0.5rem;">🎉</div>
        <strong>Todas as estações estão com a fila livre!</strong>
        <p style="margin: 0.25rem 0 0; font-size: 0.9rem;">Desmarque "Ocultar estações vazias" ou aguarde novos pedidos.</p>
      </div>
    `;
  }
}

async function bumpTask(taskId, payload) {
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/tasks/${taskId}/bump`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao atualizar tarefa.');
    loadTickets();
    loadAllDayCount();
  } catch (err) {
    notice(err.message, false);
  }
}

async function fireCourse(orderId, course) {
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/orders/${orderId}/fire-course`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ course })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao disparar etapa.');
    notice(data.message || `Etapa ${course} disparada para a cozinha!`, true);
    loadTickets();
    loadAllDayCount();
  } catch (err) {
    notice(err.message, false);
  }
}

async function markOrderDeliveredOrReady(orderId, nextStatus = 'ready') {
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/orders/${orderId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: nextStatus })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao atualizar pedido.');
    notice(
      nextStatus === 'delivered'
        ? '✓ Pedido entregue e finalizado!'
        : '✓ Pedido liberado no passe! Alerta enviado ao garçom no salão.',
      true
    );
    loadTickets();
    loadAllDayCount();
  } catch (err) {
    notice(err.message, false);
  }
}

// Modal de Ocorrência (Aviso do Bar para bebidas / Retrabalho para cozinha)
function openExceptionModal(taskId, itemName, orderId, isBar = false) {
  state.pendingException = { taskId, itemName, orderId, isBar: Boolean(isBar) };
  $('exceptionItemDesc').textContent = `Item: ${itemName}`;

  const titleEl = $('exceptionModalTitle');
  const sel = $('selExceptionReason');
  const wasteWrap = $('exceptionKitchenWasteWrap');
  const barHint = $('exceptionBarHint');
  const confirmBtn = $('btnConfirmException');

  const options = isBar ? BAR_NOTICE_OPTIONS : KITCHEN_EXCEPTION_OPTIONS;
  if (sel) {
    sel.innerHTML = options.map(opt => `<option value="${escapeHtml(opt.value)}">${escapeHtml(opt.label)}</option>`).join('');
  }
  if (isBar) {
    if (titleEl) titleEl.textContent = '🍹 Avisar Garçom sobre Bebida';
    if (wasteWrap) wasteWrap.style.display = 'none';
    if (barHint) barHint.style.display = 'block';
    if (confirmBtn) {
      confirmBtn.textContent = 'Avisar Garçom';
      confirmBtn.style.background = '#d97706';
      confirmBtn.style.borderColor = '#b45309';
    }
  } else {
    if (titleEl) titleEl.textContent = '⚠️ Tratar Ocorrência de Item';
    if (wasteWrap) wasteWrap.style.display = 'block';
    if (barHint) barHint.style.display = 'none';
    if (confirmBtn) {
      confirmBtn.textContent = 'Confirmar Ocorrência';
      confirmBtn.style.background = '#ef4444';
      confirmBtn.style.borderColor = '#dc2626';
    }
  }

  $('modalException').style.display = 'flex';
}

function closeExceptionModal() {
  state.pendingException = null;
  $('modalException').style.display = 'none';
}

// Modal All-Day View
async function openAllDayModal() {
  $('modalAllDay').style.display = 'flex';
  const list = $('allDayItemsList');
  list.innerHTML = '<div style="padding:1rem; color:#94a3b8;">Carregando totais das estações...</div>';
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/all-day?station_code=expo`);
    const data = await res.json();
    list.innerHTML = '';
    if (!data.length) {
      list.innerHTML = '<div style="padding:1.5rem; text-align:center; color:#64748b; font-style:italic;">Nenhum item pendente para produção nesta estação.</div>';
      return;
    }
    data.forEach(item => {
      const row = document.createElement('div');
      row.className = 'kds-allday-item';
      row.innerHTML = `
        <div>
          <strong style="color:#ffffff; font-size:1.1rem;">${item.task_name}</strong>
          ${item.options_summary ? `<div style="color:#fbbf24; font-size:0.85rem; margin-top:2px;">➕ ${item.options_summary}</div>` : ''}
          <div style="font-size:0.8rem; color:#94a3b8; margin-top:4px;">
            ${item.orders_count} ${item.orders_count === 1 ? 'comanda' : 'comandas'} · (${item.total_preparing} em preparo, ${item.total_queued} na fila)
          </div>
        </div>
        <div class="kds-allday-total-badge">${item.total_pending}x</div>
      `;
      list.appendChild(row);
    });
  } catch (err) {
    list.innerHTML = `<div style="color:#ef4444; padding:1rem;">Erro ao carregar All-Day: ${err.message}</div>`;
  }
}

// Modal Histórico & Recall
async function openHistoryModal() {
  $('modalHistory').style.display = 'flex';
  const list = $('historyOrdersList');
  list.innerHTML = '<div style="padding:1rem; color:#94a3b8;">Carregando histórico recente...</div>';
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/history`);
    const data = await res.json();
    list.innerHTML = '';
    if (!data.length) {
      list.innerHTML = '<div style="padding:1.5rem; text-align:center; color:#64748b; font-style:italic;">Nenhum pedido recente no histórico.</div>';
      return;
    }
    data.forEach(ord => {
      const card = document.createElement('div');
      card.className = 'kds-history-card';
      const itemsText = (ord.items || []).map(i => `${i.quantity}x ${i.product_name}`).join(', ');
      card.innerHTML = `
        <div style="flex:1;">
          <div style="display:flex; align-items:center; gap:8px;">
            <strong style="color:#f8fafc; font-size:1.05rem;">${ord.table_code || 'Balcão'}</strong>
            <span class="badge" style="background:${ord.status==='delivered'?'#0284c7':'#10b981'}; font-size:0.75rem;">${ord.status.toUpperCase()}</span>
            <small style="color:#94a3b8;">#${ord.id.slice(0, 4).toUpperCase()}</small>
          </div>
          <p style="margin:0.25rem 0 0; color:#cbd5e1; font-size:0.88rem;">${itemsText || 'Sem itens'}</p>
          <small style="color:#64748b;">${ord.customer_name || 'Salão'} · Concluído às ${new Date((ord.updated_at || ord.created_at).replace(' ', 'T') + 'Z').toLocaleTimeString('pt-BR')}</small>
        </div>
        <div>
          <button type="button" class="btn-recall" data-order-id="${ord.id}" title="Reabrir pedido tocado acidentalmente">↩ Desfazer / Recall</button>
        </div>
      `;
      card.querySelector('.btn-recall').onclick = async () => {
        const btn = card.querySelector('.btn-recall');
        btn.disabled = true;
        btn.textContent = 'Restaurando...';
        try {
          const recallRes = await fetch(`/api/restaurants/${state.restaurantId}/kds/orders/${ord.id}/recall`, { method: 'POST' });
          const recallData = await recallRes.json();
          if (recallRes.ok) {
            notice('✓ Comanda recuperada com sucesso para a fila!', true);
            $('modalHistory').style.display = 'none';
            loadTickets();
          } else {
            notice(recallData.error || 'Erro ao recuperar comanda.', false);
          }
        } catch (e) {
          notice(e.message, false);
        }
      };
      list.appendChild(card);
    });
  } catch (err) {
    list.innerHTML = `<div style="color:#ef4444; padding:1rem;">Erro ao carregar histórico: ${err.message}</div>`;
  }
}

async function init() {
  startClock();
  await loadRestaurants();
  await loadStations();

  if (state.restaurantId) {
    loadTickets();
    loadAllDayCount();
  }

  // Polling a cada 3 segundos
  state.pollTimer = setInterval(() => {
    loadTickets();
    loadAllDayCount();
  }, 3000);

  // Filtros
  $('selFilterCourse').onchange = (e) => {
    state.filterCourse = e.target.value;
    renderBoard();
  };
  $('selFilterSla').onchange = (e) => {
    state.filterSla = e.target.value;
    renderBoard();
  };
  const selSortOrder = $('selSortOrder');
  if (selSortOrder) {
    selSortOrder.value = state.sortOrder;
    selSortOrder.onchange = (e) => {
      state.sortOrder = e.target.value === 'oldest' ? 'oldest' : 'newest';
      localStorage.setItem('kds_sort_order', state.sortOrder);
      renderBoard();
    };
  }
  $('chkHideEmptyStations').onchange = (e) => {
    state.hideEmptyStations = e.target.checked;
    renderBoard();
  };
  $('btnRefresh').onclick = () => {
    loadTickets();
    loadAllDayCount();
  };

  // Botões de Visualização do Cabeçalho
  $('btnViewBoard').onclick = () => {
    $('modalAllDay').style.display = 'none';
    $('modalHistory').style.display = 'none';
    $('btnViewBoard').classList.add('active');
    $('btnViewAllDay').classList.remove('active');
    $('btnViewHistory').classList.remove('active');
  };
  $('btnViewAllDay').onclick = () => {
    openAllDayModal();
  };
  $('btnViewHistory').onclick = () => {
    openHistoryModal();
  };

  // Fechamento de Modais
  $('btnCloseAllDay').onclick = () => { $('modalAllDay').style.display = 'none'; };
  $('backdropAllDay').onclick = () => { $('modalAllDay').style.display = 'none'; };
  $('btnCloseHistory').onclick = () => { $('modalHistory').style.display = 'none'; };
  $('backdropHistory').onclick = () => { $('modalHistory').style.display = 'none'; };
  $('btnCloseException').onclick = closeExceptionModal;
  $('backdropException').onclick = closeExceptionModal;

  // Confirmar Exceção (Aviso do Bar ou Retrabalho / Perda de Cozinha)
  $('btnConfirmException').onclick = async () => {
    if (!state.pendingException) return;
    const { taskId, isBar } = state.pendingException;
    const selectedValue = $('selExceptionReason').value;
    const btn = $('btnConfirmException');

    btn.disabled = true;
    btn.textContent = isBar ? 'Enviando aviso...' : 'Registrando...';
    try {
      if (isBar) {
        const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/tasks/${taskId}/bar-notice`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ notice_type: selectedValue, responsible_name: 'Bar' })
        });
        const data = await res.json();
        if (res.ok) {
          notice('✓ Garçom avisado! A bebida segue no Bar aguardando retorno da mesa.', true);
          closeExceptionModal();
          loadTickets();
        } else {
          notice(data.error || 'Erro ao avisar garçom.', false);
        }
      } else {
        const wasteOccurred = $('chkWasteOccurred').checked;
        const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/tasks/${taskId}/rework`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: selectedValue, waste_occurred: wasteOccurred })
        });
        const data = await res.json();
        if (res.ok) {
          notice('✓ Retrabalho registrado sem cobrança adicional! Nova ordem enviada à estação.', true);
          closeExceptionModal();
          loadTickets();
        } else {
          notice(data.error || 'Erro ao registrar ocorrência.', false);
        }
      }
    } catch (e) {
      notice(e.message, false);
    } finally {
      btn.disabled = false;
      btn.textContent = isBar ? 'Avisar Garçom' : 'Confirmar Ocorrência';
    }
  };

  // Som Toggle
  $('btnToggleSound').onclick = () => {
    state.soundEnabled = !state.soundEnabled;
    localStorage.setItem('kds_sound_enabled', state.soundEnabled ? 'true' : 'false');
    $('btnToggleSound').textContent = state.soundEnabled ? '🔔 Som: ON' : '🔕 Som: OFF';
    $('btnToggleSound').style.color = state.soundEnabled ? '#10b981' : '#94a3b8';
    if (state.soundEnabled) playKdsChime();
  };
  if (state.soundEnabled) {
    $('btnToggleSound').textContent = '🔔 Som: ON';
    $('btnToggleSound').style.color = '#10b981';
  } else {
    $('btnToggleSound').textContent = '🔕 Som: OFF';
    $('btnToggleSound').style.color = '#94a3b8';
  }
}

init();
