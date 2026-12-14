/**
 * Autenticação de contas pessoais (Clientes, Fornecedores, Entregadores).
 *
 * - Identidade central em `users` (user_id). Senha com scrypt (mesmo formato do BI).
 * - Sessões em `auth_sessions` com scope='account' — totalmente isoladas das sessões do BI (scope='bi').
 * - Cookie HttpOnly `account_session` (web/PWA) ou `Authorization: Bearer <token>` (futuro app nativo).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hashPassword } from '../analytics/schema.js';
import { verifyPassword } from '../analytics/auth.js';

export const ACCOUNT_COOKIE = 'account_session';
export const ACCOUNT_SESSION_DAYS = 30;
export const PASSWORD_MIN_LENGTH = 8;
export const DEFAULT_MASTER_EMAILS = ['joao.109861@gmail.com'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isMasterEmail(email) {
  const clean = normalizeEmail(email);
  if (!clean) return false;
  const extra = String(process.env.MASTER_EMAILS || '')
    .split(',')
    .map(e => normalizeEmail(e))
    .filter(Boolean);
  return DEFAULT_MASTER_EMAILS.includes(clean) || extra.includes(clean);
}

export async function ensureMasterRoleIfEligible(db, userId, email) {
  if (!userId || !isMasterEmail(email)) return false;
  await db.prepare("UPDATE users SET role_global='platform_admin', active=1, updated_at=CURRENT_TIMESTAMP WHERE id=? AND role_global <> 'platform_admin'")
    .run(userId);
  return true;
}

export function computeAccessProfile({ roleGlobal, customerId, supplierId, courierId, restaurantRoles = [] }) {
  const isMaster = roleGlobal === 'platform_admin';
  const managerRoles = (restaurantRoles || []).filter(r => ['owner', 'manager', 'financial', 'platform_admin'].includes(r.role));
  const staffRoles = (restaurantRoles || []).filter(r => ['owner', 'manager', 'financial', 'waiter', 'platform_admin'].includes(r.role));
  const isRestaurantManager = isMaster || managerRoles.length > 0;
  const isRestaurantStaff = isMaster || staffRoles.length > 0;
  const isPartner = Boolean(supplierId || courierId);

  let accessLevel = 'customer';
  if (isMaster) accessLevel = 'master';
  else if (managerRoles.length > 0) accessLevel = 'manager';
  else if (staffRoles.length > 0) accessLevel = 'staff';
  else if (isPartner) accessLevel = 'partner';
  else if (customerId) accessLevel = 'customer';

  return {
    role_global: roleGlobal || 'user',
    access_level: accessLevel,
    is_master: isMaster,
    is_restaurant_manager: isRestaurantManager,
    is_restaurant_staff: isRestaurantStaff,
    is_partner: isPartner
  };
}

export class AccountError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function sha256(val) {
  return createHash('sha256').update(String(val)).digest('hex');
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function normalizePhone(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return null;
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

function cleanName(v, field) {
  const s = String(v || '').trim().replace(/\s+/g, ' ');
  if (!s) throw new AccountError(400, 'VALIDATION', `${field} é obrigatório.`);
  if (s.length > 80) throw new AccountError(400, 'VALIDATION', `${field} deve ter no máximo 80 caracteres.`);
  return s;
}

export function validatePassword(password) {
  const p = String(password || '');
  if (p.length < PASSWORD_MIN_LENGTH) {
    throw new AccountError(400, 'WEAK_PASSWORD', `A senha deve ter no mínimo ${PASSWORD_MIN_LENGTH} caracteres.`);
  }
  if (p.length > 200) throw new AccountError(400, 'WEAK_PASSWORD', 'Senha muito longa.');
  return p;
}

function parseCookies(req) {
  const header = req.headers?.cookie || req.headers?.Cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k) out[k] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export function getClientIp(req) {
  return String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim().slice(0, 64);
}

// ---------------------------------------------------------------- Rate limit
export async function checkAccountRateLimit(db, key, { windowMs = 10 * 60 * 1000, max = 10 } = {}) {
  const now = Date.now();
  const k = String(key).slice(0, 160);
  const row = await db.prepare('SELECT window_start, request_count FROM customer_rate_limits WHERE client_key=?').get(k);
  if (!row || now - Number(row.window_start) >= windowMs) {
    await db.prepare(`INSERT INTO customer_rate_limits (client_key, window_start, request_count) VALUES (?, ?, 1)
      ON CONFLICT(client_key) DO UPDATE SET window_start=excluded.window_start, request_count=1`).run(k, now);
    return true;
  }
  if (Number(row.request_count) + 1 > max) return false;
  await db.prepare('UPDATE customer_rate_limits SET request_count=request_count+1 WHERE client_key=?').run(k);
  return true;
}

export async function resetAccountRateLimit(db, key) {
  await db.prepare('DELETE FROM customer_rate_limits WHERE client_key=?').run(String(key).slice(0, 160));
}

// ---------------------------------------------------------------- Sessões
export async function createAccountSession(db, userId, req) {
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + ACCOUNT_SESSION_DAYS * 86400 * 1000).toISOString();
  await db.prepare(`
    INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, ip_address, user_agent, scope)
    VALUES (?, ?, ?, ?, ?, ?, 'account')
  `).run(randomUUID(), userId, sha256(token), expiresAt, getClientIp(req), String(req.headers?.['user-agent'] || '').slice(0, 200));
  return { token, expiresAt };
}

export function extractAccountToken(req) {
  const auth = req.headers?.authorization || req.headers?.Authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return parseCookies(req)[ACCOUNT_COOKIE] || null;
}

export function buildAccountCookie(token, maxAgeSeconds = ACCOUNT_SESSION_DAYS * 86400) {
  const secure = process.env.VERCEL ? '; Secure' : '';
  return `${ACCOUNT_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

export function clearAccountCookie() {
  return `${ACCOUNT_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export async function revokeAccountSession(db, req) {
  const token = extractAccountToken(req);
  if (!token) return;
  await db.prepare("DELETE FROM auth_sessions WHERE token_hash=? AND scope='account'").run(sha256(token));
}

/**
 * Retorna a conta autenticada com todos os IDs de papel, ou null.
 */
