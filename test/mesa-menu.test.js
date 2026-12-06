import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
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
  let headers = {};
  const chunks = [];
  return {
    headersSent: false,
    writeHead(code, hdrs = {}) {
      statusCode = code;
      headers = { ...hdrs };
      this.headersSent = true;
    },
    end(chunk = '') {
      if (chunk !== undefined && chunk !== null && chunk !== '') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
    },
    get result() {
      const buffer = Buffer.concat(chunks);
      const rawBody = buffer.toString('utf8');
      let json = null;
      try { json = rawBody ? JSON.parse(rawBody) : null; } catch { json = null; }
      return { statusCode, headers, buffer, rawBody, json };
    }
  };
}

// PNG 1x1 transparente válido
const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const SAMPLE_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;

test('mesa menu: carrega em restaurante draft, proxy de imagem data URL e preserva qr_code_token em PUT', async () => {
  // Garante que ensureReady() já rodou antes de inserir o restaurante isolado de teste
  await handleRequest(createMockReq('GET', '/api/public/restaurants'), createMockRes());

  const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
  const db = new DatabaseSync(dbPath);

  const restId = '00000000-0000-4000-8000-000000000971';
  const slug = 'teste-mesa-menu-loading';
  const areaId = '00000000-0000-4000-8000-000000000972';
  const tableId = '00000000-0000-4000-8000-000000000973';
  const qrToken = 'mesa-mesa-01-cd53test';
  const catFoodId = '00000000-0000-4000-8000-000000000974';
  const catDrinkId = '00000000-0000-4000-8000-000000000975';
  const prodFoodId = '00000000-0000-4000-8000-000000000976';
  const prodDrinkId = '00000000-0000-4000-8000-000000000977';
  const imgFoodId = '00000000-0000-4000-8000-000000000978';
  const incId = '00000000-0000-4000-8000-000000000979';

  db.prepare('DELETE FROM restaurants WHERE id=? OR slug=?').run(restId, slug);

  try {
    // Cria restaurante inicialmente como 'draft' para validar carregamento do cardápio na mesa
    db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(
      restId, slug, 'Restaurante Teste Mesa', 'draft', 'America/Asuncion', 'PYG'
    );
    db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão Principal', 'indoor');
    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status,active) VALUES (?,?,?,?,?,?,?,?,1)").run(
      tableId, restId, areaId, 'Mesa 01', 1, 4, qrToken, 'occupied'
    );
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,1)").run(catFoodId, restId, 'Pratos Principais', 1);
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,1)").run(catDrinkId, restId, 'Bebidas Artesanais', 2);
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,description,price,currency_code,availability_status,active,allows_inclusions,is_beverage) VALUES (?,?,?,?,?,?,?,?,1,1,0)").run(
      prodFoodId, restId, catFoodId, 'Bife de Chorizo', 'Corte nobre na brasa', 85000, 'PYG', 'available'
    );
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,description,price,currency_code,availability_status,active,allows_inclusions,is_beverage,beverage_type) VALUES (?,?,?,?,?,?,?,?,1,0,1,?)").run(
      prodDrinkId, restId, catDrinkId, 'Limonada com Hortelã', 'Refrescante natural', 18000, 'PYG', 'available', 'Suco Natural'
    );
    db.prepare("INSERT INTO inclusion_items (id,restaurant_id,name,price_pyg,applies_to,active,sort_order) VALUES (?,?,?,?,?,1,1)").run(
      incId, restId, 'Molho Chimichurri', 5000, 'food'
    );
    db.prepare("INSERT INTO product_inclusions (product_id,inclusion_id) VALUES (?,?)").run(prodFoodId, incId);
    db.prepare("INSERT INTO product_images (id,restaurant_id,product_id,image_url,image_type,moderation_status,sort_order,is_primary,media_type) VALUES (?,?,?,?,?,?,0,1,'image')").run(
      imgFoodId, restId, prodFoodId, SAMPLE_DATA_URL, 'official', 'approved'
    );

    // 1) GET /api/public/tables/:token/menu funciona mesmo em status='draft' e converte data URL em endpoint de imagem
    const menuRes = createMockRes();
    await handleRequest(createMockReq('GET', `/api/public/tables/${qrToken}/menu`), menuRes);
    assert.equal(menuRes.result.statusCode, 200);
    assert.equal(menuRes.result.json.restaurant_id, restId);
    assert.equal(menuRes.result.json.restaurant_status, 'draft');
    assert.equal(menuRes.result.json.menu.length, 2);

    const foodCat = menuRes.result.json.menu.find(c => c.name === 'Pratos Principais');
    assert.ok(foodCat, 'Categoria de comidas presente');
    assert.equal(foodCat.is_beverage, false);
    assert.equal(foodCat.products.length, 1);
    assert.equal(foodCat.products[0].image_url, `/api/public/product-images/${imgFoodId}`);
    assert.equal(foodCat.products[0].inclusions.length, 1);
    assert.equal(foodCat.products[0].inclusions[0].name, 'Molho Chimichurri');

    const drinkCat = menuRes.result.json.menu.find(c => c.name === 'Bebidas Artesanais');
    assert.ok(drinkCat, 'Categoria de bebidas presente');
    assert.equal(drinkCat.is_beverage, true);
    assert.equal(drinkCat.products[0].beverage_type, 'Suco Natural');

    // 2) GET /api/public/product-images/:id serve o PNG binário decodificado corretamente
    const imgRes = createMockRes();
    await handleRequest(createMockReq('GET', `/api/public/product-images/${imgFoodId}`), imgRes);
    assert.equal(imgRes.result.statusCode, 200);
    assert.equal(imgRes.result.headers['Content-Type'], 'image/png');
    assert.deepEqual(imgRes.result.buffer, Buffer.from(SAMPLE_PNG_BASE64, 'base64'));

    // Também garante que /api/public/restaurants/:slug quando publicado retorna a URL proxy leve (sem base64 inline)
    db.prepare("UPDATE restaurants SET status='published' WHERE id=?").run(restId);
    const detailRes = createMockRes();
    await handleRequest(createMockReq('GET', `/api/public/restaurants/${slug}`), detailRes);
    assert.equal(detailRes.result.statusCode, 200);
    const pubFoodCat = detailRes.result.json.menu.find(c => c.name === 'Pratos Principais');
    assert.equal(pubFoodCat.products[0].image_url, `/api/public/product-images/${imgFoodId}`);

    // 3) GET /api/public/tables/:token/status retorna restaurant_tables e restaurant_status
    const statusRes = createMockRes();
    await handleRequest(createMockReq('GET', `/api/public/tables/${qrToken}/status`), statusRes);
    assert.equal(statusRes.result.statusCode, 200);
    assert.equal(statusRes.result.json.table.restaurant_status, 'published');
    assert.ok(Array.isArray(statusRes.result.json.restaurant_tables));
    assert.equal(statusRes.result.json.restaurant_tables.length, 1);
    assert.equal(statusRes.result.json.restaurant_tables[0].qr_code_token, qrToken);

    // 4) PUT /api/restaurants/:id preserva qr_code_token e current_status da mesa ao salvar cadastro
    const putPayload = {
      restaurant: { name: 'Restaurante Teste Mesa', slug, status: 'published', phone: '+595981000000', city: 'Assunção' },
      cuisines: [],
      hours: [],
      areas: [{ id: areaId, name: 'Salão Principal', kind: 'indoor', climate_controlled: true, heated: false }],
      tables: [{ id: tableId, area_id: areaId, table_code: 'Mesa 01', capacity_min: 1, capacity_max: 4 }],
      categories: [
        { id: catFoodId, name: 'Pratos Principais', sort_order: 1 },
        { id: catDrinkId, name: 'Bebidas Artesanais', sort_order: 2 }
      ],
      products: [
        { id: prodFoodId, category_id: catFoodId, name: 'Bife de Chorizo', price: 85000, is_beverage: false },
        { id: prodDrinkId, category_id: catDrinkId, name: 'Limonada com Hortelã', price: 18000, is_beverage: true, beverage_type: 'Suco Natural' }
      ],
      images: [],
      locationMedia: [],
      ingredientCategories: [],
      ingredients: [],
      recipes: [],
      optionGroups: [],
      optionValues: []
    };
    const putRes = createMockRes();
    await handleRequest(createMockReq('PUT', `/api/restaurants/${restId}`, putPayload), putRes);
    assert.equal(putRes.result.statusCode, 200);

    const savedTable = db.prepare('SELECT id, qr_code_token, current_status FROM restaurant_tables WHERE id=?').get(tableId);
    assert.equal(savedTable.qr_code_token, qrToken, 'qr_code_token deve ser preservado após PUT');
    assert.equal(savedTable.current_status, 'occupied', 'current_status deve ser preservado após PUT');
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  }
});
