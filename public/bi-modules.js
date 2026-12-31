import {
  formatPYG,
  formatPct,
  formatMetricObj,
  escapeHtml,
  renderBarChart,
  renderLineChartSvg,
  renderVerticalBarChartSvg,
  renderHeatmap,
  renderFunnel,
  renderMenuEngineeringScatter
} from './bi-charts.js';

const WEEKDAYS_PT = ['', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

export function renderOverviewSupplement(data, onNavigateTab, onDrilldown) {
  const execEl = document.getElementById('biOverviewExec');
  const alertsEl = document.getElementById('biAlertsCenter');
  if (!execEl || !alertsEl) return;

  const cur = data.currency_code || 'PYG';
  const fin = data.financial || {};
  const tbl = data.tables || {};
  const wtr = data.waiters || {};
  const res = data.reservations || {};
  const dig = data.digital || {};
  const men = data.menu || {};

  execEl.innerHTML = `
    <div class="bi-section-header">
      <div>
        <h2>Visão Executiva Consolidada — Booking BI</h2>
        <p class="help">Resumo integrado dos 6 módulos · Última atualização: ${escapeHtml(new Date(data.last_updated_at).toLocaleString('pt-BR'))}</p>
      </div>
    </div>
    <div class="bi-exec-grid">
      <article class="bi-exec-card" data-nav-tab="financial">
        <div class="bi-exec-head"><span>💰 Financeiro</span><button type="button" class="bi-link-btn" data-drill="financial_sales">Detalhar</button></div>
        <strong>${formatPYG(fin.net_revenue, cur)}</strong>
        <small>Hoje: ${formatPYG(fin.daily_revenue, cur)} · Mês: ${formatPYG(fin.monthly_revenue, cur)}</small>
        <small>Ticket/Pedido: ${formatMetricObj(fin.ticket_per_order, v => formatPYG(v, cur))} · Fat/Hora: ${formatMetricObj(fin.revenue_per_open_hour, v => formatPYG(v, cur))}</small>
        <small>Meta: ${fin.goal?.available ? `${fin.goal.pct}%` : 'Sem meta'} · Projeção: ${formatMetricObj(fin.projection, v => formatPYG(v, cur))}</small>
      </article>

      <article class="bi-exec-card" data-nav-tab="tables">
        <div class="bi-exec-head"><span>🪑 Mesas</span><button type="button" class="bi-link-btn" data-drill="table_sessions">Sessões</button></div>
        <strong>${tbl.occupied_now ?? 0} / ${tbl.total_tables ?? 0} ocupadas</strong>
        <small>Livres: ${tbl.available_now ?? 0} · Giro: ${tbl.total_turnover ?? 0} · Permanência: ${tbl.avg_stay_min !== null ? `${tbl.avg_stay_min} min` : 'Indisponível'}</small>
        <small>Consumo Aberto: ${formatPYG(tbl.open_consumption_total, cur)} · RevPASH: ${formatMetricObj(tbl.revpash, v => formatPYG(v, cur))}</small>
      </article>

      <article class="bi-exec-card" data-nav-tab="waiters">
        <div class="bi-exec-head"><span>🧑‍🍳 Garçons</span><button type="button" class="bi-link-btn" data-drill="waiter_sales">Vendas</button></div>
        <strong>${wtr.active_waiters_now ?? 0} em atividade</strong>
        <small>Média/Garçom: ${formatPYG(wtr.avg_revenue_per_waiter, cur)} · Metas batidas: ${wtr.goals_achieved_count ?? 0}</small>
        <small>Líder: ${escapeHtml(wtr.top_ranking?.[0]?.name || 'Sem registros')}</small>
      </article>

      <article class="bi-exec-card" data-nav-tab="reservations">
        <div class="bi-exec-head"><span>📅 Reservas</span><button type="button" class="bi-link-btn" data-drill="reservations">Lista</button></div>
        <strong>${res.total_reservations ?? 0} reservas (${res.checkins_count ?? 0} check-ins)</strong>
        <small>Confirmadas: ${res.confirmed_count ?? 0} · No-Show: ${res.no_show_count ?? 0} (${formatMetricObj(res.no_show_rate_pct, formatPct)})</small>
        <small>Conv. Atendimento: ${formatMetricObj(res.checkin_conversion_pct, formatPct)} · Perdas: ${res.unserved_demand ?? 0}</small>
      </article>

      <article class="bi-exec-card" data-nav-tab="digital">
        <div class="bi-exec-head"><span>🌐 Digital Analytics</span><button type="button" class="bi-link-btn" data-drill="digital_events">Eventos</button></div>
        <strong>${dig.page_visits ?? 0} visitas (${dig.unique_visitors ?? 0} únicos)</strong>
        <small>Views Cardápio: ${dig.menu_views ?? 0} · CTR: ${formatMetricObj(dig.ctr_pct, formatPct)}</small>
        <small>Conv. Visita→Reserva: ${formatMetricObj(dig.visit_to_reservation_pct, formatPct)}</small>
      </article>

      <article class="bi-exec-card" data-nav-tab="menu">
        <div class="bi-exec-head"><span>🍽️ Cardápio</span><button type="button" class="bi-link-btn" data-drill="menu_products">Itens</button></div>
        <strong>Top: ${escapeHtml(men.top_revenue?.name || 'Sem vendas')}</strong>
        <small>+ Visto: ${escapeHtml(men.top_viewed?.name || '—')} · + Vendido: ${escapeHtml(men.top_sold?.name || '—')}</small>
        <small>Maior Margem: ${escapeHtml(men.top_margin?.name || 'Indisponível')}</small>
      </article>
    </div>
  `;

  execEl.querySelectorAll('[data-drill]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      onDrilldown(btn.dataset.drill);
    });
  });

  const alerts = data.alerts || [];
  if (alerts.length === 0) {
    alertsEl.innerHTML = `
      <div class="bi-panel">
        <div class="bi-panel-head"><h3>🔔 Central de Alertas Inteligentes</h3><span class="bi-badge ok">✓ Sem alertas críticos ativos</span></div>
        <p class="help">Todos os indicadores monitorados com base real estão dentro dos limites configurados.</p>
      </div>`;
  } else {
    alertsEl.innerHTML = `
      <div class="bi-panel">
        <div class="bi-panel-head"><h3>🔔 Central de Alertas (${alerts.length})</h3></div>
        <div class="bi-alerts-list">
          ${alerts.map(a => `
            <div class="bi-alert-item severity-${escapeHtml(a.severity)}">
              <div>
                <strong>${a.severity === 'critical' ? '⛔' : (a.severity === 'warning' ? '⚠️' : 'ℹ️')} ${escapeHtml(a.title)}</strong>
                <p>${escapeHtml(a.reason)} · <em>${escapeHtml(a.suggestion)}</em></p>
                <small>Código: ${escapeHtml(a.metric_code)} · ${new Date(a.triggered_at).toLocaleTimeString('pt-BR')}</small>
              </div>
              <button type="button" class="button ghost small" data-goto-tab="${escapeHtml(a.module_key)}">Analisar ↗</button>
            </div>
          `).join('')}
        </div>
      </div>`;
    alertsEl.querySelectorAll('[data-goto-tab]').forEach(btn => {
      btn.addEventListener('click', () => onNavigateTab(btn.dataset.gotoTab));
    });
  }
}

