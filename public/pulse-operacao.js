import {
  renderOverviewSupplement,
  renderFinancialTab,
  renderTablesTab,
  renderWaitersTab,
  renderReservationsTab,
  renderDigitalTab,
  renderMenuTab
} from './bi-modules.js';
import { escapeHtml } from './bi-charts.js';

const $ = id => document.getElementById(id);

let currentRestaurantId = null;
let currentPeriod = 'today';
let refreshTimer = null;

// Estado do Booking BI
let biActiveTab = 'overview';
let biUser = null;
let biPermissions = null;
let biTableLayer = 'financial';
let biTableSort = 'code';
let biWaiterSort = 'revenue';
let biMenuSort = 'revenue';
let biMenuDir = 'desc';

function notice(message, isError = false) {
  const box = $('notice');
  if (!box) return;
  box.replaceChildren();
  if (message) {
    const elNotice = document.createElement('div');
    elNotice.className = `notice ${isError ? 'error' : ''}`;
    elNotice.textContent = message;
    box.append(elNotice);
    setTimeout(() => { elNotice.remove(); }, 4500);
  }
}

function getBiFilterParams() {
  const p = new URLSearchParams();
  if (currentRestaurantId) p.set('restaurant_id', currentRestaurantId);
  const period = $('biFilterPeriod')?.value || '30d';
  p.set('period', period);
  if (period === 'custom') {
    if ($('biFilterStart')?.value) p.set('start_date', $('biFilterStart').value);
    if ($('biFilterEnd')?.value) p.set('end_date', $('biFilterEnd').value);
  }
  const map = [
    ['compare', 'biFilterCompare'],
    ['weekday', 'biFilterWeekday'],
    ['area_id', 'biFilterArea'],
    ['table_id', 'biFilterTable'],
    ['waiter_id', 'biFilterWaiter'],
    ['category_id', 'biFilterCategory'],
    ['product_id', 'biFilterProduct'],
    ['channel', 'biFilterChannel'],
    ['payment_method', 'biFilterPayment']
  ];
  for (const [key, id] of map) {
    const val = $(id)?.value;
    if (val) p.set(key, val);
  }
  return p;
}

async function checkBiAuth() {
  try {
    const q = currentRestaurantId ? `?restaurant_id=${encodeURIComponent(currentRestaurantId)}` : '';
    const res = await fetch(`/api/analytics/auth/me${q}`);
    if (!res.ok) {
      biUser = null;
      biPermissions = null;
      updateAuthUi();
      return false;
    }
    const data = await res.json();
    biUser = data.user;
    biPermissions = data.permissions;
    updateAuthUi();
    return true;
  } catch {
    return false;
  }
}

function updateAuthUi() {
  const btn = $('biAuthBtn');
  if (!btn) return;
  if (biUser?.is_temp_open) {
    btn.textContent = 'Acesso aberto · Entrar';
  } else if (biUser) {
    btn.textContent = `${biUser.name} (${biPermissions?.role || biUser.role_global}) · Sair`;
  } else {
    btn.textContent = 'Entrar no BI';
  }
}

async function loadRestaurants() {
  try {
    const res = await fetch('/api/restaurants');
    const restaurants = await res.json();
    const select = $('restaurantSelect');
    select.replaceChildren();

    for (const r of restaurants) {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = `${r.name} (${r.city || 'Assunção'})`;
      select.append(opt);
    }

    const urlParams = new URLSearchParams(window.location.search);
    const paramId = urlParams.get('restaurant_id');
    if (paramId && restaurants.some(r => r.id === paramId)) {
      currentRestaurantId = paramId;
      select.value = paramId;
    } else if (restaurants.length > 0) {
      currentRestaurantId = restaurants[0].id;
      select.value = currentRestaurantId;
    }

    function updateTopLinks() {
      const kdsLnk = document.querySelector('a[href*="kds.html"]');
      if (kdsLnk && currentRestaurantId) kdsLnk.href = `/kds.html?restaurant_id=${encodeURIComponent(currentRestaurantId)}`;
      const recLnk = document.querySelector('a[href*="recepcao.html"]');
      if (recLnk && currentRestaurantId) recLnk.href = `/recepcao.html?restaurant_id=${encodeURIComponent(currentRestaurantId)}`;
    }

    select.addEventListener('change', async () => {
      currentRestaurantId = select.value;
      updateTopLinks();
      loadOperationalData();
      loadSettings();
      await checkBiAuth();
      loadBiActiveTab();
    });

    if (currentRestaurantId) {
      updateTopLinks();
      loadOperationalData();
      loadSettings();
      await checkBiAuth();
      loadBiActiveTab();
    }
  } catch (err) {
    console.error('Erro ao listar restaurantes:', err);
    notice('Erro ao conectar com a base de restaurantes.', true);
  }
}

