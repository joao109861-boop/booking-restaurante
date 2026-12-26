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
  const LAST_EMAIL_KEY = 'booking_last_login_email';
  const promptDismissKey = userId => `booking_face_prompt_dismissed_${userId}`;

  let faceApiPromise = null;
  let faceStream = null;
  let faceScanTimer = null;
  let faceSessionSeq = 0;
  let faceMode = null; // 'login' | 'enroll'
  let faceActiveEmail = '';
  let faceActiveChallengeId = null;
  let faceEnrollOnSuccess = null;
  let faceCloseTimer = null;

  function loadFaceApi() {
    if (window.faceapi && window.faceapi.nets?.faceRecognitionNet?.isLoaded) {
      return Promise.resolve(window.faceapi);
    }
    if (!faceApiPromise) {
      faceApiPromise = (async () => {
        if (!window.faceapi) {
          await new Promise((resolve, reject) => {
            const existing = document.querySelector('script[data-face-api="1"]');
            if (existing) {
              existing.addEventListener('load', () => resolve(), { once: true });
              existing.addEventListener('error', () => reject(new Error('Falha ao carregar o motor de reconhecimento facial.')), { once: true });
              return;
            }
            const s = document.createElement('script');
            s.src = '/vendor/face-api.js';
            s.async = true;
            s.dataset.faceApi = '1';
            s.onload = () => resolve();
            s.onerror = () => reject(new Error('Falha ao carregar o motor de reconhecimento facial (/vendor/face-api.js).'));
            document.head.appendChild(s);
          });
        }
        const api = window.faceapi;
        if (!api) throw new Error('Motor de reconhecimento facial indisponível.');
        await Promise.all([
          api.nets.tinyFaceDetector.isLoaded ? Promise.resolve() : api.nets.tinyFaceDetector.loadFromUri('/models'),
          api.nets.faceLandmark68TinyNet.isLoaded ? Promise.resolve() : api.nets.faceLandmark68TinyNet.loadFromUri('/models'),
          api.nets.faceRecognitionNet.isLoaded ? Promise.resolve() : api.nets.faceRecognitionNet.loadFromUri('/models')
        ]);
        return api;
      })().catch(err => {
        faceApiPromise = null;
        throw err;
      });
    }
    return faceApiPromise;
  }

  function stopFaceCamera() {
    faceSessionSeq += 1;
    if (faceScanTimer) {
      clearTimeout(faceScanTimer);
      faceScanTimer = null;
    }
    if (faceCloseTimer) {
      clearTimeout(faceCloseTimer);
      faceCloseTimer = null;
    }
    if (faceStream) {
      try {
        faceStream.getTracks().forEach(t => t.stop());
      } catch {}
      faceStream = null;
    }
    const video = modalEl?.querySelector('#custFaceVideo');
    if (video) {
      try {
        video.pause();
        video.srcObject = null;
      } catch {}
    }
  }

  function rememberLoginEmail(email) {
    try {
      const clean = String(email || '').trim().toLowerCase();
      if (clean) localStorage.setItem(LAST_EMAIL_KEY, clean);
    } catch {}
  }

  function getRememberedEmail() {
    try {
      return localStorage.getItem(LAST_EMAIL_KEY) || '';
    } catch {
      return '';
    }
  }

  function isFacePromptDismissed(userId) {
    if (!userId) return true;
    try {
      return localStorage.getItem(promptDismissKey(userId)) === '1';
    } catch {
      return false;
    }
  }

  function dismissFacePromptForever(userId) {
    if (!userId) return;
    try {
      localStorage.setItem(promptDismissKey(userId), '1');
    } catch {}
  }

  function formatCameraError(err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Permissão da câmera negada. Libere o acesso à câmera no navegador e tente novamente.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Nenhuma câmera encontrada neste dispositivo.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'A câmera está em uso por outro aplicativo. Feche-o e tente novamente.';
    }
    if (name === 'SecurityError') {
      return 'O acesso à câmera exige conexão segura (HTTPS ou localhost).';
    }
    return err?.message || 'Não foi possível abrir a câmera.';
  }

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
          <div id="custFaceLoginWrap">
            <div class="cust-divider">ou</div>
            <button type="button" class="cust-passkey-btn" id="custFaceLoginBtn">Entrar com Reconhecimento Facial</button>
          </div>
        </form>

        <div id="custFaceInviteView" class="cust-face-invite-box" hidden>
          <p class="cust-face-invite-text">
            Entre nas próximas visitas em segundos usando apenas a câmera do seu celular ou computador.
          </p>
          <p class="cust-face-privacy-note">
            <strong>Privacidade (LGPD):</strong> nenhuma foto é enviada ou salva. Guardamos apenas um vetor numérico criptográfico de 128 dimensões para comparação 1:1 com o seu e-mail.
          </p>
          <label class="cust-check cust-face-lgpd-label">
            <input type="checkbox" id="custFaceLgpdCheck">
            <span>Autorizo o uso da minha biometria facial exclusivamente para login na minha conta (LGPD).</span>
          </label>
          <div class="cust-face-invite-actions">
            <button type="button" class="button" id="custFaceStartEnrollBtn">Ativar com a câmera</button>
            <button type="button" class="cust-passkey-btn" id="custFaceSkipEnrollBtn">Agora não</button>
          </div>
          <button type="button" class="cust-link-btn" id="custFaceDismissForeverBtn">Não perguntar novamente</button>
        </div>

        <div id="custFaceCameraView" class="cust-face-camera-view" hidden>
          <div class="cust-face-stage" id="custFaceStage" data-state="idle">
            <video id="custFaceVideo" playsinline muted autoplay></video>
            <div class="cust-face-oval" aria-hidden="true"></div>
          </div>
          <div id="custFaceSteps" class="cust-face-steps" hidden>
            <span class="cust-face-step" data-step="1">Amostra 1/3</span>
            <span class="cust-face-step" data-step="2">Amostra 2/3</span>
            <span class="cust-face-step" data-step="3">Amostra 3/3</span>
          </div>
          <p id="custFaceStatus" class="cust-face-status">Preparando câmera...</p>
          <div class="cust-face-camera-actions">
            <button type="button" class="button" id="custFaceRetryBtn" hidden>Tentar novamente</button>
            <button type="button" class="cust-passkey-btn" id="custFaceCancelBtn">Voltar / Usar senha</button>
          </div>
        </div>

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

    modalEl.querySelector('#custModalClose').onclick = () => closeModal(currentAccount && !modalEl.querySelector('#custFaceInviteView').hidden ? currentAccount : null);
    modalEl.addEventListener('click', ev => {
      if (ev.target === modalEl) {
        const isPostLogin = !modalEl.querySelector('#custFaceInviteView').hidden;
        closeModal(isPostLogin ? currentAccount : null);
      }
    });

    const tabBtns = modalEl.querySelectorAll('.cust-tab-btn');
    tabBtns.forEach(btn => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });

    modalEl.querySelector('#custShowForgotBtn').onclick = () => {
      stopFaceCamera();
      clearModalAlert();
      showModalView('forgot');
      modalEl.querySelector('#custForgotEmail').value = modalEl.querySelector('#custLoginEmail').value || '';
    };

    modalEl.querySelector('#custBackToLoginBtn').onclick = () => switchTab('login');

    modalEl.querySelector('#custLoginForm').onsubmit = async ev => {
      ev.preventDefault();
      clearModalAlert();
      const btn = modalEl.querySelector('#custLoginSubmit');
      const email = modalEl.querySelector('#custLoginEmail').value.trim();
      btn.disabled = true;
      try {
        const res = await fetch('/api/customer/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            email,
            password: modalEl.querySelector('#custLoginPassword').value
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Falha ao entrar.');
        rememberLoginEmail(email);
        onAuthSuccess(data.account, { faceRecognitionEnabled: Boolean(data.face_recognition_enabled) });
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
      const email = modalEl.querySelector('#custRegEmail').value.trim();
      btn.disabled = true;
      try {
        const res = await fetch('/api/customer/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            first_name: modalEl.querySelector('#custRegFirst').value.trim(),
            last_name: modalEl.querySelector('#custRegLast').value.trim(),
            email,
            password: modalEl.querySelector('#custRegPass').value,
            lgpd_accepted: modalEl.querySelector('#custRegLgpd').checked,
            marketing_opt_in: modalEl.querySelector('#custRegMkt').checked
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Falha ao cadastrar.');
        rememberLoginEmail(email);
        onAuthSuccess(data.account, { faceRecognitionEnabled: Boolean(data.face_recognition_enabled) });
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

    modalEl.querySelector('#custFaceLoginBtn').onclick = () => {
      startFaceLoginFlow();
    };

    modalEl.querySelector('#custFaceStartEnrollBtn').onclick = () => {
      clearModalAlert();
      const lgpd = modalEl.querySelector('#custFaceLgpdCheck');
      if (!lgpd.checked) {
        showModalAlert('Marque a autorização LGPD biométrica antes de abrir a câmera.', 'error');
        return;
      }
      startFaceEnrollFlow();
    };

    modalEl.querySelector('#custFaceSkipEnrollBtn').onclick = () => {
      stopFaceCamera();
      closeModal(currentAccount);
    };

    modalEl.querySelector('#custFaceDismissForeverBtn').onclick = () => {
      if (currentAccount?.user_id) dismissFacePromptForever(currentAccount.user_id);
      stopFaceCamera();
      closeModal(currentAccount);
    };

    modalEl.querySelector('#custFaceRetryBtn').onclick = () => {
      if (faceMode === 'enroll') {
        startFaceEnrollFlow();
      } else {
        startFaceLoginFlow();
      }
    };

    modalEl.querySelector('#custFaceCancelBtn').onclick = () => {
      const wasEnroll = faceMode === 'enroll';
      stopFaceCamera();
      clearModalAlert();
      if (wasEnroll) {
        if (currentAccount && !faceEnrollOnSuccess) {
          closeModal(currentAccount);
        } else {
          showFaceInviteView();
        }
      } else {
        switchTab('login');
      }
    };

    return modalEl;
  }

  function showModalView(view) {
    ensureModal();
    const tabs = modalEl.querySelector('.cust-tabs');
    tabs.hidden = !(view === 'login' || view === 'register');
    modalEl.querySelector('#custLoginForm').hidden = view !== 'login';
    modalEl.querySelector('#custRegisterForm').hidden = view !== 'register';
    modalEl.querySelector('#custForgotForm').hidden = view !== 'forgot';
    modalEl.querySelector('#custFaceInviteView').hidden = view !== 'face-invite';
    modalEl.querySelector('#custFaceCameraView').hidden = view !== 'face-camera';
  }

  function setFaceCameraUi({ state = 'idle', status = '', showRetry = false, isEnroll = false, samplesDone = 0 } = {}) {
    const stage = modalEl.querySelector('#custFaceStage');
    stage.dataset.state = state;
    modalEl.querySelector('#custFaceStatus').textContent = status;
    modalEl.querySelector('#custFaceRetryBtn').hidden = !showRetry;
    modalEl.querySelector('#custFaceCancelBtn').textContent = isEnroll ? 'Cancelar' : 'Voltar / Usar senha';
    const stepsWrap = modalEl.querySelector('#custFaceSteps');
    stepsWrap.hidden = !isEnroll;
    if (isEnroll) {
      stepsWrap.querySelectorAll('.cust-face-step').forEach(el => {
        const idx = Number(el.dataset.step);
        el.classList.toggle('done', idx <= samplesDone);
      });
    }
  }

  function showFaceInviteView({ isStandalone = false } = {}) {
    ensureModal();
    stopFaceCamera();
    clearModalAlert();
    showModalView('face-invite');
    modalEl.querySelector('#custModalTitle').textContent = 'Ativar Reconhecimento Facial?';
    modalEl.querySelector('#custModalSub').textContent = 'Proteja e agilize seus próximos acessos com a câmera.';
    modalEl.querySelector('#custFaceLgpdCheck').checked = false;
    modalEl.querySelector('#custFaceSkipEnrollBtn').textContent = isStandalone ? 'Cancelar' : 'Agora não';
    modalEl.querySelector('#custFaceDismissForeverBtn').hidden = isStandalone;
    modalEl.hidden = false;
  }

  async function openStreamAndLoadModels(seq) {
    const api = await loadFaceApi();
    if (seq !== faceSessionSeq) return null;
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false
    });
    if (seq !== faceSessionSeq) {
      stream.getTracks().forEach(t => t.stop());
      return null;
    }
    faceStream = stream;
    const video = modalEl.querySelector('#custFaceVideo');
    video.srcObject = stream;
    await video.play();
    return { api, video };
  }

  async function startFaceLoginFlow() {
    ensureModal();
    clearModalAlert();
    const emailInput = modalEl.querySelector('#custLoginEmail');
    const email = (emailInput.value || faceActiveEmail || '').trim();
    if (!email) {
      showModalView('login');
      showModalAlert('Digite seu e-mail acima antes de abrir a câmera.', 'error');
      emailInput.focus();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showModalAlert('Câmera indisponível neste navegador (verifique se está em HTTPS).', 'error');
      return;
    }

    faceMode = 'login';
    faceActiveEmail = email;
    rememberLoginEmail(email);

    let startData;
    try {
      const startRes = await fetch('/api/customer/face/login/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ email })
      });
      startData = await startRes.json();
      if (!startRes.ok) {
        showModalAlert(startData.error || 'Não foi possível iniciar o reconhecimento facial.', 'error');
        return;
      }
    } catch (err) {
      showModalAlert(err.message || 'Falha de conexão ao iniciar o reconhecimento facial.', 'error');
      return;
    }

    faceActiveChallengeId = startData.challenge_id;
    stopFaceCamera();
    const seq = faceSessionSeq;
    showModalView('face-camera');
    modalEl.querySelector('#custModalTitle').textContent = 'Reconhecimento Facial';
    modalEl.querySelector('#custModalSub').textContent = `Validando conta: ${email}`;
    setFaceCameraUi({ state: 'idle', status: 'Carregando modelos e abrindo câmera...', showRetry: false, isEnroll: false });

    try {
      const ready = await openStreamAndLoadModels(seq);
      if (!ready || seq !== faceSessionSeq) return;
      const { api, video } = ready;
      const detectorOpts = new api.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
      setFaceCameraUi({ state: 'scanning', status: 'Posicione seu rosto dentro do contorno...', showRetry: false, isEnroll: false });

      const scanOnce = async () => {
        if (seq !== faceSessionSeq) return;
        try {
          if (video.readyState < 2) {
            faceScanTimer = setTimeout(scanOnce, 250);
            return;
          }
          const detections = await api.detectAllFaces(video, detectorOpts).withFaceLandmarks(true).withFaceDescriptors();
          if (seq !== faceSessionSeq) return;

          if (!detections || detections.length === 0) {
            setFaceCameraUi({ state: 'scanning', status: 'Posicione seu rosto dentro do contorno...', isEnroll: false });
            faceScanTimer = setTimeout(scanOnce, 350);
            return;
          }
          if (detections.length > 1) {
            setFaceCameraUi({ state: 'error', status: 'Mantenha apenas 1 rosto visível na câmera.', isEnroll: false });
            faceScanTimer = setTimeout(scanOnce, 450);
            return;
          }

          const descriptor = Array.from(detections[0].descriptor);
          stopFaceCamera();
          setFaceCameraUi({ state: 'detected', status: 'Verificando identidade...', isEnroll: false });

          const verRes = await fetch('/api/customer/face/login/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ challenge_id: faceActiveChallengeId, descriptor })
          });
          const verData = await verRes.json();
          if (!verRes.ok) {
            setFaceCameraUi({ state: 'error', status: verData.error || 'Rosto não reconhecido.', showRetry: true, isEnroll: false });
            showModalAlert(verData.error || 'Rosto não reconhecido.', 'error');
            return;
          }

          rememberLoginEmail(email);
          setFaceCameraUi({ state: 'success', status: 'Rosto confirmado! Entrando...', isEnroll: false });
          onAuthSuccess(verData.account, { faceRecognitionEnabled: true, skipFacePrompt: true });
        } catch (err) {
          stopFaceCamera();
          const msg = err?.message || 'Erro durante a leitura facial.';
          setFaceCameraUi({ state: 'error', status: msg, showRetry: true, isEnroll: false });
          showModalAlert(msg, 'error');
        }
      };

      faceScanTimer = setTimeout(scanOnce, 300);
    } catch (err) {
      stopFaceCamera();
      const msg = formatCameraError(err);
      setFaceCameraUi({ state: 'error', status: msg, showRetry: true, isEnroll: false });
      showModalAlert(msg, 'error');
    }
  }

  async function startFaceEnrollFlow() {
    ensureModal();
    clearModalAlert();
    if (!navigator.mediaDevices?.getUserMedia) {
      showModalAlert('Câmera indisponível neste navegador (verifique se está em HTTPS).', 'error');
      return;
    }

    faceMode = 'enroll';
    stopFaceCamera();
    const seq = faceSessionSeq;
    showModalView('face-camera');
    modalEl.querySelector('#custModalTitle').textContent = 'Cadastrar Rosto';
    modalEl.querySelector('#custModalSub').textContent = 'Centralize o rosto no contorno. Capturaremos 3 leituras rápidas.';
    setFaceCameraUi({ state: 'idle', status: 'Carregando modelos e abrindo câmera...', showRetry: false, isEnroll: true, samplesDone: 0 });

    try {
      const ready = await openStreamAndLoadModels(seq);
      if (!ready || seq !== faceSessionSeq) return;
      const { api, video } = ready;
      const detectorOpts = new api.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
      const samples = [];
      let lastCaptureAt = 0;
      setFaceCameraUi({ state: 'scanning', status: 'Posicione seu rosto dentro do contorno...', isEnroll: true, samplesDone: 0 });

      const scanEnroll = async () => {
        if (seq !== faceSessionSeq) return;
        try {
          if (video.readyState < 2) {
            faceScanTimer = setTimeout(scanEnroll, 250);
            return;
          }
          const detections = await api.detectAllFaces(video, detectorOpts).withFaceLandmarks(true).withFaceDescriptors();
          if (seq !== faceSessionSeq) return;

          if (!detections || detections.length === 0) {
            setFaceCameraUi({ state: 'scanning', status: `Posicione seu rosto dentro do contorno... (${samples.length}/3)`, isEnroll: true, samplesDone: samples.length });
            faceScanTimer = setTimeout(scanEnroll, 350);
            return;
          }
          if (detections.length > 1) {
            setFaceCameraUi({ state: 'error', status: 'Mantenha apenas 1 rosto visível na câmera.', isEnroll: true, samplesDone: samples.length });
            faceScanTimer = setTimeout(scanEnroll, 450);
            return;
          }

          const now = Date.now();
          if (samples.length > 0 && now - lastCaptureAt < 500) {
            faceScanTimer = setTimeout(scanEnroll, 200);
            return;
          }

          samples.push(Array.from(detections[0].descriptor));
          lastCaptureAt = now;
          setFaceCameraUi({
            state: 'detected',
            status: samples.length < 3 ? `Capturando amostra ${samples.length + 1} de 3... mantenha o rosto parado.` : 'Salvando leitura facial...',
            isEnroll: true,
            samplesDone: samples.length
          });

          if (samples.length < 3) {
            faceScanTimer = setTimeout(scanEnroll, 550);
            return;
          }

          stopFaceCamera();
          const res = await fetch('/api/customer/face/enroll', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({
              descriptors: samples,
              lgpd_accepted: true,
              device_label: navigator.platform || 'Câmera do navegador'
            })
          });
          const data = await res.json();
          if (!res.ok) {
            setFaceCameraUi({ state: 'error', status: data.error || 'Falha ao cadastrar rosto.', showRetry: true, isEnroll: true, samplesDone: 0 });
            showModalAlert(data.error || 'Falha ao cadastrar rosto.', 'error');
            return;
          }

          setFaceCameraUi({ state: 'success', status: 'Reconhecimento Facial ativado com sucesso!', isEnroll: true, samplesDone: 3 });
          showModalAlert('Reconhecimento Facial ativado! Nas próximas vezes, informe seu e-mail e clique em "Entrar com Reconhecimento Facial".', 'success');
          if (typeof faceEnrollOnSuccess === 'function') {
            const cb = faceEnrollOnSuccess;
            faceEnrollOnSuccess = null;
            try { await cb(data.face_recognition); } catch {}
          }
          faceCloseTimer = setTimeout(() => {
            closeModal(currentAccount);
          }, 1100);
        } catch (err) {
          stopFaceCamera();
          const msg = err?.message || 'Erro durante o cadastro facial.';
          setFaceCameraUi({ state: 'error', status: msg, showRetry: true, isEnroll: true, samplesDone: 0 });
          showModalAlert(msg, 'error');
        }
      };

      faceScanTimer = setTimeout(scanEnroll, 350);
    } catch (err) {
      stopFaceCamera();
      const msg = formatCameraError(err);
      setFaceCameraUi({ state: 'error', status: msg, showRetry: true, isEnroll: true, samplesDone: 0 });
      showModalAlert(msg, 'error');
    }
  }

  function openFaceEnrollModal({ onSuccess } = {}) {
    faceEnrollOnSuccess = typeof onSuccess === 'function' ? onSuccess : null;
    showFaceInviteView({ isStandalone: true });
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
    stopFaceCamera();
    clearModalAlert();
    const isReg = tab === 'register';
    modalEl.querySelectorAll('.cust-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    showModalView(isReg ? 'register' : 'login');
    if (!isReg) {
      const loginEmail = modalEl.querySelector('#custLoginEmail');
      if (loginEmail && !loginEmail.value) loginEmail.value = getRememberedEmail();
    }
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
    stopFaceCamera();
    faceEnrollOnSuccess = null;
    if (modalEl) modalEl.hidden = true;
    activePromptReason = '';
    if (pendingResolve) {
      const fn = pendingResolve;
      pendingResolve = null;
      fn(result || null);
    }
  }

  function onAuthSuccess(account, { faceRecognitionEnabled = true, skipFacePrompt = false } = {}) {
    currentAccount = account || null;
    renderTopbarSlot();
    window.dispatchEvent(new CustomEvent('customer-auth:changed', { detail: currentAccount }));
    const canOfferFace = !skipFacePrompt
      && !faceRecognitionEnabled
      && Boolean(currentAccount?.user_id)
      && Boolean(navigator.mediaDevices?.getUserMedia)
      && !isFacePromptDismissed(currentAccount.user_id);
    if (canOfferFace) {
      faceEnrollOnSuccess = null;
      showFaceInviteView({ isStandalone: false });
      return;
    }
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
    openFaceEnrollModal,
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
