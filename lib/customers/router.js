/**
 * Roteador HTTP da Área de Clientes, Passkeys, Modo Viagem, Push PWA e Portais de Parceiros.
 */
import { randomUUID } from 'node:crypto';
import {
  AccountError,
  attachRoleProfile,
  buildAccountCookie,
  changePassword,
  checkAccountRateLimit,
  clearAccountCookie,
  consumePasswordResetToken,
  createAccountSession,
  createCustomerProfile,
  createPasswordResetToken,
  getAuthenticatedAccount,
  getClientIp,
  linkPastReservations,
  loadAccountById,
  loginWithPassword,
  normalizeEmail,
  normalizePhone,
  recordLogin,
  registerAccount,
  resetAccountRateLimit,
  revokeAccountSession
} from './auth.js';
import {
  deletePasskey,
  finishPasskeyLogin,
  finishPasskeyRegistration,
  listPasskeys,
  startPasskeyLogin,
  startPasskeyRegistration
} from './passkeys.js';
import {
  deleteFaceRecognition,
  enrollFaceRecognition,
  getFaceRecognitionStatus,
  startFaceLogin,
  verifyFaceLogin
} from './face-recognition.js';
import {
  awardActivityPoints,
  getCustomerActivityReport,
  getCustomerActivitySummary
} from './activity-points.js';
import {
  buildVisitKey,
  getVisitEligibleTargets,
  submitVisitRating
} from '../ratings-fifo.js';
import { getPublicAppUrl, notifyCustomer, sendAccountEmail } from './notify.js';
import { getVapidPublicKey, isPushConfigured } from '../notifications/push-provider.js';
import { isValidCoordinatePair, parseNumericCoordinate, roundCoordinate } from '../geolocation/distance.js';
import { GeoapifyProvider } from '../geolocation/geoapify-provider.js';
import { forwardGeocodeWithCache } from '../geolocation/service.js';
import { processNoShowReservations } from '../reservations/no-show.js';
import { recordOperationalEvent } from '../analytics/events.js';

function sendWithCookie(res, status, payload, cookieHeader) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (cookieHeader) headers['Set-Cookie'] = cookieHeader;
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
  return true;
}

function handleError(res, json, err) {
  if (err instanceof AccountError) {
    return json(res, err.status, { error: err.message, code: err.code });
  }
  console.error('[Customer API Error]', err);
  return json(res, 500, { error: 'Erro interno no serviço de contas.', code: 'INTERNAL_ERROR' });
}

async function requireAuth(db, req, res, json, { requireCustomerProfile = false } = {}) {
  const account = await getAuthenticatedAccount(db, req);
  if (!account) {
    json(res, 401, { error: 'Autenticação necessária.', code: 'UNAUTHORIZED' });
    return null;
  }
  if (requireCustomerProfile && !account.customer_id) {
    account.customer_id = await createCustomerProfile(db, account.user_id);
    const refreshed = await loadAccountById(db, account.user_id, { session_id: account.session_id });
    return refreshed;
  }
  return account;
}

async function loadTravelSuggestions(db, customerId) {
  const profile = await db.prepare('SELECT travel_mode_enabled FROM customer_profiles WHERE id=?').get(customerId);
  if (!profile || Number(profile.travel_mode_enabled) !== 1) return [];
  const destinations = await db.prepare(`
    SELECT id, city, country_code, starts_on, ends_on
    FROM customer_locations WHERE customer_id=? AND kind='travel' AND active=1
    ORDER BY created_at DESC
  `).all(customerId);
  if (!destinations.length) return [];

  const suggestions = [];
  for (const dest of destinations.slice(0, 5)) {
    if (!dest.city) continue;
    const matches = await db.prepare(`
      SELECT id, slug, name, city, country_code, address, price_range
      FROM restaurants
      WHERE status='published' AND lower(city) LIKE ?
      ORDER BY updated_at DESC LIMIT 5
    `).all(`%${dest.city.trim().toLowerCase()}%`);
    for (const r of matches) {
      suggestions.push({ destination_id: dest.id, destination_city: dest.city, starts_on: dest.starts_on, ends_on: dest.ends_on, restaurant: r });
    }
  }
  return suggestions;
}

