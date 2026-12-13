/**
 * Guard de acesso por nível de usuário para páginas administrativas e operacionais.
 * Lê `document.body.dataset.requiredRole`: 'master' | 'manager' | 'staff'.
 * Integra-se com `window.CustomerAuth` (/customer-auth.js).
 */
(function initRoleGuard() {
  if (typeof window === 'undefined' || window.RoleGuard) return;

  const STYLE_ID = 'roleGuardStyles';
  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      body.role-guard-checking > :not(#roleGuardOverlay):not(.cust-modal-backdrop),
      body.role-guard-blocked > :not(#roleGuardOverlay):not(.cust-modal-backdrop) {
        display: none !important;
      }
      #roleGuardOverlay {
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px 16px;
        background: var(--cream, #F7F3E9);
        color: var(--graphite, #2F2E2E);
        font-family: Inter, Arial, sans-serif;
      }
      #roleGuardOverlay[hidden] {
        display: none !important;
      }
      .rg-card {
        width: min(100%, 500px);
        background: #fffdf9;
        border: 1px solid var(--line, #ded8cb);
        border-radius: 20px;
        box-shadow: 0 18px 46px rgba(15, 42, 38, 0.12);
        padding: 32px 28px;
        display: grid;
        gap: 16px;
        text-align: left;
      }
      .rg-brand {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        color: var(--forest, #0F2A26);
        font-family: Montserrat, Arial, sans-serif;
        font-size: 18px;
        font-weight: 800;
        text-decoration: none;
      }
      .rg-brand-mark {
        color: var(--copper, #E67E22);
        font-size: 26px;
        line-height: 1;
      }
      .rg-eyebrow {
        margin: 0;
        color: var(--copper, #E67E22);
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 1.2px;
        text-transform: uppercase;
      }
      .rg-card h1 {
        margin: 0;
        font-family: Montserrat, Arial, sans-serif;
        font-size: 24px;
        color: var(--forest, #0F2A26);
      }
      .rg-desc {
        margin: 0;
        font-size: 14.5px;
        line-height: 1.55;
        color: var(--muted, #746f67);
      }
      .rg-account-box {
        background: #f6f1e6;
        border: 1px solid #e4dccb;
        border-radius: 12px;
        padding: 12px 14px;
        font-size: 13px;
        color: var(--forest, #0F2A26);
      }
      .rg-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-top: 4px;
      }
      .rg-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 42px;
        padding: 0 18px;
        border-radius: 11px;
        font: 700 14px/1 Inter, Arial, sans-serif;
        text-decoration: none;
        cursor: pointer;
        border: 0;
      }
      .rg-btn.primary {
        background: var(--copper, #E67E22);
        color: #fff;
      }
      .rg-btn.secondary {
        background: var(--forest, #0F2A26);
        color: #fff;
      }
      .rg-btn.ghost {
        background: transparent;
        color: var(--forest, #0F2A26);
        border: 1.5px solid var(--forest, #0F2A26);
      }
    `;
    document.head.appendChild(style);
  }

  function hasAccess(account, requiredRole) {
    if (!account) return false;
    if (requiredRole === 'master') return Boolean(account.is_master);
    if (requiredRole === 'manager') return Boolean(account.is_master || account.is_restaurant_manager);
    if (requiredRole === 'staff') return Boolean(account.is_master || account.is_restaurant_staff);
    return true;
  }

  function levelLabel(account) {
    if (!account) return 'Visitante';
    switch (account.access_level) {
      case 'master': return 'Master';
      case 'manager': return 'Gestor / Dono';
      case 'staff': return 'Equipe / Operação';
      case 'partner': return 'Parceiro';
      default: return 'Cliente';
    }
  }

  function requiredLabel(requiredRole) {
    if (requiredRole === 'master') return 'Master';
    if (requiredRole === 'manager') return 'Gestor / Dono ou Master';
    if (requiredRole === 'staff') return 'Equipe / Operação, Gestor / Dono ou Master';
    return 'Autorizado';
  }

  function escapeHtml(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function ensureOverlay() {
    let el = document.getElementById('roleGuardOverlay');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'roleGuardOverlay';
    el.hidden = true;
    document.body.prepend(el);
    return el;
  }

  function renderChecking() {
    ensureStyles();
    document.body.classList.add('role-guard-checking');
    document.body.classList.remove('role-guard-blocked');
    const overlay = ensureOverlay();
    overlay.hidden = false;
    overlay.innerHTML = `
      <div class="rg-card">
        <a class="rg-brand" href="/principal.html"><span class="rg-brand-mark">⌖</span><span>Booking RESTAURANTES</span></a>
        <p class="rg-eyebrow">VERIFICANDO ACESSO</p>
        <h1>Validando permissões...</h1>
        <p class="rg-desc">Aguarde um instante enquanto confirmamos seu nível de acesso.</p>
      </div>
    `;
  }

  function renderBlocked(account, requiredRole) {
    ensureStyles();
    document.body.classList.remove('role-guard-checking');
    document.body.classList.add('role-guard-blocked');
    const overlay = ensureOverlay();
    overlay.hidden = false;

    if (!account) {
      overlay.innerHTML = `
        <div class="rg-card">
          <a class="rg-brand" href="/principal.html"><span class="rg-brand-mark">⌖</span><span>Booking RESTAURANTES</span></a>
          <p class="rg-eyebrow">ÁREA RESTRITA</p>
          <h1>Autenticação necessária</h1>
          <p class="rg-desc">Esta tela é exclusiva para usuários com nível <strong>${escapeHtml(requiredLabel(requiredRole))}</strong>. Entre com sua conta autorizada para continuar.</p>
          <div class="rg-actions">
            <button type="button" class="rg-btn primary" id="rgLoginBtn">Entrar na conta</button>
            <a class="rg-btn ghost" href="/principal.html">Voltar à busca</a>
          </div>
        </div>
      `;
      overlay.querySelector('#rgLoginBtn').onclick = () => {
        window.CustomerAuth?.openModal('login', `Entre com uma conta de nível ${requiredLabel(requiredRole)}.`);
      };
      return;
    }

    overlay.innerHTML = `
      <div class="rg-card">
        <a class="rg-brand" href="/principal.html"><span class="rg-brand-mark">⌖</span><span>Booking RESTAURANTES</span></a>
        <p class="rg-eyebrow">ACESSO RESTRITO</p>
        <h1>Permissão insuficiente</h1>
        <p class="rg-desc">Esta área exige nível <strong>${escapeHtml(requiredLabel(requiredRole))}</strong>.</p>
        <div class="rg-account-box">
          Conectado como <strong>${escapeHtml(account.email)}</strong><br>
          Nível atual: <strong>${escapeHtml(levelLabel(account))}</strong>
        </div>
        <div class="rg-actions">
          <button type="button" class="rg-btn primary" id="rgSwitchBtn">Trocar de conta</button>
          <a class="rg-btn secondary" href="/cadastro-restaurante.html">Cadastrar meu restaurante</a>
          <a class="rg-btn ghost" href="/principal.html">Voltar à busca</a>
        </div>
      </div>
    `;
    overlay.querySelector('#rgSwitchBtn').onclick = async () => {
      await window.CustomerAuth?.logout();
      window.CustomerAuth?.openModal('login', `Entre com uma conta de nível ${requiredLabel(requiredRole)}.`);
    };
  }

  function unlock(account) {
    document.body.classList.remove('role-guard-checking', 'role-guard-blocked');
    const overlay = document.getElementById('roleGuardOverlay');
    if (overlay) overlay.hidden = true;
    window.dispatchEvent(new CustomEvent('role-guard:authorized', { detail: account }));
  }

  async function evaluate(knownAccount) {
    const requiredRole = document.body?.dataset?.requiredRole;
    if (!requiredRole) return;
    let account = knownAccount;
    if (account === undefined) {
      account = window.CustomerAuth?.getAccount?.() || null;
      if (!account && window.CustomerAuth?.refresh) {
        account = await window.CustomerAuth.refresh();
      } else if (!account) {
        try {
          const res = await fetch('/api/customer/me', { credentials: 'same-origin' });
          if (res.ok) account = (await res.json()).account || null;
        } catch {
          account = null;
        }
      }
    }
    if (hasAccess(account, requiredRole)) {
      unlock(account);
    } else {
      renderBlocked(account, requiredRole);
    }
  }

  window.RoleGuard = {
    hasAccess,
    evaluate
  };

  window.addEventListener('customer-auth:changed', ev => {
    evaluate(ev.detail || null);
  });

  function boot() {
    const requiredRole = document.body?.dataset?.requiredRole;
    if (!requiredRole) return;
    renderChecking();
    if (window.CustomerAuth?.refresh) {
      window.CustomerAuth.refresh().then(acc => evaluate(acc));
    } else {
      evaluate(undefined);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
