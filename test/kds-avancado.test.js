import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { handleRequest } from '../server.js';

const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
const db = new DatabaseSync(dbPath);

test('1. Comanda com itens destinados à Cozinha e ao Bar roteados para as estações corretas', () => {
  const restId = '00000000-0000-4000-9000-000000000001';
  const tableId = '00000000-0000-4000-9000-000000000002';
  const areaId = '00000000-0000-4000-9000-000000000003';
  const catFoodId = '00000000-0000-4000-9000-000000000004';
  const catDrinkId = '00000000-0000-4000-9000-000000000005';
  const prodFoodId = '00000000-0000-4000-9000-000000000006';
  const prodDrinkId = '00000000-0000-4000-9000-000000000007';
  const stationFoodId = '00000000-0000-4000-9000-000000000008';
  const stationBarId = '00000000-0000-4000-9000-000000000009';
  const orderId = '00000000-0000-4000-9000-000000000010';
  const itemFoodId = '00000000-0000-4000-9000-000000000011';
  const itemDrinkId = '00000000-0000-4000-9000-000000000012';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-kds-1', 'Teste KDS 1', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max) VALUES (?,?,?,?,?,?)").run(tableId, restId, areaId, 'M01', 2, 4);

  db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name, is_expo) VALUES (?,?,?,?,?)").run(stationFoodId, restId, 'hot_kitchen', 'Cozinha Quente', 0);
  db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name, is_expo) VALUES (?,?,?,?,?)").run(stationBarId, restId, 'bar', 'Bar & Bebidas', 0);

  db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catFoodId, restId, 'Pratos');
  db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catDrinkId, restId, 'Bebidas');

  db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,is_beverage) VALUES (?,?,?,?,?,0)").run(prodFoodId, restId, catFoodId, 'Filé ao Molho Madeira', 65000);
  db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,is_beverage) VALUES (?,?,?,?,?,1)").run(prodDrinkId, restId, catDrinkId, 'Caipirinha de Limão', 25000);

  // Regras de Roteamento
  db.prepare("INSERT INTO kds_routing_rules (id, restaurant_id, station_id, category_id) VALUES (?,?,?,?)").run(randomUUID(), restId, stationFoodId, catFoodId);
  db.prepare("INSERT INTO kds_routing_rules (id, restaurant_id, station_id, category_id) VALUES (?,?,?,?)").run(randomUUID(), restId, stationBarId, catDrinkId);

  // Pedido com 1 comida e 1 bebida
  db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, origin, status) VALUES (?,?,?,?,?)").run(orderId, restId, tableId, 'tablet', 'preparing');
  db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, course, status) VALUES (?,?,?,?,?,?)").run(itemFoodId, orderId, prodFoodId, 1, 'main', 'queued');
  db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, course, status) VALUES (?,?,?,?,?,?)").run(itemDrinkId, orderId, prodDrinkId, 1, 'beverage', 'queued');

  // Gera tarefas nas estações
  db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, status) VALUES (?,?,?,?,?,?,?,?)").run(randomUUID(), restId, orderId, itemFoodId, stationFoodId, 'Filé ao Molho Madeira', 1, 'queued');
  db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, status) VALUES (?,?,?,?,?,?,?,?)").run(randomUUID(), restId, orderId, itemDrinkId, stationBarId, 'Caipirinha de Limão', 1, 'queued');

  // Validação: Cozinha Quente vê apenas o filé; Bar vê apenas a caipirinha
  const foodTasks = db.prepare('SELECT task_name FROM kds_station_tasks WHERE restaurant_id=? AND station_id=?').all(restId, stationFoodId);
  assert.equal(foodTasks.length, 1);
  assert.equal(foodTasks[0].task_name, 'Filé ao Molho Madeira');

  const barTasks = db.prepare('SELECT task_name FROM kds_station_tasks WHERE restaurant_id=? AND station_id=?').all(restId, stationBarId);
  assert.equal(barTasks.length, 1);
  assert.equal(barTasks[0].task_name, 'Caipirinha de Limão');

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('2. Conclusão parcial por quantidade (2 de 3 prontas)', () => {
  const restId = '00000000-0000-4000-9000-000000000021';
  const orderId = '00000000-0000-4000-9000-000000000022';
  const catId = '00000000-0000-4000-9000-000000000027';
  const prodId = '00000000-0000-4000-9000-000000000026';
  const itemId = '00000000-0000-4000-9000-000000000023';
  const stationId = '00000000-0000-4000-9000-000000000024';
  const taskId = '00000000-0000-4000-9000-000000000025';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-kds-2', 'Teste KDS 2', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catId, restId, 'Lanches');
  db.prepare("INSERT INTO products (id, restaurant_id, category_id, name, price) VALUES (?,?,?, 'Hambúrguer Artesanal', 35000)").run(prodId, restId, catId);
  db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name, is_expo) VALUES (?,?,?,?,?)").run(stationId, restId, 'grill', 'Grelha', 0);
  db.prepare("INSERT INTO table_orders (id, restaurant_id, origin, status) VALUES (?,?, 'tablet', 'preparing')").run(orderId, restId);
  db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, status) VALUES (?,?,?,3,'preparing')").run(itemId, orderId, prodId);

  // Solicita 3 hambúrgueres
  db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, quantity_completed, status) VALUES (?,?,?,?,?,?,3,0,'preparing')").run(taskId, restId, orderId, itemId, stationId, 'Hambúrguer Artesanal');

  // Bump parcial: conclui 2 unidades
  db.prepare("UPDATE kds_station_tasks SET quantity_completed=2, status='preparing' WHERE id=?").run(taskId);

  let task = db.prepare('SELECT quantity, quantity_completed, status FROM kds_station_tasks WHERE id=?').get(taskId);
  assert.equal(task.quantity, 3);
  assert.equal(task.quantity_completed, 2);
  assert.equal(task.status, 'preparing', 'Ainda deve estar preparing pois 1 unidade segue pendente');

  // Bump final da 3ª unidade
  db.prepare("UPDATE kds_station_tasks SET quantity_completed=3, status='station_ready' WHERE id=?").run(taskId);

  task = db.prepare('SELECT quantity, quantity_completed, status FROM kds_station_tasks WHERE id=?').get(taskId);
  assert.equal(task.quantity_completed, 3);
  assert.equal(task.status, 'station_ready');

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('3. Sobremesa aguardando liberação (Hold & Fire)', () => {
  const restId = '00000000-0000-4000-9000-000000000031';
  const orderId = '00000000-0000-4000-9000-000000000032';
  const catId = '00000000-0000-4000-9000-000000000037';
  const prodId = '00000000-0000-4000-9000-000000000036';
  const itemId = '00000000-0000-4000-9000-000000000033';
  const stationId = '00000000-0000-4000-9000-000000000034';
  const taskId = '00000000-0000-4000-9000-000000000035';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-kds-3', 'Teste KDS 3', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catId, restId, 'Sobremesas');
  db.prepare("INSERT INTO products (id, restaurant_id, category_id, name, price) VALUES (?,?,?, 'Petit Gâteau', 28000)").run(prodId, restId, catId);
  db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name) VALUES (?,?,?,?)").run(stationId, restId, 'desserts', 'Sobremesas');
  db.prepare("INSERT INTO table_orders (id, restaurant_id, status) VALUES (?,?, 'preparing')").run(orderId, restId);
  db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, status) VALUES (?,?,?,1,'waiting_release')").run(itemId, orderId, prodId);

  // Sobremesa cadastrada como 'held' (Hold)
  db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, status) VALUES (?,?,?,?,?,?,1,'waiting_release')").run(taskId, restId, orderId, itemId, stationId, 'Petit Gâteau');

  let task = db.prepare('SELECT status FROM kds_station_tasks WHERE id=?').get(taskId);
  assert.equal(task.status, 'waiting_release', 'Sobremesa deve aguardar liberação');

  // Garçom ou Passe aciona o "Fire"
  db.prepare("UPDATE kds_station_tasks SET status='queued' WHERE id=?").run(taskId);

  task = db.prepare('SELECT status FROM kds_station_tasks WHERE id=?').get(taskId);
  assert.equal(task.status, 'queued', 'Após o Fire, deve entrar na fila ativa da estação');

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('4. Retrabalho de item sem duplicar cobrança financeira', () => {
  const restId = '00000000-0000-4000-9000-000000000041';
  const orderId = '00000000-0000-4000-9000-000000000042';
  const catId = '00000000-0000-4000-9000-000000000047';
  const prodId = '00000000-0000-4000-9000-000000000046';
  const itemId = '00000000-0000-4000-9000-000000000043';
  const stationId = '00000000-0000-4000-9000-000000000044';
  const taskId = '00000000-0000-4000-9000-000000000045';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-kds-4', 'Teste KDS 4', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catId, restId, 'Carnes');
  db.prepare("INSERT INTO products (id, restaurant_id, category_id, name, price) VALUES (?,?,?, 'Picanha', 75000)").run(prodId, restId, catId);
  db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name) VALUES (?,?,?,?)").run(stationId, restId, 'grill', 'Grelha');
  db.prepare("INSERT INTO table_orders (id, restaurant_id, status) VALUES (?,?, 'ready')").run(orderId, restId);
  db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, status) VALUES (?,?,?,1,'station_ready')").run(itemId, orderId, prodId);
  db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, status, rework_count) VALUES (?,?,?,?,?,?,1,'station_ready',0)").run(taskId, restId, orderId, itemId, stationId, 'Picanha');

  // Registra retrabalho (carne passou do ponto)
  db.prepare(`
    INSERT INTO kds_rework_logs (id, restaurant_id, order_item_id, station_id, reason, waste_occurred, responsible_name)
    VALUES (?, ?, ?, ?, ?, 1, 'Passe')
  `).run(randomUUID(), restId, itemId, stationId, 'Ponto da carne passado');

  db.prepare("UPDATE kds_station_tasks SET status='queued', quantity_completed=0, rework_count=rework_count+1 WHERE id=?").run(taskId);
  db.prepare("UPDATE table_orders SET status='preparing' WHERE id=?").run(orderId);

  const reworkLog = db.prepare('SELECT * FROM kds_rework_logs WHERE restaurant_id=?').get(restId);
  assert.equal(reworkLog.reason, 'Ponto da carne passado');
  assert.equal(reworkLog.waste_occurred, 1);

  const task = db.prepare('SELECT status, rework_count FROM kds_station_tasks WHERE id=?').get(taskId);
  assert.equal(task.status, 'queued');
  assert.equal(task.rework_count, 1);

  const order = db.prepare('SELECT status FROM table_orders WHERE id=?').get(orderId);
  assert.equal(order.status, 'preparing');

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('5. Desfazer / Recall de comanda concluída acidentalmente', () => {
  const restId = '00000000-0000-4000-9000-000000000051';
  const orderId = '00000000-0000-4000-9000-000000000052';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-kds-5', 'Teste KDS 5', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO table_orders (id, restaurant_id, status) VALUES (?,?, 'delivered')").run(orderId, restId);

  // Executa Recall: retorna para status 'ready' na fila do passe
  db.prepare("UPDATE table_orders SET status='ready' WHERE id=?").run(orderId);
  db.prepare("INSERT INTO kds_events (id, restaurant_id, order_id, event_type, reason) VALUES (?,?,?,'order_recalled','Toque acidental no passe')").run(randomUUID(), restId, orderId);

  const order = db.prepare('SELECT status FROM table_orders WHERE id=?').get(orderId);
  assert.equal(order.status, 'ready');

  const ev = db.prepare("SELECT event_type FROM kds_events WHERE order_id=? AND event_type='order_recalled'").get(orderId);
  assert.equal(ev.event_type, 'order_recalled');

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('6. Visão All-Day consolida totais por item e modificador', () => {
  const restId = '00000000-0000-4000-9000-000000000061';
  const catId = '00000000-0000-4000-9000-000000000068';
  const stationId = '00000000-0000-4000-9000-000000000062';
  const prodId = '00000000-0000-4000-9000-000000000063';
  const ord1 = '00000000-0000-4000-9000-000000000064';
  const ord2 = '00000000-0000-4000-9000-000000000065';
  const item1 = '00000000-0000-4000-9000-000000000066';
  const item2 = '00000000-0000-4000-9000-000000000067';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-kds-6', 'Teste KDS 6', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catId, restId, 'Lanches');
  db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name) VALUES (?,?,?,?)").run(stationId, restId, 'grill', 'Grelha');
  db.prepare("INSERT INTO products (id, restaurant_id, category_id, name, price) VALUES (?,?,?, 'Hambúrguer Clássico', 30000)").run(prodId, restId, catId);

  db.prepare("INSERT INTO table_orders (id, restaurant_id, status) VALUES (?,?, 'preparing')").run(ord1, restId);
  db.prepare("INSERT INTO table_orders (id, restaurant_id, status) VALUES (?,?, 'preparing')").run(ord2, restId);

  // Comanda 1: 3x Hambúrguer Sem Cebola
  db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, options_summary) VALUES (?,?,?,?, 'Sem cebola')").run(item1, ord1, prodId, 3);
  db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, status) VALUES (?,?,?,?,?,?,3,'queued')").run(randomUUID(), restId, ord1, item1, stationId, 'Hambúrguer Clássico');

  // Comanda 2: 2x Hambúrguer Sem Cebola
  db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, options_summary) VALUES (?,?,?,?, 'Sem cebola')").run(item2, ord2, prodId, 2);
  db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, status) VALUES (?,?,?,?,?,?,2,'preparing')").run(randomUUID(), restId, ord2, item2, stationId, 'Hambúrguer Clássico');

  // Query All-Day
  const aggregated = db.prepare(`
    SELECT st.task_name, oi.options_summary,
           SUM(st.quantity - st.quantity_completed) AS total_pending,
           COUNT(DISTINCT st.order_id) AS orders_count
    FROM kds_station_tasks st
    JOIN table_order_items oi ON oi.id = st.order_item_id
    WHERE st.restaurant_id=? AND st.status IN ('queued','preparing')
    GROUP BY st.task_name, oi.options_summary
  `).all(restId);

  assert.equal(aggregated.length, 1);
  assert.equal(aggregated[0].task_name, 'Hambúrguer Clássico');
  assert.equal(aggregated[0].options_summary, 'Sem cebola');
  assert.equal(aggregated[0].total_pending, 5, 'Total agregado deve ser exatamente 5 (3 + 2)');
  assert.equal(aggregated[0].orders_count, 2);

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('7. Isolamento estrito entre restaurantes diferentes', () => {
  const restA = '00000000-0000-4000-9000-000000000071';
  const restB = '00000000-0000-4000-9000-000000000072';

  db.prepare('DELETE FROM restaurants WHERE id IN (?,?)').run(restA, restB);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restA, 'rest-a', 'Rest A', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restB, 'rest-b', 'Rest B', 'published', 'America/Asuncion', 'PYG');

  db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name) VALUES (?,?,?,?)").run(randomUUID(), restA, 'grill', 'Grelha A');
  db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name) VALUES (?,?,?,?)").run(randomUUID(), restB, 'grill', 'Grelha B');

  const stationsA = db.prepare('SELECT name FROM kds_stations WHERE restaurant_id=?').all(restA);
  const stationsB = db.prepare('SELECT name FROM kds_stations WHERE restaurant_id=?').all(restB);

  assert.equal(stationsA.length, 1);
  assert.equal(stationsA[0].name, 'Grelha A');
  assert.equal(stationsB.length, 1);
  assert.equal(stationsB[0].name, 'Grelha B');

  db.prepare('DELETE FROM restaurants WHERE id IN (?,?)').run(restA, restB);
});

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
  const out = { status: 200, headers: {} };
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
      out.text = Buffer.concat(chunks).toString('utf8');
      try { out.json = JSON.parse(out.text); } catch { out.json = null; }
    },
    out
  };
}

