const $ = id => document.getElementById(id);

const ICONS = {
  users: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  supplier: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7.5 4.27 9 5.15M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/></svg>',
  delivery: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M15 6h-3l-3 7h7.5l-1.5-7Z"/><path d="M12 17.5V13M9 13h9.5"/><path d="m19 9-2-3h3"/></svg>',
  driver: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.5 2.8C2 10.9 2 11.2 2 11.5V16c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/><path d="M5 17H2"/></svg>',
  phone: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>',
  whatsapp: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M20.52 3.48A11.93 11.93 0 0 0 12.04 0C5.46 0 .11 5.35.11 11.93c0 2.1.55 4.15 1.6 5.96L0 24l6.3-1.65a11.88 11.88 0 0 0 5.74 1.46h.01c6.58 0 11.93-5.35 11.93-11.93 0-3.19-1.24-6.19-3.46-8.4zm-8.48 18.3h-.01a9.9 9.9 0 0 1-5.04-1.38l-.36-.21-3.74.98 1-3.65-.24-.38a9.88 9.88 0 0 1-1.52-5.21c0-5.46 4.45-9.91 9.91-9.91 2.65 0 5.13 1.03 7 2.91a9.85 9.85 0 0 1 2.9 7c0 5.46-4.45 9.9-9.9 9.9zm5.43-7.41c-.3-.15-1.77-.87-2.04-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.06 2.87 1.21 3.07.15.2 2.09 3.2 5.07 4.48.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.09 1.77-.72 2.02-1.42.25-.7.25-1.3.17-1.42-.07-.12-.27-.2-.57-.35z"/></svg>',
  edit: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>',
  truck: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>'
};

let state = {
  restaurants: [],
  currentRestaurantId: null,
  activeTab: 'tab-partners',
  partners: [],
  supplierProducts: [],
  orders: [],
  metrics: null,
  prediction: null,
  currentTypeFilter: 'all',
  currentStatusFilter: 'active',
  searchQuery: '',
  basketItems: [
    { name: 'Queijo Muçarela Peça', quantity: 15, unit: 'kg' },
    { name: 'Cogumelo Paris Fresco Inteiro', quantity: 4, unit: 'kg' },
    { name: 'Tomate Pelado em Lata', quantity: 10, unit: 'kg' },
    { name: 'Bacon Fatiado Defumado', quantity: 3, unit: 'kg' },
    { name: 'Manjericão Hidropônico Fresco', quantity: 5, unit: 'pct' }
  ],
  optimizationResult: null
};

function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) {
    if (typeof content === 'string' && content.includes('<') && content.includes('>')) {
      node.innerHTML = content;
    } else {
      node.textContent = content;
    }
  }
  return node;
}

function fmtMoney(num, currency = 'PYG') {
  if (num === null || num === undefined || isNaN(num)) return `0 ${currency}`;
  return `${Number(num).toLocaleString('pt-BR')} ${currency}`;
}

function notice(message, isError = false) {
  const container = $('notice');
  if (!container) return;
  container.replaceChildren();
  if (message) {
    const div = el('div', `notice ${isError ? 'error' : ''}`, message);
    container.append(div);
    setTimeout(() => { div.style.opacity = '0'; setTimeout(() => div.remove(), 400); }, 3800);
  }
}

// WhatsApp URL generator
function getWhatsAppUrl(phone, message = '') {
  if (!phone) return '#';
  const digits = phone.replace(/\D/g, '');
  if (!digits) return '#';
  const encoded = encodeURIComponent(message);
  return `https://wa.me/${digits}${encoded ? `?text=${encoded}` : ''}`;
}

/* ==========================================================================
   INICIALIZAÇÃO & NAVEGAÇÃO ENTRE ABAS
   ========================================================================== */

function setupTabs() {
  const tabs = document.querySelectorAll('.mod-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => {
        t.classList.remove('active');
        t.setAttribute('aria-selected', 'false');
      });
      tab.classList.add('active');
      tab.setAttribute('aria-selected', 'true');

      const targetId = tab.dataset.tab;
      state.activeTab = targetId;

      document.querySelectorAll('.tab-content').forEach(c => {
        c.classList.remove('active');
        c.hidden = true;
      });

      const activeContent = $(targetId);
      if (activeContent) {
        activeContent.classList.add('active');
        activeContent.hidden = false;
      }

      // Load specific tab data
      if (targetId === 'tab-catalog') loadSupplierProducts();
      if (targetId === 'tab-optimizer') {
        if (state.supplierProducts.length === 0) {
          loadSupplierProducts().then(() => renderBasketItems());
        } else {
          renderBasketItems();
        }
      }
      if (targetId === 'tab-orders') { loadPrediction(); loadOrders(); }
      if (targetId === 'tab-metrics') loadMetrics();
    });
  });
}

