import PDFDocument from 'pdfkit';

const COLORS = {
  forest: '#0F2A26',
  copper: '#E67E22',
  cream: '#F7F3E9',
  text: '#1F2937',
  muted: '#64748B',
  border: '#D6D3C9',
  ok: '#15803D',
  okBg: '#DCFCE7',
  warn: '#B45309',
  warnBg: '#FEF3C7',
  crit: '#B91C1C',
  critBg: '#FEE2E2'
};

/**
 * Converte caracteres Unicode fora do conjunto Latin-1 / WinAnsi para equivalentes seguros
 * para fontes padrão Helvetica do PDFKit, preservando acentos do português.
 */
export function toPdfSafeText(input) {
  return String(input ?? '')
    .replace(/₲/g, 'PYG ')
    .replace(/[→➜]/g, '->')
    .replace(/[←]/g, '<-')
    .replace(/[×]/g, 'x')
    .replace(/[–—]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[✓✔]/g, '[OK]')
    .replace(/[✗✘]/g, '[X]')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '')
    .trim();
}

function fmtMoney(currency, amount) {
  const num = Number(amount || 0);
  const code = String(currency || 'PYG').toUpperCase();
  if (code === 'BRL') {
    return `R$ ${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  const label = code === 'PYG' ? 'GS' : toPdfSafeText(code);
  return `${label} ${Math.round(num).toLocaleString('pt-BR')}`;
}

function traceBadgeStyle(classification) {
  if (classification === 'PROPOSITAL') return { label: 'PROPOSITAL', fg: '#1D4ED8', bg: '#DBEAFE' };
  if (classification === 'FALHA_SIMULADA') return { label: 'FALHA SIMULADA', fg: COLORS.warn, bg: COLORS.warnBg };
  if (classification === 'ERRO_REAL') return { label: 'ERRO REAL', fg: COLORS.crit, bg: COLORS.critBg };
  return { label: 'OK', fg: COLORS.ok, bg: COLORS.okBg };
}

function severityStyle(sev) {
  if (sev === 'CRITICO') return { fg: COLORS.crit, bg: COLORS.critBg, label: 'CRITICO' };
  if (sev === 'ALERTA') return { fg: COLORS.warn, bg: COLORS.warnBg, label: 'ALERTA' };
  return { fg: COLORS.ok, bg: COLORS.okBg, label: 'OK' };
}

function ensureSpace(doc, neededHeight = 60) {
  if (doc.y + neededHeight > doc.page.height - 54) {
    doc.addPage();
  }
}

function drawSectionHeader(doc, title) {
  ensureSpace(doc, 40);
  doc.moveDown(0.7);
  const y = doc.y;
  doc.save();
  doc.rect(40, y, 4, 16).fill(COLORS.copper);
  doc.fillColor(COLORS.forest).font('Helvetica-Bold').fontSize(11.5)
    .text(toPdfSafeText(title), 50, y + 2, { width: 505 });
  doc.restore();
  doc.moveTo(40, y + 20).lineTo(555, y + 20).strokeColor(COLORS.border).lineWidth(0.75).stroke();
  doc.y = y + 27;
}

function drawKeyValueGrid(doc, pairs) {
  const colW = 250;
  const startX = 40;
  for (let i = 0; i < pairs.length; i += 2) {
    ensureSpace(doc, 28);
    const y = doc.y;
    const left = pairs[i];
    const right = pairs[i + 1];

    doc.fillColor(COLORS.muted).font('Helvetica-Bold').fontSize(7.5)
      .text(toPdfSafeText(left.label).toUpperCase(), startX, y, { width: colW });
    doc.fillColor(COLORS.text).font('Helvetica').fontSize(9.5)
      .text(toPdfSafeText(left.value), startX, y + 10, { width: colW });

    if (right) {
      doc.fillColor(COLORS.muted).font('Helvetica-Bold').fontSize(7.5)
        .text(toPdfSafeText(right.label).toUpperCase(), startX + 265, y, { width: colW });
      doc.fillColor(COLORS.text).font('Helvetica').fontSize(9.5)
        .text(toPdfSafeText(right.value), startX + 265, y + 10, { width: colW });
    }
    doc.y = y + 26;
  }
}

export async function renderVisitReportPdfBuffer(report) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 40,
      bufferPages: true,
      info: {
        Title: toPdfSafeText(`Relatório de Visita - ${report?.restaurant?.name || 'Restaurante'}`),
        Author: 'Booking Restaurantes - user-booking'
      }
    });

    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const sev = severityStyle(report?.overallSeverity || 'OK');
    const currency = report?.financial?.currencyCode || report?.restaurant?.currencyCode || 'PYG';

    // Cabeçalho executivo
    doc.save();
    doc.rect(0, 0, doc.page.width, 86).fill(COLORS.forest);
    doc.rect(0, 86, doc.page.width, 4).fill(COLORS.copper);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(17)
      .text('RELATÓRIO DE DIAGNÓSTICO DE VISITA', 40, 22, { width: 380 });
    doc.fillColor('#CBD5E1').font('Helvetica').fontSize(9.5)
      .text(
        toPdfSafeText(`${report?.restaurant?.name || 'Restaurante'} | Visita #${report?.bookingIndex || 1} (${report?.bookingType === 'no_show_test' ? 'Teste No-Show' : 'Visita Completa'}) | Data: ${report?.runDate || ''}`),
        40, 46, { width: 390 }
      );
    doc.fillColor('#94A3B8').font('Helvetica').fontSize(8)
      .text(toPdfSafeText(`Gerado em: ${report?.generatedAt || new Date().toISOString()} | Arquivo: ${report?.fileName || ''}`), 40, 62, { width: 410 });

    // Badge de status
    doc.roundedRect(460, 24, 95, 36, 6).fill(sev.bg);
    doc.fillColor(sev.fg).font('Helvetica-Bold').fontSize(12)
      .text(sev.label, 460, 36, { width: 95, align: 'center' });
    doc.restore();

    doc.y = 104;

    // Resumo executivo (KPIs)
    const kpis = [
      { label: 'Restaurante', value: `${report?.restaurant?.name || 'N/A'}${report?.restaurant?.city ? ` (${report.restaurant.city})` : ''}` },
      { label: 'Cliente', value: `${report?.customer?.name || 'N/A'}${report?.customer?.email ? ` <${report.customer.email}>` : ''}` },
      { label: 'Mesa / Garçom', value: `${report?.customer?.tableCode || 'N/A'} | ${report?.customer?.waiterName || 'Não atribuído'}` },
      { label: 'Resultado / Fase', value: `${report?.visitOutcome || 'N/A'} (${report?.visitPhase || 'N/A'})` },
      { label: 'Total Pago / Gorjeta', value: `${fmtMoney(currency, report?.financial?.paidTotal)} (gorjeta ${fmtMoney(currency, report?.financial?.tipAmount)})` },
      { label: 'Incidentes', value: `${report?.errorsCount || 0} crítico(s) | ${report?.warningsCount || 0} alerta(s)` }
    ];
    drawKeyValueGrid(doc, kpis);

    // Caixa de Incidentes em destaque
    const problemFindings = (report?.findings || []).filter(f => f.severity === 'CRITICO' || f.severity === 'ALERTA');
    ensureSpace(doc, 48);
    if (problemFindings.length > 0) {
      const boxY = doc.y + 4;
      doc.save();
      doc.roundedRect(40, boxY, 515, 22, 4).fill(report?.overallSeverity === 'CRITICO' ? COLORS.critBg : COLORS.warnBg);
      doc.fillColor(sev.fg).font('Helvetica-Bold').fontSize(9.5)
        .text(toPdfSafeText(`RESUMO DE INCIDENTES DETECTADOS (${problemFindings.length})`), 50, boxY + 6, { width: 495 });
      doc.restore();
      doc.y = boxY + 28;

      for (const f of problemFindings) {
        ensureSpace(doc, 32);
        const fStyle = severityStyle(f.severity);
        doc.fillColor(fStyle.fg).font('Helvetica-Bold').fontSize(8.5)
          .text(toPdfSafeText(`[${fStyle.label}] [${f.stage}] ${f.title}`), 44, doc.y, { width: 507 });
        doc.fillColor(COLORS.text).font('Helvetica').fontSize(8.5)
          .text(toPdfSafeText(f.detail), 52, doc.y + 1, { width: 499 });
        doc.moveDown(0.35);
      }
    } else {
      const boxY = doc.y + 4;
      doc.save();
      doc.roundedRect(40, boxY, 515, 26, 4).fill(COLORS.okBg);
      doc.fillColor(COLORS.ok).font('Helvetica-Bold').fontSize(9.5)
        .text('[OK] Nenhum erro, atraso ou chamado pendente detectado nesta visita.', 50, boxY + 8, { width: 495 });
      doc.restore();
      doc.y = boxY + 34;
    }

    // ETAPA 1
    const s1 = report?.stages?.stage1;
    if (s1) {
      drawSectionHeader(doc, s1.title);
      drawKeyValueGrid(doc, s1.items || []);
    }

    // ETAPA 2
    const s2 = report?.stages?.stage2;
    if (s2) {
      drawSectionHeader(doc, s2.title);
      drawKeyValueGrid(doc, [
        { label: 'Horário do Check-in', value: s2.checkInTimeFormatted || 'Não registrado' },
        { label: 'Horário do Check-out', value: s2.checkOutTimeFormatted || 'Não registrado' },
        { label: 'Tempo de Duração na Mesa', value: s2.tableDurationMin != null ? `${s2.tableDurationMin} min` : 'Não registrado' },
        { label: 'Conversão Faturamento / Hora', value: s2.revenuePerHour != null ? `${fmtMoney(currency, s2.revenuePerHour)}/h` : 'N/A' },
        { label: 'Garçom Responsável', value: s2.waiterName || 'Não atribuído' },
        { label: 'Turno do Garçom', value: s2.shiftStatus || 'N/A' },
        { label: 'Troca de Mesa', value: s2.switchedTable ? 'Executada com sucesso' : 'Não realizada' },
        { label: 'Tempo de Limpeza da Mesa', value: s2.cleaningMin != null ? `${s2.cleaningMin} min` : 'Não registrado' }
      ]);

      if (s2.ownershipTransfer) {
        const ot = s2.ownershipTransfer;
        ensureSpace(doc, 18);
        doc.fillColor(COLORS.forest).font('Helvetica-Bold').fontSize(8.2)
          .text(toPdfSafeText(`Transferência de Titularidade (${ot.status}): ${ot.from_customer_name || 'Titular'} -> ${ot.to_customer_name || 'Aguardando aceite'} | Sinal: ${ot.deposit_handling}`), 40, doc.y, { width: 510 });
        doc.moveDown(0.2);
      }

      const calls = Array.isArray(s2.calls) ? s2.calls : [];
      if (calls.length) {
        ensureSpace(doc, 24);
        doc.fillColor(COLORS.forest).font('Helvetica-Bold').fontSize(8.5).text('Chamados de Garçom:', 40, doc.y);
        doc.moveDown(0.2);
        for (const c of calls) {
          ensureSpace(doc, 28);
          doc.fillColor(COLORS.text).font('Helvetica').fontSize(8.5)
            .text(
              toPdfSafeText(`- Chamado ${String(c.id || '').slice(0, 8)} | Status: ${c.statusLabel} | Garçom: ${c.waiterName} | Deslocamento: ${c.ackMin != null ? c.ackMin + ' min' : 'n/a'} | Atendimento total: ${c.attendMin != null ? c.attendMin + ' min' : 'n/a'}`),
              46, doc.y, { width: 505 }
            );
          doc.moveDown(0.15);
        }
      } else {
        doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5).text('Nenhum chamado de garçom registrado nesta visita.', 40, doc.y);
      }
    }

    // ETAPA 3
    const s3 = report?.stages?.stage3;
    if (s3) {
      drawSectionHeader(doc, s3.title);
      drawKeyValueGrid(doc, [
        { label: 'Pratos (planejados / pedidos)', value: `${s3.plannedDishes || 0} / ${s3.orderedDishes || 0}` },
        { label: 'Bebidas (planejadas / pedidas)', value: `${s3.plannedDrinks || 0} / ${s3.orderedDrinks || 0}${s3.drinksFallbackUsed ? ' (fallback)' : ''}` }
      ]);

      const orders = Array.isArray(s3.orders) ? s3.orders : [];
      if (orders.length) {
        for (const o of orders) {
          ensureSpace(doc, 36);
          doc.fillColor(COLORS.forest).font('Helvetica-Bold').fontSize(8.5)
            .text(toPdfSafeText(`Pedido ${String(o.id || '').slice(0, 8)} (${o.origin}) - ${o.deliveryState}`), 44, doc.y, { width: 507 });
          doc.fillColor(COLORS.text).font('Helvetica').fontSize(8.2)
            .text(toPdfSafeText(`Itens: ${o.itemsText}`), 50, doc.y + 1, { width: 500 });
          doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8)
            .text(
              toPdfSafeText(`Alvo: ${o.targetMin} min | Fila: ${o.queueMin != null ? o.queueMin + ' min' : 'n/a'} | Preparo: ${o.prepMin != null ? o.prepMin + ' min' : 'n/a'} | Entrega total: ${o.totalToDeliveryMin != null ? o.totalToDeliveryMin + ' min' : 'n/a'} | Retrabalhos: ${o.reworkCount || 0}`),
              50, doc.y + 1, { width: 500 }
            );
          doc.moveDown(0.3);
        }
      } else {
        doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5).text('Nenhum pedido registrado para esta visita.', 40, doc.y);
      }

      const barNotices = Array.isArray(s3.barNotices) ? s3.barNotices : [];
      if (barNotices.length) {
        ensureSpace(doc, 24);
        doc.moveDown(0.25);
        doc.fillColor(COLORS.forest).font('Helvetica-Bold').fontSize(8.5)
          .text(toPdfSafeText(`Ocorrências de Bar (Bebidas Lata/Garrafa) (${barNotices.length}):`), 40, doc.y);
        doc.moveDown(0.15);
        for (const bn of barNotices) {
          ensureSpace(doc, 18);
          const bnColor = bn.status === 'pending_waiter' ? COLORS.warn : (bn.status === 'item_cancelled' ? COLORS.muted : COLORS.text);
          doc.fillColor(bnColor).font('Helvetica').fontSize(8)
            .text(
              toPdfSafeText(`- ${bn.productName} | Motivo: ${bn.reasonLabel} | Desfecho: ${bn.outcomeLabel}${bn.resolvedBy ? ` (${bn.resolvedBy})` : ''}`),
              46, doc.y, { width: 505 }
            );
        }
      }

      const prepCals = Array.isArray(s3.prepTimeCalibrations) ? s3.prepTimeCalibrations : [];
      if (prepCals.length) {
        ensureSpace(doc, 24);
        doc.moveDown(0.25);
        doc.fillColor(COLORS.forest).font('Helvetica-Bold').fontSize(8.5)
          .text(toPdfSafeText(`Calibração Automática de Tempo de Preparo (FIFO-10) (${prepCals.length}):`), 40, doc.y);
        doc.moveDown(0.15);
        for (const pc of prepCals) {
          ensureSpace(doc, 18);
          if (pc.outcome === 'calibrated') {
            doc.fillColor(COLORS.ok).font('Helvetica').fontSize(8)
              .text(
                toPdfSafeText(`- [CALIBRADO] ${pc.productName} | medido: ${pc.elapsedMin} min (${pc.measuredFrom}) | inicial: ${pc.initialMin ?? 'n/a'}m -> FIFO-10: ${pc.calibratedMin ?? 'n/a'} min (alvo: ${pc.targetMin ?? 'n/a'} min, ${pc.fifoCount}/10)`),
                46, doc.y, { width: 505 }
              );
          } else if (pc.outcome === 'outlier_rejected') {
            doc.fillColor(COLORS.warn).font('Helvetica').fontSize(8)
              .text(
                toPdfSafeText(`- [OUTLIER DESCARTADO] ${pc.productName} | medido: ${pc.elapsedMin} min | ${pc.rejectionReason || 'fora da margem estatística'} | alvo mantido: ${pc.targetMin ?? 'n/a'} min`),
                46, doc.y, { width: 505 }
              );
          } else {
            doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8)
              .text(
                toPdfSafeText(`- [${String(pc.outcomeLabel || 'EXCLUÍDO').toUpperCase()}] ${pc.productName} | não entrou na pilha FIFO-10 | alvo mantido: ${pc.targetMin ?? 'n/a'} min`),
                46, doc.y, { width: 505 }
              );
          }
        }
      }
    }

    // ETAPA 4
    const s4 = report?.stages?.stage4;
    if (s4) {
      drawSectionHeader(doc, s4.title);
      drawKeyValueGrid(doc, [
        { label: 'Soma dos Itens', value: fmtMoney(currency, s4.expectedItemsTotal) },
        { label: 'Garçom Exclusivo', value: fmtMoney(currency, s4.dedicatedWaiterFee || 0) },
        { label: 'Total Esperado (Itens + Serv.)', value: fmtMoney(currency, s4.expectedBillTotal ?? s4.expectedItemsTotal) },
        { label: 'Total da Conta (Summary)', value: fmtMoney(currency, s4.summaryTotal) },
        { label: 'Sinal Abatido (30%)', value: fmtMoney(currency, s4.depositPaid) },
        { label: 'Pagamentos Parciais / Adiant.', value: `${fmtMoney(currency, s4.partialPaidTotal || 0)} (${s4.partialPaymentsCount || 0} pgto(s))` },
        { label: 'Saldo Líquido Esperado', value: fmtMoney(currency, s4.netExpected) },
        { label: 'Total Pago / Pagadores', value: `${fmtMoney(currency, s4.paidTotal)} (${s4.payersCount || 1} pagador(es))` },
        { label: 'Gorjeta Total / Parciais', value: `${fmtMoney(currency, s4.tipAmount)} (parc. ${fmtMoney(currency, s4.partialTipsTotal || 0)})` },
        { label: 'Duração Total', value: s4.visitDurationMin != null ? `${s4.visitDurationMin} min` : 'n/a' }
      ]);
    }

    // ETAPA 5
    const s5 = report?.stages?.stage5;
    if (s5) {
      drawSectionHeader(doc, s5.title);
      const t = s5.apiTelemetry || {};
      const bi = s5.bi || {};
      drawKeyValueGrid(doc, [
        { label: 'Requisições API / Erros', value: `${t.totalRequests || 0} req(s) | ${t.failedRequests || 0} erro(s)` },
        { label: 'Latência Máx. / Lentas', value: `${t.maxLatencyMs || 0} ms | ${t.slowRequests || 0} (>${report?.slas?.apiSlowReadMs || 1500}ms GET / >${report?.slas?.apiSlowWriteMs || 2500}ms escrita)` },
        { label: 'BI Sessões / Eventos', value: `${bi.analyticsSessions || 0} sessões | ${bi.analyticsEvents || 0} eventos` },
        { label: 'BI Snapshots / Receita / CMV', value: `${bi.financialSnapshots || 0} snap | ${fmtMoney(currency, bi.grossRevenue)} | CMV ${fmtMoney(currency, bi.cmvAmount)}` }
      ]);

      const probes = Array.isArray(s5.probes) ? s5.probes : [];
      if (probes.length) {
        ensureSpace(doc, 24);
        doc.fillColor(COLORS.forest).font('Helvetica-Bold').fontSize(8.5).text(`Sondas de Segurança e Regras (${probes.length}):`, 40, doc.y);
        doc.moveDown(0.2);
        for (const p of probes) {
          ensureSpace(doc, 16);
          const color = p.verdict === 'bug_exposed' ? COLORS.crit : (p.verdict === 'unexpected_error' ? COLORS.warn : COLORS.ok);
          doc.fillColor(color).font('Helvetica').fontSize(8)
            .text(
              toPdfSafeText(`- [${p.verdict}] ${p.probeKey} | esperado: ${p.expectedOutcome} | HTTP: ${p.actualHttpStatus ?? 'n/a'}`),
              46, doc.y, { width: 505 }
            );
        }
      }

      const ratingsAudit = Array.isArray(s5.ratingsAudit) ? s5.ratingsAudit : [];
      if (ratingsAudit.length) {
        doc.moveDown(0.3);
        ensureSpace(doc, 24);
        doc.fillColor(COLORS.forest).font('Helvetica-Bold').fontSize(8.5)
          .text(toPdfSafeText(`Avaliações (0–5 FIFO-10) & Auditoria das Médias (${ratingsAudit.length}):`), 40, doc.y);
        doc.moveDown(0.15);
        for (const ra of ratingsAudit) {
          ensureSpace(doc, 15);
          const raColor = ra.ok ? COLORS.ok : COLORS.crit;
          doc.fillColor(raColor).font('Helvetica').fontSize(8)
            .text(
              toPdfSafeText(`- [${ra.ok ? 'OK' : 'ERRO'}] ${ra.label} (${ra.targetType}) | nota: ${ra.scoreSent}/5 | FIFO-10: ${ra.fifoAvg ?? 'n/a'} (${ra.fifoCount}/10, ${ra.bandLabel})`),
              46, doc.y, { width: 505 }
            );
        }
      }

      const act = s5.activityPoints;
      if (act?.summary) {
        doc.moveDown(0.3);
        ensureSpace(doc, 30);
        doc.fillColor(COLORS.forest).font('Helvetica-Bold').fontSize(8.5)
          .text(toPdfSafeText('Índice de Atividade & Pontuação do Cliente:'), 40, doc.y);
        doc.moveDown(0.15);
        const s = act.summary;
        doc.fillColor(COLORS.text).font('Helvetica').fontSize(8)
          .text(
            toPdfSafeText(`Pontos nesta visita: ${act.visitPointsEarned >= 0 ? '+' : ''}${act.visitPointsEarned} pts | Índice 90d: ${s.activity_index_90d} | Saldo válido (12m): ${s.valid_points_balance} | Nível: ${s.level_label}`),
            46, doc.y, { width: 505 }
          );
        if (Array.isArray(act.events) && act.events.length) {
          const breakdown = act.events.map(e => `${e.action_key}: ${e.points >= 0 ? '+' : ''}${e.points}`).join(' | ');
          ensureSpace(doc, 14);
          doc.fillColor(COLORS.muted).font('Helvetica').fontSize(7.5)
            .text(toPdfSafeText(breakdown), 46, doc.y, { width: 505 });
        }
      }
    }

    // ETAPA 6
    const s6 = report?.stages?.stage6;
    if (s6) {
      drawSectionHeader(doc, s6.title);
      const recs = Array.isArray(s6.recommendations) ? s6.recommendations : [];
      for (const r of recs) {
        ensureSpace(doc, 22);
        const priColor = r.priority === 'ALTA' ? COLORS.crit : (r.priority === 'MEDIA' ? COLORS.warn : COLORS.ok);
        doc.fillColor(priColor).font('Helvetica-Bold').fontSize(8.5)
          .text(toPdfSafeText(`[${r.priority}] ${r.stage}: `), 44, doc.y, { continued: true, width: 507 });
        doc.fillColor(COLORS.text).font('Helvetica').fontSize(8.5)
          .text(toPdfSafeText(r.action), { width: 507 });
        doc.moveDown(0.2);
      }
    }

    // PÁGINA DEDICADA: AGENT TRACKING
    doc.addPage();
    const tracking = report?.agentTracking || { summary: { total: 0, byAgent: {}, byClassification: {} }, timeline: [] };
    const summary = tracking.summary || {};
    const timeline = Array.isArray(tracking.timeline) ? tracking.timeline : [];
    const byAgentText = Object.entries(summary.byAgent || {}).map(([k, v]) => `${k}: ${v}`).join(' | ') || 'Nenhum agente registrado';
    const byCls = summary.byClassification || {};

    doc.save();
    doc.rect(0, 0, doc.page.width, 66).fill(COLORS.forest);
    doc.rect(0, 66, doc.page.width, 3).fill(COLORS.copper);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(14)
      .text('AGENT TRACKING - RASTREAMENTO DOS AGENTES', 40, 18, { width: 515 });
    doc.fillColor('#CBD5E1').font('Helvetica').fontSize(8.8)
      .text(
        toPdfSafeText(`Sequência cronológica da visita | Total de eventos: ${summary.total || 0} (${byAgentText})`),
        40, 40, { width: 515 }
      );
    doc.restore();
    doc.y = 82;

    drawKeyValueGrid(doc, [
      { label: 'Resumo por Agente', value: byAgentText },
      {
        label: 'Classificação dos Passos',
        value: `OK: ${byCls.OK || 0} | PROPOSITAL: ${byCls.PROPOSITAL || 0} | FALHA SIMULADA: ${byCls.FALHA_SIMULADA || 0} | ERRO REAL: ${byCls.ERRO_REAL || 0}`
      }
    ]);

    drawSectionHeader(doc, 'Linha do Tempo Cronológica Intercalada');

    if (!timeline.length) {
      doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5)
        .text('Nenhum evento de rastreamento gravado para esta visita.', 40, doc.y);
    } else {
      for (const item of timeline) {
        ensureSpace(doc, 32);
        const badge = traceBadgeStyle(item.classification);
        const rowY = doc.y;
        doc.fillColor(COLORS.muted).font('Helvetica-Bold').fontSize(8)
          .text(toPdfSafeText(item.timeLocal || '--:--:--'), 40, rowY, { width: 46 });
        doc.fillColor(COLORS.forest).font('Helvetica-Bold').fontSize(8)
          .text(toPdfSafeText(item.agentName || 'agent'), 88, rowY, { width: 76 });
        doc.fillColor(badge.fg).font('Helvetica-Bold').fontSize(7.5)
          .text(toPdfSafeText(`[${badge.label}]`), 166, rowY, { width: 84 });
        doc.fillColor(COLORS.text).font('Helvetica-Bold').fontSize(8.2)
          .text(toPdfSafeText(item.actionName || ''), 252, rowY, { width: 303 });

        const metaParts = [];
        if (item.routeInfo) metaParts.push(item.routeInfo);
        if (item.httpStatus != null) metaParts.push(`HTTP ${item.httpStatus}`);
        if (item.durationMs != null) metaParts.push(`${item.durationMs}ms`);
        if (item.detail) metaParts.push(item.detail);

        if (metaParts.length) {
          doc.fillColor(COLORS.muted).font('Helvetica').fontSize(7.6)
            .text(toPdfSafeText(metaParts.join(' | ')), 252, doc.y + 1, { width: 303 });
        }
        doc.moveDown(0.28);
      }
    }

    // Rodapé com numeração de páginas (sem gerar páginas extras em branco)
    const pageRange = doc.bufferedPageRange();
    for (let i = 0; i < pageRange.count; i++) {
      doc.switchToPage(i);
      const prevBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      const footerY = doc.page.height - 26;
      doc.fillColor(COLORS.muted).font('Helvetica').fontSize(7.5)
        .text(
          toPdfSafeText(`Booking Restaurantes - Relatório de Visita Automatizado | ${report?.fileName || ''}`),
          40, footerY, { width: 410, height: 12, lineBreak: false }
        );
      doc.text(`Página ${i + 1} de ${pageRange.count}`, 455, footerY, { width: 100, align: 'right', height: 12, lineBreak: false });
      doc.page.margins.bottom = prevBottom;
    }

    doc.end();
  });
}
