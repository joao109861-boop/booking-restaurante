import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { hashPassword } from './schema.js';

export const BI_ROLES = ['owner', 'manager', 'financial', 'waiter', 'platform_admin'];

export function isBiAuthRequired() {
  return process.env.BI_AUTH_REQUIRED === 'true';
}

export const TEMP_OPEN_USER = {
  id: 'temp-open-access',
  name: 'Acesso Aberto (Temporário)',
  email: 'open@booking.local',
  role_global: 'platform_admin',
  roles: [],
  is_temp_open: true
};

export const ROLE_PERMISSIONS = {
  owner: {
    modules: ['overview', 'financial', 'tables', 'waiters', 'reservations', 'digital', 'menu'],
    canViewCostsAndMargins: true,
    canViewCommissions: true,
    canManageGoals: true,
    canManageCosts: true,
    canManageWaitersAndCommissions: true,
    canManageFeatureFlags: true,
    canManageUsers: true,
    canExport: true,
    canDrilldown: true,
    onlyOwnWaiter: false
  },
  manager: {
    modules: ['overview', 'financial', 'tables', 'waiters', 'reservations', 'digital', 'menu'],
    canViewCostsAndMargins: false,
    canViewCommissions: true,
    canManageGoals: true,
    canManageCosts: false,
    canManageWaitersAndCommissions: true,
    canManageFeatureFlags: false,
    canManageUsers: false,
    canExport: true,
    canDrilldown: true,
    onlyOwnWaiter: false
  },
  financial: {
    modules: ['overview', 'financial', 'menu'],
    canViewCostsAndMargins: true,
    canViewCommissions: true,
    canManageGoals: true,
    canManageCosts: true,
    canManageWaitersAndCommissions: true,
    canManageFeatureFlags: false,
    canManageUsers: false,
    canExport: true,
    canDrilldown: true,
    onlyOwnWaiter: false
  },
  waiter: {
    modules: ['waiters'],
    canViewCostsAndMargins: false,
    canViewCommissions: true,
    canManageGoals: false,
    canManageCosts: false,
    canManageWaitersAndCommissions: false,
    canManageFeatureFlags: false,
    canManageUsers: false,
    canExport: false,
    canDrilldown: false,
    onlyOwnWaiter: true
  },
  platform_admin: {
    modules: ['overview', 'financial', 'tables', 'waiters', 'reservations', 'digital', 'menu'],
    canViewCostsAndMargins: true,
    canViewCommissions: true,
    canManageGoals: true,
    canManageCosts: true,
    canManageWaitersAndCommissions: true,
    canManageFeatureFlags: true,
    canManageUsers: true,
    canExport: true,
    canDrilldown: true,
    onlyOwnWaiter: false
  }
};

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  try {
    const derived = scryptSync(String(password), salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== keyBuf.length) return false;
    return timingSafeEqual(derived, keyBuf);
  } catch {
    return false;
  }
}

function sha256(val) {
  return createHash('sha256').update(String(val)).digest('hex');
}

