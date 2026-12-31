import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import handleRequest from '../server.js';
import { createDatabase } from '../db-adapter.js';
import {
  FACE_DISTANCE_THRESHOLD,
  averageDescriptors,
  euclideanDistance,
  validateDescriptor
} from '../lib/customers/face-recognition.js';

function makeVector(seed = 1, noiseAmp = 0) {
  const vec = new Array(128);
  let x = seed * 9973;
  for (let i = 0; i < 128; i++) {
    x = (x * 16807) % 2147483647;
    const base = ((x / 2147483647) - 0.5) * 0.25;
    const noise = noiseAmp ? Math.sin(i * 1.7 + seed) * noiseAmp : 0;
    vec[i] = Number((base + noise).toFixed(6));
  }
  return vec;
}

function addNoise(vec, delta) {
  return vec.map((v, i) => Number((v + (i % 2 === 0 ? delta : -delta)).toFixed(6)));
}

test('face-recognition unit helpers: validateDescriptor, euclideanDistance, averageDescriptors', () => {
  const v1 = makeVector(7);
  const v2 = addNoise(v1, 0.01);
  const v3 = addNoise(v1, -0.01);

  assert.equal(validateDescriptor(v1).length, 128);
  assert.throws(() => validateDescriptor([0.1, 0.2]), /Leitura facial inválida/);
  assert.throws(() => validateDescriptor(new Array(128).fill(0)), /Leitura facial inválida/);
  assert.throws(() => validateDescriptor(new Array(128).fill(NaN)), /Leitura facial inválida/);

  const d = euclideanDistance(v1, v2);
  assert.ok(d > 0 && d < 0.2, `Expected small distance, got ${d}`);

  const avg = averageDescriptors([v1, v2, v3]);
  assert.equal(avg.length, 128);
  assert.ok(euclideanDistance(avg, v1) < 0.05);

  // Apenas 2 amostras -> rejeita
  assert.throws(() => averageDescriptors([v1, v2]), /entre 3 e 5/);

  // Amostras muito divergentes -> rejeita
  const far = makeVector(999);
  assert.throws(() => averageDescriptors([v1, v2, far]), /variaram muito/);
});

