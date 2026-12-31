import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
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

function cookieFrom(resOut) {
  const setCookie = resOut.headers['Set-Cookie'] || resOut.headers['set-cookie'];
  return setCookie ? String(setCookie).split(';')[0] : '';
}

test('Pareamento de tablets por QR, substituição transparente, Logout protegido e Modo Kiosk', async () => {
  await callApi('GET', '/api/health');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);
  const uid = randomUUID().slice(0, 8);

  let createdRestId = null;
  const areaId = randomUUID();
  const table1Id = randomUUID();
  const table2Id = randomUUID();
  const catId = randomUUID();
  const prodId = randomUUID();
  const managerEmail = `gestor-qr-${uid}@test.local`;
  const managerPassword = 'ManagerPassword123!';

  try {
    // 1. Cria gestor autenticado e restaurante com 2 mesas + PIN de logout dos tablets
    const regMgr = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Marina',
      last_name: 'Gestora',
      email: managerEmail,
      password: managerPassword,
      lgpd_accepted: true
    });
    assert.equal(regMgr.status, 201);
    const managerUserId = regMgr.json.account.user_id;
    const managerCookie = cookieFrom(regMgr);
    const mgrHeaders = { Cookie: managerCookie };

    const createRestRes = await callApi('POST', '/api/restaurants', {
      restaurant: {
        name: `Bistrô QR ${uid}`,
        slug: `bistro-qr-${uid}`,
        status: 'draft',
        phone: '+595981222333',
        city: 'Assunção',
        tablet_logout_pin: '4589'
      },
      cuisines: [],
      hours: [],
      areas: [{ id: areaId, name: 'Salão Principal', kind: 'indoor', climate_controlled: true, heated: false }],
      tables: [
        { id: table1Id, area_id: areaId, table_code: 'Mesa 01', capacity_min: 1, capacity_max: 4 },
        { id: table2Id, area_id: areaId, table_code: 'Mesa 02', capacity_min: 1, capacity_max: 4 }
      ],
      categories: [{ id: catId, name: 'Pratos', sort_order: 1 }],
      products: [{ id: prodId, category_id: catId, name: 'Risoto', price: 65000 }],
      images: [],
      locationMedia: [],
      ingredientCategories: [],
      ingredients: [],
      recipes: [],
      optionGroups: [],
      optionValues: []
    }, mgrHeaders);
    assert.equal(createRestRes.status, 201);
    createdRestId = createRestRes.json.restaurant.id;
    assert.equal(createRestRes.json.restaurant.has_tablet_logout_pin, true);
    assert.equal(createRestRes.json.restaurant.tablet_logout_pin_hash, undefined);

    db.prepare("INSERT INTO restaurant_user_roles (id, user_id, restaurant_id, role, active) VALUES (?, ?, ?, 'owner', 1)")
      .run(randomUUID(), managerUserId, createdRestId);

    const t1Row = db.prepare('SELECT id, pairing_code, qr_code_token FROM restaurant_tables WHERE id=?').get(table1Id);
    assert.ok(t1Row.pairing_code && t1Row.pairing_code.includes('-'), 'pairing_code deve ser gerado automaticamente');

    // Preserva pairing_code após novo PUT
    const reSaveRes = await callApi('PUT', `/api/restaurants/${createdRestId}`, {
      restaurant: {
        name: `Bistrô QR ${uid}`,
        slug: `bistro-qr-${uid}`,
        status: 'draft',
        phone: '+595981222333',
        city: 'Assunção'
      },
      cuisines: [],
      hours: [],
      areas: [{ id: areaId, name: 'Salão Principal', kind: 'indoor', climate_controlled: true, heated: false }],
      tables: [
        { id: table1Id, area_id: areaId, table_code: 'Mesa 01', capacity_min: 1, capacity_max: 4 },
        { id: table2Id, area_id: areaId, table_code: 'Mesa 02', capacity_min: 1, capacity_max: 4 }
      ],
      categories: [{ id: catId, name: 'Pratos', sort_order: 1 }],
      products: [{ id: prodId, category_id: catId, name: 'Risoto', price: 65000 }],
      images: [],
      locationMedia: [],
      ingredientCategories: [],
      ingredients: [],
      recipes: [],
      optionGroups: [],
      optionValues: []
    }, mgrHeaders);
    assert.equal(reSaveRes.status, 200);
    const t1AfterPut = db.prepare('SELECT pairing_code FROM restaurant_tables WHERE id=?').get(table1Id);
    assert.equal(t1AfterPut.pairing_code, t1Row.pairing_code, 'pairing_code deve ser preservado após PUT');

    // 2. Dispositivo 1 lê QR / código da Mesa 01 -> pareamento direto (200)
    const pair1Res = await callApi('POST', '/api/public/table-device/pair', {
      pairing_code: `${t1Row.pairing_code}`,
      device_label: 'Tablet 01'
    }, { 'user-agent': 'Mozilla/5.0 (iPad)' });
    assert.equal(pair1Res.status, 200);
    assert.equal(pair1Res.json.status, 'paired');
    assert.equal(pair1Res.json.table.id, table1Id);
    const dev1Cookie = cookieFrom(pair1Res);
    assert.ok(dev1Cookie.startsWith('table_device_session='));
    const dev1Headers = { Cookie: dev1Cookie };

    // /me confirma vínculo
    const me1Res = await callApi('GET', '/api/public/table-device/me', null, dev1Headers);
    assert.equal(me1Res.status, 200);
    assert.equal(me1Res.json.paired, true);
    assert.equal(me1Res.json.table.table_code, 'Mesa 01');

    // Cliente faz check-in, envia pedido e adiciona item em rascunho no carrinho
    const checkinRes = await callApi('POST', `/api/public/tables/${t1Row.qr_code_token}/check-in`, {
      customer_name: 'Carlos Cliente'
    });
    assert.equal(checkinRes.status, 200);

    const orderRes = await callApi('POST', `/api/public/tables/${t1Row.qr_code_token}/orders`, {
      items: [{ product_id: prodId, quantity: 1, unit_price: 65000 }],
      origin: 'tablet'
    });
    assert.equal(orderRes.status, 201);

    const draftRes = await callApi('PUT', '/api/public/table-device/draft-cart', {
      items: [{ product_id: prodId, name: 'Risoto', price: 65000, quantity: 2, notes: 'Sem cebola' }]
    }, dev1Headers);
    assert.equal(draftRes.status, 200);

    // 3. Dispositivo 2 lê o mesmo QR com Mesa 01 já vinculada -> 202 pending_approval
    const pair2Res = await callApi('POST', '/api/public/table-device/pair', {
      pairing_code: `https://restaurante-eight-kappa.vercel.app/mesa.html?pair=${t1Row.pairing_code}`,
      device_label: 'Tablet Substituto'
    });
    assert.equal(pair2Res.status, 202);
    assert.equal(pair2Res.json.status, 'pending_approval');
    const reqId = pair2Res.json.request_id;
    const reqSecret = pair2Res.json.request_secret;
    assert.ok(reqId && reqSecret);

    // Dashboard operacional da Recepção exibe o alerta de substituição pendente
    const dashRes = await callApi('GET', `/api/restaurants/${createdRestId}/operational/dashboard`, null, mgrHeaders);
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.json.alerts.some(a => a.type === 'table_device_request' && a.request_id === reqId), true);
    const dashTable1 = dashRes.json.tables.find(t => t.id === table1Id);
    assert.equal(dashTable1.device_paired, true);

    // Endpoint /device da mesa retorna dispositivo ativo e solicitação pendente
    const infoRes = await callApi('GET', `/api/restaurants/${createdRestId}/tables/${table1Id}/device`, null, mgrHeaders);
    assert.equal(infoRes.status, 200);
    assert.equal(infoRes.json.active_device.device_label, 'Tablet 01');
    assert.equal(infoRes.json.pending_requests.length, 1);

    // 4. Recepção/Cadastro aprova a substituição -> Dispositivo 1 é revogado, Dispositivo 2 assume transparentemente
    const approveRes = await callApi('POST', `/api/restaurants/${createdRestId}/device-requests/${reqId}/respond`, {
      decision: 'approve'
    }, mgrHeaders);
    assert.equal(approveRes.status, 200);

    const me1AfterReplace = await callApi('GET', '/api/public/table-device/me', null, dev1Headers);
    assert.equal(me1AfterReplace.status, 200);
    assert.equal(me1AfterReplace.json.paired, false);
    assert.equal(me1AfterReplace.json.revoked, true);
    assert.equal(me1AfterReplace.json.revoke_reason, 'replaced');

    const claimRes = await callApi('GET', `/api/public/table-device/pair-requests/${reqId}?secret=${encodeURIComponent(reqSecret)}`);
    assert.equal(claimRes.status, 200);
    assert.equal(claimRes.json.status, 'paired');
    assert.equal(claimRes.json.table.current_status, 'occupied');
    assert.equal(claimRes.json.draft_cart.length, 1);
    assert.equal(claimRes.json.draft_cart[0].notes, 'Sem cebola');
    const dev2Headers = { Cookie: cookieFrom(claimRes) };

    const statusOnDev2 = await callApi('GET', `/api/public/tables/${claimRes.json.table.qr_code_token}/status`);
    assert.equal(statusOnDev2.status, 200);
    assert.equal(statusOnDev2.json.orders.length, 1, 'Pedidos na cozinha devem permanecer intactos após substituição');

    // 5. Troca de mesa (/switch) transfere pedidos e draft_cart para Mesa 02 mantendo Tablet Substituto na Mesa 01
    const switchRes = await callApi('POST', `/api/public/tables/${t1Row.qr_code_token}/switch`, {
      target_table_id: table2Id
    });
    assert.equal(switchRes.status, 200);
    const me2AfterSwitch = await callApi('GET', '/api/public/table-device/me', null, dev2Headers);
    assert.equal(me2AfterSwitch.json.paired, true);
    assert.equal(me2AfterSwitch.json.table.id, table1Id, 'Tablet continua vinculado à Mesa 01');
    const t2State = db.prepare('SELECT current_status, draft_cart_json FROM restaurant_tables WHERE id=?').get(table2Id);
    assert.equal(t2State.current_status, 'occupied');
    assert.ok(t2State.draft_cart_json && t2State.draft_cart_json.includes('Sem cebola'));

    // 6. Logout protegido na Mesa: rejeita PIN inválido e aceita PIN válido (ou credenciais de gestor)
    const badLogout = await callApi('POST', '/api/public/table-device/logout', { pin: '0000' }, dev2Headers);
    assert.equal(badLogout.status, 403);

    const okLogoutPin = await callApi('POST', '/api/public/table-device/logout', { pin: '4589' }, dev2Headers);
    assert.equal(okLogoutPin.status, 200);

    const me2AfterLogout = await callApi('GET', '/api/public/table-device/me', null, dev2Headers);
    assert.equal(me2AfterLogout.json.paired, false);

    // 7. Pareamento de novo na Mesa 02 ocupada, e teste de Logout com e-mail/senha de gestor + unlink remoto
    const t2Row = db.prepare('SELECT pairing_code FROM restaurant_tables WHERE id=?').get(table2Id);
    const pairOnT2 = await callApi('POST', '/api/public/table-device/pair', { pairing_code: t2Row.pairing_code });
    assert.equal(pairOnT2.status, 200);
    const t2DevHeaders = { Cookie: cookieFrom(pairOnT2) };

    const unlinkRes = await callApi('POST', `/api/restaurants/${createdRestId}/tables/${table2Id}/device/unlink`, {}, mgrHeaders);
    assert.equal(unlinkRes.status, 200);
    assert.equal(unlinkRes.json.revoked_count, 1);

    const t2Check = await callApi('GET', '/api/public/table-device/me', null, t2DevHeaders);
    assert.equal(t2Check.json.paired, false);
    assert.equal(t2Check.json.revoked, true);

    // Confirma que a Mesa 02 continua ocupada após desvincular o aparelho
    const t2AfterUnlink = db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(table2Id);
    assert.equal(t2AfterUnlink.current_status, 'occupied');

    // Re-pareia na Mesa 02 e faz Logout usando credenciais do gestor
    const rePairT2 = await callApi('POST', '/api/public/table-device/pair', { pairing_code: t2Row.pairing_code });
    assert.equal(rePairT2.status, 200);
    const mgrLogout = await callApi('POST', '/api/public/table-device/logout', {
      email: managerEmail,
      password: managerPassword
    }, { Cookie: cookieFrom(rePairT2) });
    assert.equal(mgrLogout.status, 200);

    // 8. Verificações estruturais dos HTMLs (Modo Kiosk na Mesa + Mostrar QR no Cadastro e Recepção)
    const mesaHtml = await readFile(fileURLToPath(new URL('../public/mesa.html', import.meta.url)), 'utf8');
    assert.equal(mesaHtml.includes('id="selPublishedRestaurants"'), false);
    assert.equal(mesaHtml.includes('id="selCurrentTable"'), false);
    assert.equal(mesaHtml.includes('id="standbyQrImg"'), false);
    assert.equal(mesaHtml.includes('/customer-auth.js'), false);
    assert.equal(mesaHtml.includes('id="btnTabletLogout"'), true);
    assert.equal(mesaHtml.includes('id="unpairedScreen"'), true);
    assert.equal(mesaHtml.includes('id="logoutModal"'), true);

    const indexHtml = await readFile(fileURLToPath(new URL('../public/index.html', import.meta.url)), 'utf8');
    assert.equal(indexHtml.includes('/components/table-qr-modal.js'), true);
    assert.equal(indexHtml.includes('name="tablet_logout_pin"'), true);

    const recepcaoHtml = await readFile(fileURLToPath(new URL('../public/recepcao.html', import.meta.url)), 'utf8');
    assert.equal(recepcaoHtml.includes('/components/table-qr-modal.js'), true);
    assert.equal(recepcaoHtml.includes('id="tableActionsModal"'), true);

    const recepcaoJs = await readFile(fileURLToPath(new URL('../public/recepcao.js', import.meta.url)), 'utf8');
    assert.equal(recepcaoJs.includes('data-card-zoom'), true);
    assert.equal(recepcaoJs.includes('data-card-print'), true);
    assert.equal(recepcaoJs.includes('data-card-actions'), true);

    const modalJs = await readFile(fileURLToPath(new URL('../public/components/table-qr-modal.js', import.meta.url)), 'utf8');
    assert.equal(modalJs.includes('printCard'), true);
    assert.equal(modalJs.includes('window.open('), false);
  } finally {
    if (createdRestId) db.prepare('DELETE FROM restaurants WHERE id=?').run(createdRestId);
    db.prepare('DELETE FROM users WHERE email=?').run(managerEmail);
    db.close();
  }
});