function parseCookies(req) {
  const header = req.headers?.cookie || req.headers?.Cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function extractSessionToken(req) {
  const auth = req.headers?.authorization || req.headers?.Authorization || '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const cookies = parseCookies(req);
  return cookies.bi_session || null;
}

export async function logBiAudit(db, { restaurantId = null, userId = null, action, resource, details = {} }) {
  try {
    await db.prepare(`
      INSERT INTO bi_audit_logs (id, restaurant_id, user_id, action, resource, details_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), restaurantId, userId, action, resource, JSON.stringify(details || {}));
  } catch (err) {
    console.warn('[BI Audit] Falha ao registrar log:', err.message);
  }
}

export async function createAuthSession(db, user, req, { scope = 'bi', ttlHours = 24 } = {}) {
  const token = randomBytes(32).toString('hex');
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();
  const id = randomUUID();
  const ip = (req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || '').toString().slice(0, 64);
  const ua = (req.headers?.['user-agent'] || '').toString().slice(0, 200);

  await db.prepare(`
    INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, ip_address, user_agent, scope)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, user.id, tokenHash, expiresAt, ip, ua, scope);

  return { token, expiresAt };
}

export async function getAuthenticatedUser(db, req) {
  const extraMasters = String(process.env.MASTER_EMAILS || '')
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(Boolean);
  const masterEmails = ['joao.109861@gmail.com', ...extraMasters];

  const token = extractSessionToken(req);
  let row = null;
  let fromAccountSession = false;

  if (token) {
    const tokenHash = sha256(token);
    row = await db.prepare(`
      SELECT s.id AS session_id, s.expires_at, u.id, u.name, u.email, u.role_global, u.active
      FROM auth_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.scope = 'bi' AND u.active = 1
    `).get(tokenHash);

    if (row && Date.parse(row.expires_at) < Date.now()) {
      await db.prepare('DELETE FROM auth_sessions WHERE id=?').run(row.session_id);
      row = null;
    }
  }

  if (!row) {
    const accountToken = parseCookies(req).account_session || null;
    if (accountToken) {
      const accountRow = await db.prepare(`
        SELECT s.id AS session_id, s.expires_at, u.id, u.name, u.email, u.role_global, u.active
        FROM auth_sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.scope = 'account' AND u.active = 1
      `).get(sha256(accountToken));

      if (accountRow && Date.parse(accountRow.expires_at) < Date.now()) {
        await db.prepare('DELETE FROM auth_sessions WHERE id=?').run(accountRow.session_id);
      } else if (accountRow) {
        row = accountRow;
        fromAccountSession = true;
      }
    }
  }

  if (!row) return null;

  let roleGlobal = row.role_global;
  if (roleGlobal !== 'platform_admin' && masterEmails.includes(String(row.email || '').trim().toLowerCase())) {
    await db.prepare("UPDATE users SET role_global='platform_admin', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(row.id);
    roleGlobal = 'platform_admin';
  }

  // Sessão de conta pessoal só libera BI automaticamente para usuários Master (platform_admin)
  if (fromAccountSession && roleGlobal !== 'platform_admin') {
    return null;
  }

  const roles = await db.prepare(`
    SELECT r.restaurant_id, r.role, r.waiter_id, r.permissions_json, rest.name AS restaurant_name
    FROM restaurant_user_roles r
    JOIN restaurants rest ON rest.id = r.restaurant_id
    WHERE r.user_id = ? AND r.active = 1
  `).all(row.id);

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role_global: roleGlobal,
    session_id: row.session_id,
    roles
  };
}

export function resolvePermissionsForRestaurant(user, restaurantId) {
  if (!user) return null;

  if (user.role_global === 'platform_admin') {
    return {
      role: 'platform_admin',
      waiter_id: null,
      ...ROLE_PERMISSIONS.platform_admin
    };
  }

  const match = (user.roles || []).find(r => r.restaurant_id === restaurantId);
  if (!match) return null;

  const base = ROLE_PERMISSIONS[match.role] || ROLE_PERMISSIONS.waiter;
  let overrides = {};
  if (match.permissions_json) {
    try {
      overrides = JSON.parse(match.permissions_json) || {};
    } catch {
      overrides = {};
    }
  }

  return {
    role: match.role,
    waiter_id: match.waiter_id || null,
    ...base,
    ...overrides
  };
}

export async function requireBiAccess(db, req, res, restaurantId, requiredPermission = null, requiredModule = null) {
  let user = await getAuthenticatedUser(db, req);
  if (!user && !isBiAuthRequired()) {
    user = TEMP_OPEN_USER;
  }
  if (!user) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Autenticação necessária para acessar o Booking BI.', code: 'UNAUTHORIZED' }));
    return null;
  }

  if (!restaurantId) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'restaurant_id é obrigatório.', code: 'MISSING_RESTAURANT' }));
    return null;
  }

  const perms = user.is_temp_open
    ? { role: 'owner', waiter_id: null, ...ROLE_PERMISSIONS.owner }
    : resolvePermissionsForRestaurant(user, restaurantId);
  if (!perms) {
    await logBiAudit(db, {
      restaurantId,
      userId: user.id,
      action: 'access_denied_cross_tenant',
      resource: req.url,
      details: { user_email: user.email }
    });
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Acesso negado a este estabelecimento.', code: 'FORBIDDEN_TENANT' }));
    return null;
  }

  if (requiredModule && !perms.modules.includes(requiredModule)) {
    await logBiAudit(db, {
      restaurantId,
      userId: user.id,
      action: 'access_denied_module',
      resource: requiredModule,
      details: { role: perms.role }
    });
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: `Seu perfil (${perms.role}) não possui permissão para o módulo ${requiredModule}.`, code: 'FORBIDDEN_MODULE' }));
    return null;
  }

  if (requiredPermission && !perms[requiredPermission]) {
    await logBiAudit(db, {
      restaurantId,
      userId: user.id,
      action: 'access_denied_permission',
      resource: requiredPermission,
      details: { role: perms.role }
    });
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: `Permissão '${requiredPermission}' exigida para esta operação.`, code: 'FORBIDDEN_PERMISSION' }));
    return null;
  }

  // Verifica feature flag do módulo por restaurante
  if (requiredModule && requiredModule !== 'overview') {
    const flag = await db.prepare(
      'SELECT enabled FROM restaurant_feature_flags WHERE restaurant_id=? AND module_key=?'
    ).get(restaurantId, requiredModule);
    if (flag && Number(flag.enabled) === 0) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: `O módulo '${requiredModule}' está desabilitado para este estabelecimento.`, code: 'MODULE_DISABLED' }));
      return null;
    }
  }

  if (perms.role === 'platform_admin') {
    await logBiAudit(db, {
      restaurantId,
      userId: user.id,
      action: 'platform_admin_read',
      resource: req.url
    });
  }

  return { user, perms };
}

