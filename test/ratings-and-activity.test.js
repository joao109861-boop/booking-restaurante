import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import handleRequest from '../server.js';
import { createDatabase } from '../db-adapter.js';
import {
  computeFifoRatingSummary,
  ensureRatingsSchema,
  getRatingBand,
  submitVisitRating,
  verifyFifoIntegrityForTarget
} from '../lib/ratings-fifo.js';
import {
  awardActivityPoints,
  ensureActivityPointsSchema,
  getCustomerActivitySummary,
  resolveActivityLevel
} from '../lib/customers/activity-points.js';
import { buildVisitDiagnosticReport } from '../lib/reports/visit-report-analyzer.js';
import { renderVisitReportPdfBuffer } from '../lib/reports/visit-report-pdf.js';

test('unit: computeFifoRatingSummary, 5 color bands e resolveActivityLevel', () => {
  // 5 faixas de cor (vermelho -> verde claro)
  assert.equal(getRatingBand(0.8, 1).key, 'red');
  assert.equal(getRatingBand(1.4, 2).bg, '#dc2626');
  assert.equal(getRatingBand(2.0, 3).key, 'orange');
  assert.equal(getRatingBand(3.0, 4).key, 'yellow');
  assert.equal(getRatingBand(4.0, 5).key, 'lime');
  assert.equal(getRatingBand(4.6, 6).key, 'lightgreen');
  assert.equal(getRatingBand(null, 0).key, 'none');

  // Pilha FIFO-10 pura: 15 notas (mais recentes primeiro) -> só as 10 primeiras entram
  const newestFirst = [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 0, 0, 0, 0, 0];
  const s = computeFifoRatingSummary(newestFirst);
  assert.equal(s.fifo_count, 10);
  assert.equal(s.fifo_avg, 5.0);
  assert.equal(s.band.key, 'lightgreen');

  // Todas as notas de 0 a 5 entram (sem descarte de outlier)
  const mixed = [0, 5, 0, 5];
  const sm = computeFifoRatingSummary(mixed);
  assert.equal(sm.fifo_count, 4);
  assert.equal(sm.fifo_avg, 2.5);
  assert.equal(sm.band.key, 'yellow');

  // Níveis Bronze -> Prata -> Ouro -> Diamante
  assert.equal(resolveActivityLevel(0).level_key, 'bronze');
  assert.equal(resolveActivityLevel(149).level_key, 'bronze');
  assert.equal(resolveActivityLevel(150).level_key, 'prata');
  assert.equal(resolveActivityLevel(399).level_key, 'prata');
  assert.equal(resolveActivityLevel(400).level_key, 'ouro');
  assert.equal(resolveActivityLevel(800).level_key, 'diamante');
  assert.equal(resolveActivityLevel(950).progress_pct, 100);
});

