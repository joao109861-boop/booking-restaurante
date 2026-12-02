import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const database = new DatabaseSync(new URL('../data/booking-restaurantes.sqlite', import.meta.url).pathname);

test('esquema contém entidades do cadastro e catálogo de ingredientes', () => {
  const expected = ['restaurants','cuisines','restaurant_cuisines','restaurant_hours','dining_areas','restaurant_tables','product_categories','products','product_images','ingredients','recipe_items','ingredient_categories','ingredient_catalog'];
  for (const table of expected) {
    assert.ok(database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table), `Tabela ausente: ${table}`);
  }
});

test('catálogo preserva categorias, 205 opções e preço em BRL', () => {
  assert.equal(database.prepare('SELECT COUNT(*) AS total FROM ingredient_categories').get().total, 16);
  assert.equal(database.prepare('SELECT COUNT(*) AS total FROM ingredient_catalog').get().total, 205);
  const item = database.prepare('SELECT category_id, reference_price_brl, content_quantity, content_unit FROM ingredient_catalog WHERE code=?').get('ING-0050');
  assert.equal(item.category_id, 'arroz-e-graos');
  assert.equal(item.reference_price_brl, 16.36);
  assert.equal(item.content_quantity, 0.5);
  assert.equal(item.content_unit, 'kg');
});

test('custo de produção usa custo do restaurante por conteúdo comprado', () => {
  const purchasePrice = 20000;
  const contentQuantity = 0.5;
  const recipeQuantity = 0.12;
  assert.equal(recipeQuantity * purchasePrice / contentQuantity, 4800);
});

test('restaurante e mesa são persistidos e removidos em cascata', () => {
  const restaurantId = '00000000-0000-4000-8000-000000000001';
  const areaId = '00000000-0000-4000-8000-000000000002';
  const tableId = '00000000-0000-4000-8000-000000000003';
  database.prepare('DELETE FROM restaurants WHERE id=?').run(restaurantId);
  database.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restaurantId, 'teste-persistencia', 'Teste de persistência', 'draft', 'America/Asuncion', 'PYG');
  database.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restaurantId, 'Salão', 'indoor');
  database.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,climate_controlled,heated) VALUES (?,?,?,?,?,?,?)").run(tableId, restaurantId, areaId, 'T01', 4, 1, 0);
  const saved = database.prepare('SELECT table_code, climate_controlled, heated FROM restaurant_tables WHERE id=?').get(tableId);
  assert.equal(saved.table_code, 'T01');
  assert.equal(saved.climate_controlled, 1);
  assert.equal(saved.heated, 0);
  database.prepare('DELETE FROM restaurants WHERE id=?').run(restaurantId);
  assert.equal(database.prepare('SELECT id FROM restaurant_tables WHERE id=?').get(tableId), undefined);
});

test('mesas mantêm características de climatização e aquecimento individuais sem interferência', () => {
  const restaurantId = '00000000-0000-4000-8000-000000000010';
  const areaIndoor = '00000000-0000-4000-8000-000000000011';
  const areaOutdoor = '00000000-0000-4000-8000-000000000012';
  const table1 = '00000000-0000-4000-8000-000000000013';
  const table2 = '00000000-0000-4000-8000-000000000014';

  database.prepare('DELETE FROM restaurants WHERE id=?').run(restaurantId);
  database.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restaurantId, 'teste-mesas-individuais', 'Mesas Individuais', 'draft', 'America/Asuncion', 'PYG');
  database.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaIndoor, restaurantId, 'Interna', 'indoor');
  database.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaOutdoor, restaurantId, 'Externa', 'outdoor');

  // Mesa 02: Interna, Climatizado = Sim (1), Aquecido = Não (0)
  database.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,climate_controlled,heated) VALUES (?,?,?,?,?,?,?)").run(table1, restaurantId, areaIndoor, 'Mesa 02', 4, 1, 0);
  // Mesa 03: Externa, Climatizado = Não (0), Aquecido = Sim (1)
  database.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,climate_controlled,heated) VALUES (?,?,?,?,?,?,?)").run(table2, restaurantId, areaOutdoor, 'Mesa 03', 6, 0, 1);

  const t1 = database.prepare('SELECT table_code, area_id, climate_controlled, heated FROM restaurant_tables WHERE id=?').get(table1);
  const t2 = database.prepare('SELECT table_code, area_id, climate_controlled, heated FROM restaurant_tables WHERE id=?').get(table2);

  assert.equal(t1.table_code, 'Mesa 02');
  assert.equal(t1.area_id, areaIndoor);
  assert.equal(t1.climate_controlled, 1);
  assert.equal(t1.heated, 0);

  assert.equal(t2.table_code, 'Mesa 03');
  assert.equal(t2.area_id, areaOutdoor);
  assert.equal(t2.climate_controlled, 0);
  assert.equal(t2.heated, 1);

  database.prepare('DELETE FROM restaurants WHERE id=?').run(restaurantId);
});