// Load restaurants
async function loadRestaurants() {
  try {
    const res = await fetch('/api/restaurants');
    const data = await res.json();
    state.restaurants = data || [];
    const select = $('restaurantSelect');
    select.replaceChildren();

    for (const r of state.restaurants) {
      const opt = el('option', '', `${r.name} (${r.city || 'Paraguai'})`);
      opt.value = r.id;
      select.append(opt);
    }

    const casa = state.restaurants.find(r => r.name.toLowerCase().includes('casa assunção') || r.slug === 'casa-assuncao');
    state.currentRestaurantId = casa ? casa.id : (state.restaurants[0]?.id || null);
    if (state.currentRestaurantId) select.value = state.currentRestaurantId;

    select.addEventListener('change', () => {
      state.currentRestaurantId = select.value;
      refreshAll();
    });

    if (state.currentRestaurantId) {
      refreshAll();
    }
  } catch (err) {
    notice('Erro ao carregar restaurantes: ' + err.message, true);
  }
}

function refreshAll() {
  loadPartners();
  loadSupplierProducts();
  loadPrediction();
  loadOrders();
  loadMetrics();
}

/* ==========================================================================
   TAB 1: PARCEIROS (FORNECEDORES, ENTREGADORES, MOTORISTAS)
   ========================================================================== */

