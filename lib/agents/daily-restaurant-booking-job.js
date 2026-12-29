import { randomInt, randomUUID } from 'node:crypto';
import { createDatabase } from '../../db-adapter.js';
import { evaluateAgentGate } from './agent-control.js';
import { getAsuncionDateKey } from './daily-restaurant-job.js';

export const DEFAULT_BOOKING_BASE_URL = 'https://restaurante-eight-kappa.vercel.app';
export const DEFAULT_BOOKING_USER_PASSWORD = 'xxxxxxxx';
export const DEFAULT_DAILY_BOOKING_USERS = 2;
export const MAX_BOOKING_AGENT_USERS = 50;

export const BR_CUSTOMER_NAME_POOL = {
  firstNames: [
    'Lucas', 'Mariana', 'Rafael', 'Camila', 'Bruno', 'Juliana',
    'Gustavo', 'Larissa', 'Felipe', 'Beatriz', 'Thiago', 'Amanda',
    'Rodrigo', 'Letícia', 'Matheus', 'Fernanda', 'Vinícius', 'Carolina',
    'Diego', 'Patrícia', 'Henrique', 'Gabriela', 'Eduardo', 'Natália',
    'Caio', 'Aline', 'André', 'Renata', 'Pedro', 'Vitória',
    'Gabriel', 'Isabela', 'Leonardo', 'Brígida', 'Daniel', 'Bianca',
    'Marcelo', 'Clara', 'João', 'Laura', 'Guilherme', 'Sofia',
    'Vitor', 'Lívia', 'Arthur', 'Helena'
  ],
  lastNames: [
    'Almeida', 'Costa', 'Ferreira', 'Oliveira', 'Pereira', 'Rodrigues',
    'Martins', 'Rocha', 'Ribeiro', 'Carvalho', 'Souza', 'Mendes',
    'Barbosa', 'Cardoso', 'Teixeira', 'Moreira', 'Nogueira', 'Azevedo',
    'Freitas', 'Duarte', 'Cavalcante', 'Batista', 'Pinto', 'Correia',
    'Monteiro', 'Gonçalves', 'Araújo', 'Silveira', 'Lima', 'Santos',
    'Gomes', 'Lopes', 'Dias', 'Nascimento', 'Vieira', 'Castro',
    'Campos', 'Farias'
  ]
};

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeBaseUrl(rawUrl) {
  const cleaned = String(rawUrl || DEFAULT_BOOKING_BASE_URL).trim();
  return cleaned.replace(/\/+$/, '') || DEFAULT_BOOKING_BASE_URL;
}

async function tableExists(db, tableName) {
  const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tableName);
  return Boolean(row);
}

export function slugifyNamePart(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function generateBrazilianBookingUser(existingEmails = new Set()) {
  const { firstNames, lastNames } = BR_CUSTOMER_NAME_POOL;
  const maxAttempts = 50;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const firstName = firstNames[randomInt(0, firstNames.length)];
    const lastName = lastNames[randomInt(0, lastNames.length)];
    const suffix = randomInt(1000, 10000);
    const email = `${slugifyNamePart(firstName)}.${slugifyNamePart(lastName)}.${suffix}@example.com`;
    if (existingEmails.has(email)) continue;

    return {
      firstName,
      lastName,
      email,
      password: DEFAULT_BOOKING_USER_PASSWORD,
      lgpdAccepted: true,
      marketingOptIn: true
    };
  }

  throw new Error('Não foi possível gerar um e-mail fictício único após múltiplas tentativas.');
}

export async function ensureBookingAgentUsersTable(db) {
  await db.exec(`CREATE TABLE IF NOT EXISTS booking_agent_users (
    id TEXT PRIMARY KEY,
    run_date TEXT NOT NULL,
    slot_number INTEGER,
    execution_id TEXT,
    user_id TEXT,
    customer_id TEXT,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    base_url TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ok',
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`);
  await db.exec('CREATE INDEX IF NOT EXISTS idx_booking_agent_users_run_date ON booking_agent_users(run_date);');
  await db.exec('CREATE INDEX IF NOT EXISTS idx_booking_agent_users_execution_id ON booking_agent_users(execution_id);');
}

