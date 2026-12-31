import 'dotenv/config';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client/web';

const root = fileURLToPath(new URL('.', import.meta.url));
const txStorage = new AsyncLocalStorage();

// --- Métricas de banco por requisição (diagnóstico de latência / Server-Timing) ---
const dbMetricsStorage = new AsyncLocalStorage();

export function runWithDbMetrics(fn) {
  const metrics = { queries: 0, totalMs: 0, slowestMs: 0, slowestSql: null, startedAt: performance.now() };
  return dbMetricsStorage.run(metrics, () => fn(metrics));
}

export function getDbMetrics() {
  return dbMetricsStorage.getStore() || null;
}

async function timed(sql, fn) {
  const metrics = dbMetricsStorage.getStore();
  if (!metrics) return fn();
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    const ms = performance.now() - t0;
    metrics.queries += 1;
    metrics.totalMs += ms;
    if (ms > metrics.slowestMs) {
      metrics.slowestMs = ms;
      metrics.slowestSql = String(sql || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    }
  }
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Uint8Array) && !(val instanceof Date);
}

function sanitizeNamedObject(obj, sql) {
  const out = {};
  if (sql) {
    const matches = new Set([...sql.matchAll(/[@:$]([a-zA-Z0-9_]+)/g)].map(m => m[1]));
    for (const [k, v] of Object.entries(obj)) {
      if (matches.has(k)) {
        out[k] = v === undefined ? null : v;
      }
    }
    return out;
  }
  for (const [k, v] of Object.entries(obj)) {
    out[k] = v === undefined ? null : v;
  }
  return out;
}

function sanitizeArgsForTurso(rawArgs, sql) {
  if (rawArgs.length === 1 && isPlainObject(rawArgs[0])) {
    return sanitizeNamedObject(rawArgs[0], sql);
  }
  return rawArgs.map(v => (v === undefined ? null : v));
}

function sanitizeArgsForLocal(rawArgs, sql) {
  if (rawArgs.length === 1 && isPlainObject(rawArgs[0])) {
    return [sanitizeNamedObject(rawArgs[0], sql)];
  }
  return rawArgs.map(v => (v === undefined ? null : v));
}

function rowToObject(columns, row) {
  if (!row) return undefined;
  const obj = {};
  for (let i = 0; i < columns.length; i++) {
    const val = row[i];
    obj[columns[i]] = typeof val === 'bigint' ? Number(val) : val;
  }
  return obj;
}