test('face-recognition HTTP flow: cadastro, LGPD, 1:1 login, replay, rate limit, Master, delete e assets estáticos', async () => {
  const server = createServer(handleRequest);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const db = await createDatabase();

  const tag = randomUUID().slice(0, 8);
  const custEmail = `face-cust-${tag}@teste.local`;
  const custPass = 'SenhaForte123!';
  const masterEmail = `face-master-${tag}@teste.local`;
  const masterPass = 'MasterForte123!';

  try {
    // 0. Assets estáticos locais
    const staticChecks = [
      { path: '/vendor/face-api.js', contentType: 'javascript' },
      { path: '/models/tiny_face_detector_model-weights_manifest.json', contentType: 'json' },
      { path: '/models/tiny_face_detector_model.bin', contentType: 'octet-stream' },
      { path: '/models/face_landmark_68_tiny_model-weights_manifest.json', contentType: 'json' },
      { path: '/models/face_landmark_68_tiny_model.bin', contentType: 'octet-stream' },
      { path: '/models/face_recognition_model-weights_manifest.json', contentType: 'json' },
      { path: '/models/face_recognition_model.bin', contentType: 'octet-stream' }
    ];
    for (const sc of staticChecks) {
      const r = await fetch(`${baseUrl}${sc.path}`);
      assert.equal(r.status, 200, `${sc.path} should return 200`);
      assert.ok((r.headers.get('content-type') || '').includes(sc.contentType), `${sc.path} content-type`);
      assert.ok((r.headers.get('cache-control') || '').includes('max-age=604800'), `${sc.path} cache-control`);
    }

    // 0b. schema_version atualizado
    const meta = await db.prepare("SELECT value FROM app_schema_meta WHERE key='schema_version'").get();
    assert.ok(String(meta?.value || '') >= '2026-12-26-v2', `schema_version deve ser >= 2026-12-26-v2 (atual: ${meta?.value})`);

    // 1. Registrar cliente
    const regRes = await fetch(`${baseUrl}/api/customer/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        first_name: 'Ana',
        last_name: 'Teste',
        email: custEmail,
        password: custPass,
        lgpd_accepted: true
      })
    });
    assert.equal(regRes.status, 201);
    const regData = await regRes.json();
    assert.equal(regData.face_recognition_enabled, false);
    const custCookie = regRes.headers.get('set-cookie').split(';')[0];

    // 2. /me reporta enabled: false
    const me1 = await fetch(`${baseUrl}/api/customer/me`, { headers: { Cookie: custCookie } });
    assert.equal(me1.status, 200);
    const me1Data = await me1.json();
    assert.equal(me1Data.face_recognition?.enabled, false);

    // 3. Login facial antes de cadastrar -> 404 FACE_NOT_ENROLLED
    const startBefore = await fetch(`${baseUrl}/api/customer/face/login/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: custEmail })
    });
    assert.equal(startBefore.status, 404);
    assert.equal((await startBefore.json()).code, 'FACE_NOT_ENROLLED');

    // 4. Cadastro sem LGPD -> 400 LGPD_BIOMETRIC_REQUIRED
    const faceBase = makeVector(42);
    const samples = [faceBase, addNoise(faceBase, 0.01), addNoise(faceBase, -0.008)];
    const noLgpd = await fetch(`${baseUrl}/api/customer/face/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ descriptors: samples, lgpd_accepted: false })
    });
    assert.equal(noLgpd.status, 400);
    assert.equal((await noLgpd.json()).code, 'LGPD_BIOMETRIC_REQUIRED');

    // 5. Cadastro válido (3 amostras + LGPD)
    const enrollRes = await fetch(`${baseUrl}/api/customer/face/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ descriptors: samples, lgpd_accepted: true, device_label: 'Webcam Teste' })
    });
    assert.equal(enrollRes.status, 201);
    const enrollData = await enrollRes.json();
    assert.equal(enrollData.face_recognition.enabled, true);
    assert.equal(enrollData.face_recognition.samples_count, 3);

    // 6. Garantir que NÃO existe imagem no banco, apenas vetor 128D + lgpd_accepted_at
    const dbFactor = await db.prepare("SELECT public_key FROM user_auth_factors WHERE user_id=? AND factor_type='face_recognition'").get(regData.account.user_id);
    assert.ok(dbFactor?.public_key);
    assert.ok(!dbFactor.public_key.includes('data:image'));
    const stored = JSON.parse(dbFactor.public_key);
    assert.equal(stored.descriptor.length, 128);
    assert.ok(stored.lgpd_accepted_at);

    // 7. Login facial 1:1 com vetor próximo (sucesso)
    const loginStart = await fetch(`${baseUrl}/api/customer/face/login/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: custEmail })
    });
    assert.equal(loginStart.status, 200);
    const { challenge_id } = await loginStart.json();
    assert.ok(challenge_id);

    const closeProbe = addNoise(faceBase, 0.015);
    assert.ok(euclideanDistance(stored.descriptor, closeProbe) <= FACE_DISTANCE_THRESHOLD);

    const loginVer = await fetch(`${baseUrl}/api/customer/face/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge_id, descriptor: closeProbe })
    });
    assert.equal(loginVer.status, 200);
    assert.ok((loginVer.headers.get('set-cookie') || '').includes('account_session='));
    const loginVerData = await loginVer.json();
    assert.equal(loginVerData.account.email, custEmail);
    assert.equal(loginVerData.face_recognition_enabled, true);

    // 8. Replay do mesmo challenge_id -> 400 INVALID_CHALLENGE
    const replayRes = await fetch(`${baseUrl}/api/customer/face/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge_id, descriptor: closeProbe })
    });
    assert.equal(replayRes.status, 400);
    assert.equal((await replayRes.json()).code, 'INVALID_CHALLENGE');

    // 9. Vetor incompatível -> 401; após 5 falhas -> 429 RATE_LIMITED
    const wrongVec = makeVector(777);
    let lastStatus = 0;
    for (let i = 0; i < 6; i++) {
      const st = await fetch(`${baseUrl}/api/customer/face/login/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: custEmail })
      });
      if (st.status === 429) {
        lastStatus = 429;
        break;
      }
      assert.equal(st.status, 200);
      const { challenge_id: cid } = await st.json();
      const vr = await fetch(`${baseUrl}/api/customer/face/login/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challenge_id: cid, descriptor: wrongVec })
      });
      lastStatus = vr.status;
      if (i < 5) assert.equal(vr.status, 401);
    }
    assert.equal(lastStatus, 429, 'Expected 429 after 5 failed facial login attempts');

    // 10. Conta Master também funciona com Reconhecimento Facial 1:1
    const mReg = await fetch(`${baseUrl}/api/customer/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        first_name: 'Admin',
        last_name: 'Master',
        email: masterEmail,
        password: masterPass,
        lgpd_accepted: true
      })
    });
    assert.equal(mReg.status, 201);
    const mRegData = await mReg.json();
    const mCookie = mReg.headers.get('set-cookie').split(';')[0];
    await db.prepare("UPDATE users SET role_global='platform_admin' WHERE id=?").run(mRegData.account.user_id);

    const mBase = makeVector(123);
    const mEnroll = await fetch(`${baseUrl}/api/customer/face/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: mCookie },
      body: JSON.stringify({ descriptors: [mBase, addNoise(mBase, 0.005), addNoise(mBase, -0.005)], lgpd_accepted: true })
    });
    assert.equal(mEnroll.status, 201);

    const mStart = await fetch(`${baseUrl}/api/customer/face/login/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: masterEmail })
    });
    assert.equal(mStart.status, 200);
    const { challenge_id: mCid } = await mStart.json();
    const mVer = await fetch(`${baseUrl}/api/customer/face/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge_id: mCid, descriptor: addNoise(mBase, 0.006) })
    });
    assert.equal(mVer.status, 200);
    assert.equal((await mVer.json()).account.is_master, true);

    // 11. Login com senha informa face_recognition_enabled: true
    const pwLogin = await fetch(`${baseUrl}/api/customer/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: masterEmail, password: masterPass })
    });
    assert.equal(pwLogin.status, 200);
    assert.equal((await pwLogin.json()).face_recognition_enabled, true);

    // 12. DELETE /api/customer/face desativa
    const delRes = await fetch(`${baseUrl}/api/customer/face`, {
      method: 'DELETE',
      headers: { Cookie: mCookie }
    });
    assert.equal(delRes.status, 200);
    const meAfter = await fetch(`${baseUrl}/api/customer/me`, { headers: { Cookie: mCookie } });
    assert.equal((await meAfter.json()).face_recognition?.enabled, false);
  } finally {
    // Limpa registros de teste
    await db.prepare('DELETE FROM users WHERE email IN (?, ?)').run(custEmail, masterEmail).catch(() => {});
    await db.prepare('DELETE FROM customer_rate_limits WHERE client_key LIKE ? OR client_key LIKE ?')
      .run(`face_login:${custEmail}:%`, `face_login:${masterEmail}:%`).catch(() => {});
    server.close();
  }
});
