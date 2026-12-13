import { recommendRestaurantsWithAi, resolveAiModelConfig } from './restaurant-concierge.js';

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 20;
const ipHits = new Map();

function checkAiRateLimit(clientKey) {
  const now = Date.now();
  const key = String(clientKey || 'anonymous');
  const recent = (ipHits.get(key) || []).filter(ts => now - ts < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX_REQUESTS) {
    ipHits.set(key, recent);
    return false;
  }
  recent.push(now);
  ipHits.set(key, recent);
  if (ipHits.size > 500) {
    for (const [k, list] of ipHits.entries()) {
      if (!list.some(ts => now - ts < RATE_WINDOW_MS)) ipHits.delete(k);
    }
  }
  return true;
}

export async function handleAiRequest(req, res, u, deps) {
  const { body, json, publicRestaurants, publicRestaurantDetail, getClientIp, modelOverride } = deps;

  if (u.pathname === '/api/ai/status' && req.method === 'GET') {
    const { model } = resolveAiModelConfig();
    return json(res, 200, {
      ok: true,
      model,
      hasGatewayAuth: Boolean(
        (process.env.AI_GATEWAY_API_KEY || '').trim() ||
          (process.env.VERCEL_OIDC_TOKEN || '').trim() ||
          process.env.VERCEL
      )
    });
  }

  if (u.pathname === '/api/ai/recommend' && req.method === 'POST') {
    const clientIp = typeof getClientIp === 'function' ? getClientIp(req) : 'local';
    if (!checkAiRateLimit(clientIp)) {
      return json(res, 429, {
        error: 'Muitas mensagens seguidas para a IA. Aguarde um instante e tente novamente.',
        code: 'AI_RATE_LIMITED'
      });
    }

    let payload;
    try {
      payload = await body(req);
    } catch {
      return json(res, 400, { error: 'Corpo da requisição JSON inválido.', code: 'INVALID_JSON' });
    }

    const rawMessages = Array.isArray(payload?.messages)
      ? payload.messages
      : payload?.message
        ? [{ role: 'user', content: String(payload.message) }]
        : [];

    try {
      const response = await recommendRestaurantsWithAi({
        messages: rawMessages,
        context: payload?.context,
        publicRestaurants,
        publicRestaurantDetail,
        modelOverride: modelOverride || null
      });
      return json(res, 200, response);
    } catch (error) {
      const status = Number(error?.httpStatus) || 500;
      const code = error?.code || 'AI_ERROR';
      if (status >= 500) {
        console.error('[AI Concierge Error]', code, error?.cause?.message || error?.message);
      }
      return json(res, status, {
        error: error?.message || 'Não foi possível obter recomendações da IA.',
        code
      });
    }
  }

  return false;
}