test('integration: avaliações 0–5 FIFO-10, anti-duplicidade, elegibilidade, pontos 1–10, sort best_rated e PDF', async () => {
  const server = createServer(handleRequest);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const db = await createDatabase();
  await ensureRatingsSchema(db);
  await ensureActivityPointsSchema(db);

  const tag = randomUUID().slice(0, 8);
  const restId = `rest-ra-${tag}`;
  const restSlug = `bistro-ra-${tag}`;
  const restLowId = `rest-low-${tag}`;
  const restLowSlug = `bistro-low-${tag}`;
  const areaId = `area-ra-${tag}`;
  const tableId = `tbl-ra-${tag}`;
  const tableToken = `tok-ra-${tag}`;
  const catId = `cat-ra-${tag}`;
  const prodDelivId = `prod-d-${tag}`;
  const prodUndelivId = `prod-u-${tag}`;
  const waiterId = `w-ra-${tag}`;
  const resId = `res-ra-${tag}`;
  const ordDelivId = `ord-d-${tag}`;
  const ordPendId = `ord-p-${tag}`;
  const oiDelivId = `oi-d-${tag}`;
  const oiPendId = `oi-p-${tag}`;
  const sessId = `sess-ra-${tag}`;
  const email = `ra-user-${tag}@teste.local`;
  let userId = null;
  let customerId = null;

  try {
    // 1. Verificar schema_version
    const meta = await db.prepare("SELECT value FROM app_schema_meta WHERE key='schema_version'").get();
    assert.match(String(meta?.value || ''), /^\d{4}-\d{2}-\d{2}-v\d+$/);

    // 2. Registrar usuário
    const reg = await fetch(`${baseUrl}/api/customer/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ first_name: 'Maria', last_name: 'Avalia', email, password: 'Password123!', lgpd_accepted: true })
    });
    assert.equal(reg.status, 201);
    const regData = await reg.json();
    userId = regData.account.user_id;
    customerId = regData.account.customer_id;
    const cookie = reg.headers.get('set-cookie').split(';')[0];

    // 3. Seed restaurante, mesa, cardápio, garçom, reserva, sessão e pedidos
    await db.prepare("INSERT INTO restaurants (id, slug, name, city, country_code, status, currency_code) VALUES (?, ?, 'Bistrô Nota Alta', 'São Paulo', 'BR', 'published', 'BRL')").run(restId, restSlug);
    await db.prepare("INSERT INTO restaurants (id, slug, name, city, country_code, status, currency_code) VALUES (?, ?, 'Bistrô Nota Baixa', 'São Paulo', 'BR', 'published', 'BRL')").run(restLowId, restLowSlug);
    await db.prepare("INSERT INTO dining_areas (id, restaurant_id, name, kind) VALUES (?, ?, 'Salão', 'indoor')").run(areaId, restId);
    await db.prepare("INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, current_status, current_reservation_id, qr_code_token, active) VALUES (?, ?, ?, 'M01', 1, 4, 'occupied', ?, ?, 1)").run(tableId, restId, areaId, resId, tableToken);
    await db.prepare("INSERT INTO waiters (id, restaurant_id, name, code, active) VALUES (?, ?, 'Garçom Top', 'GT', 1)").run(waiterId, restId);
    await db.prepare("INSERT INTO product_categories (id, restaurant_id, name, sort_order, active) VALUES (?, ?, 'Pratos', 1, 1)").run(catId, restId);
    await db.prepare("INSERT INTO products (id, restaurant_id, category_id, name, price, currency_code, active, availability_status) VALUES (?, ?, ?, 'Filé Especial', 89, 'BRL', 1, 'available')").run(prodDelivId, restId, catId);
    await db.prepare("INSERT INTO products (id, restaurant_id, category_id, name, price, currency_code, active, availability_status) VALUES (?, ?, ?, 'Prato Pendente', 59, 'BRL', 1, 'available')").run(prodUndelivId, restId, catId);
    await db.prepare("INSERT INTO reservations (id, restaurant_id, customer_id, customer_name, customer_phone, reservation_date, reservation_time, status) VALUES (?, ?, ?, 'Maria Avalia', '+5511999990000', '2026-12-27', '20:00', 'checked_in')").run(resId, restId, customerId);
    await db.prepare("INSERT INTO table_sessions (id, restaurant_id, table_id, reservation_id, waiter_id, status, occupied_at) VALUES (?, ?, ?, ?, ?, 'open', CURRENT_TIMESTAMP)").run(sessId, restId, tableId, resId, waiterId);
    await db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, reservation_id, table_session_id, waiter_id, status) VALUES (?, ?, ?, ?, ?, ?, 'delivered')").run(ordDelivId, restId, tableId, resId, sessId, waiterId);
    await db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, 1, 89)").run(oiDelivId, ordDelivId, prodDelivId);
    await db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, reservation_id, table_session_id, waiter_id, status) VALUES (?, ?, ?, ?, ?, ?, 'preparing')").run(ordPendId, restId, tableId, resId, sessId, waiterId);
    await db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, 1, 59)").run(oiPendId, ordPendId, prodUndelivId);

    // 4. Validação: nota fora de 0..5 ou decimal -> 400
    for (const badScore of [6, -1, 2.5]) {
      const rBad = await fetch(`${baseUrl}/api/public/tables/${tableToken}/ratings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ reservation_id: resId, target_type: 'restaurant', target_id: restId, score: badScore })
      });
      assert.equal(rBad.status, 400, `score=${badScore} deve retornar 400`);
    }

    // 5. Elegibilidade: prato não entregue -> 403
    const rUndeliv = await fetch(`${baseUrl}/api/public/tables/${tableToken}/ratings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ reservation_id: resId, target_type: 'product', target_id: prodUndelivId, score: 4 })
    });
    assert.equal(rUndeliv.status, 403);
    assert.equal((await rUndeliv.json()).code, 'ITEM_NOT_DELIVERED');

    // 6. Avaliar restaurante + atendimento + item entregue -> ganha 4 + 4 + 2 + 5 (bônus completo) = 15 pts
    const rValid = await fetch(`${baseUrl}/api/public/tables/${tableToken}/ratings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        reservation_id: resId,
        ratings: [
          { target_type: 'restaurant', target_id: restId, score: 5 },
          { target_type: 'service', target_id: restId, score: 4 },
          { target_type: 'product', target_id: prodDelivId, score: 5 }
        ]
      })
    });
    assert.equal(rValid.status, 201);
    const rvData = await rValid.json();
    assert.equal(rvData.points_awarded, 10); // 4 + 4 + 2
    assert.equal(rvData.bonus_points_awarded, 5); // avaliação completa

    // 7. Anti-duplicidade: reavaliar o mesmo alvo na mesma visita atualiza a nota sem duplicar slot nem pontos
    const rUpdate = await fetch(`${baseUrl}/api/public/tables/${tableToken}/ratings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ reservation_id: resId, target_type: 'restaurant', target_id: restId, score: 4 })
    });
    assert.equal(rUpdate.status, 201);
    const ruData = await rUpdate.json();
    assert.equal(ruData.points_awarded, 0);
    assert.equal(ruData.results[0].aggregate.count, 1);
    assert.equal(ruData.results[0].aggregate.avg, 4);

    // 8. Motor FIFO-10 real no banco: 15 visitas distintas no restaurante baixo -> últimos 10 determinam a média
    for (let i = 1; i <= 15; i++) {
      const dummyResId = `res-fifo-${tag}-${i}`;
      await db.prepare("INSERT INTO reservations (id, restaurant_id, customer_id, customer_name, customer_phone, reservation_date, reservation_time, status) VALUES (?, ?, ?, 'FIFO', '+5511999991111', '2026-12-27', '20:00', 'completed')").run(dummyResId, restLowId, customerId);
      const score = i <= 5 ? 5 : 1; // 5 primeiros = 5, 10 últimos = 1 -> média FIFO-10 deve ser 1.0 (vermelho)
      await submitVisitRating(db, {
        restaurantId: restLowId,
        targetType: 'restaurant',
        targetId: restLowId,
        score,
        reservationId: dummyResId,
        visitKey: `res:${dummyResId}`,
        now: new Date(Date.now() + i * 1000)
      });
    }
    const fifoCheck = await verifyFifoIntegrityForTarget(db, { targetType: 'restaurant', targetId: restLowId });
    assert.equal(fifoCheck.ok, true);
    assert.equal(fifoCheck.fifoCount, 10);
    assert.equal(fifoCheck.totalCount, 15);
    assert.equal(fifoCheck.storedAvg, 1.0);
    assert.equal(fifoCheck.band.key, 'red');

    // 9. GET /api/public/restaurants?sort=best_rated ordena o 4.0 antes do 1.0
    const listRes = await fetch(`${baseUrl}/api/public/restaurants?sort=best_rated`);
    const listData = await listRes.json();
    const idxHigh = listData.restaurants.findIndex(r => r.id === restId);
    const idxLow = listData.restaurants.findIndex(r => r.id === restLowId);
    assert.ok(idxHigh !== -1 && idxLow !== -1 && idxHigh < idxLow, 'Melhor avaliado deve vir primeiro');

    // 10. Anti-spam de compartilhamento: 1x por alvo/30d e máx 3 por dia
    const sh1 = await fetch(`${baseUrl}/api/customer/shares`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ target_type: 'restaurant', target_id: restId })
    });
    assert.equal((await sh1.json()).awarded, true);
    const shDup = await fetch(`${baseUrl}/api/customer/shares`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ target_type: 'restaurant', target_id: restId })
    });
    assert.equal((await shDup.json()).awarded, false);
    for (const tid of ['p1', 'p2', 'p3']) {
      await fetch(`${baseUrl}/api/customer/shares`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ target_type: 'product', target_id: `${tid}-${tag}` })
      });
    }
    const shLimit = await fetch(`${baseUrl}/api/customer/shares`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ target_type: 'product', target_id: `p4-${tag}` })
    });
    assert.equal((await shLimit.json()).reason, 'daily_limit');

    // 11. Penalidade no-show (-10) nunca deixa saldo negativo
    const nsTest = await awardActivityPoints(db, {
      userId, customerId, restaurantId: restId, reservationId: resId,
      actionKey: 'no_show_penalty', targetKey: `ns:${resId}`
    });
    assert.equal(nsTest.awarded, true);
    assert.equal(nsTest.points, -10);
    const actSummary = await getCustomerActivitySummary(db, userId, { customerId });
    assert.ok(actSummary.valid_points_balance >= 0);

    // 12. Relatório de visita + PDF incluem ratingsAudit e activityPoints
    const report = await buildVisitDiagnosticReport(db, {
      dateKey: '2026-12-27',
      visit: {
        id: `vis-ra-${tag}`,
        restaurant_id: restId,
        restaurant_slug: restSlug,
        reservation_id: resId,
        table_id: tableId,
        table_code: 'M01',
        status: 'completed',
        phase: 'completed',
        state_json: JSON.stringify({})
      }
    });
    assert.ok(report.stages.stage5.ratingsAudit.length >= 3);
    assert.ok(report.stages.stage5.ratingsAudit.every(r => r.ok === true));
    assert.ok(report.stages.stage5.activityPoints.summary !== null);
    const pdfBuf = await renderVisitReportPdfBuffer(report);
    assert.ok(Buffer.isBuffer(pdfBuf) && pdfBuf.length > 1000);
  } finally {
    await db.prepare('DELETE FROM customer_activity_ledger WHERE user_id=?').run(userId).catch(() => {});
    await db.prepare('DELETE FROM customer_activity_summary WHERE user_id=?').run(userId).catch(() => {});
    await db.prepare('DELETE FROM rating_samples WHERE restaurant_id IN (?, ?)').run(restId, restLowId).catch(() => {});
    await db.prepare('DELETE FROM rating_aggregates WHERE restaurant_id IN (?, ?)').run(restId, restLowId).catch(() => {});
    await db.prepare('DELETE FROM restaurants WHERE id IN (?, ?)').run(restId, restLowId).catch(() => {});
    await db.prepare('DELETE FROM users WHERE email=?').run(email).catch(() => {});
    server.close();
  }
});
