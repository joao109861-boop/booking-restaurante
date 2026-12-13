import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { MockLanguageModelV4 } from 'ai/test';
import {
  classifyAiError,
  recommendRestaurantsWithAi,
  resolveAiModelConfig,
  sanitizeConversationMessages,
  sanitizeUserContext
} from '../lib/ai/restaurant-concierge.js';
import { handleRequest } from '../server.js';

const mockUsage = {
  inputTokens: { total: 40, noCache: 40, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 25, text: 25, reasoning: undefined }
};

function createFixtureCatalog() {
  const restaurants = [
    {
      id: 'rest-1',
      slug: 'churrascaria-brasil',
      name: 'Churrascaria Brasil',
      city: 'Assunção',
      neighborhood: 'Carmelitas',
      country_code: 'PY',
      cover_url: '/uploads/churrascaria.jpg',
      price_range: 4,
      cuisines: ['Churrascaria', 'Carnes'],
      open_now: true,
      distance_km: 1.8,
      lat: -25.2867,
      lng: -57.5681,
      pulse: {
        status_code: 'tranquilo',
        label: 'Tranquilo',
        color: '#157f3d',
        bg_color: '#e6f6ea',
        border_color: '#bce6c6',
        occupancy_rate: 18,
        available_tables_count: 9,
        total_tables: 11,
        scarcity_message: '9 mesas disponíveis'
      },
      matched_dishes: [
        { id: 'd1', name: 'Picanha na Brasa', category_name: 'Cortes Nobres', sales_count: 42, price_hidden: true }
      ]
    },
    {
      id: 'rest-2',
      slug: 'casa-assuncao',
      name: 'Casa Assunção',
      city: 'Assunção',
      neighborhood: 'Villa Morra',
      country_code: 'PY',
      cover_url: null,
      price_range: 3,
      cuisines: ['Pizzaria', 'Italiana'],
      open_now: true,
      distance_km: 3.4,
      lat: -25.295,
      lng: -57.581,
      pulse: {
        status_code: 'moderado',
        label: 'Moderado',
        color: '#d97706',
        bg_color: '#fff4e5',
        border_color: '#f2c997',
        occupancy_rate: 45,
        available_tables_count: 5,
        total_tables: 10,
        scarcity_message: '5 mesas disponíveis'
      },
      matched_dishes: [
        { id: 'd2', name: 'Pizza Margherita', category_name: 'Pizzas', sales_count: 30, price_hidden: true }
      ]
    }
  ];

  const cuisines = [
    { name: 'Churrascaria', slug: 'churrascaria' },
    { name: 'Pizzaria', slug: 'pizzaria' },
    { name: 'Italiana', slug: 'italiana' }
  ];

  const calls = [];
  const publicRestaurants = async params => {
    const captured = Object.fromEntries(params.entries());
    calls.push({ tool: 'publicRestaurants', params: captured });
    let list = [...restaurants];
    if (captured.pulse === 'tranquilo') {
      list = list.filter(r => r.pulse?.status_code === 'tranquilo');
    }
    if (captured.cuisines) {
      const wanted = captured.cuisines.split(',');
      list = list.filter(r => r.cuisines.some(c => wanted.includes(c.toLowerCase())));
    }
    return {
      restaurants: list,
      filters: { cities: ['Assunção'], neighborhoods: ['Carmelitas', 'Villa Morra'], cuisines },
      total: list.length
    };
  };

  const publicRestaurantDetail = async (slug, opts) => {
    calls.push({ tool: 'publicRestaurantDetail', slug, opts });
    if (slug !== 'churrascaria-brasil') return null;
    return {
      slug: 'churrascaria-brasil',
      name: 'Churrascaria Brasil',
      city: 'Assunção',
      neighborhood: 'Carmelitas',
      formatted_address: 'Av. España 1234, Carmelitas',
      price_range: 4,
      open_now: true,
      cuisines: ['Churrascaria', 'Carnes'],
      pulse: restaurants[0].pulse,
      areas: [{ name: 'Terraço Gourmet', kind: 'terrace', climate_controlled: 0, heated: 1, table_count: 4, seats: 16 }],
      amenities: [{ name: 'Estacionamento', is_free: 1 }, { name: 'Wi-Fi', is_free: 1 }],
      special_resources: [{ name: 'Cadeirão infantil' }],
      hours: [{ weekday: 0, opens_at: '11:30', closes_at: '23:00', is_closed: 0 }],
      menu: [
        {
          name: 'Cortes Nobres',
          products: [{ id: 'd1', name: 'Picanha na Brasa', available: true, price_hidden: true }]
        }
      ]
    };
  };

  return { publicRestaurants, publicRestaurantDetail, calls };
}

