import { crc32 } from 'node:zlib';

function escapeCsv(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",;\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeAsciiForPdf(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/₲/g, 'PYG ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Converte dados de qualquer módulo em matriz tabular padronizada com cabeçalho oficial.
 */
export function buildReportRows({ restaurant, moduleName, filters, payload }) {
  const generatedAt = new Date().toISOString();
  const metaRows = [
    ['Relatório Booking Business Intelligence', moduleName.toUpperCase()],
    ['Estabelecimento', restaurant?.name || ''],
    ['Período Analisado', `${filters.startDate} a ${filters.endDate}`],
    ['Moeda', restaurant?.currency_code || 'PYG'],
    ['Fuso Horário', filters.timezone || 'America/Asuncion'],
    ['Gerado em', generatedAt],
    ['Filtros aplicados', JSON.stringify({
      weekday: filters.weekday,
      hour_from: filters.hourFrom,
      hour_to: filters.hourTo,
      shift: filters.shift,
      channel: filters.channel,
      payment_method: filters.paymentMethod
    })],
    []
  ];

  const dataRows = [];
  if (moduleName === 'financial') {
    const k = payload.kpis || {};
    dataRows.push(['Indicador', 'Valor', 'Tipo / Observação']);
    dataRows.push(['Faturamento Bruto', k.gross_revenue ?? 'Indisponível', 'Realizado']);
    dataRows.push(['Descontos Concedidos', k.discounts_total ?? 0, 'Realizado']);
    dataRows.push(['Cancelamentos', k.cancellations_total ?? 0, 'Realizado']);
    dataRows.push(['Estornos', k.refunds_total ?? 0, 'Realizado']);
    dataRows.push(['Faturamento Líquido', k.net_revenue ?? 0, 'Realizado']);
    dataRows.push(['Faturamento por Hora Aberta', k.revenue_per_open_hour?.available ? k.revenue_per_open_hour.value : 'Indisponível', k.open_hours_source || '']);
    dataRows.push(['Ticket Médio por Pedido', k.ticket_per_order?.available ? k.ticket_per_order.value : 'Indisponível', 'Realizado']);
    dataRows.push(['Ticket Médio por Cliente', k.ticket_per_customer?.available ? k.ticket_per_customer.value : 'Indisponível', 'Realizado']);
    dataRows.push(['CMV', k.cmv?.available ? k.cmv.value : 'Indisponível', k.cmv?.reason || 'Realizado']);
    dataRows.push(['Margem Bruta', k.gross_margin?.available ? k.gross_margin.value : 'Indisponível', k.gross_margin?.reason || 'Realizado']);
    dataRows.push(['Margem de Contribuição', k.contribution_margin?.available ? k.contribution_margin.value : 'Indisponível', k.contribution_margin?.reason || '']);
    dataRows.push(['Lucro Operacional', k.operating_profit?.available ? k.operating_profit.value : 'Indisponível', k.operating_profit?.reason || '']);
    dataRows.push(['Ponto de Equilíbrio', k.break_even_point?.available ? k.break_even_point.value : 'Indisponível', k.break_even_point?.reason || '']);
    dataRows.push(['Meta de Faturamento', k.goal?.available ? k.goal.goal : 'Indisponível', k.goal?.available ? `${k.goal.pct}% atingido` : 'Sem meta']);
    dataRows.push(['Projeção de Fechamento', k.projection?.available ? k.projection.value : 'Indisponível', k.projection?.is_estimated ? 'Estimado' : 'Realizado']);
  } else if (moduleName === 'tables') {
    dataRows.push(['Mesa', 'Área', 'Status', 'Faturamento', 'RevPASH', 'Giro', 'Ocupação %', 'Ticket/Pessoa']);
    for (const t of (payload.tables || [])) {
      dataRows.push([
        t.table_code, t.area_name, t.operational_status,
        t.metrics.revenue, t.metrics.revpash?.available ? t.metrics.revpash.value : 'Indisponível',
        t.metrics.turnover_count, t.metrics.occupancy_rate_pct ?? 'Indisponível',
        t.metrics.ticket_per_person ?? 'Indisponível'
      ]);
    }
  } else if (moduleName === 'waiters') {
    dataRows.push(['Garçom', 'Horas Trabalhadas', 'Faturamento', 'Fat/Hora', 'Mesas', 'Clientes', 'Ticket/Cliente', 'Comissão Estimada', 'Meta %']);
    for (const w of (payload.ranking || [])) {
      dataRows.push([
        w.name, w.worked_hours ?? 'Indisponível', w.revenue, w.revenue_per_hour ?? 'Indisponível',
        w.tables_attended, w.customers_attended, w.ticket_per_customer ?? 'Indisponível',
        w.commissions?.estimated ?? 0, w.goal?.available ? `${w.goal.pct}%` : 'Indisponível'
      ]);
    }
  } else if (moduleName === 'reservations') {
    const k = payload.kpis || {};
    dataRows.push(['Indicador', 'Valor', 'Observação']);
    dataRows.push(['Total de Reservas', k.total_reservations ?? 0, 'Realizado']);
    dataRows.push(['Confirmadas', k.confirmed_count ?? 0, 'Realizado']);
    dataRows.push(['Check-ins', k.checkins_count ?? 0, 'Realizado']);
    dataRows.push(['No-Show', k.no_show_count ?? 0, 'Apenas elegíveis passadas']);
    dataRows.push(['Taxa de No-Show (%)', k.no_show_rate_pct?.available ? k.no_show_rate_pct.value : 'Indisponível', '']);
    dataRows.push(['Conversão em Check-in (%)', k.checkin_conversion_pct?.available ? k.checkin_conversion_pct.value : 'Indisponível', '']);
    dataRows.push(['Receita de Reservas', k.reservation_revenue ?? 0, 'Realizado']);
    dataRows.push(['Receita Espontânea (Walk-in)', k.walkin_revenue ?? 0, 'Realizado']);
    dataRows.push(['Receita Potencial Não Realizada', payload.lost_opportunities?.estimated_lost_revenue ?? 'Indisponível', 'Estimativa']);
  } else if (moduleName === 'digital') {
    const k = payload.kpis || {};
    dataRows.push(['Indicador', 'Valor']);
    dataRows.push(['Exibições na Busca', k.search_impressions ?? 0]);
    dataRows.push(['Visitas à Página', k.page_visits ?? 0]);
    dataRows.push(['Visitantes Únicos', k.unique_visitors ?? 0]);
    dataRows.push(['CTR (%)', k.ctr_pct?.available ? k.ctr_pct.value : 'Indisponível']);
    dataRows.push(['Tempo Médio (s)', k.avg_time_on_page_sec ?? 'Indisponível']);
    dataRows.push(['Visualizações do Cardápio', k.menu_views ?? 0]);
    dataRows.push(['Favoritos', k.favorites_count ?? 0]);
  } else if (moduleName === 'menu') {
    dataRows.push(['Produto', 'Categoria', 'Views', 'Unidades', 'Conv. View->Compra %', 'Faturamento', 'Custo Unit.', 'Margem %', 'Classificação']);
    for (const p of (payload.products_ranking || []).slice(0, 150)) {
      dataRows.push([
        p.name, p.category_name, p.views, p.units_sold,
        p.view_to_purchase_pct ?? 'Indisponível', p.revenue,
        p.unit_cost ?? 'Indisponível', p.margin_pct ?? 'Indisponível', p.menu_class_label
      ]);
    }
  } else {
    // Overview
    dataRows.push(['Seção', 'Indicador', 'Valor']);
    dataRows.push(['Financeiro', 'Faturamento Líquido', payload.financial?.net_revenue ?? 0]);
    dataRows.push(['Mesas', 'Ocupadas / Total', `${payload.tables?.occupied_now ?? 0} / ${payload.tables?.total_tables ?? 0}`]);
    dataRows.push(['Garçons', 'Ativos Agora', payload.waiters?.active_waiters_now ?? 0]);
    dataRows.push(['Reservas', 'Total / Check-ins', `${payload.reservations?.total_reservations ?? 0} / ${payload.reservations?.checkins_count ?? 0}`]);
    dataRows.push(['Digital', 'Visitas / Únicos', `${payload.digital?.page_visits ?? 0} / ${payload.digital?.unique_visitors ?? 0}`]);
    dataRows.push(['Alertas', 'Alertas Ativos', (payload.alerts || []).length]);
  }

  return [...metaRows, ...dataRows];
}

export function exportRowsToCsv(rows) {
  const csvBody = rows.map(r => r.map(escapeCsv).join(';')).join('\r\n');
  return Buffer.from(`\uFEFF${csvBody}`, 'utf8');
}

/**
 * Gerador OpenXML (.xlsx) puro sem dependências externas, usando ZIP STORE válido.
 */
function buildZipStore(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(dataBuf) >>> 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8); // STORE
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function colIndexToLetter(idx) {
  let s = '';
  let n = idx + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function exportRowsToXlsx(rows, sheetTitle = 'BookingBI') {
  const sheetRowsXml = rows.map((row, rIdx) => {
    const rowNum = rIdx + 1;
    const cellsXml = row.map((val, cIdx) => {
      const ref = `${colIndexToLetter(cIdx)}${rowNum}`;
      if (typeof val === 'number' && Number.isFinite(val)) {
        return `<c r="${ref}" t="n"><v>${val}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`;
    }).join('');
    return `<row r="${rowNum}">${cellsXml}</row>`;
  }).join('');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRowsXml}</sheetData></worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheetTitle.slice(0, 30))}" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;

  return buildZipStore([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: relsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRelsXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml }
  ]);
}

