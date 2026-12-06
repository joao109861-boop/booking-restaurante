import { randomUUID, scryptSync, randomBytes } from 'node:crypto';

export const BI_CURRENT_MODULES = [
  'financial',
  'tables',
  'waiters',
  'reservations',
  'digital',
  'menu'
];

export const BI_FUTURE_MODULES = [
  'kds_analytics',
  'supply_intelligence',
  'customer_analytics',
  'marketing_analytics',
  'ai_agents'
];

export const DEFAULT_ALERT_RULES = [
  {
    rule_key: 'revenue_below_goal',
    title: 'Faturamento abaixo da meta diária',
    module_key: 'financial',
    metric_code: 'FIN_GOAL_PCT',
    operator: 'lt',
    threshold_value: 70,
    severity: 'warning'
  },
  {
    rule_key: 'reservation_conversion_drop',
    title: 'Queda na conversão de reservas',
    module_key: 'reservations',
    metric_code: 'RES_VISIT_TO_RESERVATION_PCT',
    operator: 'lt',
    threshold_value: 5,
    severity: 'warning'
  },
  {
    rule_key: 'high_no_show_rate',
    title: 'Aumento na taxa de No-Show',
    module_key: 'reservations',
    metric_code: 'RES_NOSHOW_RATE_PCT',
    operator: 'gt',
    threshold_value: 15,
    severity: 'critical'
  },
  {
    rule_key: 'table_waiting_first_order',
    title: 'Mesa aguardando primeiro pedido',
    module_key: 'tables',
    metric_code: 'TBL_WAIT_FIRST_ORDER_MIN',
    operator: 'gt',
    threshold_value: 15,
    severity: 'warning'
  },
  {
    rule_key: 'table_waiting_bill',
    title: 'Mesa aguardando fechamento da conta',
    module_key: 'tables',
    metric_code: 'TBL_WAIT_BILL_MIN',
    operator: 'gt',
    threshold_value: 12,
    severity: 'critical'
  },
  {
    rule_key: 'product_high_views_low_conv',
    title: 'Produto com alta visualização e baixa conversão',
    module_key: 'menu',
    metric_code: 'MENU_VIEW_TO_BUY_PCT',
    operator: 'lt',
    threshold_value: 4,
    severity: 'info'
  },
  {
    rule_key: 'product_low_margin',
    title: 'Produto com margem abaixo do limite',
    module_key: 'menu',
    metric_code: 'MENU_CONTRIB_MARGIN_PCT',
    operator: 'lt',
    threshold_value: 30,
    severity: 'warning'
  },
  {
    rule_key: 'waiter_below_goal',
    title: 'Garçom abaixo da meta comercial',
    module_key: 'waiters',
    metric_code: 'WTR_GOAL_PCT',
    operator: 'lt',
    threshold_value: 65,
    severity: 'info'
  }
];

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

