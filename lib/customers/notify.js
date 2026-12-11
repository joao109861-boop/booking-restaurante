/**
 * Orquestrador de avisos e logs de e-mail para clientes e parceiros.
 */
import { randomUUID } from 'node:crypto';
import { getEmailProvider } from '../notifications/email-provider.js';
import { EMAIL_TEMPLATES } from '../notifications/email-templates.js';
import { sendPush } from '../notifications/push-provider.js';
import { WhatsAppCloudProvider } from '../notifications/whatsapp-provider.js';

export function getPublicAppUrl() {
  return String(process.env.PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

export async function sendAccountEmail(db, { customerId = null, userId = null, toEmail, templateKey, templateParams = {} }) {
  const builder = EMAIL_TEMPLATES[templateKey];
  if (!builder || !toEmail) return null;

  const rendered = builder({ appUrl: getPublicAppUrl(), ...templateParams });
  const provider = getEmailProvider();
  const result = await provider.sendEmail({
    to: toEmail,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text
  });

  const logId = randomUUID();
  await db.prepare(`
    INSERT INTO customer_email_logs (
      id, customer_id, user_id, to_email, template_key, subject, provider, provider_message_id, status, error
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    logId,
    customerId || null,
    userId || null,
    toEmail,
    templateKey,
    rendered.subject,
    provider.name,
    result.providerMessageId || null,
    result.status,
    result.error || null
  );

  return { id: logId, status: result.status, provider: provider.name };
}

export async function notifyCustomer(db, customerId, {
  category = 'general',
  title,
  body = '',
  linkUrl = '/conta.html',
  channels = ['in_app'],
  emailTemplate = null,
  emailParams = {}
}) {
  if (!customerId || !title) return [];
  const profile = await db.prepare(`
    SELECT cp.id, cp.user_id, cp.phone_e164, cp.whatsapp_opt_in, u.email, u.first_name, u.name
    FROM customer_profiles cp
    JOIN users u ON u.id = cp.user_id
    WHERE cp.id=?
  `).get(customerId);
  if (!profile) return [];

  const firstName = profile.first_name || String(profile.name || '').split(' ')[0] || 'Cliente';
  const results = [];

  for (const ch of channels) {
    if (ch === 'in_app') {
      const id = randomUUID();
      await db.prepare(`
        INSERT INTO customer_notifications (id, customer_id, channel, category, title, body, link_url, status)
        VALUES (?, ?, 'in_app', ?, ?, ?, ?, 'sent')
      `).run(id, customerId, category, title, body, linkUrl);
      results.push({ channel: 'in_app', id, status: 'sent' });
      continue;
    }

    if (ch === 'email' && emailTemplate && profile.email) {
      const emailRes = await sendAccountEmail(db, {
        customerId,
        userId: profile.user_id,
        toEmail: profile.email,
        templateKey: emailTemplate,
        templateParams: { firstName, ...emailParams }
      });
      await db.prepare(`
        INSERT INTO customer_notifications (id, customer_id, channel, category, title, body, link_url, status)
        VALUES (?, ?, 'email', ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), customerId, category, title, body, linkUrl,
        emailRes?.status === 'failed' ? 'failed' : 'sent'
      );
      results.push({ channel: 'email', ...emailRes });
      continue;
    }

    if (ch === 'push') {
      const subs = await db.prepare('SELECT id, endpoint, p256dh, auth FROM customer_push_subscriptions WHERE customer_id=?').all(customerId);
      if (subs.length) {
        let sentAny = false;
        let lastErr = null;
        for (const sub of subs) {
          const pushRes = await sendPush(sub, { title, body, url: linkUrl, category });
          if (pushRes.status === 'gone') {
            await db.prepare('DELETE FROM customer_push_subscriptions WHERE id=?').run(sub.id);
          } else if (pushRes.ok) {
            sentAny = true;
          } else {
            lastErr = pushRes.error || 'Erro push';
          }
        }
        await db.prepare(`
          INSERT INTO customer_notifications (id, customer_id, channel, category, title, body, link_url, status, error)
          VALUES (?, ?, 'push', ?, ?, ?, ?, ?, ?)
        `).run(randomUUID(), customerId, category, title, body, linkUrl, sentAny ? 'sent' : 'failed', lastErr);
        results.push({ channel: 'push', status: sentAny ? 'sent' : 'failed' });
      }
      continue;
    }

    if (ch === 'whatsapp' && Number(profile.whatsapp_opt_in) === 1 && profile.phone_e164) {
      const wa = new WhatsAppCloudProvider();
      const waRes = await wa.sendTextMessage({
        toPhone: profile.phone_e164,
        text: `${title}${body ? `\n${body}` : ''}`
      });
      const st = waRes.sent ? 'sent' : (waRes.channel === 'log' ? 'queued' : 'failed');
      await db.prepare(`
        INSERT INTO customer_notifications (id, customer_id, channel, category, title, body, link_url, status, error)
        VALUES (?, ?, 'whatsapp', ?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), customerId, category, title, body, linkUrl, st, waRes.sent ? null : waRes.reason);
      results.push({ channel: 'whatsapp', status: st, reason: waRes.reason });
    }
  }

  return results;
}
