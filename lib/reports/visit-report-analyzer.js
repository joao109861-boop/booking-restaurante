import { parseTimestampMs, tableExists, getTableColumns } from '../agents/staff-scope.js';
import { getAgentTracesForVisit } from '../agents/agent-trace.js';
import { verifyFifoIntegrityForTarget } from '../ratings-fifo.js';
import { getVisitActivitySummary } from '../customers/activity-points.js';

function envInt(name, fallback) {
  const parsed = Number.parseInt(String(process.env[name] ?? ''), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function getVisitReportSlas() {
  return {
    waiterAckMin: envInt('REPORT_SLA_WAITER_ACK_MIN', 18),
    waiterAttendMin: envInt('REPORT_SLA_WAITER_ATTEND_MIN', 22),
    kdsQueueMin: envInt('REPORT_SLA_KDS_QUEUE_MIN', 25),
    dishToleranceMin: envInt('REPORT_SLA_DISH_TOLERANCE_MIN', 15),
    apiSlowMs: envInt('REPORT_SLA_API_SLOW_MS', 2000),
    apiSlowReadMs: envInt('REPORT_SLA_API_SLOW_READ_MS', 1500),
    apiSlowWriteMs: envInt('REPORT_SLA_API_SLOW_WRITE_MS', 2500)
  };
}

export function sanitizeFileSlug(value) {
  return String(value || 'restaurante')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-+|-+$)/g, '')
    .slice(0, 48) || 'restaurante';
}

export function buildVisitReportFileName({ runDate, restaurantSlug, bookingIndex, overallSeverity }) {
  const datePart = /^\d{4}-\d{2}-\d{2}$/.test(String(runDate || '')) ? runDate : new Date().toISOString().slice(0, 10);
  const slugPart = sanitizeFileSlug(restaurantSlug);
  const idx = Number.isInteger(Number(bookingIndex)) && Number(bookingIndex) > 0 ? Number(bookingIndex) : 1;
  const sev = ['OK', 'ALERTA', 'CRITICO'].includes(overallSeverity) ? overallSeverity : 'OK';
  return `${datePart}_${slugPart}_visita-${idx}_${sev}.pdf`;
}

function diffMinutes(startRaw, endRaw) {
  const startMs = parseTimestampMs(startRaw);
  const endMs = parseTimestampMs(endRaw);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  return Math.round(((endMs - startMs) / 60000) * 10) / 10;
}

function formatLocalDateTime(raw, timeZone = 'America/Asuncion') {
  const ms = parseTimestampMs(raw);
  if (!Number.isFinite(ms)) return null;
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

function formatLocalTimeOnly(raw, timeZone = 'America/Asuncion') {
  const ms = parseTimestampMs(raw);
  if (!Number.isFinite(ms)) return '--:--:--';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(11, 19);
  }
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function parseJsonSafe(raw, fallback = {}) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : (raw || fallback);
  } catch {
    return fallback;
  }
}

