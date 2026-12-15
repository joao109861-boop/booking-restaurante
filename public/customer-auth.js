/**
 * Componente compartilhado da Área de Clientes:
 * - Botão Entrar / Avatar na topbar
 * - Modal rápido (Entrar, Criar conta, Esqueci minha senha, Passkey / Face ID)
 * - window.CustomerAuth API + helpers WebAuthn base64url + Registro do Service Worker PWA
 */
(function initCustomerAuth() {
  if (typeof window === 'undefined' || window.CustomerAuth) return;

  let currentAccount = null;
  let pendingResolve = null;
  let deferredInstallPrompt = null;
  let activePromptReason = '';

  // ---------------------------------------------------------------- Base64URL <-> ArrayBuffer (WebAuthn)
  function b64urlToBuf(str) {
    const pad = '='.repeat((4 - (str.length % 4)) % 4);
    const base64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes.buffer;
  }

  function bufToB64url(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function webauthnCreate(options) {
    const publicKey = {
      ...options,
      challenge: b64urlToBuf(options.challenge),
      user: { ...options.user, id: b64urlToBuf(options.user.id) },
      excludeCredentials: (options.excludeCredentials || []).map(c => ({ ...c, id: b64urlToBuf(c.id) }))
    };
    const cred = await navigator.credentials.create({ publicKey });
    return {
      id: cred.id,
      rawId: bufToB64url(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      response: {
        attestationObject: bufToB64url(cred.response.attestationObject),
        clientDataJSON: bufToB64url(cred.response.clientDataJSON),
        transports: cred.response.getTransports ? cred.response.getTransports() : undefined
      }
    };
  }

  async function webauthnGet(options) {
    const publicKey = {
      ...options,
      challenge: b64urlToBuf(options.challenge),
      allowCredentials: (options.allowCredentials || []).map(c => ({ ...c, id: b64urlToBuf(c.id) }))
    };
    const cred = await navigator.credentials.get({ publicKey });
    return {
      id: cred.id,
      rawId: bufToB64url(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      response: {
        authenticatorData: bufToB64url(cred.response.authenticatorData),
        clientDataJSON: bufToB64url(cred.response.clientDataJSON),
        signature: bufToB64url(cred.response.signature),
        userHandle: cred.response.userHandle ? bufToB64url(cred.response.userHandle) : null
      }
    };
  }

  function escapeHtml(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------------------------------------------------------------- Sessão
  async function refresh() {
    try {
      const res = await fetch('/api/customer/me', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        currentAccount = data.account || null;
      } else {
        currentAccount = null;
      }
    } catch {
      currentAccount = null;
    }
    renderTopbarSlot();
    window.dispatchEvent(new CustomEvent('customer-auth:changed', { detail: currentAccount }));
    return currentAccount;
  }

  async function logout() {
    await fetch('/api/customer/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    currentAccount = null;
    renderTopbarSlot();
    window.dispatchEvent(new CustomEvent('customer-auth:changed', { detail: null }));
  }

  // ---------------------------------------------------------------- UI Topbar
  function ensureSlot() {
    const topbar = document.querySelector('.topbar, .pulse-topbar, .rec-topbar, .waiter-header, .kds-header, .tablet-header, .checkout-header');
    if (!topbar) return null;
    let slot = topbar.querySelector('#custAuthSlot');
    if (slot) return slot;

    slot = document.createElement('div');
    slot.id = 'custAuthSlot';
    slot.className = 'cust-auth-slot';

    const container = topbar.querySelector('.topbar-meta, .topbar-actions, .topbar-nav, .pulse-topbar-right, .rec-topbar-right, .kds-header-right, .tablet-header-right, .checkout-header-right')
      || topbar.querySelector('div:last-child');
    if (container && container !== topbar) {
      container.appendChild(slot);
    } else {
      topbar.appendChild(slot);
    }
    return slot;
  }

  function initials(acc) {
    const f = (acc?.first_name || acc?.name || 'C').trim()[0] || 'C';
    const l = (acc?.last_name || '').trim()[0] || '';
    return (f + l).toUpperCase();
  }

  function renderTopbarSlot() {
    const slot = ensureSlot();
    if (!slot) return;
    if (!currentAccount) {
      slot.innerHTML = `
        <button type="button" class="cust-auth-btn" data-cust-open="login">Entrar</button>
        <button type="button" class="cust-auth-btn primary" data-cust-open="register">Criar conta</button>
      `;
      slot.querySelector('[data-cust-open="login"]').onclick = () => openModal('login');
      slot.querySelector('[data-cust-open="register"]').onclick = () => openModal('register');
      return;
    }

    const fullName = currentAccount.name || `${currentAccount.first_name} ${currentAccount.last_name}`.trim();
    const roleTagMap = {
      master: 'Master',
      manager: 'Gestor / Dono',
      staff: 'Equipe',
      partner: 'Parceiro'
    };
    const roleTag = roleTagMap[currentAccount.access_level] || '';
    const masterLinksHtml = currentAccount.is_master ? `
        <div class="cust-auth-menu-section">Acesso Master — Todas as Telas</div>
        <a href="/central-telas.html">🗂️ Central de Telas</a>
        <a href="/master-usuarios.html">👑 Gestão de Usuários</a>
        <a href="/index.html">🏪 Restaurantes &amp; Aprovações</a>
        <a href="/pulse-operacao.html">📊 Pulse Operação / BI</a>
        <a href="/recepcao.html">🖥️ Painel Recepção</a>
        <a href="/kds.html">🔥 Cozinha (KDS)</a>
        <a href="/garcom.html">🍽️ App do Garçom</a>
        <a href="/mesa.html">📱 Tablet de Mesa</a>
        <a href="/fornecedores.html">🤝 Fornecedores &amp; Entregadores</a>
        <a href="/fornecedor-portal.html">📦 Portal do Fornecedor</a>
        <a href="/entregador.html">🛵 Portal do Entregador</a>
    ` : `
        ${currentAccount.supplier_id ? '<a href="/fornecedor-portal.html">Portal do Fornecedor</a>' : ''}
        ${currentAccount.courier_id ? '<a href="/entregador.html">Portal do Entregador</a>' : ''}
        ${currentAccount.is_restaurant_manager ? '<a href="/index.html">Painel do Restaurante</a>' : ''}
    `;
    slot.innerHTML = `
      <button type="button" class="cust-avatar-pill" id="custAvatarToggle" aria-expanded="false">
        <span class="cust-avatar-circle">${escapeHtml(initials(currentAccount))}</span>
        <span class="cust-auth-name">${escapeHtml(currentAccount.first_name || fullName)}</span>
      </button>
      <div class="cust-auth-menu" id="custAuthMenu" hidden>
        <div class="cust-auth-menu-head">
          <strong>${escapeHtml(fullName)}</strong>
          <small>${escapeHtml(currentAccount.email)}${roleTag ? ` · ${escapeHtml(roleTag)}` : ''}</small>
        </div>
        <a href="/conta.html">Minha Conta</a>
        <a href="/conta.html#viagem">Home &amp; Modo Viagem</a>
        <a href="/conta.html#reservas">Minhas Reservas</a>
        ${masterLinksHtml}
        <button type="button" class="danger" id="custLogoutBtn">Sair</button>
      </div>
    `;
    const toggle = slot.querySelector('#custAvatarToggle');
    const menu = slot.querySelector('#custAuthMenu');
    toggle.onclick = ev => {
      ev.stopPropagation();
      const open = menu.hidden;
      menu.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
    };
    slot.querySelector('#custLogoutBtn').onclick = async () => {
      menu.hidden = true;
      await logout();
    };
  }

  document.addEventListener('click', ev => {
    const menu = document.getElementById('custAuthMenu');
    if (menu && !menu.hidden && !ev.target.closest('#custAuthSlot')) {
      menu.hidden = true;
    }
  });

  // ---------------------------------------------------------------- Modal
  let modalEl = null;

  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.createElement('div');
    modalEl.className = 'cust-modal-backdrop';
    modalEl.hidden = true;
    modalEl.setAttribute('role', 'dialog');
    modalEl.setAttribute('aria-modal', 'true');
    modalEl.innerHTML = `
      <div class="cust-modal-card">
        <div class="cust-modal-head">
          <div>
            <h2 id="custModalTitle">Área do Cliente</h2>
            <p class="cust-modal-sub" id="custModalSub">Acesse sua conta ou cadastre-se em segundos.</p>
          </div>
          <button type="button" class="cust-modal-close" id="custModalClose" aria-label="Fechar">×</button>
        </div>
        <div id="custModalAlert" class="cust-alert" hidden></div>
        <div class="cust-tabs">
          <button type="button" class="cust-tab-btn active" data-tab="login">Entrar</button>
          <button type="button" class="cust-tab-btn" data-tab="register">Criar conta</button>
        </div>

        <form id="custLoginForm" class="cust-form-grid">
          <label>E-mail
            <input type="email" id="custLoginEmail" required autocomplete="email" placeholder="voce@exemplo.com">
          </label>
          <label>Senha
            <input type="password" id="custLoginPassword" required autocomplete="current-password" placeholder="Sua senha">
          </label>
          <button type="button" class="cust-link-btn" id="custShowForgotBtn">Esqueci minha senha</button>
          <button type="submit" class="button" id="custLoginSubmit">Entrar</button>
          <div id="custPasskeyWrap" hidden>
            <div class="cust-divider">ou</div>
            <button type="button" class="cust-passkey-btn" id="custPasskeyLoginBtn">Entrar com Face ID / Biometria (Passkey)</button>
          </div>
        </form>

        <form id="custRegisterForm" class="cust-form-grid" hidden>
          <div class="cust-form-row-2">
            <label>Nome *
              <input type="text" id="custRegFirst" required autocomplete="given-name" placeholder="Maria">
            </label>
            <label>Sobrenome *
              <input type="text" id="custRegLast" required autocomplete="family-name" placeholder="Silva">
            </label>
          </div>
          <label>E-mail *
            <input type="email" id="custRegEmail" required autocomplete="email" placeholder="maria@exemplo.com">
          </label>
          <label>Senha (mínimo 8 caracteres) *
            <input type="password" id="custRegPass" required minlength="8" autocomplete="new-password" placeholder="••••••••">
          </label>
          <label class="cust-check">
            <input type="checkbox" id="custRegLgpd" required>
            <span>Concordo com os Termos de Uso e Política de Privacidade (LGPD) para criação do meu perfil.</span>
          </label>
          <label class="cust-check">
            <input type="checkbox" id="custRegMkt">
            <span>Quero receber recomendações de pratos, promoções e ofertas de compra coletiva.</span>
          </label>
          <button type="submit" class="button" id="custRegSubmit">Criar conta gratuita</button>
        </form>

        <form id="custForgotForm" class="cust-form-grid" hidden>
          <p class="cust-modal-sub" style="margin:0">Informe seu e-mail para enviarmos o link de redefinição.</p>
          <label>E-mail
            <input type="email" id="custForgotEmail" required autocomplete="email">
          </label>
          <button type="submit" class="button">Enviar link de redefinição</button>
          <button type="button" class="cust-link-btn" id="custBackToLoginBtn">← Voltar para o login</button>
        </form>
      </div>
    `;
    document.body.appendChild(modalEl);

    modalEl.querySelector('#custModalClose').onclick = () => closeModal(null);
    modalEl.addEventListener('click', ev => {
      if (ev.target === modalEl) closeModal(null);
    });

    const tabBtns = modalEl.querySelectorAll('.cust-tab-btn');
    tabBtns.forEach(btn => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });

    if (window.PublicKeyCredential) {
      modalEl.querySelector('#custPasskeyWrap').hidden = false;
    }

    modalEl.querySelector('#custShowForgotBtn').onclick = () => {
      clearModalAlert();
      modalEl.querySelector('#custLoginForm').hidden = true;
      modalEl.querySelector('#custRegisterForm').hidden = true;
      modalEl.querySelector('#custForgotForm').hidden = false;
      modalEl.querySelector('#custForgotEmail').value = modalEl.querySelector('#custLoginEmail').value || '';
    };

    modalEl.querySelector('#custBackToLoginBtn').onclick = () => switchTab('login');

    modalEl.querySelector('#custLoginForm').onsubmit = async ev => {
      ev.preventDefault();
      clearModalAlert();
      const btn = modalEl.querySelector('#custLoginSubmit');
      btn.disabled = true;
      try {
        const res = await fetch('/api/customer/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            email: modalEl.querySelector('#custLoginEmail').value.trim(),
            password: modalEl.querySelector('#custLoginPassword').value
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Falha ao entrar.');
        onAuthSuccess(data.account);
      } catch (err) {
        showModalAlert(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    };

    modalEl.querySelector('#custRegisterForm').onsubmit = async ev => {
      ev.preventDefault();
      clearModalAlert();
      const btn = modalEl.querySelector('#custRegSubmit');
      btn.disabled = true;
      try {
        const res = await fetch('/api/customer/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            first_name: modalEl.querySelector('#custRegFirst').value.trim(),
            last_name: modalEl.querySelector('#custRegLast').value.trim(),
            email: modalEl.querySelector('#custRegEmail').value.trim(),
            password: modalEl.querySelector('#custRegPass').value,
            lgpd_accepted: modalEl.querySelector('#custRegLgpd').checked,
            marketing_opt_in: modalEl.querySelector('#custRegMkt').checked
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Falha ao cadastrar.');
        onAuthSuccess(data.account);
      } catch (err) {
        showModalAlert(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    };

    modalEl.querySelector('#custForgotForm').onsubmit = async ev => {
      ev.preventDefault();
      clearModalAlert();
      try {
        const res = await fetch('/api/customer/auth/password/forgot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: modalEl.querySelector('#custForgotEmail').value.trim() })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Falha ao solicitar redefinição.');
        showModalAlert(data.message || 'Se o e-mail existir, enviamos as instruções.', 'success');
      } catch (err) {
        showModalAlert(err.message, 'error');
      }
    };

    modalEl.querySelector('#custPasskeyLoginBtn').onclick = async () => {
      clearModalAlert();
      try {
        const email = modalEl.querySelector('#custLoginEmail').value.trim();
        const optRes = await fetch('/api/customer/passkeys/login/options', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ email })
        });
        const optData = await optRes.json();
        if (!optRes.ok) throw new Error(optData.error || 'Falha ao iniciar Passkey.');
        const assertion = await webauthnGet(optData.options);
        const verRes = await fetch('/api/customer/passkeys/login/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ challenge_id: optData.challenge_id, response: assertion })
        });
        const verData = await verRes.json();
        if (!verRes.ok) throw new Error(verData.error || 'Passkey não reconhecida.');
        onAuthSuccess(verData.account);
      } catch (err) {
        if (err?.name === 'AbortError' || err?.name === 'NotAllowedError') {
          showModalAlert('Autenticação biométrica cancelada.', 'error');
        } else {
          showModalAlert(err.message || 'Não foi possível autenticar com Passkey.', 'error');
        }
      }
    };

    return modalEl;
  }

  function showModalAlert(msg, type = 'error') {
    const el = modalEl.querySelector('#custModalAlert');
    el.className = `cust-alert ${type}`;
    el.textContent = msg;
    el.hidden = false;
  }

  function clearModalAlert() {
    if (!modalEl) return;
    const el = modalEl.querySelector('#custModalAlert');
    el.hidden = true;
    el.textContent = '';
  }

  function switchTab(tab) {
    ensureModal();
    clearModalAlert();
    const isReg = tab === 'register';
    modalEl.querySelectorAll('.cust-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    modalEl.querySelector('#custLoginForm').hidden = isReg;
    modalEl.querySelector('#custRegisterForm').hidden = !isReg;
    modalEl.querySelector('#custForgotForm').hidden = true;
    modalEl.querySelector('#custModalTitle').textContent = isReg ? 'Criar conta' : 'Entrar na sua conta';
    modalEl.querySelector('#custModalSub').textContent = activePromptReason
      || (isReg ? 'Cadastro rápido: e-mail, nome, sobrenome e senha.' : 'Acesse reservas, favoritos, Modo Viagem e avisos.');
  }

  function openModal(tab = 'login', reason = '') {
    activePromptReason = reason || '';
    ensureModal();
    switchTab(tab);
    modalEl.hidden = false;
  }

  function closeModal(result) {
    if (modalEl) modalEl.hidden = true;
    activePromptReason = '';
    if (pendingResolve) {
      const fn = pendingResolve;
      pendingResolve = null;
      fn(result || null);
    }
  }

  function onAuthSuccess(account) {
    currentAccount = account || null;
    renderTopbarSlot();
    window.dispatchEvent(new CustomEvent('customer-auth:changed', { detail: currentAccount }));
    closeModal(currentAccount);
  }

  async function require(reason = 'Entre ou crie sua conta para continuar.') {
    if (currentAccount) return currentAccount;
    await refresh();
    if (currentAccount) return currentAccount;
    return new Promise(resolve => {
      pendingResolve = resolve;
      openModal('login', reason);
    });
  }

  // ---------------------------------------------------------------- PWA & Service Worker
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    });
  }
  window.addEventListener('beforeinstallprompt', ev => {
    ev.preventDefault();
    deferredInstallPrompt = ev;
    window.dispatchEvent(new CustomEvent('customer-pwa:installable'));
  });

  async function promptInstallPwa() {
    if (!deferredInstallPrompt) return { available: false };
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    return { available: true, outcome: choice?.outcome || 'dismissed' };
  }

  window.CustomerAuth = {
    getAccount: () => currentAccount,
    refresh,
    openModal,
    closeModal,
    require,
    logout,
    webauthnCreate,
    webauthnGet,
    canInstallPwa: () => Boolean(deferredInstallPrompt),
    promptInstallPwa
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { renderTopbarSlot(); refresh(); });
  } else {
    renderTopbarSlot();
    refresh();
  }
})();