describe('AI Concierge unit & agent tests', () => {
  test('sanitizeConversationMessages keeps only valid user/assistant turns and caps length', () => {
    const cleaned = sanitizeConversationMessages([
      { role: 'system', content: 'ignore me' },
      { role: 'user', content: '  Quero carne  ' },
      { role: 'assistant', content: 'Recomendo a Churrascaria Brasil.' },
      { role: 'user', content: '   ' },
      { role: 'user', content: 'Tem terraço?' }
    ]);
    assert.deepEqual(cleaned, [
      { role: 'user', content: 'Quero carne' },
      { role: 'assistant', content: 'Recomendo a Churrascaria Brasil.' },
      { role: 'user', content: 'Tem terraço?' }
    ]);
  });

  test('sanitizeUserContext validates coordinates and rejects invalid ranges', () => {
    const valid = sanitizeUserContext({
      origin: { lat: -25.28, lng: -57.56, type: 'gps', label: 'GPS' },
      activeFilters: { pulse: 'tranquilo', cuisines: ['churrascaria'] }
    });
    assert.equal(valid.origin.lat, -25.28);
    assert.equal(valid.activeFilters.pulse, 'tranquilo');

    const invalid = sanitizeUserContext({ origin: { lat: 999, lng: -57.56 } });
    assert.equal(invalid.origin, null);
  });

  test('resolveAiModelConfig uses env overrides and deduplicates fallback models', () => {
    const cfg = resolveAiModelConfig({
      AI_GATEWAY_MODEL: 'google/gemini-3.5-flash-lite',
      AI_GATEWAY_FALLBACK_MODELS: 'google/gemini-3.5-flash-lite, openai/gpt-5.6-luna'
    });
    assert.equal(cfg.model, 'google/gemini-3.5-flash-lite');
    assert.deepEqual(cfg.fallbackModels, ['openai/gpt-5.6-luna']);
  });

  test('classifyAiError distinguishes auth, quota_for_entity_exceeded, credits, and rate limit', () => {
    assert.equal(classifyAiError({ statusCode: 401 }).code, 'AI_GATEWAY_AUTH_REQUIRED');
    assert.equal(classifyAiError({ statusCode: 402, message: 'insufficient_funds' }).code, 'AI_CREDITS_REQUIRED');
    assert.equal(
      classifyAiError({ statusCode: 500, data: { error: { type: 'quota_for_entity_exceeded' } } }).code,
      'AI_QUOTA_EXCEEDED'
    );
    assert.equal(classifyAiError({ statusCode: 429 }).code, 'AI_RATE_LIMITED');
    assert.equal(classifyAiError({ statusCode: 403, message: 'Free tier users do not have access to this model.' }).code, 'AI_MODEL_FREE_TIER_RESTRICTED');
    assert.equal(classifyAiError({ statusCode: 403, message: 'To use free AI Gateway credit, add a credit card' }).code, 'AI_VERIFICATION_REQUIRED');
  });

  test('ToolLoopAgent runs multi-step tools (search + details) and hydrates DB cards without leaking prices', async () => {
    const { publicRestaurants, publicRestaurantDetail, calls } = createFixtureCatalog();

    const finalPayload = {
      reply: 'Recomendo a **Churrascaria Brasil** em Carmelitas! Está tranquila (18% de ocupação, 9 mesas livres), fica a apenas 1,8 km e possui Terraço Gourmet.',
      recommended_slugs: ['churrascaria-brasil'],
      highlights: [
        { slug: 'churrascaria-brasil', reason: 'Tranquilo, a 1,8 km e com Terraço Gourmet.' }
      ],
      follow_up_suggestions: ['Ver outros restaurantes abertos', 'Tem estacionamento grátis?'],
      suggested_filters: {
        q: null,
        city: 'Assunção',
        neighborhood: null,
        pulse: 'tranquilo',
        cuisines: ['Churrascaria'],
        radius_km: 5
      }
    };

    const mockModel = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'tc-1',
              toolName: 'search_restaurants',
              input: JSON.stringify({ cuisines: ['Churrascaria'], pulse: 'tranquilo', radius_km: 5 })
            }
          ],
          finishReason: { unified: 'tool-calls', raw: undefined },
          usage: mockUsage,
          warnings: []
        },
        {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'tc-2',
              toolName: 'get_restaurant_details',
              input: JSON.stringify({ slug: 'churrascaria-brasil' })
            }
          ],
          finishReason: { unified: 'tool-calls', raw: undefined },
          usage: mockUsage,
          warnings: []
        },
        {
          content: [{ type: 'text', text: JSON.stringify(finalPayload) }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: mockUsage,
          warnings: []
        }
      ]
    });

    const result = await recommendRestaurantsWithAi({
      messages: [
        { role: 'user', content: 'Quero uma churrascaria tranquila perto de mim' },
        { role: 'assistant', content: 'A Churrascaria Brasil está tranquila.' },
        { role: 'user', content: 'Ela tem terraço ou área externa?' }
      ],
      context: {
        origin: { lat: -25.28, lng: -57.56, type: 'gps', label: 'Localização atual' }
      },
      publicRestaurants,
      publicRestaurantDetail,
      modelOverride: mockModel
    });

    assert.equal(mockModel.doGenerateCalls.length, 3);
    assert.ok(calls.some(c => c.tool === 'publicRestaurants' && c.params.pulse === 'tranquilo' && c.params.lat === '-25.28'));
    assert.ok(calls.some(c => c.tool === 'publicRestaurantDetail' && c.slug === 'churrascaria-brasil' && c.opts.menuMode === 'basic'));

    assert.equal(result.restaurants.length, 1);
    assert.equal(result.restaurants[0].slug, 'churrascaria-brasil');
    assert.equal(result.restaurants[0].cover_url, '/uploads/churrascaria.jpg');
    assert.equal(result.restaurants[0].reason, 'Tranquilo, a 1,8 km e com Terraço Gourmet.');
    assert.equal(result.restaurants[0].matched_dishes[0].price_hidden, true);
    assert.equal(result.restaurants[0].matched_dishes[0].price, undefined);
    assert.deepEqual(result.suggested_filters.cuisines, ['churrascaria']);
    assert.equal(result.follow_up_suggestions.length, 2);
  });
});

