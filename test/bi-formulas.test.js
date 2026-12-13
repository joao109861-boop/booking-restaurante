import test from 'node:test';
import assert from 'node:assert/strict';
import {
  safeDivide,
  calcRevenuePerOpenHour,
  calcTicketPerCustomer,
  calcTicketPerOrder,
  calcGrossMargin,
  calcGrossMarginPct,
  calcContributionMargin,
  calcContributionMarginPct,
  calcOperatingProfit,
  calcBreakEvenPoint,
  calcGoalProgress,
  calcProjectedRevenue,
  calcRevPASH,
  calcOccupancyRate,
  calcCTR,
  calcJourneyConversion,
  calcNoShowRate,
  calcCommission,
  classifyMenuEngineering,
  calcProductAffinity
} from '../lib/analytics/formulas.js';
import { computeNextWaiterCode } from '../lib/analytics/modules/waiters.js';

test('safeDivide trata divisão por zero e valores não finitos', () => {
  assert.equal(safeDivide(100, 0), null);
  assert.equal(safeDivide(100, -5), null);
  assert.equal(safeDivide(100, NaN), null);
  assert.equal(safeDivide(100, 4), 25);
});

test('Fórmulas financeiras: faturamento/hora, tickets, margens, lucro e ponto de equilíbrio', () => {
  assert.equal(calcRevenuePerOpenHour(1000000, 8).value, 125000);
  assert.equal(calcRevenuePerOpenHour(1000000, 0).available, false);

  assert.equal(calcTicketPerCustomer(500000, 5).value, 100000);
  assert.equal(calcTicketPerOrder(500000, 4).value, 125000);

  const gm = calcGrossMargin(1000000, 350000);
  assert.equal(gm.available, true);
  assert.equal(gm.value, 650000);
  assert.equal(calcGrossMarginPct(gm.value, 1000000).value, 65);
  assert.equal(calcGrossMargin(1000000, null).available, false);

  const cm = calcContributionMargin(1000000, 350000, 50000);
  assert.equal(cm.value, 600000);
  const cmPct = calcContributionMarginPct(cm.value, 1000000);
  assert.equal(cmPct.value, 60);

  const op = calcOperatingProfit(1000000, 350000, 50000, 300000);
  assert.equal(op.value, 300000);

  const be = calcBreakEvenPoint(300000, 60);
  assert.equal(be.value, 500000);
  assert.equal(calcBreakEvenPoint(300000, 0).available, false);
});

test('Metas e projeções tratam meta zero e marcam projeção como estimada', () => {
  const zeroGoal = calcGoalProgress(200000, 0);
  assert.equal(zeroGoal.available, false);
  assert.equal(zeroGoal.status, 'no_goal');

  const activeGoal = calcGoalProgress(280000, 400000);
  assert.equal(activeGoal.pct, 70);
  assert.equal(activeGoal.remaining, 120000);

  const proj = calcProjectedRevenue(500000, 0.5, 900000);
  assert.equal(proj.available, true);
  assert.equal(proj.is_estimated, true);
  assert.equal(proj.value, 950000);
});

test('RevPASH e taxa de ocupação seguem definição oficial', () => {
  // Exemplo da especificação: 80 assentos * 10h = 800 assentos-hora, faturamento 12.500.000 => RevPASH 15.625
  const revpash = calcRevPASH(12500000, 80 * 10);
  assert.equal(revpash.value, 15625);
  assert.equal(calcRevPASH(12500000, 0).available, false);

  assert.equal(calcOccupancyRate(120, 240).value, 50);
  assert.equal(calcOccupancyRate(120, 0).available, false);
});

test('Reservas e Digital: CTR, conversão por jornada e no-show', () => {
  assert.equal(calcCTR(5000, 20000).value, 25);
  assert.equal(calcJourneyConversion(86, 780).value, 11.03);
  assert.equal(calcNoShowRate(3, 20).value, 15);
  assert.equal(calcNoShowRate(0, 0).available, false);
});

test('Comissões respeitam modalidades, limites e teto máximo', () => {
  const rulePct = { active: 1, rule_type: 'pct_eligible', rate_percent: 2, min_threshold: 1000000 };
  assert.equal(calcCommission(3800000, 20, rulePct), 76000);
  assert.equal(calcCommission(500000, 5, rulePct), 0);

  const ruleCapped = { active: 1, rule_type: 'per_unit', fixed_amount: 5000, max_cap: 40000 };
  assert.equal(calcCommission(0, 10, ruleCapped), 40000);
});

test('Engenharia de Cardápio classifica 4 quadrantes e isola produtos sem custo ou histórico insuficiente', () => {
  const res = classifyMenuEngineering([
    { product_id: '1', category_id: 'cat1', units_sold: 40, unit_margin: 30000, revenue: 2000000 },
    { product_id: '2', category_id: 'cat1', units_sold: 35, unit_margin: 8000, revenue: 900000 },
    { product_id: '3', category_id: 'cat1', units_sold: 10, unit_margin: 35000, revenue: 600000 },
    { product_id: '4', category_id: 'cat1', units_sold: 8, unit_margin: 5000, revenue: 120000 },
    { product_id: '5', category_id: 'cat1', units_sold: 1, unit_margin: 20000, revenue: 40000 },
    { product_id: '6', category_id: 'cat1', units_sold: 20, unit_margin: null, revenue: 500000 }
  ], { minSalesCount: 5, minAgeDays: 0 });

  const byId = new Map(res.items.map(i => [i.product_id, i.menu_class]));
  assert.equal(byId.get('1'), 'star');
  assert.equal(byId.get('2'), 'plowhorse');
  assert.equal(byId.get('3'), 'puzzle');
  assert.equal(byId.get('4'), 'dog');
  assert.equal(byId.get('5'), 'insufficient_data');
  assert.equal(byId.get('6'), 'no_cost_data');
});

test('Associação de produtos calcula co-ocorrência e probabilidade condicional', () => {
  const pairs = calcProductAffinity([
    { items: [{ product_id: 'p1', product_name: 'Pizza', revenue: 60000, margin: 30000 }, { product_id: 'p2', product_name: 'Refri', revenue: 15000, margin: 8000 }] },
    { items: [{ product_id: 'p1', product_name: 'Pizza', revenue: 60000, margin: 30000 }, { product_id: 'p2', product_name: 'Refri', revenue: 15000, margin: 8000 }] },
    { items: [{ product_id: 'p1', product_name: 'Pizza', revenue: 60000, margin: 30000 }] }
  ], 2);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].co_occurrences, 2);
  assert.equal(pairs[0].prob_a_given_b_pct, 100);
});

test('computeNextWaiterCode sugere próximo código livre no padrão G01..G99', () => {
  assert.equal(computeNextWaiterCode([]), 'G01');
  assert.equal(computeNextWaiterCode(['CA01', 'AN01']), 'G01');
  assert.equal(computeNextWaiterCode(['G01', 'G02']), 'G03');
  assert.equal(computeNextWaiterCode(['G01', 'G03']), 'G02');
  assert.equal(computeNextWaiterCode(['g1', 'G02']), 'G03');
  assert.equal(computeNextWaiterCode(['G01', 'G02', 'G03', 'G04', 'G05', 'G06', 'G07', 'G08', 'G09']), 'G10');
});
