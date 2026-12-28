/**
 * Fase 1 — Controle de conflito de horário entre reservas do mesmo usuário
 * + Transferência de titularidade da reserva (saída do dono original).
 */
import { randomBytes, randomUUID } from 'node:crypto';

export const TRAVEL_MARGIN_MIN = 30;
export const TRANSFER_TOKEN_TTL_MIN = 60;
export const ACTIVE_CONFLICT_STATUSES = ['pending', 'confirmed', 'on_the_way', 'checked_in'];

const schemaReadyDbs = new WeakSet();

function makeConflictError(status, code, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

async function tableExists(db, tableName) {
  const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tableName);
  return Boolean(row);
}

async function addColIfMissing(db, table, col, def) {
  const cols = await db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.length || cols.some(c => c.name === col)) return;
  await db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}

export async function ensureReservationTransferSchema(db) {
  if (db && typeof db === 'object' && schemaReadyDbs.has(db)) return;

  const existingCols = new Set(
    (await db.prepare('PRAGMA table_info(reservations)').all()).map(c => c.name)
  );
  if (existingCols.size > 0) {
    const missingCols = [
      ['original_customer_id', 'TEXT'],
      ['booking_for_other', 'INTEGER NOT NULL DEFAULT 0'],
      ['booked_by_customer_id', 'TEXT'],
      ['deposit_applied_to_transfer', 'REAL NOT NULL DEFAULT 0'],
      ['cancellation_reason', 'TEXT']
    ].filter(([col]) => !existingCols.has(col));
    for (const [col, def] of missingCols) {
      await db.exec(`ALTER TABLE reservations ADD COLUMN ${col} ${def}`);
    }
  }

  await db.exec(`
CREATE TABLE IF NOT EXISTS reservation_ownership_transfers (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  from_customer_id TEXT,
  from_user_id TEXT,
  from_customer_name TEXT,
  from_customer_email TEXT,
  to_customer_id TEXT,
  to_user_id TEXT,
  to_customer_name TEXT,
  to_customer_email TEXT,
  share_token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','cancelled','expired')),
  deposit_handling TEXT NOT NULL DEFAULT 'keep_on_table' CHECK(deposit_handling IN ('apply_to_departing_owner','keep_on_table')),
  deposit_applied_amount REAL NOT NULL DEFAULT 0,
  owner_paid_amount REAL NOT NULL DEFAULT 0,
  group_assumes_all INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_res_transfers_res ON reservation_ownership_transfers(reservation_id, status);
CREATE INDEX IF NOT EXISTS idx_res_transfers_token ON reservation_ownership_transfers(share_token);
  `);

  if (db && typeof db === 'object') schemaReadyDbs.add(db);
}

export function digitsOnly(val) {
  return String(val || '').replace(/\D+/g, '');
}

export function normalizeEmailLower(val) {
  return String(val || '').trim().toLowerCase();
}

export function toAbsoluteMinutes(dateStr, timeStr) {
  const dm = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tm = String(timeStr || '20:00').trim().match(/^(\d{2}):(\d{2})$/);
  if (!dm || !tm) return null;
  const ms = Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(tm[1]), Number(tm[2]));
  return Math.floor(ms / 60000);
}

export function adjacentDates(dateStr) {
  const dm = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dm) return [dateStr];
  const base = Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]));
  const fmt = ms => new Date(ms).toISOString().slice(0, 10);
  return [fmt(base - 86400000), fmt(base), fmt(base + 86400000)];
}

export function windowsOverlapWithMargin(aStart, aDur, bStart, bDur, marginMin = TRAVEL_MARGIN_MIN) {
  if (aStart === null || bStart === null) return false;
  const durA = Math.max(15, Number(aDur) || 90);
  const durB = Math.max(15, Number(bDur) || 90);
  const m = Math.max(0, Number(marginMin) || 0);
  return aStart < (bStart + durB + m) && (aStart + durA + m) > bStart;
}

