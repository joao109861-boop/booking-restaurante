/**
 * Componente reutilizável de rodapé institucional com visibilidade progressiva por nível de usuário.
 * Níveis: Visitante (guest), Cliente (customer), Parceiro (partner), Equipe (staff), Gestor/Dono (manager), Master (master).
 */
(function initSiteFooter() {
  if (typeof window === 'undefined') return;

  const ICONS = {
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    map: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
    user: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
    store: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10h18"/><path d="M5 10V7l2-3h10l2 3v3"/><path d="M6 10v10h12V10"/><path d="M10 20v-5h4v5"/></svg>',
    truck: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 4h14v12H1z"/><path d="M15 8h4l4 4v4h-8V8z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>',
    bike: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M6 17h4l3-7h4l1 4"/><path d="M13 10h-3l-2 4"/></svg>',
    edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6"/><path d="M8 13h8M8 17h5"/></svg>',
    pulse: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg>',
    partners: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    reception: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18h16"/><path d="M6 18a6 6 0 0 1 12 0"/><path d="M12 12V9"/><path d="M10 9h4"/><path d="M3 21h18"/></svg>',
    kds: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/><path d="M7 9h4M7 13h6"/></svg>',
    waiter: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6a4 4 0 0 1 4 4H8a4 4 0 0 1 4-4Z"/><path d="M4 10h16"/><path d="M6 14h12l-1 6H7l-1-6Z"/></svg>',
    shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5l-8-3Z"/><path d="m9 12 2 2 4-4"/></svg>',
    grid: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>'
  };

  function levelLabel(account) {
    if (!account) return '';
    switch (account.access_level) {
      case 'master': return 'Nível Master';
      case 'manager': return 'Gestor / Dono';
      case 'staff': return 'Equipe / Operação';
      case 'partner': return 'Parceiro';
      default: return 'Cliente';
    }
  }

  function buildAdminLinks(account) {
    if (!account) return [];
    const items = [];
    const seen = new Set();
    const push = item => {
      if (seen.has(item.href)) return;
      seen.add(item.href);
      items.push(item);
    };

    if (account.is_master || account.is_restaurant_manager) {
      push({ label: 'Cadastro', href: '/index.html', icon: ICONS.edit });
      push({ label: 'Pulse Operação', href: '/pulse-operacao.html', icon: ICONS.pulse });
      push({ label: 'Fornecedores & Entregadores', href: '/fornecedores.html', icon: ICONS.partners });
    }

    if (account.is_master || account.is_restaurant_staff) {
      push({ label: 'Recepção', href: '/recepcao.html', icon: ICONS.reception });
      push({ label: 'KDS Cozinha', href: '/kds.html', icon: ICONS.kds });
      push({ label: 'Terminal do Garçom', href: '/garcom.html', icon: ICONS.waiter });
    }

    if (account.supplier_id || account.is_master) {
      push({ label: 'Portal do Fornecedor', href: '/fornecedor-portal.html', icon: ICONS.truck });
    }

    if (account.courier_id || account.is_master) {
      push({ label: 'Portal do Entregador', href: '/entregador.html', icon: ICONS.bike });
    }

    if (account.is_master) {
      push({
        label: 'Aprovações Master',
        href: '/index.html#aprovacoes',
        icon: ICONS.shield,
        accent: true,
        badge: Number(account.pending_applications_count || 0)
      });
      push({ label: 'Central de Telas', href: '/home.html', icon: ICONS.grid });
    }

    return items;
  }

  function ensureFooterHost() {
    let host = document.getElementById('siteFooter');
    if (host) return host;
    host = document.createElement('footer');
    host.id = 'siteFooter';
    host.className = 'site-footer';
    host.setAttribute('aria-label', 'Rodapé institucional');
    const bottomNav = document.querySelector('.bottom-nav');
    if (bottomNav && bottomNav.parentNode) {
      bottomNav.parentNode.insertBefore(host, bottomNav);
    } else {
      document.body.appendChild(host);
    }
    return host;
  }

  function renderFooter(account) {
    const host = ensureFooterHost();
    if (!host) return;

    const adminItems = buildAdminLinks(account);
    const levelText = levelLabel(account);

    host.innerHTML = `
      <div class="site-footer-inner">
        <div class="site-footer-top">
          <div class="footer-brand-col">
            <a class="footer-brand" href="/principal.html">
              <span class="brand-mark">⌖</span>
              <span>Booking <small>RESTAURANTES</small></span>
            </a>
            <p class="footer-tagline">Sabores que aproximam. Descubra restaurantes, acompanhe o movimento em tempo real e reserve sua mesa em segundos.</p>
            ${levelText ? `<span class="footer-level-pill">${levelText}</span>` : ''}
          </div>

          <div>
            <h3 class="footer-col-title">Explorar</h3>
            <ul class="footer-link-list">
              <li><a class="footer-link" href="/principal.html">${ICONS.search}<span>Buscar Restaurantes</span></a></li>
              <li><a class="footer-link" href="/principal.html#mapSection">${ICONS.map}<span>Mapa de Restaurantes</span></a></li>
              <li><a class="footer-link" href="/conta.html">${ICONS.user}<span>Minha Conta</span></a></li>
            </ul>
          </div>

          <div>
            <h3 class="footer-col-title">Para Restaurantes &amp; Parceiros</h3>
            <ul class="footer-link-list">
              <li>
                <a class="footer-partner-cta" href="/cadastro-restaurante.html">
                  <span class="footer-partner-cta-left">${ICONS.store}<span>Cadastro Restaurante</span></span>
                  <span class="arrow" aria-hidden="true">→</span>
                </a>
              </li>
              <li>
                <a class="footer-partner-cta" href="/fornecedor-portal.html">
                  <span class="footer-partner-cta-left">${ICONS.truck}<span>Cadastro Fornecedores</span></span>
                  <span class="arrow" aria-hidden="true">→</span>
                </a>
              </li>
              <li>
                <a class="footer-partner-cta" href="/entregador.html">
                  <span class="footer-partner-cta-left">${ICONS.bike}<span>Cadastro Entregadores</span></span>
                  <span class="arrow" aria-hidden="true">→</span>
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div class="site-footer-admin" ${adminItems.length ? '' : 'hidden'}>
          <div class="footer-admin-head">
            <p class="footer-admin-eyebrow">Gestão &amp; Operação</p>
            ${levelText ? `<span class="footer-level-pill">${levelText}</span>` : ''}
          </div>
          <div class="footer-admin-actions">
            ${adminItems.map(item => `
              <a class="footer-admin-btn${item.accent ? ' accent' : ''}" href="${item.href}">
                ${item.icon}
                <span>${item.label}</span>
                ${item.badge > 0 ? `<span class="footer-admin-badge">${item.badge}</span>` : ''}
              </a>
            `).join('')}
          </div>
        </div>

        <div class="site-footer-bottom">
          <span>Booking Restaurantes © ${new Date().getFullYear()} · Plataforma de Reservas &amp; Operação Gastronômica</span>
          <span>Experiência do Cliente &amp; Ecossistema de Parceiros</span>
        </div>
      </div>
    `;
  }

  function init() {
    renderFooter(window.CustomerAuth?.getAccount?.() || null);
  }

  window.addEventListener('customer-auth:changed', ev => {
    renderFooter(ev.detail || null);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
