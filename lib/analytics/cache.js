/**
 * Cache leve em memória por instância com TTL curto e invalidação por restaurante.
 * Compatível com Vercel serverless (cada instância possui cache efêmero seguro;
 * fontes oficiais permanecem sempre no banco de dados).
 */
const store = new Map();
const MAX_ENTRIES = 400;

export function getCachedValue(key) {
  const entry = store.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    store.delete(key);
    return null;
  }
  return entry.value;
}

export function setCachedValue(key, value, ttlMs = 15000) {
  if (store.size >= MAX_ENTRIES) {
    const firstKey = store.keys().next().value;
    if (firstKey) store.delete(firstKey);
  }
  store.set(key, {
    value,
    expiresAt: Date.now() + ttlMs
  });
}

export function invalidateRestaurantCache(restaurantId) {
  if (!restaurantId) {
    store.clear();
    return;
  }
  const prefix = `${restaurantId}:`;
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }
}
