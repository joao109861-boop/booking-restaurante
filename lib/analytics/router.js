import { randomUUID } from 'node:crypto';
import {
  requireBiAccess,
  getAuthenticatedUser,
  createAuthSession,
  verifyPassword,
  createOrUpdateBiUser,
  buildSessionCookieHeader,
  clearSessionCookieHeader,
  resolvePermissionsForRestaurant,
  logBiAudit,
  isBiAuthRequired,
  TEMP_OPEN_USER,
  ROLE_PERMISSIONS
} from './auth.js';
import { parseAnalyticsFilters } from './filters.js';
import { getCachedValue, setCachedValue, invalidateRestaurantCache } from './cache.js';
import {
  recordAnalyticsEvent,
  isAutomatedTraffic,
  checkEventsRateLimit
} from './events.js';
import {
  ensureWaiterRecord,
  ensureActiveTableSession,
  transferTableSession,
  mergeTableSessions,
  computeProductUnitCost,
  recordProductCostHistory
} from './sessions.js';
import { getOverviewAnalytics } from './modules/overview.js';
import { getFinancialAnalytics } from './modules/financial.js';
import { getTablesAnalytics } from './modules/tables.js';
import { getWaitersAnalytics } from './modules/waiters.js';
import { getReservationsAnalytics } from './modules/reservations.js';
import { getDigitalAnalytics } from './modules/digital.js';
import { getMenuAnalytics } from './modules/menu.js';
import { getAnalyticsDrilldown } from './modules/drilldown.js';
import { buildReportRows, exportRowsToCsv, exportRowsToXlsx, exportRowsToPdf } from './export.js';
import { getRestaurantAiIntelligenceSnapshot } from './ai-context.js';
import { seedRestaurantBiDefaults } from './schema.js';

function getClientIp(req) {
  return String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
}