async function loadPartners() {
  if (!state.currentRestaurantId) return;
  try {
    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/partners`);
    const data = await res.json();
    state.partners = Array.isArray(data) ? data : [];
    updatePartnerStats();
    renderPartners();
    populatePartnerDropdowns();
  } catch (err) {
    notice('Erro ao carregar parceiros: ' + err.message, true);
  }
}

function populatePartnerDropdowns() {
  const prodPartnerSelect = $('prodPartnerSelect');
  const catalogFilter = $('catalogSupplierFilter');
  if (prodPartnerSelect) prodPartnerSelect.replaceChildren();
  if (catalogFilter) {
    catalogFilter.innerHTML = '<option value="">Todos os Fornecedores</option>';
  }

  const suppliers = state.partners.filter(p => p.partner_type === 'supplier');
  for (const s of suppliers) {
    if (prodPartnerSelect) {
      const opt = el('option', '', `${s.name} (Frete: ${fmtMoney(s.freight_cost)})`);
      opt.value = s.id;
      prodPartnerSelect.append(opt);
    }
    if (catalogFilter) {
      const opt = el('option', '', s.name);
      opt.value = s.id;
      catalogFilter.append(opt);
    }
  }
}

function updatePartnerStats() {
  const total = state.partners.length;
  const suppliers = state.partners.filter(p => p.partner_type === 'supplier').length;
  const deliveries = state.partners.filter(p => p.partner_type === 'delivery').length;
  const drivers = state.partners.filter(p => p.partner_type === 'driver').length;

  if ($('statTotal')) $('statTotal').textContent = total;
  if ($('statSuppliers')) $('statSuppliers').textContent = suppliers;
  if ($('statDeliveries')) $('statDeliveries').textContent = deliveries;
  if ($('statDrivers')) $('statDrivers').textContent = drivers;

  if ($('countAll')) $('countAll').textContent = total;
  if ($('countSuppliers')) $('countSuppliers').textContent = suppliers;
  if ($('countDeliveries')) $('countDeliveries').textContent = deliveries;
  if ($('countDrivers')) $('countDrivers').textContent = drivers;
}

function renderPartners() {
  const grid = $('partnersGrid');
  if (!grid) return;
  grid.replaceChildren();

  const filtered = state.partners.filter(p => {
    if (state.currentTypeFilter !== 'all' && p.partner_type !== state.currentTypeFilter) return false;
    if (state.currentStatusFilter !== 'all' && p.status !== state.currentStatusFilter) return false;
    if (state.searchQuery) {
      const q = state.searchQuery.toLowerCase();
      const match = (p.name || '').toLowerCase().includes(q) ||
                    (p.trade_name || '').toLowerCase().includes(q) ||
                    (p.document_id || '').toLowerCase().includes(q) ||
                    (p.phone || '').toLowerCase().includes(q) ||
                    (p.categories_text || '').toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    grid.innerHTML = '<div class="empty-state"><p>Nenhum parceiro encontrado com os filtros selecionados.</p></div>';
    return;
  }

  for (const p of filtered) {
    const card = el('div', 'partner-card');
    card.dataset.id = p.id;

    // Header
    const head = el('div', 'partner-card-head');
    const badgeType = el('span', `partner-type-badge ${p.partner_type}`, 
      p.partner_type === 'supplier' ? 'Fornecedor B2B' : (p.partner_type === 'delivery' ? 'Entregador Delivery' : 'Motorista / Valet')
    );
    const badgeStatus = el('span', `partner-status-badge ${p.status}`, p.status === 'active' ? 'Ativo' : 'Inativo');
    head.append(badgeType, badgeStatus);

    // Body
    const title = el('h3', 'partner-name', p.name);
    const trade = p.trade_name ? el('p', 'partner-trade', p.trade_name) : null;

    const infoList = el('div', 'partner-info-list');

    if (p.phone) {
      const row = el('div', 'partner-info-row');
      row.innerHTML = `${ICONS.phone} <span>${p.phone}</span>`;
      const waUrl = getWhatsAppUrl(p.phone, `Olá ${p.name}, contato do restaurante ${state.restaurants.find(r=>r.id===state.currentRestaurantId)?.name || 'Booking Restaurantes'}`);
      const waLink = el('a', 'btn-whatsapp-icon', `${ICONS.whatsapp} WhatsApp`);
      waLink.href = waUrl;
      waLink.target = '_blank';
      row.append(waLink);
      infoList.append(row);
    }

    if (p.partner_type === 'supplier') {
      const freightRow = el('div', 'partner-info-row');
      const freeShipTxt = p.free_shipping_min ? ` (Grátis &gt; ${fmtMoney(p.free_shipping_min)})` : '';
      freightRow.innerHTML = `${ICONS.truck} <span><strong>Frete:</strong> ${fmtMoney(p.freight_cost)}${freeShipTxt}</span>`;
      infoList.append(freightRow);

      if (p.categories_text) {
        const catRow = el('div', 'partner-info-row');
        catRow.innerHTML = `<span><strong>Insumos:</strong> ${p.categories_text}</span>`;
        infoList.append(catRow);
      }
    }

    if (p.vehicle_type || p.vehicle_plate) {
      const vehRow = el('div', 'partner-info-row');
      vehRow.innerHTML = `<span><strong>Veículo:</strong> ${p.vehicle_type || ''} ${p.vehicle_plate ? `(${p.vehicle_plate})` : ''}</span>`;
      infoList.append(vehRow);
    }

    // Actions
    const actions = el('div', 'partner-card-actions');
    const editBtn = el('button', 'button small ghost', `${ICONS.edit} Editar`);
    editBtn.addEventListener('click', () => openEditPartnerModal(p));

    const toggleBtn = el('button', 'button small ghost', p.status === 'active' ? 'Desativar' : 'Ativar');
    toggleBtn.addEventListener('click', () => togglePartnerStatus(p));

    const delBtn = el('button', 'button small ghost text-danger', `${ICONS.trash} Excluir`);
    delBtn.addEventListener('click', () => deletePartner(p));

    actions.append(editBtn, toggleBtn, delBtn);

    card.append(head, title);
    if (trade) card.append(trade);
    card.append(infoList, actions);
    grid.append(card);
  }
}

function openNewPartnerModal() {
  $('partnerModalTitle').textContent = 'Cadastrar Novo Parceiro';
  $('partnerForm').reset();
  $('partnerId').value = '';
  $('partnerStatusSelect').value = 'active';
  $('supplierFieldset').hidden = false;
  $('vehicleFieldset').hidden = true;
  $('partnerModal').hidden = false;
}

function openEditPartnerModal(p) {
  $('partnerModalTitle').textContent = 'Editar Parceiro';
  $('partnerId').value = p.id;
  $('partnerTypeSelect').value = p.partner_type;
  $('partnerStatusSelect').value = p.status;
  $('partnerNameInput').value = p.name;
  $('partnerForm').trade_name.value = p.trade_name || '';
  $('partnerForm').document_id.value = p.document_id || '';
  $('partnerForm').phone.value = p.phone || '';
  $('partnerForm').email.value = p.email || '';
  $('partnerForm').address.value = p.address || '';
  $('partnerForm').city.value = p.city || '';
  $('partnerForm').vehicle_type.value = p.vehicle_type || '';
  $('partnerForm').vehicle_plate.value = p.vehicle_plate || '';
  $('partnerForm').categories_text.value = p.categories_text || '';
  $('partnerForm').freight_cost.value = p.freight_cost || 0;
  $('partnerForm').min_order_value.value = p.min_order_value || 0;
  $('partnerForm').free_shipping_min.value = p.free_shipping_min || '';
  $('partnerForm').lead_time_days.value = p.lead_time_days || 1;
  $('partnerForm').delivery_days.value = p.delivery_days || '[1,2,3,4,5,6]';
  $('partnerForm').notes.value = p.notes || '';

  const isSupplier = p.partner_type === 'supplier';
  $('supplierFieldset').hidden = !isSupplier;
  $('vehicleFieldset').hidden = isSupplier;
  $('partnerModal').hidden = false;
}

$('partnerTypeSelect')?.addEventListener('change', e => {
  const isSupplier = e.target.value === 'supplier';
  $('supplierFieldset').hidden = !isSupplier;
  $('vehicleFieldset').hidden = isSupplier;
});

$('partnerForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target;
  const id = $('partnerId').value;
  const payload = {
    partner_type: form.partner_type.value,
    status: form.status.value,
    name: form.name.value,
    trade_name: form.trade_name.value,
    document_id: form.document_id.value,
    phone: form.phone.value,
    email: form.email.value,
    address: form.address.value,
    city: form.city.value,
    vehicle_type: form.vehicle_type.value,
    vehicle_plate: form.vehicle_plate.value,
    categories_text: form.categories_text.value,
    freight_cost: form.freight_cost.value,
    min_order_value: form.min_order_value.value,
    free_shipping_min: form.free_shipping_min.value,
    lead_time_days: form.lead_time_days.value,
    delivery_days: form.delivery_days.value,
    notes: form.notes.value
  };

  try {
    const url = id ? `/api/restaurants/${state.currentRestaurantId}/partners/${id}` : `/api/restaurants/${state.currentRestaurantId}/partners`;
    const res = await fetch(url, {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Erro ao salvar parceiro');
    }
    notice('Parceiro salvo com sucesso!');
    $('partnerModal').hidden = true;
    loadPartners();
  } catch (err) {
    notice(err.message, true);
  }
});

async function togglePartnerStatus(p) {
  const newStatus = p.status === 'active' ? 'inactive' : 'active';
  try {
    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/partners/${p.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...p, status: newStatus })
    });
    if (!res.ok) throw new Error('Erro ao alterar status');
    notice(`Parceiro ${newStatus === 'active' ? 'ativado' : 'desativado'}.`);
    loadPartners();
  } catch (err) {
    notice(err.message, true);
  }
}

async function deletePartner(p) {
  if (!confirm(`Deseja realmente excluir o parceiro "${p.name}"?`)) return;
  try {
    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/partners/${p.id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Erro ao excluir parceiro');
    notice('Parceiro excluído com sucesso.');
    loadPartners();
  } catch (err) {
    notice(err.message, true);
  }
}

/* ==========================================================================
   TAB 2: CATÁLOGO DE INSUMOS B2B
   ========================================================================== */

async function loadSupplierProducts() {
  if (!state.currentRestaurantId) return;
  try {
    const filterPartner = $('catalogSupplierFilter')?.value || '';
    const q = $('catalogSearch')?.value || '';
    let url = `/api/restaurants/${state.currentRestaurantId}/supplier-products?`;
    if (filterPartner) url += `partner_id=${filterPartner}&`;
    if (q) url += `q=${encodeURIComponent(q)}&`;

    const res = await fetch(url);
    const data = await res.json();
    state.supplierProducts = Array.isArray(data) ? data : [];
    renderSupplierProducts();
  } catch (err) {
    notice('Erro ao carregar catálogo de insumos: ' + err.message, true);
  }
}

function renderSupplierProducts() {
  const tbody = $('catalogTableBody');
  if (!tbody) return;
  tbody.replaceChildren();

  if (state.supplierProducts.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:#777;">Nenhum insumo cadastrado no catálogo de fornecedores.</td></tr>';
    return;
  }

  for (const sp of state.supplierProducts) {
    const tr = el('tr');
    tr.innerHTML = `
      <td><strong>${sp.name}</strong> ${sp.brand ? `<br><small style="color:#666;">${sp.brand}</small>` : ''}</td>
      <td><strong>${sp.partner_name}</strong></td>
      <td><code>${sp.unit}</code></td>
      <td><strong>${fmtMoney(sp.price, sp.currency_code)}</strong></td>
      <td>${sp.min_quantity} ${sp.unit}</td>
      <td><span class="badge-freight">${fmtMoney(sp.freight_cost)}</span></td>
      <td>${sp.lead_time_days || 1} dia(s)</td>
      <td>
        <button type="button" class="button small ghost text-danger del-prod-btn" data-id="${sp.id}">${ICONS.trash}</button>
      </td>
    `;
    tbody.append(tr);
  }

  tbody.querySelectorAll('.del-prod-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('Excluir este insumo do catálogo do fornecedor?')) return;
      try {
        const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/supplier-products/${btn.dataset.id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error('Erro ao excluir insumo');
        notice('Insumo removido do catálogo.');
        loadSupplierProducts();
      } catch (err) {
        notice(err.message, true);
      }
    });
  });
}

$('catalogSupplierFilter')?.addEventListener('change', loadSupplierProducts);
$('catalogSearch')?.addEventListener('input', loadSupplierProducts);

function openNewProductModal() {
  $('productModalTitle').textContent = 'Cadastrar Insumo no Fornecedor';
  $('productForm').reset();
  $('productId').value = '';
  populatePartnerDropdowns();
  $('productModal').hidden = false;
}

$('productForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target;
  const payload = {
    partner_id: form.partner_id.value,
    name: form.name.value,
    brand: form.brand.value,
    unit: form.unit.value,
    price: form.price.value,
    min_quantity: form.min_quantity.value,
    notes: form.notes.value
  };

  try {
    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/supplier-products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Erro ao salvar produto');
    }
    notice('Insumo adicionado ao catálogo com sucesso!');
    $('productModal').hidden = true;
    loadSupplierProducts();
  } catch (err) {
    notice(err.message, true);
  }
});

/* ==========================================================================
   TAB 3: OTIMIZADOR DE CESTA ÓTIMA COM FRETE
   ========================================================================== */

function getAvailableCatalogItems() {
  const map = new Map();
  for (const sp of state.supplierProducts) {
    if (!map.has(sp.name)) {
      map.set(sp.name, {
        name: sp.name,
        unit: sp.unit,
        brand: sp.brand,
        price: sp.price,
        currency_code: sp.currency_code || 'PYG',
        supplierName: sp.partner_name || sp.partner_trade_name || 'Fornecedor'
      });
    }
  }
  return Array.from(map.values());
}

function renderBasketItems() {
  const container = $('basketItemsList');
  if (!container) return;
  container.replaceChildren();

  const catalog = getAvailableCatalogItems();

  state.basketItems.forEach((item, index) => {
    const row = el('div', 'basket-item-row');

    let optionsHtml = '<option value="">-- Selecione um insumo cadastrado --</option>';
    let matchedInCatalog = false;

    catalog.forEach(catItem => {
      const isSelected = (item.name || '').toLowerCase() === catItem.name.toLowerCase();
      if (isSelected) matchedInCatalog = true;
      optionsHtml += `<option value="${catItem.name}" ${isSelected ? 'selected' : ''}>
        ${catItem.name} (${catItem.unit}) • ${catItem.supplierName} (${fmtMoney(catItem.price, catItem.currency_code)})
      </option>`;
    });

    if (item.name && !matchedInCatalog) {
      optionsHtml += `<option value="${item.name}" selected>${item.name} (${item.unit || 'un'})</option>`;
    }
    optionsHtml += '<option value="__custom__">+ Outro insumo (digitar nome)...</option>';

    row.innerHTML = `
      <select class="item-select">${optionsHtml}</select>
      <input type="text" class="item-name-custom" value="${item.name || ''}" placeholder="Nome do insumo" style="display:none; flex:2;">
      <input type="number" step="0.5" class="item-qty" value="${item.quantity}" min="0.1" title="Quantidade desejada">
      <input type="text" class="item-unit" value="${item.unit || 'kg'}" placeholder="unid" title="Unidade">
      <button type="button" class="add-row-next-btn" title="Adicionar novo campo de produto">${ICONS.plus}</button>
      <button type="button" class="remove-item-btn" title="Remover item">✕</button>
    `;

    const selectEl = row.querySelector('.item-select');
    const customInput = row.querySelector('.item-name-custom');
    const qtyInput = row.querySelector('.item-qty');
    const unitInput = row.querySelector('.item-unit');

    selectEl.addEventListener('change', e => {
      if (e.target.value === '__custom__') {
        selectEl.style.display = 'none';
        customInput.style.display = 'block';
        customInput.value = '';
        customInput.focus();
        item.name = '';
      } else {
        item.name = e.target.value;
        const found = catalog.find(c => c.name === e.target.value);
        if (found) {
          item.unit = found.unit;
          unitInput.value = found.unit;
        }
      }
    });

    customInput.addEventListener('input', e => {
      item.name = e.target.value;
    });

    qtyInput.addEventListener('input', e => {
      item.quantity = Number(e.target.value);
    });

    unitInput.addEventListener('input', e => {
      item.unit = e.target.value;
    });

    row.querySelector('.add-row-next-btn').addEventListener('click', () => {
      const existingNames = new Set(state.basketItems.map(it => (it.name || '').toLowerCase()));
      const nextItem = catalog.find(c => !existingNames.has(c.name.toLowerCase())) || catalog[0];
      const newItem = nextItem ? { name: nextItem.name, quantity: 5, unit: nextItem.unit } : { name: '', quantity: 5, unit: 'kg' };
      state.basketItems.splice(index + 1, 0, newItem);
      renderBasketItems();
    });

    row.querySelector('.remove-item-btn').addEventListener('click', () => {
      state.basketItems.splice(index, 1);
      renderBasketItems();
    });

    container.append(row);
  });
}

$('addBasketItemBtn')?.addEventListener('click', () => {
  const catalog = getAvailableCatalogItems();
  const existingNames = new Set(state.basketItems.map(it => (it.name || '').toLowerCase()));
  const nextItem = catalog.find(c => !existingNames.has(c.name.toLowerCase())) || catalog[0];

  if (nextItem) {
    state.basketItems.push({ name: nextItem.name, quantity: 5, unit: nextItem.unit });
  } else {
    state.basketItems.push({ name: '', quantity: 5, unit: 'kg' });
  }
  renderBasketItems();
});

$('addBasketItemDashedBtn')?.addEventListener('click', () => {
  $('addBasketItemBtn')?.click();
});

$('runOptimizerBtn')?.addEventListener('click', async () => {
  if (state.basketItems.length === 0) {
    notice('Adicione pelo menos um insumo à cesta para otimizar.', true);
    return;
  }

  const validItems = state.basketItems.filter(it => it.name && it.name.trim());
  if (validItems.length === 0) {
    notice('Preencha o nome dos insumos na cesta.', true);
    return;
  }

  $('runOptimizerBtn').disabled = true;
  $('runOptimizerBtn').textContent = 'Calculando melhor combinação...';

  try {
    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/purchases/optimize-basket`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: validItems })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro na otimização');
    state.optimizationResult = data;
    renderOptimizationResult(data);
  } catch (err) {
    notice('Erro ao otimizar cesta: ' + err.message, true);
  } finally {
    $('runOptimizerBtn').disabled = false;
    $('runOptimizerBtn').textContent = '⚡ Calcular Menor Preço Total (Cesta Ótima)';
  }
});

