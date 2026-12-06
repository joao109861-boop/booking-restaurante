/**
 * Camada centralizada e pura de fórmulas do Booking Business Intelligence.
 * Todas as divisões por zero, valores negativos e dados indisponíveis são tratados de forma explícita.
 */

export function round2(val) {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  return Math.round(val * 100) / 100;
}

export function round4(val) {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  return Math.round(val * 10000) / 10000;
}

export function safeDivide(numerator, denominator) {
  const num = Number(numerator);
  const den = Number(denominator);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) {
    return null;
  }
  return num / den;
}

export function unavailable(reason = 'Dados insuficientes para cálculo') {
  return { value: null, available: false, is_estimated: false, reason };
}

export function metricResult(value, { isEstimated = false, reason = null } = {}) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return unavailable(reason || 'Indisponível');
  }
  return {
    value: round2(Number(value)),
    available: true,
    is_estimated: Boolean(isEstimated),
    reason
  };
}

export function calcRevenuePerOpenHour(validRevenue, openHours) {
  const res = safeDivide(validRevenue, openHours);
  return res === null
    ? unavailable('Sem horas efetivas de funcionamento no período')
    : metricResult(res);
}

export function calcTicketPerCustomer(validRevenue, customersCount) {
  const res = safeDivide(validRevenue, customersCount);
  return res === null
    ? unavailable('Sem clientes atendidos no período')
    : metricResult(res);
}

export function calcTicketPerOrder(validRevenue, validOrdersCount) {
  const res = safeDivide(validRevenue, validOrdersCount);
  return res === null
    ? unavailable('Sem pedidos válidos no período')
    : metricResult(res);
}

export function calcTicketPerSession(validRevenue, sessionsCount) {
  const res = safeDivide(validRevenue, sessionsCount);
  return res === null
    ? unavailable('Sem sessões de atendimento no período')
    : metricResult(res);
}

export function calcGrossMargin(netRevenue, cmv) {
  if (netRevenue === null || netRevenue === undefined || cmv === null || cmv === undefined) {
    return unavailable('CMV indisponível para calcular margem bruta');
  }
  const net = Number(netRevenue);
  const cost = Number(cmv);
  if (!Number.isFinite(net) || !Number.isFinite(cost)) {
    return unavailable('Valores inválidos para margem bruta');
  }
  return metricResult(net - cost);
}

export function calcGrossMarginPct(grossMarginValue, netRevenue) {
  if (grossMarginValue === null || grossMarginValue === undefined) {
    return unavailable('Margem bruta indisponível');
  }
  const ratio = safeDivide(grossMarginValue, netRevenue);
  return ratio === null
    ? unavailable('Receita líquida zerada para percentual de margem')
    : metricResult(ratio * 100);
}

export function calcContributionMargin(netRevenue, variableCosts, variableExpenses = 0) {
  if (netRevenue === null || netRevenue === undefined || variableCosts === null || variableCosts === undefined) {
    return unavailable('Custos variáveis (CMV) indisponíveis para margem de contribuição');
  }
  const net = Number(netRevenue);
  const vc = Number(variableCosts);
  const ve = Number(variableExpenses || 0);
  if (!Number.isFinite(net) || !Number.isFinite(vc) || !Number.isFinite(ve)) {
    return unavailable('Dados inválidos para margem de contribuição');
  }
  return metricResult(net - vc - ve);
}

export function calcContributionMarginPct(contributionMarginValue, netRevenue) {
  if (contributionMarginValue === null || contributionMarginValue === undefined) {
    return unavailable('Margem de contribuição indisponível');
  }
  const ratio = safeDivide(contributionMarginValue, netRevenue);
  return ratio === null
    ? unavailable('Receita líquida zerada')
    : metricResult(ratio * 100);
}

export function calcOperatingProfit(netRevenue, cmv, variableExpenses, fixedCosts) {
  if (
    netRevenue === null || netRevenue === undefined ||
    cmv === null || cmv === undefined ||
    fixedCosts === null || fixedCosts === undefined
  ) {
    return unavailable('Custos operacionais completos indisponíveis');
  }
  const profit = Number(netRevenue) - Number(cmv) - Number(variableExpenses || 0) - Number(fixedCosts);
  return metricResult(profit);
}