async function loadOperationalData() {
  if (!currentRestaurantId) return;

  try {
    const res = await fetch(`/api/restaurants/${currentRestaurantId}/pulse/operational?period=${currentPeriod}`);
    if (!res.ok) throw new Error('Não foi possível carregar os dados operacionais.');
    const data = await res.json();

    renderDashboard(data);
  } catch (err) {
    console.error('Erro no dashboard operacional:', err);
    notice(err.message, true);
  }
}

function renderDashboard(data) {
  const rest = data.restaurant;
  const pulse = data.current_pulse;
  const kpis = data.kpis;

  $('restNameHeading').textContent = `Restaurant Pulse — ${rest.name}`;
  $('restSubtitle').textContent = `Movimento gastronômico em tempo real · Salão com ${kpis.total_mesas} mesas operacionais.`;
  $('liveText').textContent = `Ao vivo (${pulse.last_updated})`;

  $('kpiIodAtualVal').textContent = `${kpis.iod_atual}%`;
  $('kpiIodAtualVal').style.color = pulse.color;
  $('kpiIodAtualSub').textContent = `${kpis.mesas_ocupadas} de ${kpis.total_tables || kpis.total_mesas} mesas ocupadas agora${kpis.mesas_em_preparo ? ` · 🧹 ${kpis.mesas_em_preparo} em preparo` : ''}`;
  $('kpiIodAtualBadge').textContent = pulse.label;
  $('kpiIodAtualBadge').style.backgroundColor = pulse.bg_color;
  $('kpiIodAtualBadge').style.color = pulse.color;
  $('kpiIodAtualBadge').style.border = `1px solid ${pulse.border_color}`;
  $('kpiIodAtualBar').style.width = `${Math.max(4, Math.min(100, kpis.iod_atual))}%`;
  $('kpiIodAtualBar').style.backgroundColor = pulse.color;

  const reservedCount = Number(kpis.mesas_reservadas || 0);
  $('kpiIodProjetadoVal').textContent = `${kpis.iod_projetado}%`;
  $('kpiIodProjetadoSub').textContent = reservedCount === 1
    ? '1 mesa reservada/comprometida'
    : `${reservedCount} mesas reservadas/comprometidas`;
  $('kpiIodProjetadoBadge').textContent = kpis.iod_projetado > 80 ? 'Alta demanda' : (kpis.iod_projetado > 50 ? 'Intenso' : 'Normal');
  $('kpiIodProjetadoBar').style.width = `${Math.max(4, Math.min(100, kpis.iod_projetado))}%`;
  $('kpiIodProjetadoBar').style.backgroundColor = kpis.iod_projetado > 80 ? '#7c3aed' : (kpis.iod_projetado > 50 ? '#dc2626' : '#d97706');

  const availCount = Number(kpis.mesas_disponiveis || 0);
  $('kpiMesasLivresVal').textContent = availCount;
  $('kpiMesasLivresSub').textContent = availCount === 1
    ? '1 mesa pronta para novo cliente'
    : `${availCount} mesas prontas para novo cliente`;
  $('kpiScarcityMessage').textContent = `Status: ${pulse.scarcity_message}`;
  $('kpiScarcityMessage').className = `kpi-hint ${pulse.scarcity_level || 'available'}`;

  $('kpiIprScoreVal').textContent = kpis.ipr_score !== null ? `${kpis.ipr_score}/100` : 'Indisponível';
  $('kpiIprBadge').textContent = pulse.ipr_badge || '⭐ Ativo';

  $('statDuration').textContent = kpis.tempo_medio_permanencia_min !== null ? `${kpis.tempo_medio_permanencia_min} min` : 'Indisponível';
  $('statBuffer').textContent = kpis.tempo_real_preparo_mesas_min != null
    ? `${kpis.tempo_preparacao_mesas_min} min (média real: ${kpis.tempo_real_preparo_mesas_min} min)`
    : `${kpis.tempo_preparacao_mesas_min} min`;
  $('statNoShow').textContent = kpis.taxa_no_show_percent !== null ? `${kpis.taxa_no_show_percent}%` : 'Indisponível';
  $('statAccuracy').textContent = kpis.precisao_previsao_percent !== null ? `${kpis.precisao_previsao_percent}%` : 'Indisponível';

  renderHourlyChart(data.hourly_curve || []);

  const peakList = $('peakList');
  peakList.replaceChildren();
  const peaks = data.peak_hours || [];
  if (peaks.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'peak-item';
    empty.textContent = 'Sem picos registrados no período selecionado.';
    peakList.append(empty);
  } else {
    for (const peak of peaks) {
      const item = document.createElement('div');
      item.className = 'peak-item';
      item.innerHTML = `<span>🕒 ${escapeHtml(peak)}</span> <span class="tag">Pico de Demanda</span>`;
      peakList.append(item);
    }
  }
}

