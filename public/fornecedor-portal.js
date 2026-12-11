const $ = id => document.getElementById(id);

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function notice(msg, isError = false) {
  const el = $('supNotice');
  el.innerHTML = msg ? `<div class="notice ${isError ? 'error' : ''}">${escapeHtml(msg)}</div>` : '';
  if (msg) setTimeout(() => { el.innerHTML = ''; }, 4500);
}

function splitCats(str) {
  return String(str || '').split(',').map(s => s.trim()).filter(Boolean);
}

async function loadState() {
  const acc = await window.CustomerAuth.refresh();
  const badges = $('supIdBadges');
  if (!acc) {
    badges.innerHTML = '';
    $('supAccountFields').hidden = false;
    $('supAccountFields').querySelectorAll('input').forEach(i => { i.required = true; });
    $('supLgpdWrap').hidden = false;
    $('supLgpd').required = true;
    $('supRegisterSection').hidden = false;
    $('supProfileSection').hidden = true;
    $('supFormTitle').textContent = 'Cadastro de Fornecedor';
    $('supSubmitBtn').textContent = 'Cadastrar como Fornecedor';
    return;
  }

  const pills = [`<span class="id-pill">user_id: ${escapeHtml(acc.user_id.slice(0, 8))}…</span>`];
  if (acc.supplier_id) pills.push(`<span class="id-pill">supplier_id: ${escapeHtml(acc.supplier_id.slice(0, 8))}…</span>`);
  badges.innerHTML = pills.join('');

  if (!acc.supplier_id) {
    $('supAccountFields').hidden = true;
    $('supAccountFields').querySelectorAll('input').forEach(i => { i.required = false; });
    $('supLgpdWrap').hidden = true;
    $('supLgpd').required = false;
    $('supRegisterSection').hidden = false;
    $('supProfileSection').hidden = true;
    $('supFormTitle').textContent = `Ativar perfil de Fornecedor na conta (${acc.email})`;
    $('supSubmitBtn').textContent = 'Ativar meu supplier_id';
    return;
  }

  const res = await fetch('/api/partner-accounts/supplier/me', { credentials: 'same-origin' });
  const data = await res.json();
  if (!res.ok || !data.supplier) return;

  const s = data.supplier;
  $('supRegisterSection').hidden = true;
  $('supProfileSection').hidden = false;
  $('supProfileCompany').textContent = s.company_name;
  $('supStatusBadge').textContent = `Status: ${s.status}`;
  $('updSupCompany').value = s.company_name || '';
  $('updSupTaxId').value = s.tax_id || '';
  $('updSupPhone').value = s.phone_e164 || '';
  $('updSupCity').value = s.city || '';
  $('updSupCountry').value = s.country_code || '';
  try {
    const cats = s.categories ? JSON.parse(s.categories) : [];
    $('updSupCategories').value = Array.isArray(cats) ? cats.join(', ') : '';
  } catch {
    $('updSupCategories').value = '';
  }
  $('updSupDesc').value = s.description || '';
}

$('supRegisterForm').onsubmit = async ev => {
  ev.preventDefault();
  try {
    const acc = window.CustomerAuth.getAccount();
    const payload = {
      company_name: $('supCompany').value.trim(),
      tax_id: $('supTaxId').value.trim(),
      phone: $('supPhone').value.trim(),
      city: $('supCity').value.trim(),
      country_code: $('supCountry').value.trim().toUpperCase(),
      categories: splitCats($('supCategories').value),
      description: $('supDesc').value.trim()
    };
    if (!acc) {
      payload.first_name = $('supFirstName').value.trim();
      payload.last_name = $('supLastName').value.trim();
      payload.email = $('supEmail').value.trim();
      payload.password = $('supPassword').value;
      payload.lgpd_accepted = $('supLgpd').checked;
    }
    const res = await fetch('/api/partner-accounts/supplier/register', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Falha ao cadastrar fornecedor.');
    notice(`Fornecedor ativado! supplier_id: ${data.supplier_id}`);
    await loadState();
  } catch (err) {
    notice(err.message, true);
  }
};

$('supUpdateForm').onsubmit = async ev => {
  ev.preventDefault();
  try {
    const res = await fetch('/api/partner-accounts/supplier/me', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        company_name: $('updSupCompany').value.trim(),
        tax_id: $('updSupTaxId').value.trim(),
        phone: $('updSupPhone').value.trim(),
        city: $('updSupCity').value.trim(),
        country_code: $('updSupCountry').value.trim().toUpperCase(),
        categories: splitCats($('updSupCategories').value),
        description: $('updSupDesc').value.trim()
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Falha ao atualizar.');
    notice('Dados do fornecedor atualizados!');
    await loadState();
  } catch (err) {
    notice(err.message, true);
  }
};

window.addEventListener('customer-auth:changed', () => { loadState().catch(() => {}); });
loadState().catch(() => {});
