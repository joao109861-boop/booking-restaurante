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
    areaName: '',
    pairingCode: '',
    devicePaired: false,
    deviceLabel: '',
    onChanged: null,
    pollTimer: null,
    data: null,
    feedback: null,
    deviceError: null,
    lastRenderSignature: ''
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

  function buildPrintableQrHtml({ pairUrl, pairingCode, restaurantName, tableCode, areaName }) {
    const qrImgUrl = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(pairUrl)}`;
    return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>QR Code — ${esc(tableCode || 'Mesa')}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { font-family: Inter, Arial, sans-serif; margin: 0; padding: 28px 20px; text-align: center; color: #0F2A26; background: #fff; }
    .card { max-width: 360px; margin: 0 auto; border: 2px solid #0F2A26; border-radius: 18px; padding: 24px 20px; }
    .brand { font-size: 13px; font-weight: 800; letter-spacing: 1.5px; color: #E67E22; text-transform: uppercase; margin-bottom: 6px; }
    h1 { margin: 0 0 4px; font-size: 26px; }
    p { margin: 0 0 18px; color: #5f5a52; font-size: 14px; }
    img { width: 250px; height: 250px; display: block; margin: 0 auto 16px; }
    .code { display: inline-block; padding: 8px 16px; border: 1.5px solid #0F2A26; border-radius: 999px; font-family: ui-monospace, Consolas, monospace; font-size: 18px; font-weight: 800; letter-spacing: 1px; }
    .hint { margin: 14px 0 0; font-size: 12px; color: #746f67; }
    @page { margin: 12mm; }
    @media print {
      html, body { padding: 0; }
      .card { margin-top: 8mm; break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">${esc(restaurantName || 'Booking Restaurantes')}</div>
    <h1>${esc(tableCode || 'Mesa')}</h1>
    <p>${esc(areaName || 'Salão')}</p>
    <img id="printQrImg" src="${esc(qrImgUrl)}" alt="QR Code da mesa ${esc(tableCode || '')}">
    <div class="code">${esc(pairingCode || '')}</div>
    <p class="hint">Aponte a câmera do tablet para vincular este equipamento à mesa.</p>
  </div>
</body>
</html>`;
  }

  function printCard({ pairUrl, pairingCode, restaurantName = '', tableCode = '', areaName = '' } = {}) {
    const resolvedCode = String(pairingCode || '').trim();
    const resolvedUrl = pairUrl || (resolvedCode
      ? `${location.origin}/mesa.html?pair=${encodeURIComponent(resolvedCode)}`
      : '');
    if (!resolvedUrl && !resolvedCode) {
      return Promise.reject(new Error('Esta mesa ainda não possui código de pareamento para imprimir.'));
    }

    return new Promise((resolve) => {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.visibility = 'hidden';

      let cleaned = false;
      let printed = false;

      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        clearTimeout(cleanupTimer);
        clearTimeout(safetyTimer);
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      };

      const cleanupTimer = setTimeout(cleanup, 60000);

      const triggerPrint = () => {
        if (printed) return;
        printed = true;
        clearTimeout(safetyTimer);
        const win = iframe.contentWindow;
        if (!win) {
          cleanup();
          resolve(false);
          return;
        }
        try {
          win.addEventListener('afterprint', () => {
            setTimeout(cleanup, 500);
          }, { once: true });
        } catch {}
        try {
          win.focus();
          win.print();
          resolve(true);
        } catch {
          cleanup();
          resolve(false);
        }
      };

      const safetyTimer = setTimeout(triggerPrint, 4000);

      iframe.onload = () => {
        try {
          const doc = iframe.contentDocument || iframe.contentWindow?.document;
          const img = doc?.getElementById('printQrImg');
          if (!img) {
            triggerPrint();
            return;
          }
          if (img.complete && img.naturalWidth > 0) {
            setTimeout(triggerPrint, 80);
            return;
          }
          img.addEventListener('load', () => setTimeout(triggerPrint, 80), { once: true });
          img.addEventListener('error', () => setTimeout(triggerPrint, 80), { once: true });
        } catch {
          triggerPrint();
        }
      };

      document.body.appendChild(iframe);
      const html = buildPrintableQrHtml({
        pairUrl: resolvedUrl,
        pairingCode: resolvedCode,
        restaurantName,
        tableCode,
        areaName
      });

      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (doc) {
        doc.open();
        doc.write(html);
        doc.close();
      } else {
        cleanup();
        resolve(false);
      }
    });
  }

  function printQrCard(pairUrl, pairingCode, restName, tableLabel, areaName) {
    return printCard({
      pairUrl,
      pairingCode,
      restaurantName: restName,
      tableCode: tableLabel,
      areaName
    });
  }

  function computeRenderSignature() {
    return JSON.stringify({
      data: state.data || null,
      feedback: state.feedback || null,
      deviceError: state.deviceError || null,
      fallback: {
        tableCode: state.tableCode,
        restaurantName: state.restaurantName,
        areaName: state.areaName,
        pairingCode: state.pairingCode,
        devicePaired: state.devicePaired,
        deviceLabel: state.deviceLabel
      }
    });
  }

  function renderBody(force = false) {
    const bodyEl = document.getElementById('tqrModalBody');
    if (!bodyEl) return;

    const sig = computeRenderSignature();
    if (!force && sig === state.lastRenderSignature && bodyEl.children.length > 0) {
      return;
    }
    state.lastRenderSignature = sig;

    const hasServerData = Boolean(state.data?.table);
    const table = hasServerData ? state.data.table : {
      id: state.tableId,
      table_code: state.tableCode || 'Mesa',
      area_name: state.areaName || 'Salão',
      pairing_code: state.pairingCode || ''
    };
    const restaurant = hasServerData ? (state.data.restaurant || {}) : {
      id: state.restaurantId,
      name: state.restaurantName || 'Restaurante'
    };
    const activeDev = hasServerData
      ? state.data.active_device
      : (state.devicePaired ? { device_label: state.deviceLabel || 'Tablet da mesa', paired_at: null, last_seen_at: null } : null);
    const pendingReqs = hasServerData ? (state.data.pending_requests || []) : [];
    const pairingCode = table.pairing_code || state.pairingCode || '';

    if (!hasServerData && !pairingCode) {
      bodyEl.innerHTML = state.deviceError
        ? `<div class="tqr-feedback err">${esc(state.deviceError)}</div>`
        : '<p class="tqr-sub">Carregando informações do QR Code...</p>';
      return;
    }

    const pairUrl = `${location.origin}/mesa.html?pair=${encodeURIComponent(pairingCode)}`;
    const qrImgUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(pairUrl)}`;

    document.getElementById('tqrModalTitle').textContent = `QR Code — ${table.table_code || state.tableCode || 'Mesa'}`;
    document.getElementById('tqrModalSub').textContent = `${restaurant.name || state.restaurantName || 'Restaurante'} · ${table.area_name || state.areaName || 'Salão'}`;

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

    const statusBoxContent = state.deviceError ? `
      <div class="tqr-status-row">
        <span class="tqr-pill ${activeDev ? 'active' : 'empty'}">${activeDev ? '● Dispositivo vinculado' : '○ Status detalhado indisponível'}</span>
      </div>
      <div class="tqr-feedback err">${esc(state.deviceError)}</div>
      ${activeDev ? `<div class="tqr-device-meta"><strong>Aparelho:</strong> ${esc(activeDev.device_label || 'Tablet da mesa')}</div>` : ''}
    ` : (!hasServerData ? `
      <div class="tqr-status-row">
        <span class="tqr-pill ${activeDev ? 'active' : 'empty'}">${activeDev ? '● Dispositivo vinculado' : '○ Verificando vínculo...'}</span>
      </div>
      <div class="tqr-device-meta">
        ${activeDev
          ? `<strong>Aparelho:</strong> ${esc(activeDev.device_label || 'Tablet da mesa')}<br>Carregando detalhes do vínculo...`
          : 'Carregando status do tablet vinculado...'}
      </div>
    ` : (activeDev ? `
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
    `));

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
        ${statusBoxContent}
      </div>
    `;

    bodyEl.querySelector('#tqrPrintBtn')?.addEventListener('click', async ev => {
      const btn = ev.currentTarget;
      const prev = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Preparando impressão...';
      try {
        await printQrCard(pairUrl, pairingCode, restaurant.name || state.restaurantName, table.table_code || state.tableCode, table.area_name || state.areaName);
      } catch (err) {
        setFeedback(err.message || 'Não foi possível preparar a impressão.', true);
        renderBody(true);
      } finally {
        if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = prev;
        }
      }
    });

    bodyEl.querySelector('#tqrCopyCodeBtn')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pairingCode);
        setFeedback(`Código "${pairingCode}" copiado!`);
        renderBody(true);
      } catch {
        setFeedback(`Código para digitar: ${pairingCode}`);
        renderBody(true);
      }
    });

    bodyEl.querySelector('#tqrCopyLinkBtn')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pairUrl);
        setFeedback('Link de pareamento copiado!');
        renderBody(true);
      } catch {
        setFeedback(`Link: ${pairUrl}`);
        renderBody(true);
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
        renderBody(true);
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
          renderBody(true);
        }
      });
    });
  }

  async function refresh() {
    if (!state.restaurantId || !state.tableId) return;
    try {
      const nextData = await apiFetch(
        `/api/restaurants/${encodeURIComponent(state.restaurantId)}/tables/${encodeURIComponent(state.tableId)}/device`
      );
      state.data = nextData;
      state.deviceError = null;
      if (nextData?.table?.pairing_code) state.pairingCode = nextData.table.pairing_code;
      if (nextData?.table?.area_name) state.areaName = nextData.table.area_name;
      renderBody(false);
    } catch (err) {
      state.deviceError = err.message || 'Erro ao consultar status do dispositivo.';
      renderBody(false);
    }
  }

  async function open({
    restaurantId,
    tableId,
    restaurantName = '',
    tableCode = '',
    areaName = '',
    pairingCode = '',
    devicePaired = false,
    deviceLabel = '',
    onChanged = null
  }) {
    const modal = ensureModal();
    state.restaurantId = restaurantId;
    state.tableId = tableId;
    state.restaurantName = restaurantName;
    state.tableCode = tableCode;
    state.areaName = areaName;
    state.pairingCode = pairingCode;
    state.devicePaired = Boolean(devicePaired);
    state.deviceLabel = deviceLabel || '';
    state.onChanged = onChanged;
    state.data = null;
    state.feedback = null;
    state.deviceError = null;
    state.lastRenderSignature = '';

    document.getElementById('tqrModalTitle').textContent = `QR Code — ${tableCode || 'Mesa'}`;
    document.getElementById('tqrModalSub').textContent = `${restaurantName || ''}${areaName ? ` · ${areaName}` : ''}`;
    renderBody(true);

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

  window.TableQrModal = { open, close, refresh, printCard };
})();