export async function getAuthenticatedAccount(db, req) {
  const token = extractAccountToken(req);
  if (!token) return null;
  const row = await db.prepare(`
    SELECT s.id AS session_id, s.expires_at, u.id AS user_id, u.name, u.first_name, u.last_name, u.email, u.phone, u.active
    FROM auth_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash=? AND s.scope='account' AND u.active=1
  `).get(sha256(token));
  if (!row) return null;
  if (Date.parse(row.expires_at) < Date.now()) {
    await db.prepare('DELETE FROM auth_sessions WHERE id=?').run(row.session_id);
    return null;
  }
  return loadAccountById(db, row.user_id, { session_id: row.session_id });
}

export async function loadAccountById(db, userId, extra = {}) {
  const u = await db.prepare('SELECT id, name, first_name, last_name, email, phone, role_global, email_verified_at, created_at FROM users WHERE id=?').get(userId);
  if (!u) return null;
  let roleGlobal = u.role_global || 'user';
  if (isMasterEmail(u.email) && roleGlobal !== 'platform_admin') {
    await ensureMasterRoleIfEligible(db, u.id, u.email);
    roleGlobal = 'platform_admin';
  }
  const [customer, supplier, courier, restaurantRoles] = await Promise.all([
    db.prepare('SELECT id, phone_e164, whatsapp_opt_in, marketing_opt_in, travel_mode_enabled, lgpd_accepted_at FROM customer_profiles WHERE user_id=?').get(userId),
    db.prepare('SELECT id, company_name, status FROM supplier_profiles WHERE user_id=?').get(userId),
    db.prepare('SELECT id, vehicle_type, status FROM courier_profiles WHERE user_id=?').get(userId),
    db.prepare(`SELECT r.restaurant_id, r.role, rest.name AS restaurant_name
      FROM restaurant_user_roles r JOIN restaurants rest ON rest.id=r.restaurant_id
      WHERE r.user_id=? AND r.active=1`).all(userId)
  ]);
  const access = computeAccessProfile({
    roleGlobal,
    customerId: customer?.id || null,
    supplierId: supplier?.id || null,
    courierId: courier?.id || null,
    restaurantRoles
  });
  let pendingApplicationsCount = 0;
  if (access.is_master) {
    try {
      const row = await db.prepare("SELECT COUNT(*) AS c FROM restaurant_applications WHERE status='pending'").get();
      pendingApplicationsCount = Number(row?.c || 0);
    } catch {
      pendingApplicationsCount = 0;
    }
  }
  const first = u.first_name || String(u.name || '').split(' ')[0] || '';
  const last = u.last_name || String(u.name || '').split(' ').slice(1).join(' ');
  return {
    user_id: u.id,
    first_name: first,
    last_name: last,
    name: u.name,
    email: u.email,
    phone: u.phone || customer?.phone_e164 || null,
    email_verified: Boolean(u.email_verified_at),
    created_at: u.created_at,
    customer_id: customer?.id || null,
    supplier_id: supplier?.id || null,
    courier_id: courier?.id || null,
    restaurant_ids: restaurantRoles.map(r => r.restaurant_id),
    ...access,
    pending_applications_count: pendingApplicationsCount,
    profiles: {
      customer: customer ? {
        customer_id: customer.id,
        phone_e164: customer.phone_e164,
        whatsapp_opt_in: Boolean(customer.whatsapp_opt_in),
        marketing_opt_in: Boolean(customer.marketing_opt_in),
        travel_mode_enabled: Boolean(customer.travel_mode_enabled)
      } : null,
      supplier: supplier ? { supplier_id: supplier.id, company_name: supplier.company_name, status: supplier.status } : null,
      courier: courier ? { courier_id: courier.id, vehicle_type: courier.vehicle_type, status: courier.status } : null,
      restaurants: restaurantRoles
    },
    ...extra
  };
}

