const $ = id => document.getElementById(id);

const LEVEL_LABELS = {
  master: 'Master',
  manager: 'Gestor / Dono',
  staff: 'Equipe / Operação',
  partner: 'Parceiro',
  customer: 'Cliente'
};

const REST_ROLE_LABELS = {
  owner: 'Dono',
  manager: 'Gestor',
  financial: 'Financeiro',
  waiter: 'Garçom',
  platform_admin: 'Master'
};

const state = {
  currentAccount: null,
  users: [],
  restaurants: [],
  summary: null,
  editingUserId: null,
  draftRoles: [],
  deleteTargetUser: null,
  searchTimer: null,
  initialized: false
};

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

function showNotice(boxId, msg, isError = false) {
  const box = $(boxId);
  if (!box) return;
  if (!msg) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `<div class="notice ${isError ? 'error' : ''}">${escapeHtml(msg)}</div>`;
  if (boxId === 'muNotice') {
    setTimeout(() => {
      if (box.firstChild) box.innerHTML = '';
    }, 5000);
  }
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

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(String(iso).replace(' ', 'T') + (String(iso).includes('Z') ? '' : 'Z'));
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('pt-BR');
}

function openModal(id) {
  const el = $(id);
  if (!el) return;
  el.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeModal(id) {
  const el = $(id);
  if (!el) return;
  el.hidden = true;
  if (document.querySelectorAll('.mu-modal:not([hidden])').length === 0) {
    document.body.style.overflow = '';
  }
}

function renderSummary(summary) {
  const s = summary || {};
  if ($('kpiTotal')) $('kpiTotal').textContent = s.total ?? 0;
  if ($('kpiActive')) $('kpiActive').textContent = s.active ?? 0;
  if ($('kpiInactive')) $('kpiInactive').textContent = s.inactive ?? 0;
  if ($('kpiMasters')) $('kpiMasters').textContent = s.masters ?? 0;
  if ($('kpiRestStaff')) $('kpiRestStaff').textContent = (s.managers ?? 0) + (s.staff ?? 0);
  if ($('kpiCustPartners')) $('kpiCustPartners').textContent = (s.customers ?? 0) + (s.partners ?? 0);
}

function populateRestaurantSelects() {
  const addSel = $('addRoleRestaurantSel');
  if (addSel) {
    addSel.innerHTML = state.restaurants.length
      ? state.restaurants.map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)} (${escapeHtml(r.status)})</option>`).join('')
      : '<option value="">Nenhum restaurante cadastrado</option>';
  }
  const createSel = $('createRestaurantSel');
  if (createSel) {
    createSel.innerHTML = `<option value="">Sem vínculo inicial</option>` +
      state.restaurants.map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}</option>`).join('');
  }
}