export function renderFinancialTab(container, data, { onDrilldown, onSaveGoal, onSaveCost, onOperatingSession }) {
  const k = data.kpis;
  const cur = data.currency_code || 'PYG';
  const fi = data.financial_integrity || {};
  const cmp = data.comparison;

  container.innerHTML = `
    <div class="bi-kpi-grid">
      <article class="bi-kpi"><span>Faturamento Bruto</span><strong>${formatPYG(k.gross_revenue, cur)}</strong><small>Descontos: ${formatPYG(k.discounts_total, cur)} · Cancelamentos: ${formatPYG(k.cancellations_total, cur)}</small></article>
      <article class="bi-kpi"><span>Faturamento Líquido</span><strong>${formatPYG(k.net_revenue, cur)}</strong><small>${cmp ? `vs ${cmp.mode}: ${cmp.delta_pct !== null ? `${cmp.delta_pct > 0 ? '+' : ''}${cmp.delta_pct}%` : 'Indisponível'}` : 'Sem comparação'} <button type="button" class="bi-link-btn" data-drill="financial_sales">Ver vendas</button></small></article>
      <article class="bi-kpi"><span>Faturamento / Hora Aberta</span><strong>${formatMetricObj(k.revenue_per_open_hour, v => formatPYG(v, cur))}</strong><small>${k.open_hours}h (${escapeHtml(k.open_hours_source)})</small></article>
      <article class="bi-kpi"><span>Ticket Médio (Pedido / Cliente)</span><strong>${formatMetricObj(k.ticket_per_order, v => formatPYG(v, cur))}</strong><small>Por cliente: ${formatMetricObj(k.ticket_per_customer, v => formatPYG(v, cur))} · Por sessão: ${formatMetricObj(k.ticket_per_session, v => formatPYG(v, cur))}</small></article>
      <article class="bi-kpi"><span>CMV & Margem Bruta</span><strong>${formatMetricObj(k.gross_margin, v => formatPYG(v, cur))}</strong><small>CMV: ${formatMetricObj(k.cmv, v => formatPYG(v, cur))} · Margem %: ${formatMetricObj(k.gross_margin_pct, formatPct)}</small></article>
      <article class="bi-kpi"><span>Margem de Contribuição</span><strong>${formatMetricObj(k.contribution_margin, v => formatPYG(v, cur))}</strong><small>Lucro Op.: ${formatMetricObj(k.operating_profit, v => formatPYG(v, cur))} · Ponto Equilíbrio: ${formatMetricObj(k.break_even_point, v => formatPYG(v, cur))}</small></article>
      <article class="bi-kpi"><span>Meta & Projeção</span><strong>${k.goal?.available ? `${k.goal.pct}% da meta` : 'Sem meta'}</strong><small>Faltante: ${k.goal?.available ? formatPYG(k.goal.remaining, cur) : '—'} · Projeção: ${formatMetricObj(k.projection, v => formatPYG(v, cur))}</small></article>
      <article class="bi-kpi"><span>Integridade Financeira</span><strong>Recebido: ${formatPYG(fi.received_amount, cur)}</strong><small>Mesas abertas: ${formatPYG(fi.open_tables_consumption, cur)} · A receber: ${formatPYG(fi.receivable_amount, cur)} · Taxas: ${formatPYG(k.payment_fees_total, cur)}</small></article>
    </div>

    <div class="bi-two-cols">
      <div class="bi-panel"><h3>Evolução Diária de Faturamento</h3><div id="finDailyChart"></div></div>
      <div class="bi-panel"><h3>Faturamento por Hora do Dia</h3><div id="finHourlyChart"></div></div>
    </div>

    <div class="bi-two-cols">
      <div class="bi-panel"><h3>Faturamento por Categoria</h3><div id="finCategoryChart"></div></div>
      <div class="bi-panel"><h3>Canais, Formas de Pagamento e Turnos</h3><div id="finChannelsBox"></div></div>
    </div>

    <div class="bi-panel">
      <h3>Mapa de Calor Financeiro Semanal (Dia × Hora)</h3>
      <div id="finHeatmap"></div>
    </div>

    <div class="bi-two-cols">
      <form id="biFormGoal" class="bi-panel bi-form-panel">
        <h3>Cadastrar Meta Financeira</h3>
        <div class="bi-form-grid">
          <label>Tipo<select name="period_type"><option value="daily">Diária</option><option value="weekly">Semanal</option><option value="monthly" selected>Mensal</option><option value="annual">Anual</option></select></label>
          <label>Início<input type="date" name="period_start" required value="${escapeHtml(data.period.start_date)}"></label>
          <label>Fim<input type="date" name="period_end" required value="${escapeHtml(data.period.end_date)}"></label>
          <label>Valor Meta (${escapeHtml(cur)})<input type="number" name="target_amount" min="0" step="1000" required></label>
        </div>
        <button type="submit" class="button secondary small">Salvar Meta</button>
      </form>

      <form id="biFormCost" class="bi-panel bi-form-panel">
        <h3>Lançar Custo Fixo / Variável / Taxa</h3>
        <div class="bi-form-grid">
          <label>Tipo<select name="cost_type"><option value="fixed">Custo Fixo</option><option value="variable_expense">Despesa Variável</option><option value="payment_fee_rule">Taxa de Pagamento</option></select></label>
          <label>Descrição<input type="text" name="name" placeholder="Ex: Aluguel / Taxa Cartão" required></label>
          <label>Valor Fixo (${escapeHtml(cur)})<input type="number" name="fixed_amount" min="0" step="100" value="0"></label>
          <label>Taxa (%)<input type="number" name="rate_percent" min="0" max="100" step="0.1" value="0"></label>
          <label>Recorrência<select name="recurrence"><option value="monthly">Mensal</option><option value="daily">Diária</option><option value="weekly">Semanal</option><option value="once">Única</option></select></label>
          <label>Meio Pgto (se taxa)<input type="text" name="payment_method" placeholder="card / pix / cash"></label>
        </div>
        <button type="submit" class="button secondary small">Salvar Custo / Taxa</button>
      </form>
    </div>

    <form id="biFormOpSession" class="bi-panel bi-form-panel">
      <h3>Registrar Turno / Abertura Efetiva</h3>
      <div class="bi-form-grid">
        <label>Data Operacional<input type="date" name="operational_date" value="${escapeHtml(data.period.end_date)}" required></label>
        <label>Turno<input type="text" name="shift_name" value="Jantar" required></label>
        <label>Abertura Efetiva<input type="datetime-local" name="actual_open_at" required></label>
        <label>Fechamento Efetivo<input type="datetime-local" name="actual_close_at"></label>
        <label>Pausa (min)<input type="number" name="pause_minutes" min="0" value="0"></label>
      </div>
      <button type="submit" class="button secondary small">Registrar Funcionamento</button>
    </form>
  `;

  renderLineChartSvg(container.querySelector('#finDailyChart'), data.charts.daily_series, { xKey: 'date', yKey: 'revenue', formatValue: v => formatPYG(v, cur) });
  renderBarChart(container.querySelector('#finHourlyChart'), data.charts.hourly_revenue.filter(h => h.revenue > 0), { valueKey: 'revenue', labelKey: 'hour', formatValue: v => formatPYG(v, cur) });
  renderBarChart(container.querySelector('#finCategoryChart'), data.breakdowns.by_category, { valueKey: 'revenue', labelKey: 'name', formatValue: v => formatPYG(v, cur), color: '#b45309' });
  renderHeatmap(container.querySelector('#finHeatmap'), data.charts.weekly_heatmap, { valueKey: 'revenue', formatValue: v => formatPYG(v, cur) });

  const chBox = container.querySelector('#finChannelsBox');
  chBox.innerHTML = `
    <p><strong>Por Canal:</strong> ${(data.breakdowns.by_channel || []).map(c => `${escapeHtml(c.channel)}: ${formatPYG(c.revenue, cur)}`).join(' · ') || 'Sem vendas'}</p>
    <p><strong>Por Forma de Pagamento:</strong> ${(data.breakdowns.by_payment_method || []).map(p => `${escapeHtml(p.method)}: ${formatPYG(p.amount, cur)}`).join(' · ') || 'Sem recebimentos'}</p>
    <p><strong>Por Turno:</strong> ${(data.breakdowns.by_shift || []).map(s => `${escapeHtml(s.shift_name)} (${s.open_hours}h): ${formatPYG(s.revenue, cur)}`).join(' · ') || 'Usando horário padrão'}</p>
  `;

  container.querySelectorAll('[data-drill]').forEach(b => b.addEventListener('click', () => onDrilldown(b.dataset.drill)));
  container.querySelector('#biFormGoal')?.addEventListener('submit', e => { e.preventDefault(); onSaveGoal(Object.fromEntries(new FormData(e.target))); });
  container.querySelector('#biFormCost')?.addEventListener('submit', e => { e.preventDefault(); onSaveCost(Object.fromEntries(new FormData(e.target))); });
  container.querySelector('#biFormOpSession')?.addEventListener('submit', e => { e.preventDefault(); onOperatingSession(Object.fromEntries(new FormData(e.target))); });
}