// ---------------------------------------------------------------- Perfis
export async function createCustomerProfile(db, userId, { marketingOptIn = false } = {}) {
  const existing = await db.prepare('SELECT id FROM customer_profiles WHERE user_id=?').get(userId);
  if (existing) return existing.id;
  const customerId = randomUUID();
  await db.prepare(`INSERT INTO customer_profiles (id, user_id, lgpd_accepted_at, marketing_opt_in) VALUES (?, ?, CURRENT_TIMESTAMP, ?)`)
    .run(customerId, userId, marketingOptIn ? 1 : 0);
  await db.prepare('INSERT OR IGNORE INTO customer_metrics (customer_id) VALUES (?)').run(customerId);
  return customerId;
}

/**
 * Vincula ao customer_id as reservas anteriores feitas com o mesmo e-mail (sem customer_id).
 */
export async function linkPastReservations(db, customerId, email) {
  const res = await db.prepare('UPDATE reservations SET customer_id=? WHERE customer_id IS NULL AND lower(customer_email)=?')
    .run(customerId, normalizeEmail(email));
  await refreshReservationMetrics(db, customerId);
  return res.changes || 0;
}

export async function refreshReservationMetrics(db, customerId) {
  const agg = await db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN status IN ('checked_in','completed') THEN 1 ELSE 0 END) AS checkins,
           SUM(CASE WHEN status='no_show' THEN 1 ELSE 0 END) AS no_shows,
           COUNT(DISTINCT CASE WHEN status IN ('checked_in','completed') THEN restaurant_id END) AS visited,
           MAX(created_at) AS last_at
    FROM reservations WHERE customer_id=?
  `).get(customerId);
  await db.prepare('INSERT OR IGNORE INTO customer_metrics (customer_id) VALUES (?)').run(customerId);
  await db.prepare(`UPDATE customer_metrics SET reservations_count=?, checkins_count=?, no_show_count=?, restaurants_visited=?,
    last_reservation_at=?, updated_at=CURRENT_TIMESTAMP WHERE customer_id=?`)
    .run(Number(agg?.total || 0), Number(agg?.checkins || 0), Number(agg?.no_shows || 0), Number(agg?.visited || 0), agg?.last_at || null, customerId);
}

/**
 * Cria uma conta (users) + o perfil do papel solicitado.
 * @param {'customer'|'supplier'|'courier'} role
 */
export async function registerAccount(db, data, role = 'customer') {
  const firstName = cleanName(data?.first_name, 'Nome');
  const lastName = cleanName(data?.last_name, 'Sobrenome');
  const email = normalizeEmail(data?.email);
  if (!EMAIL_RE.test(email) || email.length > 160) throw new AccountError(400, 'VALIDATION', 'Informe um e-mail válido.');
  const password = validatePassword(data?.password);
  if (data?.lgpd_accepted !== true) {
    throw new AccountError(400, 'LGPD_REQUIRED', 'É necessário aceitar os Termos de Uso e a Política de Privacidade (LGPD).');
  }

  const exists = await db.prepare('SELECT id FROM users WHERE email=?').get(email);
  if (exists) {
    throw new AccountError(409, 'EMAIL_EXISTS', 'Este e-mail já possui conta. Entre com sua senha para continuar.');
  }

  const userId = randomUUID();
  const roleGlobal = isMasterEmail(email) ? 'platform_admin' : 'user';
  let roleId = null;
  await db.transaction(async () => {
    await db.prepare(`INSERT INTO users (id, name, first_name, last_name, email, password_hash, role_global, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)`).run(userId, `${firstName} ${lastName}`, firstName, lastName, email, hashPassword(password), roleGlobal);
    roleId = await attachRoleProfile(db, userId, role, data);
  });

  let linkedReservations = 0;
  if (role === 'customer') linkedReservations = await linkPastReservations(db, roleId, email);
  return { userId, roleId, firstName, lastName, email, linkedReservations };
}

/**
 * Anexa o perfil de um papel a um usuário existente (ex.: dono de restaurante que também é cliente).
 */
export async function attachRoleProfile(db, userId, role, data = {}) {
  if (role === 'customer') {
    return createCustomerProfile(db, userId, { marketingOptIn: Boolean(data?.marketing_opt_in) });
  }
  if (role === 'supplier') {
    const existing = await db.prepare('SELECT id FROM supplier_profiles WHERE user_id=?').get(userId);
    if (existing) return existing.id;
    const companyName = String(data?.company_name || '').trim();
    if (!companyName) throw new AccountError(400, 'VALIDATION', 'Razão social / nome da empresa é obrigatório.');
    const id = randomUUID();
    await db.prepare(`INSERT INTO supplier_profiles (id, user_id, company_name, tax_id, phone_e164, city, country_code, categories, description, lgpd_accepted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`).run(
      id, userId, companyName.slice(0, 160), String(data?.tax_id || '').trim().slice(0, 40) || null,
      normalizePhone(data?.phone), String(data?.city || '').trim().slice(0, 120) || null,
      String(data?.country_code || '').trim().toUpperCase().slice(0, 2) || null,
      Array.isArray(data?.categories) ? JSON.stringify(data.categories.slice(0, 20).map(String)) : null,
      String(data?.description || '').trim().slice(0, 1000) || null
    );
    return id;
  }
  if (role === 'courier') {
    const existing = await db.prepare('SELECT id FROM courier_profiles WHERE user_id=?').get(userId);
    if (existing) return existing.id;
    const vehicle = String(data?.vehicle_type || '').trim() || null;
    if (vehicle && !['bike', 'motorcycle', 'car', 'on_foot', 'other'].includes(vehicle)) {
      throw new AccountError(400, 'VALIDATION', 'Tipo de veículo inválido.');
    }
    const id = randomUUID();
    await db.prepare(`INSERT INTO courier_profiles (id, user_id, phone_e164, vehicle_type, city, country_code, availability, lgpd_accepted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`).run(
      id, userId, normalizePhone(data?.phone), vehicle, String(data?.city || '').trim().slice(0, 120) || null,
      String(data?.country_code || '').trim().toUpperCase().slice(0, 2) || null,
      String(data?.availability || '').trim().slice(0, 200) || null
    );
    return id;
  }
  throw new AccountError(400, 'VALIDATION', 'Papel inválido.');
}

export async function loginWithPassword(db, { email, password }) {
  const clean = normalizeEmail(email);
  const user = clean ? await db.prepare('SELECT id, password_hash, active FROM users WHERE email=?').get(clean) : null;
  const ok = user && Number(user.active) === 1 && verifyPassword(String(password || ''), user.password_hash);
  if (!ok) throw new AccountError(401, 'INVALID_CREDENTIALS', 'E-mail ou senha inválidos.');
  await ensureMasterRoleIfEligible(db, user.id, clean);
  return user.id;
}

export async function recordLogin(db, userId) {
  const cp = await db.prepare('SELECT id FROM customer_profiles WHERE user_id=?').get(userId);
  if (!cp) return;
  await db.prepare('INSERT OR IGNORE INTO customer_metrics (customer_id) VALUES (?)').run(cp.id);
  await db.prepare('UPDATE customer_metrics SET logins_count=logins_count+1, last_login_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE customer_id=?').run(cp.id);
}

// ---------------------------------------------------------------- Senha
export async function createPasswordResetToken(db, userId) {
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  await db.prepare('INSERT INTO password_reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), userId, expiresAt);
  return token;
}

export async function consumePasswordResetToken(db, token, newPassword) {
  const password = validatePassword(newPassword);
  const row = await db.prepare('SELECT token_hash, user_id, expires_at, used_at FROM password_reset_tokens WHERE token_hash=?').get(sha256(token || ''));
  if (!row || row.used_at || Date.parse(row.expires_at) < Date.now()) {
    throw new AccountError(400, 'INVALID_TOKEN', 'Link de redefinição inválido ou expirado.');
  }
  await db.prepare('UPDATE users SET password_hash=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(hashPassword(password), row.user_id);
  await db.prepare('UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP WHERE token_hash=?').run(row.token_hash);
  // Encerra todas as sessões pessoais após redefinição de senha
  await db.prepare("DELETE FROM auth_sessions WHERE user_id=? AND scope='account'").run(row.user_id);
  return row.user_id;
}

export async function changePassword(db, userId, currentPassword, newPassword) {
  const user = await db.prepare('SELECT password_hash FROM users WHERE id=?').get(userId);
  if (!user || !verifyPassword(String(currentPassword || ''), user.password_hash)) {
    throw new AccountError(400, 'INVALID_CREDENTIALS', 'Senha atual incorreta.');
  }
  const password = validatePassword(newPassword);
  await db.prepare('UPDATE users SET password_hash=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(hashPassword(password), userId);
}
