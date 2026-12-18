(() => {
  const DEFAULT_AGENT_API_BASE =
    "https://booking-restaurante-eve-concierge.vercel.app";
  const currentScript = document.currentScript;
  const apiBase = (
    currentScript?.getAttribute("data-api-base") || DEFAULT_AGENT_API_BASE
  ).replace(/\/+$/, "");
  const openOnLoad = currentScript?.getAttribute("data-open-on-load") === "true";
  const fetchCredentials =
    apiBase && !apiBase.startsWith(window.location.origin)
      ? "omit"
      : "same-origin";

  const TOOL_LABELS = {
    "search-restaurants": "Buscando restaurantes e experiências (MIRE)...",
    "get-restaurant-details": "Consultando detalhes e cardápio...",
    "check-availability": "Verificando mesas disponíveis...",
    "create-reservation": "Processando solicitação de reserva...",
    "get-reservation": "Consultando status da reserva...",
    "request-establishment-inquiry": "Consultando encaixe com a recepção...",
    "check-establishment-inquiry": "Verificando resposta do estabelecimento...",
    eve__skill: "Carregando guia de atendimento...",
  };

  const QUICK_PROMPTS = [
    "Quero um jantar romântico tranquilo",
    "Quais restaurantes estão abertos agora?",
    "Tenho 40 minutos de almoço",
    "Consultar status da minha reserva",
  ];

  const REPORTS_STORAGE_KEY = "bc_eve_reports_v1";
  const MAX_STORED_REPORTS = 30;

  const state = {
    isOpen: false,
    isSending: false,
    reportsOpen: false,
    sessionId: null,
    streamAbort: null,
    nextStartIndex: 0,
    seenLines: new Set(),
    activeTurnBubble: null,
    lastTurnBubbleEl: null,
    savedUiBeforeReports: null,
    elements: {},
  };

  function loadStoredReports() {
    try {
      const raw = window.localStorage.getItem(REPORTS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveStoredReport(reportData) {
    if (!reportData || typeof reportData !== "object") return;
    const reportId = String(reportData.reportId || "").trim();
    if (!reportId) return;
    const entry = {
      reportId,
      filename: String(reportData.filename || `diagnostico-${reportId}.md`),
      status: String(reportData.status || "OK"),
      outcome: String(reportData.outcome || ""),
      createdAt: String(reportData.createdAt || new Date().toISOString()),
      findingsCount: Number(reportData.findingsCount ?? 0),
      recommendationsCount: Number(reportData.recommendationsCount ?? 0),
      downloadMarkdownUrl: String(reportData.downloadMarkdownUrl || ""),
      markdown:
        typeof reportData.markdown === "string" ? reportData.markdown : "",
    };
    try {
      const next = [
        entry,
        ...loadStoredReports().filter((item) => item?.reportId !== reportId),
      ].slice(0, MAX_STORED_REPORTS);
      window.localStorage.setItem(REPORTS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignora quota/indisponibilidade do localStorage
    }
  }

  function clearStoredReports() {
    try {
      window.localStorage.removeItem(REPORTS_STORAGE_KEY);
    } catch {
      // Ignora indisponibilidade do localStorage
    }
  }

  function downloadMarkdownBlob(filename, markdown) {
    const safeName = String(filename || "diagnostico.md").replace(
      /[^a-zA-Z0-9._-]/g,
      "_",
    );
    const blob = new Blob([String(markdown || "")], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = safeName;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function statusBadgeClass(status) {
    const s = String(status || "").toUpperCase();
    if (s === "CRITICO") return "critico";
    if (s === "ALERTA") return "alerta";
    return "ok";
  }

  function formatReportDate(iso) {
    if (!iso) return "";
    try {
      return new Intl.DateTimeFormat("pt-BR", {
        dateStyle: "short",
        timeStyle: "medium",
      }).format(new Date(iso));
    } catch {
      return String(iso);
    }
  }

  function escapeHtml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderSafeMarkdown(rawText) {
    let html = escapeHtml(rawText || "");
    html = html.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
    );
    html = html.replace(
      /(^|[\s(>])(https?:\/\/[^\s<)]+)/g,
      '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>',
    );
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/`([^`]+)`/g, "<code>$1</code>");

    const lines = html.split(/\r?\n/);
    const out = [];
    let inList = false;
    for (const line of lines) {
      if (/^\s*[-*]\s+/.test(line)) {
        if (!inList) {
          out.push("<ul>");
          inList = true;
        }
        out.push(`<li>${line.replace(/^\s*[-*]\s+/, "")}</li>`);
      } else {
        if (inList) {
          out.push("</ul>");
          inList = false;
        }
        if (line.trim() === "") {
          out.push("<br>");
        } else {
          out.push(`${line}<br>`);
        }
      }
    }
    if (inList) out.push("</ul>");
    return out.join("").replace(/(<br>)+$/, "");
  }

  function scrollMessagesToBottom() {
    const el = state.elements.messages;
    if (el) el.scrollTop = el.scrollHeight;
  }

  function appendMessage(role, text) {
    const el = document.createElement("div");
    el.className = `bc-msg ${role}`;
    if (role === "assistant") {
      el.innerHTML = renderSafeMarkdown(text);
    } else {
      el.textContent = text;
      if (role === "error") {
        state.lastTurnBubbleEl = el;
      }
    }
    state.elements.messages.appendChild(el);
    scrollMessagesToBottom();
    return el;
  }

  function setActivity(text) {
    const box = state.elements.activity;
    const label = state.elements.activityText;
    if (!box || !label) return;
    if (!text) {
      box.hidden = true;
      label.textContent = "";
    } else {
      label.textContent = text;
      box.hidden = false;
    }
  }

  function setSending(sending) {
    state.isSending = Boolean(sending);
    if (state.elements.sendBtn) state.elements.sendBtn.disabled = state.isSending;
  }

  function addWelcomeMessage() {
    state.elements.messages.innerHTML = "";
    appendMessage(
      "assistant",
      "Olá! Sou o **Concierge Booking Restaurantes**. Posso recomendar experiências (romântico, executivo, tranquilo), conferir cardápios e buscar mesas disponíveis para você.",
    );
    if (state.elements.chips) state.elements.chips.hidden = false;
  }

  function ensureAssistantBubble() {
    if (state.activeTurnBubble) return state.activeTurnBubble;
    const el = appendMessage("assistant", "");
    state.lastTurnBubbleEl = el;
    state.activeTurnBubble = {
      el,
      buffer: "",
      partBuffers: {},
      reportAttached: false,
    };
    return state.activeTurnBubble;
  }

  function renderReportsPanel() {
    const panel = state.elements.reportsPanel;
    if (!panel) return;
    const reports = loadStoredReports();
    const serverUrl = `${apiBase}/eve/v1/reports?format=html`;

    const bodyHtml = reports.length
      ? reports
          .map((r, idx) => {
            const badgeClass = statusBadgeClass(r.status);
            const hasMd = typeof r.markdown === "string" && r.markdown.trim().length > 0;
            const dlUrl = r.downloadMarkdownUrl
              ? `${apiBase}${r.downloadMarkdownUrl}`
              : serverUrl;
            const dateLabel = formatReportDate(r.createdAt);
            const metaParts = [];
            if (dateLabel) metaParts.push(escapeHtml(dateLabel));
            if (r.outcome) metaParts.push(escapeHtml(r.outcome));
            metaParts.push(
              `${escapeHtml(r.findingsCount ?? 0)} achados / ${escapeHtml(r.recommendationsCount ?? 0)} rec.`,
            );
            const actionHtml = hasMd
              ? `<button type="button" class="bc-report-link" data-bc-dl-idx="${idx}">⬇ Baixar (.md)</button>`
              : `<a class="bc-report-link" href="${escapeHtml(dlUrl)}" target="_blank" rel="noopener noreferrer">⬇ Baixar (.md)</a>`;
            return `
              <div class="bc-report-card">
                <div class="bc-report-card-top">
                  <span class="bc-status-badge ${badgeClass}">${escapeHtml(r.status || "OK")}</span>
                  <code class="bc-report-id">${escapeHtml(r.reportId || "")}</code>
                </div>
                <div class="bc-report-card-meta">${metaParts.join(" · ")}</div>
                <div class="bc-report-card-actions">${actionHtml}</div>
              </div>
            `;
          })
          .join("")
      : `<div class="bc-reports-empty">Nenhum relatório salvo neste navegador ainda. Envie uma mensagem ao Concierge para gerar um diagnóstico automático.</div>`;

    panel.innerHTML = `
      <div class="bc-reports-toolbar">
        <div class="bc-reports-toolbar-title">Relatórios de Diagnóstico</div>
        <div class="bc-reports-toolbar-actions">
          <a class="bc-report-toolbar-btn" href="${escapeHtml(serverUrl)}" target="_blank" rel="noopener noreferrer">Servidor ↗</a>
          <button type="button" class="bc-report-toolbar-btn" data-bc-reports-clear="true"${reports.length ? "" : " disabled"}>Limpar</button>
          <button type="button" class="bc-report-toolbar-btn primary" data-bc-reports-back="true">Voltar ao chat</button>
        </div>
      </div>
      <div class="bc-reports-list">${bodyHtml}</div>
    `;

    panel.querySelector("[data-bc-reports-back]")?.addEventListener("click", () => {
      setReportsOpen(false);
    });
    panel.querySelector("[data-bc-reports-clear]")?.addEventListener("click", () => {
      clearStoredReports();
      renderReportsPanel();
    });
    panel.querySelectorAll("[data-bc-dl-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-bc-dl-idx"));
        const item = reports[idx];
        if (!item || !item.markdown) return;
        downloadMarkdownBlob(
          item.filename || `diagnostico-${item.reportId || "exec"}.md`,
          item.markdown,
        );
      });
    });
  }

  function setReportsOpen(nextOpen) {
    const open = Boolean(nextOpen);
    if (open === state.reportsOpen) return;
    state.reportsOpen = open;

    const { reportsPanel, reportsBtn, messages, activity, chips, form } =
      state.elements;
    if (!reportsPanel) return;

    if (open) {
      state.savedUiBeforeReports = {
        activityHidden: activity ? activity.hidden : true,
        chipsHidden: chips ? chips.hidden : true,
      };
      if (messages) messages.hidden = true;
      if (activity) activity.hidden = true;
      if (chips) chips.hidden = true;
      if (form) form.hidden = true;
      renderReportsPanel();
      reportsPanel.hidden = false;
      reportsBtn?.classList.add("active");
    } else {
      reportsPanel.hidden = true;
      reportsBtn?.classList.remove("active");
      if (messages) messages.hidden = false;
      if (form) form.hidden = false;
      if (activity && state.savedUiBeforeReports) {
        activity.hidden = state.savedUiBeforeReports.activityHidden;
      }
      if (chips && state.savedUiBeforeReports) {
        chips.hidden = state.savedUiBeforeReports.chipsHidden;
      }
      state.savedUiBeforeReports = null;
      scrollMessagesToBottom();
    }
  }

  function attachReportShortcut(reportData) {
    if (!reportData || (!reportData.markdown && !reportData.downloadMarkdownUrl)) {
      return;
    }
    saveStoredReport(reportData);
    if (state.reportsOpen) {
      renderReportsPanel();
    }

    const statusLabel = escapeHtml(reportData.status || "OK");
    const badgeClass = statusBadgeClass(reportData.status);
    const hasMd =
      typeof reportData.markdown === "string" &&
      reportData.markdown.trim().length > 0;
    const dlUrl = reportData.downloadMarkdownUrl
      ? `${apiBase}${reportData.downloadMarkdownUrl}`
      : `${apiBase}/eve/v1/reports?format=html`;
    const filename =
      reportData.filename || `diagnostico-${reportData.reportId || "exec"}.md`;

    const chip = document.createElement("div");
    const targetEl = state.lastTurnBubbleEl;
    if (targetEl && !targetEl.querySelector(".bc-report-chip")) {
      chip.className = "bc-report-chip";
      chip.innerHTML = `<span>Diagnóstico: <span class="bc-status-badge ${badgeClass}">${statusLabel}</span></span>${
        hasMd
          ? `<button type="button" class="bc-report-link">⬇ Baixar relatório</button>`
          : `<a class="bc-report-link" href="${escapeHtml(dlUrl)}" target="_blank" rel="noopener noreferrer">⬇ Baixar relatório</a>`
      }`;
      targetEl.appendChild(chip);
    } else {
      chip.className = "bc-report-standalone";
      chip.innerHTML = `<span>Diagnóstico: <span class="bc-status-badge ${badgeClass}">${statusLabel}</span></span>${
        hasMd
          ? `<button type="button" class="bc-report-link">⬇ Baixar relatório</button>`
          : `<a class="bc-report-link" href="${escapeHtml(dlUrl)}" target="_blank" rel="noopener noreferrer">⬇ Baixar relatório</a>`
      }`;
      state.elements.messages.appendChild(chip);
    }

    if (hasMd) {
      chip.querySelector("button.bc-report-link")?.addEventListener("click", () => {
        downloadMarkdownBlob(filename, reportData.markdown);
      });
    }
    scrollMessagesToBottom();
  }

  function handleStreamRecord(record) {
    if (!record || typeof record !== "object") return;

    if (record.$eve === "stream.lease-ended") {
      if (state.sessionId) {
        setTimeout(() => openSessionStream(state.sessionId, state.nextStartIndex), 150);
      }
      return;
    }
    if (record.$eve === "stream.ended") {
      setActivity("");
      setSending(false);
      state.activeTurnBubble = null;
      return;
    }

    if (record.progress && typeof record.progress === "object") {
      const p = record.progress;
      if (p.type === "content.delta" && typeof p.data?.delta === "string") {
        if (p.data?.kind === "reasoning") return;
        const bubble = ensureAssistantBubble();
        const partId = String(p.data?.partId || "default");
        bubble.partBuffers[partId] =
          (bubble.partBuffers[partId] || "") + p.data.delta;
        bubble.buffer = Object.values(bubble.partBuffers).join("");
        bubble.el.innerHTML = renderSafeMarkdown(bubble.buffer);
        scrollMessagesToBottom();
      }
      return;
    }

    if (!Array.isArray(record.facts)) return;

    state.nextStartIndex += 1;
    const lineKey = `${record.at || ""}:${JSON.stringify(record.facts.map((f) => f.type))}:${record.facts.length}`;
    if (record.at && state.seenLines.has(lineKey)) {
      return;
    }
    if (record.at) state.seenLines.add(lineKey);

    for (const fact of record.facts) {
      if (!fact || typeof fact !== "object") continue;

      if (fact.type === "call.requested") {
        const toolName = String(
          fact.data?.capability?.name || fact.data?.name || "",
        );
        setActivity(
          TOOL_LABELS[toolName] || `Executando ${toolName || "ferramenta"}...`,
        );
      } else if (fact.type === "call.settled") {
        setActivity("Analisando resultados...");
      } else if (
        fact.type === "content.completed" &&
        fact.data?.phase === "reply" &&
        fact.data?.kind === "text"
      ) {
        const value = String(fact.data?.value || "").trim();
        if (value) {
          const bubble = ensureAssistantBubble();
          const partId = String(fact.data?.partId || "reply");
          bubble.partBuffers[partId] = value;
          bubble.buffer = value;
          bubble.el.innerHTML = renderSafeMarkdown(value);
          scrollMessagesToBottom();
        }
      } else if (
        fact.type === "data.emitted" &&
        fact.data?.kind === "execution-report"
      ) {
        attachReportShortcut(fact.data.value);
      } else if (fact.type === "model.settled" && fact.data?.outcome === "failed") {
        const reason = fact.data?.error?.code || fact.data?.finishReason || "";
        setActivity(
          reason
            ? `Falha temporária no modelo (${reason})...`
            : "Falha temporária ao consultar o modelo...",
        );
      } else if (fact.type === "turn.settled") {
        setActivity("");
        setSending(false);
        if (
          fact.data?.outcome &&
          fact.data.outcome !== "completed" &&
          !state.activeTurnBubble?.buffer
        ) {
          const errDetail =
            fact.data?.error?.message || fact.data?.error?.code || "";
          appendMessage(
            "error",
            errDetail
              ? `Não consegui concluir esta resposta agora (${errDetail}).`
              : "Não consegui concluir esta resposta agora. Tente novamente em instantes.",
          );
        }
        state.activeTurnBubble = null;
      } else if (fact.type === "session.ended") {
        setActivity("");
        setSending(false);
        if (
          fact.data?.outcome === "failed" &&
          !state.activeTurnBubble?.buffer
        ) {
          const errDetail =
            fact.data?.error?.message || fact.data?.error?.code || "";
          appendMessage(
            "error",
            errDetail
              ? `Sessão encerrada com falha (${errDetail}).`
              : "Sessão encerrada por falha temporária. Envie uma nova mensagem para continuar.",
          );
        }
        state.activeTurnBubble = null;
      }
    }
  }

  async function openSessionStream(sessionId, startIndex = 0) {
    if (state.streamAbort) {
      state.streamAbort.abort();
    }
    const controller = new AbortController();
    state.streamAbort = controller;

    try {
      const qs = startIndex > 0 ? `?startIndex=${encodeURIComponent(String(startIndex))}` : "";
      const response = await fetch(
        `${apiBase}/eve/v1/session/${encodeURIComponent(sessionId)}/stream${qs}`,
        {
          headers: { Accept: "application/x-ndjson" },
          credentials: fetchCredentials,
          signal: controller.signal,
        },
      );
      if (!response.ok || !response.body) {
        throw new Error(`Stream HTTP ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let remainder = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        remainder += decoder.decode(value, { stream: true });
        const lines = remainder.split("\n");
        remainder = lines.pop() ?? "";
        for (const rawLine of lines) {
          const trimmed = rawLine.trim();
          if (!trimmed) continue;
          try {
            handleStreamRecord(JSON.parse(trimmed));
          } catch {
            // Ignora linha parcial/malformada
          }
        }
      }
    } catch (err) {
      if (err?.name !== "AbortError") {
        setActivity("");
        setSending(false);
      }
    }
  }

  async function sendMessage(rawText) {
    const message = String(rawText || "").trim();
    if (!message || state.isSending) return;

    if (state.elements.chips) state.elements.chips.hidden = true;
    appendMessage("user", message);
    setSending(true);
    setActivity("Conectando ao Concierge...");
    state.activeTurnBubble = null;
    state.lastTurnBubbleEl = null;

    try {
      const endpoint = state.sessionId
        ? `${apiBase}/eve/v1/session/${encodeURIComponent(state.sessionId)}`
        : `${apiBase}/eve/v1/session`;

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: fetchCredentials,
        body: JSON.stringify({ message }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg =
          res.status === 429
            ? "Muitas mensagens em sequência. Aguarde um minuto e tente novamente."
            : data.error || `Erro HTTP ${res.status}`;
        throw new Error(errMsg);
      }

      const newSessionId =
        data.sessionId || res.headers.get("x-eve-session-id");
      if (!state.sessionId && newSessionId) {
        state.sessionId = newSessionId;
        openSessionStream(newSessionId);
      }
      setActivity("Pensando...");
    } catch (err) {
      setActivity("");
      setSending(false);
      appendMessage(
        "error",
        err?.message || "Falha ao enviar mensagem ao Concierge.",
      );
    }
  }

  async function resetConversation() {
    const oldSessionId = state.sessionId;
    if (state.streamAbort) {
      state.streamAbort.abort();
      state.streamAbort = null;
    }
    state.sessionId = null;
    state.nextStartIndex = 0;
    state.seenLines.clear();
    state.activeTurnBubble = null;
    state.lastTurnBubbleEl = null;
    if (state.reportsOpen) setReportsOpen(false);
    setActivity("");
    setSending(false);
    addWelcomeMessage();

    if (oldSessionId) {
      fetch(`${apiBase}/eve/v1/session/${encodeURIComponent(oldSessionId)}/end`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: fetchCredentials,
        body: "{}",
      }).catch(() => {});
    }
  }

  function setOpen(nextOpen) {
    state.isOpen = Boolean(nextOpen);
    if (state.elements.win) state.elements.win.hidden = !state.isOpen;
    if (state.elements.launcher) state.elements.launcher.hidden = state.isOpen;
    if (state.isOpen) {
      setTimeout(() => state.elements.input?.focus(), 60);
    }
  }

  function mountWidget() {
    if (document.getElementById("bcConciergeWindow")) return;

    const launcher = document.createElement("button");
    launcher.type = "button";
    launcher.id = "bcConciergeLauncher";
    launcher.className = "bc-launcher";
    launcher.setAttribute("aria-label", "Abrir Chat do Concierge");
    launcher.innerHTML =
      '<span class="bc-launcher-dot" aria-hidden="true"></span><span>Concierge IA</span>';

    const win = document.createElement("section");
    win.id = "bcConciergeWindow";
    win.className = "bc-window";
    win.hidden = true;
    win.setAttribute("role", "dialog");
    win.setAttribute("aria-label", "Chat Concierge Booking Restaurantes");

    win.innerHTML = `
      <header class="bc-head">
        <div class="bc-head-left">
          <div class="bc-avatar" aria-hidden="true">🍽</div>
          <div class="bc-title-box">
            <h2 class="bc-title">Concierge Booking</h2>
            <p class="bc-subtitle">Experiências, cardápio e reservas</p>
          </div>
        </div>
        <div class="bc-head-actions">
          <button type="button" class="bc-icon-btn" id="bcReportsBtn" title="Ver e baixar relatórios de diagnóstico">Relatórios</button>
          <button type="button" class="bc-icon-btn" id="bcResetBtn" title="Nova conversa">↻</button>
          <button type="button" class="bc-icon-btn" id="bcCloseBtn" title="Minimizar chat" aria-label="Minimizar chat">✕</button>
        </div>
      </header>
      <div class="bc-reports-panel" id="bcReportsPanel" hidden></div>
      <div class="bc-messages" id="bcMessages" aria-live="polite"></div>
      <div class="bc-activity" id="bcActivity" hidden>
        <span aria-hidden="true">⏳</span>
        <span id="bcActivityText"></span>
      </div>
      <div class="bc-chips" id="bcChips">
        ${QUICK_PROMPTS.map((q) => `<button type="button" class="bc-chip" data-bc-prompt="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join("")}
      </div>
      <form class="bc-composer" id="bcForm">
        <textarea id="bcInput" class="bc-input" rows="1" placeholder="Pergunte sobre restaurantes, mesas ou reservas..."></textarea>
        <button type="submit" id="bcSendBtn" class="bc-send">Enviar</button>
      </form>
    `;

    document.body.appendChild(launcher);
    document.body.appendChild(win);

    state.elements = {
      launcher,
      win,
      messages: win.querySelector("#bcMessages"),
      activity: win.querySelector("#bcActivity"),
      activityText: win.querySelector("#bcActivityText"),
      chips: win.querySelector("#bcChips"),
      form: win.querySelector("#bcForm"),
      input: win.querySelector("#bcInput"),
      sendBtn: win.querySelector("#bcSendBtn"),
      closeBtn: win.querySelector("#bcCloseBtn"),
      resetBtn: win.querySelector("#bcResetBtn"),
      reportsBtn: win.querySelector("#bcReportsBtn"),
      reportsPanel: win.querySelector("#bcReportsPanel"),
    };

    launcher.addEventListener("click", () => setOpen(true));
    state.elements.closeBtn.addEventListener("click", () => setOpen(false));
    state.elements.resetBtn.addEventListener("click", resetConversation);
    state.elements.reportsBtn.addEventListener("click", () =>
      setReportsOpen(!state.reportsOpen),
    );

    state.elements.chips.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-bc-prompt]");
      if (!btn) return;
      sendMessage(btn.getAttribute("data-bc-prompt"));
    });

    state.elements.form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = state.elements.input.value;
      state.elements.input.value = "";
      sendMessage(text);
    });

    state.elements.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        state.elements.form.requestSubmit();
      }
    });

    addWelcomeMessage();
    if (openOnLoad) setOpen(true);
  }

  window.BookingConciergeWidget = {
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!state.isOpen),
    sendMessage,
    resetConversation,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountWidget);
  } else {
    mountWidget();
  }
})();