export function calcBreakEvenPoint(fixedCosts, contributionMarginPct) {
  if (fixedCosts === null || fixedCosts === undefined || contributionMarginPct === null || contributionMarginPct === undefined) {
    return unavailable('Custos fixos ou margem de contribuição indisponíveis');
  }
  const fixed = Number(fixedCosts);
  const pctDecimal = Number(contributionMarginPct) / 100;
  if (!Number.isFinite(fixed) || fixed < 0 || !Number.isFinite(pctDecimal) || pctDecimal <= 0) {
    return unavailable('Margem de contribuição positiva necessária para ponto de equilíbrio');
  }
  return metricResult(fixed / pctDecimal);
}

export function calcGoalProgress(actualValue, goalAmount) {
  const actual = Number(actualValue || 0);
  const goal = Number(goalAmount || 0);
  if (!Number.isFinite(goal) || goal <= 0) {
    return {
      goal: goal === 0 ? 0 : null,
      actual: round2(actual),
      pct: null,
      remaining: 0,
      available: false,
      status: 'no_goal',
      reason: 'Meta não definida ou igual a zero'
    };
  }
  const pct = round2((actual / goal) * 100);
  const remaining = round2(Math.max(0, goal - actual));
  return {
    goal: round2(goal),
    actual: round2(actual),
    pct,
    remaining,
    available: true,
    status: pct >= 100 ? 'achieved' : (pct >= 50 ? 'in_progress' : 'behind'),
    reason: null
  };
}

export function calcProjectedRevenue(actualRevenue, elapsedRatio, historicalAverage = null) {
  const actual = Number(actualRevenue || 0);
  const ratio = Number(elapsedRatio);
  if (!Number.isFinite(ratio) || ratio <= 0) {
    if (historicalAverage !== null && Number.isFinite(Number(historicalAverage))) {
      return metricResult(Number(historicalAverage), {
        isEstimated: true,
        reason: 'Projeção baseada na média histórica (início de período)'
      });
    }
    return unavailable('Período ainda sem base para projeção');
  }
  const clampedRatio = Math.min(1, Math.max(0.05, ratio));
  const runRateProjection = actual / clampedRatio;
  if (historicalAverage !== null && Number.isFinite(Number(historicalAverage)) && Number(historicalAverage) > 0) {
    // Combina run-rate atual ponderado pelo avanço do período com histórico do período equivalente
    const blended = runRateProjection * clampedRatio + Number(historicalAverage) * (1 - clampedRatio);
    return metricResult(blended, {
      isEstimated: true,
      reason: 'Estimativa ponderada por histórico e ritmo atual'
    });
  }
  return metricResult(runRateProjection, {
    isEstimated: true,
    reason: 'Estimativa linear pelo ritmo atual do período'
  });
}

export function calcRevPASH(revenue, availableSeatHours) {
  const res = safeDivide(revenue, availableSeatHours);
  return res === null
    ? unavailable('Assentos-hora disponíveis iguais a zero')
    : metricResult(res);
}

export function calcOccupancyRate(occupiedMinutes, eligibleOperationalMinutes) {
  const ratio = safeDivide(occupiedMinutes, eligibleOperationalMinutes);
  return ratio === null
    ? unavailable('Tempo operacional elegível igual a zero')
    : metricResult(Math.min(100, ratio * 100));
}

export function calcCTR(eligibleClicks, eligibleImpressions) {
  const ratio = safeDivide(eligibleClicks, eligibleImpressions);
  return ratio === null
    ? unavailable('Sem exibições elegíveis no período')
    : metricResult(ratio * 100);
}

export function calcJourneyConversion(convertedJourneys, eligibleJourneys) {
  const ratio = safeDivide(convertedJourneys, eligibleJourneys);
  return ratio === null
    ? unavailable('Sem jornadas elegíveis para conversão')
    : metricResult(Math.min(100, ratio * 100));
}

export function calcNoShowRate(noShowCount, eligiblePastReservations) {
  const ratio = safeDivide(noShowCount, eligiblePastReservations);
  return ratio === null
    ? unavailable('Sem reservas passadas elegíveis para apuração de no-show')
    : metricResult(Math.min(100, ratio * 100));
}

