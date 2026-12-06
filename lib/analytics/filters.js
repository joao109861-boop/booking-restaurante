/**
 * Parser e normalizador de filtros combináveis e comparação de períodos
 * respeitando fuso horário por estabelecimento (padrão America/Asuncion).
 */

export const PERIOD_PRESETS = [
  'today',
  'yesterday',
  '7d',
  '15d',
  '30d',
  '90d',
  'current_month',
  'previous_month',
  'current_year',
  'custom'
];

export const COMPARE_MODES = [
  'none',
  'prev_period',
  'prev_weekday',
  'prev_month',
  'prev_year',
  'historical_avg',
  'goal'
];

export function formatDateInTz(date, timeZone = 'America/Asuncion') {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(date);
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    return `${map.year}-${map.month}-${map.day}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatTimeInTz(date, timeZone = 'America/Asuncion') {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).formatToParts(date);
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    return `${map.hour}:${map.minute}:${map.second}`;
  } catch {
    return date.toISOString().slice(11, 19);
  }
}

export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function daysBetween(startStr, endStr) {
  const s = Date.parse(`${startStr}T00:00:00Z`);
  const e = Date.parse(`${endStr}T00:00:00Z`);
  return Math.max(1, Math.round((e - s) / 86400000) + 1);
}

export function getIsoWeekday(dateStr) {
  const dt = new Date(`${dateStr}T12:00:00Z`);
  const day = dt.getUTCDay();
  return day === 0 ? 7 : day; // 1=Seg .. 7=Dom
}

/**
 * Converte searchParams em objeto de filtros normalizado + janela comparativa equivalente.
 */
export function parseAnalyticsFilters(searchParams, restaurant = {}) {
  const tz = restaurant.timezone || 'America/Asuncion';
  const now = new Date();
  const todayStr = formatDateInTz(now, tz);
  const currentTimeStr = formatTimeInTz(now, tz);

  let period = (searchParams.get('period') || '30d').trim();
  // Compatibilidade com period=week / period=month do Pulse legado
  if (period === 'week') period = '7d';
  if (period === 'month') period = 'current_month';
  if (!PERIOD_PRESETS.includes(period)) period = '30d';

  let startDate = todayStr;
  let endDate = todayStr;
  let isIncompleteEnd = false;

  switch (period) {
    case 'today':
      startDate = todayStr;
      endDate = todayStr;
      isIncompleteEnd = true;
      break;
    case 'yesterday':
      startDate = addDays(todayStr, -1);
      endDate = startDate;
      break;
    case '7d':
      startDate = addDays(todayStr, -6);
      endDate = todayStr;
      isIncompleteEnd = true;
      break;
    case '15d':
      startDate = addDays(todayStr, -14);
      endDate = todayStr;
      isIncompleteEnd = true;
      break;
    case '30d':
      startDate = addDays(todayStr, -29);
      endDate = todayStr;
      isIncompleteEnd = true;
      break;
    case '90d':
      startDate = addDays(todayStr, -89);
      endDate = todayStr;
      isIncompleteEnd = true;
      break;
    case 'current_month': {
      startDate = `${todayStr.slice(0, 7)}-01`;
      endDate = todayStr;
      isIncompleteEnd = true;
      break;
    }
    case 'previous_month': {
      const [y, m] = todayStr.split('-').map(Number);
      const firstPrev = new Date(Date.UTC(y, m - 2, 1));
      const lastPrev = new Date(Date.UTC(y, m - 1, 0));
      startDate = firstPrev.toISOString().slice(0, 10);
      endDate = lastPrev.toISOString().slice(0, 10);
      break;
    }
    case 'current_year':
      startDate = `${todayStr.slice(0, 4)}-01-01`;
      endDate = todayStr;
      isIncompleteEnd = true;
      break;
    case 'custom': {
      const rawStart = (searchParams.get('start_date') || '').slice(0, 10);
      const rawEnd = (searchParams.get('end_date') || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(rawStart) && /^\d{4}-\d{2}-\d{2}$/.test(rawEnd)) {
        startDate = rawStart <= rawEnd ? rawStart : rawEnd;
        endDate = rawStart <= rawEnd ? rawEnd : rawStart;
      } else {
        startDate = addDays(todayStr, -29);
        endDate = todayStr;
      }
      isIncompleteEnd = endDate >= todayStr;
      break;
    }
  }

  const compare = COMPARE_MODES.includes(searchParams.get('compare'))
    ? searchParams.get('compare')
    : 'prev_period';

  const spanDays = daysBetween(startDate, endDate);
  let compareRange = null;

  if (compare === 'prev_period') {
    const cmpEnd = addDays(startDate, -1);
    const cmpStart = addDays(cmpEnd, -(spanDays - 1));
    compareRange = {
      mode: 'prev_period',
      startDate: cmpStart,
      endDate: cmpEnd,
      cutoffTime: isIncompleteEnd ? currentTimeStr : null,
      note: isIncompleteEnd
        ? `Comparação ajustada até ${currentTimeStr.slice(0, 5)} para evitar viés de período incompleto`
        : 'Período anterior completo equivalente'
    };
  } else if (compare === 'prev_weekday') {
    compareRange = {
      mode: 'prev_weekday',
      startDate: addDays(startDate, -7),
      endDate: addDays(endDate, -7),
      cutoffTime: isIncompleteEnd ? currentTimeStr : null,
      note: 'Mesmo dia(s) da semana anterior'
    };
  } else if (compare === 'prev_month') {
    compareRange = {
      mode: 'prev_month',
      startDate: addDays(startDate, -30),
      endDate: addDays(endDate, -30),
      cutoffTime: isIncompleteEnd ? currentTimeStr : null,
      note: 'Mesmo intervalo do mês anterior'
    };
  } else if (compare === 'prev_year') {
    compareRange = {
      mode: 'prev_year',
      startDate: addDays(startDate, -364),
      endDate: addDays(endDate, -364),
      cutoffTime: isIncompleteEnd ? currentTimeStr : null,
      note: 'Mesmo intervalo/dia da semana do ano anterior'
    };
  }

  const parseIntOrNull = v => {
    if (v === null || v === undefined || v === '') return null;
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : null;
  };

  return {
    timezone: tz,
    currency_code: restaurant.currency_code || 'PYG',
    todayStr,
    currentTimeStr,
    period,
    startDate,
    endDate,
    spanDays,
    isIncompleteEnd,
    compare,
    compareRange,
    weekday: parseIntOrNull(searchParams.get('weekday')), // 1..7
    hourFrom: parseIntOrNull(searchParams.get('hour_from')), // 0..23
    hourTo: parseIntOrNull(searchParams.get('hour_to')), // 0..23
    shift: (searchParams.get('shift') || '').trim() || null,
    areaId: (searchParams.get('area_id') || '').trim() || null,
    tableId: (searchParams.get('table_id') || '').trim() || null,
    waiterId: (searchParams.get('waiter_id') || '').trim() || null,
    categoryId: (searchParams.get('category_id') || '').trim() || null,
    productId: (searchParams.get('product_id') || '').trim() || null,
    channel: (searchParams.get('channel') || '').trim() || null,
    paymentMethod: (searchParams.get('payment_method') || '').trim() || null,
    source: (searchParams.get('source') || '').trim() || null
  };
}

/**
 * Filtra qualquer timestamp ISO/SQLite contra os filtros de horário e dia da semana no fuso do restaurante.
 */
export function matchesTimeFilters(timestampStr, filters) {
  if (!timestampStr) return true;
  if (filters.weekday === null && filters.hourFrom === null && filters.hourTo === null) {
    return true;
  }
  const iso = timestampStr.includes('T') ? timestampStr : `${timestampStr.replace(' ', 'T')}Z`;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return true;

  const localDate = formatDateInTz(dt, filters.timezone);
  const localTime = formatTimeInTz(dt, filters.timezone);
  const hour = parseInt(localTime.slice(0, 2), 10);

  if (filters.weekday !== null && getIsoWeekday(localDate) !== filters.weekday) {
    return false;
  }
  if (filters.hourFrom !== null && filters.hourTo !== null) {
    if (filters.hourFrom <= filters.hourTo) {
      if (hour < filters.hourFrom || hour > filters.hourTo) return false;
    } else {
      // Faixa cruzando meia-noite (ex: 20h às 02h)
      if (hour < filters.hourFrom && hour > filters.hourTo) return false;
    }
  } else {
    if (filters.hourFrom !== null && hour < filters.hourFrom) return false;
    if (filters.hourTo !== null && hour > filters.hourTo) return false;
  }
  return true;
}

export function getLocalHourAndWeekday(timestampStr, timeZone = 'America/Asuncion') {
  if (!timestampStr) return { date: null, hour: null, weekday: null };
  const iso = timestampStr.includes('T') ? timestampStr : `${timestampStr.replace(' ', 'T')}Z`;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return { date: null, hour: null, weekday: null };
  const date = formatDateInTz(dt, timeZone);
  const time = formatTimeInTz(dt, timeZone);
  return {
    date,
    hour: parseInt(time.slice(0, 2), 10),
    weekday: getIsoWeekday(date)
  };
}
