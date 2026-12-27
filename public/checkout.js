// ==========================================================================
// CHECKOUT & PAGAMENTO DA MESA — BOOKING RESTAURANTES
// ==========================================================================

const $ = id => document.getElementById(id);
const urlParams = new URLSearchParams(location.search);

const state = {
  token: urlParams.get('token') || '',
  origin: urlParams.get('origin') || 'tablet', // 'tablet' ou 'garcom'
  table: null,
  reservation: null,
  items: [],
  totalAmount: 0,
  depositPaidAmount: 0,
  totalPaid: 0,
  remainingAmount: 0,
  currencyCode: 'PYG',
  splitType: 'equal', // 'equal' ou 'custom'
  payersCount: 1,
  currentPayerIndex: 1,
  selectedMethod: 'credit_card',
  completedPayments: []
};

const methodLabels = {
  credit_card: 'Cartão de Crédito',
  debit_card: 'Cartão de Débito',
  cash: 'Dinheiro (Efectivo)',
  pix_qr: 'PIX / QR Pago'
};

function formatCurrency(amount) {
  return `${Math.round(amount || 0).toLocaleString('pt-BR')} ${state.currencyCode}`;
}

function notice(msg, isError = true) {
  const n = $('notice');
  if (!n) return;
  n.innerHTML = msg ? `<div class="notice ${isError ? 'error' : 'success'}" style="margin-bottom: 1rem;">${msg}</div>` : '';
  if (!isError) {
    setTimeout(() => { if (n) n.innerHTML = ''; }, 4000);
  }
}