export async function createDatabase() {
  const tursoUrl = (process.env.TURSO_DATABASE_URL || '').trim();
  const tursoToken = (process.env.TURSO_AUTH_TOKEN || '').trim() || undefined;

  if (tursoUrl) {
    const client = createClient({
      url: tursoUrl,
      authToken: tursoToken
    });

    const getExecutor = () => txStorage.getStore() || client;

    const adapter = {
      isTurso: true,

      async exec(sql) {
        const trimmed = String(sql || '').trim();
        if (!trimmed) return;
        const execTarget = getExecutor();
        if (typeof execTarget.executeMultiple === 'function') {
          await execTarget.executeMultiple(trimmed);
        } else {
          await execTarget.execute(trimmed);
        }
      },

      prepare(sql) {
        return {
          async get(...rawArgs) {
            const res = await timed(sql, () => getExecutor().execute({ sql, args: sanitizeArgsForTurso(rawArgs, sql) }));
            if (!res.rows || res.rows.length === 0) return undefined;
            return rowToObject(res.columns, res.rows[0]);
          },
          async all(...rawArgs) {
            const res = await timed(sql, () => getExecutor().execute({ sql, args: sanitizeArgsForTurso(rawArgs, sql) }));
            return (res.rows || []).map(r => rowToObject(res.columns, r));
          },
          async run(...rawArgs) {
            const res = await timed(sql, () => getExecutor().execute({ sql, args: sanitizeArgsForTurso(rawArgs, sql) }));
            return {
              changes: Number(res.rowsAffected || 0),
              lastInsertRowid: res.lastInsertRowid != null ? Number(res.lastInsertRowid) : 0
            };
          }
        };
      },

      async batch(statements) {
        if (!statements || statements.length === 0) return;
        const activeTx = txStorage.getStore();
        const normalized = statements.map(st => ({
          sql: st.sql,
          args: sanitizeArgsForTurso(st.args || [], st.sql)
        }));
        if (activeTx) {
          for (const st of normalized) {
            await timed(st.sql, () => activeTx.execute(st));
          }
          return;
        }
        // Chunk batches to stay well within libSQL HTTP payload limits
        const CHUNK = 80;
        for (let i = 0; i < normalized.length; i += CHUNK) {
          const chunk = normalized.slice(i, i + CHUNK);
          await timed(`BATCH(${chunk.length}): ${chunk[0]?.sql || ''}`, () => client.batch(chunk, 'write'));
        }
      },

      async transaction(fn) {
        if (txStorage.getStore()) {
          return fn();
        }
        const tx = await client.transaction('write');
        try {
          const result = await txStorage.run(tx, fn);
          await tx.commit();
          return result;
        } catch (err) {
          try { await tx.rollback(); } catch (_) {}
          throw err;
        }
      }
    };

    console.log('[DB] Conectado ao Turso (libSQL na nuvem).');
    return adapter;
  }

  const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT);
  if (isServerless) {
    throw new Error('TURSO_DATABASE_URL não configurada nas Environment Variables da Vercel.');
  }

  // Fallback local: node:sqlite (DatabaseSync)
  const sqliteModule = 'node:' + 'sqlite';
  const { DatabaseSync } = await import(sqliteModule);
  mkdirSync(join(root, 'data'), { recursive: true });
  const localDb = new DatabaseSync(join(root, 'data', 'booking-restaurantes.sqlite'));
  let inLocalTx = false;

  const adapter = {
    isTurso: false,

    async exec(sql) {
      const trimmed = String(sql || '').trim();
      if (!trimmed) return;
      localDb.exec(trimmed);
    },

    prepare(sql) {
      const stmt = localDb.prepare(sql);
      return {
        async get(...rawArgs) {
          return timed(sql, () => stmt.get(...sanitizeArgsForLocal(rawArgs, sql)));
        },
        async all(...rawArgs) {
          return timed(sql, () => stmt.all(...sanitizeArgsForLocal(rawArgs, sql)));
        },
        async run(...rawArgs) {
          const res = await timed(sql, () => stmt.run(...sanitizeArgsForLocal(rawArgs, sql)));
          return {
            changes: Number(res.changes || 0),
            lastInsertRowid: res.lastInsertRowid != null ? Number(res.lastInsertRowid) : 0
          };
        }
      };
    },

    async batch(statements) {
      if (!statements || statements.length === 0) return;
      const runAll = () => {
        for (const st of statements) {
          localDb.prepare(st.sql).run(...sanitizeArgsForLocal(st.args || [], st.sql));
        }
      };
      if (inLocalTx) {
        runAll();
        return;
      }
      inLocalTx = true;
      localDb.exec('BEGIN');
      try {
        runAll();
        localDb.exec('COMMIT');
      } catch (err) {
        try { localDb.exec('ROLLBACK'); } catch (_) {}
        throw err;
      } finally {
        inLocalTx = false;
      }
    },

    async transaction(fn) {
      if (inLocalTx) {
        return fn();
      }
      inLocalTx = true;
      localDb.exec('BEGIN');
      try {
        const result = await fn();
        localDb.exec('COMMIT');
        return result;
      } catch (err) {
        try { localDb.exec('ROLLBACK'); } catch (_) {}
        throw err;
      } finally {
        inLocalTx = false;
      }
    }
  };

  console.log('[DB] Conectado ao SQLite local (data/booking-restaurantes.sqlite).');
  return adapter;
}