function renderHourlyChart(curve) {
  const container = $('hourlyChartContainer');
  container.replaceChildren();
  const maxVal = 100;

  for (const point of curve) {
    const col = document.createElement('div');
    col.className = 'chart-col';
    col.title = `${point.time} — Projeção: ${point.predicted_iod}% | Real: ${point.actual_iod}%`;

    const wrap = document.createElement('div');
    wrap.className = 'chart-bars-wrap';

    const barPred = document.createElement('div');
    barPred.className = 'chart-bar pred';
    barPred.style.height = `${Math.max(4, (point.predicted_iod / maxVal) * 150)}px`;

    const barAct = document.createElement('div');
    barAct.className = 'chart-bar act';
    barAct.style.height = `${Math.max(4, (point.actual_iod / maxVal) * 150)}px`;

    wrap.append(barPred, barAct);

    const label = document.createElement('span');
    label.className = 'chart-hour-label';
    label.textContent = point.time;

    col.append(wrap, label);
    container.append(col);
  }
}

async function loadSettings() {
  if (!currentRestaurantId) return;
  try {
    const res = await fetch(`/api/restaurants/${currentRestaurantId}/pulse/settings`);
    if (!res.ok) return;
    const settings = await res.json();

    $('threshTranquilo').value = settings.threshold_tranquilo || 25;
    $('threshModerado').value = settings.threshold_moderado || 50;
    $('threshIntenso').value = settings.threshold_intenso || 80;
    $('cleaningBuffer').value = settings.cleaning_buffer_min || 15;
    $('defaultDuration').value = settings.default_duration_min || 90;
  } catch (err) {
    console.error('Erro ao carregar configurações de pulse:', err);
  }
}