// Carregar Dados da Comanda da Mesa
async function loadCheckoutSummary() {
  if (!state.token) {
    notice('Token da mesa não informado na URL.', true);
    return;
  }

  try {
    const res = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/checkout-summary`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao carregar comanda para checkout.');

    state.table = data.table;
    state.reservation = data.reservation;
    state.items = data.items || [];
    state.totalAmount = Number(data.total_amount || 0);
    state.depositPaidAmount = Number(data.deposit_paid_amount || 0);
    state.partialPaidAmount = Number(data.partial_paid_amount || 0);
    state.partialTipsAmount = Number(data.partial_tips_amount || 0);
    state.remainingAmount = Math.max(0, state.totalAmount - state.depositPaidAmount - state.partialPaidAmount - state.totalPaid);
    state.currencyCode = data.currency_code || 'PYG';

    // Atualiza cabeçalho
    $('checkoutTitle').textContent = `Checkout — ${state.table.table_code}`;
    $('checkoutTableSubtitle').textContent = `${state.table.restaurant_name} · ${state.table.area_name || 'Salão'} ${state.reservation ? `· Cliente: ${state.reservation.customer_name}` : ''}`;
    $('currencyPrefix').textContent = state.currencyCode === 'PYG' ? '₲' : state.currencyCode;

    // Ajusta link de retorno
    if (state.origin === 'garcom') {
      $('btnBackOrigin').href = '/garcom.html';
      $('btnBackOrigin').textContent = '← Voltar ao Terminal do Garçom';
    } else {
      $('btnBackOrigin').href = '/mesa.html';
      $('btnBackOrigin').textContent = '← Voltar à Mesa';
    }

    renderComandaItems();
    updateAmountsDisplay();
    recalculateSplit();
  } catch (err) {
    notice(err.message, true);
  }
}

// Renderiza Itens Consumidos
function renderComandaItems() {
  const list = $('comandaItemsList');
  list.innerHTML = '';
  $('itemsCountBadge').textContent = `${state.items.length} ${state.items.length === 1 ? 'item' : 'itens'}`;

  if (!state.items.length) {
    list.innerHTML = '<p class="empty-state">Nenhum consumo adicional registrado na comanda.</p>';
    return;
  }

  state.items.forEach(item => {
    const row = document.createElement('div');
    row.className = 'comanda-item-row';
    row.innerHTML = `
      <div class="item-left">
        <span class="item-qty">${item.quantity}x</span>
        <div>
          <div class="item-name">${item.product_name}</div>
          ${item.options_summary ? `<small style="color:#94a3b8; font-size:0.75rem;">${item.options_summary}</small>` : ''}
        </div>
      </div>
      <div class="item-price">${formatCurrency(item.total_price)}</div>
    `;
    list.appendChild(row);
  });
}

// Atualiza Totais
function updateAmountsDisplay() {
  $('comandaTotalAmount').textContent = formatCurrency(state.totalAmount);
  const depRow = $('comandaDepositRow');
  if (depRow) {
    depRow.hidden = !(state.depositPaidAmount > 0);
    if (state.depositPaidAmount > 0 && $('comandaDepositAmount')) {
      $('comandaDepositAmount').textContent = `-${formatCurrency(state.depositPaidAmount)}`;
    }
  }
  $('comandaTotalPaid').textContent = formatCurrency(state.totalPaid + Number(state.partialPaidAmount || 0));
  $('comandaRemainingAmount').textContent = formatCurrency(state.remainingAmount);
}

// Recalcula Divisão entre Pagantes
function recalculateSplit() {
  $('payersCountDisplay').textContent = state.payersCount;
  $('btnDecrementPayer').disabled = (state.payersCount <= 1);

  const summary = $('splitSummaryText');
  const inputAmount = $('inputPayerAmount');
  const btnPayRemainingBox = $('btnPayRemainingBox');

  if (state.splitType === 'equal') {
    const equalShare = Math.round(state.totalAmount / state.payersCount);
    summary.textContent = state.payersCount === 1
      ? 'Pagamento integral em 1 parcela única.'
      : `${state.payersCount} cotas iguais de aprox. ${formatCurrency(equalShare)} cada.`;

    if (state.currentPayerIndex === state.payersCount) {
      inputAmount.value = Math.max(0, state.remainingAmount);
    } else {
      inputAmount.value = Math.min(equalShare, state.remainingAmount);
    }
    btnPayRemainingBox.hidden = true;
  } else {
    // Valores Distintos
    summary.textContent = `Cada pagante escolhe quanto irá pagar (${state.payersCount} ${state.payersCount === 1 ? 'pagante' : 'pagantes'}).`;
    
    // Se for o último pagante, sugere o saldo restante e exibe o botão Pagar Restante
    if (state.currentPayerIndex >= state.payersCount) {
      inputAmount.value = Math.max(0, state.remainingAmount);
      btnPayRemainingBox.hidden = false;
      $('payRemainingVal').textContent = formatCurrency(state.remainingAmount);
    } else {
      btnPayRemainingBox.hidden = true;
      if (!inputAmount.value || Number(inputAmount.value) <= 0 || Number(inputAmount.value) > state.remainingAmount) {
        inputAmount.value = Math.round(state.remainingAmount / (state.payersCount - state.currentPayerIndex + 1));
      }
    }
  }

  updateActivePayerBadge();
}

// Atualiza cabeçalho do pagante ativo
function updateActivePayerBadge() {
  $('activePayerTitle').textContent = `Pagante ${state.currentPayerIndex} de ${state.payersCount}`;
  $('btnConfirmCurrentPayer').textContent = `✓ Confirmar Pagamento do Pagante ${state.currentPayerIndex}`;
}

// Confirmação de Pagamento de um Pagante
async function confirmCurrentPayer() {
  const inputAmount = $('inputPayerAmount');
  const amountToPay = Number(inputAmount.value || 0);

  if (amountToPay <= 0) {
    notice('Informe um valor de pagamento válido superior a zero.', true);
    inputAmount.focus();
    return;
  }

  if (amountToPay > state.remainingAmount) {
    notice(`O valor informado (${formatCurrency(amountToPay)}) excede o saldo restante da comanda (${formatCurrency(state.remainingAmount)}).`, true);
    return;
  }

  // Registra o pagamento do pagante atual
  const paymentEntry = {
    payer_index: state.currentPayerIndex,
    amount: amountToPay,
    method: state.selectedMethod,
    method_name: methodLabels[state.selectedMethod] || state.selectedMethod,
    timestamp: new Date().toISOString()
  };

  state.completedPayments.push(paymentEntry);
  state.totalPaid += amountToPay;
  state.remainingAmount = Math.max(0, state.totalAmount - state.depositPaidAmount - Number(state.partialPaidAmount || 0) - state.totalPaid);

  renderCompletedPayments();
  updateAmountsDisplay();

  // Verifica se o saldo foi 100% quitado
  if (state.remainingAmount <= 0) {
    await completeCheckout();
    return;
  }

  // Se ainda sobrou saldo, avança para o próximo pagante
  if (state.currentPayerIndex < state.payersCount) {
    state.currentPayerIndex++;
    notice(`Pagamento do Pagante ${state.currentPayerIndex - 1} registrado com sucesso! Agora é a vez do Pagante ${state.currentPayerIndex}.`, false);
  } else {
    // Esgotaram os pagantes mas sobrou saldo (em caso de valores distintos informados abaixo do total)
    state.payersCount++;
    state.currentPayerIndex++;
    notice(`Ainda resta um saldo de ${formatCurrency(state.remainingAmount)}. Um pagante adicional foi adicionado para concluir o fechamento.`, false);
  }

  recalculateSplit();
}

// Renderiza Lista de Pagamentos Concluídos
function renderCompletedPayments() {
  const box = $('completedPaymentsBox');
  const list = $('completedPaymentsList');
  if (!state.completedPayments.length) {
    box.hidden = true;
    return;
  }

  box.hidden = false;
  list.innerHTML = '';
  state.completedPayments.forEach(p => {
    const row = document.createElement('div');
    row.className = 'completed-payment-row';
    row.innerHTML = `
      <div class="cp-left">
        <strong>Pagante ${p.payer_index}</strong>
        <span class="cp-badge">${p.method_name}</span>
      </div>
      <div class="cp-amount">${formatCurrency(p.amount)}</div>
    `;
    list.appendChild(row);
  });
}

// Conclusão e Liberação da Mesa
async function completeCheckout() {
  try {
    $('btnConfirmCurrentPayer').disabled = true;
    $('btnConfirmCurrentPayer').textContent = 'Processando fechamento da mesa...';

    const res = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/checkout-complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        total_amount: state.totalAmount,
        payers_count: state.payersCount,
        split_type: state.splitType,
        payments: state.completedPayments
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro ao concluir pagamento.');

    // Exibe tela de sucesso
    $('checkoutMainFlow').hidden = true;
    $('checkoutSuccessScreen').hidden = false;
    $('checkoutStatusBadge').className = 'checkout-badge paid';
    $('checkoutStatusBadge').textContent = '100% Pago e Liberado';

    // Monta recibo
    const receipt = $('successReceiptBox');
    receipt.innerHTML = `
      <div class="success-receipt-row">
        <span>Mesa:</span>
        <strong>${state.table.table_code} (${state.table.area_name || 'Salão'})</strong>
      </div>
      ${state.reservation ? `
        <div class="success-receipt-row">
          <span>Cliente:</span>
          <strong>${state.reservation.customer_name}</strong>
        </div>
      ` : ''}
      <div class="success-receipt-row">
        <span>Total de Pagantes:</span>
        <span>${state.completedPayments.length} ${state.completedPayments.length === 1 ? 'pagamento' : 'pagamentos'}</span>
      </div>
      ${state.completedPayments.map(p => `
        <div class="success-receipt-row" style="font-size:0.85rem; color:#94a3b8;">
          <span>Pagante ${p.payer_index} (${p.method_name}):</span>
          <span>${formatCurrency(p.amount)}</span>
        </div>
      `).join('')}
      <div class="success-receipt-row">
        <span>Total Liquidado:</span>
        <span>${formatCurrency(state.totalAmount)}</span>
      </div>
    `;

    // Contador regressivo de redirecionamento (pausa se o cliente interagir com a avaliação)
    let secondsLeft = 15;
    $('countdownTimer').textContent = secondsLeft;
    const interval = setInterval(() => {
      secondsLeft--;
      if ($('countdownTimer')) $('countdownTimer').textContent = secondsLeft;
      if (secondsLeft <= 0) {
        clearInterval(interval);
        finishAndRedirect();
      }
    }, 1000);

    // Widget de avaliação 0–5 pós-pagamento
    (async () => {
      try {
        const resId = data.reservation_id || state.reservation?.id || '';
        const sessId = data.table_session_id || '';
        const qs = new URLSearchParams();
        if (resId) qs.set('reservation_id', resId);
        if (sessId) qs.set('table_session_id', sessId);
        const r = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/ratings?${qs.toString()}`);
        if (!r.ok) return;
        const rData = await r.json();
        const box = document.createElement('div');
        box.className = 'rate-widget-box dark';
        box.style.marginTop = '16px';
        const makeBtns = (type, targetId) => [0, 1, 2, 3, 4, 5].map(sc => `
          <button type="button" class="rate-score-btn" data-score="${sc}" data-rtype="${type}" data-rtid="${targetId}">${sc}</button>
        `).join('');
        const prodRows = (rData.delivered_products || []).map(p => `
          <div class="rate-widget-row">
            <span class="rate-widget-label">🍽️ ${p.name}</span>
            <span class="rate-btn-group">${makeBtns('product', p.product_id)}</span>
          </div>
        `).join('');
        box.innerHTML = `
          <div style="font-weight:800;font-size:14px;">Avalie sua experiência (0 a 5) e ganhe pontos!</div>
          <div class="rate-widget-row">
            <span class="rate-widget-label">🏠 Restaurante</span>
            <span class="rate-btn-group">${makeBtns('restaurant', rData.restaurant_id)}</span>
          </div>
          <div class="rate-widget-row">
            <span class="rate-widget-label">🤝 Atendimento${rData.waiter_name ? ` (${rData.waiter_name})` : ''}</span>
            <span class="rate-btn-group">${makeBtns('service', rData.restaurant_id)}</span>
          </div>
          ${prodRows}
          <small id="checkoutRateFeedback" style="color:#4ade80;min-height:14px;"></small>
        `;
        box.querySelectorAll('.rate-score-btn').forEach(btn => {
          btn.onclick = async () => {
            clearInterval(interval);
            if ($('countdownTimer')) $('countdownTimer').textContent = '—';
            const resp = await fetch(`/api/public/tables/${encodeURIComponent(state.token)}/ratings`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({
                reservation_id: resId || undefined,
                table_session_id: sessId || undefined,
                target_type: btn.dataset.rtype,
                target_id: btn.dataset.rtid,
                score: Number(btn.dataset.score)
              })
            });
            const out = await resp.json();
            if (!resp.ok) return;
            btn.parentElement.querySelectorAll('.rate-score-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            const fb = box.querySelector('#checkoutRateFeedback');
            if (fb) {
              fb.textContent = out.total_points_awarded > 0
                ? `Obrigado! +${out.total_points_awarded} pts adicionados à sua conta.`
                : `Nota ${btn.dataset.score}/5 registrada!`;
            }
          };
        });
        receipt.insertAdjacentElement('afterend', box);
      } catch {}
    })();

    $('btnFinishCheckout').onclick = () => {
      clearInterval(interval);
      finishAndRedirect();
    };
  } catch (err) {
    notice(err.message, true);
    $('btnConfirmCurrentPayer').disabled = false;
    $('btnConfirmCurrentPayer').textContent = `✓ Confirmar Pagamento do Pagante ${state.currentPayerIndex}`;
  }
}

