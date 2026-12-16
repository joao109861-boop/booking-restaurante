import { randomUUID } from 'node:crypto';

export async function initEstablishmentInquiriesSchema(db) {
  await db.exec(`CREATE TABLE IF NOT EXISTS establishment_inquiries (
    id TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    reservation_date TEXT NOT NULL,
    reservation_time TEXT NOT NULL,
    party_size INTEGER NOT NULL,
    customer_name TEXT,
    customer_phone TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','suggested_alternative','declined')),
    response_message TEXT,
    suggested_time TEXT,
    responded_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`);
}

export async function getPendingInquiryAlerts(db, restaurantId) {
  const rows = await db
    .prepare(`
      SELECT id, reservation_date, reservation_time, party_size, customer_name, customer_phone, notes, created_at
      FROM establishment_inquiries
      WHERE restaurant_id = ? AND status = 'pending'
      ORDER BY created_at ASC
    `)
    .all(restaurantId);

  return rows.map(r => {
    const guestLabel = r.customer_name || 'Cliente via Concierge';
    return {
      type: 'concierge_inquiry',
      inquiry_id: r.id,
      reservation_date: r.reservation_date,
      reservation_time: r.reservation_time,
      party_size: Number(r.party_size || 1),
      customer_name: r.customer_name || null,
      customer_phone: r.customer_phone || null,
      notes: r.notes || null,
      created_at: r.created_at,
      message: `Consulta de encaixe (${guestLabel}): ${r.party_size} pessoa(s) em ${r.reservation_date} às ${r.reservation_time}`
    };
  });
}

export async function handleEstablishmentInquiryRequest(db, req, res, u, { body, json }) {
  const createMatch = u.pathname.match(/^\/api\/public\/restaurants\/([a-z0-9-]+)\/availability-inquiries$/);
  if (createMatch && req.method === 'POST') {
    const slug = createMatch[1];
    const restaurant = await db
      .prepare("SELECT id, name, slug FROM restaurants WHERE slug=? AND status='published'")
      .get(slug);
    if (!restaurant) {
      json(res, 404, { error: 'Restaurante não encontrado.' });
      return true;
    }

    const d = await body(req);
    const reservationDate = String(d?.reservation_date || d?.date || '').trim();
    const reservationTime = String(d?.reservation_time || d?.time || '').trim();
    const partySize = Number(d?.party_size || d?.guests || 0);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(reservationDate)) {
      json(res, 400, { error: 'Data da consulta inválida (use YYYY-MM-DD).' });
      return true;
    }
    if (!/^\d{2}:\d{2}$/.test(reservationTime)) {
      json(res, 400, { error: 'Horário da consulta inválido (use HH:MM).' });
      return true;
    }
    if (!Number.isInteger(partySize) || partySize < 1 || partySize > 100) {
      json(res, 400, { error: 'Quantidade de pessoas inválida.' });
      return true;
    }

    const id = randomUUID();
    const customerName = d?.customer_name ? String(d.customer_name).trim().slice(0, 120) : null;
    const customerPhone = d?.customer_phone ? String(d.customer_phone).trim().slice(0, 40) : null;
    const notes = d?.notes ? String(d.notes).trim().slice(0, 500) : null;

    await db
      .prepare(`
        INSERT INTO establishment_inquiries (
          id, restaurant_id, slug, reservation_date, reservation_time, party_size, customer_name, customer_phone, notes, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `)
      .run(id, restaurant.id, restaurant.slug, reservationDate, reservationTime, partySize, customerName, customerPhone, notes);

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
    if (!['accept', 'suggest', 'decline'].includes(action)) {
      json(res, 400, { error: 'Ação inválida. Use accept, suggest ou decline.' });
      return true;
    }

    const nextStatus =
      action === 'accept'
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
      : nextStatus === 'accepted'
        ? 'Encaixe confirmado pela recepção.'
        : nextStatus === 'suggested_alternative'
          ? `Recepção sugeriu horário alternativo: ${suggestedTime}.`
          : 'Sem disponibilidade de encaixe neste turno.';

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
