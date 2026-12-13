/**
 * Engine visual zero-dependência para o Booking BI (SVG + DOM responsivo).
 * Nunca transmite status apenas por cor — sempre combina cor, ícone e texto.
 */

export function formatPYG(val, currency = 'PYG') {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'Indisponível';
  const num = Number(val);
  if (currency === 'PYG') return `₲ ${Math.round(num).toLocaleString('pt-BR')}`;
  return `${currency} ${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatPct(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'Indisponível';
  return `${Number(val).toFixed(1)}%`;
}

export function formatMetricObj(obj, formatter = v => v) {
  if (!obj || typeof obj !== 'object') return formatter(obj);
  if (!obj.available) {
    return `<span class="bi-unavailable" title="${escapeHtml(obj.reason || 'Sem base de dados')}">Indisponível</span>`;
  }
  const txt = formatter(obj.value);
  return obj.is_estimated
    ? `${txt} <span class="bi-est-badge" title="${escapeHtml(obj.reason || 'Valor estimado')}">Estimado</span>`
    : txt;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderBarChart(container, items, { valueKey = 'value', labelKey = 'label', formatValue = v => v, color = '#0f2a26', emptyText = 'Sem dados no período.' } = {}) {
  if (!container) return;
  if (!items || items.length === 0) {
    container.innerHTML = `<p class="bi-empty">${escapeHtml(emptyText)}</p>`;
    return;
  }
  const max = Math.max(...items.map(i => Number(i[valueKey] || 0)), 1);
  const rowsHtml = items.map(it => {
    const val = Number(it[valueKey] || 0);
    const pct = Math.max(2, Math.round((val / max) * 100));
    return `
      <div class="bi-hbar-row" title="${escapeHtml(it[labelKey])}: ${escapeHtml(formatValue(val))}">
        <span class="bi-hbar-label">${escapeHtml(it[labelKey])}</span>
        <div class="bi-hbar-track">
          <div class="bi-hbar-fill" style="width:${pct}%;background:${color}"></div>
        </div>
        <span class="bi-hbar-val">${escapeHtml(formatValue(val))}</span>
      </div>`;
  }).join('');
  container.innerHTML = `<div class="bi-hbar-list">${rowsHtml}</div>`;
}

export function renderLineChartSvg(container, points, { xKey = 'date', yKey = 'revenue', formatValue = formatPYG, emptyText = 'Sem série temporal no período.' } = {}) {
  if (!container) return;
  if (!points || points.length === 0) {
    container.innerHTML = `<p class="bi-empty">${escapeHtml(emptyText)}</p>`;
    return;
  }

  const W = 680;
  const H = 210;
  const padL = 16;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const vals = points.map(p => Number(p[yKey] || 0));
  const maxVal = Math.max(...vals, 1);

  const coords = points.map((p, idx) => {
    const x = points.length === 1 ? padL + innerW / 2 : padL + (idx / (points.length - 1)) * innerW;
    const y = padT + innerH - (Number(p[yKey] || 0) / maxVal) * innerH;
    return { x, y, raw: p };
  });

  const linePath = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

  const dots = coords.map(c => `
    <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4" fill="#b45309" stroke="#fff" stroke-width="1.5">
      <title>${escapeHtml(c.raw[xKey])}: ${escapeHtml(formatValue(c.raw[yKey]))}</title>
    </circle>
  `).join('');

  const stepLabel = Math.max(1, Math.ceil(points.length / 7));
  const xLabels = coords.filter((_, idx) => idx % stepLabel === 0 || idx === coords.length - 1).map(c => `
    <text x="${c.x.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="#6b7280">${escapeHtml(String(c.raw[xKey]).slice(5))}</text>
  `).join('');

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="bi-svg-chart" role="img" aria-label="Gráfico de evolução temporal">
      <defs>
        <linearGradient id="biLineGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0f2a26" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="#0f2a26" stop-opacity="0.01"/>
        </linearGradient>
      </defs>
      <line x1="${padL}" y1="${padT + innerH}" x2="${W - padR}" y2="${padT + innerH}" stroke="#e5ded3" stroke-width="1"/>
      <path d="${areaPath}" fill="url(#biLineGrad)"/>
      <path d="${linePath}" fill="none" stroke="#0f2a26" stroke-width="2.5" stroke-linejoin="round"/>
      ${dots}
      ${xLabels}
    </svg>`;
}