export async function buildVisitDiagnosticReport(db, {
  visit,
  probes: explicitProbes = null,
  dateKey = null,
  now = new Date()
}) {
  const slas = getVisitReportSlas();
  const st = parseJsonSafe(visit?.state_json, {});
  const runDate = dateKey || visit?.run_date || now.toISOString().slice(0, 10);
  const bookingType = visit?.booking_type || 'full_visit';
  const isNoShowTest = bookingType === 'no_show_test';
  const bookingIndex = Number(visit?.booking_index || 1);

  const restaurant = (visit?.restaurant_id && await tableExists(db, 'restaurants'))
    ? await db.prepare('SELECT * FROM restaurants WHERE id=?').get(visit.restaurant_id)
    : null;

  const currencyCode = restaurant?.currency_code || st.checkoutSummary?.currency_code || 'PYG';

  const reservation = (visit?.reservation_id && await tableExists(db, 'reservations'))
    ? await db.prepare('SELECT * FROM reservations WHERE id=?').get(visit.reservation_id)
    : null;

  let depositPayment = null;
  if (visit?.reservation_id && await tableExists(db, 'deposit_payments')) {
    depositPayment = await db
      .prepare('SELECT * FROM deposit_payments WHERE reservation_id=? ORDER BY created_at DESC LIMIT 1')
      .get(visit.reservation_id);
  }

  let tableSession = null;
  if (visit?.restaurant_id && await tableExists(db, 'table_sessions')) {
    if (visit.reservation_id) {
      tableSession = await db
        .prepare(`
          SELECT * FROM table_sessions
          WHERE restaurant_id = ? AND reservation_id = ?
          ORDER BY occupied_at DESC LIMIT 1
        `)
        .get(visit.restaurant_id, visit.reservation_id);
    } else if (visit.table_id) {
      tableSession = await db
        .prepare(`
          SELECT * FROM table_sessions
          WHERE restaurant_id = ? AND table_id = ? AND substr(occupied_at, 1, 10) = ?
          ORDER BY occupied_at DESC LIMIT 1
        `)
        .get(visit.restaurant_id, visit.table_id, runDate);
    }
  }

  // Pedidos + itens
  let orders = [];
  if (visit?.restaurant_id && await tableExists(db, 'table_orders')) {
    const orderCols = await getTableColumns(db, 'table_orders');
    const orderIds = new Set();
    if (st.advanceOrderId) orderIds.add(st.advanceOrderId);
    for (const ro of Array.isArray(st.roundOrders) ? st.roundOrders : []) {
      if (ro?.orderId) orderIds.add(ro.orderId);
    }

    if (orderIds.size > 0) {
      const idList = [...orderIds];
      const placeholders = idList.map(() => '?').join(',');
      orders = await db.prepare(`SELECT * FROM table_orders WHERE id IN (${placeholders}) ORDER BY created_at ASC`).all(...idList);
    } else if (visit.reservation_id) {
      orders = await db.prepare('SELECT * FROM table_orders WHERE reservation_id=? ORDER BY created_at ASC').all(visit.reservation_id);
    }

    const hasDeliveredAt = orderCols.has('delivered_at');
    const hasDeliveredBy = orderCols.has('delivered_by');
    const hasItems = await tableExists(db, 'table_order_items');
    const hasProducts = await tableExists(db, 'products');
    const hasTasks = await tableExists(db, 'kds_station_tasks');
    const hasRework = await tableExists(db, 'kds_rework_logs');

    for (const ord of orders) {
      if (hasItems) {
        ord.items = hasProducts
          ? await db.prepare(`
              SELECT oi.*, p.name AS product_name, p.preparation_time_target_min
              FROM table_order_items oi
              LEFT JOIN products p ON p.id = oi.product_id
              WHERE oi.order_id = ?
            `).all(ord.id)
          : await db.prepare('SELECT * FROM table_order_items WHERE order_id=?').all(ord.id);
      } else {
        ord.items = [];
      }

      ord.tasks = hasTasks
        ? await db.prepare('SELECT * FROM kds_station_tasks WHERE order_id=? ORDER BY created_at ASC').all(ord.id)
        : [];

      ord.reworks = [];
      if (hasRework && ord.items.length) {
        const itemIds = ord.items.map(i => i.id).filter(Boolean);
        if (itemIds.length) {
          const ph = itemIds.map(() => '?').join(',');
          ord.reworks = await db.prepare(`SELECT * FROM kds_rework_logs WHERE order_item_id IN (${ph}) ORDER BY created_at ASC`).all(...itemIds);
        }
      }

      ord.has_delivered_at_col = hasDeliveredAt;
      ord.delivered_at = hasDeliveredAt ? (ord.delivered_at || null) : null;
      ord.delivered_by = hasDeliveredBy ? (ord.delivered_by || null) : null;
    }
  }

  // Chamados de garçom
  let waiterCalls = [];
  if (visit?.restaurant_id && await tableExists(db, 'waiter_calls')) {
    const callCols = await getTableColumns(db, 'waiter_calls');
    if (st.waiterCallId) {
      const c = await db.prepare('SELECT * FROM waiter_calls WHERE id=?').get(st.waiterCallId);
      if (c) waiterCalls.push(c);
    } else if (visit.reservation_id) {
      waiterCalls = await db.prepare('SELECT * FROM waiter_calls WHERE reservation_id=? ORDER BY created_at ASC').all(visit.reservation_id);
    } else if (visit.table_id) {
      waiterCalls = await db.prepare('SELECT * FROM waiter_calls WHERE table_id=? AND substr(created_at,1,10)=? ORDER BY created_at ASC').all(visit.table_id, runDate);
    }
    for (const c of waiterCalls) {
      if (!callCols.has('on_the_way_at')) c.on_the_way_at = null;
      if (!callCols.has('waiter_name')) c.waiter_name = null;
    }
  }

  // Turno do garçom
  let waiterShift = null;
  if (visit?.restaurant_id && await tableExists(db, 'waiter_shifts')) {
    if (st.shiftId) {
      waiterShift = await db.prepare('SELECT * FROM waiter_shifts WHERE id=?').get(st.shiftId);
    } else if (st.waiterId) {
      waiterShift = await db.prepare('SELECT * FROM waiter_shifts WHERE restaurant_id=? AND waiter_id=? AND substr(started_at,1,10)=? ORDER BY started_at DESC LIMIT 1').get(visit.restaurant_id, st.waiterId, runDate);
    }
  }

  // Pagamento da mesa
  let tablePayment = null;
  if (await tableExists(db, 'table_payments')) {
    if (st.paymentId) {
      tablePayment = await db.prepare('SELECT * FROM table_payments WHERE id=?').get(st.paymentId);
    } else if (visit?.reservation_id) {
      tablePayment = await db.prepare('SELECT * FROM table_payments WHERE reservation_id=? ORDER BY created_at DESC LIMIT 1').get(visit.reservation_id);
    }
  }

  // Sondas (probes)
  let probes = Array.isArray(explicitProbes) ? [...explicitProbes] : [];
  if (!probes.length && await tableExists(db, 'user_booking_fault_probes')) {
    probes = await db.prepare(`
      SELECT * FROM user_booking_fault_probes
      WHERE run_date = ? AND (restaurant_slug = ? OR restaurant_slug IS NULL)
      ORDER BY created_at ASC
    `).all(runDate, visit?.restaurant_slug || '');
  }

  // BI metrics
  const bi = {
    analyticsSessions: 0,
    analyticsEvents: 0,
    financialSnapshots: 0,
    grossRevenue: 0,
    cmvAmount: 0,
    waiterAttributions: 0,
    waiterShifts: 0,
    waiterCallsAttended: 0,
    cleaningRecorded: 0
  };
  if (visit?.restaurant_id) {
    if (await tableExists(db, 'analytics_sessions')) {
      const r = await db.prepare('SELECT COUNT(*) AS c FROM analytics_sessions WHERE restaurant_id=? AND substr(started_at,1,10)=?').get(visit.restaurant_id, runDate);
      bi.analyticsSessions = Number(r?.c || 0);
    }
    if (await tableExists(db, 'analytics_events')) {
      const r = await db.prepare('SELECT COUNT(*) AS c FROM analytics_events WHERE restaurant_id=? AND substr(occurred_at,1,10)=?').get(visit.restaurant_id, runDate);
      bi.analyticsEvents = Number(r?.c || 0);
    }
    if (await tableExists(db, 'sales_financial_snapshots')) {
      const r = await db.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(gross_amount),0) AS gross, COALESCE(SUM(cmv_amount),0) AS cmv FROM sales_financial_snapshots WHERE restaurant_id=? AND operational_date=?').get(visit.restaurant_id, runDate);
      bi.financialSnapshots = Number(r?.c || 0);
      bi.grossRevenue = roundMoney(r?.gross);
      bi.cmvAmount = roundMoney(r?.cmv);
    }
    if (await tableExists(db, 'waiter_sales_attributions')) {
      const r = await db.prepare('SELECT COUNT(*) AS c FROM waiter_sales_attributions WHERE restaurant_id=? AND substr(created_at,1,10)=?').get(visit.restaurant_id, runDate);
      bi.waiterAttributions = Number(r?.c || 0);
    }
    if (await tableExists(db, 'waiter_shifts')) {
      const r = await db.prepare('SELECT COUNT(*) AS c FROM waiter_shifts WHERE restaurant_id=? AND substr(started_at,1,10)=?').get(visit.restaurant_id, runDate);
      bi.waiterShifts = Number(r?.c || 0);
    }
    if (await tableExists(db, 'waiter_calls')) {
      const r = await db.prepare("SELECT COUNT(*) AS c FROM waiter_calls WHERE restaurant_id=? AND status='attended' AND substr(created_at,1,10)=?").get(visit.restaurant_id, runDate);
      bi.waiterCallsAttended = Number(r?.c || 0);
    }
    if (await tableExists(db, 'table_cleaning_logs')) {
      const r = await db.prepare("SELECT COUNT(*) AS cleaned FROM table_cleaning_logs WHERE restaurant_id=? AND status='completed' AND substr(started_at,1,10)=?").get(visit.restaurant_id, runDate);
      bi.cleaningRecorded = Number(r?.cleaned || 0);
    } else if (await tableExists(db, 'table_sessions')) {
      const r = await db.prepare('SELECT SUM(CASE WHEN cleaning_completed_at IS NOT NULL THEN 1 ELSE 0 END) AS cleaned FROM table_sessions WHERE restaurant_id=? AND substr(occupied_at,1,10)=?').get(visit.restaurant_id, runDate);
      bi.cleaningRecorded = Number(r?.cleaned || 0);
    }
  }

  // Avaliação de incidentes por etapa
  const findings = [];
  const recommendations = [];
  const addFinding = (stage, severity, code, title, detail, recommendation = null) => {
    findings.push({ stage, severity, code, title, detail });
    if (recommendation) {
      recommendations.push({
        priority: severity === 'CRITICO' ? 'ALTA' : (severity === 'ALERTA' ? 'MEDIA' : 'BAIXA'),
        stage,
        action: recommendation
      });
    }
  };

  if (visit?.status === 'failed') {
    addFinding(
      'Geral',
      'CRITICO',
      'visit_failed',
      'Visita encerrada com erro crítico',
      visit.error_message || `Visita interrompida na fase "${visit.phase || 'desconhecida'}".`,
      'Inspecionar os logs do user-booking e a telemetria HTTP da Etapa 5 para corrigir a falha.'
    );
  }

  // ------------------------------------------------------------------
  // ETAPA 1 — Reserva, Sinal & Pré-chegada
  // ------------------------------------------------------------------
  const stage1Items = [
    { label: 'Data / Horário da reserva', value: `${st.reservationDate || reservation?.reservation_date || runDate} ${st.reservationTime || reservation?.reservation_time || ''}`.trim() },
    { label: 'Pessoas', value: `${st.adults || reservation?.adults_count || 2} adulto(s)` },
    { label: 'Mesa reservada', value: visit?.table_code || 'N/A' },
    { label: 'Convidado pré-autorizado', value: st.guestName || 'Não informado' },
    { label: 'Status da reserva', value: reservation?.status || visit?.phase || 'N/A' },
    { label: 'Sinal (30%)', value: `${currencyCode} ${roundMoney(st.depositAmount ?? reservation?.deposit_amount ?? 0).toLocaleString('pt-BR')} (${depositPayment?.status || reservation?.deposit_status || 'n/a'})` }
  ];

  const dedicatedWaiterFee = (
    reservation?.dedicated_waiter_requested && Number(reservation?.dedicated_waiter_price || 0) > 0
  )
    ? roundMoney(reservation.dedicated_waiter_price)
    : (
      Array.isArray(st.checkoutSummary?.items)
        ? roundMoney(
            st.checkoutSummary.items
              .filter(it => String(it?.id || '').startsWith('dedicated-waiter-'))
              .reduce((s, it) => s + Number(it?.total_price ?? it?.unit_price ?? 0), 0)
          )
        : 0
    );

  if (isNoShowTest) {
    if (visit?.phase === 'no_show_verified') {
      addFinding(
        'Etapa 1',
        'OK',
        'no_show_released',
        'No-show detectado e mesa liberada',
        'A plataforma identificou a ausência do cliente dentro do prazo e liberou a mesa automaticamente.'
      );
    } else {
      addFinding(
        'Etapa 1',
        'CRITICO',
        'no_show_not_released',
        'No-show não foi liberado automaticamente',
        visit?.error_message || 'A reserva de teste permaneceu ativa após o prazo máximo de tolerância.',
        'Revisar a rotina runNoShowSweep e as configurações de tolerância de no-show do restaurante.'
      );
    }
  } else {
    if (Number(st.depositAmount || 0) > 0 && reservation && reservation.deposit_status && reservation.deposit_status !== 'paid') {
      addFinding(
        'Etapa 1',
        'CRITICO',
        'deposit_not_paid',
        'Sinal da reserva não consta como pago',
        `Esperado status "paid" para o sinal de ${currencyCode} ${roundMoney(st.depositAmount)}, mas está "${reservation.deposit_status}".`,
        'Verificar fluxo de confirmação/webhook do pagamento de sinal em /api/public/deposit-payments.'
      );
    }
    if (st.advanceDishName) {
      stage1Items.push({ label: 'Prato antecipado', value: st.advanceDishName });
    }
    if (dedicatedWaiterFee > 0) {
      stage1Items.push({
        label: 'Garçom Exclusivo',
        value: `${currencyCode} ${dedicatedWaiterFee.toLocaleString('pt-BR')} (solicitado)`
      });
    }
  }

  // ------------------------------------------------------------------
  // ETAPA 2 — Check-in, Salão & Garçom
  // ------------------------------------------------------------------
  const waiterName = st.waiterName || waiterCalls.find(c => c.waiter_name)?.waiter_name || null;
  const waiterCallDetails = waiterCalls.map(c => {
    const ackMin = diffMinutes(c.created_at, c.on_the_way_at);
    const attendMin = diffMinutes(c.created_at, c.attended_at);
    let callStatusLabel = c.status;
    if (c.status === 'pending' && c.on_the_way_at) callStatusLabel = 'Preso em "a caminho" (não chegou)';
    else if (c.status === 'pending') callStatusLabel = 'Não atendido (garçom não veio)';
    else if (c.status === 'attended') callStatusLabel = 'Atendido';

    return {
      id: c.id,
      status: c.status,
      statusLabel: callStatusLabel,
      waiterName: c.waiter_name || waiterName || 'N/A',
      createdAt: c.created_at || null,
      onTheWayAt: c.on_the_way_at || null,
      attendedAt: c.attended_at || null,
      ackMin,
      attendMin
    };
  });

  if (!isNoShowTest) {
    if (!waiterName) {
      addFinding(
        'Etapa 2',
        'ALERTA',
        'missing_waiter_assignment',
        'Mesa sem garçom atribuído',
        'Nenhum garçom foi vinculado à visita durante a operação no salão.',
        'Verificar se o waiter-agent está ativo e se o restaurante possui garçons cadastrados em waiters.'
      );
    }
    if (bookingIndex === 2 && !st.switchedTable) {
      addFinding(
        'Etapa 2',
        'ALERTA',
        'table_switch_not_performed',
        'Troca de mesa não executada na visita #2',
        'Não havia mesa livre para troca ou a operação /switch não foi concluída.',
        'Confirmar disponibilidade de mesas extras no restaurante para validar a troca de mesa.'
      );
    }

    for (const wc of waiterCallDetails) {
      if (wc.status === 'pending' && wc.onTheWayAt) {
        addFinding(
          'Etapa 2',
          'CRITICO',
          'waiter_stuck_on_the_way',
          'Garçom sinalizou "a caminho", mas não compareceu à mesa',
          `Chamado ${wc.id.slice(0, 8)} ficou pendente após confirmação de deslocamento (${wc.onTheWayAt}).`,
          'Verificar o atendimento no Terminal do Garçom e se o waiter-agent concluiu o /attend.'
        );
      } else if (wc.status === 'pending') {
        addFinding(
          'Etapa 2',
          'CRITICO',
          'waiter_call_unattended',
          'Garçom não veio (chamado não atendido)',
          `Chamado ${wc.id.slice(0, 8)} aberto em ${wc.createdAt || 'n/a'} permaneceu sem resposta até o encerramento.`,
          'Checar alertas sonoros/visuais no salão e disponibilidade do waiter-agent.'
        );
      } else if (wc.attendMin != null && wc.attendMin > slas.waiterAttendMin) {
        addFinding(
          'Etapa 2',
          'ALERTA',
          'waiter_call_slow',
          'Atraso no atendimento do garçom',
          `Chamado ${wc.id.slice(0, 8)} levou ${wc.attendMin} min para ser atendido (SLA: ${slas.waiterAttendMin} min).`,
          'Reduzir tempo de resposta do salão ou ajustar escala de garçons no horário de pico.'
        );
      }
      if (wc.ackMin != null && wc.ackMin > slas.waiterAckMin) {
        addFinding(
          'Etapa 2',
          'ALERTA',
          'waiter_ack_slow',
          'Demora para garçom sinalizar "a caminho"',
          `Chamado ${wc.id.slice(0, 8)} levou ${wc.ackMin} min até o garçom iniciar deslocamento (SLA: ${slas.waiterAckMin} min).`,
          'Revisar frequência do waiter-agent e alertas de novos chamados.'
        );
      }
    }
  }

  // ------------------------------------------------------------------
  // ETAPA 3 — Cozinha & KDS
  // ------------------------------------------------------------------
  const orderDetails = [];
  let calculatedItemsTotal = 0;

  // Avisos do Bar (bebidas lata/garrafa não prontas)
  const barNotices = [];
  if (await tableExists(db, 'kds_bar_notices') && orders.length > 0) {
    const orderIdList = orders.map(o => o.id).filter(Boolean);
    if (orderIdList.length) {
      const ph = orderIdList.map(() => '?').join(',');
      const hasItems = await tableExists(db, 'table_order_items');
      const hasProducts = await tableExists(db, 'products');
      const rawNotices = (hasItems && hasProducts)
        ? await db.prepare(`
            SELECT bn.*, p.name AS product_name
            FROM kds_bar_notices bn
            LEFT JOIN table_order_items oi ON oi.id = bn.order_item_id
            LEFT JOIN products p ON p.id = oi.product_id
            WHERE bn.order_id IN (${ph})
            ORDER BY bn.created_at ASC
          `).all(...orderIdList)
        : await db.prepare(`SELECT * FROM kds_bar_notices WHERE order_id IN (${ph}) ORDER BY created_at ASC`).all(...orderIdList);

      for (const n of rawNotices) {
        let outcomeLabel = n.status;
        if (n.status === 'pending_waiter') outcomeLabel = 'Pendente sem resposta do garçom';
        else if (n.status === 'customer_waiting') outcomeLabel = 'Cliente aceitou aguardar';
        else if (n.status === 'item_cancelled') outcomeLabel = 'Cancelada sem cobrança';
        else if (n.status === 'resolved') outcomeLabel = 'Resolvida / Entregue';

        barNotices.push({
          id: n.id,
          orderId: n.order_id,
          orderItemId: n.order_item_id || null,
          productName: n.product_name || 'Bebida',
          noticeType: n.notice_type,
          reasonLabel: n.reason_label,
          status: n.status,
          outcomeLabel,
          resolvedBy: n.resolved_by || null,
          createdAt: n.created_at || null
        });
      }
    }
  }

  for (const ord of orders) {
    const items = Array.isArray(ord.items) ? ord.items : [];
    const tasks = Array.isArray(ord.tasks) ? ord.tasks : [];
    const reworks = Array.isArray(ord.reworks) ? ord.reworks : [];

    const orderSubtotal = items
      .filter(it => it.status !== 'cancelled')
      .reduce((sum, it) => sum + Number(it.unit_price || 0) * Number(it.quantity || 1), 0);
    calculatedItemsTotal += orderSubtotal;

    const queueMin = diffMinutes(ord.created_at, ord.kitchen_started_at);
    const prepMin = diffMinutes(ord.kitchen_started_at, ord.kitchen_ready_at);
    const totalToDeliveryMin = diffMinutes(ord.created_at, ord.delivered_at);
    const targetMin = Number(ord.estimated_prep_time_min || 20);
    const reworkCount = Math.max(
      reworks.length,
      tasks.reduce((sum, t) => sum + Number(t.rework_count || 0), 0)
    );

    const itemsText = items.map(i => `${i.quantity || 1}x ${i.product_name || i.product_id}`).join(', ') || 'Sem itens';
    let deliveryState = 'Entregue na mesa';
    if (ord.has_delivered_at_col && !ord.delivered_at) {
      if (ord.status === 'ready') deliveryState = 'Parado no Passe (não entregue)';
      else deliveryState = `Não entregue pelo garçom (status: ${ord.status})`;
    } else if (!ord.has_delivered_at_col && ord.status !== 'delivered') {
      deliveryState = `Pendente (${ord.status})`;
    }

    orderDetails.push({
      id: ord.id,
      origin: ord.origin || 'tablet',
      status: ord.status,
      deliveryState,
      itemsText,
      targetMin,
      queueMin,
      prepMin,
      totalToDeliveryMin,
      deliveredAt: ord.delivered_at || null,
      deliveredBy: ord.delivered_by || null,
      reworkCount
    });

    if (!isNoShowTest && visit?.status === 'completed') {
      if (ord.has_delivered_at_col && !ord.delivered_at) {
        addFinding(
          'Etapa 3',
          'CRITICO',
          ord.status === 'ready' ? 'order_left_at_expo' : 'order_not_delivered',
          ord.status === 'ready' ? 'Prato liberado no Passe, mas não entregue na mesa' : 'Pedido não foi entregue antes do pagamento',
          `Pedido ${ord.id.slice(0, 8)} (${itemsText}) encerrou a visita sem confirmação de entrega pelo garçom.`,
          'Investigar gargalo entre Expedição (KDS) e entrega no salão (waiter-agent).'
        );
      }
      const hasBarNoticeHold = barNotices.some(
        bn => bn.orderId === ord.id && (bn.noticeType === 'chilling' || bn.noticeType === 'restocking')
      );
      if (ord.origin !== 'advance' && !hasBarNoticeHold && queueMin != null && queueMin > slas.kdsQueueMin) {
        addFinding(
          'Etapa 3',
          'ALERTA',
          'kds_queue_delay',
          'Demora na fila do KDS para iniciar preparo',
          `Pedido ${ord.id.slice(0, 8)} aguardou ${queueMin} min na fila antes de ir para preparo (SLA: ${slas.kdsQueueMin} min).`,
          'Revisar capacidade da praça e frequência de checagem do KDS.'
        );
      }
      if (prepMin != null && prepMin > targetMin + slas.dishToleranceMin) {
        addFinding(
          'Etapa 3',
          'ALERTA',
          'dish_prep_late',
          'Prato/bebida atrasado em relação ao tempo alvo',
          `Pedido ${ord.id.slice(0, 8)} (${itemsText}) levou ${prepMin} min de preparo (alvo: ${targetMin} min, tolerância: +${slas.dishToleranceMin} min).`,
          'Revisar carga da estação no KDS e causa do atraso pontual (a calibração do tempo alvo já ocorre automaticamente via pilha FIFO-10 com filtro de outliers).'
        );
      }
      if (reworkCount > 0) {
        const wasteCount = reworks.filter(r => Number(r.waste_occurred || 0) === 1).length;
        addFinding(
          'Etapa 3',
          'ALERTA',
          'kds_rework_detected',
          'Retrabalho registrado no KDS',
          `Pedido ${ord.id.slice(0, 8)} teve ${reworkCount} retrabalho(s)${wasteCount > 0 ? ` (${wasteCount} com desperdício)` : ''}.`,
          'Analisar os motivos em kds_rework_logs para reduzir perdas e atrasos.'
        );
      }
    }
  }

  if (!isNoShowTest && st.drinksFallbackUsed) {
    addFinding(
      'Etapa 3',
      'ALERTA',
      'drinks_fallback_used',
      'Cardápio sem bebidas disponíveis (fallback utilizado)',
      'Não foram encontradas bebidas ativas no cardápio; o agente usou pratos como alternativa.',
      'Cadastrar ou reativar bebidas no cardápio deste restaurante.'
    );
  }

  for (const bn of barNotices) {
    if (bn.status === 'pending_waiter') {
      addFinding(
        'Etapa 3',
        'ALERTA',
        'bar_notice_unanswered',
        'Aviso do Bar sobre bebida não foi respondido pelo garçom',
        `${bn.productName} (${bn.reasonLabel}) permaneceu aguardando retorno do garçom até o fechamento.`,
        'Revisar o alerta sonoro/visual de avisos do Bar no Terminal do Garçom.'
      );
    }
  }

  // Pontos de calibração automática de tempo de preparo (FIFO-10)
  const prepTimeCalibrations = [];
  if (orders.length > 0) {
    const orderIdList = orders.map(o => o.id).filter(Boolean);
    const hasSamplesTable = await tableExists(db, 'product_prep_time_samples');
    let sampleRows = [];
    if (hasSamplesTable && orderIdList.length) {
      const ph = orderIdList.map(() => '?').join(',');
      sampleRows = await db.prepare(`
        SELECT order_id, order_item_id, product_id, elapsed_min, measured_from, is_outlier, rejection_reason, created_at
        FROM product_prep_time_samples
        WHERE order_id IN (${ph})
        ORDER BY created_at ASC
      `).all(...orderIdList);
    }

    const sampledItemIds = new Set(sampleRows.map(s => s.order_item_id).filter(Boolean));
    const itemNameById = new Map();
    const productIdsNeeded = new Set(sampleRows.map(s => s.product_id).filter(Boolean));
    const excludedCandidates = [];

    for (const ord of orders) {
      const items = Array.isArray(ord.items) ? ord.items : [];
      const reworks = Array.isArray(ord.reworks) ? ord.reworks : [];
      for (const it of items) {
        if (it?.id && it?.product_name) itemNameById.set(it.id, it.product_name);
        if (sampledItemIds.has(it.id)) continue;
        const matchedBar = barNotices.find(bn => bn.orderId === ord.id && bn.orderItemId && bn.orderItemId === it.id);
        const matchedRework = reworks.find(rw => rw.order_item_id === it.id);
        if (matchedBar || matchedRework) {
          if (it.product_id) productIdsNeeded.add(it.product_id);
          excludedCandidates.push({
            orderId: ord.id,
            orderItemId: it.id,
            productId: it.product_id || null,
            productName: it.product_name || matchedBar?.productName || it.product_id || 'Item',
            outcome: matchedBar ? 'bar_notice_excluded' : 'rework_excluded',
            outcomeLabel: matchedBar ? 'Excluído (Aviso Bar)' : 'Excluído (Retrabalho)',
            rejectionReason: matchedBar
              ? `Aviso do Bar (${matchedBar.reasonLabel})`
              : `Retrabalho registrado (${matchedRework.reason || 'ajuste'})`
          });
        }
      }
    }

    const productMetaById = new Map();
    const fifoValidCountByProd = new Map();
    const prodIdList = [...productIdsNeeded];
    if (prodIdList.length && await tableExists(db, 'products')) {
      const prodCols = await getTableColumns(db, 'products');
      const selectCols = ['id', 'name', 'preparation_time_target_min'];
      if (prodCols.has('prep_time_initial_min')) selectCols.push('prep_time_initial_min');
      if (prodCols.has('prep_time_calibrated_min')) selectCols.push('prep_time_calibrated_min');
      if (prodCols.has('prep_time_samples_count')) selectCols.push('prep_time_samples_count');
      const ph = prodIdList.map(() => '?').join(',');
      const prodRows = await db.prepare(`SELECT ${selectCols.join(', ')} FROM products WHERE id IN (${ph})`).all(...prodIdList);
      for (const pr of prodRows) {
        productMetaById.set(pr.id, pr);
      }
      if (hasSamplesTable) {
        const cntRows = await db.prepare(`
          SELECT product_id, COUNT(*) AS valid_cnt
          FROM product_prep_time_samples
          WHERE product_id IN (${ph}) AND is_outlier = 0
          GROUP BY product_id
        `).all(...prodIdList);
        for (const cr of cntRows) {
          fifoValidCountByProd.set(cr.product_id, Math.min(10, Number(cr.valid_cnt || 0)));
        }
      }
    }

    for (const s of sampleRows) {
      const meta = productMetaById.get(s.product_id) || {};
      const isOutlier = Number(s.is_outlier || 0) === 1;
      const totalSamplesCount = meta.prep_time_samples_count != null ? Number(meta.prep_time_samples_count) : null;
      const fifoCount = fifoValidCountByProd.has(s.product_id)
        ? fifoValidCountByProd.get(s.product_id)
        : (totalSamplesCount != null ? Math.min(10, totalSamplesCount) : 0);
      prepTimeCalibrations.push({
        orderId: s.order_id,
        orderItemId: s.order_item_id || null,
        productId: s.product_id,
        productName: meta.name || itemNameById.get(s.order_item_id) || s.product_id,
        outcome: isOutlier ? 'outlier_rejected' : 'calibrated',
        outcomeLabel: isOutlier ? 'Outlier descartado' : 'Calibrado (FIFO-10)',
        elapsedMin: roundMoney(s.elapsed_min),
        measuredFrom: s.measured_from || 'started_at',
        rejectionReason: s.rejection_reason || null,
        initialMin: meta.prep_time_initial_min != null ? Number(meta.prep_time_initial_min) : null,
        calibratedMin: meta.prep_time_calibrated_min != null ? roundMoney(meta.prep_time_calibrated_min) : null,
        targetMin: meta.preparation_time_target_min != null ? Number(meta.preparation_time_target_min) : null,
        fifoCount,
        totalSamplesCount
      });
    }

    for (const ex of excludedCandidates) {
      const meta = ex.productId ? (productMetaById.get(ex.productId) || {}) : {};
      const totalSamplesCount = meta.prep_time_samples_count != null ? Number(meta.prep_time_samples_count) : null;
      const fifoCount = (ex.productId && fifoValidCountByProd.has(ex.productId))
        ? fifoValidCountByProd.get(ex.productId)
        : (totalSamplesCount != null ? Math.min(10, totalSamplesCount) : 0);
      prepTimeCalibrations.push({
        orderId: ex.orderId,
        orderItemId: ex.orderItemId,
        productId: ex.productId,
        productName: meta.name || ex.productName,
        outcome: ex.outcome,
        outcomeLabel: ex.outcomeLabel,
        elapsedMin: null,
        measuredFrom: null,
        rejectionReason: ex.rejectionReason,
        initialMin: meta.prep_time_initial_min != null ? Number(meta.prep_time_initial_min) : null,
        calibratedMin: meta.prep_time_calibrated_min != null ? roundMoney(meta.prep_time_calibrated_min) : null,
        targetMin: meta.preparation_time_target_min != null ? Number(meta.preparation_time_target_min) : null,
        fifoCount,
        totalSamplesCount
      });
    }
  }

  // ------------------------------------------------------------------
  // ETAPA 4 — Conta, Pagamento & Conferência Financeira
  // ------------------------------------------------------------------
  // Pagamentos parciais confirmados e transferência de titularidade (guardados por tableExists)
  let partialPaidTotal = 0;
  let partialTipsTotal = 0;
  let partialPaymentsCount = 0;
  if (visit?.restaurant_id && await tableExists(db, 'table_partial_payments')) {
    const ppRows = visit.reservation_id
      ? await db.prepare("SELECT amount, tip_amount FROM table_partial_payments WHERE restaurant_id=? AND reservation_id=? AND status='confirmed'").all(visit.restaurant_id, visit.reservation_id)
      : [];
    for (const pp of ppRows) {
      partialPaidTotal += Number(pp.amount || 0);
      partialTipsTotal += Number(pp.tip_amount || 0);
      partialPaymentsCount += 1;
    }
  }
  partialPaidTotal = roundMoney(partialPaidTotal);
  partialTipsTotal = roundMoney(partialTipsTotal);

  let ownershipTransfer = null;
  if (visit?.reservation_id && await tableExists(db, 'reservation_ownership_transfers')) {
    ownershipTransfer = await db.prepare(`
      SELECT from_customer_name, to_customer_name, status, deposit_handling, deposit_applied_amount, owner_paid_amount, group_assumes_all
      FROM reservation_ownership_transfers
      WHERE reservation_id=? AND status IN ('accepted','pending')
      ORDER BY CASE WHEN status='accepted' THEN 0 ELSE 1 END, created_at DESC
      LIMIT 1
    `).get(visit.reservation_id) || null;
  }

  const expectedItemsTotal = roundMoney(calculatedItemsTotal);
  const expectedBillTotal = roundMoney(expectedItemsTotal + dedicatedWaiterFee);
  const summaryTotal = roundMoney(st.checkoutSummary?.total_amount ?? tablePayment?.total_amount ?? expectedBillTotal);
  const depositPaid = roundMoney(st.checkoutSummary?.deposit_paid_amount ?? (reservation?.deposit_status === 'paid' ? st.depositAmount : 0));
  const netExpected = roundMoney(Math.max(0, summaryTotal - depositPaid - partialPaidTotal));
  const tipAmount = roundMoney(tablePayment?.tip_amount ?? Math.round(summaryTotal * 0.10));
  const paidTotal = roundMoney(tablePayment?.total_amount ?? st.checkoutSummary?.total_amount ?? 0);
  const payersCount = Number(tablePayment?.payers_count ?? (bookingIndex === 1 ? 2 : 1));
  const visitDurationMin = diffMinutes(visit?.started_at, visit?.completed_at || now.toISOString());

  const restTimezone = restaurant?.timezone || (currencyCode === 'BRL' ? 'America/Sao_Paulo' : 'America/Asuncion');
  const checkInAt = tableSession?.occupied_at || st.checkInAt || null;
  const checkOutAt = tableSession?.departed_at || tablePayment?.created_at || (visit?.status === 'completed' ? visit?.completed_at : null) || null;
  const checkInTimeFormatted = formatLocalDateTime(checkInAt, restTimezone);
  const checkOutTimeFormatted = formatLocalDateTime(checkOutAt, restTimezone);
  const tableDurationMin = diffMinutes(checkInAt, checkOutAt);
  const revenuePerHour = (tableDurationMin != null && tableDurationMin > 0 && paidTotal > 0)
    ? roundMoney(paidTotal / (tableDurationMin / 60))
    : null;

  if (!isNoShowTest && visit?.status === 'completed') {
    if (expectedBillTotal > 0 && Math.abs(summaryTotal - expectedBillTotal) > 1) {
      const expectedDetail = dedicatedWaiterFee > 0
        ? `Itens (${currencyCode} ${expectedItemsTotal}) + Garçom Exclusivo (${currencyCode} ${dedicatedWaiterFee}) = ${currencyCode} ${expectedBillTotal}`
        : `Soma dos itens: ${currencyCode} ${expectedItemsTotal}`;
      addFinding(
        'Etapa 4',
        'CRITICO',
        'bill_items_divergence',
        'Divergência entre itens pedidos e total da conta',
        `${expectedDetail} vs Checkout Summary: ${currencyCode} ${summaryTotal}.`,
        'Auditar o cálculo de /checkout-summary para garantir que todos os pedidos ativos, serviços contratados e cancelados são considerados corretamente.'
      );
    }
    if (tablePayment && Math.abs(paidTotal - summaryTotal) > 1) {
      addFinding(
        'Etapa 4',
        'CRITICO',
        'payment_total_divergence',
        'Divergência entre total da conta e valor registrado em table_payments',
        `Checkout Summary: ${currencyCode} ${summaryTotal} vs table_payments: ${currencyCode} ${paidTotal}.`,
        'Revisar persistência do pagamento em /checkout-complete.'
      );
    }
    if (visitDurationMin != null && visitDurationMin > 135) {
      addFinding(
        'Etapa 4',
        'ALERTA',
        'visit_duration_high',
        'Duração total da visita acima do previsto',
        `A visita levou ${visitDurationMin} min (previsto: ~90 min).`,
        'Verificar gargalos de espera entre rodadas, preparo e fechamento da conta.'
      );
    }
  }

  // ------------------------------------------------------------------
  // ETAPA 5 — API, Sondas de Segurança & BI
  // ------------------------------------------------------------------
  const apiTelemetry = st.apiTelemetry || { totalRequests: 0, failedRequests: 0, slowRequests: 0, maxLatencyMs: 0, anomalies: [] };
  const apiAnomalies = Array.isArray(apiTelemetry.anomalies) ? apiTelemetry.anomalies : [];
  if (apiTelemetry.failedRequests > 0) {
    addFinding(
      'Etapa 5',
      'CRITICO',
      'api_errors_detected',
      `Erros HTTP detectados durante a visita (${apiTelemetry.failedRequests})`,
      apiAnomalies.filter(a => !a.ok).slice(0, 3).map(a => `${a.method} ${a.path} -> HTTP ${a.status}`).join(' | ') || 'Falhas de requisição durante a jornada.',
      'Corrigir endpoints que retornaram erro inesperado (4xx/5xx) durante o fluxo normal do cliente.'
    );
  }
  const isReadMethod = (m) => ['GET', 'HEAD'].includes(String(m || 'GET').toUpperCase());
  const slowAnomalies = apiAnomalies.filter(a => {
    const dur = Number(a?.durationMs || 0);
    if (dur <= 0) return false;
    const limit = isReadMethod(a?.method) ? slas.apiSlowReadMs : slas.apiSlowWriteMs;
    return dur > limit;
  });
  const effectiveSlowCount = apiAnomalies.length > 0
    ? slowAnomalies.length
    : Number(apiTelemetry.slowRequests || 0);
  if (effectiveSlowCount > 0) {
    const slowest = slowAnomalies.sort((a, b) => Number(b?.durationMs || 0) - Number(a?.durationMs || 0))[0]
      || [...apiAnomalies].sort((a, b) => Number(b?.durationMs || 0) - Number(a?.durationMs || 0))[0]
      || null;
    const slowestRoute = slowest?.path ? `${String(slowest.method || 'GET').toUpperCase()} ${slowest.path}` : null;

    // Decomposição via Server-Timing (servidor x banco x rede/cold start), quando disponível
    let breakdown = '';
    let recommendation = 'Investigar consultas SQL/índices nos endpoints mais lentos.';
    const withTiming = slowAnomalies.filter(a => a?.serverMs != null);
    if (slowest?.serverMs != null) {
      const total = Number(slowest.durationMs || 0);
      const server = Number(slowest.serverMs || 0);
      const dbMs = Number(slowest.dbMs || 0);
      const network = Math.max(0, total - server);
      breakdown = ` Decomposição: servidor ${server}ms (banco ${dbMs}ms em ${slowest.dbQueries ?? '?'} consultas) + rede/fila ${network}ms${slowest.coldStart ? ' | COLD START' : ''}.`;
    }
    if (withTiming.length > 0) {
      const coldCount = withTiming.filter(a => a.coldStart).length;
      const sum = (k) => withTiming.reduce((s, a) => s + Number(a[k] || 0), 0);
      const totalSum = sum('durationMs');
      const serverSum = sum('serverMs');
      const dbSum = sum('dbMs');
      const networkSum = Math.max(0, totalSum - serverSum);
      const avgQueries = Math.round(sum('dbQueries') / withTiming.length);
      if (coldCount >= Math.ceil(withTiming.length / 2)) {
        recommendation = `Latência dominada por cold start da função serverless (${coldCount}/${withTiming.length} requisições lentas). Avaliar warm-up periódico ou reduzir o bundle/inicialização.`;
      } else if (dbSum >= serverSum * 0.6 && dbSum >= networkSum) {
        recommendation = avgQueries >= 12
          ? `Latência dominada pelo banco (${avgQueries} consultas/req em média): reduzir round-trips sequenciais (agrupar em batch/Promise.all) e verificar região do Turso vs. Vercel (gru1).`
          : 'Latência dominada pelo banco com poucas consultas: verificar planos de execução/índices (EXPLAIN QUERY PLAN) e região do Turso vs. Vercel (gru1).';
      } else if (networkSum > serverSum) {
        recommendation = 'Latência dominada por rede/fila (tempo fora do servidor): verificar região do agente/cron vs. Vercel e concorrência de execuções simultâneas.';
      } else {
        recommendation = 'Latência dominada por processamento no servidor fora do banco: perfilar o handler e mover tarefas não-críticas para background.';
      }
    }
    addFinding(
      'Etapa 5',
      'ALERTA',
      'api_latency_slow',
      `Requisições lentas acima do SLA (GET >${slas.apiSlowReadMs}ms / escrita >${slas.apiSlowWriteMs}ms) (${effectiveSlowCount})`,
      slowestRoute
        ? `Latência máxima registrada: ${apiTelemetry.maxLatencyMs}ms (${slowestRoute}).${breakdown}`
        : `Latência máxima registrada: ${apiTelemetry.maxLatencyMs}ms.${breakdown}`,
      recommendation
    );
  }

  const normalizedProbes = probes.map(p => ({
    probeKey: p.probeKey || p.probe_key,
    expectedOutcome: p.expectedOutcome || p.expected_outcome,
    actualHttpStatus: p.actualHttpStatus ?? p.actual_http_status ?? null,
    verdict: p.verdict || 'unknown',
    excerpt: p.responseExcerpt || p.response_excerpt || ''
  }));

  for (const p of normalizedProbes) {
    if (p.verdict === 'bug_exposed') {
      addFinding(
        'Etapa 5',
        'CRITICO',
        `probe_${p.probeKey}`,
        `Falha de segurança/regra exposta: ${p.probeKey}`,
        `Esperado "${p.expectedOutcome}", mas o servidor respondeu HTTP ${p.actualHttpStatus}.`,
        `Corrigir validação/autorização da regra "${p.probeKey}" imediatamente.`
      );
    } else if (p.verdict === 'unexpected_error') {
      addFinding(
        'Etapa 5',
        'ALERTA',
        `probe_${p.probeKey}`,
        `Resposta inesperada na sonda: ${p.probeKey}`,
        `Esperado "${p.expectedOutcome}", obtido HTTP ${p.actualHttpStatus}.`,
        `Revisar tratamento de erro da sonda "${p.probeKey}".`
      );
    }
  }

  // Auditoria de Avaliações (0–5 FIFO-10)
  const ratingsAudit = [];
  if (visit?.restaurant_id && await tableExists(db, 'rating_samples')) {
    const visitKey = visit.reservation_id ? `res:${visit.reservation_id}` : null;
    const samples = visitKey
      ? await db.prepare('SELECT target_type, target_id, score, waiter_id FROM rating_samples WHERE visit_key=? ORDER BY created_at ASC').all(visitKey)
      : (visit.reservation_id
        ? await db.prepare('SELECT target_type, target_id, score, waiter_id FROM rating_samples WHERE reservation_id=? ORDER BY created_at ASC').all(visit.reservation_id)
        : []);

    const prodNameMap = new Map();
    if (samples.some(s => s.target_type === 'product') && await tableExists(db, 'products')) {
      const pIds = [...new Set(samples.filter(s => s.target_type === 'product').map(s => s.target_id))];
      if (pIds.length) {
        const ph = pIds.map(() => '?').join(',');
        const pRows = await db.prepare(`SELECT id, name FROM products WHERE id IN (${ph})`).all(...pIds);
        for (const pr of pRows) prodNameMap.set(pr.id, pr.name);
      }
    }

    for (const s of samples) {
      const check = await verifyFifoIntegrityForTarget(db, { targetType: s.target_type, targetId: s.target_id });
      const label = s.target_type === 'restaurant'
        ? 'Restaurante'
        : (s.target_type === 'service' ? 'Atendimento' : (prodNameMap.get(s.target_id) || s.target_id.slice(0, 8)));
      ratingsAudit.push({
        targetType: s.target_type,
        targetId: s.target_id,
        label,
        scoreSent: Number(s.score),
        fifoAvg: check.storedAvg,
        expectedAvg: check.expectedAvg,
        fifoCount: check.fifoCount,
        totalCount: check.totalCount,
        bandLabel: check.band?.label || 'N/A',
        ok: check.ok
      });
      if (!check.ok) {
        addFinding(
          'Etapa 5',
          'CRITICO',
          'rating_fifo_mismatch',
          `Divergência na média FIFO-10 (${label})`,
          `Gravado ${check.storedAvg} (${check.fifoCount} itens) vs esperado ${check.expectedAvg} (${check.expectedCount} itens).`,
          'Recalcular rating_aggregates e revisar verifyFifoIntegrityForTarget.'
        );
      }
    }
  }

  // Resumo do Índice de Atividade & Pontos do Cliente nesta visita
  const activityPoints = await getVisitActivitySummary(db, {
    customerId: reservation?.customer_id || null,
    reservationId: visit?.reservation_id || null,
    restaurantId: visit?.restaurant_id || null,
    runDate,
    now
  });

  if (!isNoShowTest && visit?.status === 'completed') {
    if (bi.analyticsEvents === 0) {
      addFinding(
        'Etapa 5',
        'ALERTA',
        'bi_missing_analytics_events',
        'Nenhum evento digital registrado no BI',
        'A tabela analytics_events não recebeu eventos para este restaurante na data.',
        'Verificar ingestão de /api/analytics/events.'
      );
    }
    if (bi.financialSnapshots === 0) {
      addFinding(
        'Etapa 5',
        'ALERTA',
        'bi_missing_financial_snapshot',
        'Snapshot financeiro não gravado no BI',
        'A venda concluída não apareceu em sales_financial_snapshots.',
        'Conferir syncOrderFinancialSnapshot e applyTablePaymentToSnapshots.'
      );
    }
    if (bi.financialSnapshots > 0 && bi.grossRevenue > 0 && bi.cmvAmount <= 0) {
      addFinding(
        'Etapa 5',
        'ALERTA',
        'bi_missing_cmv',
        'CMV zerado no snapshot financeiro',
        'Produtos vendidos estão sem manual_unit_cost ou ficha técnica preenchida.',
        'Preencher custo unitário ou receita dos pratos vendidos para cálculo de margem.'
      );
    }
  }

  const criticalCount = findings.filter(f => f.severity === 'CRITICO').length;
  const warningCount = findings.filter(f => f.severity === 'ALERTA').length;
  const overallSeverity = (criticalCount > 0 || visit?.status === 'failed')
    ? 'CRITICO'
    : (warningCount > 0 ? 'ALERTA' : 'OK');

  if (!recommendations.length) {
    recommendations.push({
      priority: 'BAIXA',
      stage: 'Geral',
      action: 'Nenhuma anomalia encontrada. Manter monitoramento contínuo nas próximas visitas.'
    });
  }

  const fileName = buildVisitReportFileName({
    runDate,
    restaurantSlug: visit?.restaurant_slug || restaurant?.slug || 'restaurante',
    bookingIndex,
    overallSeverity
  });

  const rawTraces = await getAgentTracesForVisit(db, {
    visitId: visit?.id || null,
    restaurantId: visit?.restaurant_id || null,
    reservationId: visit?.reservation_id || null,
    runDate
  });
  const byAgent = {};
  const byClassification = {
    PROPOSITAL: 0,
    FALHA_SIMULADA: 0,
    OK: 0,
    ERRO_REAL: 0
  };
  const agentTimeline = rawTraces.map(tr => {
    const agent = tr.agent_name || 'agent';
    const cls = byClassification[tr.classification] != null ? tr.classification : 'OK';
    byAgent[agent] = (byAgent[agent] || 0) + 1;
    byClassification[cls] = (byClassification[cls] || 0) + 1;
    return {
      timeLocal: formatLocalTimeOnly(tr.occurred_at, restTimezone),
      occurredAt: tr.occurred_at,
      agentName: agent,
      classification: cls,
      actionName: tr.action_name,
      routeInfo: tr.route_info || null,
      httpStatus: tr.http_status ?? null,
      durationMs: tr.duration_ms ?? null,
      detail: tr.detail || null
    };
  });

  return {
    generatedAt: now.toISOString(),
    runDate,
    visitId: visit?.id || null,
    bookingIndex,
    bookingType,
    visitOutcome: visit?.status || 'completed',
    visitPhase: visit?.phase || 'completed',
    overallSeverity,
    errorsCount: criticalCount,
    warningsCount: warningCount,
    fileName,
    restaurant: {
      id: visit?.restaurant_id || restaurant?.id || null,
      slug: visit?.restaurant_slug || restaurant?.slug || null,
      name: visit?.restaurant_name || restaurant?.name || visit?.restaurant_slug || 'Restaurante',
      city: restaurant?.city || null,
      currencyCode
    },
    customer: {
      name: reservation?.customer_name || visit?.user_email || 'Cliente',
      email: visit?.user_email || reservation?.customer_email || null,
      tableCode: visit?.table_code || null,
      waiterName
    },
    financial: {
      currencyCode,
      expectedItemsTotal,
      dedicatedWaiterFee,
      expectedBillTotal,
      summaryTotal,
      depositPaid,
      netExpected,
      tipAmount,
      paidTotal,
      payersCount,
      visitDurationMin,
      tableDurationMin,
      revenuePerHour
    },
    slas,
    findings,
    recommendations,
    stages: {
      stage1: { title: 'Etapa 1 - Reserva, Sinal e Pré-chegada', items: stage1Items },
      stage2: {
        title: 'Etapa 2 - Check-in, Salão e Garçom',
        waiterName: waiterName || 'Não atribuído',
        shiftStatus: waiterShift ? (waiterShift.ended_at ? `Encerrado (${waiterShift.worked_minutes || 0} min)` : 'Aberto') : 'Não registrado',
        switchedTable: Boolean(st.switchedTable),
        checkInAt,
        checkOutAt,
        checkInTimeFormatted,
        checkOutTimeFormatted,
        tableDurationMin,
        revenuePerHour,
        ownershipTransfer,
        calls: waiterCallDetails
      },
      stage3: {
        title: 'Etapa 3 - Cozinha e KDS (Pedidos e Tempos)',
        plannedDishes: Number(visit?.planned_dishes || 0),
        plannedDrinks: Number(visit?.planned_drinks || 0),
        orderedDishes: Number(visit?.ordered_dishes || 0),
        orderedDrinks: Number(visit?.ordered_drinks || 0),
        drinksFallbackUsed: Boolean(st.drinksFallbackUsed),
        orders: orderDetails,
        barNotices,
        prepTimeCalibrations
      },
      stage4: {
        title: 'Etapa 4 - Conta, Pagamento e Conferência Financeira',
        currencyCode,
        expectedItemsTotal,
        dedicatedWaiterFee,
        expectedBillTotal,
        summaryTotal,
        depositPaid,
        partialPaidTotal,
        partialTipsTotal,
        partialPaymentsCount,
        netExpected,
        tipAmount,
        paidTotal,
        payersCount,
        visitDurationMin
      },
      stage5: {
        title: 'Etapa 5 - Auditoria Técnica, API, Segurança e BI',
        apiTelemetry: {
          totalRequests: Number(apiTelemetry.totalRequests || 0),
          failedRequests: Number(apiTelemetry.failedRequests || 0),
          slowRequests: Number(apiTelemetry.slowRequests || 0),
          maxLatencyMs: Number(apiTelemetry.maxLatencyMs || 0),
          anomalies: apiAnomalies.slice(0, 12)
        },
        probes: normalizedProbes,
        bi,
        ratingsAudit,
        activityPoints
      },
      stage6: {
        title: 'Etapa 6 - Ações Recomendadas',
        recommendations
      }
    },
    agentTracking: {
      summary: {
        total: agentTimeline.length,
        byAgent,
        byClassification
      },
      timeline: agentTimeline
    }
  };
}
