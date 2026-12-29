const $ = id => document.getElementById(id);

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

function showNotice(msg, isError = false) {
  const box = $('vrNotice');
  if (!box) return;
  if (!msg) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `<div class="notice ${isError ? 'error' : ''}" style="margin-bottom:14px;">${escapeHtml(msg)}</div>`;
  setTimeout(() => {
    if (box.firstChild) box.innerHTML = '';
  }, 5000);
}

function formatDateTime(raw) {
  if (!raw) return 'Data não informada';
  const s = String(raw).trim();
  const iso = s.includes('T') ? s : `${s.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function formatMoney(currency, amount) {
  const num = Number(amount || 0);
  const code = String(currency || 'PYG').toUpperCase();
  if (code === 'BRL') {
    return `R$ ${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (code === 'PYG') return `GS ${Math.round(num).toLocaleString('pt-BR')}`;
  return `${code} ${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function renderReports(reports) {
  const list = $('vrReportsList');
  if (!list) return;

  if (!Array.isArray(reports) || !reports.length) {
    list.innerHTML = '<div class="vr-empty">Nenhum relatório de visita encontrado ainda. Assim que o agente <code>user-booking</code> finalizar uma visita, o diagnóstico aparecerá aqui.</div>';
    return;
  }

  list.innerHTML = '';
  for (const r of reports) {
    const sev = ['OK', 'ALERTA', 'CRITICO'].includes(r.overall_severity) ? r.overall_severity : 'OK';
    const sevLabel = sev === 'CRITICO' ? 'CRÍTICO' : sev;
    const typeLabel = r.booking_type === 'no_show_test' ? 'Teste No-Show' : 'Visita Completa';
    const card = document.createElement('article');
    card.className = `vr-card sev-${sev}`;
    card.innerHTML = `
      <div class="vr-card-info">
        <div class="vr-card-head">
          <span class="vr-badge ${sev}">${sevLabel}</span>
          <h2 class="vr-card-title">${escapeHtml(r.restaurant_name || r.restaurant_slug || 'Restaurante')} · Visita #${escapeHtml(r.booking_index || 1)}</h2>
          <small style="color:#64748b;">${escapeHtml(typeLabel)}</small>
        </div>
        <div class="vr-meta">
          <span><strong>Data:</strong> ${escapeHtml(formatDateTime(r.created_at || r.run_date))}</span>
          <span><strong>Cliente:</strong> ${escapeHtml(r.customer_name || r.customer_email || 'N/A')}</span>
          <span><strong>Mesa:</strong> ${escapeHtml(r.table_code || 'N/A')}</span>
          <span><strong>Garçom:</strong> ${escapeHtml(r.waiter_name || 'Não atribuído')}</span>
          <span><strong>Total:</strong> ${escapeHtml(formatMoney(r.currency_code, r.total_amount))}</span>
          <span><strong>Incidentes:</strong> ${Number(r.errors_count || 0)} crítico(s) · ${Number(r.warnings_count || 0)} alerta(s)</span>
        </div>
        <div class="vr-file">${escapeHtml(r.file_name || '')}</div>
      </div>
      <div class="vr-actions">
        <button type="button" class="button small btn-download-pdf">⬇ Baixar PDF</button>
        <button type="button" class="button small secondary vr-btn-delete btn-delete-report">Excluir</button>
      </div>
    `;

    card.querySelector('.btn-download-pdf').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Gerando...';
      try {
        const res = await fetch(`/api/admin/visit-reports/${encodeURIComponent(r.id)}/pdf`, {
          credentials: 'same-origin'
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || `Erro HTTP ${res.status}`);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = r.file_name || `relatorio-${r.id}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        showNotice(`Falha ao baixar PDF: ${err.message}`, true);
      } finally {
        btn.disabled = false;
        btn.textContent = '⬇ Baixar PDF';
      }
    });

    card.querySelector('.btn-delete-report').addEventListener('click', async (ev) => {
      const ok = window.confirm(`Excluir o relatório "${r.file_name || r.id}"?\nEsta ação remove o registro do banco e o arquivo local em Visits_Reports/.`);
      if (!ok) return;
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Excluindo...';
      try {
        const res = await fetch(`/api/admin/visit-reports/${encodeURIComponent(r.id)}`, {
          method: 'DELETE',
          credentials: 'same-origin'
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
        card.remove();
        showNotice('Relatório excluído com sucesso.');
        const listEl = $('vrReportsList');
        if (listEl && !listEl.children.length) renderReports([]);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = 'Excluir';
        showNotice(`Falha ao excluir relatório: ${err.message}`, true);
      }
    });

    list.appendChild(card);
  }
}

