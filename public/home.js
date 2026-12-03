const $ = id => document.getElementById(id);

const contextControl = $('contextControl');
const contextSelect = $('contextRestaurant');
const contextStatus = $('contextStatus');
const contextStatusText = $('contextStatusText');
const contextualLinks = Array.from(document.querySelectorAll('a[data-base][data-param]'));

let restaurants = [];

function applyRestaurantContext(restaurant) {
  contextualLinks.forEach(link => {
    const base = link.dataset.base;
    const param = link.dataset.param;
    const routeLabel = link.querySelector('[data-route-label]');

    if (!restaurant) {
      link.href = base;
      if (routeLabel) routeLabel.textContent = base;
      return;
    }

    let value = '';
    if (param === 'slug' || param === 'restaurant') {
      value = restaurant.slug || '';
    } else if (param === 'restaurant_id') {
      value = restaurant.id || '';
    }

    if (value) {
      const url = `${base}?${param}=${encodeURIComponent(value)}`;
      link.href = url;
      if (routeLabel) routeLabel.textContent = `${base}?${param}=${value}`;
    } else {
      link.href = base;
      if (routeLabel) routeLabel.textContent = base;
    }
  });
}

function setStatus(mode, text) {
  contextStatus.classList.remove('is-online', 'is-static');
  if (mode) contextStatus.classList.add(mode);
  contextStatusText.textContent = text;
}

async function initPortalContext() {
  try {
    const response = await fetch('/api/public/restaurants', {
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) throw new Error('API indisponível');

    const data = await response.json();
    restaurants = Array.isArray(data) ? data : (data.restaurants || []);

    if (!restaurants.length) {
      setStatus('is-online', 'API conectada · nenhum restaurante publicado');
      applyRestaurantContext(null);
      return;
    }

    contextSelect.innerHTML = '';
    const emptyOption = document.createElement('option');
    emptyOption.value = '';
    emptyOption.textContent = 'Nenhum (links diretos)';
    contextSelect.append(emptyOption);

    restaurants.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.id || r.slug;
      opt.textContent = r.city ? `${r.name} — ${r.city}` : r.name;
      contextSelect.append(opt);
    });

    const first = restaurants[0];
    contextSelect.value = first.id || first.slug;
    contextControl.hidden = false;
    setStatus('is-online', `API conectada · ${restaurants.length} ${restaurants.length === 1 ? 'restaurante' : 'restaurantes'}`);
    applyRestaurantContext(first);

    contextSelect.addEventListener('change', () => {
      const selected = restaurants.find(r => (r.id || r.slug) === contextSelect.value) || null;
      applyRestaurantContext(selected);
    });
  } catch {
    setStatus('is-static', 'Modo estático · links diretos');
    applyRestaurantContext(null);
  }
}

initPortalContext();