async function saveSettings() {
  if (!currentRestaurantId) return;
  const body = {
    threshold_tranquilo: Number($('threshTranquilo').value),
    threshold_moderado: Number($('threshModerado').value),
    threshold_intenso: Number($('threshIntenso').value),
    cleaning_buffer_min: Number($('cleaningBuffer').value),
    default_duration_min: Number($('defaultDuration').value),
    enable_pulse: true,
    enable_ipr: true
  };

  try {
    const res = await fetch(`/api/restaurants/${currentRestaurantId}/pulse/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error('Não foi possível salvar as configurações.');
    notice('Configurações do Restaurant Pulse salvas com sucesso!');
    loadOperationalData();
  } catch (err) {
    notice(err.message, true);
  }
}

// --- BOOKING BI CONTROLLER ---
function populateSelect(el, items, valueKey, labelKey, defaultLabel) {
  if (!el) return;
  const prev = el.value;
  el.replaceChildren();
  const def = document.createElement('option');
  def.value = '';
  def.textContent = defaultLabel;
  el.append(def);
  for (const it of (items || [])) {
    const opt = document.createElement('option');
    opt.value = it[valueKey];
    opt.textContent = it[labelKey];
    el.append(opt);
  }
  if (prev) el.value = prev;
}

function applyFeatureFlagsAndPermissions(flags = [], perms = {}) {
  const flagMap = new Map(flags.map(f => [f.module_key, Number(f.enabled) === 1]));
  document.querySelectorAll('.bi-tab').forEach(btn => {
    const tab = btn.dataset.tab;
    if (tab === 'overview') return;
    const modEnabled = flagMap.has(tab) ? flagMap.get(tab) : true;
    const roleAllowed = !perms?.modules || perms.modules.includes(tab);
    btn.disabled = !(modEnabled && roleAllowed);
    btn.title = !modEnabled ? 'Módulo desabilitado para este estabelecimento' : (!roleAllowed ? 'Restrito ao seu perfil' : '');
  });

  const flagsPanel = $('biFeatureFlagsPanel');
  const flagsGrid = $('biFlagsGrid');
  if (flagsPanel && flagsGrid && perms?.canManageFeatureFlags) {
    flagsPanel.hidden = false;
    flagsGrid.innerHTML = flags.map(f => `
      <label class="bi-flag-item">
        <input type="checkbox" data-flag-key="${escapeHtml(f.module_key)}" ${Number(f.enabled) === 1 ? 'checked' : ''}>
        <span>${escapeHtml(f.module_key)} <small>(${escapeHtml(f.plan_code)})</small></span>
      </label>
    `).join('');
    flagsGrid.querySelectorAll('input[data-flag-key]').forEach(chk => {
      chk.addEventListener('change', async () => {
        await fetch(`/api/analytics/feature-flags?restaurant_id=${encodeURIComponent(currentRestaurantId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ module_key: chk.dataset.flagKey, enabled: chk.checked })
        });
        notice(`Módulo ${chk.dataset.flagKey} ${chk.checked ? 'habilitado' : 'desabilitado'}.`);
        loadBiActiveTab();
      });
    });
  } else if (flagsPanel) {
    flagsPanel.hidden = true;
  }
}

const DRILLDOWN_META = {
  menu_products: {
    title: label => (label ? `Histórico de Vendas — ${label}` : 'Detalhamento de Itens do Cardápio'),
    subtitle: label => (label
      ? `Pedidos reais que compõem o faturamento, unidades vendidas, descontos e custos do prato "${label}" no período selecionado.`
      : 'Pedidos individuais que compõem as métricas agregadas do cardápio no período selecionado.')
  },
  financial_sales: {
    title: () => 'Detalhamento de Vendas Financeiras',
    subtitle: () => 'Lançamentos de pedidos que compõem o faturamento bruto, líquido e recebimentos do período.'
  },
  financial_cancellations: {
    title: () => 'Detalhamento de Cancelamentos',
    subtitle: () => 'Pedidos cancelados ou estornados considerados no período selecionado.'
  },
  financial_discounts: {
    title: () => 'Detalhamento de Descontos',
    subtitle: () => 'Pedidos que tiveram desconto aplicado no período selecionado.'
  },
  table_sessions: {
    title: label => (label ? `Sessões de Mesa — ${label}` : 'Detalhamento de Sessões de Mesas'),
    subtitle: () => 'Histórico de ocupação, tempos operacionais e metas por sessão de mesa no período.'
  },
  waiter_sales: {
    title: label => (label ? `Vendas Atribuídas — ${label}` : 'Detalhamento de Vendas por Garçom'),
    subtitle: () => 'Registros de faturamento atribuído sem duplicação entre garçons no período.'
  },
  reservations: {
    title: () => 'Lista de Reservas do Período',
    subtitle: () => 'Reservas registradas com status, check-in e situação de depósito.'
  },
  reservations_noshow: {
    title: () => 'Reservas com No-Show',
    subtitle: () => 'Reservas marcadas como não comparecimento no período selecionado.'
  },
  table_reservations: {
    title: label => (label ? `Reservas da Mesa — ${label}` : 'Reservas por Mesa'),
    subtitle: () => 'Reservas vinculadas a esta mesa no período selecionado.'
  },
  digital_events: {
    title: () => 'Eventos de Engajamento Digital',
    subtitle: () => 'Registro cronológico de visualizações, cliques e interações capturadas no site.'
  }
};

