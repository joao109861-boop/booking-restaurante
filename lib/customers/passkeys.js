/**
 * Suporte a Passkeys / WebAuthn (Face ID, Touch ID, Windows Hello, Biometria Android)
 * usando @simplewebauthn/server v13.
 *
 * Também mantém a estrutura `user_auth_factors` pronta para futuro fator `face_recognition` (KYC).
 */
import { randomUUID } from 'node:crypto';
import { AccountError, normalizeEmail } from './auth.js';

let webAuthnPromise = null;

async function loadWebAuthn() {
  if (!webAuthnPromise) {
    webAuthnPromise = import('@simplewebauthn/server').catch(err => {
      webAuthnPromise = null;
      throw new AccountError(
        503,
        'PASSKEY_UNAVAILABLE',
        'Suporte a Passkeys indisponível neste servidor (pacote @simplewebauthn/server não instalado).'
      );
    });
  }
  return webAuthnPromise;
}

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export function resolveRpConfig(req) {
  const hostHeader = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || 'localhost:3000').split(',')[0].trim();
  const hostName = hostHeader.replace(/:\d+$/, '') || 'localhost';
  const rpID = String(process.env.WEBAUTHN_RP_ID || hostName).trim();
  const rpName = String(process.env.WEBAUTHN_RP_NAME || 'Booking Restaurantes').trim();

  const originHeader = String(req?.headers?.origin || '').trim();
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim()
    || (hostName === 'localhost' || hostName === '127.0.0.1' ? 'http' : 'https');
  const origin = originHeader || `${proto}://${hostHeader}`;

  return { rpID, rpName, origin };
}