export async function createOrUpdateBiUser(db, { name, email, password, roleGlobal = 'user', restaurantId = null, role = 'manager', waiterId = null, permissions = null }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !name) throw new Error('Nome e e-mail são obrigatórios.');

  let user = await db.prepare('SELECT * FROM users WHERE email=?').get(cleanEmail);
  if (!user) {
    if (!password || String(password).length < 6) {
      throw new Error('Senha com mínimo de 6 caracteres é obrigatória.');
    }
    const id = randomUUID();
    await db.prepare(`
      INSERT INTO users (id, name, email, password_hash, role_global, active)
      VALUES (?, ?, ?, ?, ?, 1)
    `).run(id, name.trim(), cleanEmail, hashPassword(password), roleGlobal === 'platform_admin' ? 'platform_admin' : 'user');
    user = await db.prepare('SELECT * FROM users WHERE id=?').get(id);
  } else {
    const nextHash = password ? hashPassword(password) : user.password_hash;
    await db.prepare(`
      UPDATE users SET name=?, password_hash=?, updated_at=CURRENT_TIMESTAMP WHERE id=?
    `).run(name.trim(), nextHash, user.id);
  }

  if (restaurantId && BI_ROLES.includes(role)) {
    const existingRole = await db.prepare(
      'SELECT id FROM restaurant_user_roles WHERE user_id=? AND restaurant_id=?'
    ).get(user.id, restaurantId);
    const permsJson = permissions ? JSON.stringify(permissions) : null;
    if (existingRole) {
      await db.prepare(`
        UPDATE restaurant_user_roles SET role=?, waiter_id=?, permissions_json=?, active=1, updated_at=CURRENT_TIMESTAMP
        WHERE id=?
      `).run(role, waiterId, permsJson, existingRole.id);
    } else {
      await db.prepare(`
        INSERT INTO restaurant_user_roles (id, user_id, restaurant_id, role, waiter_id, permissions_json, active)
        VALUES (?, ?, ?, ?, ?, ?, 1)
      `).run(randomUUID(), user.id, restaurantId, role, waiterId, permsJson);
    }
  }

  return { id: user.id, name: user.name, email: user.email, role_global: user.role_global };
}

export function buildSessionCookieHeader(token, maxAgeSeconds = 86400) {
  const secure = process.env.VERCEL ? '; Secure' : '';
  return `bi_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

export function clearSessionCookieHeader() {
  return 'bi_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
}
