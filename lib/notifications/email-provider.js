/**
 * Provedor de E-mail plugável.
 *  - LogEmailProvider (padrão): não envia nada; o envio fica registrado no banco/console.
 *  - ResendEmailProvider: usa a API HTTP do Resend via fetch nativo (sem SDK).
 *
 * Seleção via .env:  EMAIL_PROVIDER=log|resend  RESEND_API_KEY=...  EMAIL_FROM="Booking <no-reply@dominio>"
 */

export class LogEmailProvider {
  constructor() { this.name = 'log'; }
  async sendEmail({ to, subject }) {
    if (process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT) {
      console.log(`[Email:log] para=${to} assunto="${subject}"`);
    }
    return { ok: true, status: 'logged', providerMessageId: null };
  }
}

export class ResendEmailProvider {
  constructor({ apiKey, from, fetchFn = globalThis.fetch } = {}) {
    this.name = 'resend';
    this.apiKey = apiKey;
    this.from = from || 'Booking Restaurantes <onboarding@resend.dev>';
    this.fetchFn = fetchFn;
  }
  async sendEmail({ to, subject, html, text }) {
    try {
      const resp = await this.fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: this.from, to: [to], subject, html, text })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) return { ok: false, status: 'failed', error: data?.message || `HTTP ${resp.status}` };
      return { ok: true, status: 'sent', providerMessageId: data?.id || null };
    } catch (err) {
      return { ok: false, status: 'failed', error: err.message };
    }
  }
}

export function getEmailProvider() {
  const kind = String(process.env.EMAIL_PROVIDER || 'log').trim().toLowerCase();
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  if (kind === 'resend' && apiKey) {
    return new ResendEmailProvider({ apiKey, from: process.env.EMAIL_FROM });
  }
  return new LogEmailProvider();
}