export function renderTablesTab(container, data, { currentLayer = 'financial', sortBy = 'code', onLayerChange, onSortChange, onDrilldown, onTableAction, onSaveTableGoal }) {
  const k = data.kpis;
  const cur = data.currency_code || 'PYG';
  const sortedTables = [...(data.tables || [])].sort((a, b) => {
    const byCode = String(a.table_code).localeCompare(String(b.table_code), 'pt-BR', { numeric: true });
    if (sortBy === 'reservations_desc') {
      return ((b.metrics?.reservations_count ?? 0) - (a.metrics?.reservations_count ?? 0)) || byCode;
    }
    if (sortBy === 'reservations_asc') {
      return ((a.metrics?.reservations_count ?? 0) - (b.metrics?.reservations_count ?? 0)) || byCode;
    }
    if (sortBy === 'revenue_desc') {
      return ((b.metrics?.revenue ?? 0) - (a.metrics?.revenue ?? 0)) || byCode;
    }
    if (sortBy === 'turnover_desc') {
      return ((b.metrics?.turnover_count ?? 0) - (a.metrics?.turnover_count ?? 0)) || byCode;
    }
    return byCode;
  });
  const mostRes = k.most_reserved_table;
  const leastRes = k.least_reserved_table;
  const resRanking = data.reservations_ranking || [];

  const statusBadge = (tbl) => {
    if (currentLayer === 'financial') {
      const c = tbl.financial_map.color;
      const icon = c === 'green' ? '🟢' : (c === 'yellow' ? '🟡' : (c === 'red' ? '🔴' : (c === 'grace' ? '⏳' : '⚪')));
      return `<span class="bi-map-badge map-${escapeHtml(c)}">${icon} ${escapeHtml(tbl.financial_map.label)}</span>`;
    }
    if (currentLayer === 'time') {
      const min = tbl.live_session?.occupied_minutes ?? 0;
      const icon = min > 90 ? '⏰' : (min > 0 ? '🕒' : '⚪');
      return `<span class="bi-map-badge">${icon} ${tbl.live_session ? `${min} min ocupada` : 'Desocupada'}</span>`;
    }
    return `<span class="bi-map-badge">${tbl.operational_status === 'cleaning' ? '🧹 Em Preparo' : `Status: ${escapeHtml(tbl.operational_status)}`}</span>`;
  };

  container.innerHTML = `
    <div class="bi-kpi-grid">
      <article class="bi-kpi"><span>Ocupação Atual</span><strong>${k.occupied_now} / ${k.total_tables}</strong><small>${k.cleaning_now ? `🧹 ${k.cleaning_now} em preparo · ` : ''}Taxa no período: ${formatMetricObj(k.occupancy_rate_pct, formatPct)}</small></article>
      <article class="bi-kpi"><span>RevPASH Geral</span><strong>${formatMetricObj(k.revpash, v => formatPYG(v, cur))}</strong><small>Receita por assento-hora disponível</small></article>
      <article class="bi-kpi"><span>Giro & Permanência</span><strong>${k.total_turnover} sessões</strong><small>Média/mesa: ${k.avg_turnover_per_table} · Permanência: ${k.avg_stay_min ?? 'Indisponível'} min</small></article>
      <article class="bi-kpi"><span>Tempos Operacionais</span><strong>1º Pedido: ${k.avg_time_to_first_order_min ?? '—'} min</strong><small>Fechamento: ${k.avg_bill_closing_min ?? '—'} min · Preparo mesa: ${k.avg_prep_time_min ?? k.avg_cleaning_min ?? '—'} min</small></article>
      <article class="bi-kpi"><span>Reservas por Mesa</span><strong>${mostRes ? `${escapeHtml(mostRes.table_code)} (${mostRes.count})` : 'Sem reservas'}</strong><small>${leastRes ? `Menos reservada: ${escapeHtml(leastRes.table_code)} (${leastRes.count}) · ` : ''}Total: ${k.total_table_reservations ?? 0} reservas</small></article>
    </div>

    <div class="bi-panel">
      <div class="bi-panel-head">
        <h3>Mapa Inteligente de Mesas</h3>
        <div class="bi-panel-controls">
          <label class="bi-sort-inline">Ordenar:
            <select id="tableSortSelect">
              <option value="code" ${sortBy === 'code' ? 'selected' : ''}>Código da mesa</option>
              <option value="reservations_desc" ${sortBy === 'reservations_desc' ? 'selected' : ''}>Mais reservada → Menos reservada</option>
              <option value="reservations_asc" ${sortBy === 'reservations_asc' ? 'selected' : ''}>Menos reservada → Mais reservada</option>
              <option value="revenue_desc" ${sortBy === 'revenue_desc' ? 'selected' : ''}>Maior faturamento</option>
              <option value="turnover_desc" ${sortBy === 'turnover_desc' ? 'selected' : ''}>Maior giro (sessões)</option>
            </select>
          </label>
          <div class="period-pills">
            <button type="button" class="period-btn ${currentLayer === 'operational' ? 'active' : ''}" data-layer="operational">Mapa Operacional</button>
            <button type="button" class="period-btn ${currentLayer === 'financial' ? 'active' : ''}" data-layer="financial">Mapa Financeiro</button>
            <button type="button" class="period-btn ${currentLayer === 'time' ? 'active' : ''}" data-layer="time">Mapa de Tempo</button>
          </div>
        </div>
      </div>

      <div class="bi-table-map-grid">
        ${sortedTables.map(t => `
          <div class="bi-table-card map-border-${escapeHtml(currentLayer === 'financial' ? t.financial_map.color : 'neutral')}">
            <div class="bi-table-card-head">
              <strong>${escapeHtml(t.table_code)}</strong>
              <small>${escapeHtml(t.area_name || 'Salão')} · ${t.capacity_max} lug.</small>
            </div>
            ${statusBadge(t)}
            <div class="bi-table-card-metrics">
              <span>Garçom: <strong>${escapeHtml(t.waiter_name || '—')}</strong></span>
              <span>Consumo atual: <strong>${t.live_session ? formatPYG(t.live_session.current_consumption, cur) : '—'}</strong></span>
              <span>Meta: <strong>${t.live_session?.target_amount ? formatPYG(t.live_session.target_amount, cur) : '—'}</strong></span>
              <span>Fat. período: <strong>${formatPYG(t.metrics.revenue, cur)}</strong></span>
              <span>RevPASH: <strong>${formatMetricObj(t.metrics.revpash, v => formatPYG(v, cur))}</strong></span>
              <span>Reservas período: <strong>${t.metrics.reservations_count ?? 0}</strong></span>
            </div>
            <button type="button" class="button ghost small" data-drill-table="${escapeHtml(t.table_id)}" data-drill-label="${escapeHtml(t.table_code)}">Ver sessões</button>
          </div>
        `).join('')}
      </div>
    </div>

    <div class="bi-panel">
      <div class="bi-panel-head">
        <h3>Ranking de Mesas por Reservas (Mais → Menos Reservada)</h3>
      </div>
      <div class="bi-table-wrap">
        <table class="bi-data-table">
          <thead><tr><th>#</th><th>Mesa</th><th>Ambiente</th><th>Lugares</th><th>Reservas</th><th>Check-ins</th><th>No-Show</th><th>Canceladas</th><th>% Total</th><th></th></tr></thead>
          <tbody>
            ${resRanking.map((r, idx) => `
              <tr>
                <td>${idx + 1}</td>
                <td><strong>${escapeHtml(r.table_code)}</strong></td>
                <td>${escapeHtml(r.area_name)}</td>
                <td>${r.capacity_max}</td>
                <td><strong>${r.reservations_count}</strong></td>
                <td>${r.checked_in_count}</td>
                <td>${r.no_show_count}</td>
                <td>${r.cancelled_count}</td>
                <td>${r.share_pct}%</td>
                <td><button type="button" class="bi-link-btn" data-drill-table-res="${escapeHtml(r.table_id)}" data-drill-label="${escapeHtml(r.table_code)}">Ver reservas</button></td>
              </tr>
            `).join('') || '<tr><td colspan="10">Nenhuma mesa encontrada para os filtros selecionados.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>

    <div class="bi-panel">
      <h3>RevPASH por Ambiente</h3>
      <div class="bi-table-wrap">
        <table class="bi-data-table">
          <thead><tr><th>Ambiente</th><th>Mesas</th><th>Lugares</th><th>Receita</th><th>RevPASH</th></tr></thead>
          <tbody>
            ${(data.revpash_by_area || []).map(a => `<tr><td>${escapeHtml(a.area_name)}</td><td>${a.tables}</td><td>${a.seats}</td><td>${formatPYG(a.revenue, cur)}</td><td>${formatMetricObj(a.revpash, v => formatPYG(v, cur))}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="bi-panel">
      <form id="biFormTableGoal" class="bi-form-panel">
        <div class="bi-panel-head">
          <h3>Configurar Meta Financeira de Mesa</h3>
        </div>
        <div id="biTableGoalEditBanner" class="bi-goal-edit-banner" hidden>
          <span id="biTableGoalEditText">Editando meta da mesa</span>
          <button type="button" id="biCancelTableGoalEdit" class="button ghost small">Cancelar edição</button>
        </div>
        <input type="hidden" name="id" value="">
        <div class="bi-form-grid">
          <label>Escopo
            <select name="scope_type">
              <option value="per_guest">Padrão — Por Pessoa</option>
              <option value="default">Padrão — Fixo por Mesa</option>
              <option value="table">Mesa Específica</option>
            </select>
          </label>
          <label id="biTableGoalTableWrap" hidden>Mesa
            <select name="table_id">
              <option value="">Selecione a mesa</option>
              ${[...(data.tables || [])]
                .sort((a, b) => String(a.table_code).localeCompare(String(b.table_code), 'pt-BR', { numeric: true }))
                .map(t => `<option value="${escapeHtml(t.table_id)}">${escapeHtml(t.table_code)} (${escapeHtml(t.area_name || 'Salão')})</option>`)
                .join('')}
            </select>
          </label>
          <label>Meta Fixa da Mesa (${escapeHtml(cur)})<input type="number" name="target_amount" min="0" step="5000" placeholder="Opcional"></label>
          <label>Meta por Pessoa (${escapeHtml(cur)})<input type="number" name="target_per_guest" min="0" step="5000" value="100000" placeholder="Opcional"></label>
          <label>Vermelho abaixo (%)<input type="number" name="threshold_red_pct" min="5" max="95" value="50"></label>
          <label>Amarelo até (%)<input type="number" name="threshold_yellow_pct" min="20" max="150" value="100"></label>
          <label>Carência Inicial (min)<input type="number" name="grace_period_min" min="0" max="60" value="15"></label>
        </div>
        <div class="bi-filter-actions">
          <button type="submit" id="biTableGoalSubmitBtn" class="button secondary small">Salvar Regra de Mesa</button>
        </div>
      </form>

      <h4 class="bi-goal-subhead">Metas Ajustadas por Mesa Cadastrada</h4>
      <div class="bi-table-wrap">
        <table class="bi-data-table" id="biTableGoalsList">
          <thead>
            <tr>
              <th>Mesa</th>
              <th>Ambiente</th>
              <th>Lugares</th>
              <th>Origem</th>
              <th>Meta Fixa</th>
              <th>Meta / Pessoa</th>
              <th>Faixas (🔴 / 🟡)</th>
              <th>Carência</th>
              <th>Editar</th>
            </tr>
          </thead>
          <tbody>
            ${[...(data.tables || [])]
              .sort((a, b) => String(a.table_code).localeCompare(String(b.table_code), 'pt-BR', { numeric: true }))
              .map(t => {
                const gc = t.goal_config || {};
                const src = gc.source || 'none';
                const srcLabel = src === 'table'
                  ? 'Específica'
                  : (src === 'area' ? 'Ambiente' : ((src === 'default' || src === 'per_guest') ? 'Padrão' : 'Sem meta'));
                return `
                  <tr data-goal-row-table="${escapeHtml(t.table_id)}">
                    <td><strong>${escapeHtml(t.table_code)}</strong></td>
                    <td>${escapeHtml(t.area_name || 'Salão')}</td>
                    <td>${t.capacity_max}</td>
                    <td><span class="bi-goal-badge src-${escapeHtml(src)}">${escapeHtml(srcLabel)}</span></td>
                    <td>${gc.target_amount !== null && gc.target_amount !== undefined ? formatPYG(gc.target_amount, cur) : '—'}</td>
                    <td>${gc.target_per_guest !== null && gc.target_per_guest !== undefined ? formatPYG(gc.target_per_guest, cur) : '—'}</td>
                    <td>&lt; ${gc.threshold_red_pct ?? 50}% / ${gc.threshold_yellow_pct ?? 100}%</td>
                    <td>${gc.grace_period_min ?? 15} min</td>
                    <td>
                      <button type="button" class="button ghost small bi-edit-goal-btn" data-edit-table-goal="${escapeHtml(t.table_id)}" title="Editar meta da mesa ${escapeHtml(t.table_code)}" aria-label="Editar meta da mesa ${escapeHtml(t.table_code)}">✏️ Editar</button>
                    </td>
                  </tr>
                `;
              }).join('') || '<tr><td colspan="9">Nenhuma mesa cadastrada.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>

    <div class="bi-panel">
      <h3>Alertas Operacionais de Salão (${(data.operational_alerts || []).length})</h3>
      ${(data.operational_alerts || []).length === 0 ? '<p class="help">Sem pendências operacionais nas mesas ativas.</p>' : `<ul>${data.operational_alerts.map(a => `<li><strong>[${escapeHtml(a.severity.toUpperCase())}]</strong> ${escapeHtml(a.message)}</li>`).join('')}</ul>`}
    </div>
  `;

  container.querySelectorAll('[data-layer]').forEach(btn => btn.addEventListener('click', () => onLayerChange(btn.dataset.layer)));
  container.querySelector('#tableSortSelect')?.addEventListener('change', e => onSortChange && onSortChange(e.target.value));
  container.querySelectorAll('[data-drill-table]').forEach(btn => btn.addEventListener('click', () => onDrilldown('table_sessions', btn.dataset.drillTable, btn.dataset.drillLabel)));
  container.querySelectorAll('[data-drill-table-res]').forEach(btn => btn.addEventListener('click', () => onDrilldown('table_reservations', btn.dataset.drillTableRes, btn.dataset.drillLabel)));

  const goalForm = container.querySelector('#biFormTableGoal');
  const scopeSelect = goalForm?.querySelector('select[name="scope_type"]');
  const tableWrap = goalForm?.querySelector('#biTableGoalTableWrap');
  const tableSelect = goalForm?.querySelector('select[name="table_id"]');
  const editBanner = goalForm?.querySelector('#biTableGoalEditBanner');
  const editText = goalForm?.querySelector('#biTableGoalEditText');
  const submitBtn = goalForm?.querySelector('#biTableGoalSubmitBtn');
  const cancelEditBtn = goalForm?.querySelector('#biCancelTableGoalEdit');

  function syncGoalScopeUi() {
    const isTable = scopeSelect?.value === 'table';
    if (tableWrap) tableWrap.hidden = !isTable;
    if (tableSelect) tableSelect.required = isTable;
  }

  function clearRowHighlight() {
    container.querySelectorAll('#biTableGoalsList tr.bi-row-editing').forEach(tr => tr.classList.remove('bi-row-editing'));
  }

  function resetGoalForm() {
    if (!goalForm) return;
    goalForm.elements.id.value = '';
    if (scopeSelect) scopeSelect.value = 'per_guest';
    if (tableSelect) tableSelect.value = '';
    goalForm.elements.target_amount.value = '';
    goalForm.elements.target_per_guest.value = '100000';
    goalForm.elements.threshold_red_pct.value = '50';
    goalForm.elements.threshold_yellow_pct.value = '100';
    goalForm.elements.grace_period_min.value = '15';
    if (editBanner) editBanner.hidden = true;
    if (submitBtn) submitBtn.textContent = 'Salvar Regra de Mesa';
    clearRowHighlight();
    syncGoalScopeUi();
  }

  scopeSelect?.addEventListener('change', () => {
    if (scopeSelect.value !== 'table' && goalForm) {
      goalForm.elements.id.value = '';
      if (editBanner) editBanner.hidden = true;
      if (submitBtn) submitBtn.textContent = 'Salvar Regra de Mesa';
      clearRowHighlight();
    }
    syncGoalScopeUi();
  });

  cancelEditBtn?.addEventListener('click', resetGoalForm);

  container.querySelectorAll('[data-edit-table-goal]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!goalForm) return;
      const tbl = (data.tables || []).find(item => item.table_id === btn.dataset.editTableGoal);
      if (!tbl) return;
      const gc = tbl.goal_config || {};
      goalForm.elements.id.value = gc.is_custom && gc.rule_id ? gc.rule_id : '';
      if (scopeSelect) scopeSelect.value = 'table';
      syncGoalScopeUi();
      if (tableSelect) tableSelect.value = tbl.table_id;
      goalForm.elements.target_amount.value = gc.target_amount !== null && gc.target_amount !== undefined ? gc.target_amount : '';
      goalForm.elements.target_per_guest.value = gc.target_per_guest !== null && gc.target_per_guest !== undefined ? gc.target_per_guest : '';
      goalForm.elements.threshold_red_pct.value = gc.threshold_red_pct ?? 50;
      goalForm.elements.threshold_yellow_pct.value = gc.threshold_yellow_pct ?? 100;
      goalForm.elements.grace_period_min.value = gc.grace_period_min ?? 15;

      if (editText) editText.textContent = `Editando meta financeira da Mesa ${tbl.table_code}`;
      if (editBanner) editBanner.hidden = false;
      if (submitBtn) submitBtn.textContent = `Atualizar Meta — ${tbl.table_code}`;
      clearRowHighlight();
      container.querySelector(`#biTableGoalsList tr[data-goal-row-table="${CSS.escape(tbl.table_id)}"]`)?.classList.add('bi-row-editing');
      goalForm.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      goalForm.elements.target_amount.focus();
    });
  });

  goalForm?.addEventListener('submit', e => {
    e.preventDefault();
    onSaveTableGoal(Object.fromEntries(new FormData(e.target)));
  });
}

