import { randomInt } from 'node:crypto';
import { createDatabase } from '../../db-adapter.js';
import { recordAgentTrace } from './agent-trace.js';
import { evaluateAgentGate } from './agent-control.js';
import {
  findEligibleStaffRestaurants,
  getAsuncionDateTimeParts,
  isWithinStaffOperatingHours,
  normalizeBaseUrl,
  parseTimestampMs,
  staffApiRequest
} from './staff-scope.js';

export const DEFAULT_KDS_BASE_URL = 'https://restaurante-eight-kappa.vercel.app';
export const DEFAULT_KDS_MIN_PREP_MIN = 3;
export const DEFAULT_KDS_MAX_PREP_MIN = 12;
export const BAR_NOTICE_TYPES = ['chilling', 'restocking', 'suggest_swap'];

const CANNED_OR_BOTTLED_RE = /\b(lata|garrafa|350\s?ml|473\s?ml|500\s?ml|600\s?ml|750\s?ml|1\s?l|coca|guaran[aá]|fanta|sprite|t[oô]nica|soda|[aá]gua|cerveja|vinho|espumante|red\s?bull|monster|refrigerante|ginger)\b/i;
const PREPARED_DRINK_RE = /\b(chopp|suco|caf[eé]|coquetel|caipirinha|drink|espresso|cappuccino|drink)\b/i;

export function isCannedOrBottledDrink(taskOrName, item = null) {
  const name = typeof taskOrName === 'string'
    ? taskOrName
    : String(taskOrName?.task_name || item?.product_name || '');
  const norm = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (CANNED_OR_BOTTLED_RE.test(norm) || CANNED_OR_BOTTLED_RE.test(name.toLowerCase())) {
    return true;
  }
  const stationCode = typeof taskOrName === 'object' ? String(taskOrName?.station_code || '') : '';
  const isBev = stationCode === 'bar' || Boolean(item?.is_beverage) || item?.course === 'beverage';
  if (isBev && !PREPARED_DRINK_RE.test(norm)) {
    return true;
  }
  return false;
}

function parseReservationAsuncionMinutes(dateStr, timeStr) {
  const dMatch = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tMatch = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!dMatch || !tMatch) return null;
  return Math.floor(
    Date.UTC(Number(dMatch[1]), Number(dMatch[2]) - 1, Number(dMatch[3]), Number(tMatch[1]), Number(tMatch[2])) / 60000
  );
}

export function decideKdsAgentTaskAction(ticket, task, {
  now = new Date(),
  minPrepMinutes = DEFAULT_KDS_MIN_PREP_MIN,
  maxPrepMinutes = DEFAULT_KDS_MAX_PREP_MIN,
  simulateFaults = false,
  reworkAlreadyTriggered = false,
  bookingIndex = null
} = {}) {
  if (!task || !task.id) return { action: 'noop', reason: 'missing_task' };
  const status = String(task.status || '').trim();

  if (status === 'queued') {
    if (ticket?.origin === 'advance') {
      const resStatus = String(ticket?.reservation_status || '').trim();
      if (resStatus === 'on_the_way' || resStatus === 'checked_in') {
        return { action: 'start', reason: `reservation_${resStatus}` };
      }

      if (ticket?.reservation_date && ticket?.reservation_time) {
        const local = getAsuncionDateTimeParts(now);
        const nowLocalMin = parseReservationAsuncionMinutes(local.dateKey, local.timeStr);
        const resLocalMin = parseReservationAsuncionMinutes(ticket.reservation_date, ticket.reservation_time);
        const prepLeadMin = Math.max(15, Number(ticket.estimated_prep_time_min || 20));
        if (nowLocalMin !== null && resLocalMin !== null && (resLocalMin - nowLocalMin) <= prepLeadMin) {
          return {
            action: 'start',
            reason: 'within_prep_window',
            minutesUntilReservation: resLocalMin - nowLocalMin
          };
        }
      }

      return { action: 'wait', reason: 'awaiting_on_the_way_or_prep_window' };
    }

    return { action: 'start', reason: 'tablet_order_queued' };
  }

  if (status === 'preparing') {
    const startMs = parseTimestampMs(task.started_at || ticket?.kitchen_started_at);
    const elapsedMin = Number.isFinite(startMs)
      ? Math.max(0, (now.getTime() - startMs) / 60000)
      : 0;

    const target = Number(ticket?.estimated_prep_time_min || 12);
    let requiredMin = Math.min(maxPrepMinutes, Math.max(minPrepMinutes, Math.round(target * 0.5)));

    // Se há aviso do Bar aguardando retorno do garçom junto à mesa, segura o item no Bar
    if (task.bar_notice?.status === 'pending_waiter' && elapsedMin < requiredMin + 12) {
      return {
        action: 'wait',
        reason: 'awaiting_waiter_bar_notice_alignment',
        elapsedMin: Math.round(elapsedMin * 100) / 100,
        requiredMin: requiredMin + 12
      };
    }

    // Modo opcional de falhas simuladas: força retrabalho na 1ª tarefa da visita #1 e atraso artificial
    if (simulateFaults && (bookingIndex === 1 || bookingIndex === null) && !reworkAlreadyTriggered && Number(task.rework_count || 0) === 0) {
      return {
        action: 'rework',
        reason: 'simulated_fault_rework',
        elapsedMin: Math.round(elapsedMin * 100) / 100,
        requiredMin
      };
    }

    if (simulateFaults && (bookingIndex === 1 || bookingIndex === null) && Number(task.rework_count || 0) > 0) {
      requiredMin += 20;
    }

    if (elapsedMin >= requiredMin) {
      return {
        action: 'complete',
        reason: 'prep_time_elapsed',
        elapsedMin: Math.round(elapsedMin * 100) / 100,
        requiredMin
      };
    }

    return {
      action: 'wait',
      reason: simulateFaults && (bookingIndex === 1 || bookingIndex === null) ? 'simulated_prep_delay' : 'preparing_in_progress',
      elapsedMin: Math.round(elapsedMin * 100) / 100,
      requiredMin
    };
  }

  return { action: 'noop', reason: `status_${status || 'unknown'}` };
}

