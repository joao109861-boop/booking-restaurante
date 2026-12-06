import { randomUUID } from 'node:crypto';
import { DEPOSIT_PAYMENT_METHODS, DEPOSIT_TTL_MINUTES, PaymentProvider } from './provider.js';

export function buildSimulatedPixPayload({ paymentId, amount, currencyCode, restaurantName }) {
  const safeName = String(restaurantName || 'BOOKING RESTAURANTE')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .slice(0, 25)
    .toUpperCase();
  const safeAmount = Number(amount || 0).toFixed(2);
  return `00020126360014BR.GOV.BCB.PIX0114SANDBOX-BOOKING520400005303${currencyCode === 'BRL' ? '986' : '600'}5406${safeAmount}5802PY5915${safeName || 'BOOKING'}6009ASUNCION62140510${paymentId.slice(0, 10)}6304SIMU`;
}

export class MockPaymentProvider extends PaymentProvider {
  constructor() {
    super('MOCK_SANDBOX');
  }

  async createDepositIntent({
    reservationId,
    amount,
    currencyCode = 'PYG',
    method = 'pix_qr',
    restaurantName = '',
    ttlMinutes = DEPOSIT_TTL_MINUTES,
    nowMs = Date.now()
  }) {
    const paymentId = randomUUID();
    const shareToken = `pay_${randomUUID().replace(/-/g, '').slice(0, 18)}`;
    const normalizedMethod = DEPOSIT_PAYMENT_METHODS.includes(method) ? method : 'pix_qr';
    const expiresAt = new Date(nowMs + ttlMinutes * 60 * 1000).toISOString();

    return {
      id: paymentId,
      reservation_id: reservationId,
      provider: this.name,
      method: normalizedMethod,
      amount: Number(amount || 0),
      currency_code: currencyCode || 'PYG',
      status: 'pending',
      share_token: shareToken,
      qr_payload: buildSimulatedPixPayload({ paymentId, amount, currencyCode, restaurantName }),
      payer_name: null,
      expires_at: expiresAt,
      paid_at: null,
      approved_by: null
    };
  }

  async simulateAction(payment, action, { payerName = null, nowIso = new Date().toISOString() } = {}) {
    if (!payment) throw new Error('Pagamento não encontrado.');
    if (payment.status === 'paid') {
      return { paymentStatus: 'paid', reservationStatus: 'confirmed', depositStatus: 'paid', paidAt: payment.paid_at || nowIso };
    }
    if (payment.status === 'expired') {
      throw new Error('O prazo deste pagamento expirou. Faça uma nova reserva.');
    }

    if (action === 'approve') {
      return {
        paymentStatus: 'paid',
        reservationStatus: 'confirmed',
        depositStatus: 'paid',
        paidAt: nowIso,
        payerName: payerName ? String(payerName).trim().slice(0, 120) : payment.payer_name,
        approvedBy: 'sandbox_simulator'
      };
    }

    if (action === 'decline') {
      return {
        paymentStatus: 'failed',
        reservationStatus: 'pending',
        depositStatus: 'pending',
        paidAt: null,
        payerName: payerName ? String(payerName).trim().slice(0, 120) : payment.payer_name,
        approvedBy: null
      };
    }

    if (action === 'expire') {
      return {
        paymentStatus: 'expired',
        reservationStatus: 'cancelled',
        depositStatus: 'pending',
        paidAt: null,
        approvedBy: null
      };
    }

    throw new Error('Ação de simulação inválida. Utilize approve, decline ou expire.');
  }
}
