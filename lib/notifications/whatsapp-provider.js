const META_GRAPH_BASE = 'https://graph.facebook.com/v21.0';

function normalizePhoneForWhatsApp(phone) {
  return String(phone || '').replace(/[^\d]/g, '');
}

/**
 * Provedor real da WhatsApp Cloud API (Meta) com fallback seguro quando
 * as credenciais não estão configuradas no ambiente.
 */
export class WhatsAppCloudProvider {
  constructor({
    accessToken = process.env.WHATSAPP_ACCESS_TOKEN || '',
    phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    fetchFn = globalThis.fetch,
    timeoutMs = 6000
  } = {}) {
    this.accessToken = String(accessToken || '').trim();
    this.phoneNumberId = String(phoneNumberId || '').trim();
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
  }

  isConfigured() {
    return Boolean(this.accessToken && this.phoneNumberId);
  }

  /**
   * Mensagem de texto simples (avisos da Área de Clientes).
   * Observação: fora da janela de 24h a Meta exige templates aprovados; nesse caso a API
   * retorna erro e o aviso permanece registrado como 'failed' para o canal whatsapp.
   */
  async sendTextMessage({ toPhone, text }) {
    const recipient = normalizePhoneForWhatsApp(toPhone);
    if (!recipient) return { sent: false, channel: 'none', reason: 'Telefone inválido ou ausente.' };
    if (!this.isConfigured()) return { sent: false, channel: 'log', reason: 'WhatsApp Cloud API não configurada.' };
    try {
      const response = await this.fetchFn(`${META_GRAPH_BASE}/${encodeURIComponent(this.phoneNumberId)}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: recipient, type: 'text', text: { body: String(text || '').slice(0, 4000) } }),
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      if (!response.ok) return { sent: false, channel: 'whatsapp_cloud_api', reason: `HTTP ${response.status}` };
      const data = await response.json().catch(() => ({}));
      return { sent: true, channel: 'whatsapp_cloud_api', messageId: data?.messages?.[0]?.id || null };
    } catch {
      return { sent: false, channel: 'whatsapp_cloud_api', reason: 'Falha de comunicação com WhatsApp Cloud API.' };
    }
  }

  async sendCheckinApprovalPrompt({
    toPhone,
    guestName,
    tableCode,
    restaurantName,
    approvalToken,
    approvalUrl = ''
  }) {
    const recipient = normalizePhoneForWhatsApp(toPhone);
    if (!recipient) {
      return { sent: false, channel: 'fallback_link', reason: 'Telefone do titular inválido ou ausente.' };
    }

    if (!this.isConfigured()) {
      return {
        sent: false,
        channel: 'fallback_link',
        reason: 'WhatsApp Cloud API não configurada no servidor (usando link direto e Recepção).'
      };
    }

    const bodyText = `Usuário "${guestName}" deseja realizar check-in na ${tableCode} — ${restaurantName}. Permitir?${approvalUrl ? `\n\nLink alternativo: ${approvalUrl}` : ''}`;

    const payload = {
      messaging_product: 'whatsapp',
      to: recipient,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: bodyText },
        action: {
          buttons: [
            {
              type: 'reply',
              reply: {
                id: `checkin_approve:${approvalToken}`,
                title: 'Sim, permitir'
              }
            },
            {
              type: 'reply',
              reply: {
                id: `checkin_deny:${approvalToken}`,
                title: 'Não permitir'
              }
            }
          ]
        }
      }
    };

    try {
      const response = await this.fetchFn(`${META_GRAPH_BASE}/${encodeURIComponent(this.phoneNumberId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs)
      });

      if (!response.ok) {
        return {
          sent: false,
          channel: 'fallback_link',
          reason: `WhatsApp Cloud API retornou HTTP ${response.status}.`
        };
      }

      const data = await response.json().catch(() => ({}));
      return {
        sent: true,
        channel: 'whatsapp_cloud_api',
        messageId: data?.messages?.[0]?.id || null
      };
    } catch {
      return {
        sent: false,
        channel: 'fallback_link',
        reason: 'Falha de comunicação com WhatsApp Cloud API.'
      };
    }
  }
}

/**
 * Extrai decisões de botões interativos de um payload Webhook da Meta WhatsApp Cloud API.
 */
export function extractWhatsAppButtonDecisions(webhookBody) {
  const decisions = [];
  const entries = Array.isArray(webhookBody?.entry) ? webhookBody.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
      for (const msg of messages) {
        const replyId = msg?.interactive?.button_reply?.id;
        if (typeof replyId !== 'string') continue;
        if (replyId.startsWith('checkin_approve:')) {
          decisions.push({
            decision: 'approve',
            token: replyId.slice('checkin_approve:'.length).trim(),
            from: msg.from || null
          });
        } else if (replyId.startsWith('checkin_deny:')) {
          decisions.push({
            decision: 'deny',
            token: replyId.slice('checkin_deny:'.length).trim(),
            from: msg.from || null
          });
        }
      }
    }
  }
  return decisions;
}