export async function findCustomerTimeConflicts(db, {
  customerId = null,
  customerEmail = null,
  customerPhone = null,
  reservationDate,
  reservationTime,
  durationMin = 90,
  excludeReservationId = null,
  marginMin = TRAVEL_MARGIN_MIN
} = {}) {
  await ensureReservationTransferSchema(db);
  const reqStart = toAbsoluteMinutes(reservationDate, reservationTime);
  if (reqStart === null) return [];

  const cleanEmail = normalizeEmailLower(customerEmail);
  const cleanPhoneDigits = digitsOnly(customerPhone);
  if (!customerId && !cleanEmail && cleanPhoneDigits.length < 8) return [];

  const dates = adjacentDates(reservationDate);
  const datePh = dates.map(() => '?').join(',');
  const statusPh = ACTIVE_CONFLICT_STATUSES.map(() => '?').join(',');

  const rows = await db.prepare(`
    SELECT r.id, r.restaurant_id, r.customer_id, r.customer_name, r.customer_email, r.customer_phone,
           r.reservation_date, r.reservation_time, r.expected_duration_min,
           r.status, r.deposit_status, r.deposit_amount, r.booking_for_other,
           rest.name AS restaurant_name, rest.slug AS restaurant_slug, rest.currency_code
    FROM reservations r
    JOIN restaurants rest ON rest.id = r.restaurant_id
    WHERE r.reservation_date IN (${datePh})
      AND r.status IN (${statusPh})
      ${excludeReservationId ? 'AND r.id <> ?' : ''}
    ORDER BY r.reservation_date ASC, r.reservation_time ASC
  `).all(
    ...dates,
    ...ACTIVE_CONFLICT_STATUSES,
    ...(excludeReservationId ? [excludeReservationId] : [])
  );

  const conflicts = [];
  for (const r of rows) {
    const rEmail = normalizeEmailLower(r.customer_email);
    const rPhoneDigits = digitsOnly(r.customer_phone);

    const sameCustomerId = Boolean(customerId && r.customer_id && String(r.customer_id) === String(customerId));
    const sameEmail = Boolean(cleanEmail && rEmail && rEmail === cleanEmail);
    const samePhone = Boolean(cleanPhoneDigits.length >= 8 && rPhoneDigits.length >= 8 && rPhoneDigits === cleanPhoneDigits);

    if (!sameCustomerId && !sameEmail && !samePhone) continue;

    const rStart = toAbsoluteMinutes(r.reservation_date, r.reservation_time);
    if (!windowsOverlapWithMargin(reqStart, durationMin, rStart, r.expected_duration_min || 90, marginMin)) continue;

    conflicts.push({
      id: r.id,
      restaurant_id: r.restaurant_id,
      restaurant_name: r.restaurant_name,
      restaurant_slug: r.restaurant_slug,
      currency_code: r.currency_code || 'PYG',
      reservation_date: r.reservation_date,
      reservation_time: r.reservation_time,
      expected_duration_min: Number(r.expected_duration_min || 90),
      status: r.status,
      deposit_status: r.deposit_status || 'none',
      deposit_amount: Number(r.deposit_amount || 0),
      booking_for_other: Boolean(r.booking_for_other)
    });
  }
  return conflicts;
}

export async function countThirdPartyOverlaps(db, {
  bookedByCustomerId,
  reservationDate,
  reservationTime,
  durationMin = 90,
  marginMin = TRAVEL_MARGIN_MIN
} = {}) {
  if (!bookedByCustomerId) return 0;
  await ensureReservationTransferSchema(db);
  const reqStart = toAbsoluteMinutes(reservationDate, reservationTime);
  if (reqStart === null) return 0;

  const dates = adjacentDates(reservationDate);
  const datePh = dates.map(() => '?').join(',');
  const statusPh = ACTIVE_CONFLICT_STATUSES.map(() => '?').join(',');

  const rows = await db.prepare(`
    SELECT id, reservation_date, reservation_time, expected_duration_min
    FROM reservations
    WHERE booked_by_customer_id = ?
      AND booking_for_other = 1
      AND reservation_date IN (${datePh})
      AND status IN (${statusPh})
  `).all(bookedByCustomerId, ...dates, ...ACTIVE_CONFLICT_STATUSES);

  let count = 0;
  for (const r of rows) {
    const rStart = toAbsoluteMinutes(r.reservation_date, r.reservation_time);
    if (windowsOverlapWithMargin(reqStart, durationMin, rStart, r.expected_duration_min || 90, marginMin)) {
      count += 1;
    }
  }
  return count;
}