async function addColumnIfMissing(db, table, column, definition) {
  const cols = await db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some(c => c.name === column)) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export async function seedRestaurantBiDefaults(db, restaurantId) {
  if (!restaurantId) return;
  for (const mod of BI_CURRENT_MODULES) {
    await db.prepare(`
      INSERT OR IGNORE INTO restaurant_feature_flags (restaurant_id, module_key, enabled, plan_code)
      VALUES (?, ?, 1, 'pro')
    `).run(restaurantId, mod);
  }
  for (const mod of BI_FUTURE_MODULES) {
    await db.prepare(`
      INSERT OR IGNORE INTO restaurant_feature_flags (restaurant_id, module_key, enabled, plan_code)
      VALUES (?, ?, 0, 'future')
    `).run(restaurantId, mod);
  }
  for (const rule of DEFAULT_ALERT_RULES) {
    await db.prepare(`
      INSERT OR IGNORE INTO alert_rules (id, restaurant_id, rule_key, title, module_key, metric_code, operator, threshold_value, severity, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      randomUUID(),
      restaurantId,
      rule.rule_key,
      rule.title,
      rule.module_key,
      rule.metric_code,
      rule.operator,
      rule.threshold_value,
      rule.severity
    );
  }
}

export async function initAnalyticsSchema(db) {
  await db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role_global TEXT NOT NULL DEFAULT 'user' CHECK(role_global IN ('platform_admin','user')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS restaurant_user_roles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('owner','manager','financial','waiter','platform_admin')),
  waiter_id TEXT,
  permissions_json TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, restaurant_id)
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bi_audit_logs (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT,
  user_id TEXT,
  action TEXT NOT NULL,
  resource TEXT NOT NULL,
  details_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS restaurant_feature_flags (
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  module_key TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  plan_code TEXT NOT NULL DEFAULT 'pro',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(restaurant_id, module_key)
);

CREATE TABLE IF NOT EXISTS analytics_sessions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT REFERENCES restaurants(id) ON DELETE CASCADE,
  anonymous_id TEXT NOT NULL,
  user_id TEXT,
  source TEXT NOT NULL DEFAULT 'direct',
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  referrer TEXT,
  region TEXT,
  started_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER NOT NULL DEFAULT 1,
  has_interaction INTEGER NOT NULL DEFAULT 0,
  is_returning INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS analytics_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  restaurant_id TEXT REFERENCES restaurants(id) ON DELETE CASCADE,
  user_id TEXT,
  anonymous_id TEXT,
  session_id TEXT,
  reservation_id TEXT,
  table_id TEXT,
  table_session_id TEXT,
  waiter_id TEXT,
  order_id TEXT,
  order_item_id TEXT,
  product_id TEXT,
  category_id TEXT,
  campaign_id TEXT,
  source TEXT,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key TEXT,
  metadata_json TEXT
);

CREATE TABLE IF NOT EXISTS restaurant_operating_sessions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  operational_date TEXT NOT NULL,
  shift_name TEXT NOT NULL DEFAULT 'principal',
  scheduled_open_at TEXT,
  actual_open_at TEXT NOT NULL,
  scheduled_close_at TEXT,
  actual_close_at TEXT,
  pause_minutes INTEGER NOT NULL DEFAULT 0,
  is_extraordinary INTEGER NOT NULL DEFAULT 0,
  seat_capacity_override INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','paused','closed')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS waiters (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  email TEXT,
  phone TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  default_commission_pct REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(restaurant_id, name)
);

CREATE TABLE IF NOT EXISTS waiter_shifts (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  waiter_id TEXT NOT NULL REFERENCES waiters(id) ON DELETE CASCADE,
  shift_name TEXT NOT NULL DEFAULT 'principal',
  started_at TEXT NOT NULL,
  ended_at TEXT,
  worked_minutes INTEGER,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS table_sessions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  merged_into_session_id TEXT,
  transferred_from_table_id TEXT,
  reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
  waiter_id TEXT REFERENCES waiters(id) ON DELETE SET NULL,
  waiter_name TEXT,
  channel TEXT NOT NULL DEFAULT 'dine_in' CHECK(channel IN ('dine_in','reservation','delivery','takeout')),
  guest_count INTEGER NOT NULL DEFAULT 1,
  arrived_at TEXT,
  occupied_at TEXT NOT NULL,
  first_order_at TEXT,
  last_order_at TEXT,
  bill_requested_at TEXT,
  paid_at TEXT,
  departed_at TEXT,
  cleaning_started_at TEXT,
  cleaning_completed_at TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','bill_requested','paid','cleaning','closed','merged','transferred')),
  target_amount REAL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS table_goals (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  scope_type TEXT NOT NULL DEFAULT 'default' CHECK(scope_type IN ('table','area','shift','weekday','per_guest','capacity','default','service_type')),
  table_id TEXT,
  area_id TEXT,
  shift_name TEXT,
  weekday INTEGER,
  service_type TEXT,
  target_amount REAL,
  target_per_guest REAL,
  threshold_red_pct REAL NOT NULL DEFAULT 50,
  threshold_yellow_pct REAL NOT NULL DEFAULT 100,
  grace_period_min INTEGER NOT NULL DEFAULT 15,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sales_financial_snapshots (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  order_id TEXT UNIQUE,
  table_session_id TEXT,
  table_id TEXT,
  reservation_id TEXT,
  waiter_id TEXT,
  channel TEXT NOT NULL DEFAULT 'dine_in',
  operational_date TEXT NOT NULL,
  recognized_at TEXT NOT NULL,
  currency_code TEXT NOT NULL DEFAULT 'PYG',
  gross_amount REAL NOT NULL DEFAULT 0,
  discount_amount REAL NOT NULL DEFAULT 0,
  cancelled_amount REAL NOT NULL DEFAULT 0,
  refunded_amount REAL NOT NULL DEFAULT 0,
  net_amount REAL NOT NULL DEFAULT 0,
  tip_amount REAL NOT NULL DEFAULT 0,
  service_fee_amount REAL NOT NULL DEFAULT 0,
  tax_amount REAL NOT NULL DEFAULT 0,
  payment_fee_amount REAL NOT NULL DEFAULT 0,
  cmv_amount REAL,
  cmv_source TEXT NOT NULL DEFAULT 'unavailable' CHECK(cmv_source IN ('recipe','manual','mixed','unavailable')),
  received_amount REAL NOT NULL DEFAULT 0,
  receivable_amount REAL NOT NULL DEFAULT 0,
  payment_methods_json TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','recognized','partially_paid','paid','cancelled','refunded')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS financial_cost_entries (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  cost_type TEXT NOT NULL CHECK(cost_type IN ('fixed','variable_expense','payment_fee_rule')),
  name TEXT NOT NULL,
  category TEXT,
  payment_method TEXT,
  rate_percent REAL DEFAULT 0,
  fixed_amount REAL DEFAULT 0,
  period_start TEXT,
  period_end TEXT,
  recurrence TEXT DEFAULT 'monthly' CHECK(recurrence IN ('once','daily','weekly','monthly','annual')),
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS financial_goals (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  period_type TEXT NOT NULL CHECK(period_type IN ('daily','weekly','monthly','annual')),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  shift_name TEXT,
  category_id TEXT,
  channel TEXT,
  target_amount REAL NOT NULL CHECK(target_amount >= 0),
  currency_code TEXT NOT NULL DEFAULT 'PYG',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS product_price_history (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  price REAL NOT NULL,
  currency_code TEXT NOT NULL DEFAULT 'PYG',
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  changed_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS product_cost_history (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  unit_cost REAL NOT NULL,
  cost_source TEXT NOT NULL DEFAULT 'recipe' CHECK(cost_source IN ('recipe','manual')),
  recipe_snapshot_json TEXT,
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  changed_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS waiter_sales_attributions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  snapshot_id TEXT NOT NULL REFERENCES sales_financial_snapshots(id) ON DELETE CASCADE,
  order_id TEXT,
  table_session_id TEXT,
  waiter_id TEXT NOT NULL REFERENCES waiters(id) ON DELETE CASCADE,
  role_type TEXT NOT NULL DEFAULT 'table_owner' CHECK(role_type IN ('table_owner','order_creator','upsell_seller','shared')),
  share_ratio REAL NOT NULL DEFAULT 1.0 CHECK(share_ratio > 0 AND share_ratio <= 1.0),
  attributed_net_amount REAL NOT NULL DEFAULT 0,
  attributed_gross_amount REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS waiter_goals (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  waiter_id TEXT NOT NULL REFERENCES waiters(id) ON DELETE CASCADE,
  period_type TEXT NOT NULL DEFAULT 'monthly',
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  shift_name TEXT,
  category_id TEXT,
  product_id TEXT,
  campaign_id TEXT,
  target_amount REAL NOT NULL DEFAULT 0,
  target_units INTEGER DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS commission_rules (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  rule_type TEXT NOT NULL CHECK(rule_type IN ('pct_eligible','pct_category','per_product','per_unit','goal_bonus','campaign_bonus','team_bonus')),
  base_type TEXT NOT NULL DEFAULT 'net' CHECK(base_type IN ('net','gross')),
  category_id TEXT,
  product_id TEXT,
  rate_percent REAL NOT NULL DEFAULT 0,
  fixed_amount REAL NOT NULL DEFAULT 0,
  min_threshold REAL NOT NULL DEFAULT 0,
  max_cap REAL,
  deduct_discounts INTEGER NOT NULL DEFAULT 1,
  deduct_cancellations INTEGER NOT NULL DEFAULT 1,
  split_mode TEXT NOT NULL DEFAULT 'proportional' CHECK(split_mode IN ('proportional','primary_only','equal')),
  valid_from TEXT,
  valid_to TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS commission_records (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  waiter_id TEXT NOT NULL REFERENCES waiters(id) ON DELETE CASCADE,
  rule_id TEXT REFERENCES commission_rules(id) ON DELETE SET NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  eligible_sales_amount REAL NOT NULL DEFAULT 0,
  calculated_amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'estimated' CHECK(status IN ('estimated','accrued','approved','paid')),
  audit_trail_json TEXT,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sales_offers (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_session_id TEXT,
  order_id TEXT,
  waiter_id TEXT REFERENCES waiters(id) ON DELETE SET NULL,
  offer_type TEXT NOT NULL CHECK(offer_type IN ('upsell','cross_sell')),
  offered_product_id TEXT NOT NULL,
  accepted_product_id TEXT,
  outcome TEXT NOT NULL DEFAULT 'presented' CHECK(outcome IN ('presented','accepted','rejected')),
  occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reservation_waitlist (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  customer_name TEXT NOT NULL,
  customer_phone TEXT,
  party_size INTEGER NOT NULL DEFAULT 2,
  requested_date TEXT NOT NULL,
  requested_time TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','seated','cancelled','expired')),
  joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  seated_at TEXT,
  reservation_id TEXT,
  table_session_id TEXT
);

CREATE TABLE IF NOT EXISTS product_ratings (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  product_id TEXT REFERENCES products(id) ON DELETE CASCADE,
  order_id TEXT,
  table_session_id TEXT,
  waiter_id TEXT,
  rating REAL NOT NULL CHECK(rating BETWEEN 1 AND 5),
  service_rating REAL CHECK(service_rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS alert_rules (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  rule_key TEXT NOT NULL,
  title TEXT NOT NULL,
  module_key TEXT NOT NULL,
  metric_code TEXT NOT NULL,
  operator TEXT NOT NULL CHECK(operator IN ('lt','lte','gt','gte','eq')),
  threshold_value REAL NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning' CHECK(severity IN ('info','warning','critical')),
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(restaurant_id, rule_key)
);

CREATE TABLE IF NOT EXISTS analytics_daily_aggregates (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  metric_date TEXT NOT NULL,
  dimension_type TEXT NOT NULL,
  dimension_id TEXT NOT NULL DEFAULT '',
  metrics_json TEXT NOT NULL,
  computed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(restaurant_id, metric_date, dimension_type, dimension_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_analytics_events_idem
  ON analytics_events(restaurant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_analytics_events_rest_type_time
  ON analytics_events(restaurant_id, event_type, occurred_at);
CREATE INDEX IF NOT EXISTS idx_analytics_events_prod
  ON analytics_events(restaurant_id, product_id, event_type, occurred_at);
CREATE INDEX IF NOT EXISTS idx_analytics_events_session
  ON analytics_events(restaurant_id, session_id);
CREATE INDEX IF NOT EXISTS idx_analytics_sessions_rest
  ON analytics_sessions(restaurant_id, started_at, anonymous_id);
CREATE INDEX IF NOT EXISTS idx_table_sessions_rest
  ON table_sessions(restaurant_id, status, occupied_at);
CREATE INDEX IF NOT EXISTS idx_table_sessions_table
  ON table_sessions(table_id, status);
CREATE INDEX IF NOT EXISTS idx_snapshots_rest_date
  ON sales_financial_snapshots(restaurant_id, operational_date, status);
CREATE INDEX IF NOT EXISTS idx_waiter_attr_rest
  ON waiter_sales_attributions(restaurant_id, waiter_id, snapshot_id);
CREATE INDEX IF NOT EXISTS idx_operating_sessions_rest
  ON restaurant_operating_sessions(restaurant_id, operational_date);
CREATE INDEX IF NOT EXISTS idx_price_history_prod
  ON product_price_history(product_id, effective_from);
CREATE INDEX IF NOT EXISTS idx_cost_history_prod
  ON product_cost_history(product_id, effective_from);
CREATE INDEX IF NOT EXISTS idx_bi_audit_rest
  ON bi_audit_logs(restaurant_id, created_at);
`);

  await addColumnIfMissing(db, 'products', 'manual_unit_cost', 'REAL');
  await addColumnIfMissing(db, 'products', 'cost_source', 'TEXT');

  await addColumnIfMissing(db, 'table_orders', 'table_session_id', 'TEXT');
  await addColumnIfMissing(db, 'table_orders', 'waiter_id', 'TEXT');
  await addColumnIfMissing(db, 'table_orders', 'channel', "TEXT DEFAULT 'dine_in'");
  await addColumnIfMissing(db, 'table_orders', 'discount_amount', 'REAL DEFAULT 0');
  await addColumnIfMissing(db, 'table_orders', 'service_fee_amount', 'REAL DEFAULT 0');
  await addColumnIfMissing(db, 'table_orders', 'tip_amount', 'REAL DEFAULT 0');
  await addColumnIfMissing(db, 'table_orders', 'tax_amount', 'REAL DEFAULT 0');
  await addColumnIfMissing(db, 'table_orders', 'cancelled_reason', 'TEXT');
  await addColumnIfMissing(db, 'table_orders', 'error_attributed_waiter_id', 'TEXT');

  await addColumnIfMissing(db, 'table_order_items', 'unit_cost_snapshot', 'REAL');
  await addColumnIfMissing(db, 'table_order_items', 'cost_source_snapshot', 'TEXT');
  await addColumnIfMissing(db, 'table_order_items', 'discount_amount', 'REAL DEFAULT 0');
  await addColumnIfMissing(db, 'table_order_items', 'cancelled_at', 'TEXT');
  await addColumnIfMissing(db, 'table_order_items', 'cancel_reason', 'TEXT');
  await addColumnIfMissing(db, 'table_order_items', 'cancelled_by_waiter_id', 'TEXT');

  await addColumnIfMissing(db, 'table_payments', 'table_session_id', 'TEXT');
  await addColumnIfMissing(db, 'table_payments', 'refunded_amount', 'REAL DEFAULT 0');
  await addColumnIfMissing(db, 'table_payments', 'tip_amount', 'REAL DEFAULT 0');
  await addColumnIfMissing(db, 'table_payments', 'payment_fee_amount', 'REAL DEFAULT 0');
  await addColumnIfMissing(db, 'table_payments', 'status', "TEXT DEFAULT 'paid'");

  await addColumnIfMissing(db, 'reservations', 'checked_in_at', 'TEXT');
  await addColumnIfMissing(db, 'reservations', 'rescheduled_count', 'INTEGER DEFAULT 0');
  await addColumnIfMissing(db, 'reservations', 'rejected_reason', 'TEXT');
  await addColumnIfMissing(db, 'reservations', 'session_id', 'TEXT');
  await addColumnIfMissing(db, 'reservations', 'channel', "TEXT DEFAULT 'online'");

  await addColumnIfMissing(db, 'waiter_calls', 'table_session_id', 'TEXT');
  await addColumnIfMissing(db, 'waiter_calls', 'waiter_id', 'TEXT');

  // Seed default platform_admin user only if users table is empty
  const userCount = (await db.prepare('SELECT COUNT(*) AS c FROM users').get())?.c || 0;
  if (userCount === 0) {
    const adminEmail = (process.env.BI_ADMIN_EMAIL || 'admin@bookingrestaurantes.local').trim().toLowerCase();
    const adminPass = process.env.BI_ADMIN_PASSWORD || 'BookingBI@2026';
    await db.prepare(`
      INSERT INTO users (id, name, email, password_hash, role_global, active)
      VALUES (?, ?, ?, ?, 'platform_admin', 1)
    `).run(randomUUID(), 'Administrador Plataforma', adminEmail, hashPassword(adminPass));
  }

  // Seed feature flags and default alert rules for all existing restaurants
  const restaurants = await db.prepare('SELECT id FROM restaurants').all();
  for (const r of restaurants) {
    await seedRestaurantBiDefaults(db, r.id);
  }
}
