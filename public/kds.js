// ==========================================================================
// KDS — KITCHEN DISPLAY SYSTEM PROFISSIONAL (KDS 2.0)
// ==========================================================================

const $ = id => document.getElementById(id);

const state = {
  restaurantId: '',
  restaurantSlug: '',
  restaurants: [],
  stationCode: 'expo',
  stations: [],
  tickets: [],
  filterCourse: 'all',
  filterSla: 'all',
  soundEnabled: localStorage.getItem('kds_sound_enabled') !== 'false',
  seenTicketIds: new Set(),
  isInitialLoad: true,
  pollTimer: null,
  pendingException: null // { taskId, taskName, orderId }
};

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
  const selStation = $('selKdsStation');
  if (!state.restaurantId) return;

  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/stations`);
    const stations = await res.json();
    state.stations = stations || [];

    selStation.innerHTML = '';
    stations.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s.code;
      opt.textContent = s.name + (s.is_expo ? ' ⭐' : '');
      selStation.appendChild(opt);
    });

    const urlParams = new URLSearchParams(location.search);
    const paramStation = urlParams.get('station');
    if (paramStation && stations.some(s => s.code === paramStation)) {
      state.stationCode = paramStation;
    } else {
      const storedStation = localStorage.getItem('kds_station_code');
      if (storedStation && stations.some(s => s.code === storedStation)) {
        state.stationCode = storedStation;
      } else {
        state.stationCode = 'expo';
      }
    }

    selStation.value = state.stationCode;
    updateBadgeMode();

    selStation.onchange = () => {
      state.stationCode = selStation.value;
      localStorage.setItem('kds_station_code', state.stationCode);
      updateBadgeMode();
      updateUrlParams();
      loadTickets();
      loadAllDayCount();
    };
  } catch (err) {
    console.warn('Erro ao carregar estações do KDS:', err);
  }
}

function updateBadgeMode() {
  const badge = $('kdsBadgeMode');
  if (!badge) return;
  const currentStation = state.stations.find(s => s.code === state.stationCode);
  if (state.stationCode === 'expo') {
    badge.textContent = 'PASSE / EXPO';
    badge.style.background = '#0284c7';
  } else {
    badge.textContent = (currentStation ? currentStation.name : 'ESTAÇÃO').toUpperCase();
    badge.style.background = '#dc2626';
  }
}

function updateUrlParams() {
  const url = new URL(location);
  if (state.restaurantId) url.searchParams.set('restaurant_id', state.restaurantId);
  if (state.stationCode) url.searchParams.set('station', state.stationCode);
  history.replaceState(null, '', url);
}

async function loadTickets() {
  if (!state.restaurantId) return;
  try {
    $('kdsSyncStatus').textContent = '🟡 Atualizando...';
    const isExpo = state.stationCode === 'expo' ? '1' : '0';
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/station-tasks?station_code=${encodeURIComponent(state.stationCode)}&is_expo=${isExpo}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao carregar comandas.');

    state.tickets = data.tickets || [];
    $('kdsSyncStatus').textContent = '🟢 Sincronizado';

    // Alerta sonoro quando surgir nova comanda na estação
    let hasNewTicket = false;
    state.tickets.forEach(t => {
      if (!state.seenTicketIds.has(t.id)) {
        hasNewTicket = true;
        state.seenTicketIds.add(t.id);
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
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/all-day?station_code=${encodeURIComponent(state.stationCode)}`);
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