function renderOptimizationResult(data) {
  const container = $('optResultContent');
  const badge = $('optSavingsBadge');
  if (!container) return;
  container.replaceChildren();

  if (badge) {
    if (data.comparison && data.comparison.net_savings > 0) {
      badge.textContent = `Economia de ${fmtMoney(data.comparison.net_savings)}`;
      badge.className = 'badge success';
    } else {
      badge.textContent = 'Menor Preço Encontrado';
      badge.className = 'badge primary';
    }
  }

  if (data.strategy_note) {
    const banner = el('div', 'savings-banner');
    banner.innerHTML = `<span>💡 <strong>Estratégia Recomendada:</strong> ${data.strategy_note}</span>`;
    container.append(banner);
  }

  if (!data.optimal_plan || data.optimal_plan.length === 0) {
    container.innerHTML = '<p class="placeholder-text">Nenhum fornecedor disponível para atender aos itens solicitados.</p>';
    return;
  }

  // Render each supplier purchase order in the optimal plan
  data.optimal_plan.forEach((plan, idx) => {
    const box = el('div', 'opt-plan-box');
    const freeTxt = plan.free_shipping_applied ? '<span class="badge-freight free">Frete Grátis</span>' : `<span class="badge-freight">Frete: ${fmtMoney(plan.freight_cost)}</span>`;
    
    let itemsRows = '';
    plan.items.forEach(it => {
      itemsRows += `
        <tr>
          <td>${it.product_name}</td>
          <td style="text-align:right;">${it.quantity} ${it.unit} × ${fmtMoney(it.unit_price)}</td>
          <td style="text-align:right;font-weight:700;">${fmtMoney(it.line_total)}</td>
        </tr>
      `;
    });

    box.innerHTML = `
      <div class="opt-plan-header">
        <h4>Ordem ${idx+1}: <strong>${plan.partner_name}</strong></h4>
        <div>${freeTxt}</div>
      </div>
      <table class="opt-plan-table">
        <tbody>${itemsRows}</tbody>
      </table>
      <div class="opt-plan-footer">
        <div>Subtotal: <strong>${fmtMoney(plan.subtotal)}</strong> | Frete: <strong>${fmtMoney(plan.freight_cost)}</strong></div>
        <div>Total: <strong style="font-size:15px;color:var(--forest);">${fmtMoney(plan.total)}</strong></div>
      </div>
    `;

    const createOrderBtn = el('button', 'button small secondary', 'Aprovar e Criar Ordem');
    createOrderBtn.style.marginTop = '10px';
    createOrderBtn.addEventListener('click', () => createOrderFromPlan(plan));
    box.append(createOrderBtn);

    container.append(box);
  });

  // Summary Total
  const summaryBox = el('div', 'opt-summary-total');
  summaryBox.innerHTML = `
    <div>
      <div>Total em Insumos: <strong>${fmtMoney(data.total_items_cost)}</strong></div>
      <div>Total em Frete: <strong>${fmtMoney(data.total_freight)}</strong></div>
    </div>
    <div style="text-align:right;">
      <span style="font-size:12px;color:#666;">CUSTO TOTAL DA CESTA</span><br>
      <strong>${fmtMoney(data.total_cost)}</strong>
    </div>
  `;
  container.append(summaryBox);
}