function finishAndRedirect() {
  if (state.origin === 'garcom') {
    location.href = '/garcom.html';
  } else {
    location.href = '/mesa.html';
  }
}

// Inicialização dos Eventos
function initEvents() {
  // Toggle Divisão Igualitária vs Valores Distintos
  $('btnSplitEqual').onclick = () => {
    state.splitType = 'equal';
    $('btnSplitEqual').classList.add('active');
    $('btnSplitCustom').classList.remove('active');
    recalculateSplit();
  };

  $('btnSplitCustom').onclick = () => {
    state.splitType = 'custom';
    $('btnSplitCustom').classList.add('active');
    $('btnSplitEqual').classList.remove('active');
    recalculateSplit();
  };

  // Botões de Quantidade de Pagantes (+ e -)
  $('btnDecrementPayer').onclick = () => {
    if (state.payersCount > 1) {
      state.payersCount--;
      if (state.currentPayerIndex > state.payersCount) {
        state.currentPayerIndex = state.payersCount;
      }
      recalculateSplit();
    }
  };

  $('btnIncrementPayer').onclick = () => {
    state.payersCount++;
    recalculateSplit();
  };

  // Botão Pagar Restante (para o último pagante na modalidade Valores Distintos)
  $('btnPayRemaining').onclick = () => {
    $('inputPayerAmount').value = state.remainingAmount;
  };

  // Seleção de Método de Pagamento
  document.querySelectorAll('.method-card').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.method-card').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.selectedMethod = btn.dataset.method;
    };
  });

  // Confirmação do Pagamento do Pagante Atual
  $('btnConfirmCurrentPayer').onclick = confirmCurrentPayer;
}

// Inicializar Página
initEvents();
loadCheckoutSummary();

