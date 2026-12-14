/**
 * Regras de visibilidade do cardápio:
 *  - toBasicMenu / toBasicDishList: visitante e cliente na vitrine pública veem apenas nome,
 *    foto principal, categoria e disponibilidade. Preços, descrição/ingredientes e inclusões ficam ocultos.
 *  - toReservationGuestMenu: na etapa de pré-reserva (?context=reservation) sem login, visitante vê
 *    descrição, galeria de fotos aprovadas e tempo de preparo para explorar os pratos; preços seguem ocultos.
 *  - toPreReservationMenu: dentro da etapa de pré-reserva (?context=reservation), cliente logado vê
 *    descrição, galeria de fotos aprovadas, tempo de preparo e preços para calcular o sinal; inclusões seguem ocultas.
 */

function resolveProductImages(p) {
  if (Array.isArray(p.images) && p.images.length) return p.images;
  return p.image_url ? [p.image_url] : [];
}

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

export function toReservationGuestMenu(menu = []) {
  return (menu || []).map(cat => ({
    id: cat.id,
    name: cat.name,
    sort_order: cat.sort_order,
    is_beverage: Boolean(cat.is_beverage),
    products: (cat.products || []).map(p => ({
      id: p.id,
      name: p.name,
      description: p.description || null,
      image_url: p.image_url || null,
      images: resolveProductImages(p),
      preparation_time_min: p.preparation_time_min ?? null,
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
      description: p.description || null,
      image_url: p.image_url || null,
      images: resolveProductImages(p),
      preparation_time_min: p.preparation_time_min ?? null,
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