export function calcCommission(eligibleSalesAmount, unitsCount, rule, goalAchieved = false) {
  const sales = Number(eligibleSalesAmount || 0);
  const units = Number(unitsCount || 0);
  if (!rule || Number(rule.active) === 0) return 0;

  const minThresh = Number(rule.min_threshold || 0);
  if (sales < minThresh) return 0;

  let commission = 0;
  switch (rule.rule_type) {
    case 'pct_eligible':
    case 'pct_category':
      commission = sales * (Number(rule.rate_percent || 0) / 100);
      break;
    case 'per_product':
    case 'per_unit':
      commission = units * Number(rule.fixed_amount || 0);
      break;
    case 'goal_bonus':
      commission = goalAchieved ? Number(rule.fixed_amount || 0) : 0;
      break;
    case 'campaign_bonus':
    case 'team_bonus':
      commission = Number(rule.fixed_amount || 0) + sales * (Number(rule.rate_percent || 0) / 100);
      break;
    default:
      commission = 0;
  }

  if (rule.max_cap !== null && rule.max_cap !== undefined && Number(rule.max_cap) > 0) {
    commission = Math.min(commission, Number(rule.max_cap));
  }
  return round2(Math.max(0, commission));
}

/**
 * Engenharia de Cardápio (Kasavana & Smith) dentro de categorias comparáveis.
 * Itens sem histórico suficiente ou sem custo real são isolados sem classificação enganosa.
 */
export function classifyMenuEngineering(items, options = {}) {
  const minSalesCount = Number(options.minSalesCount ?? 5);
  const popularityFactor = Number(options.popularityFactor ?? 0.7);
  const nowMs = options.nowMs || Date.now();
  const minAgeDays = Number(options.minAgeDays ?? 7);

  // Agrupa por categoria para comparar produtos equivalentes
  const byCategory = new Map();
  for (const item of items) {
    const catKey = item.category_id || 'sem-categoria';
    if (!byCategory.has(catKey)) byCategory.set(catKey, []);
    byCategory.get(catKey).push(item);
  }

  const results = [];
  const categoryThresholds = {};

  for (const [catId, catItems] of byCategory.entries()) {
    const eligible = catItems.filter(it => {
      const units = Number(it.units_sold || 0);
      const createdAtMs = it.created_at ? Date.parse(it.created_at) : 0;
      const ageDays = createdAtMs ? (nowMs - createdAtMs) / 86400000 : minAgeDays;
      const hasCost = it.unit_margin !== null && it.unit_margin !== undefined && Number.isFinite(Number(it.unit_margin));
      return units >= minSalesCount && ageDays >= minAgeDays && hasCost;
    });

    const n = eligible.length;
    const totalEligibleUnits = eligible.reduce((s, it) => s + Number(it.units_sold || 0), 0);
    const totalEligibleMargin = eligible.reduce((s, it) => s + Number(it.unit_margin || 0) * Number(it.units_sold || 0), 0);

    const popularityThresholdPct = n > 0 ? (100 / n) * popularityFactor : null;
    const weightedAvgMargin = totalEligibleUnits > 0 ? totalEligibleMargin / totalEligibleUnits : null;

    categoryThresholds[catId] = {
      eligible_count: n,
      popularity_threshold_pct: round2(popularityThresholdPct),
      margin_threshold: round2(weightedAvgMargin)
    };

    for (const it of catItems) {
      const units = Number(it.units_sold || 0);
      const createdAtMs = it.created_at ? Date.parse(it.created_at) : 0;
      const ageDays = createdAtMs ? (nowMs - createdAtMs) / 86400000 : minAgeDays;
      const hasCost = it.unit_margin !== null && it.unit_margin !== undefined && Number.isFinite(Number(it.unit_margin));

      if (!hasCost) {
        results.push({
          ...it,
          menu_class: 'no_cost_data',
          menu_class_label: 'Sem custo cadastrado',
          popularity_pct: null,
          suggestions: ['Cadastrar ficha técnica ou custo unitário para apurar rentabilidade']
        });
        continue;
      }

      if (units < minSalesCount || ageDays < minAgeDays || n < 2) {
        results.push({
          ...it,
          menu_class: 'insufficient_data',
          menu_class_label: ageDays < minAgeDays ? 'Produto novo' : 'Histórico insuficiente',
          popularity_pct: totalEligibleUnits > 0 ? round2((units / totalEligibleUnits) * 100) : 0,
          suggestions: ['Aguardar volume mínimo de vendas comparáveis na categoria']
        });
        continue;
      }

      const popPct = (units / totalEligibleUnits) * 100;
      const highPop = popPct >= popularityThresholdPct;
      const highMargin = Number(it.unit_margin) >= weightedAvgMargin;

      let menuClass = 'dog';
      let label = 'Baixo Desempenho (Dog)';
      let suggestions = ['Avaliar reformulação do prato', 'Revisar custos de insumos', 'Avaliar permanência no cardápio'];

      if (highPop && highMargin) {
        menuClass = 'star';
        label = 'Estrela (Star)';
        suggestions = ['Manter padrão de qualidade', 'Priorizar disponibilidade de estoque', 'Destacar visualmente no cardápio'];
      } else if (highPop && !highMargin) {
        menuClass = 'plowhorse';
        label = 'Cavalo de Batalha (Plowhorse)';
        suggestions = ['Revisar ficha técnica e porcionamento', 'Negociar custo de ingredientes', 'Avaliar ajuste gradual de preço ou combos'];
      } else if (!highPop && highMargin) {
        menuClass = 'puzzle';
        label = 'Enigma (Puzzle)';
        suggestions = ['Melhorar fotografia e descrição', 'Reposicionar com maior destaque no cardápio', 'Incentivar oferta ativa pelos garçons'];
      }

      results.push({
        ...it,
        menu_class: menuClass,
        menu_class_label: label,
        popularity_pct: round2(popPct),
        popularity_threshold_pct: round2(popularityThresholdPct),
        margin_threshold: round2(weightedAvgMargin),
        suggestions
      });
    }
  }

  return { items: results, category_thresholds: categoryThresholds };
}

