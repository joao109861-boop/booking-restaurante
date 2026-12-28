/**
 * Fase 2 — Pagamentos Parciais / Adiantamentos na Mesa (sem pedir a conta).
 *
 * - Suporta 3 modos: `items` (inclusive fração de item compartilhado), `custom_amount` e `fraction`.
 * - Gorjeta opcional registrada em separado (não reduz o saldo aberto dos itens).
 * - Fluxo híbrido anti-fraude:
 *   - `pix_qr` / `card_online` (ou lançado pela equipe): `confirmed` imediato.
 *   - `card_machine` / `cash` (solicitado pelo cliente): `pending_waiter` + chamado prioritário;
 *     só abate o saldo após confirmação de equipe (`staff`/`manager`/`master`).
 */
import { randomUUID } from 'node:crypto';

const schemaReadyDbs = new WeakSet();

const METHOD_LABELS = {
  pix_qr: 'PIX / QR Pago',
  card_online: 'Cartão Online',
  card_machine: 'Cartão na Maquininha',
  cash: 'Dinheiro'
};

function makePartialError(status, code, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function roundMoney(v) {
  return Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
}

export async function ensurePartialPaymentsSchema(db) {
  if (db && typeof db === 'object' && schemaReadyDbs.has(db)) return;

  await db.exec(`
CREATE TABLE IF NOT EXISTS table_partial_payments (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  table_session_id TEXT,
  reservation_id TEXT,
  payer_name TEXT NOT NULL,
  payer_user_id TEXT,
  payer_customer_id TEXT,
  mode TEXT NOT NULL CHECK(mode IN ('items','custom_amount','fraction')),
  method TEXT NOT NULL CHECK(method IN ('pix_qr','card_online','card_machine','cash')),
  method_name TEXT NOT NULL,
  amount REAL NOT NULL CHECK(amount > 0),
  tip_amount REAL NOT NULL DEFAULT 0 CHECK(tip_amount >= 0),
  items_json TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('pending_waiter','confirmed','cancelled')),
  waiter_call_id TEXT,
  confirmed_by TEXT,
  confirmed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_partial_pay_session ON table_partial_payments(table_session_id, status);
CREATE INDEX IF NOT EXISTS idx_partial_pay_res ON table_partial_payments(reservation_id, status);
CREATE INDEX IF NOT EXISTS idx_partial_pay_rest_status ON table_partial_payments(restaurant_id, status);
  `);

  if (db && typeof db === 'object') schemaReadyDbs.add(db);
}

export function calculatePartialAmount({
  mode,
  customAmount = null,
  fractionNumerator = 1,
  fractionDenominator = 1,
  selectedItems = [],
  openItems = [],
  remainingBalance = 0
} = {}) {
  const cleanMode = String(mode || 'custom_amount').trim().toLowerCase();
  const rem = roundMoney(Math.max(0, Number(remainingBalance || 0)));
  let amount = 0;
  let resolvedItems = [];

  if (cleanMode === 'items') {
    if (!Array.isArray(selectedItems) || !selectedItems.length) {
      throw makePartialError(400, 'INVALID_PARTIAL_ITEMS', 'Selecione ao menos um item para pagar parcialmente.');
    }
    const itemMap = new Map((openItems || []).map(it => [String(it.id), it]));
    for (const sel of selectedItems) {
      const it = itemMap.get(String(sel?.item_id || sel?.id || ''));
      if (!it) throw makePartialError(400, 'ITEM_NOT_FOUND', 'Um dos itens selecionados não pertence a esta mesa.');
      const qty = Number(sel?.quantity ?? it.quantity ?? 1);
      const frac = Number(sel?.share_fraction ?? 1);
      if (!Number.isFinite(qty) || qty <= 0 || qty > Number(it.quantity || 1) + 0.001) {
        throw makePartialError(400, 'INVALID_PARTIAL_QUANTITY', 'Quantidade inválida para o item selecionado.');
      }
      if (!Number.isFinite(frac) || frac <= 0 || frac > 1) {
        throw makePartialError(400, 'INVALID_PARTIAL_FRACTION', 'Fração do item deve ser maior que 0 e no máximo 1.');
      }
      const partVal = roundMoney(Number(it.unit_price || 0) * qty * frac);
      amount += partVal;
      resolvedItems.push({
        item_id: it.id,
        product_name: it.product_name,
        quantity: qty,
        share_fraction: frac,
        unit_price: Number(it.unit_price || 0),
        amount: partVal
      });
    }
    amount = roundMoney(amount);
  } else if (cleanMode === 'fraction') {
    const num = Number(fractionNumerator);
    const den = Number(fractionDenominator);
    if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0 || num > den) {
      throw makePartialError(400, 'INVALID_PARTIAL_FRACTION', 'Fração inválida (ex.: 1 de 4).');
    }
    amount = roundMoney((rem * num) / den);
  } else if (cleanMode === 'custom_amount') {
    amount = roundMoney(Number(customAmount));
  } else {
    throw makePartialError(400, 'INVALID_PARTIAL_MODE', 'Modo inválido. Use items, custom_amount ou fraction.');
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    throw makePartialError(400, 'INVALID_PARTIAL_AMOUNT', 'O valor do pagamento parcial deve ser maior que zero.');
  }
  if (amount > rem + 0.01) {
    throw makePartialError(
      400,
      'PARTIAL_PAYMENT_EXCEEDS_BALANCE',
      `O valor informado (${amount.toFixed(2)}) ultrapassa o saldo em aberto da mesa (${rem.toFixed(2)}). Utilize o campo de gorjeta para valores extras.`,
      { remaining_balance: rem, requested_amount: amount }
    );
  }

  return { mode: cleanMode, amount: Math.min(amount, rem), resolvedItems };
}