export async function handleAnalyticsRequest(req, res, u, { db, body, json: rawJson }) {
  const path = u.pathname;
  const json = (r, status, data) => {
    rawJson(r, status, data);
    return true;
  };

  // --- AUTENTICAÇÃO BI ---
  if (path === '/api/analytics/auth/login' && req.method === 'POST') {
    const d = await body(req);
    const email = String(d.email || '').trim().toLowerCase();
    const password = String(d.password || '');
    const user = await db.prepare('SELECT * FROM users WHERE email=? AND active=1').get(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return json(res, 401, { error: 'E-mail ou senha inválidos.' });
    }
    const { token, expiresAt } = await createAuthSession(db, user, req);
    const roles = await db.prepare(`
      SELECT r.restaurant_id, r.role, r.waiter_id, rest.name AS restaurant_name
      FROM restaurant_user_roles r
      JOIN restaurants rest ON rest.id = r.restaurant_id
      WHERE r.user_id=? AND r.active=1
    `).all(user.id);

    await logBiAudit(db, { userId: user.id, action: 'login', resource: '/api/analytics/auth/login' });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': buildSessionCookieHeader(token)
    });
    res.end(JSON.stringify({
      ok: true,
      token,
      expires_at: expiresAt,
      user: { id: user.id, name: user.name, email: user.email, role_global: user.role_global, roles }
    }));
    return true;
  }

  if (path === '/api/analytics/auth/logout' && req.method === 'POST') {
    const user = await getAuthenticatedUser(db, req);
    if (user?.session_id) {
      await db.prepare('DELETE FROM auth_sessions WHERE id=?').run(user.session_id);
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': clearSessionCookieHeader()
    });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (path === '/api/analytics/auth/me' && req.method === 'GET') {
    const user = await getAuthenticatedUser(db, req);
    if (!user) {
      if (!isBiAuthRequired()) {
        return json(res, 200, {
          authenticated: true,
          temp_open_access: true,
          user: TEMP_OPEN_USER,
          permissions: { role: 'owner', waiter_id: null, ...ROLE_PERMISSIONS.owner }
        });
      }
      return json(res, 401, { error: 'Não autenticado.' });
    }
    const restId = u.searchParams.get('restaurant_id');
    const currentPerms = restId ? resolvePermissionsForRestaurant(user, restId) : null;
    return json(res, 200, { authenticated: true, user, permissions: currentPerms });
  }

  if (path === '/api/analytics/auth/users' && req.method === 'POST') {
    const d = await body(req);
    const restId = d.restaurant_id || u.searchParams.get('restaurant_id');
    const access = await requireBiAccess(db, req, res, restId, 'canManageUsers');
    if (!access) return true;
    try {
      const created = await createOrUpdateBiUser(db, {
        name: d.name,
        email: d.email,
        password: d.password,
        restaurantId: restId,
        role: d.role || 'manager',
        waiterId: d.waiter_id || null,
        permissions: d.permissions || null
      });
      await logBiAudit(db, {
        restaurantId: restId,
        userId: access.user.id,
        action: 'upsert_user',
        resource: created.email,
        details: { role: d.role }
      });
      return json(res, 201, { ok: true, user: created });
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  // --- COLETA DE EVENTOS (PÚBLICO PARA DIGITAIS + AUTENTICADO PARA OPERACIONAIS) ---
  if (path === '/api/analytics/events' && req.method === 'POST') {
    if (isAutomatedTraffic(req)) {
      return json(res, 202, { ok: true, ignored: true, reason: 'automated_traffic_filtered' });
    }
    const rate = await checkEventsRateLimit(db, `bi_ev:${getClientIp(req)}`, 200, 60000);
    if (!rate.allowed) {
      return json(res, 429, { error: 'Limite de taxa excedido para eventos analíticos.' });
    }
    const d = await body(req);
    const eventsBatch = Array.isArray(d.events) ? d.events.slice(0, 25) : [d];
    const results = [];
    for (const ev of eventsBatch) {
      let restId = ev.restaurant_id || null;
      if (!restId && ev.restaurant_slug) {
        const r = await db.prepare('SELECT id FROM restaurants WHERE slug=?').get(ev.restaurant_slug);
        restId = r?.id || null;
      }
      const isDigital = !ev.operational;
      const out = await recordAnalyticsEvent(db, { ...ev, restaurant_id: restId }, { isDigital });
      results.push(out);
    }
    return json(res, 200, { ok: true, results });
  }

  // Todos os demais endpoints exigem restaurant_id + autenticação multi-tenant RBAC
  const restaurantId = u.searchParams.get('restaurant_id');

  const resolveRestAndFilters = async (restId) => {
    const rest = await db.prepare('SELECT * FROM restaurants WHERE id=?').get(restId);
    if (!rest) return null;
    await seedRestaurantBiDefaults(db, rest.id);
    const filters = parseAnalyticsFilters(u.searchParams, rest);
    return { rest, filters };
  };

  // --- DASHBOARDS PRINCIPAIS ---
  if (path === '/api/analytics/overview' && req.method === 'GET') {
    const access = await requireBiAccess(db, req, res, restaurantId, null, 'overview');
    if (!access) return true;
    const ctx = await resolveRestAndFilters(restaurantId);
    if (!ctx) return json(res, 404, { error: 'Restaurante não encontrado.' });

    const cacheKey = `${restaurantId}:overview:${u.searchParams.toString()}:${access.perms.role}:${access.perms.waiter_id || ''}`;
    const cached = getCachedValue(cacheKey);
    if (cached) return json(res, 200, cached);

    const data = await getOverviewAnalytics(db, restaurantId, ctx.filters, access.perms);
    const filterOpts = await loadFilterOptions(db, restaurantId);
    const flags = await db.prepare('SELECT module_key, enabled, plan_code FROM restaurant_feature_flags WHERE restaurant_id=?').all(restaurantId);
    const payload = { ...data, filter_options: filterOpts, feature_flags: flags, permissions: access.perms };
    setCachedValue(cacheKey, payload, 15000);
    return json(res, 200, payload);
  }

  if (path === '/api/analytics/financial' && req.method === 'GET') {
    const access = await requireBiAccess(db, req, res, restaurantId, null, 'financial');
    if (!access) return true;
    const ctx = await resolveRestAndFilters(restaurantId);
    if (!ctx) return json(res, 404, { error: 'Restaurante não encontrado.' });

    const data = await getFinancialAnalytics(db, restaurantId, ctx.filters);
    if (!access.perms.canViewCostsAndMargins) {
      data.kpis.cmv = { value: null, available: false, reason: 'Restrito ao perfil Financeiro/Proprietário' };
      data.kpis.gross_margin = { value: null, available: false, reason: 'Restrito ao perfil' };
      data.kpis.gross_margin_pct = { value: null, available: false, reason: 'Restrito ao perfil' };
      data.kpis.contribution_margin = { value: null, available: false, reason: 'Restrito ao perfil' };
      data.kpis.operating_profit = { value: null, available: false, reason: 'Restrito ao perfil' };
      data.kpis.break_even_point = { value: null, available: false, reason: 'Restrito ao perfil' };
      data.cost_entries = [];
    }
    return json(res, 200, data);
  }

  if (path === '/api/analytics/tables' && req.method === 'GET') {
    const access = await requireBiAccess(db, req, res, restaurantId, null, 'tables');
    if (!access) return true;
    const ctx = await resolveRestAndFilters(restaurantId);
    if (!ctx) return json(res, 404, { error: 'Restaurante não encontrado.' });
    return json(res, 200, await getTablesAnalytics(db, restaurantId, ctx.filters));
  }

  if (path === '/api/analytics/waiters' && req.method === 'GET') {
    const access = await requireBiAccess(db, req, res, restaurantId, null, 'waiters');
    if (!access) return true;
    const ctx = await resolveRestAndFilters(restaurantId);
    if (!ctx) return json(res, 404, { error: 'Restaurante não encontrado.' });
    return json(res, 200, await getWaitersAnalytics(db, restaurantId, ctx.filters, access.perms));
  }

  if (path === '/api/analytics/reservations' && req.method === 'GET') {
    const access = await requireBiAccess(db, req, res, restaurantId, null, 'reservations');
    if (!access) return true;
    const ctx = await resolveRestAndFilters(restaurantId);
    if (!ctx) return json(res, 404, { error: 'Restaurante não encontrado.' });
    return json(res, 200, await getReservationsAnalytics(db, restaurantId, ctx.filters));
  }

  if (path === '/api/analytics/digital' && req.method === 'GET') {
    const access = await requireBiAccess(db, req, res, restaurantId, null, 'digital');
    if (!access) return true;
    const ctx = await resolveRestAndFilters(restaurantId);
    if (!ctx) return json(res, 404, { error: 'Restaurante não encontrado.' });
    return json(res, 200, await getDigitalAnalytics(db, restaurantId, ctx.filters));
  }

  if (path === '/api/analytics/menu' && req.method === 'GET') {
    const access = await requireBiAccess(db, req, res, restaurantId, null, 'menu');
    if (!access) return true;
    const ctx = await resolveRestAndFilters(restaurantId);
    if (!ctx) return json(res, 404, { error: 'Restaurante não encontrado.' });
    return json(res, 200, await getMenuAnalytics(db, restaurantId, ctx.filters, access.perms));
  }

  if (path === '/api/analytics/drilldown' && req.method === 'GET') {
    const access = await requireBiAccess(db, req, res, restaurantId, 'canDrilldown');
    if (!access) return true;
    const ctx = await resolveRestAndFilters(restaurantId);
    if (!ctx) return json(res, 404, { error: 'Restaurante não encontrado.' });
    const data = await getAnalyticsDrilldown(
      db,
      restaurantId,
      ctx.filters,
      {
        metric: u.searchParams.get('metric') || 'financial_sales',
        entityId: u.searchParams.get('entity_id') || null,
        page: Number(u.searchParams.get('page') || 1),
        pageSize: Number(u.searchParams.get('page_size') || 25)
      },
      access.perms
    );
    return json(res, 200, data);
  }

  if (path === '/api/analytics/ai-context' && req.method === 'GET') {
    const access = await requireBiAccess(db, req, res, restaurantId, 'canViewCostsAndMargins');
    if (!access) return true;
    const ctx = await resolveRestAndFilters(restaurantId);
    if (!ctx) return json(res, 404, { error: 'Restaurante não encontrado.' });
    return json(res, 200, await getRestaurantAiIntelligenceSnapshot(db, restaurantId, ctx.filters));
  }

  // --- EXPORTAÇÃO CSV / XLSX / PDF ---
  if (path === '/api/analytics/export' && req.method === 'GET') {
    const moduleName = (u.searchParams.get('module') || 'overview').toLowerCase();
    const format = (u.searchParams.get('format') || 'csv').toLowerCase();
    const access = await requireBiAccess(db, req, res, restaurantId, 'canExport', moduleName === 'overview' ? null : moduleName);
    if (!access) return true;

    const ctx = await resolveRestAndFilters(restaurantId);
    if (!ctx) return json(res, 404, { error: 'Restaurante não encontrado.' });

    let payload = {};
    if (moduleName === 'financial') payload = await getFinancialAnalytics(db, restaurantId, ctx.filters);
    else if (moduleName === 'tables') payload = await getTablesAnalytics(db, restaurantId, ctx.filters);
    else if (moduleName === 'waiters') payload = await getWaitersAnalytics(db, restaurantId, ctx.filters, access.perms);
    else if (moduleName === 'reservations') payload = await getReservationsAnalytics(db, restaurantId, ctx.filters);
    else if (moduleName === 'digital') payload = await getDigitalAnalytics(db, restaurantId, ctx.filters);
    else if (moduleName === 'menu') payload = await getMenuAnalytics(db, restaurantId, ctx.filters, access.perms);
    else payload = await getOverviewAnalytics(db, restaurantId, ctx.filters, access.perms);

    const rows = buildReportRows({ restaurant: ctx.rest, moduleName, filters: ctx.filters, payload });
    await logBiAudit(db, { restaurantId, userId: access.user.id, action: 'export_report', resource: `${moduleName}.${format}` });

    const filenameBase = `booking-bi-${moduleName}-${ctx.filters.startDate}`;
    if (format === 'xlsx') {
      const buf = exportRowsToXlsx(rows, `BI ${moduleName}`);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filenameBase}.xlsx"`
      });
      res.end(buf);
      return true;
    }
    if (format === 'pdf') {
      const buf = exportRowsToPdf(rows);
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filenameBase}.pdf"`
      });
      res.end(buf);
      return true;
    }
    const buf = exportRowsToCsv(rows);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filenameBase}.csv"`
    });
    res.end(buf);
    return true;
  }

  // --- CRUD DE CONFIGURAÇÕES E OPERAÇÕES DO BI ---
  if (path === '/api/analytics/goals') {
    const reqRestId = restaurantId;
    if (req.method === 'GET') {
      const access = await requireBiAccess(db, req, res, reqRestId);
      if (!access) return true;
      const [fin, tbl, wtr] = await Promise.all([
        db.prepare('SELECT * FROM financial_goals WHERE restaurant_id=? ORDER BY period_start DESC').all(reqRestId),
        db.prepare('SELECT * FROM table_goals WHERE restaurant_id=? ORDER BY created_at DESC').all(reqRestId),
        db.prepare('SELECT * FROM waiter_goals WHERE restaurant_id=? ORDER BY period_start DESC').all(reqRestId)
      ]);
      return json(res, 200, { financial_goals: fin, table_goals: tbl, waiter_goals: wtr });
    }
    if (req.method === 'POST') {
      const d = await body(req);
      const targetRestId = d.restaurant_id || reqRestId;
      const access = await requireBiAccess(db, req, res, targetRestId, 'canManageGoals');
      if (!access) return true;
      const kind = d.kind || 'financial';
      const id = d.id || randomUUID();
      if (kind === 'table') {
        const toOptNum = v => (v === undefined || v === null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
        const scopeType = d.scope_type || 'default';
        const tableId = scopeType === 'table' ? (d.table_id || null) : null;
        const areaId = scopeType === 'area' ? (d.area_id || null) : null;
        const targetAmount = toOptNum(d.target_amount);
        const targetPerGuest = toOptNum(d.target_per_guest);

        let goalId = d.id || null;
        if (!goalId) {
          let existing = null;
          if (scopeType === 'table' && tableId) {
            existing = await db.prepare("SELECT id FROM table_goals WHERE restaurant_id=? AND scope_type='table' AND table_id=? AND active=1 ORDER BY updated_at DESC, created_at DESC LIMIT 1")
              .get(targetRestId, tableId);
          } else if (scopeType === 'area' && areaId) {
            existing = await db.prepare("SELECT id FROM table_goals WHERE restaurant_id=? AND scope_type='area' AND area_id=? AND active=1 ORDER BY updated_at DESC, created_at DESC LIMIT 1")
              .get(targetRestId, areaId);
          } else if (scopeType === 'default' || scopeType === 'per_guest') {
            existing = await db.prepare("SELECT id FROM table_goals WHERE restaurant_id=? AND scope_type IN ('default','per_guest') AND active=1 ORDER BY updated_at DESC, created_at DESC LIMIT 1")
              .get(targetRestId);
          }
          goalId = existing?.id || randomUUID();
        }

        await db.prepare(`
          INSERT INTO table_goals (id, restaurant_id, scope_type, table_id, area_id, target_amount, target_per_guest, threshold_red_pct, threshold_yellow_pct, grace_period_min, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
          ON CONFLICT(id) DO UPDATE SET scope_type=excluded.scope_type, table_id=excluded.table_id, area_id=excluded.area_id,
            target_amount=excluded.target_amount, target_per_guest=excluded.target_per_guest,
            threshold_red_pct=excluded.threshold_red_pct, threshold_yellow_pct=excluded.threshold_yellow_pct,
            grace_period_min=excluded.grace_period_min, active=1, updated_at=CURRENT_TIMESTAMP
        `).run(goalId, targetRestId, scopeType, tableId, areaId, targetAmount, targetPerGuest, Number(d.threshold_red_pct ?? 50), Number(d.threshold_yellow_pct ?? 100), Number(d.grace_period_min ?? 15));

        invalidateRestaurantCache(targetRestId);
        return json(res, 201, { ok: true, id: goalId });
      } else if (kind === 'waiter') {
        await db.prepare(`
          INSERT INTO waiter_goals (id, restaurant_id, waiter_id, period_type, period_start, period_end, shift_name, category_id, product_id, target_amount, target_units, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(id, targetRestId, d.waiter_id, d.period_type || 'monthly', d.period_start, d.period_end, d.shift_name || null, d.category_id || null, d.product_id || null, Number(d.target_amount || 0), Number(d.target_units || 0));
      } else {
        await db.prepare(`
          INSERT INTO financial_goals (id, restaurant_id, period_type, period_start, period_end, shift_name, category_id, channel, target_amount, currency_code, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(id, targetRestId, d.period_type || 'monthly', d.period_start, d.period_end, d.shift_name || null, d.category_id || null, d.channel || null, Number(d.target_amount || 0), d.currency_code || 'PYG');
      }
      invalidateRestaurantCache(targetRestId);
      return json(res, 201, { ok: true, id });
    }
  }

  if (path === '/api/analytics/costs') {
    if (req.method === 'GET') {
      const access = await requireBiAccess(db, req, res, restaurantId, 'canViewCostsAndMargins');
      if (!access) return true;
      const entries = await db.prepare('SELECT * FROM financial_cost_entries WHERE restaurant_id=? ORDER BY created_at DESC').all(restaurantId);
      return json(res, 200, { entries });
    }
    if (req.method === 'POST') {
      const d = await body(req);
      const targetRestId = d.restaurant_id || restaurantId;
      const access = await requireBiAccess(db, req, res, targetRestId, 'canManageCosts');
      if (!access) return true;
      if (d.product_id && d.manual_unit_cost !== undefined) {
        const unitCost = Number(d.manual_unit_cost);
        await db.prepare('UPDATE products SET manual_unit_cost=?, cost_source=? WHERE id=? AND restaurant_id=?').run(unitCost, 'manual', d.product_id, targetRestId);
        await recordProductCostHistory(db, targetRestId, d.product_id, unitCost, 'manual', null, access.user.email);
        invalidateRestaurantCache(targetRestId);
        return json(res, 200, { ok: true });
      }
      const id = d.id || randomUUID();
      await db.prepare(`
        INSERT INTO financial_cost_entries (id, restaurant_id, cost_type, name, category, payment_method, rate_percent, fixed_amount, period_start, period_end, recurrence, active, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `).run(
        id, targetRestId, d.cost_type || 'fixed', d.name || 'Despesa', d.category || null,
        d.payment_method || null, Number(d.rate_percent || 0), Number(d.fixed_amount || 0),
        d.period_start || null, d.period_end || null, d.recurrence || 'monthly', d.notes || null
      );
      invalidateRestaurantCache(targetRestId);
      return json(res, 201, { ok: true, id });
    }
  }

  if (path === '/api/analytics/operating-sessions') {
    if (req.method === 'POST') {
      const d = await body(req);
      const targetRestId = d.restaurant_id || restaurantId;
      const access = await requireBiAccess(db, req, res, targetRestId);
      if (!access) return true;
      if (d.action === 'close' && d.session_id) {
        await db.prepare(`
          UPDATE restaurant_operating_sessions
          SET actual_close_at=?, pause_minutes=?, status='closed', updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND restaurant_id=?
        `).run(d.actual_close_at || new Date().toISOString(), Number(d.pause_minutes || 0), d.session_id, targetRestId);
        await recordAnalyticsEvent(db, { event_type: 'restaurant_closed', restaurant_id: targetRestId, occurred_at: d.actual_close_at || new Date().toISOString() });
        invalidateRestaurantCache(targetRestId);
        return json(res, 200, { ok: true });
      }
      const id = randomUUID();
      const openAt = d.actual_open_at || new Date().toISOString();
      await db.prepare(`
        INSERT INTO restaurant_operating_sessions (
          id, restaurant_id, operational_date, shift_name, scheduled_open_at, actual_open_at,
          scheduled_close_at, actual_close_at, pause_minutes, is_extraordinary, seat_capacity_override, status, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, targetRestId, d.operational_date || openAt.slice(0, 10), d.shift_name || 'principal',
        d.scheduled_open_at || null, openAt, d.scheduled_close_at || null, d.actual_close_at || null,
        Number(d.pause_minutes || 0), d.is_extraordinary ? 1 : 0, d.seat_capacity_override ?? null,
        d.actual_close_at ? 'closed' : 'open', d.notes || null
      );
      await recordAnalyticsEvent(db, { event_type: 'restaurant_opened', restaurant_id: targetRestId, occurred_at: openAt });
      invalidateRestaurantCache(targetRestId);
      return json(res, 201, { ok: true, id });
    }
  }

  if (path === '/api/analytics/table-sessions' && req.method === 'POST') {
    const d = await body(req);
    const targetRestId = d.restaurant_id || restaurantId;
    const access = await requireBiAccess(db, req, res, targetRestId);
    if (!access) return true;
    if (d.action === 'transfer') {
      const sess = await transferTableSession(db, { restaurantId: targetRestId, fromTableId: d.from_table_id, toTableId: d.to_table_id, reason: d.reason });
      return json(res, 200, { ok: true, session: sess });
    }
    if (d.action === 'merge') {
      const sess = await mergeTableSessions(db, { restaurantId: targetRestId, sourceTableId: d.source_table_id, targetTableId: d.target_table_id });
      return json(res, 200, { ok: true, session: sess });
    }
    const sess = await ensureActiveTableSession(db, {
      restaurantId: targetRestId,
      tableId: d.table_id,
      waiterId: d.waiter_id,
      waiterName: d.waiter_name,
      guestCount: d.guest_count,
      channel: d.channel || 'dine_in'
    });
    invalidateRestaurantCache(targetRestId);
    return json(res, 201, { ok: true, session: sess });
  }

  if (path === '/api/analytics/waiters-manage' && req.method === 'POST') {
    const d = await body(req);
    const targetRestId = d.restaurant_id || restaurantId;
    const access = await requireBiAccess(db, req, res, targetRestId, 'canManageWaitersAndCommissions');
    if (!access) return true;

    if (d.action === 'start_shift') {
      const id = randomUUID();
      const startedAt = d.started_at || new Date().toISOString();
      await db.prepare('INSERT INTO waiter_shifts (id, restaurant_id, waiter_id, shift_name, started_at) VALUES (?, ?, ?, ?, ?)').run(id, targetRestId, d.waiter_id, d.shift_name || 'principal', startedAt);
      await recordAnalyticsEvent(db, { event_type: 'waiter_shift_started', restaurant_id: targetRestId, waiter_id: d.waiter_id, occurred_at: startedAt });
      invalidateRestaurantCache(targetRestId);
      return json(res, 201, { ok: true, id });
    }
    if (d.action === 'end_shift' && d.shift_id) {
      const endedAt = d.ended_at || new Date().toISOString();
      const sh = await db.prepare('SELECT started_at, waiter_id FROM waiter_shifts WHERE id=? AND restaurant_id=?').get(d.shift_id, targetRestId);
      const mins = sh ? Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(sh.started_at)) / 60000)) : null;
      await db.prepare('UPDATE waiter_shifts SET ended_at=?, worked_minutes=? WHERE id=?').run(endedAt, mins, d.shift_id);
      if (sh) await recordAnalyticsEvent(db, { event_type: 'waiter_shift_completed', restaurant_id: targetRestId, waiter_id: sh.waiter_id, occurred_at: endedAt });
      invalidateRestaurantCache(targetRestId);
      return json(res, 200, { ok: true });
    }
    if (d.action === 'record_offer') {
      const id = randomUUID();
      await db.prepare(`
        INSERT INTO sales_offers (id, restaurant_id, table_session_id, order_id, waiter_id, offer_type, offered_product_id, accepted_product_id, outcome)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, targetRestId, d.table_session_id || null, d.order_id || null, d.waiter_id, d.offer_type || 'upsell', d.offered_product_id, d.accepted_product_id || null, d.outcome || 'presented');
      const evType = d.outcome === 'accepted' ? 'sales_offer_accepted' : (d.outcome === 'rejected' ? 'sales_offer_rejected' : 'sales_offer_presented');
      await recordAnalyticsEvent(db, { event_type: evType, restaurant_id: targetRestId, waiter_id: d.waiter_id, product_id: d.offered_product_id });
      invalidateRestaurantCache(targetRestId);
      return json(res, 201, { ok: true, id });
    }
    const waiter = await ensureWaiterRecord(db, targetRestId, d.name);
    if (waiter && (d.code !== undefined || d.default_commission_pct !== undefined)) {
      await db.prepare('UPDATE waiters SET code=COALESCE(?, code), default_commission_pct=COALESCE(?, default_commission_pct), updated_at=CURRENT_TIMESTAMP WHERE id=?')
        .run(d.code || null, d.default_commission_pct !== undefined ? Number(d.default_commission_pct) : null, waiter.id);
    }
    invalidateRestaurantCache(targetRestId);
    return json(res, 201, { ok: true, waiter: await db.prepare('SELECT * FROM waiters WHERE id=?').get(waiter.id) });
  }

  if (path === '/api/analytics/commissions' && req.method === 'POST') {
    const d = await body(req);
    const targetRestId = d.restaurant_id || restaurantId;
    const access = await requireBiAccess(db, req, res, targetRestId, 'canManageWaitersAndCommissions');
    if (!access) return true;
    if (d.action === 'approve_record' && d.record_id) {
      await db.prepare(`
        UPDATE commission_records SET status=?, approved_by=?, approved_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND restaurant_id=?
      `).run(d.status || 'approved', access.user.email, d.record_id, targetRestId);
      await logBiAudit(db, { restaurantId: targetRestId, userId: access.user.id, action: 'commission_status_change', resource: d.record_id, details: { status: d.status || 'approved' } });
      return json(res, 200, { ok: true });
    }
    const id = randomUUID();
    await db.prepare(`
      INSERT INTO commission_rules (id, restaurant_id, name, rule_type, base_type, category_id, product_id, rate_percent, fixed_amount, min_threshold, max_cap, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(id, targetRestId, d.name || 'Regra Comissão', d.rule_type || 'pct_eligible', d.base_type || 'net', d.category_id || null, d.product_id || null, Number(d.rate_percent || 0), Number(d.fixed_amount || 0), Number(d.min_threshold || 0), d.max_cap ?? null);
    invalidateRestaurantCache(targetRestId);
    return json(res, 201, { ok: true, id });
  }

  if (path === '/api/analytics/alerts' && (req.method === 'GET' || req.method === 'PUT')) {
    const targetRestId = restaurantId;
    const access = await requireBiAccess(db, req, res, targetRestId);
    if (!access) return true;
    if (req.method === 'GET') {
      const rules = await db.prepare('SELECT * FROM alert_rules WHERE restaurant_id=? ORDER BY module_key, rule_key').all(targetRestId);
      return json(res, 200, { rules });
    }
    const d = await body(req);
    await db.prepare(`
      UPDATE alert_rules SET threshold_value=?, enabled=?, severity=COALESCE(?, severity), updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND restaurant_id=?
    `).run(Number(d.threshold_value), d.enabled === false ? 0 : 1, d.severity || null, d.id, targetRestId);
    invalidateRestaurantCache(targetRestId);
    return json(res, 200, { ok: true });
  }

  if (path === '/api/analytics/feature-flags' && (req.method === 'GET' || req.method === 'PUT')) {
    const targetRestId = restaurantId;
    const access = await requireBiAccess(db, req, res, targetRestId, req.method === 'PUT' ? 'canManageFeatureFlags' : null);
    if (!access) return true;
    if (req.method === 'GET') {
      await seedRestaurantBiDefaults(db, targetRestId);
      const flags = await db.prepare('SELECT * FROM restaurant_feature_flags WHERE restaurant_id=?').all(targetRestId);
      return json(res, 200, { flags });
    }
    const d = await body(req);
    await db.prepare(`
      INSERT INTO restaurant_feature_flags (restaurant_id, module_key, enabled, plan_code, updated_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(restaurant_id, module_key) DO UPDATE SET enabled=excluded.enabled, plan_code=excluded.plan_code, updated_at=CURRENT_TIMESTAMP
    `).run(targetRestId, d.module_key, d.enabled ? 1 : 0, d.plan_code || 'pro');
    invalidateRestaurantCache(targetRestId);
    return json(res, 200, { ok: true });
  }

  return false;
}

async function loadFilterOptions(db, restaurantId) {
  const [areas, tables, waiters, categories, products] = await Promise.all([
    db.prepare('SELECT id, name FROM dining_areas WHERE restaurant_id=? AND active=1 ORDER BY name').all(restaurantId),
    db.prepare('SELECT id, table_code, area_id FROM restaurant_tables WHERE restaurant_id=? AND active=1 ORDER BY table_code').all(restaurantId),
    db.prepare('SELECT id, name FROM waiters WHERE restaurant_id=? AND active=1 ORDER BY name').all(restaurantId),
    db.prepare('SELECT id, name FROM product_categories WHERE restaurant_id=? AND active=1 ORDER BY sort_order, name').all(restaurantId),
    db.prepare('SELECT id, name, category_id FROM products WHERE restaurant_id=? AND active=1 ORDER BY name').all(restaurantId)
  ]);
  return { areas, tables, waiters, categories, products };
}
