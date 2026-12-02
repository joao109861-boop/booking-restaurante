const $ = id => document.getElementById(id);

let currentRestaurantId = null;
let currentPeriod = 'today';
let refreshTimer = null;

function notice(message, isError = false) {
  const box = $('notice');
  if (!box) return;
  box.replaceChildren();
  if (message) {
    const elNotice = document.createElement('div');
    elNotice.className = `notice ${isError ? 'error' : ''}`;
    elNotice.textContent = message;
    box.append(elNotice);
    setTimeout(() => { elNotice.remove(); }, 4000);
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

    select.addEventListener('change', () => {
      currentRestaurantId = select.value;
      updateTopLinks();
      loadOperationalData();
      loadSettings();
    });

    if (currentRestaurantId) {
      updateTopLinks();
      loadOperationalData();
      loadSettings();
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

  // Header
  $('restNameHeading').textContent = `Restaurant Pulse — ${rest.name}`;
  $('restSubtitle').textContent = `Movimento gastronômico em tempo real · Salão com ${kpis.total_mesas} mesas operacionais.`;
  $('liveText').textContent = `Ao vivo (${pulse.last_updated})`;

  // KPI 1: IOD Atual
  $('kpiIodAtualVal').textContent = `${kpis.iod_atual}%`;
  $('kpiIodAtualVal').style.color = pulse.color;
  $('kpiIodAtualSub').textContent = `${kpis.mesas_ocupadas} de ${kpis.total_mesas} mesas ocupadas agora`;
  $('kpiIodAtualBadge').textContent = pulse.label;
  $('kpiIodAtualBadge').style.backgroundColor = pulse.bg_color;
  $('kpiIodAtualBadge').style.color = pulse.color;
  $('kpiIodAtualBadge').style.border = `1px solid ${pulse.border_color}`;
  $('kpiIodAtualBar').style.width = `${Math.max(4, Math.min(100, kpis.iod_atual))}%`;
  $('kpiIodAtualBar').style.backgroundColor = pulse.color;

  // KPI 2: IOD Projetado
  $('kpiIodProjetadoVal').textContent = `${kpis.iod_projetado}%`;
  $('kpiIodProjetadoSub').textContent = `${kpis.mesas_reservadas} mesas reservadas/comprometidas`;
  $('kpiIodProjetadoBadge').textContent = kpis.iod_projetado > 80 ? 'Alta demanda' : (kpis.iod_projetado > 50 ? 'Intenso' : 'Normal');
  $('kpiIodProjetadoBar').style.width = `${Math.max(4, Math.min(100, kpis.iod_projetado))}%`;
  $('kpiIodProjetadoBar').style.backgroundColor = kpis.iod_projetado > 80 ? '#7c3aed' : (kpis.iod_projetado > 50 ? '#dc2626' : '#d97706');

  // KPI 3: Mesas Livres
  $('kpiMesasLivresVal').textContent = kpis.mesas_disponiveis;
  $('kpiMesasLivresSub').textContent = `${kpis.mesas_disponiveis} mesas prontas para novo cliente`;
  $('kpiScarcityMessage').textContent = `Status: ${pulse.scarcity_message}`;
  $('kpiScarcityMessage').className = `kpi-hint ${pulse.scarcity_level || 'available'}`;

  // KPI 4: IPR
  $('kpiIprScoreVal').textContent = `${kpis.ipr_score}/100`;
  $('kpiIprBadge').textContent = pulse.ipr_badge || '⭐ Ativo';

  // Métricas Secundárias
  $('statDuration').textContent = `${kpis.tempo_medio_permanencia_min} min`;
  $('statBuffer').textContent = `${kpis.tempo_preparacao_mesas_min} min`;
  $('statNoShow').textContent = `${kpis.taxa_no_show_percent}%`;
  $('statAccuracy').textContent = `${kpis.precisao_previsao_percent}%`;

  // Curva Horária
  renderHourlyChart(data.hourly_curve || []);

  // Picos
  const peakList = $('peakList');
  peakList.replaceChildren();
  for (const peak of (data.peak_hours || [])) {
    const item = document.createElement('div');
    item.className = 'peak-item';
    item.innerHTML = `<span>🕒 ${peak}</span> <span class="tag">Pico de Demanda</span>`;
    peakList.append(item);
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

// Períodos (Hoje, Semana, Mês)
document.querySelectorAll('.period-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.period-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentPeriod = btn.dataset.period;
    loadOperationalData();
  });
});

$('btnSaveSettings')?.addEventListener('click', saveSettings);

// Auto-refresh a cada 30s
clearInterval(refreshTimer);
refreshTimer = setInterval(() => {
  if (currentRestaurantId) loadOperationalData();
}, 30000);

loadRestaurants();