export async function listActivePartialPayments(db, {
  restaurantId,
  tableId = null,
  tableSessionId = null,
  reservationId = null
} = {}) {
  try {
    const rowExists = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='table_partial_payments'").get();
    if (!rowExists) {
      return { confirmed: [], pending: [], confirmedTotal: 0, confirmedTipsTotal: 0, pendingTotal: 0 };
    }
  } catch {
    return { confirmed: [], pending: [], confirmedTotal: 0, confirmedTipsTotal: 0, pendingTotal: 0 };
  }

  let rows = [];
  if (tableSessionId && reservationId) {
    rows = await db.prepare(`
      SELECT * FROM table_partial_payments
      WHERE restaurant_id=? AND status IN ('confirmed','pending_waiter')
        AND (table_session_id=? OR reservation_id=?)
      ORDER BY created_at ASC
    `).all(restaurantId, tableSessionId, reservationId);
  } else if (tableSessionId) {
    rows = await db.prepare(`
      SELECT * FROM table_partial_payments
      WHERE restaurant_id=? AND status IN ('confirmed','pending_waiter') AND table_session_id=?
      ORDER BY created_at ASC
    `).all(restaurantId, tableSessionId);
  } else if (reservationId) {
    rows = await db.prepare(`
      SELECT * FROM table_partial_payments
      WHERE restaurant_id=? AND status IN ('confirmed','pending_waiter') AND reservation_id=?
      ORDER BY created_at ASC
    `).all(restaurantId, reservationId);
  } else if (tableId) {
    rows = await db.prepare(`
      SELECT * FROM table_partial_payments
      WHERE restaurant_id=? AND table_id=? AND status IN ('confirmed','pending_waiter')
      ORDER BY created_at ASC
    `).all(restaurantId, tableId);
  }

  const confirmed = [];
  const pending = [];
  let confirmedTotal = 0;
  let confirmedTipsTotal = 0;
  let pendingTotal = 0;

  for (const r of rows) {
    const item = {
      ...r,
      amount: roundMoney(r.amount),
      tip_amount: roundMoney(r.tip_amount),
      items: (() => { try { return r.items_json ? JSON.parse(r.items_json) : []; } catch { return []; } })()
    };
    if (r.status === 'confirmed') {
      confirmed.push(item);
      confirmedTotal += item.amount;
      confirmedTipsTotal += item.tip_amount;
    } else if (r.status === 'pending_waiter') {
      pending.push(item);
      pendingTotal += item.amount;
    }
  }

  return {
    confirmed,
    pending,
    confirmedTotal: roundMoney(confirmedTotal),
    confirmedTipsTotal: roundMoney(confirmedTipsTotal),
    pendingTotal: roundMoney(pendingTotal)
  };
}

