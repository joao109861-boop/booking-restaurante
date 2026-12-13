const $ = id => document.getElementById(id);

let selectedVideoData = '';
let selectedVideoName = '';
let selectedPreviewUrl = '';

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function notice(msg, isError = false) {
  const el = $('appNotice');
  el.innerHTML = msg ? `<div class="notice ${isError ? 'error' : ''}">${escapeHtml(msg)}</div>` : '';
  if (msg) setTimeout(() => { el.innerHTML = ''; }, 6000);
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Falha ao ler o arquivo de vídeo.'));
    reader.readAsDataURL(file);
  });
}

function clearVideoSelection() {
  selectedVideoData = '';
  selectedVideoName = '';
  if (selectedPreviewUrl) {
    URL.revokeObjectURL(selectedPreviewUrl);
    selectedPreviewUrl = '';
  }
  $('appVideoFile').value = '';
  $('appVideoPreview').removeAttribute('src');
  $('videoPreviewWrap').hidden = true;
  $('videoUploadBox').classList.remove('has-video');
  $('appVideoMeta').textContent = '';
}

function statusLabel(status) {
  if (status === 'approved') return { text: 'Aprovado pelo Master', cls: 'approved' };
  if (status === 'rejected') return { text: 'Não aprovado', cls: 'rejected' };
  return { text: 'Aguardando aprovação Master', cls: 'pending' };
}

async function loadCuisines() {
  try {
    const res = await fetch('/api/cuisines');
    if (!res.ok) return;
    const list = await res.json();
    const sel = $('appCuisine');
    for (const c of list) {
      const opt = document.createElement('option');
      opt.value = c.name;
      opt.textContent = c.name;
      sel.appendChild(opt);
    }
  } catch {}
}

async function loadMyApplications(acc) {
  const section = $('myAppsSection');
  const listEl = $('myAppsList');
  if (!acc) {
    section.hidden = true;
    listEl.innerHTML = '';
    return;
  }
  try {
    const res = await fetch('/api/restaurant-applications/mine', { credentials: 'same-origin' });
    if (!res.ok) {
      section.hidden = true;
      return;
    }
    const data = await res.json();
    const apps = data.applications || [];
    if (!apps.length) {
      section.hidden = true;
      listEl.innerHTML = '';
      return;
    }
    section.hidden = false;
    listEl.innerHTML = apps.map(app => {
      const st = statusLabel(app.status);
      return `
        <article class="my-app-card">
          <div class="my-app-head">
            <div>
              <h3>${escapeHtml(app.restaurant_name)}</h3>
              <p class="my-app-meta">${escapeHtml(app.city)}${app.neighborhood ? ` · ${escapeHtml(app.neighborhood)}` : ''} · ${escapeHtml(app.address)}</p>
            </div>
            <span class="app-status-pill ${st.cls}">${escapeHtml(st.text)}</span>
          </div>
          ${app.review_notes ? `<p class="my-app-notes"><strong>Observação Master:</strong> ${escapeHtml(app.review_notes)}</p>` : ''}
          ${app.status === 'approved' && app.approved_restaurant_id ? `
            <div>
              <a class="button small" style="text-decoration:none;display:inline-flex;align-items:center;" href="/index.html?id=${encodeURIComponent(app.approved_restaurant_id)}">Abrir Painel do Restaurante →</a>
            </div>
          ` : ''}
        </article>
      `;
    }).join('');
  } catch {
    section.hidden = true;
  }
}

function syncAccountUi(acc) {
  const badges = $('appAccountBadges');
  if (!acc) {
    badges.innerHTML = '';
    $('loggedAccountBanner').hidden = true;
    $('appAccountFields').hidden = false;
    $('appAccountFields').querySelectorAll('input').forEach(i => { i.required = true; });
    $('appLgpdWrap').hidden = false;
    $('appLgpd').required = true;
  } else {
    badges.innerHTML = `<span class="id-pill">user_id: ${escapeHtml(acc.user_id.slice(0, 8))}…</span>`;
    $('loggedAccountBanner').hidden = false;
    $('loggedAccountText').textContent = `${acc.name || acc.first_name} (${acc.email})`;
    $('appAccountFields').hidden = true;
    $('appAccountFields').querySelectorAll('input').forEach(i => { i.required = false; });
    $('appLgpdWrap').hidden = true;
    $('appLgpd').required = false;
  }
  loadMyApplications(acc);
}