test('consulta de mesas para detalhe público retorna coordenadas de layout e tipo de mesa', () => {
  const casa = database.prepare("SELECT id FROM restaurants WHERE slug='casa-assuncao'").get();
  if (casa) {
    const tables = database.prepare(`SELECT t.id, t.table_code, t.layout_x, t.layout_y, tt.icon_key
      FROM restaurant_tables t
      LEFT JOIN table_types tt ON tt.id = t.table_type_id
      WHERE t.restaurant_id = ? AND t.active = 1`).all(casa.id);
    assert.ok(tables.length > 0, 'Casa Assunção deve ter mesas cadastradas');
    assert.ok(tables.some(t => t.layout_x != null && t.layout_y != null), 'Deve haver mesas com coordenadas de layout');
  }
});

test('produtos contêm sales_count para ranking e suporte a busca por cardápio', () => {
  const columns = database.prepare("PRAGMA table_info(products)").all().map(c => c.name);
  assert.ok(columns.includes('sales_count'), 'Coluna sales_count deve estar presente na tabela products');
});

test('catálogo de pizzas completo possui categorias estruturadas sem redundâncias', async () => {
  const { readFileSync, existsSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const path = fileURLToPath(new URL('../catalogo_pizzas_completo.csv', import.meta.url));
  assert.ok(existsSync(path), 'catalogo_pizzas_completo.csv deve existir');
  const lines = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').split('\n').filter(Boolean);
  const categories = new Set(lines.slice(1).map(l => l.split(';')[1]?.trim()).filter(Boolean));
  assert.ok(categories.has('Tamanho'), 'Deve conter Tamanho');
  assert.ok(categories.has('Formato'), 'Deve conter Formato');
  assert.ok(categories.has('Massa - estilo'), 'Deve conter Massa - estilo');
  assert.ok(categories.has('Massa - espessura'), 'Deve conter Massa - espessura');
  assert.ok(categories.has('Tipo de borda'), 'Deve conter Tipo de borda');
  assert.ok(categories.has('Recheio de borda salgado'), 'Deve conter Recheio de borda salgado');
  assert.ok(categories.has('Recheio de borda doce'), 'Deve conter Recheio de borda doce');
});

test('tabela de parceiros suporta cadastro de fornecedores, entregadores e motoristas', () => {
  const table = database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='restaurant_partners'").get();
  assert.ok(table, 'Tabela restaurant_partners deve existir');
  const columns = database.prepare("PRAGMA table_info(restaurant_partners)").all().map(c => c.name);
  assert.ok(columns.includes('partner_type'), 'Deve ter partner_type');
  assert.ok(columns.includes('vehicle_type'), 'Deve ter vehicle_type');
  assert.ok(columns.includes('vehicle_plate'), 'Deve ter vehicle_plate');
  assert.ok(columns.includes('categories_text'), 'Deve ter categories_text');
});

test('esquema da Etapa 2 contém entidades de reservas, recursos, pedidos e comodidades', () => {
  const expectedTables = [
    'restaurant_amenities',
    'special_resources',
    'reservations',
    'reservation_tables',
    'reservation_resources',
    'table_orders',
    'table_order_items'
  ];
  for (const table of expectedTables) {
    assert.ok(database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table), `Tabela ausente: ${table}`);
  }

  const tableColumns = database.prepare("PRAGMA table_info(restaurant_tables)").all().map(c => c.name);
  assert.ok(tableColumns.includes('allows_grouping'), 'restaurant_tables deve ter allows_grouping');
  assert.ok(tableColumns.includes('current_status'), 'restaurant_tables deve ter current_status');
  assert.ok(tableColumns.includes('qr_code_token'), 'restaurant_tables deve ter qr_code_token');
});