export async function fetchWithTimeout(fetchFn, url, init = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timeout após ${timeoutMs}ms ao acessar ${url}`));
  }, timeoutMs);

  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function visitPrincipalPage(baseUrl, { fetchFn = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const normalized = normalizeBaseUrl(baseUrl);
  const url = `${normalized}/principal.html`;
  const res = await fetchWithTimeout(fetchFn, url, {
    method: 'GET',
    headers: { Accept: 'text/html' }
  }, timeoutMs);

  if (!res.ok) {
    throw new Error(`Falha ao acessar ${url}: HTTP ${res.status}`);
  }

  return { url, status: res.status };
}

export async function registerCustomerViaApi(baseUrl, user, { fetchFn = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const normalized = normalizeBaseUrl(baseUrl);
  const url = `${normalized}/api/customer/auth/register`;
  const res = await fetchWithTimeout(fetchFn, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      first_name: user.firstName,
      last_name: user.lastName,
      email: user.email,
      password: user.password,
      lgpd_accepted: true,
      marketing_opt_in: true
    })
  }, timeoutMs);

  const data = await res.json().catch(() => ({}));

  if (res.status === 409) {
    const err = new Error(data?.error || `E-mail já cadastrado: ${user.email}`);
    err.code = 'EMAIL_EXISTS';
    err.status = 409;
    throw err;
  }

  if (!res.ok) {
    throw new Error(`Falha ao cadastrar cliente em ${url}: HTTP ${res.status}${data?.error ? ` - ${data.error}` : ''}`);
  }

  return {
    status: res.status,
    account: data?.account || null,
    linkedReservations: data?.linked_reservations ?? 0
  };
}

export async function runDailyRestaurantBookingJob(options = {}) {
  const {
    db: providedDb = null,
    dateKey = getAsuncionDateKey(),
    executionId = null,
    dryRun = false,
    force = false,
    count = parsePositiveInt(process.env.BOOKING_AGENT_DAILY_COUNT, DEFAULT_DAILY_BOOKING_USERS),
    maxUsers = parsePositiveInt(process.env.BOOKING_AGENT_MAX_USERS, MAX_BOOKING_AGENT_USERS),
    baseUrl: rawBaseUrl = process.env.BOOKING_AGENT_BASE_URL || DEFAULT_BOOKING_BASE_URL,
    fetchFn = globalThis.fetch,
    timeoutMs = 10000
  } = options;

  const dailyCount = parsePositiveInt(count, DEFAULT_DAILY_BOOKING_USERS);
  const totalQuota = parsePositiveInt(maxUsers, MAX_BOOKING_AGENT_USERS);
  const baseUrl = normalizeBaseUrl(rawBaseUrl);
  const db = providedDb || await createDatabase();

  if (!dryRun) {
    const gate = await evaluateAgentGate(db, 'daily_restaurant_booking', { hasActiveWork: false, force });
    if (!gate.allowed) {
      return {
        action: 'idle',
        reason: gate.reason,
        mode: gate.mode,
        dateKey,
        executionId
      };
    }
  }

  let hasTable = false;
  if (!dryRun) {
    await ensureBookingAgentUsersTable(db);
    hasTable = true;
  } else {
    hasTable = await tableExists(db, 'booking_agent_users');
  }

  let totalCreated = 0;
  let maxSlot = 0;
  let todayCreated = 0;
  const existingEmails = new Set();

  if (hasTable) {
    const agg = await db
      .prepare("SELECT COUNT(*) AS total, MAX(slot_number) AS max_slot FROM booking_agent_users WHERE status='ok' OR status IS NULL")
      .get();
    totalCreated = Number(agg?.total || 0);
    maxSlot = agg?.max_slot != null ? Number(agg.max_slot) : totalCreated;

    const emailRows = await db.prepare('SELECT email FROM booking_agent_users').all();
    for (const row of emailRows) {
      if (row?.email) existingEmails.add(String(row.email).toLowerCase());
    }

    if (!force) {
      if (executionId) {
        const existingExec = await db
          .prepare("SELECT id FROM booking_agent_users WHERE execution_id=? AND (status='ok' OR status IS NULL) LIMIT 1")
          .get(executionId);
        if (existingExec) {
          return {
            action: 'skipped',
            reason: 'duplicate_execution',
            dateKey,
            executionId,
            totalCreated,
            totalQuota
          };
        }
      }

      const todayRow = await db
        .prepare("SELECT COUNT(*) AS c FROM booking_agent_users WHERE run_date=? AND (status='ok' OR status IS NULL)")
        .get(dateKey);
      todayCreated = Number(todayRow?.c || 0);
      if (todayCreated >= dailyCount) {
        return {
          action: 'skipped',
          reason: 'already_ran_today',
          dateKey,
          executionId,
          todayCreated,
          totalCreated,
          totalQuota
        };
      }
    }
  }

  if (totalCreated >= totalQuota) {
    return {
      action: 'skipped',
      reason: 'quota_reached',
      dateKey,
      executionId,
      totalCreated,
      totalQuota
    };
  }

  const remainingQuota = totalQuota - totalCreated;
  const targetToday = force ? dailyCount : Math.max(0, dailyCount - todayCreated);
  const toCreateCount = Math.min(targetToday, remainingQuota);

  if (dryRun) {
    const previewEmails = new Set(existingEmails);
    const usersPreview = [];
    for (let i = 0; i < toCreateCount; i++) {
      const candidate = generateBrazilianBookingUser(previewEmails);
      previewEmails.add(candidate.email);
      usersPreview.push({
        slotNumber: maxSlot + i + 1,
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        email: candidate.email,
        lgpdAccepted: candidate.lgpdAccepted,
        marketingOptIn: candidate.marketingOptIn
      });
    }

    return {
      action: 'dry_run',
      dateKey,
      executionId,
      baseUrl,
      principalUrl: `${baseUrl}/principal.html`,
      registerUrl: `${baseUrl}/api/customer/auth/register`,
      plannedCount: toCreateCount,
      totalCreated,
      totalQuota,
      remainingQuota,
      usersPreview
    };
  }

  const pageVisit = await visitPrincipalPage(baseUrl, { fetchFn, timeoutMs });
  const createdUsers = [];
  let currentSlot = maxSlot;

  for (let i = 0; i < toCreateCount; i++) {
    let reg = null;
    let selectedUser = null;

    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generateBrazilianBookingUser(existingEmails);
      try {
        reg = await registerCustomerViaApi(baseUrl, candidate, { fetchFn, timeoutMs });
        selectedUser = candidate;
        existingEmails.add(candidate.email);
        break;
      } catch (err) {
        if (err?.code === 'EMAIL_EXISTS' && attempt < 4) {
          existingEmails.add(candidate.email);
          continue;
        }
        throw err;
      }
    }

    const slotNumber = ++currentSlot;
    const userId = reg.account?.user_id || null;
    const customerId = reg.account?.customer_id || null;

    await db.prepare(`
      INSERT INTO booking_agent_users (
        id, run_date, slot_number, execution_id, user_id, customer_id,
        first_name, last_name, email, base_url, status, error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', NULL)
    `).run(
      randomUUID(),
      dateKey,
      slotNumber,
      executionId,
      userId,
      customerId,
      selectedUser.firstName,
      selectedUser.lastName,
      selectedUser.email,
      baseUrl
    );

    createdUsers.push({
      slotNumber,
      userId,
      customerId,
      firstName: selectedUser.firstName,
      lastName: selectedUser.lastName,
      email: selectedUser.email,
      httpStatus: reg.status
    });
  }

  return {
    action: 'created',
    dateKey,
    executionId,
    baseUrl,
    pageVisit,
    createdCount: createdUsers.length,
    totalCreated: totalCreated + createdUsers.length,
    totalQuota,
    users: createdUsers
  };
}
