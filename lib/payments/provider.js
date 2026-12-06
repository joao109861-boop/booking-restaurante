export const DEPOSIT_PAYMENT_METHODS = ['pix_qr', 'card', 'manual_whatsapp', 'cash'];
export const DEPOSIT_TTL_MINUTES = 15;

export class PaymentProvider {
  constructor(name = 'UNKNOWN') {
    this.name = name;
  }

  async createDepositIntent(_params) {
    throw new Error('createDepositIntent() deve ser implementado pelo provedor.');
  }

  async simulateAction(_payment, _action, _options = {}) {
    throw new Error('simulateAction() deve ser implementado pelo provedor.');
  }
}