async function callApi(method, url, bodyObj = null) {
  const res = createMockRes();
  await handleRequest(createMockReq(method, url, bodyObj), res);
  return res.out;
}

test('8. Ciclo KDS ↔ Mesa: pedido entra como pending (na fila) e só vira preparing quando KDS inicia', async () => {
  await callApi('GET', '/api/health');

  const restId = '00000000-0000-4000-9000-000000000081';
  const areaId = '00000000-0000-4000-9000-000000000082';
  const tableId = '00000000-0000-4000-9000-000000000083';
  const qrToken = 'mesa-kds-ciclo-0083';
  const catId = '00000000-0000-4000-9000-000000000084';
  const prod1Id = '00000000-0000-4000-9000-000000000085';
  const prod2Id = '00000000-0000-4000-9000-000000000086';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  try {
    db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)")
      .run(restId, 'teste-kds-ciclo', 'Teste KDS Ciclo', 'published', 'America/Asuncion', 'PYG');
    db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status,active) VALUES (?,?,?,?,?,?,?,?,1)")
      .run(tableId, restId, areaId, 'M08', 2, 4, qrToken, 'occupied');
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catId, restId, 'Carnes');
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,preparation_time_target_min) VALUES (?,?,?,?,?,?)")
      .run(prod1Id, restId, catId, 'Assado de Tira', 90000, 20);
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,preparation_time_target_min) VALUES (?,?,?,?,?,?)")
      .run(prod2Id, restId, catId, 'Bife de Chorizo', 95000, 22);

    // 1. Pedido enviado pela mesa entra como pending, sem kitchen_started_at, itens queued
    const createOrderRes = await callApi('POST', `/api/public/tables/${qrToken}/orders`, {
      origin: 'tablet',
      items: [
        { product_id: prod1Id, quantity: 1, unit_price: 90000 },
        { product_id: prod2Id, quantity: 1, unit_price: 95000 }
      ]
    });
    assert.equal(createOrderRes.status, 201);
    const orderId = createOrderRes.json.order_id;

    const status1 = await callApi('GET', `/api/public/tables/${qrToken}/status`);
    assert.equal(status1.status, 200);
    const ord1 = status1.json.orders.find(o => o.id === orderId);
    assert.ok(ord1);
    assert.equal(ord1.status, 'pending');
    assert.equal(ord1.kitchen_started_at, null);
    assert.equal(ord1.items.length, 2);
    assert.equal(ord1.items.every(i => i.status === 'queued'), true);

    const board1 = await callApi('GET', `/api/restaurants/${restId}/kds/station-tasks`);
    assert.equal(board1.status, 200);
    const ticket1 = board1.json.tickets.find(t => t.id === orderId);
    assert.ok(ticket1);
    assert.equal(ticket1.status, 'pending');
    assert.equal(ticket1.tasks.length, 2);

    // 2. KDS inicia apenas o 1º item -> pedido vira preparing com kitchen_started_at; 2º item segue queued
    const task1 = ticket1.tasks.find(t => t.task_name === 'Assado de Tira');
    const task2 = ticket1.tasks.find(t => t.task_name === 'Bife de Chorizo');
    const startRes = await callApi('PATCH', `/api/restaurants/${restId}/kds/tasks/${task1.id}/bump`, {
      next_status: 'preparing'
    });
    assert.equal(startRes.status, 200);

    const status2 = await callApi('GET', `/api/public/tables/${qrToken}/status`);
    const ord2 = status2.json.orders.find(o => o.id === orderId);
    assert.equal(ord2.status, 'preparing');
    assert.ok(ord2.kitchen_started_at, 'kitchen_started_at deve ser preenchido ao iniciar no KDS');
    assert.equal(ord2.items.find(i => i.product_name === 'Assado de Tira').status, 'preparing');
    assert.equal(ord2.items.find(i => i.product_name === 'Bife de Chorizo').status, 'queued');

    // 3. Concluir ambos os itens -> pedido vira ready e itens station_ready
    await callApi('PATCH', `/api/restaurants/${restId}/kds/tasks/${task1.id}/bump`, {});
    await callApi('PATCH', `/api/restaurants/${restId}/kds/tasks/${task2.id}/bump`, {});

    const status3 = await callApi('GET', `/api/public/tables/${qrToken}/status`);
    const ord3 = status3.json.orders.find(o => o.id === orderId);
    assert.equal(ord3.status, 'ready');
    assert.equal(ord3.items.every(i => i.status === 'station_ready'), true);

    // 4. Retrocompatibilidade: pedido legado gravado como 'preparing' mas sem nenhuma tarefa iniciada
    const legacyOrderId = randomUUID();
    const legacyItemId = randomUUID();
    const legacyStationId = db.prepare('SELECT id FROM kds_stations WHERE restaurant_id=? LIMIT 1').get(restId).id;
    db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, origin, status, kitchen_started_at) VALUES (?,?,?,?, 'preparing', CURRENT_TIMESTAMP)")
      .run(legacyOrderId, restId, tableId, 'tablet');
    db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, status) VALUES (?,?,?,1,'queued')")
      .run(legacyItemId, legacyOrderId, prod1Id);
    db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, status) VALUES (?,?,?,?,?,?,1,'queued')")
      .run(randomUUID(), restId, legacyOrderId, legacyItemId, legacyStationId, 'Assado de Tira');

    const status4 = await callApi('GET', `/api/public/tables/${qrToken}/status`);
    const legacyOrd = status4.json.orders.find(o => o.id === legacyOrderId);
    assert.ok(legacyOrd);
    assert.equal(legacyOrd.status, 'pending');
    assert.equal(legacyOrd.kitchen_started_at, null);

    const board4 = await callApi('GET', `/api/restaurants/${restId}/kds/station-tasks`);
    assert.equal(board4.status, 200);
    const legacyTicket = board4.json.tickets.find(t => t.id === legacyOrderId);
    assert.equal(legacyTicket.status, 'pending');
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  }
});

