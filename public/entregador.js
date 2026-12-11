const $ = id => document.getElementById(id);

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function notice(msg, isError = false) {
  const el = $('courNotice');
  el.innerHTML = msg ? `<div class="notice ${isError ? 'error' : ''}">${escapeHtml(msg)}</div>` : '';
  if (msg) setTimeout(() => { el.innerHTML = ''; }, 4500);
}

async function loadState() {
  const acc = await window.CustomerAuth.refresh();
  const badges = $('courIdBadges');
  if (!acc) {
    badges.innerHTML = '';
    $('courAccountFields').hidden = false;
    $('courAccountFields').querySelectorAll('input').forEach(i => { i.required = true; });
    $('courLgpdWrap').hidden = false;
    $('courLgpd').required = true;
    $('courRegisterSection').hidden = false;
    $('courProfileSection').hidden = true;
    $('courFormTitle').textContent = 'Cadastro de Entregador';
    $('courSubmitBtn').textContent = 'Cadastrar como Entregador';
    return;
  }

  const pills = [`<span class="id-pill">user_id: ${escapeHtml(acc.user_id.slice(0, 8))}…</span>`];
  if (acc.courier_id) pills.push(`<span class="id-pill">courier_id: ${escapeHtml(acc.courier_id.slice(0, 8))}…</span>`);
  badges.innerHTML = pills.join('');

  if (!acc.courier_id) {
    $('courAccountFields').hidden = true;
    $('courAccountFields').querySelectorAll('input').forEach(i => { i.required = false; });
    $('courLgpdWrap').hidden = true;
    $('courLgpd').required = false;
    $('courRegisterSection').hidden = false;
    $('courProfileSection').hidden = true;
    $('courFormTitle').textContent = `Ativar perfil de Entregador na conta (${acc.email})`;
    $('courSubmitBtn').textContent = 'Ativar meu courier_id';
    return;
  }

  const res = await fetch('/api/partner-accounts/courier/me', { credentials: 'same-origin' });
  const data = await res.json();
  if (!res.ok || !data.courier) return;

  const c = data.courier;
  $('courRegisterSection').hidden = true;
  $('courProfileSection').hidden = false;
  $('courStatusBadge').textContent = `Status: ${c.status}`;
  $('updCourPhone').value = c.phone_e164 || '';
  $('updCourVehicle').value = c.vehicle_type || 'motorcycle';
  $('updCourCity').value = c.city || '';
  $('updCourCountry').value = c.country_code || '';
  $('updCourAvail').value = c.availability || '';
}

$('courRegisterForm').onsubmit = async ev => {
  ev.preventDefault();
  try {
    const acc = window.CustomerAuth.getAccount();
    const payload = {
      phone: $('courPhone').value.trim(),
      vehicle_type: $('courVehicle').value,
      city: $('courCity').value.trim(),
      country_code: $('courCountry').value.trim().toUpperCase(),
      availability: $('courAvail').value.trim()
    };
    if (!acc) {
      payload.first_name = $('courFirstName').value.trim();
      payload.last_name = $('courLastName').value.trim();
      payload.email = $('courEmail').value.trim();
      payload.password = $('courPassword').value;
      payload.lgpd_accepted = $('courLgpd').checked;
    }
    const res = await fetch('/api/partner-accounts/courier/register', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Falha ao cadastrar entregador.');
    notice(`Entregador ativado! courier_id: ${data.courier_id}`);
    await loadState();
  } catch (err) {
    notice(err.message, true);
  }
};

$('courUpdateForm').onsubmit = async ev => {
  ev.preventDefault();
  try {
    const res = await fetch('/api/partner-accounts/courier/me', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: $('updCourPhone').value.trim(),
        vehicle_type: $('updCourVehicle').value,
        city: $('updCourCity').value.trim(),
        country_code: $('updCourCountry').value.trim().toUpperCase(),
        availability: $('updCourAvail').value.trim()
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Falha ao atualizar.');
    notice('Dados do entregador atualizados!');
    await loadState();
  } catch (err) {
    notice(err.message, true);
  }
};

window.addEventListener('customer-auth:changed', () => { loadState().catch(() => {}); });
loadState().catch(() => {});
