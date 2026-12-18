function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatSafeReplyHtml(text) {
  const escaped = escapeHtml(text || '').trim();
  if (!escaped) return '';
  const withBold = escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return withBold
    .split(/\n{2,}/)
    .map(para => `<p>${para.replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function getSpeechRecognitionCtor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

const DEFAULT_STARTER_PROMPTS = [
  'Quero um restaurante tranquilo perto de mim',
  'Onde tem churrasco ou carnes aberto agora?',
  'Sugira um lugar com mesas disponíveis para jantar'
];

export function createAiConcierge({
  triggerBtn,
  modal,
  backdrop,
  closeBtn,
  resetBtn,
  subtitleEl,
  messagesEl,
  voiceBannerEl,
  voiceStatusTextEl,
  voiceCancelBtn,
  formEl,
  inputEl,
  micBtn,
  sendBtn,
  getContext,
  formatDistanceKm,
  onApplyFilters,
  onSelectRestaurant,
  onFocusOnMap
}) {
  const SpeechRecognitionCtor = getSpeechRecognitionCtor();
  const state = {
    open: false,
    listening: false,
    sending: false,
    history: [], // [{ role: 'user'|'assistant', content: string, restaurants?, followUps?, suggestedFilters?, error?, retryText? }]
    recognition: null,
    cancelledVoice: false,
    finalTranscript: '',
    interimTranscript: ''
  };

  function buildOriginSubtitle() {
    const ctx = getContext?.() || {};
    const origin = ctx.origin;
    if (!origin) return 'Fale ou digite — buscando em todos os restaurantes publicados';
    if (origin.type === 'gps') return 'Fale ou digite — usando sua localização atual (GPS)';
    if (origin.type === 'travel') return `Fale ou digite — Modo Viagem: ${origin.label}`;
    if (origin.type === 'home') return `Fale ou digite — Home: ${origin.label}`;
    return 'Fale ou digite o que você procura hoje';
  }

  function updateSubtitle() {
    if (subtitleEl) subtitleEl.textContent = buildOriginSubtitle();
  }

  function setListeningUi(active, statusText = 'Ouvindo... fale o que você procura') {
    state.listening = Boolean(active);
    triggerBtn?.classList.toggle('is-listening', state.listening);
    micBtn?.classList.toggle('is-listening', state.listening);
    micBtn?.setAttribute('aria-pressed', String(state.listening));
    if (voiceBannerEl) voiceBannerEl.hidden = !state.listening;
    if (voiceStatusTextEl && statusText) voiceStatusTextEl.textContent = statusText;
  }

  function updateComposerDisabled() {
    if (sendBtn) sendBtn.disabled = state.sending;
    if (inputEl) inputEl.disabled = state.sending;
    if (micBtn) micBtn.disabled = state.sending;
  }

  function autoResizeInput() {
    if (!inputEl) return;
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(inputEl.scrollHeight, 112)}px`;
  }

  function scrollMessagesToBottom() {
    if (!messagesEl) return;
    requestAnimationFrame(() => {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    });
  }

  function renderRecommendationCard(item) {
    const card = document.createElement('article');
    card.className = 'ai-rec-card';

    const statusBadge =
      item.open_now === true
        ? '<span class="ai-rec-status open">Aberto</span>'
        : item.open_now === false
          ? '<span class="ai-rec-status closed">Fechado</span>'
          : '';

    const distanceText =
      item.distance_km !== null && item.distance_km !== undefined
        ? `<span class="ai-rec-dist">📍 ~${escapeHtml(formatDistanceKm ? formatDistanceKm(item.distance_km) : `${item.distance_km} km`)}</span>`
        : '';

    const pulseHtml = item.pulse
      ? `<span class="ai-rec-pulse" style="background:${escapeHtml(item.pulse.bg_color || '#f4ede2')};color:${escapeHtml(item.pulse.color || '#0F2A26')};border-color:${escapeHtml(item.pulse.border_color || 'transparent')}">${escapeHtml(item.pulse.label)}${item.pulse.available_tables_count > 0 ? ` · ${item.pulse.available_tables_count} ${item.pulse.available_tables_count === 1 ? 'mesa livre' : 'mesas livres'}` : ''}</span>`
      : '';

    const place = [item.neighborhood, item.city].filter(Boolean).join(' · ');
    const cuisines = (item.cuisines || []).slice(0, 3).map(c => `<span>${escapeHtml(c)}</span>`).join('');
    const price = item.price_range ? `<span class="ai-rec-price">${'$'.repeat(Math.max(1, Math.min(4, Number(item.price_range))))}</span>` : '';
    const coverHtml = item.cover_url
      ? `<img src="${escapeHtml(item.cover_url)}" alt="${escapeHtml(item.name)}" loading="lazy">`
      : '<span class="ai-rec-cover-fallback">⌖</span>';

    card.innerHTML = `
      <div class="ai-rec-top">
        <div class="ai-rec-thumb">${coverHtml}</div>
        <div class="ai-rec-info">
          <div class="ai-rec-title-row">
            <h4>${escapeHtml(item.name)}</h4>
            ${price}
          </div>
          ${place ? `<p class="ai-rec-place">${escapeHtml(place)}</p>` : ''}
          <div class="ai-rec-badges">
            ${statusBadge}
            ${distanceText}
            ${pulseHtml}
          </div>
        </div>
      </div>
      ${item.reason ? `<p class="ai-rec-reason">✨ ${escapeHtml(item.reason)}</p>` : ''}
      ${cuisines ? `<div class="ai-rec-tags">${cuisines}</div>` : ''}
      <div class="ai-rec-actions">
        <a class="ai-rec-btn primary" href="/detalhe.html?slug=${encodeURIComponent(item.slug)}">Ver detalhes</a>
        <button type="button" class="ai-rec-btn secondary" data-action="dishes">Ver cardápio</button>
        ${item.lat !== null && item.lng !== null && item.lat !== undefined && item.lng !== undefined ? '<button type="button" class="ai-rec-btn ghost" data-action="map">No mapa</button>' : ''}
      </div>
    `;

    card.querySelector('[data-action="dishes"]')?.addEventListener('click', () => {
      close();
      onSelectRestaurant?.(item);
    });
    card.querySelector('[data-action="map"]')?.addEventListener('click', () => {
      close();
      onFocusOnMap?.(item);
    });

    return card;
  }

  function renderMessages() {
    if (!messagesEl) return;
    messagesEl.replaceChildren();

    // Welcome card when conversation hasn't started yet
    if (!state.history.length) {
      const welcome = document.createElement('div');
      welcome.className = 'ai-msg ai-msg-assistant ai-msg-welcome';
      welcome.innerHTML = `
        <div class="ai-msg-bubble">
          <p><strong>Olá! Sou o Concierge IA do Booking Restaurantes.</strong></p>
          <p>Diga ou escreva o que você procura — culinária, prato, movimento (tranquilo ou agitado), área externa ou perto de você — e eu busco as melhores opções ao vivo.</p>
        </div>
      `;

      if (!SpeechRecognitionCtor) {
        const note = document.createElement('div');
        note.className = 'ai-inline-notice';
        note.textContent = 'Ditado por voz não está disponível neste navegador. Você pode digitar sua pergunta abaixo normalmente.';
        welcome.append(note);
      }

      const starters = document.createElement('div');
      starters.className = 'ai-suggestions';
      for (const prompt of DEFAULT_STARTER_PROMPTS) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ai-suggestion-chip';
        chip.textContent = prompt;
        chip.addEventListener('click', () => sendMessage(prompt));
        starters.append(chip);
      }
      welcome.append(starters);
      messagesEl.append(welcome);
      return;
    }

    state.history.forEach((entry, idx) => {
      const isLast = idx === state.history.length - 1;
      const wrapper = document.createElement('div');
      wrapper.className = `ai-msg ai-msg-${entry.role}${entry.error ? ' is-error' : ''}`;

      const bubble = document.createElement('div');
      bubble.className = 'ai-msg-bubble';
      if (entry.role === 'user') {
        bubble.textContent = entry.content;
      } else {
        bubble.innerHTML = formatSafeReplyHtml(entry.content);
      }
      wrapper.append(bubble);

      if (entry.error && entry.retryText) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'ai-retry-btn';
        retryBtn.textContent = '↻ Tentar novamente';
        retryBtn.addEventListener('click', () => {
          // Remove the failed assistant message and resend cleanly
          state.history = state.history.filter(m => m !== entry);
          // Also remove duplicate trailing user message so sendMessage re-adds cleanly
          if (state.history[state.history.length - 1]?.role === 'user' && state.history[state.history.length - 1]?.content === entry.retryText) {
            state.history.pop();
          }
          sendMessage(entry.retryText);
        });
        wrapper.append(retryBtn);
      }

      if (Array.isArray(entry.restaurants) && entry.restaurants.length) {
        const cardsWrap = document.createElement('div');
        cardsWrap.className = 'ai-rec-list';
        for (const r of entry.restaurants) {
          cardsWrap.append(renderRecommendationCard(r));
        }
        wrapper.append(cardsWrap);
      }

      if (entry.suggestedFilters && isLast) {
        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'ai-apply-filters-btn';
        applyBtn.textContent = '⚡ Aplicar esta busca na lista e no mapa';
        applyBtn.addEventListener('click', () => {
          close();
          onApplyFilters?.(entry.suggestedFilters);
        });
        wrapper.append(applyBtn);
      }

      if (Array.isArray(entry.followUps) && entry.followUps.length && isLast && !state.sending) {
        const chipsWrap = document.createElement('div');
        chipsWrap.className = 'ai-suggestions';
        for (const suggestion of entry.followUps) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'ai-suggestion-chip';
          chip.textContent = suggestion;
          chip.addEventListener('click', () => sendMessage(suggestion));
          chipsWrap.append(chip);
        }
        wrapper.append(chipsWrap);
      }

      messagesEl.append(wrapper);
    });

    if (state.sending) {
      const loading = document.createElement('div');
      loading.className = 'ai-msg ai-msg-assistant ai-msg-thinking';
      loading.innerHTML = `
        <div class="ai-msg-bubble">
          <span class="ai-thinking-dots" aria-hidden="true"><span></span><span></span><span></span></span>
          <span class="ai-thinking-label">Consultando restaurantes e disponibilidade ao vivo...</span>
        </div>
      `;
      messagesEl.append(loading);
    }

    scrollMessagesToBottom();
  }

  function showVoiceNotice(message) {
    if (!messagesEl) return;
    const existing = messagesEl.querySelector('.ai-voice-temp-notice');
    if (existing) existing.remove();
    const note = document.createElement('div');
    note.className = 'ai-inline-notice ai-voice-temp-notice';
    note.textContent = message;
    messagesEl.append(note);
    scrollMessagesToBottom();
  }

  function stopListening({ abort = false } = {}) {
    if (!state.recognition) {
      setListeningUi(false);
      return;
    }
    state.cancelledVoice = Boolean(abort);
    try {
      if (abort) state.recognition.abort();
      else state.recognition.stop();
    } catch {}
    if (abort) {
      state.recognition = null;
      state.finalTranscript = '';
      state.interimTranscript = '';
      setListeningUi(false);
    }
  }

  function startListening() {
    if (state.sending) return;
    if (!SpeechRecognitionCtor) {
      showVoiceNotice('Ditado por voz não é suportado neste navegador. Digite sua mensagem abaixo.');
      inputEl?.focus();
      return;
    }
    if (state.listening) {
      stopListening({ abort: false });
      return;
    }

    state.cancelledVoice = false;
    state.finalTranscript = '';
    state.interimTranscript = '';

    const recognition = new SpeechRecognitionCtor();
    recognition.lang = 'pt-BR';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    state.recognition = recognition;

    recognition.onstart = () => {
      setListeningUi(true, 'Ouvindo... fale o restaurante ou prato que deseja');
    };

    recognition.onresult = event => {
      let finals = '';
      let interims = '';
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res[0]?.transcript || '';
        if (res.isFinal) finals += `${transcript} `;
        else interims += `${transcript} `;
      }
      state.finalTranscript = finals.trim();
      state.interimTranscript = interims.trim();
      const preview = [state.finalTranscript, state.interimTranscript].filter(Boolean).join(' ').trim();
      if (preview && voiceStatusTextEl) {
        voiceStatusTextEl.textContent = `Ouvindo: “${preview}”`;
      }
    };

    recognition.onerror = event => {
      const code = event?.error || '';
      if (state.cancelledVoice || code === 'aborted') return;
      const friendly = {
        'not-allowed': 'Permissão de microfone negada. Libere o microfone no navegador ou digite abaixo.',
        'service-not-allowed': 'Serviço de voz bloqueado neste navegador. Você pode digitar sua pergunta abaixo.',
        'no-speech': 'Não ouvi nenhuma fala. Toque no microfone novamente ou digite sua pergunta.',
        'audio-capture': 'Nenhum microfone foi detectado neste dispositivo. Você pode digitar abaixo.',
        network: 'Falha de conexão no reconhecimento de voz. Tente novamente ou digite abaixo.'
      };
      showVoiceNotice(friendly[code] || 'Não foi possível capturar o áudio. Tente novamente ou digite abaixo.');
    };

    recognition.onend = () => {
      const spoken = [state.finalTranscript, state.interimTranscript].filter(Boolean).join(' ').trim();
      const wasCancelled = state.cancelledVoice;
      state.recognition = null;
      state.finalTranscript = '';
      state.interimTranscript = '';
      state.cancelledVoice = false;
      setListeningUi(false);

      if (!wasCancelled && spoken) {
        sendMessage(spoken);
      }
    };

    try {
      recognition.start();
    } catch {
      state.recognition = null;
      setListeningUi(false);
      showVoiceNotice('Não foi possível iniciar o microfone. Tente tocar novamente ou digite abaixo.');
    }
  }

  async function sendMessage(rawText) {
    const text = String(rawText || '').trim();
    if (!text || state.sending) return;
    if (state.listening) stopListening({ abort: true });

    state.history.push({ role: 'user', content: text });
    if (inputEl) {
      inputEl.value = '';
      autoResizeInput();
    }
    state.sending = true;
    updateComposerDisabled();
    renderMessages();

    const apiMessages = state.history
      .filter(m => !m.error && (m.role === 'user' || m.role === 'assistant'))
      .map(m => ({ role: m.role, content: m.content }));

    try {
      const response = await fetch('/api/ai/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: apiMessages,
          context: getContext ? getContext() : {}
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data?.error || 'Não foi possível obter recomendações da IA agora.');
      }

      state.history.push({
        role: 'assistant',
        content: data.reply || 'Aqui estão as recomendações que encontrei.',
        restaurants: Array.isArray(data.restaurants) ? data.restaurants : [],
        followUps: Array.isArray(data.follow_up_suggestions) ? data.follow_up_suggestions : [],
        suggestedFilters: data.suggested_filters || null
      });
    } catch (err) {
      state.history.push({
        role: 'assistant',
        content: err?.message || 'Ocorreu um erro ao falar com a IA. Tente novamente.',
        error: true,
        retryText: text
      });
    } finally {
      state.sending = false;
      updateComposerDisabled();
      renderMessages();
    }
  }

  function open({ autoListen = false } = {}) {
    if (!modal) return;
    state.open = true;
    updateSubtitle();
    renderMessages();
    modal.hidden = false;
    document.body.style.overflow = 'hidden';

    if (autoListen) {
      if (SpeechRecognitionCtor) {
        setTimeout(() => {
          if (state.open) startListening();
        }, 120);
      } else {
        setTimeout(() => inputEl?.focus(), 120);
      }
    } else {
      setTimeout(() => inputEl?.focus(), 120);
    }
  }

  function close() {
    if (!modal || !state.open) return;
    stopListening({ abort: true });
    state.open = false;
    modal.hidden = true;
    document.body.style.overflow = '';
  }

  function resetConversation() {
    stopListening({ abort: true });
    state.history = [];
    renderMessages();
    inputEl?.focus();
  }

  // Event wiring
  triggerBtn?.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    open({ autoListen: true });
  });

  closeBtn?.addEventListener('click', close);
  backdrop?.addEventListener('click', close);
  resetBtn?.addEventListener('click', resetConversation);
  voiceCancelBtn?.addEventListener('click', () => stopListening({ abort: true }));
  micBtn?.addEventListener('click', () => startListening());

  formEl?.addEventListener('submit', event => {
    event.preventDefault();
    sendMessage(inputEl?.value || '');
  });

  inputEl?.addEventListener('input', autoResizeInput);
  inputEl?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage(inputEl.value);
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && state.open) {
      close();
    }
  });

  return {
    open,
    close,
    resetConversation,
    updateContext: updateSubtitle,
    isOpen: () => state.open
  };
}