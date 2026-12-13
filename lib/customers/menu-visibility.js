/**
 * Regras de visibilidade do cardápio:
 *  - toBasicMenu: visitante e cliente fora da mesa veem apenas nome, foto, categoria e disponibilidade.
 *    Preços, descrição/ingredientes e inclusões ficam ocultos.
 *  - toPreReservationMenu: dentro da etapa de pré-reserva (Q1 = b), cliente logado vê preços dos
 *    pratos para calcular o sinal, mantendo descrição/ingredientes e inclusões ocultos.
 */

export function toBasicDishList(dishes = []) {
  return (dishes || []).map(p => ({
    id: p.id,
    name: p.name,
    category_name: p.category_name || null,
    image_url: p.image_url || null,
    sales_count: p.sales_count || 0,
    price_hidden: true
  }));
}

export function toBasicMenu(menu = []) {
  return (menu || []).map(cat => ({
    id: cat.id,
    name: cat.name,
    sort_order: cat.sort_order,
    is_beverage: Boolean(cat.is_beverage),
    products: (cat.products || []).map(p => ({
      id: p.id,
      name: p.name,
      image_url: p.image_url || null,
      available: Boolean(p.available),
      sales_count: p.sales_count || 0,
      is_beverage: Boolean(p.is_beverage),
      beverage_type: p.beverage_type || null,
      price_hidden: true
    }))
  }));
}

export function toPreReservationMenu(menu = []) {
  return (menu || []).map(cat => ({
    id: cat.id,
    name: cat.name,
    sort_order: cat.sort_order,
    is_beverage: Boolean(cat.is_beverage),
    products: (cat.products || []).map(p => ({
      id: p.id,
      name: p.name,
      image_url: p.image_url || null,
      available: Boolean(p.available),
      price: p.price,
      currency_code: p.currency_code,
      sales_count: p.sales_count || 0,
      is_beverage: Boolean(p.is_beverage),
      beverage_type: p.beverage_type || null,
      price_hidden: false
    }))
  }));
}