async function createOrderFromPlan(plan) {
  try {
    const payload = {
      partner_id: plan.partner_id,
      freight_cost: plan.freight_cost,
      status: 'aprovado',
      origin: 'manual',
      items: plan.items.map(it => ({
        supplier_product_id: it.product_id,
        name: it.product_name,
        unit: it.unit,
        quantity: it.quantity,
        unit_price: it.unit_price
      }))
    };

    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('Erro ao criar ordem de compra');
    const created = await res.json();
    notice(`Ordem de compra ${created.order_code} criada e aprovada!`);
    loadOrders();
  } catch (err) {
    notice(err.message, true);
  }
}

/* ==========================================================================
   TAB 4: SUGESTÕES PREDITIVAS & ORDENS DE COMPRA
   ========================================================================== */

async function loadPrediction() {
  if (!state.currentRestaurantId) return;
  try {
    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/purchases/suggestions`);
    const data = await res.json();
    state.prediction = data;
    if ($('predTitle')) {
      $('predTitle').textContent = `Previsão: ${data.total_reservations} reservas confirmadas (${data.expected_guests} comensais previstos)`;
    }
    if ($('predDesc')) {
      $('predDesc').textContent = `Insumos calculados automaticamente para cobrir a demanda dos próximos 7 dias sem risco de ruptura de estoque.`;
    }
  } catch (err) {
    console.error('Erro ao carregar predição:', err);
  }
}

$('applyPredictionBtn')?.addEventListener('click', () => {
  if (state.prediction && Array.isArray(state.prediction.suggested_items)) {
    state.basketItems = state.prediction.suggested_items.map(it => ({
      name: it.name,
      quantity: it.quantity,
      unit: it.unit
    }));
    // Switch to optimizer tab
    const optTab = document.querySelector('.mod-tab[data-tab="tab-optimizer"]');
    if (optTab) optTab.click();
    notice('Itens preditivos importados para a Cesta Ótima com sucesso!');
  }
});

async function loadOrders() {
  if (!state.currentRestaurantId) return;
  try {
    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/purchase-orders`);
    const data = await res.json();
    state.orders = Array.isArray(data) ? data : [];
    renderOrders();
  } catch (err) {
    notice('Erro ao carregar ordens de compra: ' + err.message, true);
  }
}