const DRILLDOWN_COL_LABELS = {
  id: 'ID',
  order_id: 'Pedido',
  operational_date: 'Data Op.',
  recognized_at: 'Reconhecido em',
  channel: 'Canal',
  table_code: 'Mesa',
  waiter_name: 'Garçom',
  gross_amount: 'Valor Bruto',
  discount_amount: 'Desconto',
  cancelled_amount: 'Cancelado',
  refunded_amount: 'Estornado',
  net_amount: 'Valor Líquido',
  received_amount: 'Recebido',
  receivable_amount: 'A Receber',
  cmv_amount: 'CMV',
  cmv_source: 'Origem CMV',
  status: 'Status',
  guest_count: 'Pessoas',
  occupied_at: 'Ocupada em',
  first_order_at: '1º Pedido',
  bill_requested_at: 'Pedido Conta',
  paid_at: 'Pago em',
  departed_at: 'Saída',
  target_amount: 'Meta',
  role_type: 'Papel',
  share_ratio: 'Rateio',
  attributed_gross_amount: 'Bruto Atrib.',
  attributed_net_amount: 'Líquido Atrib.',
  customer_name: 'Cliente',
  reservation_date: 'Data',
  reservation_time: 'Horário',
  adults_count: 'Adultos',
  children_count: 'Crianças',
  checked_in_at: 'Check-in',
  deposit_status: 'Status Sinal',
  deposit_amount: 'Valor Sinal',
  event_type: 'Evento',
  session_id: 'Sessão',
  source: 'Origem',
  product_id: 'ID Produto',
  occurred_at: 'Ocorrido em',
  metadata_json: 'Metadados',
  product_name: 'Produto',
  created_at: 'Data do Pedido',
  order_status: 'Status do Pedido',
  quantity: 'Qtd.',
  unit_price: 'Preço Unit.',
  unit_cost_snapshot: 'Custo Unit.',
  cost_source_snapshot: 'Origem Custo'
};