function renderBoard() {
  const container = $('kdsTicketsGrid');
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

  $('kdsStationSummary').textContent = `${filtered.length} ${filtered.length === 1 ? 'comanda ativa' : 'comandas ativas'}`;

  if (!filtered.length) {
    container.innerHTML = `
      <div style="padding: 3rem; color: #64748b; font-style: italic; text-align: center; grid-column: 1 / -1; background: #111827; border-radius: 10px; border: 1px dashed #334155;">
        <div style="font-size:2rem; margin-bottom:0.5rem;">🎉</div>
        <strong>Fila livre nesta estação!</strong>
        <p style="margin: 0.25rem 0 0; font-size: 0.9rem;">Nenhum pedido pendente aguardando preparo no momento.</p>
      </div>
    `;
    return;
  }

  filtered.forEach(ticket => {
    const card = document.createElement('div');
    const isAdvance = (ticket.origin === 'advance');
    const isExpo = state.stationCode === 'expo';
    card.className = `kds-ticket-card sla-${ticket.sla_status} ${isAdvance ? 'is-advance' : ''}`;

    // Alergias informadas
    const allAllergies = (ticket.items || []).filter(i => i.allergies_text).map(i => i.allergies_text);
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
      const courseItems = (ticket.items || []).filter(i => (i.course || 'main') === cKey);
      if (!courseItems.length) return;

      const isCourseHeld = courseItems.some(i => i.course_status === 'held');

      let courseBodyHtml = '';
      if (isCourseHeld) {
        courseBodyHtml = `
          <div class="kds-held-course">
            <span class="kds-held-text">⏸ Aguardando Liberação (Hold)</span>
            <button type="button" class="btn-fire-course" data-order-id="${ticket.id}" data-course="${cKey}">▶ Disparar Etapa (Fire)</button>
          </div>
        `;
      } else {
        const itemRowsHtml = courseItems.map(item => {
          // Acha a tarefa correspondente à estação atual (ou geral se expo)
          const task = (ticket.tasks || []).find(t => t.order_item_id === item.id) || null;
          const isItemReady = (item.status === 'station_ready' || (task && task.status === 'station_ready'));
          const isItemPrep = (item.status === 'preparing' || (task && task.status === 'preparing'));
          const reworkCount = (task && task.rework_count) ? task.rework_count : 0;

          let bumpBtnHtml = '';
          if (task) {
            if (task.status === 'queued') {
              bumpBtnHtml = `<button type="button" class="btn-bump-item btn-start" data-task-id="${task.id}" data-next="preparing">▶ Iniciar</button>`;
            } else if (task.status === 'preparing') {
              if (task.quantity > 1) {
                bumpBtnHtml = `
                  <button type="button" class="btn-partial-bump" data-task-id="${task.id}" data-bump-qty="1" title="Concluir 1 unidade">+1 Pronto</button>
                  <button type="button" class="btn-bump-item btn-ready" data-task-id="${task.id}">✓ Concluir Tudo</button>
                `;
              } else {
                bumpBtnHtml = `<button type="button" class="btn-bump-item btn-ready" data-task-id="${task.id}">✓ Pronto</button>`;
              }
            } else if (task.status === 'station_ready') {
              bumpBtnHtml = `<span style="color:#10b981; font-weight:800; font-size:0.85rem;">✓ Concluído</span>`;
            }
          } else if (isExpo) {
            bumpBtnHtml = `<span style="color:#94a3b8; font-size:0.8rem;">${item.status === 'station_ready' ? '✓ Pronto' : 'Na Estação'}</span>`;
          }

          return `
            <div class="kds-item-card ${isItemReady ? 'is-station-ready' : isItemPrep ? 'is-preparing' : 'is-queued'}">
              <div class="kds-item-info">
                <div class="kds-item-title-row">
                  <span class="kds-item-qty">${item.quantity}x</span>
                  <span class="kds-item-name">${item.product_name}</span>
                  ${reworkCount ? `<span class="kds-rework-tag">RETRABALHO (${reworkCount})</span>` : ''}
                </div>
                ${item.notes ? `<div class="kds-item-notes">📝 ${item.notes}</div>` : ''}
                ${item.options_summary ? `<div class="kds-item-options">➕ ${item.options_summary}</div>` : ''}
              </div>
              <div class="kds-item-actions">
                ${bumpBtnHtml}
                ${task ? `
                  <button type="button" class="btn-item-exception" data-task-id="${task.id}" data-item-name="${item.product_name}" title="Ocorrência: Retrabalho ou Cancelar">⚠️</button>
                ` : ''}
              </div>
            </div>
          `;
        }).join('');

        courseBodyHtml = itemRowsHtml;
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

    // Barra de outras estações (Expo e coordenação)
    const otherStationsPills = (ticket.other_stations || []).map(s => `
      <span class="kds-other-station-pill">⏳ ${s.name}</span>
    `).join('');

    // Ações de rodapé do cartão
    let footerActionsHtml = '';
    if (isExpo) {
      const isOrderFullyReady = (ticket.status === 'ready');
      footerActionsHtml = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
          <span style="font-size:0.8rem; color:#94a3b8;">Outras estações:</span>
          <div class="kds-other-stations-bar">${otherStationsPills || '<span style="color:#10b981; font-weight:700;">Todas estações prontas!</span>'}</div>
        </div>
        <button type="button" class="btn-expo-deliver" data-order-id="${ticket.id}" ${isOrderFullyReady ? '' : 'style="background:#047857;"'}>
          ${isOrderFullyReady ? '✓ Notificar Garçom / Liberar no Passe' : '✓ Forçar Conclusão do Passe'}
        </button>
      `;
    } else {
      footerActionsHtml = `
        <button type="button" class="btn-bump-all" data-order-id="${ticket.id}">
          ✓ Concluir Todos desta Estação
        </button>
      `;
    }

    card.innerHTML = `
      ${allergyBannerHtml}
      <div class="kds-ticket-head">
        <div>
          <div class="kds-ticket-title">
            <span class="kds-table-badge">${ticket.table_code || 'Balcão'}</span>
            ${isAdvance ? '<span class="badge" style="background:#0284c7; font-size:0.7rem;">A CAMINHO</span>' : ''}
          </div>
          <div class="kds-meta-sub">
            ${ticket.customer_name || 'Comanda Salão'} · #${ticket.id.slice(0, 4).toUpperCase()}
            ${ticket.assigned_waiter_name ? ` · 👤 ${ticket.assigned_waiter_name}` : ''}
          </div>
        </div>
        <div class="kds-sla-timer" title="Tempo decorrido / Meta">
          ⏱ ${formatElapsed(ticket.elapsed_seconds)} <small style="font-size:0.75rem; opacity:0.8;">(~${ticket.estimated_prep_time_min}m)</small>
        </div>
      </div>

      <div class="kds-ticket-body">
        ${itemsGroupedHtml}
      </div>

      <div class="kds-ticket-footer">
        ${footerActionsHtml}
      </div>
    `;

    // Event Listeners no Cartão
    // 1. Iniciar ou Concluir Tarefa
    card.querySelectorAll('.btn-bump-item').forEach(btn => {
      btn.onclick = async () => {
        const taskId = btn.dataset.taskId;
        const nextStatus = btn.dataset.next;
        btn.disabled = true;
        btn.textContent = '...';
        await bumpTask(taskId, { next_status: nextStatus });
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

    // 4. Ocorrência (Retrabalho / Cancelamento)
    card.querySelectorAll('.btn-item-exception').forEach(btn => {
      btn.onclick = () => {
        const taskId = btn.dataset.taskId;
        const itemName = btn.dataset.itemName;
        openExceptionModal(taskId, itemName, ticket.id);
      };
    });

    // 5. Concluir Todos da Estação
    const btnBumpAll = card.querySelector('.btn-bump-all');
    if (btnBumpAll) {
      btnBumpAll.onclick = async () => {
        btnBumpAll.disabled = true;
        btnBumpAll.textContent = 'Concluindo estação...';
        const tasksToBump = (ticket.tasks || []).filter(t => t.status !== 'station_ready');
        for (const t of tasksToBump) {
          await bumpTask(t.id, { quantity_bumped: t.quantity });
        }
        loadTickets();
      };
    }

    // 6. Liberar no Passe (Expo)
    const btnExpo = card.querySelector('.btn-expo-deliver');
    if (btnExpo) {
      btnExpo.onclick = async () => {
        btnExpo.disabled = true;
        btnExpo.textContent = 'Liberando...';
        await markOrderDeliveredOrReady(ticket.id);
      };
    }

    container.appendChild(card);
  });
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

async function markOrderDeliveredOrReady(orderId) {
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/orders/${orderId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'ready' })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao liberar pedido.');
    notice('✓ Pedido liberado no passe! Alerta enviado ao garçom no salão.', true);
    loadTickets();
    loadAllDayCount();
  } catch (err) {
    notice(err.message, false);
  }
}

// Modal de Exceção (Retrabalho / Cancelamento)
function openExceptionModal(taskId, itemName, orderId) {
  state.pendingException = { taskId, itemName, orderId };
  $('exceptionItemDesc').textContent = `Item: ${itemName}`;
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
  list.innerHTML = '<div style="padding:1rem; color:#94a3b8;">Carregando totais da estação...</div>';
  try {
    const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/all-day?station_code=${encodeURIComponent(state.stationCode)}`);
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

  // Confirmar Exceção (Retrabalho / Perda)
  $('btnConfirmException').onclick = async () => {
    if (!state.pendingException) return;
    const { taskId } = state.pendingException;
    const reason = $('selExceptionReason').value;
    const wasteOccurred = $('chkWasteOccurred').checked;

    $('btnConfirmException').disabled = true;
    $('btnConfirmException').textContent = 'Registrando...';
    try {
      const res = await fetch(`/api/restaurants/${state.restaurantId}/kds/tasks/${taskId}/rework`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, waste_occurred: wasteOccurred })
      });
      const data = await res.json();
      if (res.ok) {
        notice('✓ Retrabalho registrado sem cobrança adicional! Nova ordem enviada à estação.', true);
        closeExceptionModal();
        loadTickets();
      } else {
        notice(data.error || 'Erro ao registrar ocorrência.', false);
      }
    } catch (e) {
      notice(e.message, false);
    } finally {
      $('btnConfirmException').disabled = false;
      $('btnConfirmException').textContent = 'Confirmar Ocorrência';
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
