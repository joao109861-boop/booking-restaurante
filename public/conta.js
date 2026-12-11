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

// ---------------------------------------------------------------- Renderers
function renderIdentity(meData) {
  const acc = meData.account;
  state.account = acc;
  state.metrics = meData.metrics;

  $('accHeroName').textContent = `Olá, ${acc.first_name || acc.name}!`;
  const badges = [];
  badges.push(`<span class="id-pill">user_id: ${escapeHtml(acc.user_id.slice(0, 8))}…</span>`);
  if (acc.customer_id) badges.push(`<span class="id-pill">customer_id: ${escapeHtml(acc.customer_id.slice(0, 8))}…</span>`);
  if (acc.supplier_id) badges.push(`<span class="id-pill">supplier_id: ${escapeHtml(acc.supplier_id.slice(0, 8))}…</span>`);
  if (acc.courier_id) badges.push(`<span class="id-pill">courier_id: ${escapeHtml(acc.courier_id.slice(0, 8))}…</span>`);
  if (acc.restaurant_ids?.length) badges.push(`<span class="id-pill">restaurantes: ${acc.restaurant_ids.length}</span>`);
  $('accIdBadges').innerHTML = badges.join('');

  $('profFirst').value = acc.first_name || '';
  $('profLast').value = acc.last_name || '';
  $('profEmail').value = acc.email || '';
  $('profPhone').value = acc.profiles?.customer?.phone_e164 || acc.phone || '';
  $('profWaOpt').checked = Boolean(acc.profiles?.customer?.whatsapp_opt_in);
  $('profMktOpt').checked = Boolean(acc.profiles?.customer?.marketing_opt_in);

  renderPasskeys(meData.passkeys || []);
  renderMetrics(meData.metrics || {});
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
  const home = locations.find(l => l.kind === 'home');
  if (home) {
    $('homeCity').value = home.city || '';
    $('homeCountry').value = home.country_code || '';
  }

  const enabled = Boolean(locData.travel_mode_enabled);
  $('travelModeToggle').checked = enabled;
  $('travelModeState').textContent = enabled ? 'Ativo' : 'Desativado';

  const listEl = $('locationsList');
  if (!locations.length) {
    listEl.innerHTML = '<p class="empty-hint">Nenhuma localidade cadastrada.</p>';
  } else {
    const kindLabels = { home: '🏠 Home', travel: '✈️ Viagem', frequented: '📍 Frequentado' };
    listEl.innerHTML = locations.map(loc => `
      <div class="stack-item">
        <div>
          <strong>${kindLabels[loc.kind] || loc.kind}: ${escapeHtml(loc.city)}${loc.country_code ? `, ${escapeHtml(loc.country_code)}` : ''}</strong>
          <small>${loc.starts_on ? `De ${escapeHtml(loc.starts_on)} até ${escapeHtml(loc.ends_on || '—')}` : (loc.kind === 'frequented' ? `${loc.visit_count || 1} visita(s)` : 'Cidade base')}</small>
        </div>
        ${loc.kind !== 'frequented' ? `<button type="button" class="text-button danger" data-del-loc="${escapeHtml(loc.id)}">Excluir</button>` : ''}
      </div>
    `).join('');
    listEl.querySelectorAll('[data-del-loc]').forEach(btn => {
      btn.onclick = async () => {
        try {
          await api(`/api/customer/locations/${encodeURIComponent(btn.dataset.delLoc)}`, { method: 'DELETE' });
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
        <strong>${escapeHtml(r.restaurant_name)}</strong>
        <small>${escapeHtml(r.reservation_date)} às ${escapeHtml(r.reservation_time)} · Status: ${escapeHtml(r.status)}</small>
      </div>
      <a class="button small ghost" style="color:#0F2A26;border-color:#0F2A26" href="/reserva.html?slug=${encodeURIComponent(r.restaurant_slug)}&id=${encodeURIComponent(r.id)}">Abrir</a>
    </div>
  `).join('');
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
    const [me, cuisines, prefs, locs, resv, favs] = await Promise.all([
      api('/api/customer/me'),
      fetch('/api/cuisines').then(r => r.json()).catch(() => []),
      api('/api/customer/preferences'),
      api('/api/customer/locations'),
      api('/api/customer/reservations'),
      api('/api/customer/favorites')
    ]);
    state.cuisines = Array.isArray(cuisines) ? cuisines : [];
    $('guestGateCard').hidden = true;
    $('accountWorkspace').hidden = false;
    renderIdentity(me);
    renderPreferences(prefs.preferences || []);
    renderLocations(locs);
    renderReservations(resv.reservations || []);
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
    await api('/api/customer/locations', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'home',
        city: $('homeCity').value.trim(),
        country_code: $('homeCountry').value.trim().toUpperCase()
      })
    });
    showNotice('Localidade Home salva!');
    await loadLocations();
  } catch (err) {
    showNotice(err.message, true);
  }
};

$('travelModeToggle').onchange = async ev => {
  try {
    const data = await api('/api/customer/travel-mode', {
      method: 'PATCH',
      body: JSON.stringify({ enabled: ev.target.checked })
    });
    $('travelModeState').textContent = data.travel_mode_enabled ? 'Ativo' : 'Desativado';
    showNotice(data.travel_mode_enabled ? 'Modo Viagem ativado!' : 'Modo Viagem desativado.');
    await loadLocations();
  } catch (err) {
    showNotice(err.message, true);
  }
};

$('travelDestForm').onsubmit = async ev => {
  ev.preventDefault();
  try {
    await api('/api/customer/locations', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'travel',
        city: $('travelCity').value.trim(),
        country_code: $('travelCountry').value.trim().toUpperCase(),
        starts_on: $('travelStart').value || null,
        ends_on: $('travelEnd').value || null
      })
    });
    $('travelDestForm').reset();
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