test('Resumo operacional da mesa e transferência de mesa na Recepção', async () => {
  await callApi('GET', '/api/health');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);
  const uid = randomUUID().slice(0, 8);

  let createdRestId = null;
  const areaId = randomUUID();
  const table1Id = randomUUID();
  const table2Id = randomUUID();
  const table3Id = randomUUID();
  const catId = randomUUID();
  const prodId = randomUUID();
  const managerEmail = `ops-${uid}@teste.local`;
  const managerPassword = `SenhaOps!${uid}`;

  try {
    const regRes = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Host',
      last_name: 'Ops',
      email: managerEmail,
      password: managerPassword,
      lgpd_accepted: true
    });
    assert.equal(regRes.status, 201);
    const mgrHeaders = { Cookie: cookieFrom(regRes) };
    const managerUserId = regRes.json.account.user_id;

    const createRestRes = await callApi('POST', '/api/restaurants', {
      restaurant: {
        name: `Cantina Ops ${uid}`,
        slug: `cantina-ops-${uid}`,
        status: 'draft',
        phone: '+595981333444',
        city: 'Assunção',
        currency_code: 'PYG'
      },
      cuisines: [],
      hours: [],
      areas: [{ id: areaId, name: 'Varanda', kind: 'outdoor', climate_controlled: false, heated: false }],
      tables: [
        { id: table1Id, area_id: areaId, table_code: 'Mesa 01', capacity_min: 1, capacity_max: 4 },
        { id: table2Id, area_id: areaId, table_code: 'Mesa 02', capacity_min: 1, capacity_max: 4 },
        { id: table3Id, area_id: areaId, table_code: 'Mesa 03', capacity_min: 1, capacity_max: 4 }
      ],
      categories: [{ id: catId, name: 'Pratos', sort_order: 1 }],
      products: [{ id: prodId, category_id: catId, name: 'Massa Artesanal', price: 50000 }],
      images: [],
      locationMedia: [],
      ingredientCategories: [],
      ingredients: [],
      recipes: [],
      optionGroups: [],
      optionValues: []
    }, mgrHeaders);
    assert.equal(createRestRes.status, 201);
    createdRestId = createRestRes.json.restaurant.id;

    db.prepare("INSERT INTO restaurant_user_roles (id, user_id, restaurant_id, role, active) VALUES (?, ?, ?, 'owner', 1)")
      .run(randomUUID(), managerUserId, createdRestId);

    const t1 = db.prepare('SELECT id, pairing_code, qr_code_token FROM restaurant_tables WHERE id=?').get(table1Id);
    const t3 = db.prepare('SELECT id, pairing_code, qr_code_token FROM restaurant_tables WHERE id=?').get(table3Id);

    // Ocupa Mesa 01 sem pedidos -> summary NÃO deve fabricar itens fictícios
    const walkIn1 = await callApi('POST', `/api/restaurants/${createdRestId}/operational/walk-in`, {
      table_id: table1Id,
      adults_count: 2
    }, mgrHeaders);
    assert.equal(walkIn1.status, 200);

    const emptySummary = await callApi('GET', `/api/restaurants/${createdRestId}/operational/tables/${table1Id}/summary`, null, mgrHeaders);
    assert.equal(emptySummary.status, 200, JSON.stringify(emptySummary.json));
    assert.equal(emptySummary.json.ok, true);
    assert.equal(emptySummary.json.orders.length, 0, 'Resumo não deve fabricar pedidos fictícios');
    assert.equal(emptySummary.json.bill.subtotal, 0);
    assert.equal(emptySummary.json.bill.net_total, 0);
    assert.equal(emptySummary.json.available_tables.length, 2);

    // Pareia tablet na Mesa 01, faz pedido e abre chamado de garçom
    const pairT1 = await callApi('POST', '/api/public/table-device/pair', {
      pairing_code: t1.pairing_code,
      device_label: 'Android · Chrome'
    });
    assert.equal(pairT1.status, 200);

    const orderRes = await callApi('POST', `/api/public/tables/${t1.qr_code_token}/orders`, {
      items: [{ product_id: prodId, quantity: 2, unit_price: 50000 }],
      origin: 'tablet'
    });
    assert.equal(orderRes.status, 201);

    const callRes = await callApi('POST', `/api/public/tables/${t1.qr_code_token}/orders`, {
      action: 'call_waiter'
    });
    assert.equal(callRes.status, 200);

    // Ocupa Mesa 03 para testar rejeição de transferência para mesa ocupada
    const walkIn3 = await callApi('POST', `/api/restaurants/${createdRestId}/operational/walk-in`, {
      table_id: table3Id,
      adults_count: 2
    }, mgrHeaders);
    assert.equal(walkIn3.status, 200);
    assert.ok(t3.id);

    const fullSummary = await callApi('GET', `/api/restaurants/${createdRestId}/operational/tables/${table1Id}/summary`, null, mgrHeaders);
    assert.equal(fullSummary.status, 200);
    assert.equal(fullSummary.json.orders.length, 1);
    assert.equal(fullSummary.json.bill.subtotal, 100000);
    assert.equal(fullSummary.json.bill.net_total, 100000);
    assert.ok(fullSummary.json.pending_waiter_call?.id);
    assert.equal(fullSummary.json.active_device?.device_label, 'Android · Chrome');
    assert.equal(fullSummary.json.available_tables.length, 1);
    assert.equal(fullSummary.json.available_tables[0].id, table2Id);

    // Transfere para Mesa 03 (ocupada) -> 400
    const badTransfer = await callApi('POST', `/api/restaurants/${createdRestId}/operational/tables/${table1Id}/transfer`, {
      target_table_id: table3Id
    }, mgrHeaders);
    assert.equal(badTransfer.status, 400);

    // Transfere para Mesa 02 (livre) -> 200
    const okTransfer = await callApi('POST', `/api/restaurants/${createdRestId}/operational/tables/${table1Id}/transfer`, {
      target_table_id: table2Id
    }, mgrHeaders);
    assert.equal(okTransfer.status, 200);
    assert.equal(okTransfer.json.to_table_id, table2Id);
    assert.equal(okTransfer.json.to_table_code, 'Mesa 02');

    // Mesa 01 entra em preparo (cleaning) após saída de clientes ocupados; Mesa 02 recebe status, pedido e chamado de garçom
    const t1After = db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(table1Id);
    const t2After = db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(table2Id);
    assert.equal(t1After.current_status, 'cleaning');
    assert.equal(t2After.current_status, 'occupied');

    const t2Summary = await callApi('GET', `/api/restaurants/${createdRestId}/operational/tables/${table2Id}/summary`, null, mgrHeaders);
    assert.equal(t2Summary.status, 200);
    assert.equal(t2Summary.json.orders.length, 1);
    assert.equal(t2Summary.json.bill.net_total, 100000);
    assert.ok(t2Summary.json.pending_waiter_call?.id, 'Chamado pendente deve acompanhar a transferência');

    // Tentar transferir Mesa 01 (agora livre) -> 400
    const emptyTransfer = await callApi('POST', `/api/restaurants/${createdRestId}/operational/tables/${table1Id}/transfer`, {
      target_table_id: table2Id
    }, mgrHeaders);
    assert.equal(emptyTransfer.status, 400);
  } finally {
    if (createdRestId) db.prepare('DELETE FROM restaurants WHERE id=?').run(createdRestId);
    db.prepare('DELETE FROM users WHERE email=?').run(managerEmail);
    db.close();
  }
});