/**
 * Associação de produtos vendidos em conjunto (Market Basket Analysis).
 */
export function calcProductAffinity(baskets, minOccurrences = 2) {
  const totalBaskets = baskets.length;
  if (totalBaskets === 0) return [];

  const prodCount = new Map();
  const pairStats = new Map();

  for (const basket of baskets) {
    const uniqueItems = [];
    const seen = new Set();
    for (const item of basket.items || []) {
      if (!seen.has(item.product_id)) {
        seen.add(item.product_id);
        uniqueItems.push(item);
        prodCount.set(item.product_id, (prodCount.get(item.product_id) || 0) + 1);
      }
    }
    uniqueItems.sort((a, b) => String(a.product_id).localeCompare(String(b.product_id)));
    for (let i = 0; i < uniqueItems.length; i++) {
      for (let j = i + 1; j < uniqueItems.length; j++) {
        const a = uniqueItems[i];
        const b = uniqueItems[j];
        const key = `${a.product_id}::${b.product_id}`;
        if (!pairStats.has(key)) {
          pairStats.set(key, {
            product_a_id: a.product_id,
            product_a_name: a.product_name,
            product_b_id: b.product_id,
            product_b_name: b.product_name,
            co_occurrences: 0,
            joint_revenue: 0,
            joint_margin: 0,
            has_full_margin: true
          });
        }
        const entry = pairStats.get(key);
        entry.co_occurrences += 1;
        entry.joint_revenue += Number(a.revenue || 0) + Number(b.revenue || 0);
        if (a.margin !== null && a.margin !== undefined && b.margin !== null && b.margin !== undefined) {
          entry.joint_margin += Number(a.margin) + Number(b.margin);
        } else {
          entry.has_full_margin = false;
        }
      }
    }
  }

  const pairs = [];
  for (const st of pairStats.values()) {
    if (st.co_occurrences < minOccurrences) continue;
    const countA = prodCount.get(st.product_a_id) || 1;
    const countB = prodCount.get(st.product_b_id) || 1;
    const support = st.co_occurrences / totalBaskets;
    const probBGivenA = st.co_occurrences / countA;
    const probAGivenB = st.co_occurrences / countB;
    const probB = countB / totalBaskets;
    const lift = probB > 0 ? probBGivenA / probB : null;

    pairs.push({
      product_a_id: st.product_a_id,
      product_a_name: st.product_a_name,
      product_b_id: st.product_b_id,
      product_b_name: st.product_b_name,
      co_occurrences: st.co_occurrences,
      relative_frequency_pct: round2(support * 100),
      joint_revenue: round2(st.joint_revenue),
      joint_margin: st.has_full_margin ? round2(st.joint_margin) : null,
      prob_b_given_a_pct: round2(probBGivenA * 100),
      prob_a_given_b_pct: round2(probAGivenB * 100),
      lift: round2(lift)
    });
  }

  return pairs.sort((x, y) => y.co_occurrences - x.co_occurrences || y.joint_revenue - x.joint_revenue);
}
