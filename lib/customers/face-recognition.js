/**
 * Reconhecimento Facial 1:1 (via câmera do navegador com @vladmandic/face-api 128D).
 *
 * Privacidade (LGPD):
 * - Nenhuma imagem/foto é enviada ou armazenada no servidor.
 * - Apenas o vetor numérico médio de 128 dimensões (embedding) e a data de consentimento LGPD
 *   são gravados em `user_auth_factors` (`factor_type = 'face_recognition'`).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  AccountError,
  checkAccountRateLimit,
  getClientIp,
  normalizeEmail,
  resetAccountRateLimit
} from './auth.js';

export const FACE_EMBEDDING_DIM = 128;
export const FACE_DISTANCE_THRESHOLD = 0.48;
export const FACE_ENROLL_MAX_PAIRWISE_DISTANCE = 0.45;
export const FACE_CHALLENGE_TTL_MS = 3 * 60 * 1000;
export const FACE_LOGIN_RATE_LIMIT = { windowMs: 15 * 60 * 1000, max: 5 };
export const FACE_MODEL_VERSION = 'face-api-1.7.15';

let schemaReadyDbs = new WeakSet();

export async function ensureFaceRecognitionSchema(db) {
  if (db && typeof db === 'object' && schemaReadyDbs.has(db)) return;
  await db.exec(`
CREATE TABLE IF NOT EXISTS face_auth_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_face_challenges_expires ON face_auth_challenges(expires_at);
  `);
  if (db && typeof db === 'object') schemaReadyDbs.add(db);
}

export function validateDescriptor(vec) {
  if (!Array.isArray(vec) || vec.length !== FACE_EMBEDDING_DIM) {
    throw new AccountError(400, 'INVALID_FACE_DESCRIPTOR', 'Leitura facial inválida. Tente novamente.');
  }
  let sumSq = 0;
  const normalized = new Array(FACE_EMBEDDING_DIM);
  for (let i = 0; i < FACE_EMBEDDING_DIM; i++) {
    const val = Number(vec[i]);
    if (!Number.isFinite(val)) {
      throw new AccountError(400, 'INVALID_FACE_DESCRIPTOR', 'Leitura facial inválida. Tente novamente.');
    }
    normalized[i] = val;
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq);
  if (norm < 0.2 || norm > 5.0) {
    throw new AccountError(400, 'INVALID_FACE_DESCRIPTOR', 'Leitura facial inválida. Tente novamente.');
  }
  return normalized;
}

export function euclideanDistance(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    throw new AccountError(400, 'INVALID_FACE_DESCRIPTOR', 'Leitura facial inválida. Tente novamente.');
  }
  let sumSq = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sumSq += diff * diff;
  }
  return Math.sqrt(sumSq);
}

export function averageDescriptors(samples) {
  if (!Array.isArray(samples) || samples.length < 3 || samples.length > 5) {
    throw new AccountError(
      400,
      'INVALID_FACE_SAMPLES',
      'São necessárias entre 3 e 5 leituras faciais para o cadastro.'
    );
  }
  const validated = samples.map(validateDescriptor);
  for (let i = 0; i < validated.length; i++) {
    for (let j = i + 1; j < validated.length; j++) {
      if (euclideanDistance(validated[i], validated[j]) > FACE_ENROLL_MAX_PAIRWISE_DISTANCE) {
        throw new AccountError(
          400,
          'INCONSISTENT_FACE_SAMPLES',
          'As leituras faciais variaram muito. Mantenha o rosto parado e bem iluminado e tente novamente.'
        );
      }
    }
  }
  const avg = new Array(FACE_EMBEDDING_DIM).fill(0);
  for (const vec of validated) {
    for (let i = 0; i < FACE_EMBEDDING_DIM; i++) {
      avg[i] += vec[i];
    }
  }
  for (let i = 0; i < FACE_EMBEDDING_DIM; i++) {
    avg[i] = Math.round((avg[i] / validated.length) * 1e6) / 1e6;
  }
  return avg;
}

async function assertFaceLoginNotBlocked(db, rateKey) {
  const k = String(rateKey).slice(0, 160);
  const row = await db.prepare('SELECT window_start, request_count FROM customer_rate_limits WHERE client_key=?').get(k);
  if (!row) return;
  if (Date.now() - Number(row.window_start) >= FACE_LOGIN_RATE_LIMIT.windowMs) return;
  if (Number(row.request_count) >= FACE_LOGIN_RATE_LIMIT.max) {
    throw new AccountError(
      429,
      'RATE_LIMITED',
      'Muitas tentativas faciais sem sucesso. Entre com sua senha ou aguarde 15 minutos.'
    );
  }
}

function parseFactorPayload(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function getFaceRecognitionStatus(db, userId) {
  if (!userId) {
    return {
      enabled: false,
      id: null,
      device_label: null,
      samples_count: 0,
      lgpd_accepted_at: null,
      last_used_at: null,
      created_at: null
    };
  }
  const row = await db.prepare(`
    SELECT id, device_label, public_key, sign_count, last_used_at, created_at
    FROM user_auth_factors
    WHERE user_id=? AND factor_type='face_recognition'
    LIMIT 1
  `).get(userId);
  if (!row) {
    return {
      enabled: false,
      id: null,
      device_label: null,
      samples_count: 0,
      lgpd_accepted_at: null,
      last_used_at: null,
      created_at: null
    };
  }
  const meta = parseFactorPayload(row.public_key);
  return {
    enabled: true,
    id: row.id,
    device_label: row.device_label || 'Câmera do navegador',
    samples_count: Number(meta?.samples || row.sign_count || 0),
    lgpd_accepted_at: meta?.lgpd_accepted_at || row.created_at || null,
    last_used_at: row.last_used_at || null,
    created_at: row.created_at || null
  };
}

export async function enrollFaceRecognition(db, account, body, req) {
  await ensureFaceRecognitionSchema(db);
  if (body?.lgpd_accepted !== true) {
    throw new AccountError(
      400,
      'LGPD_BIOMETRIC_REQUIRED',
      'É necessário aceitar o consentimento LGPD biométrico para ativar o Reconhecimento Facial.'
    );
  }
  const avgDescriptor = averageDescriptors(body?.descriptors);
  const nowIso = new Date().toISOString();
  const payload = JSON.stringify({
    v: 1,
    dim: FACE_EMBEDDING_DIM,
    model: FACE_MODEL_VERSION,
    samples: body.descriptors.length,
    lgpd_accepted_at: nowIso,
    descriptor: avgDescriptor
  });
  const factorId = randomUUID();
  const credentialId = `face:${account.user_id}`;
  const deviceLabel = String(body?.device_label || '').trim().slice(0, 80)
    || String(req?.headers?.['user-agent'] || 'Câmera do navegador').slice(0, 60);

  await db.prepare("DELETE FROM user_auth_factors WHERE user_id=? AND factor_type='face_recognition'").run(account.user_id);
  await db.prepare(`
    INSERT INTO user_auth_factors (
      id, user_id, factor_type, credential_id, public_key, sign_count, transports, device_label, provider_ref, last_used_at
    ) VALUES (?, ?, 'face_recognition', ?, ?, ?, '[]', ?, 'face_api_128d', NULL)
  `).run(
    factorId,
    account.user_id,
    credentialId,
    payload,
    body.descriptors.length,
    deviceLabel
  );

  return getFaceRecognitionStatus(db, account.user_id);
}

export async function deleteFaceRecognition(db, userId) {
  const res = await db.prepare("DELETE FROM user_auth_factors WHERE user_id=? AND factor_type='face_recognition'").run(userId);
  return { deleted: Boolean(res?.changes) };
}

export async function startFaceLogin(db, email, req) {
  await ensureFaceRecognitionSchema(db);
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail) {
    throw new AccountError(400, 'EMAIL_REQUIRED', 'Informe seu e-mail para entrar com Reconhecimento Facial.');
  }

  const rateKey = `face_login:${cleanEmail}:${getClientIp(req)}`;
  await assertFaceLoginNotBlocked(db, rateKey);

  const user = await db.prepare('SELECT id, email FROM users WHERE email=? AND active=1').get(cleanEmail);
  const factor = user
    ? await db.prepare("SELECT id FROM user_auth_factors WHERE user_id=? AND factor_type='face_recognition' LIMIT 1").get(user.id)
    : null;
  if (!user || !factor) {
    throw new AccountError(
      404,
      'FACE_NOT_ENROLLED',
      'Esta conta ainda não tem Reconhecimento Facial ativado. Entre com e-mail e senha primeiro e ative na janela seguinte ou em Minha Conta.'
    );
  }

  await db.prepare('DELETE FROM face_auth_challenges WHERE expires_at < ?').run(new Date().toISOString());
  const challengeId = randomUUID();
  const challenge = randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + FACE_CHALLENGE_TTL_MS).toISOString();

  await db.prepare(`
    INSERT INTO face_auth_challenges (id, user_id, email, challenge, expires_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(challengeId, user.id, cleanEmail, challenge, expiresAt);

  return { challenge_id: challengeId, email: cleanEmail };
}

export async function verifyFaceLogin(db, body, req) {
  await ensureFaceRecognitionSchema(db);
  const challengeId = String(body?.challenge_id || '').trim();
  if (!challengeId) {
    throw new AccountError(400, 'INVALID_CHALLENGE', 'Desafio de segurança ausente ou expirado.');
  }

  const challengeRow = await db.prepare(`
    SELECT id, user_id, email, expires_at
    FROM face_auth_challenges
    WHERE id=?
  `).get(challengeId);
  if (!challengeRow) {
    throw new AccountError(400, 'INVALID_CHALLENGE', 'Desafio de segurança inválido ou já utilizado.');
  }

  // Uso único: remove imediatamente antes de qualquer validação
  await db.prepare('DELETE FROM face_auth_challenges WHERE id=?').run(challengeRow.id);

  if (Date.parse(challengeRow.expires_at) < Date.now()) {
    throw new AccountError(400, 'EXPIRED_CHALLENGE', 'Desafio expirado. Tente novamente.');
  }

  const rateKey = `face_login:${challengeRow.email}:${getClientIp(req)}`;
  await assertFaceLoginNotBlocked(db, rateKey);

  const incoming = validateDescriptor(body?.descriptor);

  const factor = await db.prepare(`
    SELECT f.id, f.user_id, f.public_key, u.active
    FROM user_auth_factors f
    JOIN users u ON u.id = f.user_id
    WHERE f.user_id=? AND f.factor_type='face_recognition'
    LIMIT 1
  `).get(challengeRow.user_id);

  if (!factor || Number(factor.active) !== 1) {
    throw new AccountError(401, 'FACE_NOT_ENROLLED', 'Reconhecimento Facial não está ativo para esta conta.');
  }

  const storedPayload = parseFactorPayload(factor.public_key);
  let storedDescriptor;
  try {
    storedDescriptor = validateDescriptor(storedPayload?.descriptor);
  } catch {
    throw new AccountError(401, 'FACE_NOT_ENROLLED', 'Dados faciais inválidos. Recadastre seu rosto em Minha Conta.');
  }

  const distance = euclideanDistance(storedDescriptor, incoming);
  if (distance > FACE_DISTANCE_THRESHOLD) {
    const allowed = await checkAccountRateLimit(db, rateKey, FACE_LOGIN_RATE_LIMIT);
    if (!allowed) {
      throw new AccountError(
        429,
        'RATE_LIMITED',
        'Muitas tentativas faciais sem sucesso. Entre com sua senha ou aguarde 15 minutos.'
      );
    }
    throw new AccountError(
      401,
      'FACE_NOT_MATCHED',
      'Rosto não reconhecido para esta conta. Melhore a iluminação e tente novamente ou entre com sua senha.'
    );
  }

  await resetAccountRateLimit(db, rateKey);
  await db.prepare('UPDATE user_auth_factors SET last_used_at=CURRENT_TIMESTAMP WHERE id=?').run(factor.id);

  return {
    userId: factor.user_id,
    distance: Math.round(distance * 10000) / 10000
  };
}
