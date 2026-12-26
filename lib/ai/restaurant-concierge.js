import { ToolLoopAgent, tool, Output, isStepCount } from 'ai';
import { z } from 'zod';
import { metric } from '@vercel/functions';

export const DEFAULT_AI_GATEWAY_MODEL = 'openai/gpt-4.1-mini';
export const DEFAULT_AI_GATEWAY_FALLBACK_MODELS = [
  'google/gemini-2.5-flash',
  'google/gemini-2.5-flash-lite'
];

const PULSE_VALUES = [
  'tranquilo',
  'moderado',
  'intenso',
  'alta_demanda',
  'open_now',
  'available_tables'
];

export const recommendationResponseSchema = z.object({
  reply: z
    .string()
    .describe(
      'Resposta conversacional natural, cordial e objetiva em português do Brasil, respondendo ao pedido do cliente com base apenas nos dados reais das ferramentas.'
    ),
  recommended_slugs: z
    .array(z.string())
    .max(6)
    .describe(
      'Lista ordenada dos slugs exatos dos restaurantes recomendados nesta resposta. Retorne [] quando nenhum restaurante atender ou quando estiver apenas pedindo esclarecimento.'
    ),
  highlights: z
    .array(
      z.object({
        slug: z.string(),
        reason: z
          .string()
          .describe('Motivo curto (1 frase) explicando por que este restaurante combina com o pedido do cliente.')
      })
    )
    .max(6)
    .describe('Justificativa breve para cada restaurante recomendado.'),
  follow_up_suggestions: z
    .array(z.string())
    .max(3)
    .describe(
      'Até 3 sugestões curtas de próxima pergunta ou filtro que o cliente pode clicar ou falar (ex.: "Qual tem área externa?", "Apenas abertos agora").'
    ),
  suggested_filters: z
    .object({
      q: z.string().nullable(),
      city: z.string().nullable(),
      neighborhood: z.string().nullable(),
      pulse: z.enum(PULSE_VALUES).nullable(),
      cuisines: z.array(z.string()).nullable(),
      radius_km: z.number().nullable()
    })
    .nullable()
    .describe(
      'Filtros equivalentes da página principal caso o usuário deseje aplicar esta busca na lista e no mapa. Use null nos campos que não se aplicam.'
    )
});

