/**
 * Provedor de Web Push (PWA) plugável.
 * Usa a biblioteca `web-push` (VAPID) quando VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY estão configuradas;
 * caso contrário opera em modo log (nada é enviado, apenas registrado).
 */

let webPushModule = null;

async function loadWebPush() {
  if (webPushModule) return webPushModule;
  try {
    const mod = await import('web-push');
    webPushModule = mod.default || mod;
  } catch {
    webPushModule = null;
  }
  return webPushModule;
}

export function getVapidPublicKey() {
  return String(process.env.VAPID_PUBLIC_KEY || '').trim();
}

export function isPushConfigured() {
  return Boolean(getVapidPublicKey() && String(process.env.VAPID_PRIVATE_KEY || '').trim());
}

/**
 * @returns {{ ok: boolean, status: 'sent'|'logged'|'failed'|'gone', error?: string }}
 */
export async function sendPush(subscription, payload) {
  if (!isPushConfigured()) return { ok: true, status: 'logged' };
  const webpush = await loadWebPush();
  if (!webpush) return { ok: false, status: 'failed', error: 'Biblioteca web-push indisponível.' };
  try {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:contato@bookingrestaurantes.local',
      getVapidPublicKey(),
      String(process.env.VAPID_PRIVATE_KEY).trim()
    );
    await webpush.sendNotification(
      { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
      JSON.stringify(payload)
    );
    return { ok: true, status: 'sent' };
  } catch (err) {
    if (err?.statusCode === 404 || err?.statusCode === 410) return { ok: false, status: 'gone', error: 'Assinatura expirada.' };
    return { ok: false, status: 'failed', error: err?.message || 'Falha no envio push.' };
  }
}
