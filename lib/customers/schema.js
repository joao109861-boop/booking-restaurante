/**
 * Schema da Área de Clientes / Identidade Multi-Papel.
 *
 * Identidade central: users.id  (user_id)
 * Perfis por papel (cada um com seu próprio _id):
 *   - customer_profiles.id  -> customer_id  (clientes que compram)
 *   - supplier_profiles.id  -> supplier_id  (fornecedores de produtos/serviços para restaurantes)
 *   - courier_profiles.id   -> courier_id   (entregadores que prestam serviço aos restaurantes)
 *   - restaurants.id        -> restaurant_id (já existente; vínculo user<->restaurante em restaurant_user_roles)
 *
 * Todas as instruções são idempotentes (CREATE TABLE IF NOT EXISTS / addColumnIfMissing).
 */

async function addColumnIfMissing(db, table, column, definition) {
  const cols = await db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.length) return;
  if (!cols.some(c => c.name === column)) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export async function initCustomerSchema(db) {
  // Colunas novas em tabelas existentes
  await addColumnIfMissing(db, 'users', 'first_name', 'TEXT');
  await addColumnIfMissing(db, 'users', 'last_name', 'TEXT');
  await addColumnIfMissing(db, 'users', 'phone', 'TEXT');
  await addColumnIfMissing(db, 'users', 'email_verified_at', 'TEXT');
  await addColumnIfMissing(db, 'auth_sessions', 'scope', "TEXT NOT NULL DEFAULT 'bi'");
  await addColumnIfMissing(db, 'reservations', 'customer_id', 'TEXT');

  await db.exec(`
CREATE TABLE IF NOT EXISTS customer_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  phone_e164 TEXT,
  whatsapp_opt_in INTEGER NOT NULL DEFAULT 0,
  lgpd_accepted_at TEXT NOT NULL,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  travel_mode_enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS supplier_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  company_name TEXT NOT NULL,
  tax_id TEXT,
  phone_e164 TEXT,
  city TEXT,
  country_code TEXT,
  categories TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','suspended')),
  lgpd_accepted_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS courier_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  phone_e164 TEXT,
  vehicle_type TEXT CHECK(vehicle_type IS NULL OR vehicle_type IN ('bike','motorcycle','car','on_foot','other')),
  city TEXT,
  country_code TEXT,
  availability TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','suspended')),
  lgpd_accepted_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS user_auth_factors (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  factor_type TEXT NOT NULL CHECK(factor_type IN ('passkey','face_recognition')),
  credential_id TEXT UNIQUE,
  public_key TEXT,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  device_label TEXT,
  provider_ref TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_auth_factors_user ON user_auth_factors(user_id);

CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  challenge TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('passkey_register','passkey_login')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS face_auth_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_face_challenges_expires ON face_auth_challenges(expires_at);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS customer_preferences (
  customer_id TEXT NOT NULL REFERENCES customer_profiles(id) ON DELETE CASCADE,
  pref_type TEXT NOT NULL CHECK(pref_type IN ('cuisine','dietary','price_range','channel')),
  pref_value TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'explicit',
  weight REAL NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(customer_id, pref_type, pref_value)
);

CREATE TABLE IF NOT EXISTS customer_locations (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customer_profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('home','travel','frequented')),
  label TEXT,
  city TEXT,
  administrative_area TEXT,
  country_code TEXT,
  lat REAL,
  lng REAL,
  starts_on TEXT,
  ends_on TEXT,
  visit_count INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_customer_locations_cust ON customer_locations(customer_id, kind);

CREATE TABLE IF NOT EXISTS customer_favorites (
  customer_id TEXT NOT NULL REFERENCES customer_profiles(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(customer_id, restaurant_id)
);

CREATE TABLE IF NOT EXISTS customer_metrics (
  customer_id TEXT PRIMARY KEY REFERENCES customer_profiles(id) ON DELETE CASCADE,
  logins_count INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  reservations_count INTEGER NOT NULL DEFAULT 0,
  checkins_count INTEGER NOT NULL DEFAULT 0,
  no_show_count INTEGER NOT NULL DEFAULT 0,
  restaurants_visited INTEGER NOT NULL DEFAULT 0,
  favorites_count INTEGER NOT NULL DEFAULT 0,
  last_reservation_at TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS customer_notifications (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customer_profiles(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK(channel IN ('in_app','email','whatsapp','push')),
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link_url TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sent','failed','read')),
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_customer_notifications_cust ON customer_notifications(customer_id, created_at);

CREATE TABLE IF NOT EXISTS customer_email_logs (
  id TEXT PRIMARY KEY,
  customer_id TEXT REFERENCES customer_profiles(id) ON DELETE SET NULL,
  user_id TEXT,
  to_email TEXT NOT NULL,
  template_key TEXT NOT NULL,
  subject TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_message_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('logged','sent','failed')),
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_customer_email_logs_cust ON customer_email_logs(customer_id, created_at);

CREATE TABLE IF NOT EXISTS customer_push_subscriptions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customer_profiles(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS customer_rate_limits (
  client_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS restaurant_applications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_name TEXT NOT NULL,
  legal_name TEXT,
  cuisine_name TEXT,
  phone TEXT,
  city TEXT NOT NULL,
  neighborhood TEXT,
  address TEXT NOT NULL,
  description TEXT,
  confirmation_video_url TEXT NOT NULL,
  confirmation_video_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  review_notes TEXT,
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  approved_restaurant_id TEXT REFERENCES restaurants(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_rest_apps_user ON restaurant_applications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rest_apps_status ON restaurant_applications(status, created_at DESC);
`);

  await db.exec('CREATE INDEX IF NOT EXISTS idx_reservations_customer ON reservations(customer_id)');
  await db.exec('CREATE INDEX IF NOT EXISTS idx_auth_sessions_scope ON auth_sessions(scope)');

  // Garante que contas Master configuradas (incluindo joao.109861@gmail.com) tenham role_global='platform_admin'
  const extraMasters = String(process.env.MASTER_EMAILS || '')
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(Boolean);
  const masterEmails = [...new Set(['joao.109861@gmail.com', ...extraMasters])];
  for (const email of masterEmails) {
    await db.prepare("UPDATE users SET role_global='platform_admin', active=1, updated_at=CURRENT_TIMESTAMP WHERE lower(email)=?")
      .run(email);
  }
}
