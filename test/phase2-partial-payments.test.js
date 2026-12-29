import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import handleRequest from '../server.js';
import { createDatabase } from '../db-adapter.js';
import { ensurePartialPaymentsSchema, calculatePartialAmount } from '../lib/table-partial-payments.js';

test('Fase 2 unit: calculatePartialAmount nos 3 modos e limites', () => {
  const openItems = [
    { id: 'i1', product_name: 'Picanha', quantity: 1, unit_price: 100, total_price: 100 },
    { id: 'i2', product_name: 'Vinho', quantity: 1, unit_price: 80, total_price: 80 }
  ];
  // 1. items com fração 0.5
  const c1 = calculatePartialAmount({
    mode: 'items',
    selectedItems: [{ item_id: 'i1', quantity: 1, share_fraction: 0.5 }],
    openItems,
    remainingBalance: 180
  });
  assert.equal(c1.amount, 50);

  // 2. fraction (1/4)
  const c2 = calculatePartialAmount({ mode: 'fraction', fractionNumerator: 1, fractionDenominator: 4, remainingBalance: 180 });
  assert.equal(c2.amount, 45);

  // 3. custom_amount válido e inválido
  assert.equal(calculatePartialAmount({ mode: 'custom_amount', customAmount: 70, remainingBalance: 180 }).amount, 70);
  assert.throws(() => calculatePartialAmount({ mode: 'custom_amount', customAmount: 0, remainingBalance: 180 }), /maior que zero/);
  assert.throws(() => calculatePartialAmount({ mode: 'custom_amount', customAmount: 200, remainingBalance: 180 }), /ultrapassa o saldo/);
});

