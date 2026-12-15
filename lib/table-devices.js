/**
 * Controle de Pareamento Persistente de Tablets de Mesa (Modo Kiosk).
 *
 * - Cada mesa possui um código permanente (`pairing_code`, ex.: M01-8F3A).
 * - Apenas 1 dispositivo ativo pode ficar vinculado a cada mesa em `table_devices`.
 * - Quando um segundo aparelho lê o QR de uma mesa já vinculada, cria uma solicitação
 *   em `table_device_requests` para autorização remota (Recepção ou Cadastro),
 *   preservando integralmente status, reserva, pedidos e carrinho em rascunho.
 * - O botão Logout na tela da Mesa exige PIN numérico do restaurante ou credenciais
 *   de Gestor/Dono/Master, desvinculando apenas o equipamento sem afetar a mesa.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hashPassword } from './analytics/schema.js';
import { verifyPassword } from './analytics/auth.js';
import { getAuthenticatedAccount } from './customers/auth.js';

export const TABLE_DEVICE_COOKIE = 'table_device_session';
export const TABLE_DEVICE_MAX_AGE_SEC = 365 * 24 * 60 * 60;
const PAIR_REQUEST_TTL_MS = 15 * 60 * 1000;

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
    if (k) {
      try {
        out[k] = decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        out[k] = part.slice(idx + 1).trim();
      }
    }
  }
  return out;
}

function getClientIp(req) {
  return String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim()
    .slice(0, 64);
}

export function generatePairingCode(tableCode = '') {
  const clean = String(tableCode || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const prefix = (clean.slice(0, 4) || 'MESA').padEnd(2, 'X');
  const suffix = randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${suffix}`;
}

export function normalizePairingCode(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || s.includes('?pair=') || s.includes('?token=')) {
    try {
      const parsed = new URL(s, 'http://localhost');
      const p = parsed.searchParams.get('pair') || parsed.searchParams.get('token');
      if (p) return String(p).trim();
    } catch {
      // ignora URL malformada
    }
  }
  return s.replace(/\s+/g, '');
}

export function extractDeviceToken(req) {
  const hdr = req.headers?.['x-table-device-token'] || req.headers?.['X-Table-Device-Token'];
  if (hdr && String(hdr).trim()) return String(hdr).trim();
  return parseCookies(req)[TABLE_DEVICE_COOKIE] || null;
}

export function buildDeviceCookie(token, maxAgeSeconds = TABLE_DEVICE_MAX_AGE_SEC) {
  const secure = process.env.VERCEL ? '; Secure' : '';
  return `${TABLE_DEVICE_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

export function clearDeviceCookie() {
  return `${TABLE_DEVICE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function detectDeviceLabel(userAgent = '', customLabel = '') {
  const custom = String(customLabel || '').trim().slice(0, 80);
  if (custom) return custom;
  const ua = String(userAgent || '');
  let os = 'Dispositivo';
  if (/iPad/i.test(ua)) os = 'iPad';
  else if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS/i.test(ua)) os = 'Mac';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Navegador';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = 'Safari';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  return `${os} · ${browser}`;
}

async function addColumnIfMissing(db, table, column, definition) {
  const cols = await db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.length) return;
  if (!cols.some(c => c.name === column)) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export async function initTableDevicesSchema(db) {
  await addColumnIfMissing(db, 'restaurants', 'tablet_logout_pin_hash', 'TEXT');
  await addColumnIfMissing(db, 'restaurant_tables', 'pairing_code', 'TEXT');
  await addColumnIfMissing(db, 'restaurant_tables', 'draft_cart_json', 'TEXT');

  await db.exec(`
CREATE TABLE IF NOT EXISTS table_devices (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  device_token_hash TEXT NOT NULL UNIQUE,
  device_label TEXT,
  user_agent TEXT,
  ip_address TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
  paired_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT,
  revoke_reason TEXT
);

CREATE TABLE IF NOT EXISTS table_device_requests (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  request_secret_hash TEXT NOT NULL UNIQUE,
  issued_device_token TEXT,
  device_label TEXT,
  user_agent TEXT,
  ip_address TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','expired','claimed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by_user_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_table_devices_table_status ON table_devices(table_id, status);
CREATE INDEX IF NOT EXISTS idx_table_devices_rest_status ON table_devices(restaurant_id, status);
CREATE INDEX IF NOT EXISTS idx_table_device_requests_rest_status ON table_device_requests(restaurant_id, status);
CREATE INDEX IF NOT EXISTS idx_table_device_requests_table_status ON table_device_requests(table_id, status);
  `);

  const tablesWithoutCode = await db.prepare(
    "SELECT id, table_code FROM restaurant_tables WHERE pairing_code IS NULL OR trim(pairing_code) = ''"
  ).all();
  for (const t of tablesWithoutCode) {
    let candidate = generatePairingCode(t.table_code);
    for (let i = 0; i < 5; i++) {
      const clash = await db.prepare('SELECT id FROM restaurant_tables WHERE pairing_code=?').get(candidate);
      if (!clash) break;
      candidate = generatePairingCode(t.table_code);
    }
    await db.prepare('UPDATE restaurant_tables SET pairing_code=? WHERE id=?').run(candidate, t.id);
  }
}

export async function expirePendingDeviceRequests(db) {
  const pendingRows = await db.prepare(
    "SELECT id, expires_at FROM table_device_requests WHERE status='pending'"
  ).all();
  const now = Date.now();
  for (const row of pendingRows) {
    if (Date.parse(row.expires_at) < now) {
      await db.prepare(
        "UPDATE table_device_requests SET status='expired', resolved_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'"
      ).run(row.id);
    }
  }
}

function parseDraftCart(rawJson) {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function getDeviceSessionContext(db, req) {
  const token = extractDeviceToken(req);
  if (!token) return { status: 'none' };

  const row = await db.prepare(`
    SELECT d.id AS device_id, d.restaurant_id, d.table_id, d.device_label, d.status AS device_status,
           d.paired_at, d.last_seen_at, d.revoked_at, d.revoke_reason,
           t.table_code, t.qr_code_token, t.pairing_code, t.current_status, t.draft_cart_json, t.active AS table_active,
           a.name AS area_name, a.kind AS area_kind,
           r.name AS restaurant_name, r.slug AS restaurant_slug, r.status AS restaurant_status,
           r.currency_code
    FROM table_devices d
    JOIN restaurant_tables t ON t.id = d.table_id
    JOIN restaurants r ON r.id = d.restaurant_id
    LEFT JOIN dining_areas a ON a.id = t.area_id
    WHERE d.device_token_hash = ?
  `).get(sha256(token));

  if (!row) return { status: 'none' };
  if (row.device_status !== 'active' || Number(row.table_active) !== 1) {
    return {
      status: 'revoked',
      revoke_reason: row.revoke_reason || (Number(row.table_active) !== 1 ? 'table_inactive' : 'revoked')
    };
  }

  return {
    status: 'active',
    device: {
      id: row.device_id,
      device_label: row.device_label,
      paired_at: row.paired_at,
      last_seen_at: row.last_seen_at
    },
    table: {
      id: row.table_id,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name,
      restaurant_slug: row.restaurant_slug,
      restaurant_status: row.restaurant_status,
      currency_code: row.currency_code || 'PYG',
      table_code: row.table_code,
      area_name: row.area_name || 'Salão',
      area_kind: row.area_kind || 'indoor',
      qr_code_token: row.qr_code_token,
      pairing_code: row.pairing_code,
      current_status: row.current_status
    },
    draft_cart: parseDraftCart(row.draft_cart_json)
  };
}

async function findTableByPairingInput(db, rawInput) {
  const cleaned = normalizePairingCode(rawInput);
  if (!cleaned) return null;
  const compact = cleaned.replace(/-/g, '').toUpperCase();

  return await db.prepare(`
    SELECT t.id, t.restaurant_id, t.table_code, t.qr_code_token, t.pairing_code, t.current_status, t.draft_cart_json,
           a.name AS area_name, a.kind AS area_kind,
           r.name AS restaurant_name, r.slug AS restaurant_slug, r.status AS restaurant_status, r.currency_code
    FROM restaurant_tables t
    JOIN restaurants r ON r.id = t.restaurant_id
    LEFT JOIN dining_areas a ON a.id = t.area_id
    WHERE t.active = 1
      AND (
        UPPER(REPLACE(COALESCE(t.pairing_code, ''), '-', '')) = ?
        OR t.qr_code_token = ?
        OR t.id = ?
      )
    LIMIT 1
  `).get(compact, cleaned, cleaned);
}

function sendJsonWithCookie(res, status, payload, cookieHeader) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (cookieHeader) headers['Set-Cookie'] = cookieHeader;
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

async function requireRestaurantStaffAccount(db, req, res, restId, json) {
  const acc = await getAuthenticatedAccount(db, req);
  if (!acc) {
    json(res, 401, { error: 'Autenticação necessária.' });
    return null;
  }
  const hasRestAccess = acc.is_master || (Array.isArray(acc.restaurant_ids) && acc.restaurant_ids.includes(restId));
  if (!hasRestAccess || !acc.is_restaurant_staff) {
    json(res, 403, { error: 'Acesso restrito à equipe do estabelecimento ou Master.' });
    return null;
  }
  return acc;
}

function sanitizeDraftCartItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.slice(0, 100).map(item => ({
    product_id: String(item?.product_id || '').slice(0, 80),
    name: String(item?.name || '').slice(0, 140),
    price: Math.max(0, Number(item?.price || 0)),
    quantity: Math.max(1, Math.min(99, parseInt(item?.quantity || 1, 10) || 1)),
    notes: item?.notes ? String(item.notes).slice(0, 240) : '',
    options_summary: item?.options_summary ? String(item.options_summary).slice(0, 300) : '',
    extra_price: Math.max(0, Number(item?.extra_price || 0))
  })).filter(i => i.product_id && i.name);
}

export async function handleTableDeviceRequest(db, req, res, u, { body, json }) {
  // 1. Sessão atual do dispositivo na Mesa
  if (u.pathname === '/api/public/table-device/me' && req.method === 'GET') {
    const ctx = await getDeviceSessionContext(db, req);
    if (ctx.status === 'none') {
      return json(res, 200, { paired: false }), true;
    }
    if (ctx.status === 'revoked') {
      sendJsonWithCookie(res, 200, {
        paired: false,
        revoked: true,
        revoke_reason: ctx.revoke_reason
      }, clearDeviceCookie());
      return true;
    }
    await db.prepare('UPDATE table_devices SET last_seen_at=CURRENT_TIMESTAMP WHERE id=?').run(ctx.device.id);
    json(res, 200, {
      paired: true,
      device: ctx.device,
      table: ctx.table,
      draft_cart: ctx.draft_cart
    });
    return true;
  }

  // 2. Parear dispositivo via QR Code ou código manual
  if (u.pathname === '/api/public/table-device/pair' && req.method === 'POST') {
    const payload = await body(req).catch(() => ({}));
    const rawCode = payload?.pairing_code || payload?.code || payload?.token || '';
    const table = await findTableByPairingInput(db, rawCode);
    if (!table) {
      json(res, 404, { error: 'Código ou QR Code da mesa não encontrado.' });
      return true;
    }

    // Se o próprio dispositivo já está ativo nesta mesma mesa, apenas confirma
    const currentCtx = await getDeviceSessionContext(db, req);
    if (currentCtx.status === 'active' && currentCtx.table.id === table.id) {
      await db.prepare('UPDATE table_devices SET last_seen_at=CURRENT_TIMESTAMP WHERE id=?').run(currentCtx.device.id);
      json(res, 200, {
        status: 'paired',
        already_paired: true,
        device: currentCtx.device,
        table: currentCtx.table,
        draft_cart: currentCtx.draft_cart
      });
      return true;
    }

    const ua = String(req.headers?.['user-agent'] || '').slice(0, 220);
    const ip = getClientIp(req);
    const label = detectDeviceLabel(ua, payload?.device_label);

    const existingActive = await db.prepare(
      "SELECT id, device_label, paired_at FROM table_devices WHERE table_id=? AND status='active' ORDER BY paired_at DESC LIMIT 1"
    ).get(table.id);

    if (!existingActive) {
      const deviceId = randomUUID();
      const deviceToken = randomBytes(32).toString('hex');
      await db.prepare(`
        INSERT INTO table_devices (id, restaurant_id, table_id, device_token_hash, device_label, user_agent, ip_address, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'active')
      `).run(deviceId, table.restaurant_id, table.id, sha256(deviceToken), label, ua, ip);

      const responseTable = {
        id: table.id,
        restaurant_id: table.restaurant_id,
        restaurant_name: table.restaurant_name,
        restaurant_slug: table.restaurant_slug,
        restaurant_status: table.restaurant_status,
        currency_code: table.currency_code || 'PYG',
        table_code: table.table_code,
        area_name: table.area_name || 'Salão',
        area_kind: table.area_kind || 'indoor',
        qr_code_token: table.qr_code_token,
        pairing_code: table.pairing_code,
        current_status: table.current_status
      };
      sendJsonWithCookie(res, 200, {
        status: 'paired',
        device_token: deviceToken,
        device: { id: deviceId, device_label: label },
        table: responseTable,
        draft_cart: parseDraftCart(table.draft_cart_json)
      }, buildDeviceCookie(deviceToken));
      return true;
    }

    // Mesa já tem dispositivo ativo: cria solicitação pendente para aprovação remota
    await expirePendingDeviceRequests(db);
    const requestId = randomUUID();
    const requestSecret = randomBytes(24).toString('hex');
    const expiresAt = new Date(Date.now() + PAIR_REQUEST_TTL_MS).toISOString();

    await db.prepare(`
      INSERT INTO table_device_requests (
        id, restaurant_id, table_id, request_secret_hash, device_label, user_agent, ip_address, status, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run(requestId, table.restaurant_id, table.id, sha256(requestSecret), label, ua, ip, expiresAt);

    json(res, 202, {
      status: 'pending_approval',
      request_id: requestId,
      request_secret: requestSecret,
      expires_at: expiresAt,
      table: {
        id: table.id,
        table_code: table.table_code,
        area_name: table.area_name || 'Salão',
        restaurant_name: table.restaurant_name
      },
      existing_device: {
        device_label: existingActive.device_label || 'Equipamento ativo',
        paired_at: existingActive.paired_at
      }
    });
    return true;
  }

  // 3. Polling da solicitação de substituição pelo novo dispositivo
  const pairReqMatch = u.pathname.match(/^\/api\/public\/table-device\/pair-requests\/([\w-]+)$/);
  if (pairReqMatch && req.method === 'GET') {
    const requestId = pairReqMatch[1];
    const secret = u.searchParams.get('secret')
      || req.headers?.['x-pair-request-secret']
      || req.headers?.['X-Pair-Request-Secret']
      || '';
    if (!secret) {
      json(res, 403, { error: 'Segredo de solicitação ausente.' });
      return true;
    }

    await expirePendingDeviceRequests(db);
    const reqRow = await db.prepare('SELECT * FROM table_device_requests WHERE id=?').get(requestId);
    if (!reqRow || reqRow.request_secret_hash !== sha256(secret)) {
      json(res, 403, { error: 'Solicitação de pareamento inválida ou não autorizada.' });
      return true;
    }

    if (reqRow.status === 'pending') {
      json(res, 200, { status: 'pending', expires_at: reqRow.expires_at });
      return true;
    }
    if (reqRow.status === 'rejected' || reqRow.status === 'expired' || reqRow.status === 'claimed') {
      json(res, 200, { status: reqRow.status });
      return true;
    }

    if (reqRow.status === 'approved' && reqRow.issued_device_token) {
      const issuedToken = reqRow.issued_device_token;
      await db.prepare(
        "UPDATE table_device_requests SET status='claimed', issued_device_token=NULL WHERE id=? AND status='approved'"
      ).run(reqRow.id);

      const devRow = await db.prepare(`
        SELECT d.id AS device_id, d.restaurant_id, d.table_id, d.device_label, d.paired_at, d.last_seen_at,
               t.table_code, t.qr_code_token, t.pairing_code, t.current_status, t.draft_cart_json,
               a.name AS area_name, a.kind AS area_kind,
               r.name AS restaurant_name, r.slug AS restaurant_slug, r.status AS restaurant_status, r.currency_code
        FROM table_devices d
        JOIN restaurant_tables t ON t.id = d.table_id
        JOIN restaurants r ON r.id = d.restaurant_id
        LEFT JOIN dining_areas a ON a.id = t.area_id
        WHERE d.device_token_hash = ? AND d.status = 'active'
      `).get(sha256(issuedToken));

      if (!devRow) {
        json(res, 200, { status: 'expired' });
        return true;
      }

      sendJsonWithCookie(res, 200, {
        status: 'paired',
        device_token: issuedToken,
        device: {
          id: devRow.device_id,
          device_label: devRow.device_label,
          paired_at: devRow.paired_at,
          last_seen_at: devRow.last_seen_at
        },
        table: {
          id: devRow.table_id,
          restaurant_id: devRow.restaurant_id,
          restaurant_name: devRow.restaurant_name,
          restaurant_slug: devRow.restaurant_slug,
          restaurant_status: devRow.restaurant_status,
          currency_code: devRow.currency_code || 'PYG',
          table_code: devRow.table_code,
          area_name: devRow.area_name || 'Salão',
          area_kind: devRow.area_kind || 'indoor',
          qr_code_token: devRow.qr_code_token,
          pairing_code: devRow.pairing_code,
          current_status: devRow.current_status
        },
        draft_cart: parseDraftCart(devRow.draft_cart_json)
      }, buildDeviceCookie(issuedToken));
      return true;
    }

    json(res, 200, { status: reqRow.status });
    return true;
  }

  // 4. Sincronização do carrinho em rascunho na mesa (preservação transparente na substituição)
  if (u.pathname === '/api/public/table-device/draft-cart' && req.method === 'PUT') {
    const ctx = await getDeviceSessionContext(db, req);
    if (ctx.status !== 'active') {
      json(res, 401, { error: 'Dispositivo não vinculado ou sessão revogada.' });
      return true;
    }
    const payload = await body(req).catch(() => ({}));
    const items = sanitizeDraftCartItems(payload?.items);
    await db.prepare(
      'UPDATE restaurant_tables SET draft_cart_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?'
    ).run(items.length ? JSON.stringify(items) : null, ctx.table.id);
    json(res, 200, { ok: true, count: items.length });
    return true;
  }

  // 5. Logout protegido na tela da Mesa (PIN da equipe ou login de Gestor/Dono/Master)
  if (u.pathname === '/api/public/table-device/logout' && req.method === 'POST') {
    const ctx = await getDeviceSessionContext(db, req);
    if (ctx.status !== 'active') {
      sendJsonWithCookie(res, 200, { ok: true, already_unpaired: true }, clearDeviceCookie());
      return true;
    }

    const payload = await body(req).catch(() => ({}));
    const pin = String(payload?.pin || '').trim();
    const email = String(payload?.email || '').trim().toLowerCase();
    const password = String(payload?.password || '');

    let authorized = false;

    if (pin) {
      const rest = await db.prepare('SELECT tablet_logout_pin_hash FROM restaurants WHERE id=?').get(ctx.table.restaurant_id);
      if (rest?.tablet_logout_pin_hash && verifyPassword(pin, rest.tablet_logout_pin_hash)) {
        authorized = true;
      }
    }

    if (!authorized && email && password) {
      const user = await db.prepare('SELECT id, password_hash, role_global, active FROM users WHERE lower(email)=?').get(email);
      if (user && Number(user.active) === 1 && verifyPassword(password, user.password_hash)) {
        if (user.role_global === 'platform_admin') {
          authorized = true;
        } else {
          const roleRow = await db.prepare(
            "SELECT role FROM restaurant_user_roles WHERE user_id=? AND restaurant_id=? AND active=1 AND role IN ('owner','manager','financial','platform_admin')"
          ).get(user.id, ctx.table.restaurant_id);
          if (roleRow) authorized = true;
        }
      }
    }

    if (!authorized) {
      json(res, 403, { error: 'PIN da equipe ou credenciais de Gestor/Master inválidos.' });
      return true;
    }

    await db.prepare(
      "UPDATE table_devices SET status='revoked', revoked_at=CURRENT_TIMESTAMP, revoke_reason='tablet_logout' WHERE id=?"
    ).run(ctx.device.id);

    sendJsonWithCookie(res, 200, { ok: true }, clearDeviceCookie());
    return true;
  }

  // 6. Consultar QR / dispositivo vinculado / solicitações pendentes da mesa (Cadastro & Recepção)
  const tableDeviceInfoMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/tables\/([\w-]+)\/device$/);
  if (tableDeviceInfoMatch && req.method === 'GET') {
    const restId = tableDeviceInfoMatch[1];
    const tableId = tableDeviceInfoMatch[2];
    const acc = await requireRestaurantStaffAccount(db, req, res, restId, json);
    if (!acc) return true;

    await expirePendingDeviceRequests(db);
    const table = await db.prepare(`
      SELECT t.id, t.restaurant_id, t.table_code, t.pairing_code, t.qr_code_token, t.current_status,
             a.name AS area_name, r.name AS restaurant_name, r.slug AS restaurant_slug,
             r.tablet_logout_pin_hash
      FROM restaurant_tables t
      JOIN restaurants r ON r.id = t.restaurant_id
      LEFT JOIN dining_areas a ON a.id = t.area_id
      WHERE t.id = ? AND t.restaurant_id = ? AND t.active = 1
    `).get(tableId, restId);

    if (!table) {
      json(res, 404, { error: 'Mesa não encontrada neste restaurante.' });
      return true;
    }

    let pairingCode = table.pairing_code;
    if (!pairingCode) {
      pairingCode = generatePairingCode(table.table_code);
      await db.prepare('UPDATE restaurant_tables SET pairing_code=? WHERE id=?').run(pairingCode, table.id);
    }

    const activeDevice = await db.prepare(`
      SELECT id, device_label, ip_address, paired_at, last_seen_at
      FROM table_devices
      WHERE table_id = ? AND status = 'active'
      ORDER BY paired_at DESC
      LIMIT 1
    `).get(table.id);

    const pendingRequests = await db.prepare(`
      SELECT id, device_label, ip_address, created_at, expires_at
      FROM table_device_requests
      WHERE table_id = ? AND status = 'pending'
      ORDER BY created_at DESC
    `).all(table.id);

    json(res, 200, {
      table: {
        id: table.id,
        table_code: table.table_code,
        area_name: table.area_name || 'Salão',
        pairing_code: pairingCode,
        qr_code_token: table.qr_code_token,
        current_status: table.current_status
      },
      restaurant: {
        id: restId,
        name: table.restaurant_name,
        slug: table.restaurant_slug,
        has_tablet_logout_pin: Boolean(table.tablet_logout_pin_hash)
      },
      active_device: activeDevice || null,
      pending_requests: pendingRequests || []
    });
    return true;
  }

  // 7. Desvincular dispositivo remotamente pela Recepção ou Cadastro
  const unlinkMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/tables\/([\w-]+)\/device\/unlink$/);
  if (unlinkMatch && req.method === 'POST') {
    const restId = unlinkMatch[1];
    const tableId = unlinkMatch[2];
    const acc = await requireRestaurantStaffAccount(db, req, res, restId, json);
    if (!acc) return true;

    const table = await db.prepare(
      'SELECT id, table_code FROM restaurant_tables WHERE id=? AND restaurant_id=? AND active=1'
    ).get(tableId, restId);
    if (!table) {
      json(res, 404, { error: 'Mesa não encontrada.' });
      return true;
    }

    const upd = await db.prepare(
      "UPDATE table_devices SET status='revoked', revoked_at=CURRENT_TIMESTAMP, revoke_reason='remote_unlink' WHERE table_id=? AND restaurant_id=? AND status='active'"
    ).run(tableId, restId);

    json(res, 200, {
      ok: true,
      revoked_count: Number(upd?.changes || 0),
      message: `Dispositivo desvinculado da ${table.table_code}.`
    });
    return true;
  }

  // 8. Aprovar ou recusar solicitação de substituição de dispositivo
  const respondMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/device-requests\/([\w-]+)\/respond$/);
  if (respondMatch && req.method === 'POST') {
    const restId = respondMatch[1];
    const requestId = respondMatch[2];
    const acc = await requireRestaurantStaffAccount(db, req, res, restId, json);
    if (!acc) return true;

    const payload = await body(req).catch(() => ({}));
    const decision = payload?.decision;
    if (!['approve', 'reject'].includes(decision)) {
      json(res, 400, { error: "Decisão inválida. Informe 'approve' ou 'reject'." });
      return true;
    }

    await expirePendingDeviceRequests(db);
    const reqRow = await db.prepare(
      'SELECT * FROM table_device_requests WHERE id=? AND restaurant_id=?'
    ).get(requestId, restId);
    if (!reqRow) {
      json(res, 404, { error: 'Solicitação de pareamento não encontrada.' });
      return true;
    }
    if (reqRow.status !== 'pending') {
      json(res, 400, { error: `Esta solicitação já foi encerrada (${reqRow.status}).` });
      return true;
    }

    const table = await db.prepare('SELECT id, table_code FROM restaurant_tables WHERE id=?').get(reqRow.table_id);

    if (decision === 'reject') {
      await db.prepare(
        "UPDATE table_device_requests SET status='rejected', resolved_at=CURRENT_TIMESTAMP, resolved_by_user_id=? WHERE id=?"
      ).run(acc.user_id, reqRow.id);
      json(res, 200, { ok: true, decision, table_id: reqRow.table_id, table_code: table?.table_code || '' });
      return true;
    }

    const newDeviceId = randomUUID();
    const newDeviceToken = randomBytes(32).toString('hex');

    await db.transaction(async () => {
      await db.prepare(
        "UPDATE table_devices SET status='revoked', revoked_at=CURRENT_TIMESTAMP, revoke_reason='replaced' WHERE table_id=? AND status='active'"
      ).run(reqRow.table_id);

      await db.prepare(`
        INSERT INTO table_devices (id, restaurant_id, table_id, device_token_hash, device_label, user_agent, ip_address, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'active')
      `).run(
        newDeviceId,
        reqRow.restaurant_id,
        reqRow.table_id,
        sha256(newDeviceToken),
        reqRow.device_label || 'Tablet Substituto',
        reqRow.user_agent || null,
        reqRow.ip_address || null
      );

      await db.prepare(
        "UPDATE table_device_requests SET status='approved', issued_device_token=?, resolved_at=CURRENT_TIMESTAMP, resolved_by_user_id=? WHERE id=?"
      ).run(newDeviceToken, acc.user_id, reqRow.id);

      // Rejeita outras solicitações pendentes antigas da mesma mesa para evitar conflito
      await db.prepare(
        "UPDATE table_device_requests SET status='rejected', resolved_at=CURRENT_TIMESTAMP, resolved_by_user_id=? WHERE table_id=? AND id<>? AND status='pending'"
      ).run(acc.user_id, reqRow.table_id, reqRow.id);
    });

    json(res, 200, {
      ok: true,
      decision: 'approve',
      table_id: reqRow.table_id,
      table_code: table?.table_code || '',
      message: `Novo dispositivo autorizado para ${table?.table_code || 'a mesa'}.`
    });
    return true;
  }

  return false;
}