function renderUsersList() {
  const list = $('muUsersList');
  if (!list) return;

  if (!state.users.length) {
    list.innerHTML = '<div class="mu-empty">Nenhum usuário encontrado para os filtros aplicados.</div>';
    return;
  }

  const selfId = state.currentAccount?.user_id || '';

  list.innerHTML = state.users.map(u => {
    const isSelf = u.id === selfId;
    const isProtected = Boolean(isSelf || u.is_protected_master);
    const levelLabel = LEVEL_LABELS[u.access_level] || 'Usuário';

    const badges = [
      `<span class="mu-pill ${escapeHtml(u.access_level)}">${u.is_master ? '👑 ' : ''}${escapeHtml(levelLabel)}</span>`,
      `<span class="mu-pill ${u.active ? 'status-active' : 'status-inactive'}">${u.active ? 'Ativa' : 'Inativa'}</span>`
    ];
    if (isSelf) badges.push('<span class="mu-pill self-tag">Sua conta</span>');
    if (u.supplier_id) badges.push('<span class="mu-pill partner">Fornecedor</span>');
    if (u.courier_id) badges.push('<span class="mu-pill partner">Entregador</span>');
    (u.restaurant_roles || []).forEach(r => {
      badges.push(`<span class="mu-pill rest-role">${escapeHtml(r.restaurant_name)}: ${escapeHtml(REST_ROLE_LABELS[r.role] || r.role)}</span>`);
    });

    const toggleBtn = !isProtected
      ? `<button type="button" class="button ghost small mu-btn-dark-ghost" data-action="toggle-active" data-id="${escapeHtml(u.id)}">${u.active ? 'Desativar' : 'Ativar'}</button>`
      : '';
    const deleteBtn = !isProtected
      ? `<button type="button" class="button small mu-btn-danger" data-action="delete" data-id="${escapeHtml(u.id)}">Excluir</button>`
      : '';

    return `
      <article class="mu-user-card ${u.active ? '' : 'is-inactive'}">
        <div class="mu-user-main">
          <div class="mu-user-title">
            <strong>${escapeHtml(u.name || u.email)}</strong>
          </div>
          <div class="mu-user-meta">
            <span>📧 ${escapeHtml(u.email)}</span>
            <span>📞 ${escapeHtml(u.phone || 'Não informado')}</span>
            <span>🔑 Sessões ativas: ${Number(u.active_sessions_count || 0)}</span>
            <span>📅 Cadastro: ${escapeHtml(formatDate(u.created_at))}</span>
          </div>
          <div class="mu-badges-row">${badges.join('')}</div>
        </div>
        <div class="mu-user-actions">
          <button type="button" class="button secondary small" data-action="edit" data-id="${escapeHtml(u.id)}">Configurar</button>
          ${toggleBtn}
          ${deleteBtn}
        </div>
      </article>
    `;
  }).join('');

  list.querySelectorAll('[data-action="edit"]').forEach(btn => {
    btn.addEventListener('click', () => openEditModal(btn.dataset.id));
  });
  list.querySelectorAll('[data-action="toggle-active"]').forEach(btn => {
    btn.addEventListener('click', () => quickToggleActive(btn.dataset.id));
  });
  list.querySelectorAll('[data-action="delete"]').forEach(btn => {
    btn.addEventListener('click', () => openDeleteModal(btn.dataset.id));
  });
}

async function loadUsers() {
  const q = ($('muSearchInput')?.value || '').trim();
  const level = $('muLevelFilter')?.value || 'all';
  const status = $('muStatusFilter')?.value || 'all';
  const qs = new URLSearchParams({ q, level, status });

  try {
    const data = await api(`/api/admin/users?${qs.toString()}`);
    state.users = data.users || [];
    state.restaurants = data.restaurants || [];
    state.summary = data.summary || null;
    renderSummary(state.summary);
    populateRestaurantSelects();
    renderUsersList();
  } catch (err) {
    showNotice('muNotice', err.message, true);
  }
}

function renderEditRolesList() {
  const box = $('editRolesList');
  if (!box) return;
  if (!state.draftRoles.length) {
    box.innerHTML = '<p class="help" style="margin:0;">Nenhum vínculo com restaurante definido.</p>';
    return;
  }
  box.innerHTML = state.draftRoles.map((r, idx) => `
    <div class="mu-role-row">
      <span><strong>${escapeHtml(r.restaurant_name)}</strong> — ${escapeHtml(REST_ROLE_LABELS[r.role] || r.role)}</span>
      <button type="button" class="button ghost small mu-btn-dark-ghost" data-remove-role="${idx}">Remover</button>
    </div>
  `).join('');

  box.querySelectorAll('[data-remove-role]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.removeRole, 10);
      state.draftRoles.splice(idx, 1);
      renderEditRolesList();
    });
  });
}

function openEditModal(userId) {
  const user = state.users.find(u => u.id === userId);
  if (!user) return;
  state.editingUserId = user.id;
  state.draftRoles = (user.restaurant_roles || []).map(r => ({ ...r }));

  showNotice('muEditNotice', '');
  $('muEditTitle').textContent = user.name || user.email;
  $('editFirstName').value = user.first_name || '';
  $('editLastName').value = user.last_name || '';
  $('editEmail').value = user.email || '';
  $('editPhone').value = user.phone || '';
  $('editRoleGlobal').value = user.role_global || 'user';
  $('editActive').value = user.active ? 'true' : 'false';
  $('editNewPassword').value = '';
  $('editSessionsInfo').textContent = `${Number(user.active_sessions_count || 0)} sessão(ões) ativa(s)`;

  const isProtected = user.id === state.currentAccount?.user_id || user.is_protected_master;
  $('editRoleGlobal').disabled = isProtected;
  $('editActive').disabled = isProtected;
  if ($('muDangerZone')) $('muDangerZone').hidden = isProtected;

  renderEditRolesList();
  openModal('muEditModal');
}