async function saveChallenge(db, { userId = null, challenge, purpose }) {
  const id = randomUUID();
  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();
  await db.prepare(`
    INSERT INTO auth_challenges (id, user_id, challenge, purpose, expires_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, userId, challenge, purpose, expiresAt);
  return { id, expiresAt };
}

async function consumeChallenge(db, challengeId, purpose, userId = null) {
  if (!challengeId) throw new AccountError(400, 'INVALID_CHALLENGE', 'Desafio de segurança ausente ou expirado.');
  const row = await db.prepare(`
    SELECT id, user_id, challenge, purpose, expires_at
    FROM auth_challenges WHERE id=? AND purpose=?
  `).get(challengeId, purpose);
  if (!row) throw new AccountError(400, 'INVALID_CHALLENGE', 'Desafio de segurança inválido ou já utilizado.');

  await db.prepare('DELETE FROM auth_challenges WHERE id=?').run(row.id);

  if (Date.parse(row.expires_at) < Date.now()) {
    throw new AccountError(400, 'EXPIRED_CHALLENGE', 'Desafio expirado. Tente novamente.');
  }
  if (userId && row.user_id && row.user_id !== userId) {
    throw new AccountError(403, 'FORBIDDEN_CHALLENGE', 'Desafio não pertence à conta atual.');
  }
  return row;
}

export async function listPasskeys(db, userId) {
  const rows = await db.prepare(`
    SELECT id, factor_type, credential_id, device_label, last_used_at, created_at
    FROM user_auth_factors
    WHERE user_id=? AND factor_type='passkey'
    ORDER BY created_at DESC
  `).all(userId);
  return rows.map(r => ({
    id: r.id,
    factor_type: r.factor_type,
    credential_id: r.credential_id,
    device_label: r.device_label || 'Dispositivo compatível',
    last_used_at: r.last_used_at,
    created_at: r.created_at
  }));
}

export async function deletePasskey(db, userId, factorId) {
  const res = await db.prepare(`
    DELETE FROM user_auth_factors WHERE id=? AND user_id=? AND factor_type='passkey'
  `).run(factorId, userId);
  if (!res.changes) throw new AccountError(404, 'NOT_FOUND', 'Passkey não encontrada.');
  return true;
}

export async function startPasskeyRegistration(db, account, req) {
  const { generateRegistrationOptions } = await loadWebAuthn();
  const { rpID, rpName } = resolveRpConfig(req);
  const existing = await db.prepare(`
    SELECT credential_id, transports FROM user_auth_factors WHERE user_id=? AND factor_type='passkey'
  `).all(account.user_id);

  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userName: account.email,
    userID: Buffer.from(account.user_id, 'utf8'),
    userDisplayName: account.name || `${account.first_name} ${account.last_name}`.trim(),
    attestationType: 'none',
    excludeCredentials: existing.filter(r => r.credential_id).map(r => {
      let transports;
      try { transports = r.transports ? JSON.parse(r.transports) : undefined; } catch { transports = undefined; }
      return { id: r.credential_id, transports };
    }),
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'preferred'
    }
  });

  const saved = await saveChallenge(db, {
    userId: account.user_id,
    challenge: options.challenge,
    purpose: 'passkey_register'
  });

  return { challenge_id: saved.id, options };
}

export async function finishPasskeyRegistration(db, account, body, req) {
  const { verifyRegistrationResponse } = await loadWebAuthn();
  const challengeRow = await consumeChallenge(db, body?.challenge_id, 'passkey_register', account.user_id);
  const { rpID, origin } = resolveRpConfig(req);

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: body?.response,
      expectedChallenge: challengeRow.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false
    });
  } catch (err) {
    throw new AccountError(400, 'PASSKEY_VERIFY_FAILED', err?.message || 'Não foi possível validar a Passkey.');
  }

  if (!verification.verified || !verification.registrationInfo) {
    throw new AccountError(400, 'PASSKEY_VERIFY_FAILED', 'Passkey não verificada.');
  }

  const { credential } = verification.registrationInfo;
  const factorId = randomUUID();
  const deviceLabel = String(body?.device_label || '').trim().slice(0, 80)
    || String(req?.headers?.['user-agent'] || 'Dispositivo').slice(0, 60);

  await db.prepare(`
    INSERT INTO user_auth_factors (
      id, user_id, factor_type, credential_id, public_key, sign_count, transports, device_label, last_used_at
    ) VALUES (?, ?, 'passkey', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
  `).run(
    factorId,
    account.user_id,
    credential.id,
    Buffer.from(credential.publicKey).toString('base64url'),
    Number(credential.counter || 0),
    JSON.stringify(credential.transports || []),
    deviceLabel
  );

  return {
    id: factorId,
    credential_id: credential.id,
    device_label: deviceLabel
  };
}

export async function startPasskeyLogin(db, email, req) {
  const { generateAuthenticationOptions } = await loadWebAuthn();
  const { rpID } = resolveRpConfig(req);
  const cleanEmail = normalizeEmail(email);

  let userId = null;
  let allowCredentials;

  if (cleanEmail) {
    const user = await db.prepare('SELECT id FROM users WHERE email=? AND active=1').get(cleanEmail);
    if (user) {
      userId = user.id;
      const factors = await db.prepare(`
        SELECT credential_id, transports FROM user_auth_factors WHERE user_id=? AND factor_type='passkey'
      `).all(user.id);
      if (factors.length) {
        allowCredentials = factors.filter(f => f.credential_id).map(f => {
          let transports;
          try { transports = f.transports ? JSON.parse(f.transports) : undefined; } catch { transports = undefined; }
          return { id: f.credential_id, transports };
        });
      }
    }
  }

  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: 'preferred',
    ...(allowCredentials ? { allowCredentials } : {})
  });

  const saved = await saveChallenge(db, {
    userId,
    challenge: options.challenge,
    purpose: 'passkey_login'
  });

  return { challenge_id: saved.id, options };
}

export async function finishPasskeyLogin(db, body, req) {
  const { verifyAuthenticationResponse } = await loadWebAuthn();
  const challengeRow = await consumeChallenge(db, body?.challenge_id, 'passkey_login');
  const credentialId = body?.response?.id;
  if (!credentialId) {
    throw new AccountError(400, 'PASSKEY_INVALID', 'Credencial não informada.');
  }

  const factor = await db.prepare(`
    SELECT f.id, f.user_id, f.credential_id, f.public_key, f.sign_count, f.transports, u.active
    FROM user_auth_factors f
    JOIN users u ON u.id = f.user_id
    WHERE f.credential_id=? AND f.factor_type='passkey'
  `).get(credentialId);

  if (!factor || Number(factor.active) !== 1) {
    throw new AccountError(401, 'PASSKEY_NOT_FOUND', 'Passkey não reconhecida ou conta inativa.');
  }
  if (challengeRow.user_id && challengeRow.user_id !== factor.user_id) {
    throw new AccountError(401, 'PASSKEY_MISMATCH', 'Passkey não corresponde ao usuário informado.');
  }

  const { rpID, origin } = resolveRpConfig(req);
  let transports;
  try { transports = factor.transports ? JSON.parse(factor.transports) : undefined; } catch { transports = undefined; }

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body.response,
      expectedChallenge: challengeRow.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
      credential: {
        id: factor.credential_id,
        publicKey: Uint8Array.from(Buffer.from(factor.public_key, 'base64url')),
        counter: Number(factor.sign_count || 0),
        transports
      }
    });
  } catch (err) {
    throw new AccountError(401, 'PASSKEY_VERIFY_FAILED', err?.message || 'Falha ao validar Passkey.');
  }

  if (!verification.verified) {
    throw new AccountError(401, 'PASSKEY_VERIFY_FAILED', 'Passkey inválida.');
  }

  await db.prepare(`
    UPDATE user_auth_factors SET sign_count=?, last_used_at=CURRENT_TIMESTAMP WHERE id=?
  `).run(Number(verification.authenticationInfo?.newCounter ?? factor.sign_count), factor.id);

  return factor.user_id;
}
