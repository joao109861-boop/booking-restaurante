/**
 * Controle centralizado de execução dos agentes autônomos (simulação).
 *
 * Permite alternar globalmente entre `active`, `drain` (conclui visitas/mesas já abertas
 * sem criar novos lotes) e `stopped` (pausa imediata), além de pausar/ativar cada agente
 * individualmente — com override de ambiente (`AGENTS_ENABLED=false` ou
 * `AGENT_<KEY>_ENABLED=false`) sem alterar código nem perder funcionalidades reais.
 */

export const AGENT_KEYS = [
  'daily_restaurant',
  'daily_restaurant_booking',
  'user_booking',
  'kds_agent',
  'waiter_agent'
];

export const AGENT_META = {
  daily_restaurant: {
    key: 'daily_restaurant',
    label: 'Criador de Restaurantes',
    shortName: 'daily-restaurant',
    description: 'Cadastra restaurantes demo (-demo-) com cardápio, mesas e horários.'
  },
  daily_restaurant_booking: {
    key: 'daily_restaurant_booking',
    label: 'Criador de Usuários Demo',
    shortName: 'daily-restaurant-booking',
    description: 'Gera contas demo no pool booking_agent_users para simulações.'
  },
  user_booking: {
    key: 'user_booking',
    label: 'Visitas & Reservas',
    shortName: 'user-booking',
    description: 'Simula jornada completa do cliente apenas em restaurantes demo (-demo-).'
  },
  kds_agent: {
    key: 'kds_agent',
    label: 'Cozinha Autônoma (KDS)',
    shortName: 'kds-agent',
    description: 'Avança preparo, avisos de bar e passe apenas em restaurantes demo.'
  },
  waiter_agent: {
    key: 'waiter_agent',
    label: 'Salão & Garçom Autônomo',
    shortName: 'waiter-agent',
    description: 'Atende chamados, confirma parciais e entregas apenas em restaurantes demo.'
  }
};

export const VALID_GLOBAL_MODES = ['active', 'drain', 'stopped'];
export const DEMO_LEGACY_SLUGS = new Set(['casa-assuncao', 'churrascaria-brasil', 'brasa-lunar']);

const schemaReadyDbs = new WeakSet();

function parseEnvDisabled(raw) {
  if (raw === undefined || raw === null) return false;
  const s = String(raw).trim().toLowerCase();
  return s === 'false' || s === '0' || s === 'off' || s === 'no';
}

export function isDemoRestaurantSlug(slug) {
  const s = String(slug || '').trim().toLowerCase();
  if (!s) return false;
  return /-demo-/i.test(s) || DEMO_LEGACY_SLUGS.has(s);
}

function defaultAgentsMap() {
  return Object.fromEntries(AGENT_KEYS.map(k => [k, true]));
}

function normalizeAgentsMap(raw) {
  const base = defaultAgentsMap();
  if (!raw || typeof raw !== 'object') return base;
  for (const k of AGENT_KEYS) {
    if (k in raw) {
      base[k] = Boolean(raw[k]);
    }
  }
  return base;
}

export function getAgentEnvOverrides() {
  const globalDisabled = parseEnvDisabled(process.env.AGENTS_ENABLED);
  const agentsDisabled = {};
  for (const k of AGENT_KEYS) {
    const envName = `AGENT_${k.toUpperCase()}_ENABLED`;
    agentsDisabled[k] = globalDisabled || parseEnvDisabled(process.env[envName]);
  }
  return {
    global_disabled: globalDisabled,
    agents_disabled: agentsDisabled
  };
}

export async function ensureAgentControlSchema(db) {
  if (!db) return;
  if (typeof db === 'object' && schemaReadyDbs.has(db)) return;

  await db.exec(`
CREATE TABLE IF NOT EXISTS agent_control_settings (
  id TEXT PRIMARY KEY,
  global_mode TEXT NOT NULL DEFAULT 'active' CHECK(global_mode IN ('active','drain','stopped')),
  agents_json TEXT NOT NULL DEFAULT '{}',
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
  `);

  await db.prepare(`
    INSERT OR IGNORE INTO agent_control_settings (id, global_mode, agents_json, updated_by)
    VALUES ('global', 'active', ?, 'system')
  `).run(JSON.stringify(defaultAgentsMap()));

  if (typeof db === 'object') schemaReadyDbs.add(db);
}