function computeNextWaiterCodeFallback(ranking = []) {
  const usedExact = new Set();
  const usedNums = new Set();
  for (const w of ranking || []) {
    const clean = String(w?.code || '').trim().toUpperCase();
    if (!clean) continue;
    usedExact.add(clean);
    const m = /^G0*(\d+)$/.exec(clean);
    if (m) {
      const num = Number(m[1]);
      if (Number.isInteger(num) && num > 0) usedNums.add(num);
    }
  }
  for (let n = 1; ; n += 1) {
    const candidate = `G${String(n).padStart(2, '0')}`;
    if (!usedExact.has(candidate) && !usedNums.has(n)) return candidate;
  }
}

export function renderWaitersTab(container, data, { sortBy = 'revenue', onSortChange, onDrilldown, onSaveWaiter, onSaveCommissionRule }) {
  const k = data.kpis;
  const cur = data.currency_code || 'PYG';
  const nextWaiterCode = data.next_waiter_code || computeNextWaiterCodeFallback(data.ranking);
  const sorted = [...(data.ranking || [])].sort((a, b) => {
    if (sortBy === 'revenue_per_hour') return (b.revenue_per_hour || 0) - (a.revenue_per_hour || 0);
    if (sortBy === 'ticket_per_customer') return (b.ticket_per_customer || 0) - (a.ticket_per_customer || 0);
    if (sortBy === 'customers_attended') return b.customers_attended - a.customers_attended;
    if (sortBy === 'tables_attended') return b.tables_attended - a.tables_attended;
    if (sortBy === 'beverages') return b.categories_commercial.beverages.revenue - a.categories_commercial.beverages.revenue;
    if (sortBy === 'desserts') return b.categories_commercial.desserts.revenue - a.categories_commercial.desserts.revenue;
    if (sortBy === 'goal_pct') return (b.goal?.pct || 0) - (a.goal?.pct || 0);
    if (sortBy === 'rating') return (b.avg_rating || 0) - (a.avg_rating || 0);
    if (sortBy === 'response_time') return (a.avg_call_response_min ?? 999) - (b.avg_call_response_min ?? 999);
    return b.revenue - a.revenue;
  });

  container.innerHTML = `
    <div class="bi-kpi-grid">
      <article class="bi-kpi"><span>Garçons Ativos Agora</span><strong>${k.active_waiters_now} / ${k.total_waiters}</strong><small>Média/Garçom: ${formatPYG(k.avg_revenue_per_waiter, cur)}</small></article>
      <article class="bi-kpi"><span>Faturamento Atribuído</span><strong>${formatPYG(k.total_attributed_revenue, cur)}</strong><small>Sem duplicação em mesas compartilhadas</small></article>
      <article class="bi-kpi"><span>Metas Individuais Atingidas</span><strong>${k.goals_achieved_count}</strong><small>Acompanhamento em tempo real</small></article>
      <article class="bi-kpi"><span>Comissões Estimadas</span><strong>${formatPYG(k.total_estimated_commissions, cur)}</strong><small>Apuração auditável (sem pagamento automático)</small></article>
    </div>

    <div class="bi-panel">
      <div class="bi-panel-head">
        <h3>Ranking Comercial & Operacional de Garçons</h3>
        <label>Ordenar por:
          <select id="waiterSortSelect">
            <option value="revenue" ${sortBy === 'revenue' ? 'selected' : ''}>Maior Faturamento</option>
            <option value="revenue_per_hour" ${sortBy === 'revenue_per_hour' ? 'selected' : ''}>Faturamento / Hora</option>
            <option value="ticket_per_customer" ${sortBy === 'ticket_per_customer' ? 'selected' : ''}>Ticket Médio / Pessoa</option>
            <option value="customers_attended" ${sortBy === 'customers_attended' ? 'selected' : ''}>Clientes Atendidos</option>
            <option value="tables_attended" ${sortBy === 'tables_attended' ? 'selected' : ''}>Mesas Atendidas</option>
            <option value="beverages" ${sortBy === 'beverages' ? 'selected' : ''}>Venda de Bebidas</option>
            <option value="desserts" ${sortBy === 'desserts' ? 'selected' : ''}>Venda de Sobremesas</option>
            <option value="goal_pct" ${sortBy === 'goal_pct' ? 'selected' : ''}>% Meta Atingida</option>
            <option value="rating" ${sortBy === 'rating' ? 'selected' : ''}>Melhor Avaliação</option>
            <option value="response_time" ${sortBy === 'response_time' ? 'selected' : ''}>Menor Tempo Resposta</option>
          </select>
        </label>
      </div>
      <div class="bi-table-wrap">
        <table class="bi-data-table">
          <thead><tr><th>Garçom</th><th>Horas</th><th>Faturamento</th><th>Fat/Hora</th><th>Mesas / Clientes</th><th>Ticket/Cliente</th><th>Bebidas</th><th>Sobremesas</th><th>Upsell/Cross</th><th>Resp. Chamado</th><th>Meta %</th><th>Comissão Est.</th><th></th></tr></thead>
          <tbody>
            ${sorted.map(w => `
              <tr>
                <td><strong>${escapeHtml(w.name)}</strong></td>
                <td>${w.worked_hours ?? 'Indisp.'}</td>
                <td>${formatPYG(w.revenue, cur)}</td>
                <td>${w.revenue_per_hour !== null ? formatPYG(w.revenue_per_hour, cur) : 'Indisp.'}</td>
                <td>${w.tables_attended} / ${w.customers_attended}</td>
                <td>${w.ticket_per_customer !== null ? formatPYG(w.ticket_per_customer, cur) : '—'}</td>
                <td>${formatPYG(w.categories_commercial.beverages.revenue, cur)}</td>
                <td>${formatPYG(w.categories_commercial.desserts.revenue, cur)}</td>
                <td>${w.offers.has_offer_tracking ? `${w.offers.upsell_conversion_pct ?? 0}% / ${w.offers.cross_sell_conversion_pct ?? 0}%` : 'Sem oferta reg.'}</td>
                <td>${w.avg_call_response_min !== null ? `${w.avg_call_response_min} min` : '—'}</td>
                <td>${w.goal.available ? `${w.goal.pct}%` : '—'}</td>
                <td>${formatPYG(w.commissions.estimated, cur)}</td>
                <td><button type="button" class="bi-link-btn" data-drill-waiter="${escapeHtml(w.waiter_id)}" data-drill-label="${escapeHtml(w.name)}">Vendas</button></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="bi-two-cols">
      <form id="biFormWaiter" class="bi-panel bi-form-panel">
        <h3>Cadastrar Garçom</h3>
        <div class="bi-form-grid">
          <label>Nome<input type="text" name="name" required></label>
          <label>Código<input type="text" name="code" placeholder="G01" value="${escapeHtml(nextWaiterCode)}"></label>
          <label>Comissão Padrão (%)<input type="number" name="default_commission_pct" min="0" max="50" step="0.5" value="2"></label>
        </div>
        <button type="submit" class="button secondary small">Salvar Garçom</button>
      </form>

      <form id="biFormCommRule" class="bi-panel bi-form-panel">
        <h3>Nova Regra de Comissão</h3>
        <div class="bi-form-grid">
          <label>Nome<input type="text" name="name" required placeholder="Ex: 2% sobre vendas elegíveis"></label>
          <label>Modalidade<select name="rule_type"><option value="pct_eligible">% Vendas Elegíveis</option><option value="pct_category">% por Categoria</option><option value="per_unit">Valor por Unidade</option><option value="goal_bonus">Bônus Meta</option></select></label>
          <label>Percentual (%)<input type="number" name="rate_percent" min="0" step="0.1" value="2"></label>
          <label>Valor Fixo (${escapeHtml(cur)})<input type="number" name="fixed_amount" min="0" step="1000" value="0"></label>
        </div>
        <button type="submit" class="button secondary small">Criar Regra</button>
      </form>
    </div>
  `;

  container.querySelector('#waiterSortSelect')?.addEventListener('change', e => onSortChange(e.target.value));
  container.querySelectorAll('[data-drill-waiter]').forEach(b => b.addEventListener('click', () => onDrilldown('waiter_sales', b.dataset.drillWaiter, b.dataset.drillLabel)));
  container.querySelector('#biFormWaiter')?.addEventListener('submit', e => { e.preventDefault(); onSaveWaiter(Object.fromEntries(new FormData(e.target))); });
  container.querySelector('#biFormCommRule')?.addEventListener('submit', e => { e.preventDefault(); onSaveCommissionRule(Object.fromEntries(new FormData(e.target))); });
}

export function renderReservationsTab(container, data, { onDrilldown }) {
  const k = data.kpis;
  const cur = data.currency_code || 'PYG';
  const lost = data.lost_opportunities || {};

  container.innerHTML = `
    <div class="bi-kpi-grid">
      <article class="bi-kpi"><span>Total de Reservas</span><strong>${k.total_reservations}</strong><small>Confirmadas: ${k.confirmed_count} · Pendentes: ${k.pending_count} · Canceladas: ${k.cancelled_count} <button type="button" class="bi-link-btn" data-drill="reservations">Ver</button></small></article>
      <article class="bi-kpi"><span>Check-in & No-Show</span><strong>Conv.: ${formatMetricObj(k.checkin_conversion_pct, formatPct)}</strong><small>Check-ins: ${k.checkins_count} · No-Show: ${k.no_show_count} (${formatMetricObj(k.no_show_rate_pct, formatPct)}) <button type="button" class="bi-link-btn" data-drill="reservations_noshow">No-Shows</button></small></article>
      <article class="bi-kpi"><span>Receita Reservas vs Walk-in</span><strong>${formatPYG(k.reservation_revenue, cur)}</strong><small>Espontâneos: ${formatPYG(k.walkin_revenue, cur)} · Ticket/Res.: ${k.revenue_per_reservation !== null ? formatPYG(k.revenue_per_reservation, cur) : 'Indisp.'}</small></article>
      <article class="bi-kpi"><span>Perda de Oportunidades</span><strong>${lost.total_lost_events ?? 0} ocorrências</strong><small>Pessoas não atendidas: ${lost.unserved_people ?? 0} · Potencial: ${lost.estimated_lost_revenue !== null ? `${formatPYG(lost.estimated_lost_revenue, cur)} (Estimativa)` : 'Indisp.'}</small></article>
      <article class="bi-kpi"><span>Demanda Futura Prevista</span><strong>${k.future_reservations_count} reservas (${k.future_predicted_guests} pax)</strong><small>Receita futura: ${formatMetricObj(k.future_predicted_revenue, v => formatPYG(v, cur))}</small></article>
      <article class="bi-kpi"><span>Lista de Espera & Pontualidade</span><strong>Fila: ${k.waitlist_total} (${formatMetricObj(k.waitlist_conversion_pct, formatPct)})</strong><small>Espera média: ${k.avg_waitlist_minutes ?? '—'} min · Antecedência: ${k.avg_lead_time_hours ?? '—'}h</small></article>
    </div>

    <div class="bi-two-cols">
      <div class="bi-panel"><h3>Funil Completo de Reservas e Atendimento</h3><div id="resFunnel"></div></div>
      <div class="bi-panel"><h3>Mapa de Calor de Reservas (Dia × Hora)</h3><div id="resHeatmap"></div></div>
    </div>
  `;

  renderFunnel(container.querySelector('#resFunnel'), data.funnel);
  renderHeatmap(container.querySelector('#resHeatmap'), data.heatmap, { valueKey: 'reservations', formatValue: v => `${v} reservas` });
  container.querySelectorAll('[data-drill]').forEach(b => b.addEventListener('click', () => onDrilldown(b.dataset.drill)));
}

export function renderDigitalTab(container, data, { onDrilldown }) {
  const k = data.kpis;
  const fmtBrFull = iso => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '');
  };
  const rangeLabel = data.period?.start_date && data.period?.end_date
    ? `${fmtBrFull(data.period.start_date)} – ${fmtBrFull(data.period.end_date)}`
    : '';

  container.innerHTML = `
    <div class="bi-kpi-grid">
      <article class="bi-kpi"><span>Exibições & CTR</span><strong>${k.search_impressions} exibições</strong><small>CTR: ${formatMetricObj(k.ctr_pct, formatPct)} <button type="button" class="bi-link-btn" data-drill="digital_events">Eventos</button></small></article>
      <article class="bi-kpi"><span>Visitas & Visitantes</span><strong>${k.page_visits} visitas</strong><small>Únicos: ${k.unique_visitors} · Recorrentes: ${k.returning_visitors}</small></article>
      <article class="bi-kpi"><span>Engajamento</span><strong>${k.avg_time_on_page_sec !== null ? `${k.avg_time_on_page_sec}s` : 'Indisp.'}</strong><small>Abandono: ${k.bounce_rate_pct !== null ? `${k.bounce_rate_pct}%` : 'Indisp.'} · Cardápio: ${k.menu_views}</small></article>
      <article class="bi-kpi"><span>Intenção & Compartilhamento</span><strong>Reservar: ${k.reservation_clicks} cliques</strong><small>Favoritos: ${k.favorites_count} · Shares: ${k.shares_count} · Mapa/Rotas: ${k.map_clicks + k.directions_requests}</small></article>
    </div>

    <div class="bi-two-cols">
      <div class="bi-panel">
        <div class="bi-panel-head">
          <h3>Evolução Diária de Visitas</h3>
          ${rangeLabel ? `<small class="bi-period-range">${escapeHtml(rangeLabel)}</small>` : ''}
        </div>
        <div id="digDailyChart"></div>
      </div>
      <div class="bi-panel"><h3>Horários de Maior Acesso</h3><div id="digHourlyChart"></div></div>
    </div>

    <div class="bi-two-cols">
      <div class="bi-panel">
        <h3>Origem do Tráfego</h3>
        <table class="bi-data-table"><thead><tr><th>Origem</th><th>Sessões</th><th>Únicos</th><th>Reservas</th><th>Conv.</th></tr></thead><tbody>
          ${(data.breakdowns.by_source || []).map(s => `<tr><td>${escapeHtml(s.source)}</td><td>${s.sessions}</td><td>${s.unique_visitors}</td><td>${s.reservations}</td><td>${s.conversion_pct !== null ? `${s.conversion_pct}%` : '—'}</td></tr>`).join('') || '<tr><td colspan="5">Sem sessões registradas</td></tr>'}
        </tbody></table>
      </div>
      <div class="bi-panel">
        <h3>Produtos & Termos Mais Buscados</h3>
        <p><strong>Produtos mais vistos:</strong> ${(data.breakdowns.top_viewed_products || []).slice(0, 5).map(p => `${escapeHtml(p.name)} (${p.views})`).join(' · ') || '—'}</p>
        <p><strong>Termos de busca:</strong> ${(data.breakdowns.top_search_terms || []).slice(0, 8).map(t => `${escapeHtml(t.term)} (${t.count})`).join(' · ') || '—'}</p>
        <p><strong>Fotos mais vistas:</strong> ${(data.breakdowns.top_viewed_photos || []).slice(0, 5).map(ph => `${escapeHtml(ph.product_name)} (${ph.views})`).join(' · ') || '—'}</p>
      </div>
    </div>
  `;

  renderVerticalBarChartSvg(container.querySelector('#digDailyChart'), data.charts.daily_visits, { xKey: 'date', yKey: 'visits', formatValue: v => `${v} ${Number(v) === 1 ? 'visita' : 'visitas'}` });
  renderBarChart(container.querySelector('#digHourlyChart'), data.charts.hourly_access.filter(h => h.visits > 0), { valueKey: 'visits', labelKey: 'hour', formatValue: v => `${v} visitas` });
  container.querySelectorAll('[data-drill]').forEach(b => b.addEventListener('click', () => onDrilldown(b.dataset.drill)));
}

export function renderMenuTab(container, data, { sortBy = 'revenue', sortDir = 'desc', onSortChange, onDrilldown }) {
  const k = data.kpis;
  const cur = data.currency_code || 'PYG';
  const cnt = data.menu_engineering?.counts || {};

  const sorted = [...(data.products_ranking || [])].sort((a, b) => {
    const va = a[sortBy] ?? -Infinity;
    const vb = b[sortBy] ?? -Infinity;
    if (typeof va === 'string') return sortDir === 'asc' ? va.localeCompare(String(vb)) : String(vb).localeCompare(va);
    return sortDir === 'asc' ? Number(va) - Number(vb) : Number(vb) - Number(va);
  });

  container.innerHTML = `
    <div class="bi-kpi-grid">
      <article class="bi-kpi"><span>Faturamento do Cardápio</span><strong>${formatPYG(k.total_menu_revenue, cur)}</strong><small>${k.total_units_sold} unidades em ${k.total_products} produtos</small></article>
      <article class="bi-kpi"><span>Mais Visualizado / Mais Vendido</span><strong>${escapeHtml(k.top_viewed?.name || '—')}</strong><small>Mais vendido: ${escapeHtml(k.top_sold?.name || '—')}</small></article>
      <article class="bi-kpi"><span>Engenharia de Cardápio</span><strong>★ ${cnt.star || 0} Estrelas · ◆ ${cnt.puzzle || 0} Enigmas</strong><small>▲ ${cnt.plowhorse || 0} Cavalos · ● ${cnt.dog || 0} Dogs · Sem custo: ${cnt.no_cost_data || 0}</small></article>
      <article class="bi-kpi"><span>Oportunidades Detectadas</span><strong>${(data.commercial_opportunities || []).length} itens</strong><small>${escapeHtml(data.attribution_window_doc)}</small></article>
    </div>

    <div class="bi-panel">
      <h3>Matriz de Engenharia de Cardápio (Popularidade × Margem de Contribuição)</h3>
      <div id="menuScatterChart"></div>
    </div>

    <div class="bi-panel">
      <div class="bi-panel-head">
        <h3>Ranking Analítico de Produtos</h3>
        <div class="bi-sort-controls">
          <select id="menuSortCol">
            <option value="revenue" ${sortBy === 'revenue' ? 'selected' : ''}>Faturamento</option>
            <option value="units_sold" ${sortBy === 'units_sold' ? 'selected' : ''}>Unidades</option>
            <option value="views" ${sortBy === 'views' ? 'selected' : ''}>Visualizações</option>
            <option value="view_to_purchase_pct" ${sortBy === 'view_to_purchase_pct' ? 'selected' : ''}>Conversão %</option>
            <option value="margin_pct" ${sortBy === 'margin_pct' ? 'selected' : ''}>Margem %</option>
            <option value="total_margin" ${sortBy === 'total_margin' ? 'selected' : ''}>Margem Total</option>
          </select>
          <select id="menuSortDir">
            <option value="desc" ${sortDir === 'desc' ? 'selected' : ''}>Decrescente</option>
            <option value="asc" ${sortDir === 'asc' ? 'selected' : ''}>Crescente</option>
          </select>
        </div>
      </div>
      <div class="bi-table-wrap">
        <table class="bi-data-table">
          <thead><tr><th>Foto</th><th>Produto</th><th>Categoria</th><th>Exib.</th><th>Views</th><th>Compras</th><th>Unid.</th><th>Conv. %</th><th>Faturamento</th><th>Custo</th><th>Margem Unit.</th><th>Margem %</th><th>Margem Total</th><th>Preparo</th><th>Aval.</th><th>Tendência</th><th>Classe</th></tr></thead>
          <tbody>
            ${sorted.map(p => `
              <tr>
                <td>${p.image_url ? `<img src="${escapeHtml(p.image_url)}" alt="" class="bi-prod-thumb">` : '🍽️'}</td>
                <td><button type="button" class="bi-link-btn" data-drill-prod="${escapeHtml(p.product_id)}" data-drill-label="${escapeHtml(p.name)}" title="Ver histórico de vendas e pedidos deste prato no período">${escapeHtml(p.name)}</button></td>
                <td>${escapeHtml(p.category_name)}</td>
                <td>${p.impressions}</td>
                <td>${p.views}</td>
                <td>${p.attributed_purchases}</td>
                <td>${p.units_sold}</td>
                <td>${p.view_to_purchase_pct !== null ? `${p.view_to_purchase_pct}%` : '—'}</td>
                <td>${formatPYG(p.revenue, cur)}</td>
                <td>${p.unit_cost !== null ? formatPYG(p.unit_cost, cur) : 'Indisp.'}</td>
                <td>${p.unit_margin !== null ? formatPYG(p.unit_margin, cur) : 'Indisp.'}</td>
                <td>${p.margin_pct !== null ? `${p.margin_pct}%` : 'Indisp.'}</td>
                <td>${p.total_margin !== null ? formatPYG(p.total_margin, cur) : 'Indisp.'}</td>
                <td>${p.avg_prep_time_min !== null ? `${p.avg_prep_time_min}m` : 'Indisp.'}</td>
                <td>${p.avg_rating !== null ? `⭐ ${p.avg_rating}` : '—'}</td>
                <td>${p.trend_pct > 0 ? `▲ +${p.trend_pct}%` : (p.trend_pct < 0 ? `▼ ${p.trend_pct}%` : '0%')}</td>
                <td><span class="bi-class-badge cls-${escapeHtml(p.menu_class)}">${escapeHtml(p.menu_class_label)}</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="bi-two-cols">
      <div class="bi-panel">
        <h3>Desempenho por Categoria</h3>
        <table class="bi-data-table"><thead><tr><th>Categoria</th><th>Views</th><th>Unid.</th><th>Faturamento</th><th>+ Visto</th><th>+ Rentável</th></tr></thead><tbody>
          ${(data.by_category || []).map(c => `<tr><td>${escapeHtml(c.category_name)}</td><td>${c.views}</td><td>${c.units_sold}</td><td>${formatPYG(c.revenue, cur)}</td><td>${escapeHtml(c.top_viewed_product || '—')}</td><td>${escapeHtml(c.top_profitable_product || 'Indisp.')}</td></tr>`).join('')}
        </tbody></table>
      </div>
      <div class="bi-panel">
        <h3>Produtos Vendidos em Conjunto (Afinidade)</h3>
        <table class="bi-data-table"><thead><tr><th>Par de Produtos</th><th>Ocorr.</th><th>P(B|A)</th><th>Receita Conjunta</th><th>Lift</th></tr></thead><tbody>
          ${(data.joint_products || []).map(j => `<tr><td>${escapeHtml(j.product_a_name)} + ${escapeHtml(j.product_b_name)}</td><td>${j.co_occurrences}</td><td>${j.prob_b_given_a_pct}%</td><td>${formatPYG(j.joint_revenue, cur)}</td><td>${j.lift ?? '—'}</td></tr>`).join('') || '<tr><td colspan="5">Volume insuficiente para pares conjuntos</td></tr>'}
        </tbody></table>
      </div>
    </div>
  `;

  renderMenuEngineeringScatter(container.querySelector('#menuScatterChart'), data.products_ranking, data.menu_engineering?.category_thresholds);
  container.querySelector('#menuSortCol')?.addEventListener('change', e => onSortChange(e.target.value, container.querySelector('#menuSortDir').value));
  container.querySelector('#menuSortDir')?.addEventListener('change', e => onSortChange(container.querySelector('#menuSortCol').value, e.target.value));
  container.querySelectorAll('[data-drill-prod]').forEach(b => b.addEventListener('click', () => onDrilldown('menu_products', b.dataset.drillProd, b.dataset.drillLabel)));
}