function renderOrders() {
  const grid = $('ordersGrid');
  if (!grid) return;
  grid.replaceChildren();

  if (state.orders.length === 0) {
    grid.innerHTML = '<div class="empty-state"><p>Nenhuma ordem de compra gerada até o momento.</p></div>';
    return;
  }

  for (const ord of state.orders) {
    const card = el('div', 'order-card');
    
    // Status text
    const statusLabels = {
      sugestao: 'Sugestão Preditiva',
      aprovado: 'Aprovado pelo Dono',
      notificado: 'Notificado Fornecedor',
      entregue: 'Entregue no Restaurante',
      conferido: 'Conferido & Auditado'
    };

    let itemsHtml = '';
    (ord.items || []).forEach(it => {
      itemsHtml += `
        <tr>
          <td>${it.ingredient_name}</td>
          <td style="text-align:right;">${it.quantity_requested} ${it.unit} × ${fmtMoney(it.unit_price)}</td>
        </tr>
      `;
    });

    const restName = state.restaurants.find(r => r.id === state.currentRestaurantId)?.name || 'Restaurante';
    const waText = `*PEDIDO DE COMPRA - ${restName}*\nCódigo: ${ord.order_code}\n\nItens:\n${(ord.items || []).map(i => `• ${i.quantity_requested} ${i.unit} - ${i.ingredient_name}`).join('\n')}\n\nFrete: ${fmtMoney(ord.freight_cost)}\nTotal: *${fmtMoney(ord.total_amount)}*\n\nPor favor confirmar aceite e previsão de entrega.`;
    const waUrl = getWhatsAppUrl(ord.partner_phone, waText);

    card.innerHTML = `
      <div class="order-card-head">
        <div>
          <span class="order-code">${ord.order_code}</span>
          <div class="order-supplier">Fornecedor: <strong>${ord.partner_name}</strong></div>
        </div>
        <span class="order-badge ${ord.status}">${statusLabels[ord.status] || ord.status}</span>
      </div>
      <table class="order-items-table">
        <tbody>${itemsHtml}</tbody>
      </table>
      <div class="order-totals">
        <span>Frete: ${fmtMoney(ord.freight_cost)}</span>
        <span>Total: ${fmtMoney(ord.total_amount)}</span>
      </div>
      ${ord.divergence_notes ? `<div style="font-size:12px;color:#c62828;background:#ffebee;padding:6px;border-radius:4px;"><strong>Obs:</strong> ${ord.divergence_notes}</div>` : ''}
    `;

    const actions = el('div', 'order-actions');

    // WhatsApp Action
    const waBtn = el('a', 'btn-whatsapp', `${ICONS.whatsapp} Enviar WhatsApp`);
    waBtn.href = waUrl;
    waBtn.target = '_blank';
    actions.append(waBtn);

    // Status progression
    if (ord.status === 'sugestao') {
      const btn = el('button', 'button small primary', 'Aprovar Compra');
      btn.addEventListener('click', () => updateOrderStatus(ord.id, 'aprovado'));
      actions.append(btn);
    } else if (ord.status === 'aprovado') {
      const btn = el('button', 'button small ghost', 'Marcar Notificado');
      btn.addEventListener('click', () => updateOrderStatus(ord.id, 'notificado'));
      actions.append(btn);
    } else if (ord.status === 'notificado') {
      const btn = el('button', 'button small secondary', 'Marcar Entregue');
      btn.addEventListener('click', () => updateOrderStatus(ord.id, 'entregue'));
      actions.append(btn);
    } else if (ord.status === 'entregue') {
      const btn = el('button', 'button small success', 'Conferir Recebimento');
      btn.addEventListener('click', () => openCheckOrderModal(ord));
      actions.append(btn);
    }

    card.append(actions);
    grid.append(card);
  }
}

