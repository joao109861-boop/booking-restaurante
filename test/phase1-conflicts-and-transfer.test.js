import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import handleRequest from '../server.js';
import { createDatabase } from '../db-adapter.js';
import {
  ensureReservationTransferSchema,
  toAbsoluteMinutes,
  windowsOverlapWithMargin
} from '../lib/reservations/conflicts-and-transfer.js';

function futureDateStr(daysAhead = 5) {
  const d = new Date(Date.now() + daysAhead * 86400000);
  return d.toISOString().slice(0, 10);
}

test('Fase 1 unit: virada de meia-noite e margem de deslocamento de 30 min', () => {
  const s1 = toAbsoluteMinutes('2026-12-27', '23:30');
  const s2 = toAbsoluteMinutes('2026-12-28', '00:15');
  assert.equal(windowsOverlapWithMargin(s1, 90, s2, 90, 30), true);

  // 12:30 (90m -> 14:00) vs 20:00 -> sem conflito
  const lunch = toAbsoluteMinutes('2026-12-27', '12:30');
  const dinner = toAbsoluteMinutes('2026-12-27', '20:00');
  assert.equal(windowsOverlapWithMargin(lunch, 90, dinner, 90, 30), false);

  // 19:30 (90m -> 21:00) + 30m margem = 21:30 -> 21:15 conflita, 21:35 não conflita
  const r1 = toAbsoluteMinutes('2026-12-27', '19:30');
  const rClose = toAbsoluteMinutes('2026-12-27', '21:15');
  const rSafe = toAbsoluteMinutes('2026-12-27', '21:35');
  assert.equal(windowsOverlapWithMargin(r1, 90, rClose, 90, 30), true);
  assert.equal(windowsOverlapWithMargin(r1, 90, rSafe, 90, 30), false);
});