export async function cancelConflictingReservation(db, {
  reservationId,
  account,
  confirmForfeitDeposit = false,
  canAccess = null,
  recordOperationalEvent = null,
  notifyCustomer = null
} = {}) {
  await ensureReservationTransferSchema(db);
  const resRow = await db.prepare(`
    SELECT r.*, rest.name AS restaurant_name, rest.currency_code
    FROM reservations r
    JOIN restaurants rest ON rest.id = r.restaurant_id
    WHERE r.id=?
  `).get(reservationId);
  if (!resRow) throw makeConflictError(404, 'RESERVATION_NOT_FOUND', 'Reserva não encontrada.');

  if (typeof canAccess === 'function') {
    const allowed = await canAccess(db, account, resRow);
    if (!allowed) throw makeConflictError(403, 'FORBIDDEN', 'Você não tem permissão para cancelar esta reserva.');
  }

  if (['cancelled', 'completed', 'no_show'].includes(resRow.status)) {
    return { ok: true, already_closed: true, reservation_id: resRow.id, deposit_forfeited: false };
  }

  const hasPaidDeposit = resRow.deposit_status === 'paid' && Number(resRow.deposit_amount || 0) > 0;
  const activeOrders = await tableExists(db, 'table_orders')
    ? await db.prepare("SELECT id, status FROM table_orders WHERE reservation_id=? AND status IN ('pending','preparing','ready')").all(resRow.id)
    : [];
  const kdsStarted = activeOrders.some(o => o.status === 'preparing' || o.status === 'ready');

  if (hasPaidDeposit && !confirmForfeitDeposit) {
    throw makeConflictError(
      409,
      'DEPOSIT_FORFEIT_CONFIRMATION_REQUIRED',
      `Seu pedido em ${resRow.restaurant_name} já foi encaminhado à cozinha. Ao cancelar agora, o sinal de ${resRow.currency_code || 'PYG'} ${Number(resRow.deposit_amount).toLocaleString('pt-BR')} NÃO será reembolsado. Confirme para prosseguir.`,
      {
        requires_confirmation: true,
        deposit_amount: Number(resRow.deposit_amount),
        currency_code: resRow.currency_code || 'PYG',
        kds_started: kdsStarted,
        restaurant_name: resRow.restaurant_name
      }
    );
  }

  const cancelReason = hasPaidDeposit ? 'late_cancel_after_kds' : 'cancelled_to_replace';

  await db.prepare(`
    UPDATE reservations
    SET status='cancelled', cancellation_reason=?, updated_at=CURRENT_TIMESTAMP
    WHERE id=?
  `).run(cancelReason, resRow.id);

  // Cancelar pedidos pendentes/em preparo e tarefas KDS para evitar desperdício
  if (activeOrders.length > 0) {
    for (const ord of activeOrders) {
      await db.prepare("UPDATE table_orders SET status='cancelled', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(ord.id);
      if (await tableExists(db, 'kds_station_tasks')) {
        await db.prepare("UPDATE kds_station_tasks SET status='cancelled', updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND status <> 'station_ready'").run(ord.id);
      }
    }
  }

  // Liberar mesas associadas
  const linkedTables = await db.prepare('SELECT table_id FROM reservation_tables WHERE reservation_id=?').all(resRow.id);
  for (const lt of linkedTables) {
    await db.prepare(`
      UPDATE restaurant_tables
      SET current_status='available', current_reservation_id=NULL
      WHERE id=? AND current_reservation_id=?
    `).run(lt.table_id, resRow.id);
  }

  if (typeof recordOperationalEvent === 'function') {
    await recordOperationalEvent(db, {
      event_type: hasPaidDeposit ? 'late_cancel_after_kds' : 'reservation_cancelled',
      restaurant_id: resRow.restaurant_id,
      reservation_id: resRow.id,
      metadata: { reason: cancelReason, deposit_forfeited: hasPaidDeposit, deposit_amount: Number(resRow.deposit_amount || 0) }
    }).catch(() => {});
  }

  if (typeof notifyCustomer === 'function' && resRow.customer_id) {
    await notifyCustomer(db, resRow.customer_id, {
      category: 'reservation_cancelled',
      title: `Reserva cancelada em ${resRow.restaurant_name}`,
      body: hasPaidDeposit
        ? `Reserva cancelada com retenção do sinal de ${resRow.currency_code || 'PYG'} ${Number(resRow.deposit_amount).toLocaleString('pt-BR')}.`
        : 'Sua reserva foi cancelada e o horário foi liberado para uma nova reserva.',
      linkUrl: '/conta.html#reservas',
      channels: ['in_app']
    }).catch(() => {});
  }

  return {
    ok: true,
    reservation_id: resRow.id,
    cancellation_reason: cancelReason,
    deposit_forfeited: hasPaidDeposit,
    deposit_amount: Number(resRow.deposit_amount || 0),
    cancelled_orders_count: activeOrders.length
  };
}

async function getPartialPaymentsStateForReservation(db, reservationId) {
  if (!(await tableExists(db, 'table_partial_payments'))) {
    return { confirmedTotal: 0, pendingCount: 0 };
  }
  const rows = await db.prepare(`
    SELECT status, amount FROM table_partial_payments
    WHERE reservation_id=? AND status IN ('pending_waiter','confirmed')
  `).all(reservationId);
  let confirmedTotal = 0;
  let pendingCount = 0;
  for (const r of rows) {
    if (r.status === 'confirmed') confirmedTotal += Number(r.amount || 0);
    if (r.status === 'pending_waiter') pendingCount += 1;
  }
  return { confirmedTotal, pendingCount };
}

export async function createOwnershipTransferLink(db, {
  reservationId,
  account,
  depositHandling = 'keep_on_table',
  groupAssumesAll = false,
  canAccess = null
} = {}) {
  await ensureReservationTransferSchema(db);
  if (!account) throw makeConflictError(401, 'LOGIN_REQUIRED', 'Faça login para transferir sua reserva.');

  const resRow = await db.prepare(`
    SELECT r.*, rest.name AS restaurant_name, rest.currency_code
    FROM reservations r
    JOIN restaurants rest ON rest.id = r.restaurant_id
    WHERE r.id=?
  `).get(reservationId);
  if (!resRow) throw makeConflictError(404, 'RESERVATION_NOT_FOUND', 'Reserva não encontrada.');

  if (typeof canAccess === 'function') {
    const allowed = await canAccess(db, account, resRow);
    if (!allowed) throw makeConflictError(403, 'FORBIDDEN', 'Apenas o titular da reserva pode gerar o link de transferência.');
  }

  if (['cancelled', 'completed', 'no_show'].includes(resRow.status)) {
    throw makeConflictError(409, 'RESERVATION_NOT_ACTIVE', 'Esta reserva não está mais ativa para transferência.');
  }

  const partial = await getPartialPaymentsStateForReservation(db, resRow.id);
  if (partial.pendingCount > 0) {
    throw makeConflictError(
      409,
      'PENDING_PARTIAL_PAYMENT',
      'Aguarde o garçom confirmar o pagamento parcial em cartão na maquininha antes de transferir a reserva.'
    );
  }

  const ownerPaidAmount = Math.round(partial.confirmedTotal * 100) / 100;
  const assumesAll = Boolean(groupAssumesAll);
  if (ownerPaidAmount <= 0 && !assumesAll) {
    throw makeConflictError(
      400,
      'OWNER_PAYMENT_REQUIRED',
      'Pague sua parte antes de sair ou confirme que o grupo assumirá 100% da conta.'
    );
  }

  const handling = depositHandling === 'apply_to_departing_owner' ? 'apply_to_departing_owner' : 'keep_on_table';
  const paidDeposit = resRow.deposit_status === 'paid' ? Math.max(0, Number(resRow.deposit_amount || 0)) : 0;
  const depositAppliedAmount = handling === 'apply_to_departing_owner' ? paidDeposit : 0;

  // Cancela links pendentes anteriores desta mesma reserva
  await db.prepare(`
    UPDATE reservation_ownership_transfers
    SET status='cancelled'
    WHERE reservation_id=? AND status='pending'
  `).run(resRow.id);

  const transferId = randomUUID();
  const shareToken = `tr-${randomBytes(16).toString('base64url')}`;
  const expiresAt = new Date(Date.now() + TRANSFER_TOKEN_TTL_MIN * 60 * 1000).toISOString();

  await db.prepare(`
    INSERT INTO reservation_ownership_transfers (
      id, reservation_id, restaurant_id, from_customer_id, from_user_id, from_customer_name, from_customer_email,
      share_token, status, deposit_handling, deposit_applied_amount, owner_paid_amount, group_assumes_all, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)
  `).run(
    transferId,
    resRow.id,
    resRow.restaurant_id,
    resRow.customer_id || account.customer_id || null,
    account.user_id || null,
    resRow.customer_name || account.name || 'Titular',
    resRow.customer_email || account.email || null,
    shareToken,
    handling,
    depositAppliedAmount,
    ownerPaidAmount,
    assumesAll ? 1 : 0,
    expiresAt
  );

  return {
    transfer_id: transferId,
    share_token: shareToken,
    share_path: `/reserva.html?transfer_token=${encodeURIComponent(shareToken)}`,
    deposit_handling: handling,
    deposit_applied_amount: depositAppliedAmount,
    owner_paid_amount: ownerPaidAmount,
    group_assumes_all: assumesAll,
    expires_at: expiresAt
  };
}

export async function getOwnershipTransferDetails(db, shareToken) {
  await ensureReservationTransferSchema(db);
  const tr = await db.prepare(`
    SELECT t.*, r.reservation_date, r.reservation_time, r.status AS reservation_status,
           r.deposit_status, r.deposit_amount, r.adults_count, r.children_count,
           rest.name AS restaurant_name, rest.slug AS restaurant_slug, rest.currency_code
    FROM reservation_ownership_transfers t
    JOIN reservations r ON r.id = t.reservation_id
    JOIN restaurants rest ON rest.id = t.restaurant_id
    WHERE t.share_token=?
  `).get(shareToken);
  if (!tr) throw makeConflictError(404, 'TRANSFER_NOT_FOUND', 'Link de transferência inválido ou não encontrado.');

  const isExpired = tr.status === 'pending' && Date.parse(tr.expires_at) < Date.now();
  const effectiveStatus = isExpired ? 'expired' : tr.status;
  const fromFirst = String(tr.from_customer_name || 'Titular').trim().split(/\s+/)[0];

  const tblRow = await db.prepare(`
    SELECT t.table_code FROM restaurant_tables t
    JOIN reservation_tables rt ON rt.table_id=t.id
    WHERE rt.reservation_id=? LIMIT 1
  `).get(tr.reservation_id);

  return {
    transfer_id: tr.id,
    reservation_id: tr.reservation_id,
    restaurant_name: tr.restaurant_name,
    restaurant_slug: tr.restaurant_slug,
    currency_code: tr.currency_code || 'PYG',
    table_code: tblRow?.table_code || null,
    reservation_date: tr.reservation_date,
    reservation_time: tr.reservation_time,
    reservation_status: tr.reservation_status,
    from_owner_first_name: fromFirst,
    deposit_handling: tr.deposit_handling,
    deposit_status: tr.deposit_status,
    deposit_amount: Number(tr.deposit_amount || 0),
    deposit_applied_amount: Number(tr.deposit_applied_amount || 0),
    owner_paid_amount: Number(tr.owner_paid_amount || 0),
    group_assumes_all: Boolean(tr.group_assumes_all),
    status: effectiveStatus,
    expires_at: tr.expires_at
  };
}

export async function acceptOwnershipTransfer(db, {
  shareToken,
  account,
  notifyCustomer = null,
  recordOperationalEvent = null
} = {}) {
  await ensureReservationTransferSchema(db);
  if (!account || !account.user_id) {
    throw makeConflictError(401, 'LOGIN_REQUIRED', 'Faça login na sua conta para aceitar a titularidade desta mesa.');
  }
  if (!account.customer_id) {
    throw makeConflictError(403, 'CUSTOMER_PROFILE_REQUIRED', 'Ative seu perfil de cliente para assumir esta reserva.');
  }

  const tr = await db.prepare('SELECT * FROM reservation_ownership_transfers WHERE share_token=?').get(shareToken);
  if (!tr) throw makeConflictError(404, 'TRANSFER_NOT_FOUND', 'Link de transferência inválido ou não encontrado.');
  if (tr.status !== 'pending') {
    throw makeConflictError(409, 'TRANSFER_ALREADY_RESOLVED', 'Este link de transferência já foi utilizado ou cancelado.');
  }
  if (Date.parse(tr.expires_at) < Date.now()) {
    await db.prepare("UPDATE reservation_ownership_transfers SET status='expired' WHERE id=?").run(tr.id);
    throw makeConflictError(400, 'TRANSFER_EXPIRED', 'Este link de transferência expirou. Peça um novo ao titular da mesa.');
  }
  if (tr.from_customer_id && String(tr.from_customer_id) === String(account.customer_id)) {
    throw makeConflictError(400, 'CANNOT_TRANSFER_TO_SELF', 'Você já é o titular atual desta reserva.');
  }

  const resRow = await db.prepare(`
    SELECT r.*, rest.name AS restaurant_name
    FROM reservations r
    JOIN restaurants rest ON rest.id = r.restaurant_id
    WHERE r.id=?
  `).get(tr.reservation_id);
  if (!resRow || ['cancelled', 'completed', 'no_show'].includes(resRow.status)) {
    throw makeConflictError(409, 'RESERVATION_NOT_ACTIVE', 'A reserva não está mais ativa.');
  }

  const partial = await getPartialPaymentsStateForReservation(db, resRow.id);
  if (partial.pendingCount > 0) {
    throw makeConflictError(
      409,
      'PENDING_PARTIAL_PAYMENT',
      'Há um pagamento parcial em cartão aguardando confirmação do garçom. Aguarde a confirmação antes de aceitar.'
    );
  }

  // Validação obrigatória: agenda do NOVO titular deve estar limpa!
  const conflicts = await findCustomerTimeConflicts(db, {
    customerId: account.customer_id,
    customerEmail: account.email,
    customerPhone: account.phone || account.profiles?.customer?.phone_e164 || null,
    reservationDate: resRow.reservation_date,
    reservationTime: resRow.reservation_time,
    durationMin: resRow.expected_duration_min || 90,
    excludeReservationId: resRow.id
  });
  if (conflicts.length > 0) {
    const c = conflicts[0];
    throw makeConflictError(
      409,
      'CUSTOMER_TIME_CONFLICT',
      `Você já possui uma reserva ativa em ${c.restaurant_name} (${c.reservation_date} às ${c.reservation_time}) e não pode assumir esta mesa.`,
      { conflict: c }
    );
  }

  const newName = account.name || `${account.first_name || ''} ${account.last_name || ''}`.trim() || account.email;
  const newPhone = account.phone || account.profiles?.customer?.phone_e164 || resRow.customer_phone;

  await db.prepare(`
    UPDATE reservations
    SET original_customer_id = COALESCE(original_customer_id, customer_id),
        customer_id = ?,
        customer_name = ?,
        customer_email = ?,
        customer_phone = ?,
        deposit_applied_to_transfer = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    account.customer_id,
    newName,
    account.email,
    newPhone,
    Number(tr.deposit_applied_amount || 0),
    resRow.id
  );

  await db.prepare(`
    UPDATE reservation_ownership_transfers
    SET status='accepted',
        to_customer_id=?,
        to_user_id=?,
        to_customer_name=?,
        to_customer_email=?,
        accepted_at=CURRENT_TIMESTAMP
    WHERE id=?
  `).run(account.customer_id, account.user_id, newName, account.email, tr.id);

  if (typeof recordOperationalEvent === 'function') {
    await recordOperationalEvent(db, {
      event_type: 'reservation_ownership_transferred',
      restaurant_id: resRow.restaurant_id,
      reservation_id: resRow.id,
      metadata: {
        from_customer_id: tr.from_customer_id,
        to_customer_id: account.customer_id,
        from_name: tr.from_customer_name,
        to_name: newName,
        deposit_handling: tr.deposit_handling
      }
    }).catch(() => {});
  }

  if (typeof notifyCustomer === 'function') {
    if (tr.from_customer_id) {
      await notifyCustomer(db, tr.from_customer_id, {
        category: 'reservation_transfer',
        title: `Reserva transferida — ${resRow.restaurant_name}`,
        body: `${newName} assumiu a titularidade da mesa. Sua agenda está liberada para novas reservas.`,
        linkUrl: '/conta.html#reservas',
        channels: ['in_app']
      }).catch(() => {});
    }
    await notifyCustomer(db, account.customer_id, {
      category: 'reservation_transfer',
      title: `Você assumiu a reserva — ${resRow.restaurant_name}`,
      body: `Você agora é o titular responsável pelo fechamento da mesa (${resRow.reservation_date} às ${resRow.reservation_time}).`,
      linkUrl: '/conta.html#reservas',
      channels: ['in_app']
    }).catch(() => {});
  }

  return {
    ok: true,
    reservation_id: resRow.id,
    restaurant_name: resRow.restaurant_name,
    new_owner_name: newName,
    previous_owner_released: true,
    deposit_handling: tr.deposit_handling,
    deposit_applied_amount: Number(tr.deposit_applied_amount || 0)
  };
}