async function updateOrderStatus(orderId, status) {
  try {
    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/purchase-orders/${orderId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
    if (!res.ok) throw new Error('Erro ao atualizar status');
    notice('Status da ordem atualizado!');
    loadOrders();
    loadMetrics();
  } catch (err) {
    notice(err.message, true);
  }
}

function openCheckOrderModal(ord) {
  $('checkOrderId').value = ord.id;
  $('checkOrderDivergence').value = ord.divergence_notes || '';
  const list = $('checkOrderItemsList');
  list.replaceChildren();

  (ord.items || []).forEach(it => {
    const row = el('div', 'check-item-row');
    row.innerHTML = `
      <div>
        <strong>${it.ingredient_name}</strong>
        <div style="font-size:12px;color:#666;">Solicitado: ${it.quantity_requested} ${it.unit}</div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <label style="font-size:12px;font-weight:700;">Recebido:</label>
        <input type="number" step="0.1" class="check-qty-input" data-item-id="${it.id}" value="${it.quantity_received !== null ? it.quantity_received : it.quantity_requested}">
        <span>${it.unit}</span>
      </div>
    `;
    list.append(row);
  });

  $('checkOrderModal').hidden = false;
}

$('checkOrderForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  const orderId = $('checkOrderId').value;
  const divergence = $('checkOrderDivergence').value;

  const itemsReceived = [];
  document.querySelectorAll('.check-qty-input').forEach(inp => {
    itemsReceived.push({
      item_id: inp.dataset.itemId,
      quantity_received: Number(inp.value)
    });
  });

  try {
    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/purchase-orders/${orderId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'conferido',
        divergence_notes: divergence,
        items_received: itemsReceived
      })
    });
    if (!res.ok) throw new Error('Erro ao concluir conferência');
    notice('Conferência de recebimento concluída com sucesso!');
    $('checkOrderModal').hidden = true;
    loadOrders();
    loadMetrics();
  } catch (err) {
    notice(err.message, true);
  }
});