export async function runKdsAgentJob(options = {}) {
  const {
    db: providedDb = null,
    now = new Date(),
    dateKey: providedDateKey = null,
    executionId = null,
    dryRun = false,
    force = false,
    ignoreWindow = false,
    simulateFaults = process.env.KDS_AGENT_SIMULATE_FAULTS === 'true',
    simulateBarNotices = process.env.KDS_AGENT_BAR_NOTICES !== 'false',
    barNoticeProbability = simulateFaults ? 1 : 0.25,
    baseUrl: rawBaseUrl = process.env.KDS_AGENT_BASE_URL || process.env.USER_BOOKING_BASE_URL || DEFAULT_KDS_BASE_URL,
    restaurantIds = null,
    fetchFn = globalThis.fetch,
    timeoutMs = 12000
  } = options;

  const baseUrl = normalizeBaseUrl(rawBaseUrl, DEFAULT_KDS_BASE_URL);
  const localParts = getAsuncionDateTimeParts(now);
  const dateKey = providedDateKey || localParts.dateKey;

  if (!force && !ignoreWindow && !isWithinStaffOperatingHours(now)) {
    return {
      action: 'idle',
      reason: 'outside_operating_hours',
      dateKey,
      localTime: localParts.timeStr,
      restaurantsChecked: 0,
      message: 'Fora da janela operacional da cozinha (19:00–01:00 America/Asuncion).'
    };
  }

  const db = providedDb || await createDatabase();
  const eligibleRestaurants = await findEligibleStaffRestaurants(db, dateKey, { restaurantIds });

  if (!dryRun) {
    const gate = await evaluateAgentGate(db, 'kds_agent', {
      hasActiveWork: eligibleRestaurants.length > 0,
      force
    });
    if (!gate.allowed) {
      return {
        action: 'idle',
        reason: gate.reason,
        mode: gate.mode,
        dateKey,
        localTime: localParts.timeStr,
        restaurantsChecked: 0
      };
    }
  }

  if (!eligibleRestaurants.length) {
    return {
      action: 'idle',
      reason: 'no_confirmed_reservations',
      dateKey,
      localTime: localParts.timeStr,
      restaurantsChecked: 0
    };
  }

  if (dryRun) {
    return {
      action: 'dry_run',
      dateKey,
      executionId,
      localTime: localParts.timeStr,
      baseUrl,
      simulateFaults,
      eligibleRestaurantsCount: eligibleRestaurants.length,
      eligibleRestaurants
    };
  }

  const restaurantResults = [];
  let totalStarted = 0;
  let totalCompleted = 0;
  let totalReleased = 0;
  let totalReworked = 0;
  let totalBarNoticesSent = 0;

  for (const rest of eligibleRestaurants) {
    const restSummary = {
      restaurantId: rest.id,
      slug: rest.slug,
      name: rest.name,
      bookingIndex: rest.bookingIndex,
      ticketsFound: 0,
      startedTasks: [],
      completedTasks: [],
      reworkedTasks: [],
      barNoticesSent: [],
      releasedOrders: [],
      waitingTasks: [],
      errors: []
    };

    try {
      const boardResp = await staffApiRequest(
        fetchFn,
        `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/kds/station-tasks?station_code=expo&is_expo=1`,
        { method: 'GET' },
        timeoutMs
      );
      if (!boardResp.ok) {
        restSummary.errors.push(`GET station-tasks HTTP ${boardResp.status}`);
        await recordAgentTrace(db, {
          visitId: rest.visitIds?.[0] || null,
          restaurantId: rest.id,
          runDate: dateKey,
          agentName: 'kds-agent',
          classification: 'ERRO_REAL',
          actionName: 'Falha ao consultar fila do KDS',
          routeInfo: 'GET /kds/station-tasks',
          httpStatus: boardResp.status,
          occurredAt: now
        });
        restaurantResults.push(restSummary);
        continue;
      }

      const visitId = rest.visitIds?.[0] || null;
      const tickets = Array.isArray(boardResp.data?.tickets) ? boardResp.data.tickets : [];
      restSummary.ticketsFound = tickets.length;
      let reworkUsedHere = false;
      let barNoticeSentHere = false;

      for (const ticket of tickets) {
        const tasks = Array.isArray(ticket.tasks) ? ticket.tasks : [];
        const itemsById = new Map((Array.isArray(ticket.items) ? ticket.items : []).map(i => [i.id, i]));

        for (const task of tasks) {
          const item = itemsById.get(task.order_item_id) || null;
          // Simulação realista: nem sempre bebida lata/garrafa está pronta na geladeira do Bar
          if (
            simulateBarNotices &&
            !barNoticeSentHere &&
            (task.status === 'queued' || task.status === 'preparing') &&
            !task.bar_notice &&
            isCannedOrBottledDrink(task, item) &&
            randomInt(0, 100) < Math.round(Math.max(0, Math.min(1, Number(barNoticeProbability))) * 100)
          ) {
            const noticeType = BAR_NOTICE_TYPES[randomInt(0, BAR_NOTICE_TYPES.length)];
            const bnResp = await staffApiRequest(
              fetchFn,
              `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/kds/tasks/${encodeURIComponent(task.id)}/bar-notice`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ notice_type: noticeType, responsible_name: 'Bar KDS Agent' })
              },
              timeoutMs
            ).catch(() => ({ ok: false, status: 0, data: {} }));
            barNoticeSentHere = true;
            if (bnResp.ok) {
              task.bar_notice = {
                id: bnResp.data?.notice_id || null,
                notice_type: noticeType,
                reason_label: bnResp.data?.reason_label || noticeType,
                status: 'pending_waiter'
              };
              restSummary.barNoticesSent.push({ orderId: ticket.id, taskId: task.id, noticeType, ok: true });
              totalBarNoticesSent += 1;
              await recordAgentTrace(db, {
                visitId,
                restaurantId: rest.id,
                runDate: dateKey,
                agentName: 'kds-agent',
                classification: 'FALHA_SIMULADA',
                actionName: `Aviso do Bar enviado (${bnResp.data?.reason_label || noticeType})`,
                routeInfo: 'POST /kds/tasks/:id/bar-notice',
                httpStatus: bnResp.status,
                detail: `Bebida: ${task.task_name || item?.product_name || 'Item'}`,
                occurredAt: now
              });
              continue;
            }
          }

          const decision = decideKdsAgentTaskAction(ticket, task, {
            now,
            simulateFaults,
            reworkAlreadyTriggered: reworkUsedHere,
            bookingIndex: rest.bookingIndex
          });

          if (decision.action === 'start') {
            const bumpResp = await staffApiRequest(
              fetchFn,
              `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/kds/tasks/${encodeURIComponent(task.id)}/bump`,
              {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ next_status: 'preparing', responsible_name: 'KDS Agent' })
              },
              timeoutMs
            );
            restSummary.startedTasks.push({ orderId: ticket.id, taskId: task.id, ok: bumpResp.ok, status: bumpResp.status, reason: decision.reason });
            if (bumpResp.ok) totalStarted += 1;
            await recordAgentTrace(db, {
              visitId,
              restaurantId: rest.id,
              runDate: dateKey,
              agentName: 'kds-agent',
              classification: bumpResp.ok ? 'OK' : 'ERRO_REAL',
              actionName: `Iniciou preparo no KDS (${task.task_name || ticket.id.slice(0, 8)})`,
              routeInfo: 'PATCH /kds/tasks/:id/bump',
              httpStatus: bumpResp.status,
              detail: decision.reason,
              occurredAt: now
            });
          } else if (decision.action === 'rework') {
            const reworkResp = await staffApiRequest(
              fetchFn,
              `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/kds/tasks/${encodeURIComponent(task.id)}/rework`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  reason: 'Ponto ajustado na grelha (falha simulada KDS)',
                  waste_occurred: 1,
                  responsible_name: 'Chef KDS Agent'
                })
              },
              timeoutMs
            );
            reworkUsedHere = true;
            restSummary.reworkedTasks.push({ orderId: ticket.id, taskId: task.id, ok: reworkResp.ok, status: reworkResp.status });
            if (reworkResp.ok) totalReworked += 1;
            await recordAgentTrace(db, {
              visitId,
              restaurantId: rest.id,
              runDate: dateKey,
              agentName: 'kds-agent',
              classification: reworkResp.ok ? 'FALHA_SIMULADA' : 'ERRO_REAL',
              actionName: `Retrabalho simulado no KDS (${task.task_name || ticket.id.slice(0, 8)})`,
              routeInfo: 'POST /kds/tasks/:id/rework',
              httpStatus: reworkResp.status,
              detail: 'Modo --simulate-faults ativo',
              occurredAt: now
            });
          } else if (decision.action === 'complete') {
            const bumpResp = await staffApiRequest(
              fetchFn,
              `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/kds/tasks/${encodeURIComponent(task.id)}/bump`,
              {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ responsible_name: 'KDS Agent' })
              },
              timeoutMs
            );
            restSummary.completedTasks.push({
              orderId: ticket.id,
              taskId: task.id,
              ok: bumpResp.ok,
              status: bumpResp.status,
              elapsedMin: decision.elapsedMin,
              requiredMin: decision.requiredMin
            });
            if (bumpResp.ok) totalCompleted += 1;
            await recordAgentTrace(db, {
              visitId,
              restaurantId: rest.id,
              runDate: dateKey,
              agentName: 'kds-agent',
              classification: bumpResp.ok ? 'OK' : 'ERRO_REAL',
              actionName: `Concluiu item na estação (${task.task_name || ticket.id.slice(0, 8)})`,
              routeInfo: 'PATCH /kds/tasks/:id/bump',
              httpStatus: bumpResp.status,
              detail: `Preparo em ${decision.elapsedMin ?? 0} min`,
              occurredAt: now
            });
          } else if (decision.action === 'wait') {
            restSummary.waitingTasks.push({
              orderId: ticket.id,
              taskId: task.id,
              reason: decision.reason,
              elapsedMin: decision.elapsedMin ?? null,
              requiredMin: decision.requiredMin ?? null
            });
          }
        }

        // Garante liberação no Passe/Expo quando todas as tarefas da comanda estão prontas
        const completedNowIds = new Set(restSummary.completedTasks.filter(c => c.ok).map(c => c.taskId));
        const activeTasks = tasks.filter(t => t.status !== 'cancelled' && t.status !== 'waiting_release');
        const allReady = activeTasks.length > 0 && activeTasks.every(t => t.status === 'station_ready' || completedNowIds.has(t.id));

        if (allReady && ticket.status !== 'ready' && ticket.status !== 'delivered') {
          const readyResp = await staffApiRequest(
            fetchFn,
            `${baseUrl}/api/restaurants/${encodeURIComponent(rest.id)}/kds/orders/${encodeURIComponent(ticket.id)}/status`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ status: 'ready', responsible_name: 'Expo KDS Agent' })
            },
            timeoutMs
          );
          restSummary.releasedOrders.push({ orderId: ticket.id, ok: readyResp.ok, status: readyResp.status });
          if (readyResp.ok) totalReleased += 1;
          await recordAgentTrace(db, {
            visitId,
            restaurantId: rest.id,
            runDate: dateKey,
            agentName: 'kds-agent',
            classification: readyResp.ok ? 'OK' : 'ERRO_REAL',
            actionName: `Liberou pedido no Passe/Expo (${ticket.id.slice(0, 8)})`,
            routeInfo: 'PATCH /kds/orders/:id/status',
            httpStatus: readyResp.status,
            occurredAt: now
          });
        }
      }
    } catch (err) {
      restSummary.errors.push(err?.message || String(err));
    }

    restaurantResults.push(restSummary);
  }

  return {
    action: 'processed',
    dateKey,
    executionId,
    localTime: localParts.timeStr,
    baseUrl,
    simulateFaults,
    restaurantsChecked: eligibleRestaurants.length,
    totalStarted,
    totalCompleted,
    totalReleased,
    totalReworked,
    totalBarNoticesSent,
    results: restaurantResults
  };
}