async function saveAgentControl(patch) {
  try {
    const res = await fetch('/api/admin/agents/control', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(patch)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
    renderAgentControl(data.control);
    showNotice('Controle dos agentes atualizado.');
  } catch (err) {
    showNotice(`Falha ao atualizar controle dos agentes: ${err.message}`, true);
  }
}

function renderAgentControl(control) {
  if (!control) return;
  const pill = $('vrAcStatusPill');
  const envBanner = $('vrAcEnvBanner');
  const grid = $('vrAcAgentsGrid');
  const mode = control.effective_global_mode || control.global_mode || 'active';
  const modeLabels = {
    active: 'Ativo (Simulação)',
    drain: 'Drenando (Sem novos lotes)',
    stopped: 'Parado'
  };

  if (pill) {
    pill.className = `vr-ac-status-pill mode-${mode}`;
    pill.textContent = modeLabels[mode] || mode;
  }

  if (envBanner) {
    const globalEnvOff = Boolean(control.env_override?.global_disabled);
    if (globalEnvOff) {
      envBanner.hidden = false;
      envBanner.textContent = 'Override ativo na Vercel: AGENTS_ENABLED=false está bloqueando todos os agentes independentemente dos botões abaixo.';
    } else {
      envBanner.hidden = true;
      envBanner.textContent = '';
    }
  }

  document.querySelectorAll('.vr-ac-mode-btn').forEach(btn => {
    btn.classList.toggle('is-active', btn.dataset.globalMode === control.global_mode);
  });

  if (grid) {
    const meta = Array.isArray(control.meta) ? control.meta : [];
    const agents = control.agents || {};
    const agentsDisabled = control.env_override?.agents_disabled || {};
    grid.innerHTML = '';
    for (const item of meta) {
      const enabled = agents[item.key] !== false;
      const envOff = Boolean(agentsDisabled[item.key]);
      const card = document.createElement('div');
      card.className = 'vr-ac-item';
      card.innerHTML = `
        <div class="vr-ac-item-text">
          <strong>${escapeHtml(item.label)}</strong>
          <small>${escapeHtml(item.shortName)}${envOff ? ' · bloqueado por env' : ''}</small>
        </div>
        <label class="vr-ac-toggle">
          <input type="checkbox" ${enabled ? 'checked' : ''} ${envOff ? 'disabled' : ''} data-agent-key="${escapeHtml(item.key)}">
          <span>${enabled && !envOff ? 'Ligado' : 'Pausado'}</span>
        </label>
      `;
      card.querySelector('input')?.addEventListener('change', (ev) => {
        saveAgentControl({ agents: { [item.key]: ev.currentTarget.checked } });
      });
      grid.appendChild(card);
    }
  }
}

async function loadAgentControl() {
  try {
    const res = await fetch('/api/admin/agents/control', { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
    renderAgentControl(data.control);
  } catch (err) {
    const pill = $('vrAcStatusPill');
    if (pill) pill.textContent = 'Indisponível';
    console.warn('[agent-control]', err.message);
  }
}

async function loadReports() {
  const list = $('vrReportsList');
  if (list) list.innerHTML = '<div class="vr-empty">Carregando relatórios de visitas...</div>';
  try {
    const res = await fetch('/api/admin/visit-reports', { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
    renderReports(data.reports || []);
  } catch (err) {
    if (list) list.innerHTML = `<div class="vr-empty" style="color:#b91c1c;">Erro ao carregar relatórios: ${escapeHtml(err.message)}</div>`;
    showNotice(err.message, true);
  }
}

let initialized = false;

function startWorkspace() {
  if (!initialized) {
    initialized = true;
    $('vrRefreshBtn')?.addEventListener('click', () => {
      loadAgentControl();
      loadReports();
    });
    document.querySelectorAll('.vr-ac-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.globalMode;
        if (nextMode) saveAgentControl({ global_mode: nextMode });
      });
    });
  }
  loadAgentControl();
  loadReports();
}

window.addEventListener('role-guard:authorized', () => {
  startWorkspace();
});

const existingAcc = window.CustomerAuth?.getAccount?.();
if (existingAcc && existingAcc.is_master) {
  startWorkspace();
}