/* ==========================================================================
   TAB 5: MÉTRICAS & PREÇO MÉDIO PONDERADO
   ========================================================================== */

async function loadMetrics() {
  if (!state.currentRestaurantId) return;
  try {
    const res = await fetch(`/api/restaurants/${state.currentRestaurantId}/purchases/metrics`);
    const data = await res.json();
    state.metrics = data;
    renderMetrics(data);
  } catch (err) {
    console.error('Erro ao carregar métricas:', err);
  }
}

function renderMetrics(data) {
  if (!data) return;

  if ($('metricTotalOrders')) $('metricTotalOrders').textContent = data.summary.total_orders;
  if ($('metricTotalSpend')) $('metricTotalSpend').textContent = fmtMoney(data.summary.total_spend_pyg);
  if ($('metricTotalFreight')) $('metricTotalFreight').textContent = fmtMoney(data.summary.total_freight_pyg);
  if ($('metricFreightRatio')) $('metricFreightRatio').textContent = `${data.summary.freight_ratio_pct}%`;

  const tbody = $('metricsTableBody');
  if (!tbody) return;
  tbody.replaceChildren();

  if (!data.products || data.products.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:#777;">Nenhuma métrica de compras registrada ainda.</td></tr>';
    return;
  }

  for (const p of data.products) {
    const tr = el('tr');
    const alertBadge = p.price_spike_alert 
      ? `<span class="badge-spike">⚠️ Alta Sazonal (+${p.variation_pct}%)</span>`
      : `<span class="badge-ok">Estável</span>`;

    tr.innerHTML = `
      <td><strong>${p.ingredient_name}</strong></td>
      <td><code>${p.unit}</code></td>
      <td>${p.total_quantity} ${p.unit}</td>
      <td><strong>${fmtMoney(p.total_spend)}</strong></td>
      <td><strong style="color:var(--forest);">${fmtMoney(p.weighted_avg_price)}</strong></td>
      <td>${fmtMoney(p.min_price)}</td>
      <td>${fmtMoney(p.max_price)}</td>
      <td><strong>${fmtMoney(p.latest_price)}</strong></td>
      <td>${alertBadge}</td>
    `;
    tbody.append(tr);
  }
}

/* ==========================================================================
   LISTENERS GERAIS
   ========================================================================== */

function setupListeners() {
  $('openNewPartnerBtn')?.addEventListener('click', openNewPartnerModal);
  $('closePartnerModal')?.addEventListener('click', () => $('partnerModal').hidden = true);
  $('cancelPartnerBtn')?.addEventListener('click', () => $('partnerModal').hidden = true);

  $('openNewProductBtn')?.addEventListener('click', openNewProductModal);
  $('closeProductModal')?.addEventListener('click', () => $('productModal').hidden = true);
  $('cancelProductBtn')?.addEventListener('click', () => $('productModal').hidden = true);

  $('closeCheckOrderModal')?.addEventListener('click', () => $('checkOrderModal').hidden = true);
  $('cancelCheckBtn')?.addEventListener('click', () => $('checkOrderModal').hidden = true);

  // Filter tabs in Tab 1
  document.querySelectorAll('#typeFilterTabs .tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#typeFilterTabs .tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.currentTypeFilter = btn.dataset.type;
      renderPartners();
    });
  });

  $('partnerSearch')?.addEventListener('input', e => {
    state.searchQuery = e.target.value;
    renderPartners();
  });

  $('statusFilter')?.addEventListener('change', e => {
    state.currentStatusFilter = e.target.value;
    renderPartners();
  });
}

document.addEventListener('DOMContentLoaded', () => {
  setupTabs();
  setupListeners();
  loadRestaurants();
});