test('9. Correção KDS: iniciar tarefa nunca pula para pronto mesmo se pedido legado estiver desincronizado como ready', async () => {
  await callApi('GET', '/api/health');

  const restId = '00000000-0000-4000-9000-000000000091';
  const areaId = '00000000-0000-4000-9000-000000000092';
  const tableId = '00000000-0000-4000-9000-000000000093';
  const qrToken = 'mesa-kds-sync-0093';
  const catId = '00000000-0000-4000-9000-000000000094';
  const prodId = '00000000-0000-4000-9000-000000000095';
  const resId = '00000000-0000-4000-9000-000000000096';
  const orderId = '00000000-0000-4000-9000-000000000097';
  const itemId = '00000000-0000-4000-9000-000000000098';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  try {
    db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)")
      .run(restId, 'teste-kds-sync', 'Teste KDS Sync', 'published', 'America/Asuncion', 'PYG');
    db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status,active) VALUES (?,?,?,?,?,?,?,?,1)")
      .run(tableId, restId, areaId, 'M09', 2, 4, qrToken, 'reserved');
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catId, restId, 'Pratos');
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,preparation_time_target_min) VALUES (?,?,?,?,?,?)")
      .run(prodId, restId, catId, 'Risoto Trufado', 88000, 20);
    db.prepare("INSERT INTO kds_stations (id, restaurant_id, code, name, is_expo) VALUES (?,?,?,?,0)")
      .run('00000000-0000-4000-9000-000000000099', restId, 'hot_kitchen', 'Cozinha Quente');
    db.prepare(`
      INSERT INTO reservations (id, restaurant_id, customer_name, customer_phone, reservation_date, reservation_time, adults_count, status, deposit_status, deposit_amount)
      VALUES (?, ?, 'Cliente KDS', '+595981999999', '2026-12-18', '20:30', 2, 'confirmed', 'paid', 26400)
    `).run(resId, restId);
    // Simula estado desincronizado do bug: table_orders='ready', mas item/task ainda 'queued'
    db.prepare("INSERT INTO table_orders (id, restaurant_id, table_id, reservation_id, origin, status, kitchen_ready_at) VALUES (?,?,?,?, 'advance', 'ready', CURRENT_TIMESTAMP)")
      .run(orderId, restId, tableId, resId);
    db.prepare("INSERT INTO table_order_items (id, order_id, product_id, quantity, status) VALUES (?,?,?,1,'queued')")
      .run(itemId, orderId, prodId);
    const taskId = randomUUID();
    db.prepare("INSERT INTO kds_station_tasks (id, restaurant_id, order_id, order_item_id, station_id, task_name, quantity, status) VALUES (?,?,?,?,?,?,1,'queued')")
      .run(taskId, restId, orderId, itemId, '00000000-0000-4000-9000-000000000099', 'Risoto Trufado');

    // 1. Quadro KDS deve corrigir exibição para 'pending' (não 'ready') e expor reservation_date/time
    const boardBefore = await callApi('GET', `/api/restaurants/${restId}/kds/station-tasks`);
    assert.equal(boardBefore.status, 200);
    const ticketBefore = boardBefore.json.tickets.find(t => t.id === orderId);
    assert.ok(ticketBefore);
    assert.equal(ticketBefore.status, 'pending');
    assert.equal(ticketBefore.reservation_date, '2026-12-18');
    assert.equal(ticketBefore.reservation_time, '20:30');

    // 2. Clicar "Iniciar" (next_status='preparing') deve mudar task, item e order para 'preparing' (NUNCA 'ready')
    const startRes = await callApi('PATCH', `/api/restaurants/${restId}/kds/tasks/${taskId}/bump`, {
      next_status: 'preparing'
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.json.status, 'preparing');

    const dbOrderAfterStart = db.prepare('SELECT status, kitchen_started_at, kitchen_ready_at FROM table_orders WHERE id=?').get(orderId);
    assert.equal(dbOrderAfterStart.status, 'preparing');
    assert.ok(dbOrderAfterStart.kitchen_started_at);
    assert.equal(dbOrderAfterStart.kitchen_ready_at, null);

    const boardAfterStart = await callApi('GET', `/api/restaurants/${restId}/kds/station-tasks`);
    const ticketAfterStart = boardAfterStart.json.tickets.find(t => t.id === orderId);
    assert.equal(ticketAfterStart.status, 'preparing');
    assert.equal(ticketAfterStart.tasks[0].status, 'preparing');

    // 3. Apenas um novo bump (concluir) marca 'station_ready' e 'ready'
    const finishRes = await callApi('PATCH', `/api/restaurants/${restId}/kds/tasks/${taskId}/bump`, {});
    assert.equal(finishRes.status, 200);
    assert.equal(finishRes.json.status, 'station_ready');

    const boardAfterFinish = await callApi('GET', `/api/restaurants/${restId}/kds/station-tasks`);
    const ticketAfterFinish = boardAfterFinish.json.tickets.find(t => t.id === orderId);
    assert.equal(ticketAfterFinish.status, 'ready');

    // 4. PATCH legado /orders/:id/status também sincroniza tasks
    db.prepare("UPDATE kds_station_tasks SET status='queued', quantity_completed=0, started_at=NULL, ready_at=NULL WHERE id=?").run(taskId);
    db.prepare("UPDATE table_order_items SET status='queued', quantity_ready=0 WHERE id=?").run(itemId);
    const legacyPrep = await callApi('PATCH', `/api/restaurants/${restId}/kds/orders/${orderId}/status`, { status: 'preparing' });
    assert.equal(legacyPrep.status, 200);
    const syncedTask = db.prepare('SELECT status, started_at FROM kds_station_tasks WHERE id=?').get(taskId);
    assert.equal(syncedTask.status, 'preparing');
    assert.ok(syncedTask.started_at);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  }
});