test('Fase 1 integration: conflitos cross-restaurant, mesmo restaurante, turnos, terceiro, cancel-and-replace e transferência', async () => {
  const server = createServer(handleRequest);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const db = await createDatabase();
  await ensureReservationTransferSchema(db);

  const tag = randomUUID().slice(0, 8);
  const restAId = `p1-ra-${tag}`, restASlug = `p1-rest-a-${tag}`, areaA = `p1-aa-${tag}`, tblA1 = `p1-ta1-${tag}`, tblA2 = `p1-ta2-${tag}`;
  const restBId = `p1-rb-${tag}`, restBSlug = `p1-rest-b-${tag}`, areaB = `p1-ab-${tag}`, tblB1 = `p1-tb1-${tag}`, tokB1 = `p1-tokb1-${tag}`;
  const restCId = `p1-rc-${tag}`, restCSlug = `p1-rest-c-${tag}`, areaC = `p1-ac-${tag}`, tblC1 = `p1-tc1-${tag}`;
  const d1 = futureDateStr(7);
  const dNext = futureDateStr(8);

  const emailOwner = `p1-owner-${tag}@teste.local`;
  const emailOther = `p1-other-${tag}@teste.local`;
  const emailBusy = `p1-busy-${tag}@teste.local`;
  const emailClean = `p1-clean-${tag}@teste.local`;
  const phoneOwner = `+55119${String(Math.floor(10000000 + Math.random() * 89999999))}`;
  const phoneBusy = `+55119${String(Math.floor(10000000 + Math.random() * 89999999))}`;
  const phoneClean = `+55119${String(Math.floor(10000000 + Math.random() * 89999999))}`;

  try {
    // Seed 3 restaurantes
    for (const [id, slug, name, aid, tids] of [
      [restAId, restASlug, 'Restaurante Alpha', areaA, [[tblA1, 'A01', `toka1-${tag}`], [tblA2, 'A02', `toka2-${tag}`]]],
      [restBId, restBSlug, 'Restaurante Beta', areaB, [[tblB1, 'B01', tokB1]]],
      [restCId, restCSlug, 'Restaurante Gamma', areaC, [[tblC1, 'C01', `tokc1-${tag}`]]]
    ]) {
      await db.prepare("INSERT INTO restaurants (id, slug, name, city, country_code, status, currency_code, timezone) VALUES (?, ?, ?, 'São Paulo', 'BR', 'published', 'BRL', 'America/Sao_Paulo')").run(id, slug, name);
      await db.prepare("INSERT INTO dining_areas (id, restaurant_id, name, kind) VALUES (?, ?, 'Salão', 'indoor')").run(aid, id);
      for (const [tid, code, tok] of tids) {
        await db.prepare("INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, current_status, qr_code_token, active) VALUES (?, ?, ?, ?, 1, 6, 'available', ?, 1)").run(tid, id, aid, code, tok);
      }
    }

    const reg = async (first, email, phone) => {
      const r = await fetch(`${baseUrl}/api/customer/auth/register`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ first_name: first, last_name: 'Teste', email, password: 'Password123!', lgpd_accepted: true })
      });
      assert.equal(r.status, 201);
      const data = await r.json();
      const cookie = r.headers.get('set-cookie').split(';')[0];
      await db.prepare('UPDATE users SET phone=? WHERE id=?').run(phone, data.account.user_id);
      return { account: data.account, cookie };
    };

    const uOwner = await reg('João', emailOwner, phoneOwner);
    const uOther = await reg('Outro', emailOther, `+55119${String(Math.floor(10000000 + Math.random() * 89999999))}`);
    const uBusy = await reg('Ocupado', emailBusy, phoneBusy);
    const uClean = await reg('Livre', emailClean, phoneClean);

    // 1. João reserva Restaurante A às 20:00
    const rA = await fetch(`${baseUrl}/api/public/restaurants/${restASlug}/reservations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({
        customer_name: 'João Teste', customer_phone: phoneOwner, customer_email: emailOwner,
        adults_count: 2, reservation_date: d1, reservation_time: '20:00', table_ids: [tblA1]
      })
    });
    assert.equal(rA.status, 201);
    const resA = (await rA.json()).reservation;

    // 2. João tenta reservar Restaurante B às 20:30 -> 409 CUSTOMER_TIME_CONFLICT (same_restaurant: false)
    const rB = await fetch(`${baseUrl}/api/public/restaurants/${restBSlug}/reservations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({
        customer_name: 'João Teste', customer_phone: phoneOwner, customer_email: emailOwner,
        adults_count: 2, reservation_date: d1, reservation_time: '20:30', table_ids: [tblB1]
      })
    });
    assert.equal(rB.status, 409);
    const rBData = await rB.json();
    assert.equal(rBData.code, 'CUSTOMER_TIME_CONFLICT');
    assert.equal(rBData.same_restaurant, false);

    // 3. Burla com OUTRA conta mas MESMO telefone -> bloqueado 409!
    const rPhoneSpoof = await fetch(`${baseUrl}/api/public/restaurants/${restBSlug}/reservations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOther.cookie },
      body: JSON.stringify({
        customer_name: 'Outro Teste', customer_phone: phoneOwner, customer_email: emailOther,
        adults_count: 2, reservation_date: d1, reservation_time: '20:00', table_ids: [tblB1]
      })
    });
    assert.equal(rPhoneSpoof.status, 409);
    assert.equal((await rPhoneSpoof.json()).code, 'CUSTOMER_TIME_CONFLICT');

    // 4. Mesmo restaurante em outra mesa no mesmo horário -> 409 com same_restaurant: true
    const rSameRest = await fetch(`${baseUrl}/api/public/restaurants/${restASlug}/reservations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({
        customer_name: 'João Teste', customer_phone: phoneOwner, customer_email: emailOwner,
        adults_count: 2, reservation_date: d1, reservation_time: '20:00', table_ids: [tblA2]
      })
    });
    assert.equal(rSameRest.status, 409);
    assert.equal((await rSameRest.json()).same_restaurant, true);

    // 5. Turno diferente no mesmo dia (almoço 12:30) -> permitido 201!
    const rLunch = await fetch(`${baseUrl}/api/public/restaurants/${restBSlug}/reservations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({
        customer_name: 'João Teste', customer_phone: phoneOwner, customer_email: emailOwner,
        adults_count: 2, reservation_date: d1, reservation_time: '12:30', table_ids: [tblB1]
      })
    });
    assert.equal(rLunch.status, 201);

    // 6. Exceção "para outra pessoa": 1ª permitida, 2ª no mesmo horário bloqueada
    const rTp1 = await fetch(`${baseUrl}/api/public/restaurants/${restCSlug}/reservations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({
        customer_name: 'Carlos Parente', customer_phone: '+5511977776666', customer_email: 'carlos.parente@teste.local',
        adults_count: 2, reservation_date: d1, reservation_time: '20:00', table_ids: [tblC1], booking_for_other: true
      })
    });
    assert.equal(rTp1.status, 201);
    const rTp2 = await fetch(`${baseUrl}/api/public/restaurants/${restBSlug}/reservations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({
        customer_name: 'Pedro Amigo', customer_phone: '+5511977775555', customer_email: 'pedro.amigo@teste.local',
        adults_count: 2, reservation_date: d1, reservation_time: '20:00', table_ids: [tblB1], booking_for_other: true
      })
    });
    assert.equal(rTp2.status, 409);
    assert.equal((await rTp2.json()).code, 'THIRD_PARTY_LIMIT_REACHED');

    // 7. Cancel-and-replace com sinal pago -> exige confirmação em 2 passos e retém sinal!
    await db.prepare("UPDATE reservations SET deposit_status='paid', deposit_amount=50 WHERE id=?").run(resA.id);
    const crNoConfirm = await fetch(`${baseUrl}/api/public/reservations/${resA.id}/cancel-and-replace`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({ confirm_forfeit_deposit: false })
    });
    assert.equal(crNoConfirm.status, 409);
    assert.equal((await crNoConfirm.json()).code, 'DEPOSIT_FORFEIT_CONFIRMATION_REQUIRED');

    const crConfirmed = await fetch(`${baseUrl}/api/public/reservations/${resA.id}/cancel-and-replace`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({ confirm_forfeit_deposit: true })
    });
    assert.equal(crConfirmed.status, 200);
    const crOut = await crConfirmed.json();
    assert.equal(crOut.deposit_forfeited, true);
    const resAAfter = await db.prepare('SELECT status, deposit_status FROM reservations WHERE id=?').get(resA.id);
    assert.equal(resAAfter.status, 'cancelled');
    assert.equal(resAAfter.deposit_status, 'paid'); // retido!

    // 8. Agora João está livre! Reserva em Beta às 20:00 e faz check-in + gera link de transferência
    const rBNow = await fetch(`${baseUrl}/api/public/restaurants/${restBSlug}/reservations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({
        customer_name: 'João Teste', customer_phone: phoneOwner, customer_email: emailOwner,
        adults_count: 2, reservation_date: dNext, reservation_time: '20:00', table_ids: [tblB1]
      })
    });
    assert.equal(rBNow.status, 201);
    const resB = (await rBNow.json()).reservation;
    await db.prepare("UPDATE reservations SET status='checked_in' WHERE id=?").run(resB.id);

    // Usuário ocupado cria reserva no mesmo horário em Alpha
    const rBusy = await fetch(`${baseUrl}/api/public/restaurants/${restASlug}/reservations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uBusy.cookie },
      body: JSON.stringify({
        customer_name: 'Ocupado Teste', customer_phone: phoneBusy, customer_email: emailBusy,
        adults_count: 2, reservation_date: dNext, reservation_time: '20:00', table_ids: [tblA1]
      })
    });
    assert.equal(rBusy.status, 201);

    // Gera transferência (com group_assumes_all: true)
    const trCreate = await fetch(`${baseUrl}/api/public/reservations/${resB.id}/transfer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({ deposit_handling: 'keep_on_table', group_assumes_all: true })
    });
    assert.equal(trCreate.status, 201);
    const trData = await trCreate.json();

    // Sem login -> 401
    const trUnauth = await fetch(`${baseUrl}/api/public/reservation-transfers/${trData.share_token}/accept`, { method: 'POST' });
    assert.equal(trUnauth.status, 401);

    // Usuário ocupado -> 409 CUSTOMER_TIME_CONFLICT
    const trBusy = await fetch(`${baseUrl}/api/public/reservation-transfers/${trData.share_token}/accept`, {
      method: 'POST', headers: { Cookie: uBusy.cookie }
    });
    assert.equal(trBusy.status, 409);
    assert.equal((await trBusy.json()).code, 'CUSTOMER_TIME_CONFLICT');

    // Usuário limpo -> 200 OK! Dono anterior é liberado e original_customer_id é preservado!
    const trAccept = await fetch(`${baseUrl}/api/public/reservation-transfers/${trData.share_token}/accept`, {
      method: 'POST', headers: { Cookie: uClean.cookie }
    });
    assert.equal(trAccept.status, 200);
    const resBAfter = await db.prepare('SELECT customer_id, original_customer_id FROM reservations WHERE id=?').get(resB.id);
    assert.equal(resBAfter.customer_id, uClean.account.customer_id);
    assert.equal(resBAfter.original_customer_id, uOwner.account.customer_id);

    // João agora consegue reservar em Alpha no MESMO horário (agenda limpa!)
    const rOwnerFree = await fetch(`${baseUrl}/api/public/restaurants/${restASlug}/reservations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({
        customer_name: 'João Teste', customer_phone: phoneOwner, customer_email: emailOwner,
        adults_count: 2, reservation_date: dNext, reservation_time: '20:00', table_ids: [tblA2]
      })
    });
    assert.equal(rOwnerFree.status, 201);
  } finally {
    await db.prepare('DELETE FROM restaurants WHERE id IN (?, ?, ?)').run(restAId, restBId, restCId).catch(() => {});
    await db.prepare('DELETE FROM users WHERE email IN (?, ?, ?, ?)').run(emailOwner, emailOther, emailBusy, emailClean).catch(() => {});
    server.close();
  }
});