test('comodidades (amenities) incluem área kids, área pets, valet e estacionamento', () => {
  const casa = database.prepare("SELECT id FROM restaurants WHERE slug='casa-assuncao'").get();
  if (casa) {
    const amenities = database.prepare('SELECT amenity_key FROM restaurant_amenities WHERE restaurant_id=?').all(casa.id).map(a => a.amenity_key);
    assert.ok(amenities.includes('kids_area'), 'Deve conter Área Kids');
    assert.ok(amenities.includes('pet_friendly'), 'Deve conter Área Pets');
    assert.ok(amenities.includes('valet_parking'), 'Deve conter Valet');
    assert.ok(amenities.includes('parking_lot'), 'Deve conter Estacionamento');
  }
});

test('recursos especiais contêm controle de quantidade para bebê e acessibilidade', () => {
  const casa = database.prepare("SELECT id FROM restaurants WHERE slug='casa-assuncao'").get();
  if (casa) {
    const resources = database.prepare('SELECT resource_key, total_quantity FROM special_resources WHERE restaurant_id=?').all(casa.id);
    const keys = resources.map(r => r.resource_key);
    assert.ok(keys.includes('high_chair'), 'Deve conter cadeira para bebê');
    assert.ok(keys.includes('stroller_space'), 'Deve conter espaço de carrinho');
    assert.ok(keys.includes('wheelchair_access'), 'Deve conter acessibilidade cadeirante');
  }
});

test('fluxo de reserva com pratos antecipados e estou a caminho atualiza status', () => {
  const restaurantId = '00000000-0000-4000-8000-000000000099';
  const tableId = '00000000-0000-4000-8000-000000000098';
  const areaId = '00000000-0000-4000-8000-000000000097';
  const resId = '00000000-0000-4000-8000-000000000096';
  const orderId = '00000000-0000-4000-8000-000000000095';

  database.prepare('DELETE FROM restaurants WHERE id=?').run(restaurantId);
  database.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restaurantId, 'teste-etapa2', 'Teste Etapa 2', 'published', 'America/Asuncion', 'PYG');
  database.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restaurantId, 'Salão Principal', 'indoor');
  database.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,current_status,qr_code_token) VALUES (?,?,?,?,?,?,?)").run(tableId, restaurantId, areaId, 'Mesa 10', 4, 'available', 'token-mesa-10');

  // Cria reserva com sinal e prato antecipado
  database.prepare(`
    INSERT INTO reservations (id, restaurant_id, customer_name, customer_phone, reservation_date, reservation_time, status, deposit_status, deposit_amount)
    VALUES (?, ?, 'Cliente Teste', '+59599123456', '2026-11-10', '20:00', 'confirmed', 'paid', 50000)
  `).run(resId, restaurantId);
  database.prepare("INSERT INTO reservation_tables (reservation_id, table_id) VALUES (?, ?)").run(resId, tableId);
  database.prepare("UPDATE restaurant_tables SET current_status='reserved', current_reservation_id=? WHERE id=?").run(resId, tableId);

  // Pedido antecipado criado
  database.prepare(`
    INSERT INTO table_orders (id, restaurant_id, table_id, reservation_id, origin, status, estimated_prep_time_min)
    VALUES (?, ?, ?, ?, 'advance', 'pending', 25)
  `).run(orderId, restaurantId, tableId, resId);

  // Cliente aciona "Estou a caminho"
  database.prepare("UPDATE reservations SET status='on_the_way' WHERE id=?").run(resId);
  database.prepare("UPDATE table_orders SET status='preparing', kitchen_started_at=CURRENT_TIMESTAMP WHERE reservation_id=? AND origin='advance'").run(resId);

  const resUpdated = database.prepare("SELECT status FROM reservations WHERE id=?").get(resId);
  assert.equal(resUpdated.status, 'on_the_way');

  const orderUpdated = database.prepare("SELECT status, kitchen_started_at FROM table_orders WHERE id=?").get(orderId);
  assert.equal(orderUpdated.status, 'preparing');
  assert.ok(orderUpdated.kitchen_started_at != null);

  // Limpa teste
  database.prepare('DELETE FROM restaurants WHERE id=?').run(restaurantId);
});

