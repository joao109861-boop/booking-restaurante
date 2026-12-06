import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';
import { WhatsAppCloudProvider, extractWhatsAppButtonDecisions } from '../lib/notifications/whatsapp-provider.js';

function createMockReq(method, url, bodyObj = null) {
  const payload = bodyObj !== null ? JSON.stringify(bodyObj) : '';
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: 'localhost:3000' };
  stream.socket = { remoteAddress: '127.0.0.1' };
  return stream;
}

function createMockRes() {
  let statusCode = 200;
  let rawBody = '';
  return {
    headersSent: false,
    writeHead(code) {
      statusCode = code;
      this.headersSent = true;
    },
    end(chunk = '') {
      rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    },
    get result() {
      let json = null;
      try { json = rawBody ? JSON.parse(rawBody) : null; } catch { json = null; }
      return { statusCode, rawBody, json };
    }
  };
}

test('WhatsAppCloudProvider envia botões Sim/Não na Meta Graph API e faz fallback seguro sem chaves', async () => {
  const unconfigured = new WhatsAppCloudProvider({ accessToken: '', phoneNumberId: '' });
  const fb = await unconfigured.sendCheckinApprovalPrompt({
    toPhone: '+595981112233',
    guestName: 'Carlos',
    tableCode: 'Mesa 05',
    restaurantName: 'Casa Assunção',
    approvalToken: 'chk_test_1'
  });
  assert.equal(fb.sent, false);
  assert.equal(fb.channel, 'fallback_link');

  let capturedUrl = null;
  let capturedBody = null;
  const configured = new WhatsAppCloudProvider({
    accessToken: 'meta-secret-token',
    phoneNumberId: '123456789',
    fetchFn: async (url, init) => {
      capturedUrl = url;
      capturedBody = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.123' }] }) };
    }
  });
  const sent = await configured.sendCheckinApprovalPrompt({
    toPhone: '+595981112233',
    guestName: 'Carlos',
    tableCode: 'Mesa 05',
    restaurantName: 'Casa Assunção',
    approvalToken: 'chk_test_1'
  });
  assert.equal(sent.sent, true);
  assert.equal(sent.channel, 'whatsapp_cloud_api');
  assert.ok(capturedUrl.includes('/123456789/messages'));
  assert.equal(capturedBody.to, '595981112233');
  assert.equal(capturedBody.interactive.action.buttons[0].reply.id, 'checkin_approve:chk_test_1');
  assert.equal(capturedBody.interactive.action.buttons[1].reply.id, 'checkin_deny:chk_test_1');

  const extracted = extractWhatsAppButtonDecisions({
    entry: [{ changes: [{ value: { messages: [{ from: '595981112233', interactive: { button_reply: { id: 'checkin_approve:chk_test_1' } } }] } }] }]
  });
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].decision, 'approve');
  assert.equal(extracted[0].token, 'chk_test_1');
});