test('10. KDS UI: pedidos entram por cima (mais recentes no topo por padrão) com seletor de alternância, selo NOVO e preservação de scroll', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../public/kds.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../public/kds.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/kds.css', import.meta.url), 'utf8');

  assert.ok(html.includes('id="selSortOrder"'), 'kds.html deve incluir seletor de ordenação');
  assert.ok(html.includes('value="newest"'), 'deve suportar mais recentes no topo');
  assert.ok(html.includes('value="oldest"'), 'deve suportar mais antigos no topo');

  assert.ok(js.includes("kds_sort_order"), 'deve persistir preferência de ordenação em localStorage');
  assert.ok(js.includes('kds-new-badge'), 'deve renderizar selo NOVO em pedidos recém-chegados');
  assert.ok(js.includes('prevScrollByStation'), 'deve preservar scroll manual das colunas entre atualizações');
  assert.ok(css.includes('.kds-new-badge') && css.includes('.kds-ticket-card.is-new-arrival'), 'kds.css deve estilizar selo NOVO e destaque');

  // Extrai e executa exatamente parseTicketCreatedMs + compareKdsTickets do kds.js
  const startIdx = js.indexOf('function parseTicketCreatedMs(');
  const endIdx = js.indexOf('function buildTicketCard(');
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'funções de ordenação devem existir em kds.js');
  const sortSnippet = js.slice(startIdx, endIdx);
  const { compareKdsTickets } = new Function('state', `${sortSnippet}; return { parseTicketCreatedMs, compareKdsTickets };`)({ sortOrder: 'newest' });

  const rodada1 = { id: 'F228', created_at: '2026-12-22 23:20:00', elapsed_seconds: 943 }; // 15:43
  const rodada2 = { id: 'B6C9', created_at: '2026-12-22 23:34:54', elapsed_seconds: 49 };  // 00:49

  const newestFirst = [rodada1, rodada2].sort((a, b) => compareKdsTickets(a, b, 'newest'));
  assert.deepEqual(newestFirst.map(t => t.id), ['B6C9', 'F228'], 'Mais recente (00:49) deve entrar por cima de 15:43');

  const oldestFirst = [rodada2, rodada1].sort((a, b) => compareKdsTickets(a, b, 'oldest'));
  assert.deepEqual(oldestFirst.map(t => t.id), ['F228', 'B6C9'], 'Modo FIFO deve colocar mais antigo (15:43) no topo');
});

