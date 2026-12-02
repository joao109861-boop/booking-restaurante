import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const dbPath = fileURLToPath(new URL('../data/booking-restaurantes.sqlite', import.meta.url));
const db = new DatabaseSync(dbPath);

const tableColumns = db.prepare("PRAGMA table_info(restaurant_tables)").all();
if (!tableColumns.some(c => c.name === 'assigned_waiter_name')) {
  db.exec("ALTER TABLE restaurant_tables ADD COLUMN assigned_waiter_name TEXT");
}

test('disponibilidade de mesas considera capacidade e sobreposição de horários', () => {
  const restId = '00000000-0000-4000-8000-000000000101';
  const areaId = '00000000-0000-4000-8000-000000000102';
  const table1 = '00000000-0000-4000-8000-000000000103';
  const table2 = '00000000-0000-4000-8000-000000000104';
  const resId = '00000000-0000-4000-8000-000000000105';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-disp', 'Teste Disp', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,current_status,qr_code_token) VALUES (?,?,?,?,?,?,?,?)").run(table1, restId, areaId, 'M1', 2, 4, 'available', 'token-m1');
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,current_status,qr_code_token) VALUES (?,?,?,?,?,?,?,?)").run(table2, restId, areaId, 'M2', 4, 8, 'available', 'token-m2');

  // Reserva de M1 às 20:00 com duração de 90min
  db.prepare(`INSERT INTO reservations (id,restaurant_id,customer_name,customer_phone,reservation_date,reservation_time,expected_duration_min,status) VALUES (?,?,?,?,?,?,?,?)`).run(resId, restId, 'Maria Silva', '+59599111', '2026-11-15', '20:00', 90, 'confirmed');
  db.prepare('INSERT INTO reservation_tables (reservation_id,table_id) VALUES (?,?)').run(resId, table1);

  // Consulta horário das 20:30 (sobrepõe com M1)
  const [reqH, reqM] = '20:30'.split(':').map(Number);
  const reqStart = (reqH * 60) + reqM;
  const reqEnd = reqStart + 90;

  const overlapping = db.prepare(`
    SELECT rt.table_id
    FROM reservations r
    JOIN reservation_tables rt ON rt.reservation_id=r.id
    WHERE r.restaurant_id=? AND r.reservation_date='2026-11-15' AND r.status IN ('confirmed','on_the_way','checked_in')
  `).all(restId).filter(row => {
    const [h, m] = '20:00'.split(':').map(Number);
    const rStart = (h * 60) + m;
    const rEnd = rStart + 90;
    return reqStart < rEnd && reqEnd > rStart;
  }).map(r => r.table_id);

  assert.ok(overlapping.includes(table1), 'M1 deve estar indisponível devido à colisão');
  assert.ok(!overlapping.includes(table2), 'M2 deve estar livre');

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('regra de troca de mesa: somente permite troca para mesa livre (verde)', () => {
  const restId = '00000000-0000-4000-8000-000000000201';
  const areaId = '00000000-0000-4000-8000-000000000202';
  const tableSource = '00000000-0000-4000-8000-000000000203';
  const tableOccupied = '00000000-0000-4000-8000-000000000204';
  const tableAvailable = '00000000-0000-4000-8000-000000000205';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-troca', 'Teste Troca', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');

  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,current_status,qr_code_token) VALUES (?,?,?,?,?,?,?)").run(tableSource, restId, areaId, 'Mesa 01', 4, 'occupied', 'token-m01');
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,current_status,qr_code_token) VALUES (?,?,?,?,?,?,?)").run(tableOccupied, restId, areaId, 'Mesa 02', 4, 'occupied', 'token-m02');
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,current_status,qr_code_token) VALUES (?,?,?,?,?,?,?)").run(tableAvailable, restId, areaId, 'Mesa 03', 4, 'available', 'token-m03');

  // Validação: tentar trocar para mesa ocupada deve ser rejeitado
  const target1 = db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(tableOccupied);
  assert.equal(target1.current_status, 'occupied');
  const canSwitchToOccupied = target1.current_status === 'available';
  assert.equal(canSwitchToOccupied, false, 'Não pode trocar para mesa ocupada (vermelho)');

  // Validação: trocar para mesa livre é permitido
  const target2 = db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(tableAvailable);
  assert.equal(target2.current_status, 'available');
  const canSwitchToAvailable = target2.current_status === 'available';
  assert.equal(canSwitchToAvailable, true, 'Pode trocar para mesa livre (verde)');

  // Executa troca
  db.prepare("UPDATE restaurant_tables SET current_status='available' WHERE id=?").run(tableSource);
  db.prepare("UPDATE restaurant_tables SET current_status='occupied' WHERE id=?").run(tableAvailable);

  assert.equal(db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(tableSource).current_status, 'available');
  assert.equal(db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(tableAvailable).current_status, 'occupied');

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('autoatendimento na mesa permite solicitar conta e chamar garçom', () => {
  const restId = '00000000-0000-4000-8000-000000000301';
  const areaId = '00000000-0000-4000-8000-000000000302';
  const tableId = '00000000-0000-4000-8000-000000000303';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-tablet', 'Teste Tablet', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão', 'indoor');
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_max,current_status,qr_code_token) VALUES (?,?,?,?,?,?,?)").run(tableId, restId, areaId, 'Mesa Tablet', 4, 'occupied', 'token-tablet');

  // Pedir a conta
  db.prepare("UPDATE restaurant_tables SET current_status='bill_requested' WHERE id=?").run(tableId);
  const status = db.prepare('SELECT current_status FROM restaurant_tables WHERE id=?').get(tableId).current_status;
  assert.equal(status, 'bill_requested');

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('catálogo de drinks e sistema de inclusões (allows_inclusions, product_inclusions, order items com options_summary)', () => {
  const restId = '00000000-0000-4000-8000-000000000401';
  const catId = '00000000-0000-4000-8000-000000000402';
  const prodId = '00000000-0000-4000-8000-000000000403';
  const incGeloId = '00000000-0000-4000-8000-000000000404';
  const incLimaoId = '00000000-0000-4000-8000-000000000405';
  const orderId = '00000000-0000-4000-8000-000000000406';
  const orderItemId = '00000000-0000-4000-8000-000000000407';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-drinks', 'Teste Drinks', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,?)").run(catId, restId, 'Refrigerantes', 1, 1);

  // Inclusões: Gelo e Limão
  db.prepare("INSERT INTO inclusion_items (id,restaurant_id,name,price_pyg,applies_to,active) VALUES (?,?,?,?,?,?)").run(incGeloId, restId, 'Gelo', 0, 'drinks', 1);
  db.prepare("INSERT INTO inclusion_items (id,restaurant_id,name,price_pyg,applies_to,active) VALUES (?,?,?,?,?,?)").run(incLimaoId, restId, 'Limão em rodelas', 0, 'drinks', 1);

  // Produto: Coca-Cola com allows_inclusions = 1, is_beverage = 1, beverage_type = 'Tradicional'
  db.prepare(`
    INSERT INTO products (id, restaurant_id, category_id, name, description, price, currency_code, preparation_time_target_min, availability_status, active, sales_count, allows_inclusions, is_beverage, beverage_type)
    VALUES (?, ?, ?, ?, ?, ?, 'PYG', 5, 'available', 1, 0, 1, 1, 'Tradicional')
  `).run(prodId, restId, catId, 'Coca-Cola Tradicional (350ml)', 'Lata 350ml', 10000);

  // Vincula produto às inclusões
  db.prepare("INSERT INTO product_inclusions (product_id, inclusion_id) VALUES (?, ?)").run(prodId, incGeloId);
  db.prepare("INSERT INTO product_inclusions (product_id, inclusion_id) VALUES (?, ?)").run(prodId, incLimaoId);

  // Verifica produto e inclusões mapeadas
  const prod = db.prepare("SELECT * FROM products WHERE id=?").get(prodId);
  assert.equal(prod.allows_inclusions, 1);
  assert.equal(prod.is_beverage, 1);
  assert.equal(prod.beverage_type, 'Tradicional');

  const inclusions = db.prepare("SELECT i.name FROM product_inclusions pi JOIN inclusion_items i ON i.id=pi.inclusion_id WHERE pi.product_id=?").all(prodId);
  assert.equal(inclusions.length, 2);
  const incNames = inclusions.map(i => i.name);
  assert.ok(incNames.includes('Gelo'));
  assert.ok(incNames.includes('Limão em rodelas'));

  // Simula pedido com inclusões selecionadas
  db.prepare("INSERT INTO table_orders (id, restaurant_id, origin, status) VALUES (?, ?, 'tablet', 'pending')").run(orderId, restId);
  db.prepare(`
    INSERT INTO table_order_items (id, order_id, product_id, quantity, unit_price, notes, options_summary)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(orderItemId, orderId, prodId, 2, 10000, 'Bem gelada', 'Gelo, Limão em rodelas');

  const savedItem = db.prepare("SELECT * FROM table_order_items WHERE id=?").get(orderItemId);
  assert.equal(savedItem.quantity, 2);
  assert.equal(savedItem.options_summary, 'Gelo, Limão em rodelas');
  assert.equal(savedItem.notes, 'Bem gelada');

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('alocação automática de mesa escolhe a melhor mesa livre por capacidade', () => {
  const restId = '00000000-0000-4000-8000-000000000401';
  const areaId = '00000000-0000-4000-8000-000000000402';
  const tableSmall = '00000000-0000-4000-8000-000000000403';
  const tableLarge = '00000000-0000-4000-8000-000000000404';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-auto-mesa', 'Teste Auto', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão Principal', 'indoor');
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,current_status,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,1)").run(tableSmall, restId, areaId, 'M01', 1, 2, 'available', 'token-m01');
  db.prepare("INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,current_status,qr_code_token,active) VALUES (?,?,?,?,?,?,?,?,1)").run(tableLarge, restId, areaId, 'M02', 3, 6, 'available', 'token-m02');

  // Consulta mesas para 4 pessoas: deve escolher a mesa que comporta (M02)
  const allTables = db.prepare('SELECT id, table_code, capacity_max FROM restaurant_tables WHERE restaurant_id=? AND active=1 ORDER BY capacity_max ASC').all(restId);
  const totalGuests = 4;
  const bestFit = allTables.find(t => t.capacity_max >= totalGuests) || allTables[0];

  assert.equal(bestFit.id, tableLarge, 'Deve alocar automaticamente a mesa M02 para 4 pessoas');
  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});

test('notificação KDS para garçom quando pedido fica pronto e baixa de entrega sincronizada', () => {
  const restId = '00000000-0000-4000-8000-000000000501';
  const areaId = '00000000-0000-4000-8000-000000000502';
  const tableId = '00000000-0000-4000-8000-000000000503';
  const orderId = '00000000-0000-4000-8000-000000000504';
  const catId = '00000000-0000-4000-8000-000000000505';
  const prodId = '00000000-0000-4000-8000-000000000506';
  const orderItemId = '00000000-0000-4000-8000-000000000507';

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
  db.prepare("INSERT INTO restaurants (id,slug,name,status,timezone,currency_code) VALUES (?,?,?,?,?,?)").run(restId, 'teste-kds-garcom', 'Teste KDS Garçom', 'published', 'America/Asuncion', 'PYG');
  db.prepare("INSERT INTO dining_areas (id,restaurant_id,name,kind) VALUES (?,?,?,?)").run(areaId, restId, 'Salão Nobre', 'indoor');
  db.prepare(`
    INSERT INTO restaurant_tables (id,restaurant_id,area_id,table_code,capacity_min,capacity_max,current_status,assigned_waiter_name,active)
    VALUES (?,?,?,?,?,?,?,?,1)
  `).run(tableId, restId, areaId, 'Mesa 12', 2, 4, 'occupied', 'Carlos');

  db.prepare("INSERT INTO product_categories (id,restaurant_id,name,sort_order,active) VALUES (?,?,?,?,?)").run(catId, restId, 'Carnes', 1, 1);
  db.prepare("INSERT INTO products (id,restaurant_id,category_id,name,price,active) VALUES (?,?,?,?,?,?)").run(prodId, restId, catId, 'Picanha Especial', 85000, 1);

  // Pedido em preparo na cozinha
  db.prepare("INSERT INTO table_orders (id,restaurant_id,table_id,origin,status) VALUES (?,?,?,?,?)").run(orderId, restId, tableId, 'tablet', 'preparing');
  db.prepare(`
    INSERT INTO table_order_items (id,order_id,product_id,quantity,unit_price)
    VALUES (?, ?, ?, ?, ?)
  `).run(orderItemId, orderId, prodId, 1, 85000);

  // Enquanto estiver 'preparing', não gera alerta de prato pronto
  const readyBefore = db.prepare("SELECT * FROM table_orders WHERE restaurant_id=? AND status='ready'").all(restId);
  assert.equal(readyBefore.length, 0);

  // Cozinha avança para 'ready' no KDS
  db.prepare("UPDATE table_orders SET status='ready', kitchen_ready_at=CURRENT_TIMESTAMP WHERE id=?").run(orderId);

  // Consulta pedidos prontos com dados do garçom e resumo dos itens
  const readyOrders = db.prepare(`
    SELECT o.id, o.table_id, o.kitchen_ready_at,
           t.table_code, t.assigned_waiter_name,
           (SELECT GROUP_CONCAT(p.name || ' (x' || oi.quantity || ')', ', ')
            FROM table_order_items oi
            JOIN products p ON p.id = oi.product_id
            WHERE oi.order_id = o.id) AS items_summary
    FROM table_orders o
    LEFT JOIN restaurant_tables t ON t.id = o.table_id
    WHERE o.restaurant_id = ? AND o.status = 'ready'
  `).all(restId);

  assert.equal(readyOrders.length, 1);
  assert.equal(readyOrders[0].table_code, 'Mesa 12');
  assert.equal(readyOrders[0].assigned_waiter_name, 'Carlos');
  assert.equal(readyOrders[0].items_summary, 'Picanha Especial (x1)');

  // Garçom clica 'Levar à Mesa' (baixa sincronizada: status -> 'delivered')
  db.prepare("UPDATE table_orders SET status='delivered', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(orderId);

  const readyAfter = db.prepare("SELECT * FROM table_orders WHERE restaurant_id=? AND status='ready'").all(restId);
  assert.equal(readyAfter.length, 0, 'Alerta deve ser removido após garçom confirmar entrega');

  const deliveredOrder = db.prepare("SELECT status FROM table_orders WHERE id=?").get(orderId);
  assert.equal(deliveredOrder.status, 'delivered');

  db.prepare('DELETE FROM restaurants WHERE id=?').run(restId);
});