export async function handleCustomerRequest(req, res, u, { db, body, json: rawJson }) {
  const path = u.pathname;
  const method = req.method;
  const json = (r, status, data) => {
    rawJson(r, status, data);
    return true;
  };

  try {
    // ---------------------------------------------------------------- Auth pública
    if (path === '/api/customer/auth/register' && method === 'POST') {
      const data = await body(req);
      const { userId, roleId, firstName, email, linkedReservations } = await registerAccount(db, data, 'customer');
      const { token } = await createAccountSession(db, userId, req);
      await recordLogin(db, userId);

      try {
        await sendAccountEmail(db, {
          customerId: roleId,
          userId,
          toEmail: email,
          templateKey: 'welcome',
          templateParams: { firstName }
        });
      } catch {}

      try {
        await notifyCustomer(db, roleId, {
          category: 'welcome',
          title: `Bem-vindo(a), ${firstName}!`,
          body: linkedReservations > 0
            ? `Encontramos ${linkedReservations} reserva(s) anterior(es) com seu e-mail e vinculamos à sua conta.`
            : 'Configure sua cidade Home, preferências e Modo Viagem para receber recomendações personalizadas.',
          linkUrl: '/conta.html',
          channels: ['in_app']
        });
      } catch {}

      const account = await loadAccountById(db, userId);
      return sendWithCookie(res, 201, { account, token, linked_reservations: linkedReservations, face_recognition_enabled: false }, buildAccountCookie(token));
    }

    if (path === '/api/customer/auth/login' && method === 'POST') {
      const data = await body(req);
      const email = normalizeEmail(data?.email);
      const ip = getClientIp(req);
      const rlKey = `login:${ip}:${email}`;
      if (!(await checkAccountRateLimit(db, rlKey, { max: 10 }))) {
        return json(res, 429, { error: 'Muitas tentativas de login. Aguarde alguns minutos.', code: 'RATE_LIMITED' });
      }

      const userId = await loginWithPassword(db, { email, password: data?.password });
      await resetAccountRateLimit(db, rlKey);

      if (data?.ensure_customer !== false) {
        const hasCustomer = await db.prepare('SELECT id FROM customer_profiles WHERE user_id=?').get(userId);
        if (!hasCustomer) {
          const cpId = await createCustomerProfile(db, userId);
          await linkPastReservations(db, cpId, email);
        }
      }

      const { token } = await createAccountSession(db, userId, req);
      await recordLogin(db, userId);
      const account = await loadAccountById(db, userId);
      const faceStatus = await getFaceRecognitionStatus(db, userId);
      return sendWithCookie(res, 200, { account, token, face_recognition_enabled: faceStatus.enabled }, buildAccountCookie(token));
    }

    if (path === '/api/customer/auth/logout' && method === 'POST') {
      await revokeAccountSession(db, req);
      return sendWithCookie(res, 200, { ok: true }, clearAccountCookie());
    }

    if (path === '/api/customer/auth/activate-role' && method === 'POST') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      const data = await body(req);
      const role = String(data?.role || '').trim();
      const roleId = await attachRoleProfile(db, account.user_id, role, data);
      if (role === 'customer') {
        await linkPastReservations(db, roleId, account.email);
      } else if (role === 'supplier' || role === 'courier') {
        try {
          await sendAccountEmail(db, {
            userId: account.user_id,
            toEmail: account.email,
            templateKey: 'partner_welcome',
            templateParams: {
              firstName: account.first_name || 'Parceiro',
              roleLabel: role === 'supplier' ? 'Fornecedor' : 'Entregador',
              panelPath: role === 'supplier' ? '/fornecedor-portal.html' : '/entregador.html'
            }
          });
        } catch {}
      }
      const updated = await loadAccountById(db, account.user_id, { session_id: account.session_id });
      return json(res, 200, { ok: true, role_id: roleId, account: updated });
    }

    if (path === '/api/customer/auth/password/forgot' && method === 'POST') {
      const data = await body(req);
      const email = normalizeEmail(data?.email);
      const ip = getClientIp(req);
      if (!(await checkAccountRateLimit(db, `forgot:${ip}`, { max: 5 }))) {
        return json(res, 429, { error: 'Muitas solicitações. Aguarde alguns minutos.', code: 'RATE_LIMITED' });
      }
      if (email) {
        const uRow = await db.prepare('SELECT id, first_name, name, email FROM users WHERE email=? AND active=1').get(email);
        if (uRow) {
          const cp = await db.prepare('SELECT id FROM customer_profiles WHERE user_id=?').get(uRow.id);
          const resetToken = await createPasswordResetToken(db, uRow.id);
          const resetUrl = `${getPublicAppUrl()}/conta.html?reset_token=${encodeURIComponent(resetToken)}`;
          await sendAccountEmail(db, {
            customerId: cp?.id || null,
            userId: uRow.id,
            toEmail: uRow.email,
            templateKey: 'password_reset',
            templateParams: { firstName: uRow.first_name || uRow.name || 'Cliente', resetUrl }
          });
        }
      }
      return json(res, 200, { ok: true, message: 'Se o e-mail existir na base, enviaremos instruções para redefinir sua senha.' });
    }

    if (path === '/api/customer/auth/password/reset' && method === 'POST') {
      const data = await body(req);
      await consumePasswordResetToken(db, data?.token, data?.new_password);
      return sendWithCookie(res, 200, { ok: true, message: 'Senha redefinida com sucesso. Faça login com a nova senha.' }, clearAccountCookie());
    }

    if (path === '/api/customer/auth/password/change' && method === 'POST') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      const data = await body(req);
      await changePassword(db, account.user_id, data?.current_password, data?.new_password);
      return json(res, 200, { ok: true, message: 'Senha atualizada com sucesso.' });
    }

    // ---------------------------------------------------------------- Passkeys
    if (path === '/api/customer/passkeys/register/options' && method === 'POST') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      const out = await startPasskeyRegistration(db, account, req);
      return json(res, 200, out);
    }

    if (path === '/api/customer/passkeys/register/verify' && method === 'POST') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      const data = await body(req);
      const factor = await finishPasskeyRegistration(db, account, data, req);
      return json(res, 201, { ok: true, passkey: factor });
    }

    const passkeyDeleteMatch = path.match(/^\/api\/customer\/passkeys\/([\w-]+)$/);
    if (passkeyDeleteMatch && method === 'DELETE') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      await deletePasskey(db, account.user_id, passkeyDeleteMatch[1]);
      return json(res, 200, { ok: true });
    }

    if (path === '/api/customer/passkeys/login/options' && method === 'POST') {
      const data = await body(req);
      const out = await startPasskeyLogin(db, data?.email, req);
      return json(res, 200, out);
    }

    if (path === '/api/customer/passkeys/login/verify' && method === 'POST') {
      const data = await body(req);
      const userId = await finishPasskeyLogin(db, data, req);
      const { token } = await createAccountSession(db, userId, req);
      await recordLogin(db, userId);
      const account = await loadAccountById(db, userId);
      return sendWithCookie(res, 200, { account, token }, buildAccountCookie(token));
    }

    // ---------------------------------------------------------------- Reconhecimento Facial (1:1)
    if (path === '/api/customer/face/enroll' && method === 'POST') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      const data = await body(req);
      const face_recognition = await enrollFaceRecognition(db, account, data, req);
      return json(res, 201, { ok: true, face_recognition });
    }

    if (path === '/api/customer/face' && method === 'DELETE') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      await deleteFaceRecognition(db, account.user_id);
      return json(res, 200, { ok: true });
    }

    if (path === '/api/customer/face/login/start' && method === 'POST') {
      const data = await body(req);
      const out = await startFaceLogin(db, data?.email, req);
      return json(res, 200, out);
    }

    if (path === '/api/customer/face/login/verify' && method === 'POST') {
      const data = await body(req);
      const { userId, distance } = await verifyFaceLogin(db, data, req);
      const { token } = await createAccountSession(db, userId, req);
      await recordLogin(db, userId);
      const account = await loadAccountById(db, userId);
      return sendWithCookie(res, 200, { account, token, distance, face_recognition_enabled: true }, buildAccountCookie(token));
    }

    // ---------------------------------------------------------------- Perfil (/me)
    if (path === '/api/customer/me' && method === 'GET') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      await processNoShowReservations(db, { notifyCustomer, recordOperationalEvent }).catch(() => {});
      const metrics = account.customer_id
        ? await db.prepare('SELECT * FROM customer_metrics WHERE customer_id=?').get(account.customer_id)
        : null;
      const passkeys = await listPasskeys(db, account.user_id);
      const face_recognition = await getFaceRecognitionStatus(db, account.user_id);
      const activity_summary = await getCustomerActivitySummary(db, account.user_id, { customerId: account.customer_id }).catch(() => null);
      const unreadRow = account.customer_id
        ? await db.prepare("SELECT COUNT(*) AS c FROM customer_notifications WHERE customer_id=? AND channel='in_app' AND read_at IS NULL").get(account.customer_id)
        : { c: 0 };
      const travelSuggestions = account.customer_id
        ? await loadTravelSuggestions(db, account.customer_id)
        : [];
      const locations = account.customer_id
        ? await db.prepare('SELECT * FROM customer_locations WHERE customer_id=? AND active=1 ORDER BY kind, created_at DESC').all(account.customer_id)
        : [];
      return json(res, 200, {
        account,
        metrics: metrics || null,
        passkeys,
        face_recognition,
        activity_summary,
        unread_notifications: Number(unreadRow?.c || 0),
        travel_mode_enabled: Boolean(account.profiles?.customer?.travel_mode_enabled),
        locations,
        travel_suggestions: travelSuggestions
      });
    }

    // ---------------------------------------------------------------- Atividade, Pontos, Compartilhamento & Avaliações do cliente
    if (path === '/api/customer/activity' && method === 'GET') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      const report = await getCustomerActivityReport(db, account.user_id, { customerId: account.customer_id });
      return json(res, 200, report);
    }

    if (path === '/api/customer/shares' && method === 'POST') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      const data = await body(req);
      const targetType = String(data?.target_type || '').trim().toLowerCase();
      const targetId = String(data?.target_id || '').trim();
      if (!['restaurant', 'product', 'reservation'].includes(targetType) || !targetId) {
        return json(res, 400, { error: 'Informe target_type (restaurant, product ou reservation) e target_id.' });
      }
      const resPoints = await awardActivityPoints(db, {
        userId: account.user_id,
        customerId: account.customer_id,
        restaurantId: data?.restaurant_id || (targetType === 'restaurant' ? targetId : null),
        reservationId: targetType === 'reservation' ? targetId : (data?.reservation_id || null),
        actionKey: 'share_link',
        targetKey: `share:${targetType}:${targetId}`,
        metadata: { target_type: targetType, target_id: targetId }
      });
      return json(res, 200, { ok: true, ...resPoints });
    }

    if (path === '/api/customer/pending-ratings' && method === 'GET') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const reservations = await db.prepare(`
        SELECT r.id, r.restaurant_id, r.reservation_date, r.reservation_time, r.status,
               rest.name AS restaurant_name, rest.slug AS restaurant_slug
        FROM reservations r
        JOIN restaurants rest ON rest.id = r.restaurant_id
        WHERE r.customer_id=? AND r.status IN ('checked_in','completed')
        ORDER BY r.reservation_date DESC, r.reservation_time DESC
        LIMIT 12
      `).all(account.customer_id);

      const items = [];
      for (const r of reservations) {
        const elig = await getVisitEligibleTargets(db, {
          restaurantId: r.restaurant_id,
          reservationId: r.id
        });
        items.push({
          reservation_id: r.id,
          restaurant_id: r.restaurant_id,
          restaurant_name: r.restaurant_name,
          restaurant_slug: r.restaurant_slug,
          reservation_date: r.reservation_date,
          reservation_time: r.reservation_time,
          status: r.status,
          ...elig
        });
      }
      return json(res, 200, { visits: items });
    }

    if (path === '/api/customer/ratings' && method === 'POST') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const data = await body(req);
      const reservationId = String(data?.reservation_id || '').trim();
      if (!reservationId) return json(res, 400, { error: 'Informe reservation_id.' });
      const resRow = await db.prepare('SELECT id, restaurant_id, customer_id FROM reservations WHERE id=?').get(reservationId);
      if (!resRow) return json(res, 404, { error: 'Reserva não encontrada.' });
      if (resRow.customer_id !== account.customer_id && !account.is_master) {
        return json(res, 403, { error: 'Você só pode avaliar suas próprias reservas.' });
      }
      const list = Array.isArray(data?.ratings)
        ? data.ratings
        : [{ target_type: data?.target_type, target_id: data?.target_id, score: data?.score, comment: data?.comment }];
      const visitKey = buildVisitKey({ reservationId });
      const results = [];
      let totalPointsAwarded = 0;
      let totalBonusAwarded = 0;
      for (const item of list) {
        try {
          const out = await submitVisitRating(db, {
            restaurantId: resRow.restaurant_id,
            targetType: item?.target_type,
            targetId: item?.target_id,
            score: item?.score,
            comment: item?.comment,
            reservationId,
            visitKey,
            userId: account.user_id,
            customerId: account.customer_id
          });
          results.push(out);
          totalPointsAwarded += Number(out.points_awarded || 0);
          totalBonusAwarded += Number(out.bonus_points_awarded || 0);
        } catch (err) {
          return json(res, err.status || 400, { error: err.message, code: err.code || 'RATING_ERROR' });
        }
      }
      const activity_summary = await getCustomerActivitySummary(db, account.user_id, { customerId: account.customer_id }).catch(() => null);
      return json(res, 201, {
        ok: true,
        results,
        points_awarded: totalPointsAwarded,
        bonus_points_awarded: totalBonusAwarded,
        total_points_awarded: totalPointsAwarded + totalBonusAwarded,
        activity_summary
      });
    }

    if (path === '/api/customer/me' && method === 'PATCH') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const data = await body(req);

      const firstName = data?.first_name !== undefined ? String(data.first_name || '').trim() : account.first_name;
      const lastName = data?.last_name !== undefined ? String(data.last_name || '').trim() : account.last_name;
      if (!firstName || !lastName) return json(res, 400, { error: 'Nome e sobrenome não podem ficar vazios.' });

      let phoneE164 = account.profiles.customer?.phone_e164 || account.phone || null;
      if (data?.phone !== undefined) {
        const rawPhone = String(data.phone || '').trim();
        if (!rawPhone) {
          phoneE164 = null;
        } else {
          phoneE164 = normalizePhone(rawPhone);
          if (!phoneE164) return json(res, 400, { error: 'Telefone inválido. Inclua DDD e código do país (ex.: +55 11 99999-9999).' });
        }
      }

      const waOpt = data?.whatsapp_opt_in !== undefined ? (data.whatsapp_opt_in ? 1 : 0) : (account.profiles.customer?.whatsapp_opt_in ? 1 : 0);
      const mktOpt = data?.marketing_opt_in !== undefined ? (data.marketing_opt_in ? 1 : 0) : (account.profiles.customer?.marketing_opt_in ? 1 : 0);

      await db.prepare('UPDATE users SET first_name=?, last_name=?, name=?, phone=?, updated_at=CURRENT_TIMESTAMP WHERE id=?')
        .run(firstName, lastName, `${firstName} ${lastName}`, phoneE164, account.user_id);
      await db.prepare(`
        UPDATE customer_profiles SET phone_e164=?, whatsapp_opt_in=?, marketing_opt_in=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=?
      `).run(phoneE164, waOpt, mktOpt, account.customer_id);

      const updated = await loadAccountById(db, account.user_id, { session_id: account.session_id });
      return json(res, 200, { ok: true, account: updated });
    }

    // ---------------------------------------------------------------- Preferências
    if (path === '/api/customer/preferences' && method === 'GET') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const rows = await db.prepare('SELECT pref_type, pref_value, source, weight FROM customer_preferences WHERE customer_id=? ORDER BY pref_type, pref_value').all(account.customer_id);
      return json(res, 200, { preferences: rows });
    }

    if (path === '/api/customer/preferences' && method === 'PUT') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const data = await body(req);
      const items = Array.isArray(data?.preferences) ? data.preferences : [];
      const validTypes = new Set(['cuisine', 'dietary', 'price_range', 'channel']);

      await db.transaction(async () => {
        await db.prepare("DELETE FROM customer_preferences WHERE customer_id=? AND source='explicit'").run(account.customer_id);
        for (const it of items) {
          const pt = String(it?.pref_type || '').trim();
          const pv = String(it?.pref_value || '').trim().slice(0, 80);
          if (!validTypes.has(pt) || !pv) continue;
          await db.prepare(`
            INSERT INTO customer_preferences (customer_id, pref_type, pref_value, source, weight, updated_at)
            VALUES (?, ?, ?, 'explicit', 1, CURRENT_TIMESTAMP)
            ON CONFLICT(customer_id, pref_type, pref_value) DO UPDATE SET source='explicit', updated_at=CURRENT_TIMESTAMP
          `).run(account.customer_id, pt, pv);
        }
      });

      const rows = await db.prepare('SELECT pref_type, pref_value, source, weight FROM customer_preferences WHERE customer_id=? ORDER BY pref_type, pref_value').all(account.customer_id);
      return json(res, 200, { ok: true, preferences: rows });
    }

    // ---------------------------------------------------------------- Localidades (Home + Modo Viagem)
    if (path === '/api/customer/locations' && method === 'GET') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const locations = await db.prepare('SELECT * FROM customer_locations WHERE customer_id=? AND active=1 ORDER BY kind, created_at DESC').all(account.customer_id);
      const travelSuggestions = await loadTravelSuggestions(db, account.customer_id);
      return json(res, 200, {
        travel_mode_enabled: Boolean(account.profiles.customer?.travel_mode_enabled),
        locations,
        travel_suggestions: travelSuggestions
      });
    }

    if (path === '/api/customer/locations' && method === 'POST') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const data = await body(req);
      const kind = String(data?.kind || '').trim();
      if (!['home', 'travel'].includes(kind)) {
        return json(res, 400, { error: 'Tipo de localidade inválido. Use home ou travel.' });
      }
      const city = String(data?.city || '').trim().slice(0, 120);
      if (!city) return json(res, 400, { error: 'Informe a cidade.' });

      let countryCode = String(data?.country_code || '').trim().toUpperCase().slice(0, 2) || null;
      let adminArea = String(data?.administrative_area || '').trim().slice(0, 80) || null;
      const label = String(data?.label || '').trim().slice(0, 120) || (kind === 'home' ? 'Casa / Home' : city);
      const startsOn = data?.starts_on ? String(data.starts_on).slice(0, 10) : null;
      const endsOn = data?.ends_on ? String(data.ends_on).slice(0, 10) : null;

      const parsedLat = parseNumericCoordinate(data?.lat);
      const parsedLng = parseNumericCoordinate(data?.lng);
      let lat = parsedLat !== null && parsedLng !== null && isValidCoordinatePair(parsedLat, parsedLng)
        ? roundCoordinate(parsedLat, 6)
        : null;
      let lng = lat !== null ? roundCoordinate(parsedLng, 6) : null;

      if (lat === null || lng === null) {
        try {
          const provider = new GeoapifyProvider({ apiKey: process.env.GEOAPIFY_SERVER_API_KEY || '' });
          const geo = await forwardGeocodeWithCache(db, provider, {
            text: [city, adminArea, countryCode].filter(Boolean).join(', '),
            city,
            countryCode: countryCode || '',
            clientKey: getClientIp(req)
          });
          if (geo?.httpStatus === 200 && geo.payload?.status === 'resolved') {
            const gLat = parseNumericCoordinate(geo.payload.lat);
            const gLng = parseNumericCoordinate(geo.payload.lng);
            if (gLat !== null && gLng !== null && isValidCoordinatePair(gLat, gLng)) {
              lat = roundCoordinate(gLat, 6);
              lng = roundCoordinate(gLng, 6);
              if (!countryCode && geo.payload.address?.country_code) {
                countryCode = String(geo.payload.address.country_code).trim().toUpperCase().slice(0, 2) || null;
              }
              if (!adminArea && geo.payload.address?.administrative_area) {
                adminArea = String(geo.payload.address.administrative_area).trim().slice(0, 80) || null;
              }
            }
          }
        } catch {
          // Mantém lat/lng null se geocodificação falhar ou estiver indisponível
        }
      }

      const locId = randomUUID();
      if (kind === 'home') {
        await db.prepare("DELETE FROM customer_locations WHERE customer_id=? AND kind='home'").run(account.customer_id);
      }

      await db.prepare(`
        INSERT INTO customer_locations (
          id, customer_id, kind, label, city, administrative_area, country_code, lat, lng, starts_on, ends_on, active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(locId, account.customer_id, kind, label, city, adminArea, countryCode, lat, lng, startsOn, endsOn);

      if (kind === 'travel') {
        const destText = countryCode ? `${city}, ${countryCode}` : city;
        await db.prepare('UPDATE customer_profiles SET travel_mode_enabled=1, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(account.customer_id);
        try {
          await notifyCustomer(db, account.customer_id, {
            category: 'travel_mode',
            title: `Modo Viagem ativo para ${destText}`,
            body: 'Vamos avisar sobre restaurantes recomendados, promoções e compras coletivas neste destino.',
            linkUrl: '/conta.html#viagem',
            channels: ['in_app', 'email', 'push'],
            emailTemplate: 'travel_destination_added',
            emailParams: { destination: destText }
          });
        } catch {}
      }

      const created = await db.prepare('SELECT * FROM customer_locations WHERE id=?').get(locId);
      const travelSuggestions = await loadTravelSuggestions(db, account.customer_id);
      return json(res, 201, { ok: true, location: created, travel_suggestions: travelSuggestions });
    }

    const locMatch = path.match(/^\/api\/customer\/locations\/([\w-]+)$/);
    if (locMatch && method === 'PATCH') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const existing = await db.prepare('SELECT * FROM customer_locations WHERE id=? AND customer_id=?').get(locMatch[1], account.customer_id);
      if (!existing) return json(res, 404, { error: 'Localidade não encontrada.' });

      const data = await body(req);
      const nextCity = data?.city !== undefined ? String(data.city || '').trim().slice(0, 120) : existing.city;
      if (!nextCity) return json(res, 400, { error: 'Informe a cidade.' });

      const nextCountry = data?.country_code !== undefined
        ? (String(data.country_code || '').trim().toUpperCase().slice(0, 2) || null)
        : existing.country_code;
      const nextAdmin = data?.administrative_area !== undefined
        ? (String(data.administrative_area || '').trim().slice(0, 80) || null)
        : existing.administrative_area;

      let nextLat = existing.lat;
      let nextLng = existing.lng;
      if (data?.lat !== undefined || data?.lng !== undefined) {
        if (data?.lat === null && data?.lng === null) {
          nextLat = null;
          nextLng = null;
        } else {
          const parsedLat = parseNumericCoordinate(data?.lat);
          const parsedLng = parseNumericCoordinate(data?.lng);
          if (parsedLat === null || parsedLng === null || !isValidCoordinatePair(parsedLat, parsedLng)) {
            return json(res, 400, { error: 'Coordenadas geográficas inválidas.' });
          }
          nextLat = roundCoordinate(parsedLat, 6);
          nextLng = roundCoordinate(parsedLng, 6);
        }
      }

      await db.prepare(`
        UPDATE customer_locations
        SET city=?, country_code=?, administrative_area=?, lat=?, lng=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND customer_id=?
      `).run(nextCity, nextCountry, nextAdmin, nextLat, nextLng, locMatch[1], account.customer_id);

      const updated = await db.prepare('SELECT * FROM customer_locations WHERE id=?').get(locMatch[1]);
      return json(res, 200, { ok: true, location: updated });
    }

    if (locMatch && method === 'DELETE') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const resDel = await db.prepare('DELETE FROM customer_locations WHERE id=? AND customer_id=?').run(locMatch[1], account.customer_id);
      if (!resDel.changes) return json(res, 404, { error: 'Localidade não encontrada.' });
      return json(res, 200, { ok: true });
    }

    if (path === '/api/customer/travel-mode' && method === 'PATCH') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const data = await body(req);
      const enabled = data?.enabled ? 1 : 0;
      await db.prepare('UPDATE customer_profiles SET travel_mode_enabled=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(enabled, account.customer_id);
      const travelSuggestions = enabled ? await loadTravelSuggestions(db, account.customer_id) : [];
      return json(res, 200, { ok: true, travel_mode_enabled: Boolean(enabled), travel_suggestions: travelSuggestions });
    }

    // ---------------------------------------------------------------- Favoritos
    if (path === '/api/customer/favorites' && method === 'GET') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const rows = await db.prepare(`
        SELECT r.id, r.slug, r.name, r.city, r.neighborhood, r.country_code, r.price_range, f.created_at AS favorited_at
        FROM customer_favorites f
        JOIN restaurants r ON r.id = f.restaurant_id
        WHERE f.customer_id=?
        ORDER BY f.created_at DESC
      `).all(account.customer_id);
      return json(res, 200, { favorites: rows });
    }

    if (path === '/api/customer/favorites' && method === 'POST') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const data = await body(req);
      const restId = String(data?.restaurant_id || '').trim();
      const rest = restId ? await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restId) : null;
      if (!rest) return json(res, 404, { error: 'Restaurante não encontrado.' });

      await db.prepare('INSERT OR IGNORE INTO customer_favorites (customer_id, restaurant_id) VALUES (?, ?)').run(account.customer_id, restId);
      const cnt = (await db.prepare('SELECT COUNT(*) AS c FROM customer_favorites WHERE customer_id=?').get(account.customer_id))?.c || 0;
      await db.prepare('UPDATE customer_metrics SET favorites_count=?, updated_at=CURRENT_TIMESTAMP WHERE customer_id=?').run(cnt, account.customer_id);
      await awardActivityPoints(db, {
        userId: account.user_id,
        customerId: account.customer_id,
        restaurantId: restId,
        actionKey: 'favorite_restaurant',
        targetKey: `rest:${restId}`
      }).catch(() => {});
      return json(res, 201, { ok: true, favorites_count: cnt });
    }

    const favDeleteMatch = path.match(/^\/api\/customer\/favorites\/([\w-]+)$/);
    if (favDeleteMatch && method === 'DELETE') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      await db.prepare('DELETE FROM customer_favorites WHERE customer_id=? AND restaurant_id=?').run(account.customer_id, favDeleteMatch[1]);
      const cnt = (await db.prepare('SELECT COUNT(*) AS c FROM customer_favorites WHERE customer_id=?').get(account.customer_id))?.c || 0;
      await db.prepare('UPDATE customer_metrics SET favorites_count=?, updated_at=CURRENT_TIMESTAMP WHERE customer_id=?').run(cnt, account.customer_id);
      return json(res, 200, { ok: true, favorites_count: cnt });
    }

    // ---------------------------------------------------------------- Reservas do cliente
    if (path === '/api/customer/reservations' && method === 'GET') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      await processNoShowReservations(db, { notifyCustomer, recordOperationalEvent }).catch(() => {});
      const rows = await db.prepare(`
        SELECT r.id, r.restaurant_id, r.reservation_date, r.reservation_time, r.status,
               r.adults_count, r.children_count, r.babies_count, r.deposit_status, r.deposit_amount,
               r.dedicated_waiter_requested, r.dedicated_waiter_price, r.created_at,
               rest.name AS restaurant_name, rest.slug AS restaurant_slug, rest.city AS restaurant_city,
               rest.currency_code AS restaurant_currency_code
        FROM reservations r
        JOIN restaurants rest ON rest.id = r.restaurant_id
        WHERE r.customer_id=?
        ORDER BY r.reservation_date DESC, r.reservation_time DESC
        LIMIT 50
      `).all(account.customer_id);
      let inquiries = [];
      try {
        inquiries = await db.prepare(`
          SELECT i.id, i.protocol_code, i.request_type, i.reservation_date, i.reservation_time,
                 i.party_size, i.adults_count, i.children_count, i.babies_count,
                 i.company_or_occasion, i.preferred_contact,
                 i.desired_area_name, i.desired_table_codes, i.desired_map_x, i.desired_map_y,
                 i.notes, i.status, i.suggested_time, i.response_message, i.responded_at, i.created_at,
                 rest.name AS restaurant_name, rest.slug AS restaurant_slug
          FROM establishment_inquiries i
          JOIN restaurants rest ON rest.id = i.restaurant_id
          WHERE i.customer_id=?
          ORDER BY i.created_at DESC
          LIMIT 50
        `).all(account.customer_id);
      } catch {}
      return json(res, 200, { reservations: rows, inquiries });
    }

    // ---------------------------------------------------------------- Notificações & E-mails
    if (path === '/api/customer/notifications' && method === 'GET') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const rows = await db.prepare(`
        SELECT * FROM customer_notifications WHERE customer_id=? ORDER BY created_at DESC LIMIT 60
      `).all(account.customer_id);
      return json(res, 200, { notifications: rows });
    }

    const notifReadMatch = path.match(/^\/api\/customer\/notifications\/([\w-]+)\/read$/);
    if (notifReadMatch && method === 'POST') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      await db.prepare("UPDATE customer_notifications SET status='read', read_at=COALESCE(read_at, CURRENT_TIMESTAMP) WHERE id=? AND customer_id=?")
        .run(notifReadMatch[1], account.customer_id);
      return json(res, 200, { ok: true });
    }

    if (path === '/api/customer/notifications/read-all' && method === 'POST') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      await db.prepare("UPDATE customer_notifications SET status='read', read_at=COALESCE(read_at, CURRENT_TIMESTAMP) WHERE customer_id=? AND read_at IS NULL")
        .run(account.customer_id);
      return json(res, 200, { ok: true });
    }

    if (path === '/api/customer/email-logs' && method === 'GET') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      const rows = await db.prepare(`
        SELECT id, to_email, template_key, subject, provider, status, error, created_at
        FROM customer_email_logs
        WHERE user_id=? OR (customer_id IS NOT NULL AND customer_id=?)
        ORDER BY created_at DESC LIMIT 50
      `).all(account.user_id, account.customer_id || '');
      return json(res, 200, { email_logs: rows });
    }

    // ---------------------------------------------------------------- Web Push PWA
    if (path === '/api/customer/push/public-key' && method === 'GET') {
      return json(res, 200, { configured: isPushConfigured(), public_key: getVapidPublicKey() || null });
    }

    if (path === '/api/customer/push/subscribe' && method === 'POST') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const data = await body(req);
      const endpoint = String(data?.endpoint || '').trim();
      const p256dh = String(data?.keys?.p256dh || '').trim();
      const auth = String(data?.keys?.auth || '').trim();
      if (!endpoint || !p256dh || !auth) {
        return json(res, 400, { error: 'Assinatura push inválida (endpoint e keys obrigatórios).' });
      }
      await db.prepare(`
        INSERT INTO customer_push_subscriptions (id, customer_id, endpoint, p256dh, auth, user_agent)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET customer_id=excluded.customer_id, p256dh=excluded.p256dh, auth=excluded.auth
      `).run(randomUUID(), account.customer_id, endpoint, p256dh, auth, String(req.headers?.['user-agent'] || '').slice(0, 200));
      return json(res, 201, { ok: true });
    }

    if (path === '/api/customer/push/unsubscribe' && method === 'POST') {
      const account = await requireAuth(db, req, res, json, { requireCustomerProfile: true });
      if (!account) return true;
      const data = await body(req);
      const endpoint = String(data?.endpoint || '').trim();
      if (endpoint) {
        await db.prepare('DELETE FROM customer_push_subscriptions WHERE customer_id=? AND endpoint=?').run(account.customer_id, endpoint);
      }
      return json(res, 200, { ok: true });
    }

    // ---------------------------------------------------------------- Portais de Parceiros (Fornecedor & Entregador)
    if (path === '/api/partner-accounts/supplier/register' && method === 'POST') {
      const data = await body(req);
      const existingAuth = await getAuthenticatedAccount(db, req);
      if (existingAuth) {
        const supplierId = await attachRoleProfile(db, existingAuth.user_id, 'supplier', data);
        const updated = await loadAccountById(db, existingAuth.user_id, { session_id: existingAuth.session_id });
        return json(res, 200, { ok: true, supplier_id: supplierId, account: updated });
      }
      const { userId, roleId, firstName, email } = await registerAccount(db, data, 'supplier');
      const { token } = await createAccountSession(db, userId, req);
      try {
        await sendAccountEmail(db, {
          userId,
          toEmail: email,
          templateKey: 'partner_welcome',
          templateParams: { firstName, roleLabel: 'Fornecedor', panelPath: '/fornecedor-portal.html' }
        });
      } catch {}
      const account = await loadAccountById(db, userId);
      return sendWithCookie(res, 201, { ok: true, supplier_id: roleId, account, token }, buildAccountCookie(token));
    }

    if (path === '/api/partner-accounts/supplier/me' && method === 'GET') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      const profile = await db.prepare('SELECT * FROM supplier_profiles WHERE user_id=?').get(account.user_id);
      return json(res, 200, { account, supplier: profile || null });
    }

    if (path === '/api/partner-accounts/supplier/me' && method === 'PATCH') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      if (!account.supplier_id) return json(res, 404, { error: 'Perfil de fornecedor ainda não criado.' });
      const data = await body(req);
      const companyName = String(data?.company_name || '').trim().slice(0, 160);
      if (!companyName) return json(res, 400, { error: 'Nome da empresa é obrigatório.' });
      await db.prepare(`
        UPDATE supplier_profiles
        SET company_name=?, tax_id=?, phone_e164=?, city=?, country_code=?, categories=?, description=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=?
      `).run(
        companyName,
        String(data?.tax_id || '').trim().slice(0, 40) || null,
        normalizePhone(data?.phone),
        String(data?.city || '').trim().slice(0, 120) || null,
        String(data?.country_code || '').trim().toUpperCase().slice(0, 2) || null,
        Array.isArray(data?.categories) ? JSON.stringify(data.categories.slice(0, 20).map(String)) : null,
        String(data?.description || '').trim().slice(0, 1000) || null,
        account.supplier_id
      );
      const supplier = await db.prepare('SELECT * FROM supplier_profiles WHERE id=?').get(account.supplier_id);
      return json(res, 200, { ok: true, supplier });
    }

    if (path === '/api/partner-accounts/courier/register' && method === 'POST') {
      const data = await body(req);
      const existingAuth = await getAuthenticatedAccount(db, req);
      if (existingAuth) {
        const courierId = await attachRoleProfile(db, existingAuth.user_id, 'courier', data);
        const updated = await loadAccountById(db, existingAuth.user_id, { session_id: existingAuth.session_id });
        return json(res, 200, { ok: true, courier_id: courierId, account: updated });
      }
      const { userId, roleId, firstName, email } = await registerAccount(db, data, 'courier');
      const { token } = await createAccountSession(db, userId, req);
      try {
        await sendAccountEmail(db, {
          userId,
          toEmail: email,
          templateKey: 'partner_welcome',
          templateParams: { firstName, roleLabel: 'Entregador', panelPath: '/entregador.html' }
        });
      } catch {}
      const account = await loadAccountById(db, userId);
      return sendWithCookie(res, 201, { ok: true, courier_id: roleId, account, token }, buildAccountCookie(token));
    }

    if (path === '/api/partner-accounts/courier/me' && method === 'GET') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      const profile = await db.prepare('SELECT * FROM courier_profiles WHERE user_id=?').get(account.user_id);
      return json(res, 200, { account, courier: profile || null });
    }

    if (path === '/api/partner-accounts/courier/me' && method === 'PATCH') {
      const account = await requireAuth(db, req, res, json);
      if (!account) return true;
      if (!account.courier_id) return json(res, 404, { error: 'Perfil de entregador ainda não criado.' });
      const data = await body(req);
      const vehicle = String(data?.vehicle_type || '').trim() || null;
      if (vehicle && !['bike', 'motorcycle', 'car', 'on_foot', 'other'].includes(vehicle)) {
        return json(res, 400, { error: 'Tipo de veículo inválido.' });
      }
      await db.prepare(`
        UPDATE courier_profiles
        SET phone_e164=?, vehicle_type=?, city=?, country_code=?, availability=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=?
      `).run(
        normalizePhone(data?.phone),
        vehicle,
        String(data?.city || '').trim().slice(0, 120) || null,
        String(data?.country_code || '').trim().toUpperCase().slice(0, 2) || null,
        String(data?.availability || '').trim().slice(0, 200) || null,
        account.courier_id
      );
      const courier = await db.prepare('SELECT * FROM courier_profiles WHERE id=?').get(account.courier_id);
      return json(res, 200, { ok: true, courier });
    }

    return false;
  } catch (err) {
    handleError(res, json, err);
    return true;
  }
}