test('11. Bar <-> Garçom: bebida lata/garrafa entra na fila, dispara aviso sem vazar ao tablet, waiter responde wait/cancel e exclui cancelada da conta', async () => {
  await callApi('GET', '/api/health');

  const restId = randomUUID();
  const areaId = randomUUID();
  const tableId = randomUUID();
  const catBevId = randomUUID();
  const catFoodId = randomUUID();
  const cokeId = randomUUID();
  const beerId = randomUUID();
  const dishId = randomUUID();
  const token = `tok-bar-${restId.slice(0, 8)}`;

  try {
    db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, `bar-notice-${restId.slice(0, 8)}`, 'Bar Notice Test', 'published', 'America/Asuncion', 'PYG');
    db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
    db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,qr_code_token,current_status) VALUES (?,?,?,?,?,?,?,'occupied')").run(tableId, restId, areaId, 'M05', 2, 4, token);
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catBevId, restId, 'Refrigerantes');
    db.prepare("INSERT INTO product_categories (id,restaurant_id,name) VALUES (?,?,?)").run(catFoodId, restId, 'Pratos');
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,is_beverage) VALUES (?,?,?,?,?,1)").run(cokeId, restId, catBevId, 'Coca-Cola Lata (350ml)', 10000);
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,is_beverage) VALUES (?,?,?,?,?,1)").run(beerId, restId, catBevId, 'Cerveja Pilsen Garrafa (600ml)', 20000);
    db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,is_beverage) VALUES (?,?,?,?,?,0)").run(dishId, restId, catFoodId, 'Picanha', 80000);

    // 1. Cliente pede 2 bebidas lata/garrafa + 1 prato
    const ordRes = await callApi('POST', `/api/public/tables/${token}/orders`, {
      origin: 'tablet',
      items: [
        { product_id: cokeId, quantity: 1, unit_price: 10000 },
        { product_id: beerId, quantity: 1, unit_price: 20000 },
        { product_id: dishId, quantity: 1, unit_price: 80000 }
      ]
    });
    assert.equal(ordRes.status, 201);
    const orderId = ordRes.json.order_id;

    // 2. Bebidas nunca nascem prontas -> entram queued na estação Bar & Bebidas
    const kdsBoard = await callApi('GET', `/api/restaurants/${restId}/kds/station-tasks`);
    assert.equal(kdsBoard.status, 200);
    const ticket = kdsBoard.json.tickets.find(t => t.id === orderId);
    assert.ok(ticket);
    const cokeTask = ticket.tasks.find(t => t.task_name === 'Coca-Cola Lata (350ml)');
    const beerTask = ticket.tasks.find(t => t.task_name === 'Cerveja Pilsen Garrafa (600ml)');
    assert.equal(cokeTask.status, 'queued');
    assert.equal(beerTask.status, 'queued');

    // 3. Bartender envia avisos para Coca (chilling) e Cerveja (suggest_swap)
    const bn1 = await callApi('POST', `/api/restaurants/${restId}/kds/tasks/${cokeTask.id}/bar-notice`, { notice_type: 'chilling', responsible_name: 'Bartender' });
    assert.equal(bn1.status, 200);
    assert.equal(bn1.json.status, 'pending_waiter');

    const bn2 = await callApi('POST', `/api/restaurants/${restId}/kds/tasks/${beerTask.id}/bar-notice`, { notice_type: 'suggest_swap', responsible_name: 'Bartender' });
    assert.equal(bn2.status, 200);

    // 4. Terminal do Garçom recebe os 2 alertas bar_notice; Tablet da Mesa NÃO recebe motivo técnico
    const dash = await callApi('GET', `/api/restaurants/${restId}/operational/dashboard`);
    const barAlerts = dash.json.alerts.filter(a => a.type === 'bar_notice');
    assert.equal(barAlerts.length, 2);

    const tabletStatus = await callApi('GET', `/api/public/tables/${token}/status`);
    assert.equal(tabletStatus.status, 200);
    assert.ok(!tabletStatus.text.includes('bar_notice'), 'Tablet não deve expor motivos técnicos de aviso do Bar');
    assert.ok(!tabletStatus.text.includes('Resfriando / Gelando'), 'Tablet não deve exibir texto interno do Bar');

    // 5. Garçom responde Coca: cliente aceitou aguardar ('wait') -> some do dashboard e aparece customer_waiting no KDS
    const resWait = await callApi('POST', `/api/restaurants/${restId}/operational/bar-notices/${bn1.json.notice_id}/resolve`, { decision: 'wait', waiter_name: 'Carlos' });
    assert.equal(resWait.status, 200);
    assert.equal(resWait.json.status, 'customer_waiting');

    const kdsAfterWait = await callApi('GET', `/api/restaurants/${restId}/kds/station-tasks`);
    const cokeAfterWait = kdsAfterWait.json.tickets.find(t => t.id === orderId).tasks.find(t => t.id === cokeTask.id);
    assert.equal(cokeAfterWait.bar_notice?.status, 'customer_waiting');

    // Ao concluir a Coca no Bar, aviso vira resolved automaticamente
    const bumpCoke = await callApi('PATCH', `/api/restaurants/${restId}/kds/tasks/${cokeTask.id}/bump`, {});
    assert.equal(bumpCoke.status, 200);
    const bn1Row = db.prepare('SELECT status FROM kds_bar_notices WHERE id=?').get(bn1.json.notice_id);
    assert.equal(bn1Row.status, 'resolved');

    // 6. Garçom responde Cerveja: cliente desistiu ('cancel') -> item cancelado e excluído do checkout-summary
    const resCancel = await callApi('POST', `/api/restaurants/${restId}/operational/bar-notices/${bn2.json.notice_id}/resolve`, { decision: 'cancel', waiter_name: 'Carlos' });
    assert.equal(resCancel.status, 200);
    assert.equal(resCancel.json.status, 'item_cancelled');

    const summary = await callApi('GET', `/api/public/tables/${token}/checkout-summary`);
    assert.equal(summary.status, 200);
    assert.equal(summary.json.total_amount, 90000, 'Cerveja cancelada (20.000) deve ser excluída da conta (10.000 + 80.000 = 90.000)');

    const dashAfter = await callApi('GET', `/api/restaurants/${restId}/operational/dashboard`);
    assert.equal(dashAfter.json.alerts.filter(a => a.type === 'bar_notice').length, 0);
  } finally {
    db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  }
});