test('fluxo completo de check-in de convidado: pré-autorização, solicitação + webhook Sim e Não (chama garçom)', async () => {
  const db = new DatabaseSync(new URL('../data/booking-restaurantes.sqlite', import.meta.url).pathname);
  const restId = '00000000-0000-4000-8000-000000000951';
  const slug = 'teste-guest-checkin';
  const areaId = '00000000-0000-4000-8000-000000000952';
  const table1 = '00000000-0000-4000-8000-000000000953';
  const table2 = '00000000-0000-4000-8000-000000000954';
  const qr1 = 'token-guest-m1';
  const qr2 = 'token-guest-m2';
  const res1 = '00000000-0000-4000-8000-000000000955';
  const res2 = '00000000-0000-4000-8000-000000000956';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(
    restId, slug, 'Restaurante Convidados', 'published', 'America/Asuncion', 'PYG'
  );
  db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
  db.prepare("INSERT INTO reservations (id,restaurant_id,customer_name,customer_phone,reservation_date,reservation_time,status) VALUES (?,?,?,?,?,?,?)").run(
    res1, restId, 'Titular Um', '+595981999111', '2026-12-24', '20:00', 'confirmed'
  );
  db.prepare("INSERT INTO reservations (id,restaurant_id,customer_name,customer_phone,reservation_date,reservation_time,status) VALUES (?,?,?,?,?,?,?)").run(
    res2, restId, 'Titular Dois', '+595981999222', '2026-12-24', '20:30', 'confirmed'
  );
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,current_status,current_reservation_id,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,?,1)").run(
    table1, restId, areaId, 'Mesa G1', 2, 4, 'reserved', res1, qr1
  );
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,current_status,current_reservation_id,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,?,1)").run(
    table2, restId, areaId, 'Mesa G2', 2, 4, 'reserved', res2, qr2
  );
  db.prepare('INSERT INTO reservation_tables (reservation_id,table_id) VALUES (?,?)').run(res1, table1);
  db.prepare('INSERT INTO reservation_tables (reservation_id,table_id) VALUES (?,?)').run(res2, table2);

  try {
    // 1. Pré-autorizar convidado na reserva 1 -> check-in automático imediato
    const preRes = createMockRes();
    await handleRequest(createMockReq('POST', `/api/public/reservations/${res1}/guests`, { guest_name: 'Ana Amiga' }), preRes);
    assert.equal(preRes.result.statusCode, 201);

    const autoReqRes = createMockRes();
    await handleRequest(createMockReq('POST', `/api/public/tables/${qr1}/guest-checkin-request`, { guest_name: 'ana amiga' }), autoReqRes);
    assert.equal(autoReqRes.result.statusCode, 200);
    assert.equal(autoReqRes.result.json.auto_checked_in, true);
    assert.equal(db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(table1).current_status, 'occupied');

    // 2. Convidado não pré-autorizado na reserva 2 solicita check-in -> cria solicitação pendente sem vazar telefone
    const req2Res = createMockRes();
    await handleRequest(createMockReq('POST', `/api/public/tables/${qr2}/guest-checkin-request`, { guest_name: 'Lucas Visitante' }), req2Res);
    assert.equal(req2Res.result.statusCode, 201);
    assert.equal(req2Res.result.json.auto_checked_in, false);
    const tokenA = req2Res.result.json.request.approval_token;
    assert.equal(req2Res.result.json.whatsapp_share_url.includes('595981999222'), false);

    // 3. Webhook GET verification
    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'verify-secret-xyz';
    const challengeRes = createMockRes();
    await handleRequest(createMockReq('GET', '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-secret-xyz&hub.challenge=98765'), challengeRes);
    assert.equal(challengeRes.result.statusCode, 200);
    assert.equal(challengeRes.result.rawBody, '98765');

    // 4. Webhook POST Sim (checkin_approve) -> libera Mesa G2 e marca checked_in
    const approveWhRes = createMockRes();
    await handleRequest(
      createMockReq('POST', '/api/webhooks/whatsapp', {
        entry: [{ changes: [{ value: { messages: [{ from: '595981999222', interactive: { button_reply: { id: `checkin_approve:${tokenA}` } } }] } }] }]
      }),
      approveWhRes
    );
    assert.equal(approveWhRes.result.statusCode, 200);
    assert.equal(db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(table2).current_status, 'occupied');
    assert.equal(db.prepare('SELECT status FROM reservations WHERE id=?').get(res2).status, 'checked_in');

    // 5. Nova solicitação recusada via Webhook POST (checkin_deny) -> aciona garçom (waiter_calls)
    db.prepare("UPDATE restaurant_tables SET current_status='reserved' WHERE id=?").run(table2);
    const req3Res = createMockRes();
    await handleRequest(createMockReq('POST', `/api/public/tables/${qr2}/guest-checkin-request`, { guest_name: 'Desconhecido' }), req3Res);
    assert.equal(req3Res.result.statusCode, 201);
    const tokenB = req3Res.result.json.request.approval_token;

    const denyWhRes = createMockRes();
    await handleRequest(
      createMockReq('POST', '/api/webhooks/whatsapp', {
        entry: [{ changes: [{ value: { messages: [{ from: '595981999222', interactive: { button_reply: { id: `checkin_deny:${tokenB}` } } }] } }] }]
      }),
      denyWhRes
    );
    assert.equal(denyWhRes.result.statusCode, 200);
    const deniedRow = db.prepare('SELECT status FROM reservation_checkin_requests WHERE approval_token=?').get(tokenB);
    assert.equal(deniedRow.status, 'denied');
    const waiterCall = db.prepare("SELECT status FROM waiter_calls WHERE table_id=? AND status='pending'").get(table2);
    assert.ok(waiterCall, 'Recusa deve gerar chamado automático de garçom');
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
    db.close();
  }
});