export async function createTablePartialPayment(db, {
  table,
  summary,
  body,
  account = null,
  initiatedByStaff = false,
  recordOperationalEvent = null
} = {}) {
  await ensurePartialPaymentsSchema(db);
  if (!summary?.hasActiveTableContext) {
    throw makePartialError(409, 'TABLE_NOT_OCCUPIED', 'A mesa não possui sessão ativa para pagamento parcial.');
  }

  const tipAmount = roundMoney(Number(body?.tip_amount || 0));
  if (!Number.isFinite(tipAmount) || tipAmount < 0) {
    throw makePartialError(400, 'INVALID_TIP_AMOUNT', 'Gorjeta inválida. Informe um valor igual ou maior que zero.');
  }

  const method = String(body?.method || 'pix_qr').trim().toLowerCase();
  if (!METHOD_LABELS[method]) {
    throw makePartialError(400, 'INVALID_PAYMENT_METHOD', 'Forma de pagamento inválida. Use pix_qr, card_online, card_machine ou cash.');
  }

  const calc = calculatePartialAmount({
    mode: body?.mode || 'custom_amount',
    customAmount: body?.amount,
    fractionNumerator: body?.fraction_numerator ?? 1,
    fractionDenominator: body?.fraction_denominator ?? 1,
    selectedItems: body?.items || [],
    openItems: summary.items || [],
    remainingBalance: summary.netTotalAmount
  });

  const payerName = String(body?.payer_name || account?.name || 'Integrante da Mesa').trim().slice(0, 100);
  const needsWaiterConfirm = !initiatedByStaff && (method === 'card_machine' || method === 'cash');
  const status = needsWaiterConfirm ? 'pending_waiter' : 'confirmed';
  const id = randomUUID();
  let waiterCallId = null;

  if (needsWaiterConfirm) {
    waiterCallId = randomUUID();
    try {
      await db.prepare(`
        INSERT INTO waiter_calls (id, restaurant_id, table_id, reservation_id, status)
        VALUES (?, ?, ?, ?, 'pending')
      `).run(waiterCallId, table.restaurant_id, table.id, summary.reservation?.id || table.current_reservation_id || null);
    } catch {
      waiterCallId = null;
    }
  }

  await db.prepare(`
    INSERT INTO table_partial_payments (
      id, restaurant_id, table_id, table_session_id, reservation_id,
      payer_name, payer_user_id, payer_customer_id,
      mode, method, method_name, amount, tip_amount, items_json,
      status, waiter_call_id, confirmed_by, confirmed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    table.restaurant_id,
    table.id,
    summary.activeSess?.id || null,
    summary.reservation?.id || table.current_reservation_id || null,
    payerName,
    account?.user_id || null,
    account?.customer_id || null,
    calc.mode,
    method,
    METHOD_LABELS[method],
    calc.amount,
    tipAmount,
    calc.resolvedItems.length ? JSON.stringify(calc.resolvedItems) : null,
    status,
    waiterCallId,
    status === 'confirmed' ? (initiatedByStaff ? (account?.name || 'Garçom') : 'auto_online') : null,
    status === 'confirmed' ? new Date().toISOString() : null
  );

  const balanceAfter = roundMoney(Math.max(0, Number(summary.netTotalAmount || 0) - (status === 'confirmed' ? calc.amount : 0)));
  const balanceCleared = status === 'confirmed' && balanceAfter <= 0.01;

  if (typeof recordOperationalEvent === 'function') {
    await recordOperationalEvent(db, {
      event_type: status === 'confirmed' ? 'partial_payment_confirmed' : 'partial_payment_requested',
      restaurant_id: table.restaurant_id,
      table_id: table.id,
      table_session_id: summary.activeSess?.id || null,
      reservation_id: summary.reservation?.id || table.current_reservation_id || null,
      metadata: { partial_payment_id: id, mode: calc.mode, method, amount: calc.amount, tip_amount: tipAmount, status }
    }).catch(() => {});
  }

  const created = await db.prepare('SELECT * FROM table_partial_payments WHERE id=?').get(id);
  return {
    partial_payment: {
      ...created,
      amount: roundMoney(created.amount),
      tip_amount: roundMoney(created.tip_amount),
      items: calc.resolvedItems
    },
    balance_before: roundMoney(summary.netTotalAmount),
    balance_after: balanceAfter,
    balance_cleared: balanceCleared,
    table_remains_open: true,
    requires_waiter_confirmation: needsWaiterConfirm
  };
}

export async function confirmPartialPayment(db, {
  paymentId,
  restaurantId,
  confirmedBy = 'Garçom',
  recordOperationalEvent = null
} = {}) {
  await ensurePartialPaymentsSchema(db);
  const row = await db.prepare(`
    SELECT * FROM table_partial_payments WHERE id=? AND restaurant_id=?
  `).get(paymentId, restaurantId);
  if (!row) throw makePartialError(404, 'PARTIAL_PAYMENT_NOT_FOUND', 'Pagamento parcial não encontrado.');
  if (row.status === 'cancelled') throw makePartialError(409, 'PARTIAL_PAYMENT_CANCELLED', 'Este pagamento parcial foi cancelado.');
  if (row.status === 'confirmed') return { ok: true, already_confirmed: true, partial_payment: row };

  const nowIso = new Date().toISOString();
  await db.prepare(`
    UPDATE table_partial_payments
    SET status='confirmed', confirmed_by=?, confirmed_at=?
    WHERE id=?
  `).run(String(confirmedBy || 'Garçom').slice(0, 80), nowIso, row.id);

  if (row.waiter_call_id) {
    try {
      await db.prepare("UPDATE waiter_calls SET status='attended', attended_at=COALESCE(attended_at, CURRENT_TIMESTAMP), waiter_name=COALESCE(waiter_name, ?) WHERE id=?").run(confirmedBy, row.waiter_call_id);
    } catch {}
  }

  if (typeof recordOperationalEvent === 'function') {
    await recordOperationalEvent(db, {
      event_type: 'partial_payment_confirmed',
      restaurant_id: row.restaurant_id,
      table_id: row.table_id,
      table_session_id: row.table_session_id || null,
      reservation_id: row.reservation_id || null,
      metadata: { partial_payment_id: row.id, amount: Number(row.amount || 0), tip_amount: Number(row.tip_amount || 0), confirmed_by: confirmedBy }
    }).catch(() => {});
  }

  const updated = await db.prepare('SELECT * FROM table_partial_payments WHERE id=?').get(row.id);
  return { ok: true, partial_payment: updated };
}