/**
 * Gerador PDF 1.4 binário puro com paginação automática (zero dependências).
 */
export function exportRowsToPdf(rows) {
  const lines = rows.map(r => normalizeAsciiForPdf(r.join('  |  ')).slice(0, 110));
  const linesPerPage = 48;
  const pages = [];
  for (let i = 0; i < lines.length; i += linesPerPage) {
    pages.push(lines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push(['Booking BI - Relatorio vazio']);

  const objects = [];
  const addObj = body => {
    objects.push(body);
    return objects.length;
  };

  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds = [];
  const contentIds = [];

  for (const pageLines of pages) {
    let stream = 'BT\n/F1 9 Tf\n40 780 Td\n14 TL\n';
    for (const ln of pageLines) {
      stream += `(${ln}) Tj\nT*\n`;
    }
    stream += 'ET';
    const cId = addObj(`<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}\nendstream`);
    contentIds.push(cId);
    pageIds.push(0); // placeholder
  }

  const pagesPlaceholderIdx = objects.length;
  addObj(''); // placeholder para /Pages

  for (let i = 0; i < contentIds.length; i++) {
    const pId = addObj(`<< /Type /Page /Parent ${pagesPlaceholderIdx + 1} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentIds[i]} 0 R >>`);
    pageIds[i] = pId;
  }

  objects[pagesPlaceholderIdx] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesPlaceholderIdx + 1} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return Buffer.from(pdf, 'ascii');
}
