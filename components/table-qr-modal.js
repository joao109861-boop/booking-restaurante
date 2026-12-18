/**
 * Componente compartilhado: Modal "Mostrar QR" da Mesa (Cadastro e Recepção).
 * Exibe QR permanente de pareamento, status do tablet vinculado,
 * desvinculação remota e aprovação de substituição de dispositivo.
 */
(function initTableQrModal() {
  if (typeof window === 'undefined' || window.TableQrModal) return;

  const state = {
    restaurantId: null,
    tableId: null,
    restaurantName: '',
    tableCode: '',
    onChanged: null,
    pollTimer: null,
    data: null,
    feedback: null
  };

  function esc(val) {
    return String(val ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(String(iso).replace(' ', 'T') + (String(iso).includes('Z') ? '' : 'Z'));
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  }

  function ensureModal() {
    let modal = document.getElementById('tableQrModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'tableQrModal';
    modal.className = 'tqr-modal';
    modal.hidden = true;
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'tqrModalTitle');
    modal.innerHTML = `
      <div class="tqr-backdrop" data-tqr-close></div>
      <div class="tqr-dialog">
        <div class="tqr-head">
          <div>
            <p class="tqr-eyebrow">PAREAMENTO DE TABLET DA MESA</p>
            <h3 id="tqrModalTitle">QR Code da Mesa</h3>
            <p id="tqrModalSub" class="tqr-sub"></p>
          </div>
          <button type="button" class="tqr-close" data-tqr-close aria-label="Fechar">×</button>
        </div>
        <div id="tqrModalBody" class="tqr-body"></div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.querySelectorAll('[data-tqr-close]').forEach(el => {
      el.addEventListener('click', close);
    });
    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && !modal.hidden) close();
    });

    return modal;
  }

  async function apiFetch(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
    return data;
  }

  function setFeedback(text, isError = false) {
    state.feedback = text ? { text, isError } : null;
  }

  function printQrCard(pairUrl, pairingCode, restName, tableLabel, areaName) {
    const qrImgUrl = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(pairUrl)}`;
    const win = window.open('', '_blank', 'width=480,height=640');
    if (!win) return;
    win.document.write(`<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>QR Code — ${esc(tableLabel)}</title>
  <style>
    body { font-family: Inter, Arial, sans-serif; margin: 0; padding: 32px 20px; text-align: center; color: #0F2A26; }
    .card { max-width: 360px; margin: 0 auto; border: 2px solid #0F2A26; border-radius: 18px; padding: 24px 20px; }
    .brand { font-size: 13px; font-weight: 800; letter-spacing: 1.5px; color: #E67E22; text-transform: uppercase; margin-bottom: 6px; }
    h1 { margin: 0 0 4px; font-size: 26px; }
    p { margin: 0 0 18px; color: #5f5a52; font-size: 14px; }
    img { width: 250px; height: 250px; display: block; margin: 0 auto 16px; }
    .code { display: inline-block; padding: 8px 16px; border: 1.5px solid #0F2A26; border-radius: 999px; font-family: monospace; font-size: 18px; font-weight: 800; letter-spacing: 1px; }
    .hint { margin-top: 14px; font-size: 12px; color: #746f67; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">${esc(restName || 'Booking Restaurantes')}</div>
    <h1>${esc(tableLabel)}</h1>
    <p>${esc(areaName || 'Salão')}</p>
    <img src="${esc(qrImgUrl)}" alt="QR Code da mesa">
    <div class="code">${esc(pairingCode)}</div>
    <p class="hint">Aponte a câmera do tablet para vincular este equipamento à mesa.</p>
  </div>
  <script>window.onload = () => { setTimeout(() => window.print(), 300); };</script>
</body>
</html>`);
    win.document.close();
  }

  function renderBody() {
    const bodyEl = document.getElementById('tqrModalBody');
    if (!bodyEl) return;

    if (!state.data) {
      bodyEl.innerHTML = '<p class="tqr-sub">Carregando informações do QR Code...</p>';
      return;
    }

    const { table, restaurant, active_device: activeDev, pending_requests: pendingReqs = [] } = state.data;
    const pairingCode = table.pairing_code || '';
    const pairUrl = `${location.origin}/mesa.html?pair=${encodeURIComponent(pairingCode)}`;
    const qrImgUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(pairUrl)}`;

    document.getElementById('tqrModalTitle').textContent = `QR Code — ${table.table_code}`;
    document.getElementById('tqrModalSub').textContent = `${restaurant.name} · ${table.area_name || 'Salão'}`;

    const feedbackHtml = state.feedback
      ? `<div class="tqr-feedback ${state.feedback.isError ? 'err' : 'ok'}">${esc(state.feedback.text)}</div>`
      : '';

    const pendingHtml = pendingReqs.length ? `
      <div class="tqr-requests-box">
        <p class="tqr-requests-title">⚠️ Solicitação de substituição pendente</p>
        ${pendingReqs.map(req => `
          <div class="tqr-request-card">
            <div class="tqr-request-info">
              <strong>${esc(req.device_label || 'Novo dispositivo')}</strong>
              <small>Solicitado em ${esc(formatDateTime(req.created_at))}${req.ip_address ? ` · IP ${esc(req.ip_address)}` : ''}</small>
            </div>
            <div class="tqr-request-actions">
              <button type="button" class="button small" data-tqr-respond="approve" data-req-id="${esc(req.id)}">✓ Autorizar e substituir</button>
              <button type="button" class="tqr-btn-danger" data-tqr-respond="reject" data-req-id="${esc(req.id)}">✕ Recusar</button>
            </div>
          </div>
        `).join('')}
      </div>
    ` : '';

    const deviceHtml = activeDev ? `
      <div class="tqr-status-row">
        <span class="tqr-pill active">● Dispositivo vinculado</span>
        <button type="button" class="tqr-btn-danger" id="tqrUnlinkBtn">Desvincular equipamento</button>
      </div>
      <div class="tqr-device-meta">
        <strong>Aparelho:</strong> ${esc(activeDev.device_label || 'Tablet da mesa')}<br>
        <strong>Vinculado em:</strong> ${esc(formatDateTime(activeDev.paired_at))} · <strong>Última atividade:</strong> ${esc(formatDateTime(activeDev.last_seen_at))}
      </div>
    ` : `
      <div class="tqr-status-row">
        <span class="tqr-pill empty">○ Nenhum dispositivo vinculado</span>
      </div>
      <div class="tqr-device-meta">
        Aponte a câmera do tablet para este QR Code para vinculá-lo permanentemente a esta mesa.
      </div>
    `;

    bodyEl.innerHTML = `
      ${feedbackHtml}
      <div class="tqr-qr-card">
        <div class="tqr-qr-frame">
          <img src="${esc(qrImgUrl)}" alt="QR Code da mesa ${esc(table.table_code)}">
        </div>
        <div class="tqr-code-pill">
          <span>Código manual:</span>
          <code>${esc(pairingCode)}</code>
        </div>
        <div class="tqr-qr-actions">
          <button type="button" class="button small" id="tqrPrintBtn">🖨️ Imprimir QR</button>
          <button type="button" class="button ghost small" id="tqrCopyCodeBtn">📋 Copiar código</button>
          <button type="button" class="button ghost small" id="tqrCopyLinkBtn">🔗 Copiar link</button>
        </div>
      </div>

      ${pendingHtml}

      <div class="tqr-status-box">
        ${deviceHtml}
      </div>
    `;

    bodyEl.querySelector('#tqrPrintBtn')?.addEventListener('click', () => {
      printQrCard(pairUrl, pairingCode, restaurant.name, table.table_code, table.area_name);
    });

    bodyEl.querySelector('#tqrCopyCodeBtn')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pairingCode);
        setFeedback(`Código "${pairingCode}" copiado!`);
        renderBody();
      } catch {
        setFeedback(`Código para digitar: ${pairingCode}`);
        renderBody();
      }
    });

    bodyEl.querySelector('#tqrCopyLinkBtn')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pairUrl);
        setFeedback('Link de pareamento copiado!');
        renderBody();
      } catch {
        setFeedback(`Link: ${pairUrl}`);
        renderBody();
      }
    });

    bodyEl.querySelector('#tqrUnlinkBtn')?.addEventListener('click', async () => {
      if (!confirm(`Deseja desvincular o tablet atual da ${table.table_code}? As reservas e pedidos da mesa serão mantidos.`)) {
        return;
      }
      try {
        await apiFetch(`/api/restaurants/${encodeURIComponent(state.restaurantId)}/tables/${encodeURIComponent(state.tableId)}/device/unlink`, {
          method: 'POST',
          body: JSON.stringify({})
        });
        setFeedback('Equipamento desvinculado com sucesso.');
        await refresh();
        state.onChanged?.();
      } catch (err) {
        setFeedback(err.message, true);
        renderBody();
      }
    });

    bodyEl.querySelectorAll('[data-tqr-respond]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const decision = btn.dataset.tqrRespond;
        const reqId = btn.dataset.reqId;
        btn.disabled = true;
        try {
          await apiFetch(`/api/restaurants/${encodeURIComponent(state.restaurantId)}/device-requests/${encodeURIComponent(reqId)}/respond`, {
            method: 'POST',
            body: JSON.stringify({ decision })
          });
          setFeedback(decision === 'approve' ? 'Novo dispositivo autorizado e substituído!' : 'Solicitação recusada.');
          await refresh();
          state.onChanged?.();
        } catch (err) {
          setFeedback(err.message, true);
          renderBody();
        }
      });
    });
  }

  async function refresh() {
    if (!state.restaurantId || !state.tableId) return;
    try {
      state.data = await apiFetch(
        `/api/restaurants/${encodeURIComponent(state.restaurantId)}/tables/${encodeURIComponent(state.tableId)}/device`
      );
      renderBody();
    } catch (err) {
      const bodyEl = document.getElementById('tqrModalBody');
      if (bodyEl) {
        bodyEl.innerHTML = `<div class="tqr-feedback err">${esc(err.message)}</div>`;
      }
    }
  }

  async function open({ restaurantId, tableId, restaurantName = '', tableCode = '', onChanged = null }) {
    const modal = ensureModal();
    state.restaurantId = restaurantId;
    state.tableId = tableId;
    state.restaurantName = restaurantName;
    state.tableCode = tableCode;
    state.onChanged = onChanged;
    state.data = null;
    state.feedback = null;

    document.getElementById('tqrModalTitle').textContent = `QR Code — ${tableCode || 'Mesa'}`;
    document.getElementById('tqrModalSub').textContent = restaurantName || '';
    renderBody();

    modal.hidden = false;
    document.body.style.overflow = 'hidden';

    await refresh();
    clearInterval(state.pollTimer);
    state.pollTimer = setInterval(refresh, 3000);
  }

  function close() {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
    const modal = document.getElementById('tableQrModal');
    if (modal) modal.hidden = true;
    document.body.style.overflow = '';
  }

  window.TableQrModal = { open, close, refresh };
})();