function defaultBrDate(val) {
  const s = String(val ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? `${m[3]}/${m[2]}` : s;
}

function defaultFullBrDate(val) {
  const s = String(val ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
}

export function renderVerticalBarChartSvg(container, points, {
  xKey = 'date',
  yKey = 'visits',
  formatValue = v => String(v),
  formatBarLabel = v => String(v),
  formatXLabel = defaultBrDate,
  color = '#0f2a26',
  emptyText = 'Sem dados no período.'
} = {}) {
  if (!container) return;
  if (!points || points.length === 0) {
    container.innerHTML = `<p class="bi-empty">${escapeHtml(emptyText)}</p>`;
    return;
  }

  const H = 230;
  const padL = 16;
  const padR = 16;
  const padT = 28;
  const padB = 34;
  const innerH = H - padT - padB;
  const baselineY = padT + innerH;

  const slotWidth = Math.max(28, Math.floor(608 / Math.max(1, points.length)));
  const barWidth = Math.min(38, Math.max(12, Math.floor(slotWidth * 0.62)));
  const W = Math.max(640, padL + padR + points.length * slotWidth);
  const startX = points.length * slotWidth < (W - padL - padR)
    ? padL + ((W - padL - padR) - points.length * slotWidth) / 2
    : padL;

  const vals = points.map(p => Number(p[yKey] || 0));
  const maxVal = Math.max(...vals, 1);

  const midY = (padT + innerH * 0.5).toFixed(1);
  const topY = padT.toFixed(1);

  const barsHtml = points.map((p, idx) => {
    const val = Number(p[yKey] || 0);
    const centerX = startX + idx * slotWidth + slotWidth / 2;
    const barX = centerX - barWidth / 2;
    const rawDate = p[xKey];
    const xLabel = formatXLabel(rawDate);
    const titleDate = defaultFullBrDate(rawDate);

    let barMarkup = '';
    if (val > 0) {
      const barH = Math.max(4, (val / maxVal) * innerH);
      const barY = baselineY - barH;
      barMarkup = `
        <rect x="${barX.toFixed(1)}" y="${barY.toFixed(1)}" width="${barWidth}" height="${barH.toFixed(1)}" rx="4" fill="${color}">
          <title>${escapeHtml(titleDate)}: ${escapeHtml(formatValue(val))}</title>
        </rect>
        <text x="${centerX.toFixed(1)}" y="${(barY - 6).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="${color}">${escapeHtml(formatBarLabel(val))}</text>`;
    } else {
      barMarkup = `
        <rect x="${barX.toFixed(1)}" y="${(baselineY - 2).toFixed(1)}" width="${barWidth}" height="2" rx="1" fill="#ded8cb">
          <title>${escapeHtml(titleDate)}: ${escapeHtml(formatValue(0))}</title>
        </rect>
        <text x="${centerX.toFixed(1)}" y="${(baselineY - 6).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="#94a3b8">0</text>`;
    }

    return `
      <g>
        ${barMarkup}
        <text x="${centerX.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10" fill="#6b7280">${escapeHtml(xLabel)}</text>
      </g>`;
  }).join('');

  const svgAttrs = W > 640
    ? `width="${W}" height="${H}" class="bi-vbar-svg"`
    : `viewBox="0 0 ${W} ${H}" class="bi-svg-chart"`;

  container.innerHTML = `
    <div class="bi-vbar-scroll">
      <svg ${svgAttrs} role="img" aria-label="Gráfico de barras de evolução diária">
        <line x1="${padL}" y1="${topY}" x2="${W - padR}" y2="${topY}" stroke="#f0ebe1" stroke-dasharray="3 3" stroke-width="1"/>
        <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" stroke="#f0ebe1" stroke-dasharray="3 3" stroke-width="1"/>
        <line x1="${padL}" y1="${baselineY}" x2="${W - padR}" y2="${baselineY}" stroke="#ded8cb" stroke-width="1.2"/>
        ${barsHtml}
      </svg>
    </div>`;
}

export function renderHeatmap(container, cells, { valueKey = 'revenue', formatValue = formatPYG, emptyText = 'Sem dados suficientes para mapa de calor.' } = {}) {
  if (!container) return;
  if (!cells || cells.length === 0) {
    container.innerHTML = `<p class="bi-empty">${escapeHtml(emptyText)}</p>`;
    return;
  }
  const days = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
  const hours = [...new Set(cells.map(c => typeof c.hour === 'number' ? `${String(c.hour).padStart(2, '0')}:00` : c.hour))].sort();
  const max = Math.max(...cells.map(c => Number(c[valueKey] || 0)), 1);

  const cellMap = new Map();
  for (const c of cells) {
    const h = typeof c.hour === 'number' ? `${String(c.hour).padStart(2, '0')}:00` : c.hour;
    cellMap.set(`${c.weekday}:${h}`, c);
  }

  let html = `<div class="bi-heatmap-wrap"><table class="bi-heatmap-table"><thead><tr><th>Dia / Hora</th>${hours.map(h => `<th>${h.slice(0, 2)}h</th>`).join('')}</tr></thead><tbody>`;
  for (let wd = 1; wd <= 7; wd++) {
    html += `<tr><th>${days[wd - 1]}</th>`;
    for (const h of hours) {
      const cell = cellMap.get(`${wd}:${h}`);
      const val = Number(cell?.[valueKey] || 0);
      const intensity = val > 0 ? Math.max(0.14, Math.min(0.95, val / max)) : 0;
      const bg = intensity > 0 ? `rgba(15, 42, 38, ${intensity.toFixed(2)})` : '#f5f2ec';
      const fg = intensity > 0.55 ? '#fff' : '#1f2937';
      html += `<td style="background:${bg};color:${fg}" title="${days[wd - 1]} ${h}: ${escapeHtml(formatValue(val))}">${val > 0 ? '●' : '·'}</td>`;
    }
    html += '</tr>';
  }
  html += '</tbody></table></div>';
  container.innerHTML = html;
}

export function renderFunnel(container, steps) {
  if (!container) return;
  if (!steps || steps.length === 0) {
    container.innerHTML = '<p class="bi-empty">Sem dados de funil no período.</p>';
    return;
  }
  const max = Math.max(...steps.map(s => Number(s.count || 0)), 1);
  const firstCount = Number(steps[0]?.count || 0);
  container.innerHTML = `<div class="bi-funnel-list">${steps.map((st, idx) => {
    const widthPct = Math.max(8, Math.round((Number(st.count || 0) / max) * 100));
    const prev = idx > 0 ? Number(steps[idx - 1].count || 0) : null;
    const stepConv = prev && prev > 0 ? `${((st.count / prev) * 100).toFixed(1)}% etapa ant.` : '';
    const totalConv = firstCount > 0 && idx > 0 ? `${((st.count / firstCount) * 100).toFixed(1)}% do topo` : '';
    return `
      <div class="bi-funnel-row">
        <div class="bi-funnel-meta">
          <span><strong>${st.step}.</strong> ${escapeHtml(st.label)}</span>
          <span><strong>${st.count}</strong> <small>${escapeHtml([stepConv, totalConv].filter(Boolean).join(' · '))}</small></span>
        </div>
        <div class="bi-funnel-track">
          <div class="bi-funnel-bar" style="width:${widthPct}%"></div>
        </div>
      </div>`;
  }).join('')}</div>`;
}

/**
 * Gráfico de dispersão 4 quadrantes (Engenharia de Cardápio: Popularidade x Margem Unitária).
 */
export function renderMenuEngineeringScatter(container, items, categoryThresholds = {}) {
  if (!container) return;
  const plottable = (items || []).filter(it =>
    ['star', 'plowhorse', 'puzzle', 'dog'].includes(it.menu_class) &&
    it.popularity_pct !== null &&
    it.unit_margin !== null
  );

  if (plottable.length === 0) {
    container.innerHTML = '<p class="bi-empty">Sem produtos com vendas e custo suficientes na categoria para gerar a matriz de 4 quadrantes.</p>';
    return;
  }

  const W = 680;
  const H = 320;
  const pad = 48;
  const innerW = W - pad * 2;
  const innerH = H - pad * 2;

  const maxPop = Math.max(...plottable.map(i => i.popularity_pct), 10) * 1.15;
  const minMargin = Math.min(0, ...plottable.map(i => i.unit_margin));
  const maxMargin = Math.max(...plottable.map(i => i.unit_margin), 1) * 1.15;
  const maxRev = Math.max(...plottable.map(i => i.revenue), 1);

  const firstCatThresh = Object.values(categoryThresholds).find(t => t.eligible_count >= 2) || {};
  const popThresh = firstCatThresh.popularity_threshold_pct ?? (maxPop / 2);
  const marginThresh = firstCatThresh.margin_threshold ?? ((minMargin + maxMargin) / 2);

  const toX = pop => pad + (Math.min(pop, maxPop) / maxPop) * innerW;
  const toY = mar => pad + innerH - ((mar - minMargin) / Math.max(1, maxMargin - minMargin)) * innerH;

  const tx = toX(popThresh);
  const ty = toY(marginThresh);

  const classColor = {
    star: '#15803d',
    plowhorse: '#d97706',
    puzzle: '#2563eb',
    dog: '#dc2626'
  };

  const circles = plottable.map(it => {
    const cx = toX(it.popularity_pct);
    const cy = toY(it.unit_margin);
    const r = 6 + Math.round((it.revenue / maxRev) * 12);
    const color = classColor[it.menu_class] || '#64748b';
    return `
      <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${color}" fill-opacity="0.78" stroke="#fff" stroke-width="1.5">
        <title>${escapeHtml(it.name)} (${escapeHtml(it.menu_class_label)}) — Popularidade: ${it.popularity_pct}% | Margem Unit.: ${formatPYG(it.unit_margin)} | Fat.: ${formatPYG(it.revenue)}</title>
      </circle>
      <text x="${cx.toFixed(1)}" y="${(cy - r - 3).toFixed(1)}" text-anchor="middle" font-size="9.5" fill="#1f2937">${escapeHtml(it.name.slice(0, 16))}</text>
    `;
  }).join('');

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="bi-svg-chart" role="img" aria-label="Matriz de Engenharia de Cardápio">
      <rect x="${tx}" y="${pad}" width="${W - pad - tx}" height="${ty - pad}" fill="#ecfdf5" fill-opacity="0.55"/>
      <rect x="${pad}" y="${pad}" width="${tx - pad}" height="${ty - pad}" fill="#eff6ff" fill-opacity="0.55"/>
      <rect x="${tx}" y="${ty}" width="${W - pad - tx}" height="${H - pad - ty}" fill="#fffbeb" fill-opacity="0.55"/>
      <rect x="${pad}" y="${ty}" width="${tx - pad}" height="${H - pad - ty}" fill="#fef2f2" fill-opacity="0.55"/>
      <line x1="${tx}" y1="${pad}" x2="${tx}" y2="${H - pad}" stroke="#94a3b8" stroke-dasharray="4 3"/>
      <line x1="${pad}" y1="${ty}" x2="${W - pad}" y2="${ty}" stroke="#94a3b8" stroke-dasharray="4 3"/>
      <text x="${W - pad - 6}" y="${pad + 14}" text-anchor="end" font-size="10.5" font-weight="700" fill="#15803d">★ Estrelas (Alta Pop. + Alta Margem)</text>
      <text x="${pad + 6}" y="${pad + 14}" text-anchor="start" font-size="10.5" font-weight="700" fill="#2563eb">◆ Enigmas (Baixa Pop. + Alta Margem)</text>
      <text x="${W - pad - 6}" y="${H - pad - 6}" text-anchor="end" font-size="10.5" font-weight="700" fill="#d97706">▲ Cavalos de Batalha (Alta Pop. + Baixa Margem)</text>
      <text x="${pad + 6}" y="${H - pad - 6}" text-anchor="start" font-size="10.5" font-weight="700" fill="#dc2626">● Baixo Desempenho (Dogs)</text>
      ${circles}
    </svg>`;
}