function normalizeSlugText(value = '') {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function resolveAiModelConfig(env = process.env) {
  const model = (env.AI_GATEWAY_MODEL || DEFAULT_AI_GATEWAY_MODEL).trim() || DEFAULT_AI_GATEWAY_MODEL;
  const rawFallbacks = (env.AI_GATEWAY_FALLBACK_MODELS || '').trim();
  const parsedFallbacks = rawFallbacks
    ? rawFallbacks
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    : DEFAULT_AI_GATEWAY_FALLBACK_MODELS;
  const fallbackModels = parsedFallbacks.filter(id => id && id !== model);
  return { model, fallbackModels };
}

export function sanitizeConversationMessages(rawMessages) {
  if (!Array.isArray(rawMessages)) return [];
  const cleaned = [];
  for (const item of rawMessages) {
    if (!item || typeof item !== 'object') continue;
    const role = item.role === 'assistant' ? 'assistant' : item.role === 'user' ? 'user' : null;
    if (!role) continue;
    const content = String(item.content ?? '').trim().slice(0, 1200);
    if (!content) continue;
    cleaned.push({ role, content });
  }
  return cleaned.slice(-14);
}

export function sanitizeUserContext(rawContext) {
  if (!rawContext || typeof rawContext !== 'object') {
    return { origin: null, activeFilters: null, timezone: 'America/Asuncion' };
  }
  const rawOrigin = rawContext.origin;
  let origin = null;
  if (rawOrigin && typeof rawOrigin === 'object') {
    const lat = Number(rawOrigin.lat);
    const lng = Number(rawOrigin.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      origin = {
        lat,
        lng,
        type: String(rawOrigin.type || 'gps').slice(0, 24),
        label: String(rawOrigin.label || '').trim().slice(0, 140),
        city: String(rawOrigin.city || '').trim().slice(0, 80)
      };
    }
  }

  const rawFilters = rawContext.activeFilters;
  const activeFilters =
    rawFilters && typeof rawFilters === 'object'
      ? {
          q: String(rawFilters.q || '').trim().slice(0, 120) || null,
          city: String(rawFilters.city || '').trim().slice(0, 80) || null,
          neighborhood: String(rawFilters.neighborhood || '').trim().slice(0, 80) || null,
          pulse: PULSE_VALUES.includes(rawFilters.pulse) ? rawFilters.pulse : null,
          cuisines: Array.isArray(rawFilters.cuisines)
            ? rawFilters.cuisines.map(c => String(c || '').trim().slice(0, 60)).filter(Boolean).slice(0, 8)
            : [],
          radiusKm:
            rawFilters.radiusKm !== undefined && rawFilters.radiusKm !== null && rawFilters.radiusKm !== ''
              ? Number(rawFilters.radiusKm)
              : null
        }
      : null;

  const timezone =
    typeof rawContext.timezone === 'string' && rawContext.timezone.trim().length <= 60
      ? rawContext.timezone.trim()
      : 'America/Asuncion';

  return { origin, activeFilters, timezone };
}

function summarizeRestaurantForModel(item) {
  return {
    slug: item.slug,
    name: item.name,
    city: item.city || null,
    neighborhood: item.neighborhood || null,
    country_code: item.country_code || null,
    cuisines: item.cuisines || [],
    price_range: item.price_range ? '$'.repeat(Math.max(1, Math.min(4, Number(item.price_range)))) : null,
    price_range_level: item.price_range ? Number(item.price_range) : null,
    open_now: item.open_now,
    distance_km: item.distance_km ?? null,
    pulse: item.pulse
      ? {
          status_code: item.pulse.status_code,
          label: item.pulse.label,
          occupancy_rate: item.pulse.occupancy_rate,
          available_tables_count: item.pulse.available_tables_count,
          total_tables: item.pulse.total_tables,
          scarcity_message: item.pulse.scarcity_message
        }
      : null,
    sample_dishes: (item.matched_dishes || []).slice(0, 8).map(d => ({
      name: d.name,
      category: d.category_name || null,
      popular: Boolean(d.sales_count && Number(d.sales_count) > 0)
    }))
  };
}

function summarizeDetailForModel(detail) {
  if (!detail) return null;
  const areaKindLabel = {
    indoor: 'Salão interno',
    outdoor: 'Área externa',
    terrace: 'Terraço'
  };
  return {
    slug: detail.slug,
    name: detail.name,
    city: detail.city || null,
    neighborhood: detail.neighborhood || null,
    formatted_address: detail.formatted_address || detail.address || null,
    price_range: detail.price_range ? '$'.repeat(Math.max(1, Math.min(4, Number(detail.price_range)))) : null,
    open_now: detail.open_now,
    cuisines: detail.cuisines || [],
    pulse: detail.pulse
      ? {
          status_code: detail.pulse.status_code,
          label: detail.pulse.label,
          occupancy_rate: detail.pulse.occupancy_rate,
          available_tables_count: detail.pulse.available_tables_count,
          scarcity_message: detail.pulse.scarcity_message
        }
      : null,
    areas: (detail.areas || []).map(a => ({
      name: a.name,
      kind: a.kind,
      kind_label: areaKindLabel[a.kind] || a.kind,
      climate_controlled: Boolean(a.climate_controlled),
      heated: Boolean(a.heated),
      table_count: Number(a.table_count || 0),
      seats: Number(a.seats || 0)
    })),
    amenities: (detail.amenities || []).map(a => ({
      name: a.name,
      is_free: Boolean(a.is_free)
    })),
    events: {
      accepts_corporate_events: Number(detail.accepts_corporate_events || 0) === 1,
      accepts_birthday_events: Number(detail.accepts_birthday_events || 0) === 1,
      accepts_group_events: Number(detail.accepts_group_events || 0) === 1,
      has_private_event_space: Number(detail.has_private_event_space || 0) === 1,
      events_max_capacity: Number(detail.events_max_capacity || 0),
      events_fixed_menu_available: Number(detail.events_fixed_menu_available || 0) === 1,
      events_notes: detail.events_notes || null
    },
    dedicated_waiter: detail.dedicated_waiter
      ? {
          enabled: Boolean(detail.dedicated_waiter.enabled),
          available: Boolean(detail.dedicated_waiter.available),
          price: Number(detail.dedicated_waiter.price || 0),
          currency_code: detail.dedicated_waiter.currency_code || detail.currency_code || 'PYG'
        }
      : null,
    special_resources: (detail.special_resources || []).map(sr => sr.name),
    hours: (detail.hours || []).map(h => ({
      weekday: h.weekday,
      opens_at: h.opens_at,
      closes_at: h.closes_at,
      is_closed: Boolean(h.is_closed)
    })),
    menu_categories: (detail.menu || []).slice(0, 10).map(cat => ({
      category: cat.name,
      dishes: (cat.products || [])
        .filter(p => p.available !== false)
        .slice(0, 8)
        .map(p => p.name)
    }))
  };
}

function buildSystemInstructions(context) {
  const nowStr = new Date().toLocaleString('pt-BR', {
    timeZone: context.timezone || 'America/Asuncion',
    dateStyle: 'full',
    timeStyle: 'short'
  });

  const locationSummary = context.origin
    ? `Localização ativa do cliente: ${context.origin.label || context.origin.type} (lat ${context.origin.lat.toFixed(4)}, lng ${context.origin.lng.toFixed(4)}${context.origin.city ? `, cidade ${context.origin.city}` : ''}). As buscas já calculam distância em km automaticamente a partir desta origem.`
    : 'Localização do cliente não informada no momento (distâncias em km não estão disponíveis).';

  const activeFilters = context.activeFilters;
  const activeFilterParts = [];
  if (activeFilters?.city) activeFilterParts.push(`cidade="${activeFilters.city}"`);
  if (activeFilters?.neighborhood) activeFilterParts.push(`bairro="${activeFilters.neighborhood}"`);
  if (activeFilters?.pulse) activeFilterParts.push(`movimento="${activeFilters.pulse}"`);
  if (activeFilters?.cuisines?.length) activeFilterParts.push(`especialidades=[${activeFilters.cuisines.join(', ')}]`);
  if (activeFilters?.radiusKm) activeFilterParts.push(`raio=${activeFilters.radiusKm}km`);
  const filtersSummary = activeFilterParts.length
    ? `Filtros atualmente ativos na tela: ${activeFilterParts.join(', ')}. Respeite-os quando fizer sentido, mas priorize o que o cliente acabou de pedir.`
    : 'Nenhum filtro extra ativo na tela.';

  return [
    'Você é o Concierge Gastronômico IA do Booking Restaurantes.',
    'Seu papel é conversar naturalmente em português do Brasil para ajudar o cliente a descobrir e escolher restaurantes reais cadastrados na plataforma.',
    `Data e hora atual: ${nowStr}.`,
    locationSummary,
    filtersSummary,
    '',
    'REGRAS OBRIGATÓRIAS:',
    '1. Sempre consulte as ferramentas reais (search_restaurants e/ou get_restaurant_details) antes de recomendar ou afirmar detalhes sobre qualquer restaurante. NUNCA invente restaurantes, pratos, horários, endereços, distâncias ou ocupação.',
    '2. Se uma busca restrita retornar 0 resultados, faça uma segunda busca mais ampla (ex.: sem o termo exato ou sem filtro de movimento/raio) para oferecer as alternativas reais mais próximas do desejo do cliente, deixando claro o que atende e o que difere.',
    '3. Quando o cliente perguntar sobre área externa, terraço, salão climatizado, estacionamento, pet-friendly, área kids, acessibilidade, eventos corporativos, aniversários, capacidade máxima para eventos, menu fechado, garçom exclusivo, horários ou pratos específicos de um restaurante, use get_restaurant_details e mencione esses dados na resposta (sem alterar o filtro da lista de busca).',
    '4. REGRA DE VISIBILIDADE DO CARDÁPIO: preços individuais de pratos e ingredientes detalhados são ocultos nesta tela (exibidos apenas na reserva ou na mesa). Nunca informe nem estime preços individuais de pratos — mencione apenas a faixa de preço geral do restaurante ($ a $$$$) e nomes/categorias dos pratos.',
    '5. Seja objetivo, acolhedor e prático (respostas curtas e fáceis de ler no celular). Destaque distância, movimento ao vivo (Pulse/mesas livres) e o motivo real de cada indicação.',
    '6. Preencha recommended_slugs apenas com slugs exatos retornados pelas ferramentas. Em highlights, inclua uma justificativa curta (1 frase) para cada restaurante recomendado.'
  ].join('\n');
}

export function classifyAiError(error) {
  const status = Number(error?.statusCode || error?.status || error?.response?.status || 0);
  const rawType = String(
    error?.data?.error?.type ||
      error?.data?.error?.code ||
      error?.error?.type ||
      error?.code ||
      ''
  ).toLowerCase();
  const message = String(error?.message || '');
  const lowerMsg = message.toLowerCase();

  if (rawType.includes('quota_for_entity_exceeded') || lowerMsg.includes('quota_for_entity_exceeded')) {
    return {
      httpStatus: 503,
      outcome: 'quota_exceeded',
      code: 'AI_QUOTA_EXCEEDED',
      userMessage: 'O limite temporário de uso da IA foi atingido. Tente novamente mais tarde ou use a busca digitada.'
    };
  }
  if (status === 402 || rawType.includes('insufficient_funds') || lowerMsg.includes('insufficient_funds')) {
    return {
      httpStatus: 503,
      outcome: 'quota_exceeded',
      code: 'AI_CREDITS_REQUIRED',
      userMessage: 'O serviço de recomendações por IA precisa de créditos ativos no Vercel AI Gateway.'
    };
  }
  if (lowerMsg.includes('free tier') || lowerMsg.includes('do not have access to this model')) {
    return {
      httpStatus: 503,
      outcome: 'model_restricted',
      code: 'AI_MODEL_FREE_TIER_RESTRICTED',
      userMessage:
        'O modelo configurado não está liberado no plano gratuito do Vercel AI Gateway. Use um modelo do Free Tier em AI_GATEWAY_MODEL (ex.: openai/gpt-4.1-mini ou google/gemini-2.5-flash) ou adicione créditos.'
    };
  }
  if (lowerMsg.includes('customer_verification_required') || lowerMsg.includes('add a credit card')) {
    return {
      httpStatus: 503,
      outcome: 'verification_required',
      code: 'AI_VERIFICATION_REQUIRED',
      userMessage:
        'Para liberar o crédito gratuito do Vercel AI Gateway, adicione um cartão de verificação no painel AI Gateway da Vercel.'
    };
  }
  if (
    status === 401 ||
    status === 403 ||
    rawType.includes('authentication') ||
    lowerMsg.includes('ai_gateway_api_key') ||
    lowerMsg.includes('oidc') ||
    lowerMsg.includes('unauthorized')
  ) {
    return {
      httpStatus: 503,
      outcome: 'auth_error',
      code: 'AI_GATEWAY_AUTH_REQUIRED',
      userMessage:
        'A IA conversacional ainda não está autenticada neste ambiente. Na Vercel, habilite o AI Gateway no projeto (OIDC automático); localmente, execute `vercel env pull` ou configure `AI_GATEWAY_API_KEY`.'
    };
  }
  if (status === 429 || rawType.includes('rate_limit') || lowerMsg.includes('rate limit')) {
    return {
      httpStatus: 429,
      outcome: 'rate_limited',
      code: 'AI_RATE_LIMITED',
      userMessage: 'Muitas consultas à IA neste momento. Aguarde alguns segundos e tente novamente.'
    };
  }
  return {
    httpStatus: 502,
    outcome: 'error',
    code: 'AI_RECOMMENDATION_ERROR',
    userMessage: 'Não foi possível concluir a recomendação por IA agora. Tente novamente em instantes ou use a busca digitada.'
  };
}

export async function recommendRestaurantsWithAi({
  messages,
  context,
  publicRestaurants,
  publicRestaurantDetail,
  modelOverride = null,
  env = process.env
}) {
  const startedAt = performance.now();
  const normalizedMessages = sanitizeConversationMessages(messages);
  if (!normalizedMessages.length || normalizedMessages[normalizedMessages.length - 1].role !== 'user') {
    const err = new Error('Envie pelo menos uma mensagem do usuário.');
    err.httpStatus = 400;
    err.code = 'INVALID_MESSAGES';
    throw err;
  }

  const safeContext = sanitizeUserContext(context);
  const { model: configuredModel, fallbackModels } = resolveAiModelConfig(env);
  const activeModel = modelOverride || configuredModel;

  // Cache per-request restaurant summaries from DB so returned cards always contain authentic DB data.
  const restaurantsBySlug = new Map();
  let cachedCuisinesCatalog = null;

  async function resolveCuisineSlugs(inputList) {
    if (!Array.isArray(inputList) || !inputList.length) return [];
    if (!cachedCuisinesCatalog) {
      const base = await publicRestaurants(new URLSearchParams());
      cachedCuisinesCatalog = base?.filters?.cuisines || [];
    }
    const resolved = [];
    for (const raw of inputList) {
      const needle = normalizeSlugText(raw);
      if (!needle) continue;
      const exact = cachedCuisinesCatalog.find(
        c => normalizeSlugText(c.slug) === needle || normalizeSlugText(c.name) === needle
      );
      if (exact) {
        resolved.push(exact.slug);
        continue;
      }
      const partial = cachedCuisinesCatalog.find(
        c => normalizeSlugText(c.name).includes(needle) || needle.includes(normalizeSlugText(c.name))
      );
      if (partial) resolved.push(partial.slug);
    }
    return [...new Set(resolved)];
  }

  const tools = {
    search_restaurants: tool({
      description:
        'Busca restaurantes publicados no catálogo do Booking Restaurantes por texto livre (nome, prato ou categoria), especialidade, cidade, bairro, movimento/Pulse ao vivo, faixa de preço máxima e raio de distância.',
      inputSchema: z.object({
        q: z.string().optional().describe('Termo livre: nome do restaurante, prato desejado (ex.: picanha, pizza, sushi) ou categoria.'),
        city: z.string().optional().describe('Nome da cidade.'),
        neighborhood: z.string().optional().describe('Nome do bairro.'),
        cuisines: z
          .array(z.string())
          .optional()
          .describe('Lista de especialidades culinárias (ex.: ["Churrascaria", "Italiana"]).'),
        pulse: z
          .enum(PULSE_VALUES)
          .optional()
          .describe('Filtro de movimento/disponibilidade em tempo real: tranquilo, moderado, intenso, alta_demanda, open_now, available_tables.'),
        max_price_range: z
          .number()
          .int()
          .min(1)
          .max(4)
          .optional()
          .describe('Faixa de preço máxima de 1 ($) até 4 ($$$$).'),
        radius_km: z
          .number()
          .positive()
          .max(100)
          .optional()
          .describe('Raio máximo em km a partir da localização ativa do cliente (só efetivo quando o cliente tem localização ativa).')
      }),
      execute: async input => {
        try {
          const params = new URLSearchParams();
          if (input.q) params.set('q', input.q.trim());
          if (input.city) params.set('city', input.city.trim());
          if (input.neighborhood) params.set('neighborhood', input.neighborhood.trim());
          if (input.pulse) params.set('pulse', input.pulse);
          if (input.cuisines?.length) {
            const mappedSlugs = await resolveCuisineSlugs(input.cuisines);
            if (mappedSlugs.length) params.set('cuisines', mappedSlugs.join(','));
          }
          if (safeContext.origin) {
            params.set('lat', String(safeContext.origin.lat));
            params.set('lng', String(safeContext.origin.lng));
            if (input.radius_km) params.set('radius_km', String(input.radius_km));
          }

          const data = await publicRestaurants(params);
          if (!cachedCuisinesCatalog && data?.filters?.cuisines) {
            cachedCuisinesCatalog = data.filters.cuisines;
          }

          let list = Array.isArray(data?.restaurants) ? data.restaurants : [];
          if (input.max_price_range) {
            list = list.filter(r => !r.price_range || Number(r.price_range) <= input.max_price_range);
          }

          for (const r of list) {
            if (r?.slug) restaurantsBySlug.set(r.slug, r);
          }

          return {
            total: list.length,
            has_user_location: Boolean(safeContext.origin),
            available_cities: data?.filters?.cities || [],
            available_cuisines: (data?.filters?.cuisines || []).map(c => c.name),
            restaurants: list.slice(0, 15).map(summarizeRestaurantForModel)
          };
        } catch (err) {
          return { error: err?.message || 'Erro ao buscar restaurantes.', total: 0, restaurants: [] };
        }
      }
    }),

    get_restaurant_details: tool({
      description:
        'Obtém detalhes públicos completos de um restaurante pelo slug: ambientes (interno, área externa, terraço, climatizado, aquecido), comodidades (estacionamento, Wi-Fi, pet-friendly, área kids etc.), horários de funcionamento e categorias/pratos disponíveis no cardápio básico.',
      inputSchema: z.object({
        slug: z.string().min(1).describe('Slug exato do restaurante retornado por search_restaurants.')
      }),
      execute: async ({ slug }) => {
        try {
          const detail = await publicRestaurantDetail(slug.trim(), { menuMode: 'basic' });
          if (!detail) return { found: false, error: 'Restaurante não encontrado.' };
          return { found: true, restaurant: summarizeDetailForModel(detail) };
        } catch (err) {
          return { found: false, error: err?.message || 'Erro ao carregar detalhes do restaurante.' };
        }
      }
    })
  };

  const agentSettings = {
    model: activeModel,
    instructions: buildSystemInstructions(safeContext),
    tools,
    output: Output.object({ schema: recommendationResponseSchema }),
    stopWhen: isStepCount(6)
  };

  if (typeof activeModel === 'string' && fallbackModels.length > 0) {
    agentSettings.providerOptions = {
      gateway: {
        models: fallbackModels
      }
    };
  }

  const agent = new ToolLoopAgent(agentSettings);

  let outcome = 'success';
  try {
    const result = await agent.generate({
      messages: normalizedMessages,
      timeout: 25_000
    });

    const structured = result.output || {
      reply: result.text || 'Encontrei algumas opções para você.',
      recommended_slugs: [],
      highlights: [],
      follow_up_suggestions: [],
      suggested_filters: null
    };

    const requestedSlugs = [...new Set((structured.recommended_slugs || []).map(s => String(s || '').trim()).filter(Boolean))];

    // Hydrate any recommended slug that came from an earlier conversation turn without a fresh search call.
    const missingSlugs = requestedSlugs.filter(slug => !restaurantsBySlug.has(slug));
    if (missingSlugs.length > 0) {
      const fallbackParams = new URLSearchParams();
      if (safeContext.origin) {
        fallbackParams.set('lat', String(safeContext.origin.lat));
        fallbackParams.set('lng', String(safeContext.origin.lng));
      }
      const catalog = await publicRestaurants(fallbackParams);
      for (const r of catalog?.restaurants || []) {
        if (r?.slug) restaurantsBySlug.set(r.slug, r);
      }
    }

    const reasonBySlug = new Map(
      (structured.highlights || [])
        .filter(h => h?.slug && h?.reason)
        .map(h => [String(h.slug).trim(), String(h.reason).trim()])
    );

    const hydratedRestaurants = requestedSlugs
      .map(slug => restaurantsBySlug.get(slug))
      .filter(Boolean)
      .map(r => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
        city: r.city,
        neighborhood: r.neighborhood,
        country_code: r.country_code,
        cover_url: r.cover_url,
        price_range: r.price_range,
        cuisines: r.cuisines || [],
        open_now: r.open_now,
        distance_km: r.distance_km ?? null,
        lat: r.lat ?? null,
        lng: r.lng ?? null,
        pulse: r.pulse || null,
        matched_dishes: (r.matched_dishes || []).slice(0, 4),
        reason: reasonBySlug.get(r.slug) || null
      }));

    // Map suggested_filters.cuisines to real slugs when present so principal.html can apply them cleanly.
    let normalizedSuggestedFilters = null;
    if (structured.suggested_filters) {
      const sf = structured.suggested_filters;
      const mappedCuisineSlugs = sf.cuisines?.length ? await resolveCuisineSlugs(sf.cuisines) : [];
      const hasAny =
        Boolean(sf.q) ||
        Boolean(sf.city) ||
        Boolean(sf.neighborhood) ||
        Boolean(sf.pulse) ||
        mappedCuisineSlugs.length > 0 ||
        Boolean(sf.radius_km);
      if (hasAny) {
        normalizedSuggestedFilters = {
          q: sf.q || '',
          city: sf.city || '',
          neighborhood: sf.neighborhood || '',
          pulse: sf.pulse || '',
          cuisines: mappedCuisineSlugs,
          radius_km: sf.radius_km ? String(sf.radius_km) : ''
        };
      }
    }

    metric('ai_concierge.requests', 1, { outcome: 'success' });
    metric('ai_concierge.recommendations', hydratedRestaurants.length);

    return {
      reply: structured.reply,
      restaurants: hydratedRestaurants,
      follow_up_suggestions: (structured.follow_up_suggestions || []).filter(Boolean).slice(0, 3),
      suggested_filters: normalizedSuggestedFilters,
      meta: {
        model: typeof activeModel === 'string' ? activeModel : activeModel?.modelId || 'custom',
        steps: Array.isArray(result.steps) ? result.steps.length : 1
      }
    };
  } catch (error) {
    const classified = classifyAiError(error);
    outcome = classified.outcome;
    metric('ai_concierge.requests', 1, { outcome });
    const wrapped = new Error(classified.userMessage);
    wrapped.httpStatus = classified.httpStatus;
    wrapped.code = classified.code;
    wrapped.cause = error;
    throw wrapped;
  } finally {
    metric('ai_concierge.duration_ms', Math.round(performance.now() - startedAt), { outcome });
  }
}