async function openDrilldown(metric, entityId = null, entityLabel = null) {
  const modal = $('biDrillModal');
  const titleEl = $('biDrillTitle');
  const subtitleEl = $('biDrillSubtitle');
  const bodyEl = $('biDrillBody');
  if (!modal || !bodyEl) return;

  const meta = DRILLDOWN_META[metric];
  if (titleEl) {
    titleEl.textContent = meta ? meta.title(entityLabel) : 'Detalhamento de Registros (Drill-Down)';
  }
  if (subtitleEl) {
    subtitleEl.textContent = meta ? meta.subtitle(entityLabel) : '';
  }

  modal.hidden = false;
  bodyEl.innerHTML = '<p>Carregando registros...</p>';

  const p = getBiFilterParams();
  p.set('metric', metric);
  if (entityId) p.set('entity_id', entityId);

  try {
    const res = await fetch(`/api/analytics/drilldown?${p.toString()}`);
    if (!res.ok) {
      bodyEl.innerHTML = '<p class="notice error">Sem permissão ou erro ao carregar detalhamento.</p>';
      return;
    }
    const data = await res.json();
    const rows = data.rows || [];
    if (rows.length === 0) {
      bodyEl.innerHTML = '<p class="bi-empty">Nenhum registro encontrado para os filtros selecionados.</p>';
      return;
    }
    const cols = Object.keys(rows[0]);
    bodyEl.innerHTML = `
      <table class="bi-data-table">
        <thead><tr>${cols.map(c => `<th>${escapeHtml(DRILLDOWN_COL_LABELS[c] || c)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(r => `<tr>${cols.map(c => `<td>${escapeHtml(r[c] ?? '—')}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>`;
  } catch (err) {
    console.error('Erro ao carregar drill-down:', err);
    bodyEl.innerHTML = '<p class="notice error">Falha de conexão ao carregar o detalhamento.</p>';
  }
}

function switchBiTab(tabName) {
  biActiveTab = tabName;
  document.querySelectorAll('.bi-tab').forEach(b => {
    const active = b.dataset.tab === tabName;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  const mapPanels = {
    overview: 'biTabOverview',
    financial: 'biTabFinancial',
    tables: 'biTabTables',
    waiters: 'biTabWaiters',
    reservations: 'biTabReservations',
    digital: 'biTabDigital',
    menu: 'biTabMenu'
  };
  for (const [k, id] of Object.entries(mapPanels)) {
    const el = $(id);
    if (el) {
      el.hidden = k !== tabName;
      el.classList.toggle('active', k === tabName);
    }
  }
  loadBiActiveTab();
}

async function postBiJson(url, payload, successMsg) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, restaurant_id: currentRestaurantId })
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    notice(out.error || 'Falha ao salvar registro.', true);
    return;
  }
  notice(successMsg);
  loadBiActiveTab();
}

async function loadBiActiveTab() {
  if (!currentRestaurantId) return;
  if (!biUser) {
    const execEl = $('biOverviewExec');
    const alertsEl = $('biAlertsCenter');
    if (execEl) {
      execEl.innerHTML = `<div class="bi-panel"><div class="bi-panel-head"><h3>🔐 Booking Business Intelligence</h3><button type="button" class="button secondary small" id="biInlineLoginBtn">Fazer login para acessar os 6 módulos</button></div><p class="help">O acesso aos indicadores financeiros, mesas, garçons, reservas, digital e engenharia de cardápio requer autenticação.</p></div>`;
      $('biInlineLoginBtn')?.addEventListener('click', () => { $('biAuthModal').hidden = false; });
    }
    if (alertsEl) alertsEl.innerHTML = '';
    return;
  }

  const params = getBiFilterParams();
  const endpointMap = {
    overview: '/api/analytics/overview',
    financial: '/api/analytics/financial',
    tables: '/api/analytics/tables',
    waiters: '/api/analytics/waiters',
    reservations: '/api/analytics/reservations',
    digital: '/api/analytics/digital',
    menu: '/api/analytics/menu'
  };
  const endpoint = endpointMap[biActiveTab] || '/api/analytics/overview';

  try {
    const res = await fetch(`${endpoint}?${params.toString()}`);
    if (res.status === 401) {
      biUser = null;
      updateAuthUi();
      return;
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const targetPanel = $(`biTab${biActiveTab.charAt(0).toUpperCase() + biActiveTab.slice(1)}`);
      if (targetPanel && biActiveTab !== 'overview') {
        targetPanel.innerHTML = `<div class="bi-panel"><p class="notice error">${escapeHtml(err.error || 'Acesso restrito ou módulo desabilitado.')}</p></div>`;
      }
      return;
    }

    const data = await res.json();
    if (biActiveTab === 'overview') {
      if (data.filter_options) {
        populateSelect($('biFilterArea'), data.filter_options.areas, 'id', 'name', 'Todos');
        populateSelect($('biFilterTable'), data.filter_options.tables, 'id', 'table_code', 'Todas');
        populateSelect($('biFilterWaiter'), data.filter_options.waiters, 'id', 'name', 'Todos');
        populateSelect($('biFilterCategory'), data.filter_options.categories, 'id', 'name', 'Todas');
        populateSelect($('biFilterProduct'), data.filter_options.products, 'id', 'name', 'Todos');
      }
      if (data.feature_flags) applyFeatureFlagsAndPermissions(data.feature_flags, data.permissions);
      renderOverviewSupplement(data, switchBiTab, openDrilldown);
    } else if (biActiveTab === 'financial') {
      renderFinancialTab($('biTabFinancial'), data, {
        onDrilldown: openDrilldown,
        onSaveGoal: form => postBiJson('/api/analytics/goals', { ...form, kind: 'financial' }, 'Meta financeira salva!'),
        onSaveCost: form => postBiJson('/api/analytics/costs', form, 'Custo/taxa registrado!'),
        onOperatingSession: form => postBiJson('/api/analytics/operating-sessions', form, 'Turno efetivo registrado!')
      });
    } else if (biActiveTab === 'tables') {
      renderTablesTab($('biTabTables'), data, {
        currentLayer: biTableLayer,
        sortBy: biTableSort,
        onLayerChange: layer => { biTableLayer = layer; loadBiActiveTab(); },
        onSortChange: sort => { biTableSort = sort; loadBiActiveTab(); },
        onDrilldown: openDrilldown,
        onSaveTableGoal: form => postBiJson('/api/analytics/goals', { ...form, kind: 'table' }, 'Regra de meta de mesa salva!')
      });
    } else if (biActiveTab === 'waiters') {
      renderWaitersTab($('biTabWaiters'), data, {
        sortBy: biWaiterSort,
        onSortChange: sort => { biWaiterSort = sort; loadBiActiveTab(); },
        onDrilldown: openDrilldown,
        onSaveWaiter: form => postBiJson('/api/analytics/waiters-manage', form, 'Garçom salvo com sucesso!'),
        onSaveCommissionRule: form => postBiJson('/api/analytics/commissions', form, 'Regra de comissão criada!')
      });
    } else if (biActiveTab === 'reservations') {
      renderReservationsTab($('biTabReservations'), data, { onDrilldown: openDrilldown });
    } else if (biActiveTab === 'digital') {
      renderDigitalTab($('biTabDigital'), data, { onDrilldown: openDrilldown });
    } else if (biActiveTab === 'menu') {
      renderMenuTab($('biTabMenu'), data, {
        sortBy: biMenuSort,
        sortDir: biMenuDir,
        onSortChange: (col, dir) => { biMenuSort = col; biMenuDir = dir; loadBiActiveTab(); },
        onDrilldown: openDrilldown
      });
    }
  } catch (err) {
    console.error('Erro ao carregar módulo BI:', err);
  }
}

// --- LISTENERS DE EVENTOS ---
document.querySelectorAll('.period-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.period-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentPeriod = btn.dataset.period;
    loadOperationalData();
  });
});

document.querySelectorAll('.bi-tab').forEach(btn => {
  btn.addEventListener('click', () => switchBiTab(btn.dataset.tab));
});

$('biFilterPeriod')?.addEventListener('change', e => {
  if ($('biCustomDatesWrap')) $('biCustomDatesWrap').hidden = e.target.value !== 'custom';
});

$('biApplyFiltersBtn')?.addEventListener('click', loadBiActiveTab);
$('biResetFiltersBtn')?.addEventListener('click', () => {
  $('biFilterPeriod').value = '30d';
  if ($('biCustomDatesWrap')) $('biCustomDatesWrap').hidden = true;
  ['biFilterWeekday', 'biFilterArea', 'biFilterTable', 'biFilterWaiter', 'biFilterCategory', 'biFilterProduct', 'biFilterChannel', 'biFilterPayment'].forEach(id => {
    if ($(id)) $(id).value = '';
  });
  loadBiActiveTab();
});

document.querySelectorAll('[data-export]').forEach(btn => {
  btn.addEventListener('click', () => {
    if (!biUser) {
      $('biAuthModal').hidden = false;
      return;
    }
    const p = getBiFilterParams();
    p.set('module', biActiveTab);
    p.set('format', btn.dataset.export);
    window.open(`/api/analytics/export?${p.toString()}`, '_blank');
  });
});

$('biAuthBtn')?.addEventListener('click', async () => {
  if (biUser && !biUser.is_temp_open) {
    await fetch('/api/analytics/auth/logout', { method: 'POST' });
    biUser = null;
    biPermissions = null;
    await checkBiAuth();
    loadBiActiveTab();
    return;
  }
  $('biAuthModal').hidden = false;
});

$('biCloseAuthModal')?.addEventListener('click', () => { $('biAuthModal').hidden = true; });
$('biCloseDrillModal')?.addEventListener('click', () => { $('biDrillModal').hidden = true; });

[$('biAuthModal'), $('biDrillModal')].forEach(modal => {
  modal?.addEventListener('click', e => {
    if (e.target === modal) modal.hidden = true;
  });
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  document.querySelectorAll('.bi-modal').forEach(modal => {
    if (!modal.hidden) modal.hidden = true;
  });
});

$('biLoginForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  const res = await fetch('/api/analytics/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: $('biLoginEmail').value,
      password: $('biLoginPassword').value
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    notice(data.error || 'Falha no login.', true);
    return;
  }
  $('biAuthModal').hidden = true;
  await checkBiAuth();
  loadBiActiveTab();
  notice('Sessão iniciada no Booking BI!');
});

$('btnSaveSettings')?.addEventListener('click', saveSettings);

// Auto-refresh a cada 30s
clearInterval(refreshTimer);
refreshTimer = setInterval(() => {
  if (currentRestaurantId) loadOperationalData();
}, 30000);

loadRestaurants();
