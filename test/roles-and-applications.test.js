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

const TINY_MP4_DATA_URL = 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDE=';
const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('Níveis de usuário, Master (joao.109861@gmail.com), solicitações com vídeo obrigatório, aprovação e Gestão de Usuários Master', async () => {
  await callApi('GET', '/api/health');

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);
  const uid = randomUUID().slice(0, 8);
  const ownerEmail = `dono-${uid}@test.local`;
  const partnerEmail = `parceiro-${uid}@test.local`;
  const staffEmail = `equipe-${uid}@test.local`;
  const otherRestId = randomUUID();

  let createdRestId = null;
  let createdAppId = null;
  let rejectedAppId = null;
  const createdUserEmails = [ownerEmail, partnerEmail, staffEmail];

  try {
    // 1. Garante restaurante de apoio para testar escopo de staff/manager
    db.prepare("INSERT INTO restaurants (id, slug, name, status) VALUES (?, ?, ?, 'draft')")
      .run(otherRestId, `outro-${uid}`, `Outro Restaurante ${uid}`);

    // 2. Conta Master joao.109861@gmail.com (usa existente ou cria para o teste e limpa somente se criada aqui)
    const existingMaster = db.prepare("SELECT id, role_global FROM users WHERE lower(email)='joao.109861@gmail.com'").get();
    let masterCookie = '';
    let masterUserId = existingMaster?.id || null;
    let createdMasterHere = false;
    if (!existingMaster) {
      const regMaster = await callApi('POST', '/api/customer/auth/register', {
        first_name: 'João',
        last_name: 'Master',
        email: 'joao.109861@gmail.com',
        password: 'MasterPassword123',
        lgpd_accepted: true
      });
      assert.equal(regMaster.status, 201);
      assert.equal(regMaster.json.account.is_master, true);
      assert.equal(regMaster.json.account.access_level, 'master');
      assert.equal(regMaster.json.account.role_global, 'platform_admin');
      masterCookie = cookieFrom(regMaster);
      masterUserId = regMaster.json.account.user_id;
      createdMasterHere = true;
    } else {
      assert.equal(existingMaster.role_global, 'platform_admin');
      const { createAccountSession } = await import('../lib/customers/auth.js');
      const { createDatabase } = await import('../db-adapter.js');
      const adapter = await createDatabase();
      const sess = await createAccountSession(adapter, existingMaster.id, { headers: {}, socket: {} });
      masterCookie = `account_session=${encodeURIComponent(sess.token)}`;
    }
    const masterHeaders = { Cookie: masterCookie };

    // 3. Cliente comum cria conta -> nível customer
    const regOwner = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Carlos',
      last_name: 'Dono',
      email: ownerEmail,
      password: 'Password123!',
      lgpd_accepted: true
    });
    assert.equal(regOwner.status, 201);
    assert.equal(regOwner.json.account.access_level, 'customer');
    assert.equal(regOwner.json.account.is_master, false);
    assert.equal(regOwner.json.account.is_restaurant_manager, false);
    const ownerCookie = cookieFrom(regOwner);
    const ownerHeaders = { Cookie: ownerCookie };

    // Cliente comum não acessa /api/restaurants?scope=manage nem aprovações Master
    const scopeDenied = await callApi('GET', '/api/restaurants?scope=manage', null, ownerHeaders);
    assert.equal(scopeDenied.status, 403);
    const adminAppsDenied = await callApi('GET', '/api/admin/restaurant-applications', null, ownerHeaders);
    assert.equal(adminAppsDenied.status, 403);

    // 4. Parceiro (Fornecedor) -> nível partner
    const regPartner = await callApi('POST', '/api/partner-accounts/supplier/register', {
      first_name: 'Ana',
      last_name: 'Fornecedora',
      email: partnerEmail,
      password: 'Password123!',
      company_name: `Distribuidora ${uid}`,
      lgpd_accepted: true
    });
    assert.equal(regPartner.status, 201);
    assert.equal(regPartner.json.account.access_level, 'partner');
    assert.equal(regPartner.json.account.is_partner, true);

    // 5. Equipe (waiter) -> nível staff
    const regStaff = await callApi('POST', '/api/customer/auth/register', {
      first_name: 'Pedro',
      last_name: 'Garçom',
      email: staffEmail,
      password: 'Password123!',
      lgpd_accepted: true
    });
    assert.equal(regStaff.status, 201);
    db.prepare("INSERT INTO restaurant_user_roles (id, user_id, restaurant_id, role, active) VALUES (?, ?, ?, 'waiter', 1)")
      .run(randomUUID(), regStaff.json.account.user_id, otherRestId);
    const staffMe = await callApi('GET', '/api/customer/me', null, { Cookie: cookieFrom(regStaff) });
    assert.equal(staffMe.status, 200);
    assert.equal(staffMe.json.account.access_level, 'staff');
    assert.equal(staffMe.json.account.is_restaurant_staff, true);
    assert.equal(staffMe.json.account.is_restaurant_manager, false);

    // 6. Solicitação de restaurante sem vídeo ou com imagem deve falhar (400)
    const noVideoRes = await callApi('POST', '/api/restaurant-applications', {
      restaurant_name: `Bistrô ${uid}`,
      city: 'Assunção',
      address: 'Av. Brasil 100'
    }, ownerHeaders);
    assert.equal(noVideoRes.status, 400);

    const imgInsteadRes = await callApi('POST', '/api/restaurant-applications', {
      restaurant_name: `Bistrô ${uid}`,
      city: 'Assunção',
      address: 'Av. Brasil 100',
      video_data: TINY_PNG_DATA_URL
    }, ownerHeaders);
    assert.equal(imgInsteadRes.status, 400);

    // 7. Solicitação com vídeo válido -> 201 pending
    const appOkRes = await callApi('POST', '/api/restaurant-applications', {
      restaurant_name: `Bistrô ${uid}`,
      cuisine_name: 'Italiana',
      phone: '+595981111222',
      city: 'Assunção',
      neighborhood: 'Villa Morra',
      address: 'Av. España 500',
      description: 'Restaurante familiar.',
      video_data: TINY_MP4_DATA_URL,
      video_name: 'fachada.mp4'
    }, ownerHeaders);
    assert.equal(appOkRes.status, 201);
    assert.equal(appOkRes.json.application.status, 'pending');
    createdAppId = appOkRes.json.application.id;

    // Solicitante vê em /mine
    const mineRes = await callApi('GET', '/api/restaurant-applications/mine', null, ownerHeaders);
    assert.equal(mineRes.status, 200);
    assert.equal(mineRes.json.applications.some(a => a.id === createdAppId), true);

    // Master lista solicitações pendentes
    const adminListRes = await callApi('GET', '/api/admin/restaurant-applications?status=pending', null, masterHeaders);
    assert.equal(adminListRes.status, 200);
    assert.equal(adminListRes.json.applications.some(a => a.id === createdAppId), true);

    // 8. Master aprova solicitação -> cria restaurante draft, salva vídeo e promove solicitante a owner (manager)
    const approveRes = await callApi('POST', `/api/admin/restaurant-applications/${createdAppId}/approve`, {
      review_notes: 'Vídeo conferido com sucesso.'
    }, masterHeaders);
    assert.equal(approveRes.status, 200);
    createdRestId = approveRes.json.restaurant_id;
    assert.ok(createdRestId);
    assert.equal(approveRes.json.application.status, 'approved');

    // Vídeo salvo em restaurant_media do restaurante criado
    const mediaRows = db.prepare("SELECT * FROM restaurant_media WHERE restaurant_id=? AND media_type='video'").all(createdRestId);
    assert.equal(mediaRows.length, 1);

    // Solicitante agora é Gestor/Dono e vê apenas o seu restaurante em ?scope=manage
    const ownerMeAfter = await callApi('GET', '/api/customer/me', null, ownerHeaders);
    assert.equal(ownerMeAfter.status, 200);
    assert.equal(ownerMeAfter.json.account.access_level, 'manager');
    assert.equal(ownerMeAfter.json.account.is_restaurant_manager, true);

    const ownerScopeRes = await callApi('GET', '/api/restaurants?scope=manage', null, ownerHeaders);
    assert.equal(ownerScopeRes.status, 200);
    assert.equal(ownerScopeRes.json.length, 1);
    assert.equal(ownerScopeRes.json[0].id, createdRestId);

    // Master vê todos em ?scope=manage (incluindo o recém-criado e o outro)
    const masterScopeRes = await callApi('GET', '/api/restaurants?scope=manage', null, masterHeaders);
    assert.equal(masterScopeRes.status, 200);
    assert.equal(masterScopeRes.json.some(r => r.id === createdRestId), true);
    assert.equal(masterScopeRes.json.some(r => r.id === otherRestId), true);

    // 9. Teste de rejeição pelo Master
    const appRejectTarget = await callApi('POST', '/api/restaurant-applications', {
      restaurant_name: `Local Incompleto ${uid}`,
      city: 'Assunção',
      address: 'Rua Teste 10',
      video_data: TINY_MP4_DATA_URL,
      video_name: 'teste.mp4'
    }, ownerHeaders);
    assert.equal(appRejectTarget.status, 201);
    rejectedAppId = appRejectTarget.json.application.id;

    const rejectNoReason = await callApi('POST', `/api/admin/restaurant-applications/${rejectedAppId}/reject`, {}, masterHeaders);
    assert.equal(rejectNoReason.status, 400);

    const rejectOk = await callApi('POST', `/api/admin/restaurant-applications/${rejectedAppId}/reject`, {
      review_notes: 'Vídeo escuro, não foi possível identificar a fachada.'
    }, masterHeaders);
    assert.equal(rejectOk.status, 200);
    assert.equal(rejectOk.json.application.status, 'rejected');

    // 10. Verificação estrutural dos HTMLs
    const principalHtml = await readFile(fileURLToPath(new URL('../public/principal.html', import.meta.url)), 'utf8');
    assert.equal(principalHtml.includes('id="goRegister"'), false);
    assert.equal(principalHtml.includes('id="siteFooter"'), true);
    assert.equal(principalHtml.includes('/components/site-footer.js'), true);
    assert.equal(principalHtml.includes('id="toggleFiltersBtn"'), true);
    assert.equal(principalHtml.includes('id="filtersDrawer"'), true);
    assert.equal(principalHtml.includes('id="activeFiltersBadge"'), true);
    assert.equal(principalHtml.includes('id="activeFiltersBar"'), true);
    assert.equal(principalHtml.includes('aria-expanded="false"'), true);

    const detalheHtml = await readFile(fileURLToPath(new URL('../public/detalhe.html', import.meta.url)), 'utf8');
    assert.equal(detalheHtml.includes('id="backToSearch"'), false);
    assert.equal(detalheHtml.includes('>Cadastro</a>'), false);
    assert.equal(detalheHtml.includes('id="siteFooter"'), true);
    assert.equal(detalheHtml.includes('/components/site-footer.css'), true);
    assert.equal(detalheHtml.includes('/components/site-footer.js'), true);
    assert.equal(detalheHtml.includes('id="floatingBackToSearch"'), true);
    assert.equal(detalheHtml.includes('href="/principal.html"'), true);

    for (const page of ['index.html', 'pulse-operacao.html', 'fornecedores.html']) {
      const html = await readFile(fileURLToPath(new URL(`../public/${page}`, import.meta.url)), 'utf8');
      assert.equal(html.includes('data-required-role="manager"'), true, `${page} deve exigir manager`);
      assert.equal(html.includes('/components/role-guard.js'), true, `${page} deve carregar role-guard.js`);
    }
    for (const page of ['recepcao.html', 'kds.html', 'garcom.html']) {
      const html = await readFile(fileURLToPath(new URL(`../public/${page}`, import.meta.url)), 'utf8');
      assert.equal(html.includes('data-required-role="staff"'), true, `${page} deve exigir staff`);
      assert.equal(html.includes('/components/role-guard.js'), true, `${page} deve carregar role-guard.js`);
    }

    const masterUsersHtml = await readFile(fileURLToPath(new URL('../public/master-usuarios.html', import.meta.url)), 'utf8');
    assert.equal(masterUsersHtml.includes('data-required-role="master"'), true);
    assert.equal(masterUsersHtml.includes('/components/role-guard.js'), true);
    assert.equal(masterUsersHtml.includes('href="/central-telas.html"'), false);

    const contaHtml = await readFile(fileURLToPath(new URL('../public/conta.html', import.meta.url)), 'utf8');
    assert.equal(contaHtml.includes('id="btnMasterUsersPanel"'), true);
    assert.equal(contaHtml.includes('id="btnMasterCentralTelas"'), true);

    // Roteamento inicial '/' -> principal.html, /home.html -> 302, /central-telas(.html) -> Master
    const rootRes = await callApi('GET', '/');
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.text, principalHtml);
    assert.equal(rootRes.text.includes('Central de Telas'), false);

    const homeRedirectRes = await callApi('GET', '/home.html');
    assert.equal(homeRedirectRes.status, 302);
    assert.equal(homeRedirectRes.headers.Location, '/principal.html');

    for (const centralPath of ['/central-telas', '/central-telas.html']) {
      const centralRes = await callApi('GET', centralPath);
      assert.equal(centralRes.status, 200);
      assert.equal(centralRes.text.includes('Central de Telas'), true);
      assert.equal(centralRes.text.includes('data-required-role="master"'), true);
      assert.equal(centralRes.text.includes('/components/role-guard.js'), true);
      assert.equal(centralRes.text.includes('/master-usuarios.html'), true);
    }

    // 11. Acesso do Master ao BI (com BI_AUTH_REQUIRED=true) via account_session
    const prevBiFlag = process.env.BI_AUTH_REQUIRED;
    process.env.BI_AUTH_REQUIRED = 'true';
    const biMasterOk = await callApi('GET', `/api/analytics/overview?restaurant_id=${createdRestId}&period=30d`, null, masterHeaders);
    assert.notEqual(biMasterOk.status, 401, 'Master com account_session não deve receber 401 no BI');
    assert.notEqual(biMasterOk.status, 403, 'Master com account_session não deve receber 403 no BI');
    if (prevBiFlag === undefined) delete process.env.BI_AUTH_REQUIRED;
    else process.env.BI_AUTH_REQUIRED = prevBiFlag;

    // 12. Gestão de Usuários Master (/api/admin/users)
    const usersDenied = await callApi('GET', '/api/admin/users', null, ownerHeaders);
    assert.equal(usersDenied.status, 403);

    const usersListRes = await callApi('GET', '/api/admin/users', null, masterHeaders);
    assert.equal(usersListRes.status, 200);
    assert.equal(Array.isArray(usersListRes.json.users), true);
    assert.equal(usersListRes.json.users.some(u => u.email === 'joao.109861@gmail.com' && u.is_master), true);

    // Criar novo usuário pelo Master
    const managedEmail = `gerido-${uid}@test.local`;
    createdUserEmails.push(managedEmail);
    const createUserRes = await callApi('POST', '/api/admin/users', {
      first_name: 'Lucas',
      last_name: 'Operador',
      email: managedEmail,
      phone: '+55 11 98888-1234',
      password: 'TempPassword123',
      role_global: 'user',
      active: true
    }, masterHeaders);
    assert.equal(createUserRes.status, 201);
    const managedId = createUserRes.json.user.id;
    assert.equal(createUserRes.json.user.active, true);
    assert.equal(createUserRes.json.user.password_hash, undefined);

    // Desativar usuário -> bloqueia login
    const deactivateRes = await callApi('PATCH', `/api/admin/users/${managedId}`, {
      first_name: 'Lucas',
      last_name: 'Desativado',
      active: false
    }, masterHeaders);
    assert.equal(deactivateRes.status, 200);
    assert.equal(deactivateRes.json.user.active, false);

    const blockedLogin = await callApi('POST', '/api/customer/auth/login', {
      email: managedEmail,
      password: 'TempPassword123'
    });
    assert.notEqual(blockedLogin.status, 200);

    // Reativar e atribuir papel de gestor no restaurante
    const reactivateRes = await callApi('PATCH', `/api/admin/users/${managedId}`, { active: true }, masterHeaders);
    assert.equal(reactivateRes.status, 200);
    assert.equal(reactivateRes.json.user.active, true);

    const rolesPutRes = await callApi('PUT', `/api/admin/users/${managedId}/restaurant-roles`, {
      roles: [{ restaurant_id: createdRestId, role: 'manager' }]
    }, masterHeaders);
    assert.equal(rolesPutRes.status, 200);
    assert.equal(rolesPutRes.json.user.access_level, 'manager');
    assert.equal(rolesPutRes.json.user.restaurant_roles.length, 1);

    // Redefinir senha e revogar sessões
    const resetPwRes = await callApi('POST', `/api/admin/users/${managedId}/reset-password`, {
      new_password: 'NewMasterSet999',
      revoke_sessions: true
    }, masterHeaders);
    assert.equal(resetPwRes.status, 200);

    const loginNewPw = await callApi('POST', '/api/customer/auth/login', {
      email: managedEmail,
      password: 'NewMasterSet999'
    });
    assert.equal(loginNewPw.status, 200);

    const revokeSessRes = await callApi('POST', `/api/admin/users/${managedId}/revoke-sessions`, {}, masterHeaders);
    assert.equal(revokeSessRes.status, 200);
    assert.ok(revokeSessRes.json.revoked_count >= 1);

    // Proteções da própria conta Master
    const selfDeactivate = await callApi('PATCH', `/api/admin/users/${masterUserId}`, { active: false }, masterHeaders);
    assert.equal(selfDeactivate.status, 400);
    const selfDemote = await callApi('PATCH', `/api/admin/users/${masterUserId}`, { role_global: 'user' }, masterHeaders);
    assert.equal(selfDemote.status, 400);
    const selfDelete = await callApi('DELETE', `/api/admin/users/${masterUserId}`, null, masterHeaders);
    assert.equal(selfDelete.status, 400);

    // Exclusão permanente do usuário gerido
    const deleteUserRes = await callApi('DELETE', `/api/admin/users/${managedId}`, null, masterHeaders);
    assert.equal(deleteUserRes.status, 200);
    assert.equal(deleteUserRes.json.deleted_id, managedId);

    const afterDeleteList = await callApi('GET', `/api/admin/users?q=${encodeURIComponent(managedEmail)}`, null, masterHeaders);
    assert.equal(afterDeleteList.status, 200);
    assert.equal(afterDeleteList.json.users.some(u => u.id === managedId), false);

    if (createdMasterHere) {
      createdUserEmails.push('joao.109861@gmail.com');
    }
  } finally {
    if (createdAppId) db.prepare('DELETE FROM restaurant_applications WHERE id=?').run(createdAppId);
    if (rejectedAppId) db.prepare('DELETE FROM restaurant_applications WHERE id=?').run(rejectedAppId);
    if (createdRestId) db.prepare('DELETE FROM restaurants WHERE id=?').run(createdRestId);
    db.prepare('DELETE FROM restaurants WHERE id=?').run(otherRestId);
    for (const email of createdUserEmails) {
      db.prepare('DELETE FROM users WHERE email=?').run(email);
    }
    db.close();
  }
});