async function quickToggleActive(userId) {
  const user = state.users.find(u => u.id === userId);
  if (!user) return;
  try {
    await api(`/api/admin/users/${encodeURIComponent(user.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: !user.active })
    });
    showNotice('muNotice', `Conta ${user.active ? 'desativada' : 'reativada'} com sucesso.`);
    await loadUsers();
  } catch (err) {
    showNotice('muNotice', err.message, true);
  }
}

function openDeleteModal(userId) {
  const user = state.users.find(u => u.id === userId);
  if (!user) return;
  state.deleteTargetUser = user;
  $('muDeleteText').textContent = `Você está prestes a excluir permanentemente a conta de "${user.name || user.email}". Esta ação não pode ser desfeita.`;
  $('muDeleteExpectedEmail').textContent = user.email;
  $('muDeleteConfirmInput').value = '';
  $('btnConfirmDeleteUser').disabled = true;
  openModal('muDeleteModal');
}

function bindEvents() {
  document.querySelectorAll('[data-close-modal]').forEach(el => {
    el.addEventListener('click', () => closeModal(el.dataset.closeModal));
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.mu-modal:not([hidden])').forEach(m => closeModal(m.id));
    }
  });

  $('muRefreshBtn')?.addEventListener('click', loadUsers);
  $('muSearchInput')?.addEventListener('input', () => {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(loadUsers, 220);
  });
  $('muLevelFilter')?.addEventListener('change', loadUsers);
  $('muStatusFilter')?.addEventListener('change', loadUsers);

  $('muCreateBtn')?.addEventListener('click', () => {
    showNotice('muCreateNotice', '');
    $('muCreateForm')?.reset();
    openModal('muCreateModal');
  });

  $('muCreateForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    showNotice('muCreateNotice', '');
    const restId = $('createRestaurantSel')?.value || '';
    const restRole = $('createRestaurantRoleSel')?.value || 'manager';
    const payload = {
      first_name: $('createFirstName').value.trim(),
      last_name: $('createLastName').value.trim(),
      email: $('createEmail').value.trim(),
      phone: $('createPhone').value.trim(),
      password: $('createPassword').value,
      role_global: $('createRoleGlobal').value,
      active: $('createActive').value === 'true',
      restaurant_roles: restId ? [{ restaurant_id: restId, role: restRole }] : []
    };

    try {
      $('btnSubmitCreateUser').disabled = true;
      await api('/api/admin/users', { method: 'POST', body: JSON.stringify(payload) });
      closeModal('muCreateModal');
      showNotice('muNotice', 'Usuário criado com sucesso.');
      await loadUsers();
    } catch (err) {
      showNotice('muCreateNotice', err.message, true);
    } finally {
      $('btnSubmitCreateUser').disabled = false;
    }
  });

  $('muEditProfileForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (!state.editingUserId) return;
    showNotice('muEditNotice', '');
    const payload = {
      first_name: $('editFirstName').value.trim(),
      last_name: $('editLastName').value.trim(),
      phone: $('editPhone').value.trim(),
      role_global: $('editRoleGlobal').value,
      active: $('editActive').value === 'true'
    };
    try {
      $('btnSaveUserProfile').disabled = true;
      const data = await api(`/api/admin/users/${encodeURIComponent(state.editingUserId)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
      showNotice('muEditNotice', 'Dados e nível atualizados com sucesso.');
      if (data.user) $('muEditTitle').textContent = data.user.name || data.user.email;
      await loadUsers();
    } catch (err) {
      showNotice('muEditNotice', err.message, true);
    } finally {
      $('btnSaveUserProfile').disabled = false;
    }
  });

  $('btnAddRoleRow')?.addEventListener('click', () => {
    const restId = $('addRoleRestaurantSel')?.value;
    const role = $('addRoleTypeSel')?.value;
    if (!restId || !role) return;
    const restObj = state.restaurants.find(r => r.id === restId);
    const existing = state.draftRoles.find(r => r.restaurant_id === restId);
    if (existing) {
      existing.role = role;
    } else {
      state.draftRoles.push({
        restaurant_id: restId,
        restaurant_name: restObj?.name || 'Restaurante',
        role
      });
    }
    renderEditRolesList();
  });

  $('btnSaveUserRoles')?.addEventListener('click', async () => {
    if (!state.editingUserId) return;
    showNotice('muEditNotice', '');
    try {
      $('btnSaveUserRoles').disabled = true;
      await api(`/api/admin/users/${encodeURIComponent(state.editingUserId)}/restaurant-roles`, {
        method: 'PUT',
        body: JSON.stringify({
          roles: state.draftRoles.map(r => ({ restaurant_id: r.restaurant_id, role: r.role }))
        })
      });
      showNotice('muEditNotice', 'Vínculos com restaurantes atualizados.');
      await loadUsers();
    } catch (err) {
      showNotice('muEditNotice', err.message, true);
    } finally {
      $('btnSaveUserRoles').disabled = false;
    }
  });

  $('btnResetUserPassword')?.addEventListener('click', async () => {
    if (!state.editingUserId) return;
    showNotice('muEditNotice', '');
    const newPassword = $('editNewPassword').value;
    try {
      $('btnResetUserPassword').disabled = true;
      await api(`/api/admin/users/${encodeURIComponent(state.editingUserId)}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ new_password: newPassword, revoke_sessions: true })
      });
      $('editNewPassword').value = '';
      showNotice('muEditNotice', 'Senha redefinida e sessões encerradas.');
      await loadUsers();
    } catch (err) {
      showNotice('muEditNotice', err.message, true);
    } finally {
      $('btnResetUserPassword').disabled = false;
    }
  });

  $('btnRevokeUserSessions')?.addEventListener('click', async () => {
    if (!state.editingUserId) return;
    showNotice('muEditNotice', '');
    try {
      $('btnRevokeUserSessions').disabled = true;
      const data = await api(`/api/admin/users/${encodeURIComponent(state.editingUserId)}/revoke-sessions`, {
        method: 'POST',
        body: JSON.stringify({})
      });
      $('editSessionsInfo').textContent = '0 sessão(ões) ativa(s)';
      showNotice('muEditNotice', `Sessões encerradas (${data.revoked_count || 0}).`);
      await loadUsers();
    } catch (err) {
      showNotice('muEditNotice', err.message, true);
    } finally {
      $('btnRevokeUserSessions').disabled = false;
    }
  });

  $('btnOpenDeleteFromEdit')?.addEventListener('click', () => {
    if (!state.editingUserId) return;
    const id = state.editingUserId;
    closeModal('muEditModal');
    openDeleteModal(id);
  });

  $('muDeleteConfirmInput')?.addEventListener('input', e => {
    const expected = (state.deleteTargetUser?.email || '').trim().toLowerCase();
    const typed = (e.target.value || '').trim().toLowerCase();
    $('btnConfirmDeleteUser').disabled = !expected || typed !== expected;
  });

  $('btnConfirmDeleteUser')?.addEventListener('click', async () => {
    const target = state.deleteTargetUser;
    if (!target) return;
    try {
      $('btnConfirmDeleteUser').disabled = true;
      await api(`/api/admin/users/${encodeURIComponent(target.id)}`, { method: 'DELETE' });
      closeModal('muDeleteModal');
      showNotice('muNotice', `Usuário ${target.email} excluído permanentemente.`);
      state.deleteTargetUser = null;
      await loadUsers();
    } catch (err) {
      showNotice('muNotice', err.message, true);
      $('btnConfirmDeleteUser').disabled = false;
    }
  });
}

function startWorkspace(account) {
  state.currentAccount = account;
  if (!state.initialized) {
    state.initialized = true;
    bindEvents();
  }
  loadUsers();
}

window.addEventListener('role-guard:authorized', ev => {
  startWorkspace(ev.detail || window.CustomerAuth?.getAccount?.() || null);
});

const existingAcc = window.CustomerAuth?.getAccount?.();
if (existingAcc && existingAcc.is_master) {
  startWorkspace(existingAcc);
}
