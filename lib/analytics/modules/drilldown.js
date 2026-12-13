/**
 * Drill-down paginado dos registros reais que compõem cada indicador,
 * sempre isolado por restaurant_id e respeitando permissões do usuário.
 */
export async function getAnalyticsDrilldown(db, restaurantId, filters, { metric, entityId = null, page = 1, pageSize = 25 }, perms = {}) {
  const limit = Math.min(100, Math.max(1, Number(pageSize || 25)));
  const offset = (Math.max(1, Number(page || 1)) - 1) * limit;

  switch (metric) {
    case 'financial_sales':
    case 'financial_cancellations':
    case 'financial_discounts': {
      const whereExtra = metric === 'financial_cancellations'
        ? "AND (s.status = 'cancelled' OR s.cancelled_amount > 0)"
        : (metric === 'financial_discounts' ? 'AND s.discount_amount > 0' : "AND s.status != 'cancelled'");
      const rows = await db.prepare(`
        SELECT s.id, s.order_id, s.operational_date, s.recognized_at, s.channel,
               t.table_code, w.name AS waiter_name,
               s.gross_amount, s.discount_amount, s.cancelled_amount, s.refunded_amount,
               s.net_amount, s.received_amount, s.receivable_amount,
               ${perms.canViewCostsAndMargins ? 's.cmv_amount, s.cmv_source,' : ''}
               s.status
        FROM sales_financial_snapshots s
        LEFT JOIN restaurant_tables t ON t.id = s.table_id
        LEFT JOIN waiters w ON w.id = s.waiter_id
        WHERE s.restaurant_id = ?
          AND s.operational_date BETWEEN ? AND ?
          ${whereExtra}
        ORDER BY s.recognized_at DESC
        LIMIT ? OFFSET ?
      `).all(restaurantId, filters.startDate, filters.endDate, limit, offset);
      return { metric, page, pageSize: limit, rows };
    }

    case 'table_sessions': {
      const tableFilter = entityId ? 'AND ts.table_id = ?' : '';
      const args = entityId
        ? [restaurantId, filters.startDate, filters.endDate, entityId, limit, offset]
        : [restaurantId, filters.startDate, filters.endDate, limit, offset];
      const rows = await db.prepare(`
        SELECT ts.id, t.table_code, ts.waiter_name, ts.channel, ts.guest_count,
               ts.occupied_at, ts.first_order_at, ts.bill_requested_at, ts.paid_at, ts.departed_at,
               ts.status, ts.target_amount
        FROM table_sessions ts
        JOIN restaurant_tables t ON t.id = ts.table_id
        WHERE ts.restaurant_id = ?
          AND substr(ts.occupied_at,1,10) BETWEEN ? AND ?
          ${tableFilter}
        ORDER BY ts.occupied_at DESC
        LIMIT ? OFFSET ?
      `).all(...args);
      return { metric, page, pageSize: limit, rows };
    }

    case 'waiter_sales': {
      const targetWaiter = perms.onlyOwnWaiter && perms.waiter_id ? perms.waiter_id : entityId;
      const waiterFilter = targetWaiter ? 'AND wsa.waiter_id = ?' : '';
      const args = targetWaiter
        ? [restaurantId, filters.startDate, filters.endDate, targetWaiter, limit, offset]
        : [restaurantId, filters.startDate, filters.endDate, limit, offset];
      const rows = await db.prepare(`
        SELECT w.name AS waiter_name, s.operational_date, s.recognized_at, t.table_code,
               wsa.role_type, wsa.share_ratio, wsa.attributed_gross_amount, wsa.attributed_net_amount
        FROM waiter_sales_attributions wsa
        JOIN waiters w ON w.id = wsa.waiter_id
        JOIN sales_financial_snapshots s ON s.id = wsa.snapshot_id
        LEFT JOIN restaurant_tables t ON t.id = s.table_id
        WHERE wsa.restaurant_id = ?
          AND s.operational_date BETWEEN ? AND ?
          ${waiterFilter}
        ORDER BY s.recognized_at DESC
        LIMIT ? OFFSET ?
      `).all(...args);
      return { metric, page, pageSize: limit, rows };
    }

    case 'reservations':
    case 'reservations_noshow': {
      const extra = metric === 'reservations_noshow' ? "AND r.status = 'no_show'" : '';
      const rows = await db.prepare(`
        SELECT r.id, r.customer_name, r.reservation_date, r.reservation_time,
               r.adults_count, r.children_count, r.status, r.checked_in_at, r.deposit_status, r.deposit_amount
        FROM reservations r
        WHERE r.restaurant_id = ?
          AND r.reservation_date BETWEEN ? AND ?
          ${extra}
        ORDER BY r.reservation_date DESC, r.reservation_time DESC
        LIMIT ? OFFSET ?
      `).all(restaurantId, filters.startDate, filters.endDate, limit, offset);
      return { metric, page, pageSize: limit, rows };
    }

    case 'table_reservations': {
      const tableFilter = entityId ? 'AND rt.table_id = ?' : '';
      const args = entityId
        ? [restaurantId, filters.startDate, filters.endDate, entityId, limit, offset]
        : [restaurantId, filters.startDate, filters.endDate, limit, offset];
      const rows = await db.prepare(`
        SELECT r.id, t.table_code, r.customer_name, r.reservation_date, r.reservation_time,
               r.adults_count, r.children_count, r.status, r.checked_in_at, r.deposit_status, r.deposit_amount
        FROM reservation_tables rt
        JOIN reservations r ON r.id = rt.reservation_id
        JOIN restaurant_tables t ON t.id = rt.table_id
        WHERE r.restaurant_id = ?
          AND r.reservation_date BETWEEN ? AND ?
          ${tableFilter}
        ORDER BY r.reservation_date DESC, r.reservation_time DESC
        LIMIT ? OFFSET ?
      `).all(...args);
      return { metric, page, pageSize: limit, rows };
    }

    case 'digital_events': {
      const rows = await db.prepare(`
        SELECT id, event_type, session_id, source, product_id, occurred_at, metadata_json
        FROM analytics_events
        WHERE restaurant_id = ?
          AND substr(occurred_at,1,10) BETWEEN ? AND ?
        ORDER BY occurred_at DESC
        LIMIT ? OFFSET ?
      `).all(restaurantId, filters.startDate, filters.endDate, limit, offset);
      return { metric, page, pageSize: limit, rows };
    }

    case 'menu_products': {
      const prodFilter = entityId ? 'AND oi.product_id = ?' : '';
      const args = entityId
        ? [restaurantId, filters.startDate, filters.endDate, entityId, limit, offset]
        : [restaurantId, filters.startDate, filters.endDate, limit, offset];
      const rows = await db.prepare(`
        SELECT p.name AS product_name, o.created_at, o.status AS order_status,
               oi.quantity, oi.unit_price, oi.discount_amount
               ${perms.canViewCostsAndMargins ? ', oi.unit_cost_snapshot, oi.cost_source_snapshot' : ''}
        FROM table_order_items oi
        JOIN table_orders o ON o.id = oi.order_id
        JOIN products p ON p.id = oi.product_id
        WHERE o.restaurant_id = ?
          AND substr(o.created_at,1,10) BETWEEN ? AND ?
          ${prodFilter}
        ORDER BY o.created_at DESC
        LIMIT ? OFFSET ?
      `).all(...args);
      return { metric, page, pageSize: limit, rows };
    }

    default:
      return { metric, page, pageSize: limit, rows: [] };
  }
}