test('Fase 2 integration: parcial 3 modos, gorjeta separada, maquininha pending_waiter, RBAC, bloqueio de transferência e fechamento', async () => {
  const server = createServer(handleRequest);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const db = await createDatabase();
  await ensurePartialPaymentsSchema(db);

  const tag = randomUUID().slice(0, 8);
  const restId = `p2-r-${tag}`, areaId = `p2-a-${tag}`, tableId = `p2-t-${tag}`, tok = `p2-tok-${tag}`, freeTok = `p2-free-${tag}`, freeTblId = `p2-tf-${tag}`;
  const catId = `p2-c-${tag}`, p1Id = `p2-p1-${tag}`, p2Id = `p2-p2-${tag}`, resId = `p2-res-${tag}`, sessId = `p2-s-${tag}`, ordId = `p2-o-${tag}`;
  const oi1 = `p2-oi1-${tag}`, oi2 = `p2-oi2-${tag}`;
  const emailOwner = `p2-owner-${tag}@teste.local`;
  const emailStaff = `p2-staff-${tag}@teste.local`;

  try {
    await db.prepare("INSERT INTO restaurants (id, slug, name, city, country_code, status, currency_code) VALUES (?, ?, 'Rest Parcial', 'São Paulo', 'BR', 'published', 'BRL')").run(restId, `p2-slug-${tag}`);
    await db.prepare("INSERT INTO dining_areas (id, restaurant_id, name, kind) VALUES (?, ?, 'Salão', 'indoor')").run(areaId, restId);
    await db.prepare("INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, current_status, current_reservation_id, qr_code_token, active) VALUES (?, ?, ?, 'M01', 1, 6, 'occupied', ?, ?, 1)").run(tableId, restId, areaId, resId, tok);
    await db.prepare("INSERT INTO restaurant_tables (id, restaurant_id, area_id, table_code, capacity_min, capacity_max, current_status, qr_code_token, active) VALUES (?, ?, ?, 'M02', 1, 4, 'available', ?, 1)").run(freeTblId, restId, areaId, freeTok);
    await db.prepare("INSERT INTO product_categories (id, restaurant_id, name, sort_order, active) VALUES (?, ?, 'Principais', 1, 1)").run(catId, restId);
    await db.prepare("INSERT INTO products (id, restaurant_id, category_id, name, price, currency_code, active, availability_status) VALUES (?, ?, ?, 'Bife Chorizo', 100, 'BRL', 1, 'available')").run(p1Id, restId, catId);
    await db.prepare("INSERT INTO products (id, restaurant_id, category_id, name, price, currency_code, active, availability_status) VALUES (?, ?, ?, 'Sobremesa', 60, 'BRL', 1, 'available')").run(p2Id, restId, catId);

    const reg = async (first, email) => {
      const r = await fetch(`${baseUrl}/api/customer/auth/register`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ first_name: first, last_name: 'P2', email, password: 'Password123!', lgpd_accepted: true })
      });
      const data = await r.json();
      return { account: data.account, cookie: r.headers.get('set-cookie').split(';')[0] };
    };
    const uOwner = await reg('Dono', emailOwner);
    const uStaff = await reg('Garcom', emailStaff);
    await db.prepare("UPDATE users SET role_global='platform_admin' WHERE id=?").run(uStaff.account.user_id);

    await db.prepare("INSERT INTO reservations (id, restaurant_id, customer_id, original_customer_id, customer_name, customer_phone, customer_email, reservation_date, reservation_time, status, deposit_status, deposit_amount) VALUES (?, ?, ?, ?, 'Dono P2', '+5511999998888', ?, '2026-12-27', '20:00', 'checked_in', 'none', 0)").run(resId, restId, uOwner.account.customer_id, uOwner.account.customer_id, emailOwner);
    await db.prepare("INSERT INTO table_sessions (id, restaurant_id, table_id, reservation_id, status, occupied_at) VALUES (?, ?, ?, ?, 'open', CURRENT_TIMESTAMP)").run(sessId, restId, tableId, resId);
    await db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, reservation_id, table_session_id, status) VALUES (?, ?, ?, ?, ?, 'delivered')").run(ordId, restId, tableId, resId, sessId);
    await db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, 1, 100)").run(oi1, ordId, p1Id);
    await db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, 1, 60)").run(oi2, ordId, p2Id);
    // Total = 160

    // 1. Mesa livre -> 409
    const rFree = await fetch(`${baseUrl}/api/public/tables/${freeTok}/partial-payments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'custom_amount', amount: 10, method: 'pix_qr' })
    });
    assert.equal(rFree.status, 409);

    // 2. Valor > saldo (200 > 160) -> 400 PARTIAL_PAYMENT_EXCEEDS_BALANCE
    const rExceed = await fetch(`${baseUrl}/api/public/tables/${tok}/partial-payments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'custom_amount', amount: 200, method: 'pix_qr' })
    });
    assert.equal(rExceed.status, 400);
    assert.equal((await rExceed.json()).code, 'PARTIAL_PAYMENT_EXCEEDS_BALANCE');

    // 3. Valor 0 -> 400
    const rZero = await fetch(`${baseUrl}/api/public/tables/${tok}/partial-payments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'custom_amount', amount: 0, method: 'pix_qr' })
    });
    assert.equal(rZero.status, 400);

    // 4. Pagamento parcial PIX por item compartilhado (1/2 de 100 = 50) + gorjeta 10 (separada!)
    const rItem = await fetch(`${baseUrl}/api/public/tables/${tok}/partial-payments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({ mode: 'items', items: [{ item_id: oi1, quantity: 1, share_fraction: 0.5 }], method: 'pix_qr', tip_amount: 10 })
    });
    assert.equal(rItem.status, 201);
    const dItem = await rItem.json();
    assert.equal(dItem.partial_payment.amount, 50);
    assert.equal(dItem.partial_payment.status, 'confirmed');
    assert.equal(dItem.balance_after, 110); // gorjeta NÃO abateu saldo de itens!

    // Verifica que mesa permanece occupied e checkout-summary mostra saldo 110
    const sum1 = await (await fetch(`${baseUrl}/api/public/tables/${tok}/checkout-summary`)).json();
    assert.equal(sum1.net_total_amount, 110);
    assert.equal(sum1.partial_paid_amount, 50);
    assert.equal(sum1.partial_tips_amount, 10);
    assert.equal(sum1.table.current_status, 'occupied');

    // 5. Cartão na maquininha -> pending_waiter, NÃO abate ainda!
    const rCard = await fetch(`${baseUrl}/api/public/tables/${tok}/partial-payments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({ mode: 'fraction', fraction_numerator: 1, fraction_denominator: 2, method: 'card_machine', tip_amount: 5 })
    });
    assert.equal(rCard.status, 201);
    const dCard = await rCard.json();
    assert.equal(dCard.partial_payment.status, 'pending_waiter');
    assert.equal(dCard.requires_waiter_confirmation, true);
    const ppCardId = dCard.partial_payment.id;

    const sum2 = await (await fetch(`${baseUrl}/api/public/tables/${tok}/checkout-summary`)).json();
    assert.equal(sum2.net_total_amount, 110, 'cartão pendente não pode abater saldo');

    // 6. Transferência de titularidade BLOQUEADA enquanto houver cartão pending_waiter -> 409!
    const trBlocked = await fetch(`${baseUrl}/api/public/reservations/${resId}/transfer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({ deposit_handling: 'keep_on_table', group_assumes_all: true })
    });
    assert.equal(trBlocked.status, 409);
    assert.equal((await trBlocked.json()).code, 'PENDING_PARTIAL_PAYMENT');

    // 7. Confirmação anônima / cliente comum -> 401 / 403!
    const confAnon = await fetch(`${baseUrl}/api/restaurants/${restId}/operational/partial-payments/${ppCardId}/confirm`, { method: 'POST' });
    assert.equal(confAnon.status, 401);
    const confCust = await fetch(`${baseUrl}/api/restaurants/${restId}/operational/partial-payments/${ppCardId}/confirm`, { method: 'POST', headers: { Cookie: uOwner.cookie } });
    assert.equal(confCust.status, 403);

    // 8. Confirmação pela equipe (Master/Garçom) -> 200 e abate 55 (110 / 2)!
    const confStaff = await fetch(`${baseUrl}/api/restaurants/${restId}/operational/partial-payments/${ppCardId}/confirm`, { method: 'POST', headers: { Cookie: uStaff.cookie } });
    assert.equal(confStaff.status, 200);
    const sum3 = await (await fetch(`${baseUrl}/api/public/tables/${tok}/checkout-summary`)).json();
    assert.equal(sum3.net_total_amount, 55);
    assert.equal(sum3.partial_paid_amount, 105);
    assert.equal(sum3.partial_tips_amount, 15);

    // 9. Transferência agora liberada!
    const trOk = await fetch(`${baseUrl}/api/public/reservations/${resId}/transfer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: uOwner.cookie },
      body: JSON.stringify({ deposit_handling: 'keep_on_table', group_assumes_all: false })
    });
    assert.equal(trOk.status, 201);

    // 10. Fechamento final pagando o saldo restante (55)
    const payFinal = await fetch(`${baseUrl}/api/public/tables/${tok}/checkout-complete`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        total_amount: 55,
        payers_count: 1,
        split_type: 'equal',
        payments: [{ payer_index: 1, method: 'pix_qr', method_name: 'PIX', amount: 55 }]
      })
    });
    assert.equal(payFinal.status, 200);
  } finally {
    await db.prepare('DELETE FROM table_partial_payments WHERE restaurant_id=?').run(restId).catch(() => {});
    await db.prepare('DELETE FROM restaurants WHERE id=?').run(restId).catch(() => {});
    await db.prepare('DELETE FROM users WHERE email IN (?, ?)').run(emailOwner, emailStaff).catch(() => {});
    server.close();
  }
});
