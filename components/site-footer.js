/**
 * Componente reutilizável de rodapé institucional padrão — Booking Restaurantes.
 */
(function initSiteFooter() {
  if (typeof window === 'undefined') return;

  const ICONS = {
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    map: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
    user: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
    store: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10h18"/><path d="M5 10V7l2-3h10l2 3v3"/><path d="M6 10v10h12V10"/><path d="M10 20v-5h4v5"/></svg>',
    truck: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 4h14v12H1z"/><path d="M15 8h4l4 4v4h-8V8z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>',
    bike: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M6 17h4l3-7h4l1 4"/><path d="M13 10h-3l-2 4"/></svg>'
  };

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

  function renderFooter() {
    const host = ensureFooterHost();
    if (!host) return;

    host.innerHTML = `
      <div class="site-footer-inner">
        <div class="site-footer-top">
          <div class="footer-brand-col">
            <a class="footer-brand" href="/principal.html">
              <span class="brand-mark">⌖</span>
              <span>Booking <small>RESTAURANTES</small></span>
            </a>
            <p class="footer-tagline">Sabores que aproximam. Descubra restaurantes, acompanhe o movimento em tempo real e reserve sua mesa em segundos.</p>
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

        <div class="site-footer-bottom">
          <span>Booking Restaurantes © ${new Date().getFullYear()} · Plataforma de Reservas &amp; Operação Gastronômica</span>
          <span>Experiência do Cliente &amp; Ecossistema de Parceiros</span>
        </div>
      </div>
    `;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', renderFooter);
  } else {
    renderFooter();
  }
})();
