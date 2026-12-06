import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../server.js';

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
      return {
        statusCode,
        json: rawBody ? JSON.parse(rawBody) : null
      };
    }
  };
}

test('POST /api/ingredient-catalog cadastra ingrediente na base geral, bloqueia duplicados e usa fallback para categoria personalizada', async () => {
  const uniqueName = `Ingrediente Teste ${Date.now()}`;
  const accentedDuplicate = uniqueName.replace('Teste', 'Téste').toLowerCase();
  const db = new DatabaseSync(new URL('../data/booking-restaurantes.sqlite', import.meta.url).pathname);
  let createdCode = null;

  try {
    // 1. Validação de nome obrigatório
    const emptyReq = createMockReq('POST', '/api/ingredient-catalog', { name: '   ', unit: 'g' });
    const emptyRes = createMockRes();
    await handleRequest(emptyReq, emptyRes);
    assert.equal(emptyRes.result.statusCode, 400);

    // 2. Cadastro válido com categoria personalizada (sem source_category_id) -> fallback 'bebidas-e-outros'
    const createReq = createMockReq('POST', '/api/ingredient-catalog', {
      name: uniqueName,
      unit: 'kg',
      specification: 'pacote 1 kg',
      source_category_id: 'categoria-personalizada-inexistente'
    });
    const createRes = createMockRes();
    await handleRequest(createReq, createRes);
    assert.equal(createRes.result.statusCode, 201);
    createdCode = createRes.result.json.ingredient.code;
    assert.ok(createdCode.startsWith('USR-'));
    assert.equal(createRes.result.json.ingredient.name, uniqueName);
    assert.equal(createRes.result.json.ingredient.content_unit, 'kg');
    assert.equal(createRes.result.json.ingredient.specification, 'pacote 1 kg');
    assert.equal(createRes.result.json.ingredient.category_id, 'bebidas-e-outros');

    // 3. Bloqueio de duplicidade ignorando acentos e maiúsculas/minúsculas (409)
    const dupReq = createMockReq('POST', '/api/ingredient-catalog', {
      name: accentedDuplicate,
      unit: 'g'
    });
    const dupRes = createMockRes();
    await handleRequest(dupReq, dupRes);
    assert.equal(dupRes.result.statusCode, 409);
  } finally {
    if (createdCode) {
      db.prepare('DELETE FROM ingredient_catalog WHERE code=?').run(createdCode);
    }
    db.close();
  }
});