$('appOpenLoginBtn')?.addEventListener('click', () => {
  window.CustomerAuth?.openModal('login', 'Entre na sua conta para vincular o pedido do restaurante.');
});

$('appVideoClear')?.addEventListener('click', clearVideoSelection);

$('appVideoFile')?.addEventListener('change', async ev => {
  const file = ev.target.files?.[0];
  if (!file) {
    clearVideoSelection();
    return;
  }
  const allowed = ['video/mp4', 'video/webm', 'video/quicktime'];
  if (!allowed.includes(file.type)) {
    clearVideoSelection();
    notice('Formato inválido. Envie um vídeo MP4, WEBM ou MOV.', true);
    return;
  }
  if (file.size > 50 * 1024 * 1024) {
    clearVideoSelection();
    notice('O vídeo excede o limite de 50 MB.', true);
    return;
  }
  try {
    selectedVideoData = await readFileAsDataUrl(file);
    selectedVideoName = file.name;
    if (selectedPreviewUrl) URL.revokeObjectURL(selectedPreviewUrl);
    selectedPreviewUrl = URL.createObjectURL(file);
    $('appVideoPreview').src = selectedPreviewUrl;
    $('videoPreviewWrap').hidden = false;
    $('videoUploadBox').classList.add('has-video');
    const mb = (file.size / (1024 * 1024)).toFixed(2);
    $('appVideoMeta').textContent = `${file.name} · ${mb} MB${file.size > 4 * 1024 * 1024 ? ' (Dica: na hospedagem Vercel prefira vídeos curtos abaixo de 4 MB)' : ''}`;
  } catch (err) {
    clearVideoSelection();
    notice(err.message || 'Erro ao carregar o vídeo.', true);
  }
});

$('restApplicationForm')?.addEventListener('submit', async ev => {
  ev.preventDefault();
  if (!selectedVideoData) {
    notice('É obrigatório enviar um vídeo de confirmação da existência do local.', true);
    $('appVideoFile').focus();
    return;
  }
  const btn = $('appSubmitBtn');
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = 'Enviando vídeo e solicitação...';
  try {
    const acc = window.CustomerAuth?.getAccount?.() || null;
    const payload = {
      restaurant_name: $('appRestName').value.trim(),
      legal_name: $('appLegalName').value.trim(),
      cuisine_name: $('appCuisine').value.trim(),
      phone: $('appPhone').value.trim(),
      city: $('appCity').value.trim(),
      neighborhood: $('appNeighborhood').value.trim(),
      address: $('appAddress').value.trim(),
      description: $('appDescription').value.trim(),
      video_data: selectedVideoData,
      video_name: selectedVideoName
    };
    if (!acc) {
      payload.first_name = $('appFirstName').value.trim();
      payload.last_name = $('appLastName').value.trim();
      payload.email = $('appEmail').value.trim();
      payload.password = $('appPassword').value;
      payload.lgpd_accepted = $('appLgpd').checked;
    }

    const res = await fetch('/api/restaurant-applications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload)
    });
    const raw = await res.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch {
      if (res.status === 413) {
        throw new Error('O vídeo ultrapassou o limite de tamanho por envio (4,5 MB). Envie um vídeo mais curto ou comprimido.');
      }
      throw new Error(raw || 'Resposta inválida do servidor.');
    }
    if (!res.ok) throw new Error(data.error || 'Não foi possível enviar a solicitação.');

    $('restApplicationForm').reset();
    clearVideoSelection();
    await window.CustomerAuth?.refresh?.();
    syncAccountUi(window.CustomerAuth?.getAccount?.() || data.account || null);
    notice('Solicitação enviada com sucesso! Aguarde a aprovação do usuário Master.');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    notice(err.message || 'Falha ao enviar solicitação.', true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

window.addEventListener('customer-auth:changed', ev => {
  syncAccountUi(ev.detail || null);
});

loadCuisines();
if (window.CustomerAuth?.refresh) {
  window.CustomerAuth.refresh().then(syncAccountUi);
} else {
  syncAccountUi(null);
}