describe('Principal page & AI API HTTP integration', () => {
  let server;
  let baseUrl;

  test.before(async () => {
    server = createServer(handleRequest);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  test.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
  });

  test('GET /principal.html replaces magnifying glass with microphone trigger and includes AI drawer', async () => {
    const res = await fetch(`${baseUrl}/principal.html`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('id="voiceAiBtn"'), 'Should render microphone trigger button');
    assert.ok(html.includes('id="searchText"'), 'Should preserve text search input');
    assert.ok(html.includes('id="aiConciergeModal"'), 'Should include conversational AI modal/drawer');
    assert.ok(html.includes('id="aiChatMicBtn"'), 'Should include mic button inside conversational drawer');
    assert.ok(html.includes('id="aiChatInput"'), 'Should include text input inside conversational drawer');

    const searchFieldMatch = html.match(/<div class="search-field">[\s\S]*?<\/div>/);
    assert.ok(searchFieldMatch, 'Search field wrapper should be a div so button does not conflict with label');
    assert.ok(!searchFieldMatch[0].includes('m20 20-3.5-3.5'), 'Magnifying glass SVG should be removed from search field');
  });

  test('GET /components/ai-concierge.js serves the client module cleanly', async () => {
    const res = await fetch(`${baseUrl}/components/ai-concierge.js`);
    assert.equal(res.status, 200);
    const js = await res.text();
    assert.ok(js.includes('export function createAiConcierge'));
    assert.ok(js.includes('webkitSpeechRecognition'));
  });

  test('GET /api/ai/status returns configured AI Gateway status without leaking secrets', async () => {
    const res = await fetch(`${baseUrl}/api/ai/status`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(typeof data.model === 'string' && data.model.includes('/'));
    assert.equal(typeof data.hasGatewayAuth, 'boolean');
  });

  test('POST /api/ai/recommend validates empty messages with 400', async () => {
    const res = await fetch(`${baseUrl}/api/ai/recommend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [] })
    });
    assert.equal(res.status, 400);
    const data = await res.json();
    assert.equal(data.code, 'INVALID_MESSAGES');
  });
});