export async function getAgentControlState(db) {
  const envOverrides = getAgentEnvOverrides();
  let row = null;
  if (db) {
    try {
      row = await db.prepare("SELECT * FROM agent_control_settings WHERE id='global'").get();
    } catch {
      // Tabela ainda não existe: retorna padrão seguro sem erro.
      row = null;
    }
  }

  let parsedAgents = {};
  if (row?.agents_json) {
    try {
      parsedAgents = JSON.parse(row.agents_json);
    } catch {
      parsedAgents = {};
    }
  }

  const rawMode = String(row?.global_mode || 'active').trim().toLowerCase();
  const global_mode = VALID_GLOBAL_MODES.includes(rawMode) ? rawMode : 'active';
  const agents = normalizeAgentsMap(parsedAgents);

  return {
    global_mode,
    effective_global_mode: envOverrides.global_disabled ? 'stopped' : global_mode,
    agents,
    env_override: envOverrides,
    meta: AGENT_KEYS.map(k => AGENT_META[k]),
    updated_by: row?.updated_by || null,
    updated_at: row?.updated_at || null
  };
}

export async function updateAgentControlState(db, { global_mode = undefined, agents = undefined, updated_by = null } = {}) {
  await ensureAgentControlSchema(db);
  const current = await getAgentControlState(db);

  let nextMode = current.global_mode;
  if (global_mode !== undefined && global_mode !== null && global_mode !== '') {
    const cleanMode = String(global_mode).trim().toLowerCase();
    if (!VALID_GLOBAL_MODES.includes(cleanMode)) {
      const err = new Error(`Modo global inválido: "${global_mode}". Use active, drain ou stopped.`);
      err.status = 400;
      err.code = 'INVALID_GLOBAL_MODE';
      throw err;
    }
    nextMode = cleanMode;
  }

  const nextAgents = { ...current.agents };
  if (agents !== undefined && agents !== null) {
    if (typeof agents !== 'object' || Array.isArray(agents)) {
      const err = new Error('O campo "agents" deve ser um objeto { agentKey: boolean }.');
      err.status = 400;
      err.code = 'INVALID_AGENTS_MAP';
      throw err;
    }
    for (const [k, v] of Object.entries(agents)) {
      if (!AGENT_KEYS.includes(k)) {
        const err = new Error(`Chave de agente desconhecida: "${k}".`);
        err.status = 400;
        err.code = 'UNKNOWN_AGENT_KEY';
        throw err;
      }
      nextAgents[k] = Boolean(v);
    }
  }

  await db.prepare(`
    INSERT INTO agent_control_settings (id, global_mode, agents_json, updated_by, updated_at)
    VALUES ('global', ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET
      global_mode = excluded.global_mode,
      agents_json = excluded.agents_json,
      updated_by = excluded.updated_by,
      updated_at = CURRENT_TIMESTAMP
  `).run(nextMode, JSON.stringify(nextAgents), updated_by || null);

  return getAgentControlState(db);
}

export async function evaluateAgentGate(db, agentKey, { hasActiveWork = false, force = false } = {}) {
  if (force) {
    return { allowed: true, mode: 'forced', reason: null };
  }

  const envOverrides = getAgentEnvOverrides();
  if (envOverrides.global_disabled || envOverrides.agents_disabled[agentKey]) {
    return { allowed: false, mode: 'stopped', reason: 'env_disabled' };
  }

  const state = await getAgentControlState(db);
  if (state.global_mode === 'stopped') {
    return { allowed: false, mode: 'stopped', reason: 'agents_stopped' };
  }

  if (state.agents[agentKey] === false) {
    return { allowed: false, mode: 'paused', reason: 'agent_paused' };
  }

  if (state.global_mode === 'drain') {
    if (hasActiveWork) {
      return { allowed: true, mode: 'drain', reason: 'draining_active_work' };
    }
    return { allowed: false, mode: 'drain', reason: 'drain_no_new_work' };
  }

  return { allowed: true, mode: 'active', reason: null };
}
