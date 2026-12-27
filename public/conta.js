import { RestaurantLocationMap } from '/components/restaurant-location-map.js';
import { clearSessionOriginOverride, isValidCoords, parseCoord } from '/components/user-location-resolver.js';

const $ = id => document.getElementById(id);

const DIETARY_OPTIONS = [
  'Vegetariano', 'Vegano', 'Sem Glúten', 'Sem Lactose',
  'Frutos do Mar', 'Churrasco & Carnes', 'Alta Gastronomia', 'Familiar / Kids'
];
const PRICE_OPTIONS = [
  { value: '1', label: '$ Econômico' },
  { value: '2', label: '$$ Moderado' },
  { value: '3', label: '$$$ Especial' },
  { value: '4', label: '$$$$ Sofisticado' }
];

let state = {
  account: null,
  cuisines: [],
  preferences: [],
  locations: [],
  travelSuggestions: [],
  metrics: null
};

let accountMap = null;
let accountMapInitPromise = null;
let mapTarget = 'home'; // 'home' | 'travel'
let reverseTimer = null;
let reverseAbortController = null;

function showNotice(msg, isError = false) {
  const box = $('accountNotice');
  if (!msg) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="notice ${isError ? 'error' : ''}">${escapeHtml(msg)}</div>`;
  setTimeout(() => { if (box.firstChild) box.innerHTML = ''; }, 4500);
}

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
  return data;
}

// ---------------------------------------------------------------- Tabs
function activateTab(tabKey) {
  document.querySelectorAll('.acc-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tabKey));
  document.querySelectorAll('.acc-pane').forEach(p => p.classList.toggle('active', p.dataset.pane === tabKey));
  if (tabKey === 'viagem') {
    ensureAccountMap().then(() => {
      setTimeout(() => accountMap?.invalidateSize(), 120);
    });
  }
}

document.querySelectorAll('.acc-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    activateTab(btn.dataset.tab);
    history.replaceState(null, '', `#${btn.dataset.tab}`);
  });
});

if (location.hash) {
  const h = location.hash.slice(1);
  if (['perfil', 'viagem', 'reservas', 'avisos'].includes(h)) activateTab(h);
}

// ---------------------------------------------------------------- Mapa Home & Viagem
function updateMapTargetUi() {
  const label = $('mapTargetLabel');
  if (label) {
    label.textContent = mapTarget === 'travel'
      ? '✈️ Marcando ponto do destino de viagem'
      : '🏠 Marcando ponto da Home';
  }
  document.querySelectorAll('.map-target-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mapTarget === mapTarget);
  });
}

