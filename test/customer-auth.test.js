import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';

function createMockReq(method, url, bodyObj = null, headers = {}) {
  const payload = bodyObj !== null ? JSON.stringify(bodyObj) : '';
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: 'localhost:3000', ...headers };
  stream.socket = { remoteAddress: '127.0.0.1' };
  return stream;
}

function createMockRes() {
  const out = { status: 200, headers: {}, body: Buffer.alloc(0) };
  const chunks = [];
  return {
    headersSent: false,
    writeHead(status, headers = {}) {
      out.status = status;
      out.headers = { ...out.headers, ...headers };
      this.headersSent = true;
    },
    end(data = '') {
      if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
      out.body = Buffer.concat(chunks);
      out.text = out.body.toString('utf8');
      try { out.json = JSON.parse(out.text); } catch { out.json = null; }
    },
    out
  };
}

async function callApi(method, url, bodyObj = null, headers = {}) {
  const req = createMockReq(method, url, bodyObj, headers);
  const res = createMockRes();
  await handleRequest(req, res);
  return res.out;
}

test('Área de Clientes: user_id, perfis por papel, visibilidade de cardápio, reservas, Modo Viagem, Passkeys e PWA Push', async () => {
  const prevBiFlag = process.env.BI_AUTH_REQUIRED;
  await callApi('GET', '/api/health');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = randomUUID();
  const slug = `cust-test-${restId.slice(0, 6)}`;
  const areaId = randomUUID();
  const tableId = randomUUID();
  const qrToken = `qr-cust-${tableId.slice(0, 8)}`;
  const catId = randomUUID();
  const prodId = randomUUID();
  const pastResId = randomUUID();

  const custEmail = `maria-${restId.slice(0, 6)}@test.local`;
  const supEmail = `forn-${restId.slice(0, 6)}@test.local`;
  const courEmail = `ent-${restId.slice(0, 6)}@test.local`;

  try {
    db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code,city,country_code) VALUES (?,?,?,?,?,?,?,?)")
      .run(restId, slug, 'Restaurante Cliente Teste', 'published', 'America/Sao_Paulo', 'BRL', 'Assunção', 'PY');
    db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,current_status,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,1)")
      .run(tableId, restId, areaId, 'M-10', 2, 4, 'available', qrToken);
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,1)").run(catId, restId, 'Pratos', 1);
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,description,price,currency_code,preparation_time_target_min,availability_status,active) VALUES (?,?,?,?,?,?,?,?,?,1)")
      .run(prodId, restId, catId, 'Bife Especial', 'Alcatra com ervas frescas e alho', 89, 'BRL', 32, 'available');
    db.prepare("INSERT INTO product_images (id,restaurant_id,product_id,image_url,image_type,moderation_status,sort_order,is_primary,media_type) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(randomUUID(), restId, prodId, '/uploads/bife-1.jpg', 'official', 'approved', 0, 1, 'image');
    db.prepare("INSERT INTO product_images (id,restaurant_id,product_id,image_url,image_type,moderation_status,sort_order,is_primary,media_type) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(randomUUID(), restId, prodId, '/uploads/bife-2.jpg', 'official', 'approved', 1, 0, 'image');

    // Reserva histórica com o mesmo e-mail antes de criar a conta
    db.prepare(`INSERT INTO reservations (id,restaurant_id,customer_name,customer_phone,customer_email,adults_count,reservation_date,reservation_time,status)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(pastResId, restId, 'Maria Silva', '+5511999990000', custEmail, 2, '2026-10-01', '20:00', 'completed');

    // 1. Validações de cadastro (sem LGPD -> 400; senha curta -> 400)
    const noLgpd = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Maria', last_name: 'Silva', email: custEmail, password: 'Password123', lgpd_accepted: false
    });
    assert.equal(noLgpd.status, 400);
    assert.equal(noLgpd.json.code, 'LGPD_REQUIRED');

    const weakPw = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Maria', last_name: 'Silva', email: custEmail, password: '123', lgpd_accepted: true
    });
    assert.equal(weakPw.status, 400);

    // 2. Cadastro válido -> 201, cookie HttpOnly, user_id + customer_id, e-mail welcome e vínculo de reserva antiga
    const reg = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Maria', last_name: 'Silva', email: custEmail, password: 'Password123', lgpd_accepted: true, marketing_opt_in: true
    });
    assert.equal(reg.status, 201);
    assert.ok(reg.json.account.user_id);
    assert.ok(reg.json.account.customer_id);
    assert.equal(reg.json.linked_reservations, 1);
    assert.ok(String(reg.headers['Set-Cookie'] || '').includes('account_session='));
    assert.ok(String(reg.headers['Set-Cookie'] || '').includes('HttpOnly'));

    const cookieHeader = String(reg.headers['Set-Cookie']).split(';')[0];
    const custHeaders = { Cookie: cookieHeader };

    // Aguarda criação assíncrona do log de e-mail de boas-vindas
    await new Promise(r => setTimeout(r, 40));
    const logsRes = await callApi('GET', '/api/customer/email-logs', null, custHeaders);
    assert.equal(logsRes.status, 200);
    assert.ok(logsRes.json.email_logs.some(l => l.template_key === 'welcome' && l.status === 'logged'));

    // E-mail duplicado -> 409
    const dup = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Maria', last_name: 'Silva', email: custEmail, password: 'Password123', lgpd_accepted: true
    });
    assert.equal(dup.status, 409);

    // 3. Isolamento de sessão: cookie de cliente NÃO acessa BI quando BI_AUTH_REQUIRED=true
    process.env.BI_AUTH_REQUIRED = 'true';
    const biDenied = await callApi('GET', `/api/analytics/overview?restaurant_id=${restId}&period=30d`, null, custHeaders);
    assert.equal(biDenied.status, 401);
    if (prevBiFlag === undefined) delete process.env.BI_AUTH_REQUIRED;
    else process.env.BI_AUTH_REQUIRED = prevBiFlag;

    // 4. Visibilidade do cardápio
    // 4a. Vitrine pública padrão (sem preços nem descrição/ingredientes)
    const pubList = await callApi('GET', '/api/public/restaurants');
    assert.equal(pubList.status, 200);
    const pubListRest = pubList.json.restaurants.find(r => r.id === restId);
    assert.ok(pubListRest, 'Restaurante deve aparecer na listagem pública');
    assert.equal(pubListRest.menu_price_visibility, 'table_only');
    assert.ok(pubListRest.matched_dishes.length > 0);
    assert.equal(pubListRest.matched_dishes[0].name, 'Bife Especial');
    assert.equal(pubListRest.matched_dishes[0].price, undefined);
    assert.equal(pubListRest.matched_dishes[0].currency_code, undefined);
    assert.equal(pubListRest.matched_dishes[0].description, undefined);
    assert.equal(pubListRest.matched_dishes[0].price_hidden, true);

    const pubDetail = await callApi('GET', `/api/public/restaurants/${slug}`);
    assert.equal(pubDetail.status, 200);
    assert.equal(pubDetail.json.menu_price_visibility, 'table_only');
    const pubProd = pubDetail.json.menu[0].products[0];
    assert.equal(pubProd.name, 'Bife Especial');
    assert.equal(pubProd.price, undefined);
    assert.equal(pubProd.description, undefined);
    assert.equal(pubProd.price_hidden, true);

    // 4b. ?context=reservation anônimo -> oculta preço, mas libera descrição, fotos e tempo de preparo
    const preAnon = await callApi('GET', `/api/public/restaurants/${slug}?context=reservation`);
    assert.equal(preAnon.status, 200);
    assert.equal(preAnon.json.menu_price_visibility, 'table_only');
    const preAnonProd = preAnon.json.menu[0].products[0];
    assert.equal(preAnonProd.price, undefined);
    assert.equal(preAnonProd.price_hidden, true);
    assert.equal(preAnonProd.description, 'Alcatra com ervas frescas e alho');
    assert.deepEqual(preAnonProd.images, ['/uploads/bife-1.jpg', '/uploads/bife-2.jpg']);
    assert.equal(preAnonProd.preparation_time_min, 32);

    // 4c. ?context=reservation logado (Q1 = b) -> libera preço, descrição, fotos e tempo de preparo
    const preAuth = await callApi('GET', `/api/public/restaurants/${slug}?context=reservation`, null, custHeaders);
    assert.equal(preAuth.json.menu_price_visibility, 'pre_reservation');
    const preAuthProd = preAuth.json.menu[0].products[0];
    assert.equal(preAuthProd.price, 89);
    assert.equal(preAuthProd.description, 'Alcatra com ervas frescas e alho');
    assert.deepEqual(preAuthProd.images, ['/uploads/bife-1.jpg', '/uploads/bife-2.jpg']);
    assert.equal(preAuthProd.preparation_time_min, 32);

    // 4d. Tablet da mesa mantém comportamento completo (Q2)
    const tblMenu = await callApi('GET', `/api/public/tables/${qrToken}/menu`);
    assert.equal(tblMenu.status, 200);
    assert.equal(tblMenu.json.menu[0].products[0].price, 89);

    // 5. Reserva exige login (401) e recalcula preço autoritativo no servidor
    const anonReserve = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_name: 'Anônimo', customer_phone: '+5511999991111', reservation_date: '2026-12-28', reservation_time: '20:00'
    });
    assert.equal(anonReserve.status, 401);
    assert.equal(anonReserve.json.code, 'LOGIN_REQUIRED');

    const tamperedReserve = await callApi('POST', `/api/public/restaurants/${slug}/reservations`, {
      customer_phone: '+55 11 98888-7777',
      reservation_date: '2026-12-29',
      reservation_time: '20:30',
      adults_count: 2,
      table_ids: [tableId],
      advance_dishes: [{ product_id: prodId, quantity: 2, unit_price: 1 }] // tentativa de adulterar preço para 1
    }, custHeaders);
    assert.equal(tamperedReserve.status, 201);
    // 2 * 89 = 178 -> 30% = 53
    assert.equal(tamperedReserve.json.reservation.deposit_amount, 53);
    assert.equal(tamperedReserve.json.reservation.customer_id, reg.json.account.customer_id);

    // Telefone salvo automaticamente no perfil
    const meAfterRes = await callApi('GET', '/api/customer/me', null, custHeaders);
    assert.equal(meAfterRes.json.account.profiles.customer.phone_e164, '+5511988887777');
    assert.equal(meAfterRes.json.metrics.reservations_count, 2);

    // 6. Check-in atualiza métricas e localidade frequentada
    const checkinRes = await callApi('POST', `/api/public/tables/${qrToken}/check-in`, {
      reservation_id: tamperedReserve.json.reservation.id
    });
    assert.equal(checkinRes.status, 200);

    // 7. Preferências, Home, Modo Viagem e Favoritos
    const prefPut = await callApi('PUT', '/api/customer/preferences', {
      preferences: [
        { pref_type: 'cuisine', pref_value: 'Italiana' },
        { pref_type: 'dietary', pref_value: 'Sem Glúten' }
      ]
    }, custHeaders);
    assert.equal(prefPut.status, 200);
    assert.equal(prefPut.json.preferences.length, 2);

    const homeLoc = await callApi('POST', '/api/customer/locations', {
      kind: 'home', city: 'São Paulo', country_code: 'BR', lat: '', lng: ''
    }, custHeaders);
    assert.equal(homeLoc.status, 201);
    assert.equal(homeLoc.json.location.lat, null);
    assert.equal(homeLoc.json.location.lng, null);

    const homeLocCoords = await callApi('POST', '/api/customer/locations', {
      kind: 'home', city: 'São Paulo', country_code: 'BR', lat: -23.55052, lng: -46.633308
    }, custHeaders);
    assert.equal(homeLocCoords.status, 201);
    assert.equal(homeLocCoords.json.location.lat, -23.55052);
    assert.equal(homeLocCoords.json.location.lng, -46.633308);

    const travelLoc = await callApi('POST', '/api/customer/locations', {
      kind: 'travel', city: 'Assunção', country_code: 'PY', starts_on: '2027-01-10', ends_on: '2027-01-15'
    }, custHeaders);
    assert.equal(travelLoc.status, 201);
    assert.ok(travelLoc.json.travel_suggestions.some(s => s.restaurant.id === restId));

    const patchLoc = await callApi('PATCH', `/api/customer/locations/${travelLoc.json.location.id}`, {
      lat: -25.2867, lng: -57.647
    }, custHeaders);
    assert.equal(patchLoc.status, 200);
    assert.equal(patchLoc.json.location.lat, -25.2867);
    assert.equal(patchLoc.json.location.lng, -57.647);

    const meWithLocs = await callApi('GET', '/api/customer/me', null, custHeaders);
    assert.equal(meWithLocs.status, 200);
    assert.equal(meWithLocs.json.travel_mode_enabled, true);
    assert.ok(Array.isArray(meWithLocs.json.locations));
    assert.ok(meWithLocs.json.locations.some(l => l.kind === 'home' && l.lat === -23.55052));
    assert.ok(meWithLocs.json.locations.some(l => l.kind === 'travel' && l.lat === -25.2867));

    const favAdd = await callApi('POST', '/api/customer/favorites', { restaurant_id: restId }, custHeaders);
    assert.equal(favAdd.status, 201);
    assert.equal(favAdd.json.favorites_count, 1);

    // 8. Passkey options & challenge persistence
    const pkRegOpt = await callApi('POST', '/api/customer/passkeys/register/options', {}, custHeaders);
    assert.equal(pkRegOpt.status, 200);
    assert.ok(pkRegOpt.json.challenge_id);
    assert.ok(pkRegOpt.json.options.challenge);

    const pkLoginOpt = await callApi('POST', '/api/customer/passkeys/login/options', { email: custEmail });
    assert.equal(pkLoginOpt.status, 200);
    assert.ok(pkLoginOpt.json.challenge_id);

    // 9. Push PWA
    const pushKey = await callApi('GET', '/api/customer/push/public-key', null, custHeaders);
    assert.equal(pushKey.status, 200);
    const pushSub = await callApi('POST', '/api/customer/push/subscribe', {
      endpoint: `https://push.test.local/${restId}`,
      keys: { p256dh: 'test_p256dh', auth: 'test_auth' }
    }, custHeaders);
    assert.equal(pushSub.status, 201);
    const pushUnsub = await callApi('POST', '/api/customer/push/unsubscribe', {
      endpoint: `https://push.test.local/${restId}`
    }, custHeaders);
    assert.equal(pushUnsub.status, 200);

    // 10. Fornecedor (supplier_id) & Entregador (courier_id) + multi-papel no mesmo user_id
    const supReg = await callApi('POST', '/api/partner-accounts/supplier/register', {
      first_name: 'Carlos', last_name: 'Forn', email: supEmail, password: 'Password123',
      company_name: 'Carnes Sul Ltda', city: 'Curitiba', country_code: 'BR', lgpd_accepted: true
    });
    assert.equal(supReg.status, 201);
    assert.ok(supReg.json.supplier_id);
    assert.ok(supReg.json.account.user_id);

    const courReg = await callApi('POST', '/api/partner-accounts/courier/register', {
      first_name: 'João', last_name: 'Entregador', email: courEmail, password: 'Password123',
      vehicle_type: 'motorcycle', city: 'São Paulo', country_code: 'BR', lgpd_accepted: true
    });
    assert.equal(courReg.status, 201);
    assert.ok(courReg.json.courier_id);

    // Cliente também ativa supplier_id na mesma conta user_id
    const actRole = await callApi('POST', '/api/customer/auth/activate-role', {
      role: 'supplier', company_name: 'Maria Gourmet B2B'
    }, custHeaders);
    assert.equal(actRole.status, 200);
    assert.equal(actRole.json.account.user_id, reg.json.account.user_id);
    assert.ok(actRole.json.account.customer_id);
    assert.ok(actRole.json.account.supplier_id);

    // 11. Login errado -> 401 genérico & Rate limit -> 429
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const bad = await callApi('POST', '/api/customer/auth/login', { email: custEmail, password: 'WrongPassword!' });
      if (bad.status === 429) { got429 = true; break; }
      assert.equal(bad.status, 401);
    }
    assert.ok(got429, 'Rate limit deve disparar 429 após exceder tentativas');
  } finally {
    if (prevBiFlag === undefined) delete process.env.BI_AUTH_REQUIRED;
    else process.env.BI_AUTH_REQUIRED = prevBiFlag;
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
    db.prepare('DELETE FROM users WHERE email IN (?, ?, ?)').run(custEmail, supEmail, courEmail);
    db.close();
  }
});
