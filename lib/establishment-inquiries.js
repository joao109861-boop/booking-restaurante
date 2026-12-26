import { randomUUID } from 'node:crypto';

const VALID_REQUEST_TYPES = ['encaixe', 'especial', 'corporativa', 'mesa_personalizada'];
const VALID_PREFERRED_CONTACTS = ['whatsapp', 'telefone', 'email'];
const REQUEST_TYPE_LABELS = {
  encaixe: 'Encaixe',
  especial: 'Reserva Especial',
  corporativa: 'Reserva Corporativa',
  mesa_personalizada: 'Mesa Personalizada'
};

function getLocalDateTimeParts(timeZone = 'America/Asuncion', date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const rawHour = Number(map.hour);
  const hour = rawHour === 24 ? 0 : rawHour;
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    minutes: (hour * 60) + Number(map.minute)
  };
}

function validateInquiryDateTime(reservationDate, reservationTime, timeZone = 'America/Asuncion') {
  const dateMatch = reservationDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = reservationTime.match(/^(\d{2}):(\d{2})$/);
  if (!dateMatch) {
    return { ok: false, status: 400, error: 'Data da consulta inválida (use YYYY-MM-DD).', code: 'INVALID_RESERVATION_DATETIME' };
  }
  if (!timeMatch) {
    return { ok: false, status: 400, error: 'Horário da consulta inválido (use HH:MM).', code: 'INVALID_RESERVATION_DATETIME' };
  }
  const y = Number(dateMatch[1]);
  const m = Number(dateMatch[2]);
  const d = Number(dateMatch[3]);
  const checkDate = new Date(Date.UTC(y, m - 1, d));
  if (checkDate.getUTCFullYear() !== y || checkDate.getUTCMonth() + 1 !== m || checkDate.getUTCDate() !== d) {
    return { ok: false, status: 400, error: 'Data da solicitação inexistente no calendário.', code: 'INVALID_RESERVATION_DATETIME' };
  }
  const hh = Number(timeMatch[1]);
  const mm = Number(timeMatch[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return { ok: false, status: 400, error: 'Horário da solicitação inválido.', code: 'INVALID_RESERVATION_DATETIME' };
  }
  const nowParts = getLocalDateTimeParts(timeZone);
  const reqMin = (hh * 60) + mm;
  const PAST_TIME_TOLERANCE_MIN = 15;
  if (reservationDate < nowParts.dateKey || (reservationDate === nowParts.dateKey && reqMin < nowParts.minutes - PAST_TIME_TOLERANCE_MIN)) {
    return { ok: false, status: 400, error: 'Não é possível enviar solicitação para data ou horário no passado.', code: 'PAST_RESERVATION_DATE' };
  }
  return { ok: true };
}

async function addInquiryColumn(db, name, definition) {
  const cols = await db.prepare('PRAGMA table_info(establishment_inquiries)').all();
  if (!cols.some(c => c.name === name)) {
    await db.exec(`ALTER TABLE establishment_inquiries ADD COLUMN ${name} ${definition}`);
  }
}

export async function initEstablishmentInquiriesSchema(db) {
  const tableRow = await db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='establishment_inquiries'").get();
  if (!tableRow) {
    await db.exec(`CREATE TABLE IF NOT EXISTS establishment_inquiries (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      protocol_code TEXT,
      customer_id TEXT,
      request_type TEXT NOT NULL DEFAULT 'encaixe',
      reservation_date TEXT NOT NULL,
      reservation_time TEXT NOT NULL,
      party_size INTEGER NOT NULL,
      adults_count INTEGER NOT NULL DEFAULT 1,
      children_count INTEGER NOT NULL DEFAULT 0,
      babies_count INTEGER NOT NULL DEFAULT 0,
      customer_name TEXT,
      customer_phone TEXT,
      customer_email TEXT,
      company_or_occasion TEXT,
      preferred_contact TEXT DEFAULT 'whatsapp',
      desired_area_id TEXT,
      desired_area_name TEXT,
      desired_table_ids_json TEXT,
      desired_table_codes TEXT,
      desired_map_x REAL,
      desired_map_y REAL,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','in_progress','accepted','suggested_alternative','declined')),
      response_message TEXT,
      suggested_time TEXT,
      responded_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );`);
    return;
  }

  // Migração segura de CHECK constraint legado (sem 'in_progress')
  if (!String(tableRow.sql || '').includes("'in_progress'")) {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS establishment_inquiries_v2 (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        slug TEXT NOT NULL,
        protocol_code TEXT,
        customer_id TEXT,
        request_type TEXT NOT NULL DEFAULT 'encaixe',
        reservation_date TEXT NOT NULL,
        reservation_time TEXT NOT NULL,
        party_size INTEGER NOT NULL,
        adults_count INTEGER NOT NULL DEFAULT 1,
        children_count INTEGER NOT NULL DEFAULT 0,
        babies_count INTEGER NOT NULL DEFAULT 0,
        customer_name TEXT,
        customer_phone TEXT,
        customer_email TEXT,
        company_or_occasion TEXT,
        preferred_contact TEXT DEFAULT 'whatsapp',
        desired_area_id TEXT,
        desired_area_name TEXT,
        desired_table_ids_json TEXT,
        desired_table_codes TEXT,
        desired_map_x REAL,
        desired_map_y REAL,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','in_progress','accepted','suggested_alternative','declined')),
        response_message TEXT,
        suggested_time TEXT,
        responded_at TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO establishment_inquiries_v2 (
        id, restaurant_id, slug, reservation_date, reservation_time, party_size,
        customer_name, customer_phone, notes, status, response_message, suggested_time, responded_at, created_at
      )
      SELECT id, restaurant_id, slug, reservation_date, reservation_time, party_size,
             customer_name, customer_phone, notes, status, response_message, suggested_time, responded_at, created_at
      FROM establishment_inquiries;
      DROP TABLE establishment_inquiries;
      ALTER TABLE establishment_inquiries_v2 RENAME TO establishment_inquiries;
    `);
  }

  await addInquiryColumn(db, 'protocol_code', 'TEXT');
  await addInquiryColumn(db, 'customer_id', 'TEXT');
  await addInquiryColumn(db, 'request_type', "TEXT NOT NULL DEFAULT 'encaixe'");
  await addInquiryColumn(db, 'adults_count', 'INTEGER NOT NULL DEFAULT 1');
  await addInquiryColumn(db, 'children_count', 'INTEGER NOT NULL DEFAULT 0');
  await addInquiryColumn(db, 'babies_count', 'INTEGER NOT NULL DEFAULT 0');
  await addInquiryColumn(db, 'customer_email', 'TEXT');
  await addInquiryColumn(db, 'company_or_occasion', 'TEXT');
  await addInquiryColumn(db, 'preferred_contact', "TEXT DEFAULT 'whatsapp'");
  await addInquiryColumn(db, 'desired_area_id', 'TEXT');
  await addInquiryColumn(db, 'desired_area_name', 'TEXT');
  await addInquiryColumn(db, 'desired_table_ids_json', 'TEXT');
  await addInquiryColumn(db, 'desired_table_codes', 'TEXT');
  await addInquiryColumn(db, 'desired_map_x', 'REAL');
  await addInquiryColumn(db, 'desired_map_y', 'REAL');
}

export async function getPendingInquiryAlerts(db, restaurantId) {
  const rows = await db
    .prepare(`
      SELECT id, protocol_code, request_type, status, reservation_date, reservation_time,
             party_size, adults_count, children_count, babies_count,
             customer_name, customer_phone, customer_email,
             company_or_occasion, preferred_contact,
             desired_area_id, desired_area_name, desired_table_ids_json, desired_table_codes,
             desired_map_x, desired_map_y, notes, created_at
      FROM establishment_inquiries
      WHERE restaurant_id = ? AND status IN ('pending', 'in_progress')
      ORDER BY created_at ASC
    `)
    .all(restaurantId);

  return rows.map(r => {
    const guestLabel = r.customer_name || 'Cliente autenticado';
    const typeKey = VALID_REQUEST_TYPES.includes(r.request_type) ? r.request_type : 'encaixe';
    const typeLabel = REQUEST_TYPE_LABELS[typeKey] || 'Encaixe';
    const proto = r.protocol_code || `SOL-${String(r.id).slice(0, 6).toUpperCase()}`;
    return {
      type: 'concierge_inquiry',
      inquiry_id: r.id,
      protocol_code: proto,
      request_type: typeKey,
      request_type_label: typeLabel,
      status: r.status || 'pending',
      reservation_date: r.reservation_date,
      reservation_time: r.reservation_time,
      party_size: Number(r.party_size || 1),
      adults_count: Number(r.adults_count || 1),
      children_count: Number(r.children_count || 0),
      babies_count: Number(r.babies_count || 0),
      customer_name: r.customer_name || null,
      customer_phone: r.customer_phone || null,
      customer_email: r.customer_email || null,
      company_or_occasion: r.company_or_occasion || null,
      preferred_contact: r.preferred_contact || 'whatsapp',
      desired_area_id: r.desired_area_id || null,
      desired_area_name: r.desired_area_name || null,
      desired_table_codes: r.desired_table_codes || null,
      desired_map_x: r.desired_map_x != null ? Number(r.desired_map_x) : null,
      desired_map_y: r.desired_map_y != null ? Number(r.desired_map_y) : null,
      notes: r.notes || null,
      created_at: r.created_at,
      message: `${typeLabel} [${proto}] (${guestLabel}): ${r.party_size} pessoa(s) em ${r.reservation_date} às ${r.reservation_time}`
    };
  });
}

export async function handleEstablishmentInquiryRequest(db, req, res, u, { body, json, getAuthenticatedAccount, createCustomerProfile }) {
  const createMatch = u.pathname.match(/^\/api\/public\/restaurants\/([a-z0-9-]+)\/availability-inquiries$/);
  if (createMatch && req.method === 'POST') {
    const account = getAuthenticatedAccount ? await getAuthenticatedAccount(db, req) : null;
    if (!account) {
      json(res, 401, {
        error: 'Faça login ou crie sua conta para enviar uma solicitação ao restaurante.',
        code: 'LOGIN_REQUIRED'
      });
      return true;
    }
    const customerId = account.customer_id || (createCustomerProfile ? await createCustomerProfile(db, account.user_id) : null);

    const slug = createMatch[1];
    const restaurant = await db
      .prepare("SELECT id, name, slug, timezone FROM restaurants WHERE slug=? AND status='published'")
      .get(slug);
    if (!restaurant) {
      json(res, 404, { error: 'Restaurante não encontrado.' });
      return true;
    }

    const d = await body(req);
    const reservationDate = String(d?.reservation_date || d?.date || '').trim();
    const reservationTime = String(d?.reservation_time || d?.time || '').trim();
    const dtCheck = validateInquiryDateTime(reservationDate, reservationTime, restaurant.timezone || 'America/Asuncion');
    if (!dtCheck.ok) {
      json(res, dtCheck.status, { error: dtCheck.error, code: dtCheck.code });
      return true;
    }

    const rawType = String(d?.request_type || 'encaixe').trim().toLowerCase();
    const requestType = VALID_REQUEST_TYPES.includes(rawType) ? rawType : 'encaixe';

    const hasBreakdown = d?.adults_count !== undefined || d?.children_count !== undefined || d?.babies_count !== undefined;
    const adultsCount = hasBreakdown ? Math.max(1, parseInt(d?.adults_count ?? '1', 10) || 1) : Math.max(1, Number(d?.party_size || d?.guests || 1));
    const childrenCount = hasBreakdown ? Math.max(0, parseInt(d?.children_count ?? '0', 10) || 0) : 0;
    const babiesCount = hasBreakdown ? Math.max(0, parseInt(d?.babies_count ?? '0', 10) || 0) : 0;
    const partySize = hasBreakdown
      ? Math.max(1, Number(d?.party_size || (adultsCount + childrenCount + babiesCount)))
      : Number(d?.party_size || d?.guests || 0);

    if (!Number.isInteger(partySize) || partySize < 1 || partySize > 500) {
      json(res, 400, { error: 'Quantidade de pessoas inválida.' });
      return true;
    }

    const id = randomUUID();
    const protocolCode = `SOL-${id.slice(0, 6).toUpperCase()}`;
    const customerName = String(d?.customer_name || account.name || '').trim().slice(0, 120) || null;
    const customerPhone = String(d?.customer_phone || account.phone || '').trim().slice(0, 40) || null;
    const customerEmail = String(d?.customer_email || account.email || '').trim().toLowerCase().slice(0, 160) || null;
    const companyOrOccasion = d?.company_or_occasion ? String(d.company_or_occasion).trim().slice(0, 160) : null;
    const rawContact = String(d?.preferred_contact || 'whatsapp').trim().toLowerCase();
    const preferredContact = VALID_PREFERRED_CONTACTS.includes(rawContact) ? rawContact : 'whatsapp';
    const desiredAreaId = d?.desired_area_id ? String(d.desired_area_id).trim().slice(0, 80) : null;
    const desiredAreaName = d?.desired_area_name ? String(d.desired_area_name).trim().slice(0, 120) : null;
    const desiredTableIds = Array.isArray(d?.desired_table_ids)
      ? d.desired_table_ids.map(x => String(x || '').trim()).filter(Boolean)
      : [];
    const desiredTableIdsJson = desiredTableIds.length ? JSON.stringify(desiredTableIds) : null;
    const desiredTableCodes = d?.desired_table_codes ? String(d.desired_table_codes).trim().slice(0, 240) : null;
    const mapX = d?.desired_map_x !== undefined && d?.desired_map_x !== null && d?.desired_map_x !== '' ? Number(d.desired_map_x) : null;
    const mapY = d?.desired_map_y !== undefined && d?.desired_map_y !== null && d?.desired_map_y !== '' ? Number(d.desired_map_y) : null;
    const desiredMapX = Number.isFinite(mapX) && mapX >= 0 && mapX <= 100 ? Number(mapX.toFixed(2)) : null;
    const desiredMapY = Number.isFinite(mapY) && mapY >= 0 && mapY <= 100 ? Number(mapY.toFixed(2)) : null;
    const notes = d?.notes ? String(d.notes).trim().slice(0, 1000) : null;

    await db
      .prepare(`
        INSERT INTO establishment_inquiries (
          id, restaurant_id, slug, protocol_code, customer_id, request_type,
          reservation_date, reservation_time, party_size, adults_count, children_count, babies_count,
          customer_name, customer_phone, customer_email, company_or_occasion, preferred_contact,
          desired_area_id, desired_area_name, desired_table_ids_json, desired_table_codes,
          desired_map_x, desired_map_y, notes, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `)
      .run(
        id, restaurant.id, restaurant.slug, protocolCode, customerId, requestType,
        reservationDate, reservationTime, partySize, adultsCount, childrenCount, babiesCount,
        customerName, customerPhone, customerEmail, companyOrOccasion, preferredContact,
        desiredAreaId, desiredAreaName, desiredTableIdsJson, desiredTableCodes,
        desiredMapX, desiredMapY, notes
      );

    const inquiry = await db.prepare('SELECT * FROM establishment_inquiries WHERE id=?').get(id);
    json(res, 201, {
      ok: true,
      restaurant: { id: restaurant.id, name: restaurant.name, slug: restaurant.slug },
      inquiry
    });
    return true;
  }

  const getMatch = u.pathname.match(/^\/api\/public\/availability-inquiries\/([\w-]+)$/);
  if (getMatch && req.method === 'GET') {
    const id = getMatch[1];
    const inquiry = await db.prepare('SELECT * FROM establishment_inquiries WHERE id=?').get(id);
    if (!inquiry) {
      json(res, 404, { error: 'Consulta de encaixe não encontrada.' });
      return true;
    }
    json(res, 200, { inquiry });
    return true;
  }

  const respondMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/availability-inquiries\/([\w-]+)\/respond$/);
  if (respondMatch && req.method === 'POST') {
    const [, restId, id] = respondMatch;
    const inquiry = await db
      .prepare('SELECT * FROM establishment_inquiries WHERE id=? AND restaurant_id=?')
      .get(id, restId);
    if (!inquiry) {
      json(res, 404, { error: 'Consulta de encaixe não encontrada para este restaurante.' });
      return true;
    }

    const d = await body(req);
    const action = String(d?.action || '').trim().toLowerCase();
    if (!['in_progress', 'accept', 'suggest', 'decline'].includes(action)) {
      json(res, 400, { error: 'Ação inválida. Use in_progress, accept, suggest ou decline.' });
      return true;
    }

    const nextStatus =
      action === 'in_progress'
        ? 'in_progress'
        : action === 'accept'
          ? 'accepted'
          : action === 'suggest'
            ? 'suggested_alternative'
            : 'declined';
    const suggestedTime = d?.suggested_time ? String(d.suggested_time).trim().slice(0, 20) : null;
    if (action === 'suggest' && !suggestedTime) {
      json(res, 400, { error: 'Informe o horário alternativo sugerido.' });
      return true;
    }

    const responseMessage = d?.response_message
      ? String(d.response_message).trim().slice(0, 500)
      : nextStatus === 'in_progress'
        ? 'Solicitação em atendimento pela recepção. Entraremos em contato em breve.'
        : nextStatus === 'accepted'
          ? 'Solicitação confirmada pela recepção.'
          : nextStatus === 'suggested_alternative'
            ? `Recepção sugeriu horário alternativo: ${suggestedTime}.`
            : 'Sem disponibilidade para esta solicitação neste turno.';

    await db
      .prepare(`
        UPDATE establishment_inquiries
        SET status=?, suggested_time=?, response_message=?, responded_at=CURRENT_TIMESTAMP
        WHERE id=? AND restaurant_id=?
      `)
      .run(nextStatus, suggestedTime, responseMessage, id, restId);

    const updated = await db.prepare('SELECT * FROM establishment_inquiries WHERE id=?').get(id);
    json(res, 200, { ok: true, inquiry: updated });
    return true;
  }

  return false;
}