function updateCoordStatus(lat, lng) {
  const statusEl = $('mapCoordStatus');
  if (!statusEl) return;
  if (isValidCoords(lat, lng)) {
    statusEl.textContent = `📍 Coordenadas selecionadas (${mapTarget === 'travel' ? 'Viagem' : 'Home'}): ${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
  } else {
    statusEl.textContent = 'Clique no mapa, arraste o pino ou busque uma cidade para gravar as coordenadas.';
  }
}

function applyCoordsToTarget(lat, lng, target = mapTarget) {
  if (!isValidCoords(lat, lng)) return;
  const latStr = String(Number(lat).toFixed(6));
  const lngStr = String(Number(lng).toFixed(6));
  if (target === 'travel') {
    if ($('travelLat')) $('travelLat').value = latStr;
    if ($('travelLng')) $('travelLng').value = lngStr;
  } else {
    if ($('homeLat')) $('homeLat').value = latStr;
    if ($('homeLng')) $('homeLng').value = lngStr;
  }
  updateCoordStatus(lat, lng);
}

async function reverseFillTarget(lat, lng, target = mapTarget) {
  if (reverseTimer) clearTimeout(reverseTimer);
  reverseTimer = setTimeout(async () => {
    if (reverseAbortController) reverseAbortController.abort();
    reverseAbortController = new AbortController();
    try {
      const res = await fetch('/api/geolocation/reverse', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat, lng, lang: 'pt' }),
        signal: reverseAbortController.signal
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.status !== 'resolved' || !data.address) return;
      const cityVal = data.address.city || data.address.administrative_area || '';
      const ccVal = data.address.country_code || '';
      if (target === 'travel') {
        if (cityVal && $('travelCity')) $('travelCity').value = cityVal;
        if (ccVal && $('travelCountry')) $('travelCountry').value = ccVal;
      } else {
        if (cityVal && $('homeCity')) $('homeCity').value = cityVal;
        if (ccVal && $('homeCountry')) $('homeCountry').value = ccVal;
      }
    } catch {
      // Ignora abort ou falha de geocodificação reversa sem travar edição manual
    }
  }, 400);
}

async function ensureAccountMap() {
  const host = $('customerLocationMap');
  if (!host) return null;
  if (accountMap?.map) return accountMap;
  if (accountMapInitPromise) return accountMapInitPromise;

  accountMapInitPromise = (async () => {
    const mapComp = new RestaurantLocationMap(host, {
      mode: 'EDIT',
      scrollWheelZoom: false,
      onCoordinatesChange: ({ lat, lng }) => {
        applyCoordsToTarget(lat, lng, mapTarget);
        reverseFillTarget(lat, lng, mapTarget);
      }
    });

    const homeLat = parseCoord($('homeLat')?.value);
    const homeLng = parseCoord($('homeLng')?.value);
    const hasHomeCoords = isValidCoords(homeLat, homeLng);

    const ok = await mapComp.init({
      lat: hasHomeCoords ? homeLat : null,
      lng: hasHomeCoords ? homeLng : null,
      zoom: hasHomeCoords ? 14 : 11,
      countryCode: ($('homeCountry')?.value || 'BR').trim().toUpperCase() || 'BR'
    });

    if (ok) {
      accountMap = mapComp;
      updateMapTargetUi();
      if (hasHomeCoords) updateCoordStatus(homeLat, homeLng);
    }
    return accountMap;
  })();

  return accountMapInitPromise;
}

function setMapTarget(nextTarget) {
  mapTarget = nextTarget === 'travel' ? 'travel' : 'home';
  updateMapTargetUi();
  const lat = parseCoord($(mapTarget === 'travel' ? 'travelLat' : 'homeLat')?.value);
  const lng = parseCoord($(mapTarget === 'travel' ? 'travelLng' : 'homeLng')?.value);
  if (isValidCoords(lat, lng)) {
    updateCoordStatus(lat, lng);
    ensureAccountMap().then(m => m?.setMarker(lat, lng, { center: true, zoom: 13, emitChange: false }));
  } else {
    updateCoordStatus(null, null);
  }
}

document.querySelectorAll('.map-target-btn').forEach(btn => {
  btn.addEventListener('click', () => setMapTarget(btn.dataset.mapTarget));
});

// ---------------------------------------------------------------- Renderers
function renderIdentity(meData) {
  const acc = meData.account;
  state.account = acc;
  state.metrics = meData.metrics;

  $('accHeroName').textContent = `Olá, ${acc.first_name || acc.name}!`;
  const badges = [];
  if (acc.is_master) badges.push('<span class="id-pill id-pill-master">👑 Master</span>');
  badges.push(`<span class="id-pill">user_id: ${escapeHtml(acc.user_id.slice(0, 8))}…</span>`);
  if (acc.customer_id) badges.push(`<span class="id-pill">customer_id: ${escapeHtml(acc.customer_id.slice(0, 8))}…</span>`);
  if (acc.supplier_id) badges.push(`<span class="id-pill">supplier_id: ${escapeHtml(acc.supplier_id.slice(0, 8))}…</span>`);
  if (acc.courier_id) badges.push(`<span class="id-pill">courier_id: ${escapeHtml(acc.courier_id.slice(0, 8))}…</span>`);
  if (acc.restaurant_ids?.length) badges.push(`<span class="id-pill">restaurantes: ${acc.restaurant_ids.length}</span>`);
  $('accIdBadges').innerHTML = badges.join('');

  if ($('btnMasterCentralTelas')) {
    $('btnMasterCentralTelas').hidden = !acc.is_master;
  }
  if ($('btnMasterUsersPanel')) {
    $('btnMasterUsersPanel').hidden = !acc.is_master;
  }

  $('profFirst').value = acc.first_name || '';
  $('profLast').value = acc.last_name || '';
  $('profEmail').value = acc.email || '';
  $('profPhone').value = acc.profiles?.customer?.phone_e164 || acc.phone || '';
  $('profWaOpt').checked = Boolean(acc.profiles?.customer?.whatsapp_opt_in);
  $('profMktOpt').checked = Boolean(acc.profiles?.customer?.marketing_opt_in);

  renderFaceRecognition(meData.face_recognition || { enabled: false });
  renderPasskeys(meData.passkeys || []);
  renderMetrics(meData.metrics || {});
  if (meData.activity_summary) renderActivitySummary(meData.activity_summary);
}

function renderActivitySummary(summary, ledger = null) {
  if (!summary) return;
  const badge = $('activityLevelBadge');
  if (badge) {
    badge.className = `activity-level-badge activity-level-${summary.level_key || 'bronze'}`;
    badge.textContent = `Nível ${summary.level_label || 'Bronze'}`;
  }
  if ($('actIndex90')) $('actIndex90').textContent = String(summary.activity_index_90d ?? 0);
  if ($('actValidBalance')) $('actValidBalance').textContent = String(summary.valid_points_balance ?? 0);
  if ($('actLifetime')) $('actLifetime').textContent = String(summary.lifetime_points ?? 0);
  if ($('actProgressFill')) $('actProgressFill').style.width = `${Math.max(0, Math.min(100, Number(summary.progress_pct || 0)))}%`;
  if ($('actProgressHint')) {
    $('actProgressHint').textContent = summary.next_level_label
      ? `Faltam ${summary.points_to_next} pts nos últimos 90 dias para alcançar ${summary.next_level_label} (${summary.next_level_points} pts).`
      : 'Você atingiu o nível máximo Diamante!';
  }
  if (Array.isArray(ledger) && $('activityLedgerList')) {
    const el = $('activityLedgerList');
    if (!ledger.length) {
      el.innerHTML = '<p class="empty-hint">Nenhuma movimentação ainda.</p>';
    } else {
      el.innerHTML = ledger.map(item => {
        const pts = Number(item.points || 0);
        const cls = pts >= 0 ? 'pos' : 'neg';
        const sign = pts >= 0 ? '+' : '';
        const dt = String(item.created_at || '').slice(0, 10);
        const exp = item.expires_at ? ` · val. ${String(item.expires_at).slice(0, 10)}` : '';
        return `
          <div class="activity-ledger-item">
            <div><strong>${escapeHtml(item.label)}</strong><br><small style="color:#746f67">${escapeHtml(dt)}${escapeHtml(exp)}</small></div>
            <span class="activity-ledger-pts ${cls}">${sign}${pts} pts</span>
          </div>
        `;
      }).join('');
    }
  }
}

function renderPendingRatings(visits) {
  const el = $('pendingRatingsList');
  if (!el) return;
  if (!Array.isArray(visits) || !visits.length) {
    el.innerHTML = '<p class="empty-hint">Nenhuma visita disponível para avaliação ainda.</p>';
    return;
  }
  el.innerHTML = visits.map(v => {
    const ex = v.existing_map || {};
    const mkBtns = (type, tid, cur) => [0, 1, 2, 3, 4, 5].map(sc =>
      `<button type="button" class="rate-score-btn ${cur === sc ? 'active' : ''}" data-score="${sc}" data-res-id="${escapeHtml(v.reservation_id)}" data-rtype="${type}" data-rtid="${escapeHtml(tid)}">${sc}</button>`
    ).join('');
    const prods = (v.delivered_products || []).map(p => `
      <div class="rate-widget-row">
        <span class="rate-widget-label">🍽️ ${escapeHtml(p.name)}</span>
        <span class="rate-btn-group">${mkBtns('product', p.product_id, ex[`product:${p.product_id}`]?.score)}</span>
      </div>
    `).join('');
    return `
      <div class="rate-widget-box">
        <div style="font-weight:750;font-size:13.5px;">${escapeHtml(v.restaurant_name)} · ${escapeHtml(v.reservation_date)} ${escapeHtml(v.reservation_time || '')}</div>
        <div class="rate-widget-row">
          <span class="rate-widget-label">🏠 Restaurante</span>
          <span class="rate-btn-group">${mkBtns('restaurant', v.restaurant_id, ex[`restaurant:${v.restaurant_id}`]?.score)}</span>
        </div>
        <div class="rate-widget-row">
          <span class="rate-widget-label">🤝 Atendimento</span>
          <span class="rate-btn-group">${mkBtns('service', v.restaurant_id, ex[`service:${v.restaurant_id}`]?.score)}</span>
        </div>
        ${prods}
      </div>
    `;
  }).join('');

  el.querySelectorAll('.rate-score-btn').forEach(btn => {
    btn.onclick = async () => {
      try {
        const out = await api('/api/customer/ratings', {
          method: 'POST',
          body: JSON.stringify({
            reservation_id: btn.dataset.resId,
            target_type: btn.dataset.rtype,
            target_id: btn.dataset.rtid,
            score: Number(btn.dataset.score)
          })
        });
        btn.parentElement.querySelectorAll('.rate-score-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (out.activity_summary) renderActivitySummary(out.activity_summary);
        showNotice(out.total_points_awarded > 0
          ? `Avaliação salva! +${out.total_points_awarded} pts creditados no seu Índice de Atividade.`
          : `Avaliação ${btn.dataset.score}/5 atualizada.`);
        const act = await api('/api/customer/activity').catch(() => null);
        if (act?.summary) renderActivitySummary(act.summary, act.ledger || []);
      } catch (err) {
        showNotice(err.message || 'Erro ao enviar avaliação.', true);
      }
    };
  });
}

function renderFaceRecognition(face) {
  const statusEl = $('faceRecognitionStatus');
  const activateBtn = $('activateFaceBtn');
  const removeBtn = $('removeFaceBtn');
  if (!statusEl || !activateBtn || !removeBtn) return;

  if (face?.enabled) {
    const createdDate = face.created_at ? String(face.created_at).slice(0, 10) : '';
    const lastUsed = face.last_used_at ? String(face.last_used_at).slice(0, 16).replace('T', ' ') : 'ainda não utilizado';
    statusEl.className = 'face-rec-status active';
    statusEl.innerHTML = `<strong>Ativo</strong> · ${Number(face.samples_count || 3)} leituras${createdDate ? ` · cadastrado em ${escapeHtml(createdDate)}` : ''}<br><small>Último uso: ${escapeHtml(lastUsed)} · ${escapeHtml(face.device_label || 'Câmera do navegador')}</small>`;
    activateBtn.textContent = 'Recadastrar rosto';
    removeBtn.hidden = false;
  } else {
    statusEl.className = 'face-rec-status';
    statusEl.innerHTML = '<strong>Não ativado.</strong> Clique abaixo para autorizar a LGPD biométrica e cadastrar seu rosto pela câmera.';
    activateBtn.textContent = 'Ativar Reconhecimento Facial';
    removeBtn.hidden = true;
  }
}

function renderPasskeys(list) {
  const el = $('passkeyList');
  if (!list.length) {
    el.innerHTML = '<p class="empty-hint">Nenhuma Passkey cadastrada ainda.</p>';
    return;
  }
  el.innerHTML = list.map(pk => `
    <div class="passkey-item">
      <div>
        <strong>${escapeHtml(pk.device_label)}</strong>
        <small>Criada em ${escapeHtml((pk.created_at || '').slice(0, 10))}</small>
      </div>
      <button type="button" class="text-button danger" data-del-pk="${escapeHtml(pk.id)}">Remover</button>
    </div>
  `).join('');
  el.querySelectorAll('[data-del-pk]').forEach(btn => {
    btn.onclick = async () => {
      try {
        await api(`/api/customer/passkeys/${encodeURIComponent(btn.dataset.delPk)}`, { method: 'DELETE' });
        showNotice('Passkey removida.');
        await loadAccountData();
      } catch (err) {
        showNotice(err.message, true);
      }
    };
  });
}

function renderPreferences(prefs) {
  state.preferences = prefs || [];
  const selected = new Set(state.preferences.map(p => `${p.pref_type}:${p.pref_value}`));

  const makeChip = (type, val, label) => {
    const isSel = selected.has(`${type}:${val}`);
    return `<button type="button" class="pref-chip ${isSel ? 'selected' : ''}" data-ptype="${type}" data-pval="${escapeHtml(val)}">${escapeHtml(label)}</button>`;
  };

  $('cuisineChips').innerHTML = state.cuisines.map(c => makeChip('cuisine', c.name, c.name)).join('')
    || '<p class="empty-hint">Nenhuma cozinha carregada.</p>';
  $('dietaryChips').innerHTML = DIETARY_OPTIONS.map(d => makeChip('dietary', d, d)).join('');
  $('priceChips').innerHTML = PRICE_OPTIONS.map(p => makeChip('price_range', p.value, p.label)).join('');

  document.querySelectorAll('.pref-chip').forEach(btn => {
    btn.onclick = () => btn.classList.toggle('selected');
  });
}

function renderLocations(locData) {
  const locations = locData.locations || [];
  state.locations = locations;
  const home = locations.find(l => l.kind === 'home');
  if (home) {
    $('homeCity').value = home.city || '';
    $('homeCountry').value = home.country_code || '';
    if (isValidCoords(home.lat, home.lng)) {
      if ($('homeLat')) $('homeLat').value = String(home.lat);
      if ($('homeLng')) $('homeLng').value = String(home.lng);
      if (mapTarget === 'home') {
        updateCoordStatus(home.lat, home.lng);
        accountMap?.setMarker(home.lat, home.lng, { center: true, zoom: 13, emitChange: false });
      }
    }
  }

  const enabled = Boolean(locData.travel_mode_enabled);
  $('travelModeToggle').checked = enabled;
  $('travelModeState').textContent = enabled ? 'Ativo' : 'Desativado';

  const listEl = $('locationsList');
  if (!locations.length) {
    listEl.innerHTML = '<p class="empty-hint">Nenhuma localidade cadastrada.</p>';
  } else {
    const kindLabels = { home: '🏠 Home', travel: '✈️ Viagem', frequented: '📍 Frequentado' };
    listEl.innerHTML = locations.map(loc => {
      const hasCoords = isValidCoords(loc.lat, loc.lng);
      const coordBadge = hasCoords
        ? `<span class="loc-coord-badge">📍 Ponto salvo (${Number(loc.lat).toFixed(3)}, ${Number(loc.lng).toFixed(3)})</span>`
        : `<span class="loc-coord-badge missing">Sem coordenadas (edite ou localize no mapa)</span>`;
      return `
      <div class="stack-item">
        <div>
          <strong>${kindLabels[loc.kind] || loc.kind}: ${escapeHtml(loc.city)}${loc.country_code ? `, ${escapeHtml(loc.country_code)}` : ''}</strong>
          <small>${loc.starts_on ? `De ${escapeHtml(loc.starts_on)} até ${escapeHtml(loc.ends_on || '—')}` : (loc.kind === 'frequented' ? `${loc.visit_count || 1} visita(s)` : 'Cidade base')}</small>
          ${coordBadge}
        </div>
        <div class="loc-actions">
          ${hasCoords ? `<button type="button" class="text-button" data-focus-loc="${escapeHtml(loc.id)}">Ver no mapa</button>` : ''}
          ${loc.kind !== 'frequented' ? `<button type="button" class="text-button danger" data-del-loc="${escapeHtml(loc.id)}">Excluir</button>` : ''}
        </div>
      </div>
    `;
    }).join('');
    listEl.querySelectorAll('[data-focus-loc]').forEach(btn => {
      btn.onclick = async () => {
        const loc = locations.find(l => l.id === btn.dataset.focusLoc);
        if (!loc || !isValidCoords(loc.lat, loc.lng)) return;
        const m = await ensureAccountMap();
        m?.setMarker(loc.lat, loc.lng, { center: true, zoom: 14, emitChange: false });
        updateCoordStatus(loc.lat, loc.lng);
      };
    });
    listEl.querySelectorAll('[data-del-loc]').forEach(btn => {
      btn.onclick = async () => {
        try {
          await api(`/api/customer/locations/${encodeURIComponent(btn.dataset.delLoc)}`, { method: 'DELETE' });
          clearSessionOriginOverride();
          showNotice('Localidade removida.');
          await loadLocations();
        } catch (err) {
          showNotice(err.message, true);
        }
      };
    });
  }

  const sugEl = $('travelSuggestionsList');
  const sugs = locData.travel_suggestions || [];
  if (!enabled) {
    sugEl.innerHTML = '<p class="empty-hint">Ative o Modo Viagem para receber recomendações de restaurantes nos seus destinos.</p>';
  } else if (!sugs.length) {
    sugEl.innerHTML = '<p class="empty-hint">Ainda não encontramos restaurantes publicados nas cidades cadastradas. Você será avisado assim que surgirem novidades.</p>';
  } else {
    sugEl.innerHTML = sugs.map(s => `
      <div class="stack-item">
        <div>
          <strong>${escapeHtml(s.restaurant.name)}</strong>
          <small>${escapeHtml(s.restaurant.city)} · Destino: ${escapeHtml(s.destination_city)}</small>
        </div>
        <a class="button small secondary" href="/detalhe.html?slug=${encodeURIComponent(s.restaurant.slug)}">Ver</a>
      </div>
    `).join('');
  }
}

function renderMetrics(m) {
  const items = [
    ['Acessos (logins)', m?.logins_count ?? 0],
    ['Reservas realizadas', m?.reservations_count ?? 0],
    ['Check-ins em mesa', m?.checkins_count ?? 0],
    ['Restaurantes visitados', m?.restaurants_visited ?? 0],
    ['Favoritos', m?.favorites_count ?? 0]
  ];
  $('metricsStrip').innerHTML = items.map(([label, val]) => `
    <div class="metric-box"><span>${label}</span><strong>${Number(val)}</strong></div>
  `).join('');
}

function renderReservations(list) {
  const el = $('reservationsList');
  if (!list.length) {
    el.innerHTML = '<p class="empty-hint">Nenhuma reserva encontrada para sua conta ainda.</p>';
    return;
  }
  el.innerHTML = list.map(r => `
    <div class="stack-item">
      <div>
        <strong>${escapeHtml(r.restaurant_name)}${r.dedicated_waiter_requested ? ' · ⭐ Garçom Exclusivo' : ''}</strong>
        <small>${escapeHtml(r.reservation_date)} às ${escapeHtml(r.reservation_time)} · Status: ${escapeHtml(r.status)}</small>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
        ${r.status === 'checked_in' ? `<button type="button" class="button small secondary" data-transfer-res="${escapeHtml(r.id)}">🔁 Transferir</button>` : ''}
        <a class="button small ghost" style="color:#0F2A26;border-color:#0F2A26" href="/reserva.html?slug=${encodeURIComponent(r.restaurant_slug)}&id=${encodeURIComponent(r.id)}">Abrir</a>
      </div>
    </div>
  `).join('');
  el.querySelectorAll('[data-transfer-res]').forEach(btn => {
    btn.onclick = async () => {
      const resId = btn.dataset.transferRes;
      const groupAssumesAll = confirm('Deseja declarar que o grupo assumirá 100% do saldo restante? (Se já pagou sua parte via pagamento parcial, clique OK ou Cancelar para usar só o pago.)');
      const applyDep = confirm('Caso exista sinal de 30% pago, deseja ABATER o sinal na sua parte agora? (Clique Cancelar para deixar 100% do sinal abatendo a conta final do grupo.)');
      try {
        const out = await api(`/api/public/reservations/${encodeURIComponent(resId)}/transfer`, {
          method: 'POST',
          body: JSON.stringify({
            deposit_handling: applyDep ? 'apply_to_departing_owner' : 'keep_on_table',
            group_assumes_all: groupAssumesAll
          })
        });
        const fullUrl = `${location.origin}${out.share_path}`;
        try { await navigator.clipboard?.writeText?.(fullUrl); } catch {}
        prompt('Link de transferência gerado (envie para o novo titular da mesa):', fullUrl);
      } catch (err) {
        showNotice(err.message || 'Não foi possível gerar o link de transferência.', true);
      }
    };
  });
}

function renderInquiries(list) {
  const el = $('inquiriesList');
  if (!el) return;
  if (!list.length) {
    el.innerHTML = '<p class="empty-hint">Nenhuma solicitação especial ou corporativa enviada.</p>';
    return;
  }
  const typeLabels = {
    encaixe: 'Encaixe',
    especial: 'Reserva Especial',
    corporativa: 'Reserva Corporativa',
    mesa_personalizada: 'Mesa Personalizada'
  };
  const statusLabels = {
    pending: 'Aguardando retorno',
    in_progress: 'Em atendimento',
    accepted: 'Confirmada',
    suggested_alternative: 'Alternativa sugerida',
    declined: 'Recusada'
  };
  const statusColors = {
    pending: '#b45309',
    in_progress: '#1d4ed8',
    accepted: '#15803d',
    suggested_alternative: '#7c3aed',
    declined: '#b91c1c'
  };
  el.innerHTML = list.map(i => {
    const locParts = [i.desired_area_name, i.desired_table_codes].filter(Boolean).join(' · ');
    const proto = i.protocol_code || `SOL-${String(i.id).slice(0, 6).toUpperCase()}`;
    const stLabel = statusLabels[i.status] || i.status;
    const stColor = statusColors[i.status] || '#334155';
    return `
      <div class="stack-item" style="align-items:flex-start;">
        <div>
          <strong>${escapeHtml(typeLabels[i.request_type] || 'Solicitação')} · ${escapeHtml(i.restaurant_name)}</strong>
          <small style="display:block;">Protocolo: <strong>${escapeHtml(proto)}</strong> · ${escapeHtml(i.reservation_date)} às ${escapeHtml(i.reservation_time)} · ${escapeHtml(i.party_size)} pessoa(s)</small>
          ${i.company_or_occasion ? `<small style="display:block;">Ocasião/Empresa: ${escapeHtml(i.company_or_occasion)}</small>` : ''}
          ${locParts ? `<small style="display:block;">Preferência: ${escapeHtml(locParts)}</small>` : ''}
          ${i.response_message ? `<small style="display:block;color:#0F2A26;margin-top:4px;">Retorno: ${escapeHtml(i.response_message)}</small>` : ''}
        </div>
        <span style="font-size:0.78rem;font-weight:700;color:${stColor};white-space:nowrap;">${escapeHtml(stLabel)}</span>
      </div>
    `;
  }).join('');
}

function renderFavorites(list) {
  const el = $('favoritesList');
  if (!list.length) {
    el.innerHTML = '<p class="empty-hint">Você ainda não favoritou nenhum restaurante.</p>';
    return;
  }
  el.innerHTML = list.map(f => `
    <div class="stack-item">
      <div>
        <strong>${escapeHtml(f.name)}</strong>
        <small>${escapeHtml([f.neighborhood, f.city].filter(Boolean).join(', '))}</small>
      </div>
      <div style="display:flex;gap:6px">
        <a class="button small secondary" href="/detalhe.html?slug=${encodeURIComponent(f.slug)}">Ver</a>
        <button type="button" class="text-button danger" data-unfav="${escapeHtml(f.id)}">Remover</button>
      </div>
    </div>
  `).join('');
  el.querySelectorAll('[data-unfav]').forEach(btn => {
    btn.onclick = async () => {
      try {
        await api(`/api/customer/favorites/${encodeURIComponent(btn.dataset.unfav)}`, { method: 'DELETE' });
        await loadAccountData();
      } catch (err) {
        showNotice(err.message, true);
      }
    };
  });
}

function renderNotifications(list) {
  const el = $('notificationsList');
  if (!list.length) {
    el.innerHTML = '<p class="empty-hint">Nenhum aviso registrado até o momento.</p>';
    return;
  }
  el.innerHTML = list.map(n => `
    <div class="stack-item ${!n.read_at && n.channel === 'in_app' ? 'unread' : ''}">
      <div>
        <strong>${escapeHtml(n.title)}</strong>
        ${n.body ? `<small>${escapeHtml(n.body)}</small>` : ''}
        <small>${escapeHtml(n.channel.toUpperCase())} · ${escapeHtml(n.status)} · ${escapeHtml((n.created_at || '').slice(0, 16))}</small>
      </div>
      ${!n.read_at && n.channel === 'in_app'
        ? `<button type="button" class="text-button" data-read-notif="${escapeHtml(n.id)}">Lida</button>`
        : ''}
    </div>
  `).join('');
  el.querySelectorAll('[data-read-notif]').forEach(btn => {
    btn.onclick = async () => {
      await api(`/api/customer/notifications/${encodeURIComponent(btn.dataset.readNotif)}/read`, { method: 'POST' });
      await loadNotificationsAndEmails();
    };
  });
}

function renderEmailLogs(list) {
  const el = $('emailLogsList');
  if (!list.length) {
    el.innerHTML = '<p class="empty-hint">Nenhum e-mail registrado ainda.</p>';
    return;
  }
  el.innerHTML = list.map(e => `
    <div class="stack-item">
      <div>
        <strong>${escapeHtml(e.subject)}</strong>
        <small>Para: ${escapeHtml(e.to_email)} · Template: ${escapeHtml(e.template_key)}</small>
        <small>Provedor: ${escapeHtml(e.provider)} · Status: ${escapeHtml(e.status)} · ${escapeHtml((e.created_at || '').slice(0, 16))}</small>
      </div>
    </div>
  `).join('');
}

// ---------------------------------------------------------------- Loaders
async function loadLocations() {
  const data = await api('/api/customer/locations');
  renderLocations(data);
}

async function loadNotificationsAndEmails() {
  const [notifs, emails] = await Promise.all([
    api('/api/customer/notifications'),
    api('/api/customer/email-logs')
  ]);
  renderNotifications(notifs.notifications || []);
  renderEmailLogs(emails.email_logs || []);
}

async function loadAccountData() {
  try {
    const [me, cuisines, prefs, locs, resv, favs, act, pend] = await Promise.all([
      api('/api/customer/me'),
      fetch('/api/cuisines').then(r => r.json()).catch(() => []),
      api('/api/customer/preferences'),
      api('/api/customer/locations'),
      api('/api/customer/reservations'),
      api('/api/customer/favorites'),
      api('/api/customer/activity').catch(() => null),
      api('/api/customer/pending-ratings').catch(() => ({ visits: [] }))
    ]);
    state.cuisines = Array.isArray(cuisines) ? cuisines : [];
    $('guestGateCard').hidden = true;
    $('accountWorkspace').hidden = false;
    renderIdentity(me);
    if (act?.summary) renderActivitySummary(act.summary, act.ledger || []);
    renderPreferences(prefs.preferences || []);
    renderLocations(locs);
    renderReservations(resv.reservations || []);
    renderPendingRatings(pend?.visits || []);
    renderInquiries(resv.inquiries || []);
    renderFavorites(favs.favorites || []);
    await loadNotificationsAndEmails();
  } catch {
    $('guestGateCard').hidden = false;
    $('accountWorkspace').hidden = true;
  }
}

// ---------------------------------------------------------------- Handlers
$('gateLoginBtn').onclick = () => window.CustomerAuth.openModal('login');
$('gateRegisterBtn').onclick = () => window.CustomerAuth.openModal('register');

$('profileForm').onsubmit = async ev => {
  ev.preventDefault();
  try {
    await api('/api/customer/me', {
      method: 'PATCH',
      body: JSON.stringify({
        first_name: $('profFirst').value.trim(),
        last_name: $('profLast').value.trim(),
        phone: $('profPhone').value.trim(),
        whatsapp_opt_in: $('profWaOpt').checked,
        marketing_opt_in: $('profMktOpt').checked
      })
    });
    showNotice('Perfil atualizado com sucesso!');
    await window.CustomerAuth.refresh();
  } catch (err) {
    showNotice(err.message, true);
  }
};

$('changePasswordForm').onsubmit = async ev => {
  ev.preventDefault();
  try {
    await api('/api/customer/auth/password/change', {
      method: 'POST',
      body: JSON.stringify({
        current_password: $('curPass').value,
        new_password: $('newPass').value
      })
    });
    $('changePasswordForm').reset();
    showNotice('Senha alterada com sucesso!');
  } catch (err) {
    showNotice(err.message, true);
  }
};

const activateFaceBtn = $('activateFaceBtn');
if (activateFaceBtn) {
  activateFaceBtn.onclick = () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      showNotice('Câmera indisponível neste navegador (verifique se está em HTTPS).', true);
      return;
    }
    window.CustomerAuth.openFaceEnrollModal({
      onSuccess: async () => {
        showNotice('Reconhecimento Facial ativado com sucesso!');
        await loadAccountData();
      }
    });
  };
}

const removeFaceBtn = $('removeFaceBtn');
if (removeFaceBtn) {
  removeFaceBtn.onclick = async () => {
    try {
      await api('/api/customer/face', { method: 'DELETE' });
      showNotice('Reconhecimento Facial removido da sua conta.');
      await loadAccountData();
    } catch (err) {
      showNotice(err.message || 'Não foi possível remover o reconhecimento facial.', true);
    }
  };
}

$('addPasskeyBtn').onclick = async () => {
  if (!window.PublicKeyCredential) {
    showNotice('Este navegador não suporta Passkeys/WebAuthn.', true);
    return;
  }
  try {
    const opt = await api('/api/customer/passkeys/register/options', { method: 'POST', body: '{}' });
    const credential = await window.CustomerAuth.webauthnCreate(opt.options);
    await api('/api/customer/passkeys/register/verify', {
      method: 'POST',
      body: JSON.stringify({ challenge_id: opt.challenge_id, response: credential, device_label: navigator.platform || 'Este aparelho' })
    });
    showNotice('Passkey / Biometria ativada com sucesso!');
    await loadAccountData();
  } catch (err) {
    showNotice(err.message || 'Não foi possível registrar Passkey.', true);
  }
};

$('savePrefsBtn').onclick = async () => {
  const selected = [];
  document.querySelectorAll('.pref-chip.selected').forEach(btn => {
    selected.push({ pref_type: btn.dataset.ptype, pref_value: btn.dataset.pval });
  });
  try {
    await api('/api/customer/preferences', { method: 'PUT', body: JSON.stringify({ preferences: selected }) });
    showNotice('Preferências salvas!');
  } catch (err) {
    showNotice(err.message, true);
  }
};

$('homeLocationForm').onsubmit = async ev => {
  ev.preventDefault();
  try {
    const lat = parseCoord($('homeLat')?.value);
    const lng = parseCoord($('homeLng')?.value);
    await api('/api/customer/locations', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'home',
        city: $('homeCity').value.trim(),
        country_code: $('homeCountry').value.trim().toUpperCase(),
        ...(isValidCoords(lat, lng) ? { lat, lng } : {})
      })
    });
    clearSessionOriginOverride();
    showNotice('Localidade Home salva!');
    await loadLocations();
  } catch (err) {
    showNotice(err.message, true);
  }
};

$('btnHomeGps')?.addEventListener('click', () => {
  if (!navigator.geolocation) {
    showNotice('Seu navegador não suporta geolocalização.', true);
    return;
  }
  setMapTarget('home');
  navigator.geolocation.getCurrentPosition(async pos => {
    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    const m = await ensureAccountMap();
    applyCoordsToTarget(lat, lng, 'home');
    m?.setMarker(lat, lng, { center: true, zoom: 15, emitChange: false });
    reverseFillTarget(lat, lng, 'home');
    showNotice('Posição atual capturada! Confira a cidade e clique em Salvar cidade Home.');
  }, () => showNotice('Não foi possível obter sua localização atual.', true));
});

async function geocodeTargetOnMap(target) {
  setMapTarget(target);
  const city = $(target === 'travel' ? 'travelCity' : 'homeCity')?.value.trim() || '';
  const cc = $(target === 'travel' ? 'travelCountry' : 'homeCountry')?.value.trim().toUpperCase() || '';
  if (!city) {
    showNotice('Informe uma cidade antes de localizar no mapa.', true);
    return;
  }
  try {
    const data = await api('/api/geolocation/search', {
      method: 'POST',
      body: JSON.stringify({ city, country_code: cc, text: [city, cc].filter(Boolean).join(', ') })
    });
    if (data.status === 'resolved' && isValidCoords(data.lat, data.lng)) {
      const m = await ensureAccountMap();
      applyCoordsToTarget(data.lat, data.lng, target);
      m?.setMarker(data.lat, data.lng, { center: true, zoom: 13, emitChange: false });
      if (!cc && data.address?.country_code) {
        $(target === 'travel' ? 'travelCountry' : 'homeCountry').value = data.address.country_code;
      }
      showNotice('Ponto localizado no mapa! Você pode arrastar o pino para ajustar.');
    } else {
      showNotice(data.message || 'Não foi possível localizar automaticamente. Clique no mapa para marcar o ponto.', true);
    }
  } catch (err) {
    showNotice(err.message, true);
  }
}

$('btnHomeGeocode')?.addEventListener('click', () => geocodeTargetOnMap('home'));
$('btnTravelGeocode')?.addEventListener('click', () => geocodeTargetOnMap('travel'));

$('travelModeToggle').onchange = async ev => {
  try {
    const data = await api('/api/customer/travel-mode', {
      method: 'PATCH',
      body: JSON.stringify({ enabled: ev.target.checked })
    });
    $('travelModeState').textContent = data.travel_mode_enabled ? 'Ativo' : 'Desativado';
    clearSessionOriginOverride();
    showNotice(data.travel_mode_enabled ? 'Modo Viagem ativado!' : 'Modo Viagem desativado.');
    await loadLocations();
  } catch (err) {
    showNotice(err.message, true);
  }
};

$('travelDestForm').onsubmit = async ev => {
  ev.preventDefault();
  try {
    const lat = parseCoord($('travelLat')?.value);
    const lng = parseCoord($('travelLng')?.value);
    await api('/api/customer/locations', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'travel',
        city: $('travelCity').value.trim(),
        country_code: $('travelCountry').value.trim().toUpperCase(),
        starts_on: $('travelStart').value || null,
        ends_on: $('travelEnd').value || null,
        ...(isValidCoords(lat, lng) ? { lat, lng } : {})
      })
    });
    $('travelDestForm').reset();
    if ($('travelLat')) $('travelLat').value = '';
    if ($('travelLng')) $('travelLng').value = '';
    clearSessionOriginOverride();
    showNotice('Destino adicionado ao Modo Viagem! Aviso e e-mail registrados.');
    await loadLocations();
    await loadNotificationsAndEmails();
  } catch (err) {
    showNotice(err.message, true);
  }
};

$('markAllReadBtn').onclick = async () => {
  await api('/api/customer/notifications/read-all', { method: 'POST', body: '{}' });
  await loadNotificationsAndEmails();
};

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

$('enablePushBtn').onclick = async () => {
  try {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      throw new Error('Este navegador não suporta notificações Push.');
    }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Permissão de notificação negada no navegador.');

    const keyRes = await api('/api/customer/push/public-key');
    if (!keyRes.configured || !keyRes.public_key) {
      $('pushStatusText').textContent = 'Permissão concedida! Configure as chaves VAPID no servidor para disparos em produção.';
      showNotice('Permissão concedida no navegador (modo log local).');
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyRes.public_key)
    });
    await api('/api/customer/push/subscribe', { method: 'POST', body: JSON.stringify(sub.toJSON()) });
    $('pushStatusText').textContent = 'Notificações Push ativas neste aparelho.';
    showNotice('Push ativado com sucesso!');
  } catch (err) {
    showNotice(err.message, true);
  }
};

// PWA Install button
window.addEventListener('customer-pwa:installable', () => {
  if ($('installPwaBtn')) $('installPwaBtn').hidden = false;
});
$('installPwaBtn').onclick = async () => {
  const res = await window.CustomerAuth.promptInstallPwa();
  if (res.outcome === 'accepted') $('installPwaBtn').hidden = true;
};

// Reset token flow (?reset_token=...)
const params = new URLSearchParams(location.search);
const resetToken = params.get('reset_token');
if (resetToken) {
  $('resetPasswordCard').hidden = false;
  $('resetPasswordForm').onsubmit = async ev => {
    ev.preventDefault();
    try {
      await api('/api/customer/auth/password/reset', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken, new_password: $('resetNewPassword').value })
      });
      $('resetPasswordCard').hidden = true;
      showNotice('Senha redefinida! Entre com sua nova senha.');
      history.replaceState(null, '', '/conta.html');
      window.CustomerAuth.openModal('login');
    } catch (err) {
      showNotice(err.message, true);
    }
  };
}

window.addEventListener('customer-auth:changed', () => { loadAccountData(); });
loadAccountData();
