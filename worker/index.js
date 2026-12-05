// MacroFitness Cloudflare Worker.
//
// Static files (the whole site) are served by Cloudflare's asset handling.
// This script only runs for /api/* (see "run_worker_first" in wrangler.jsonc)
// and provides one endpoint:
//
//   POST /api/estimate  { quantity: number, unit: "count"|"oz"|"g", food: string }
//
// It asks Claude, with web search, to estimate the calories and macros of that
// amount of food and to name the sources it used. The Anthropic API key lives
// in the Worker secret ANTHROPIC_API_KEY, never in the website's code. Only
// signed-in MacroFitness users (valid Supabase session) can call it.

import Anthropic from '@anthropic-ai/sdk';

const SUPABASE_URL = 'https://snxcugutvkmgnjqbsvir.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Y1BbTWuSWiUOvgT1ayY9lA_MLbKCXrE';
const MODEL = 'claude-opus-5-5';
const UNITS = { count: 'item(s)/serving(s)', oz: 'oz (weight)', g: 'g' };

const SYSTEM = `You estimate the nutrition of foods for a calorie and macro tracking app.

The user gives an amount and a food. Find reliable nutrition data with web search: prefer USDA FoodData Central, the brand's or restaurant's own nutrition information, or other established nutrition databases. Scale the values to the amount given (1 oz = 28.35 g). When the unit is a count, use a typical size for one item or serving and say which size you assumed. For a home-made or mixed dish, estimate from typical ingredients and say so.

When done, call report_macros exactly once. Only list sources whose URLs appeared in your search results. Calories should be consistent with the macros (about 4 kcal/g protein and carbs, 9 kcal/g fat) unless the source states otherwise.`;

const REPORT_TOOL = {
  name: 'report_macros',
  description: 'Report the final nutrition estimate for the amount of food the user gave.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Short food name for the log, including the amount, e.g. "Banana (2 medium)" or "Chicken breast, grilled (6 oz)".' },
      calories: { type: 'number', description: 'Total kcal for the whole amount.' },
      protein: { type: 'number', description: 'Total grams of protein.' },
      carbs: { type: 'number', description: 'Total grams of carbohydrate.' },
      fat: { type: 'number', description: 'Total grams of fat.' },
      assumptions: { type: 'string', description: 'One or two sentences: the serving size, weight or preparation assumed.' },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      sources: {
        type: 'array',
        items: {
          type: 'object',
          properties: { title: { type: 'string' }, url: { type: 'string' } },
          required: ['title', 'url'],
          additionalProperties: false,
        },
      },
    },
    required: ['name', 'calories', 'protein', 'carbs', 'fat', 'assumptions', 'confidence', 'sources'],
    additionalProperties: false,
  },
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/estimate') {
      if (request.method !== 'POST') return json({ error: 'Use POST' }, 405, { Allow: 'POST' });
      try {
        return await estimate(request, env);
      } catch (err) {
        console.error('estimate failed', err);
        if (err instanceof Anthropic.RateLimitError) return json({ error: 'The AI service is busy. Try again in a minute.' }, 503);
        if (err instanceof Anthropic.AuthenticationError) return json({ error: 'The AI service is not set up correctly (API key rejected).' }, 503);
        if (err instanceof Anthropic.APIError) return json({ error: 'The AI service had a problem. Try again.' }, 502);
        return json({ error: 'Something went wrong. Try again.' }, 500);
      }
    }
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};

async function estimate(request, env) {
  // 1. Signed-in users only: check the Supabase session token.
  const auth = request.headers.get('Authorization') || '';
  if (!/^Bearer \S+$/.test(auth)) return json({ error: 'Sign in to use AI estimates.' }, 401);
  const who = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: { apikey: SUPABASE_KEY, Authorization: auth } });
  if (!who.ok) return json({ error: 'Your session has expired. Sign in again.' }, 401);

  if (!env.ANTHROPIC_API_KEY) return json({ error: 'AI estimates are not set up yet (missing ANTHROPIC_API_KEY).' }, 503);

  // 2. Validate the input.
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid request' }, 400); }
  const quantity = Number(body && body.quantity);
  const unit = body && body.unit;
  const food = String((body && body.food) || '').trim().replace(/\s+/g, ' ');
  if (!(quantity > 0 && quantity <= 10000)) return json({ error: 'Enter an amount greater than 0.' }, 400);
  if (!UNITS[unit]) return json({ error: 'Choose a unit.' }, 400);
  if (!food || food.length > 120) return json({ error: 'Enter a food (up to 120 characters).' }, 400);

  // 3. Ask Claude, letting it search the web, and collect the report_macros call.
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const messages = [{
    role: 'user',
    content: `Amount: ${quantity} ${UNITS[unit]}\nFood: ${food}`,
  }];
  const seenUrls = new Set();

  for (let turn = 0; turn < 5; turn++) {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      tools: [
        { type: 'web_search_20260318', name: 'web_search', max_uses: 4 },
        REPORT_TOOL,
      ],
      messages,
    });

    for (const block of response.content) {
      if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
        block.content.forEach(r => { if (r.url) seenUrls.add(r.url); });
      }
    }

    if (response.stop_reason === 'refusal') return json({ error: "The AI couldn't estimate that food. Enter it manually." }, 422);
    if (response.stop_reason === 'max_tokens') return json({ error: "The AI's answer was cut off. Try again." }, 502);

    const report = response.content.find(b => b.type === 'tool_use' && b.name === 'report_macros');
    if (report) {
      const result = clean(report.input, seenUrls);
      if (!result) return json({ error: "The AI's answer was incomplete. Try again." }, 502);
      return json(result);
    }

    messages.push({ role: 'assistant', content: response.content });
    if (response.stop_reason === 'pause_turn') continue; // long web search: let it carry on
    // It answered in text instead of calling the tool: ask once more.
    messages.push({ role: 'user', content: 'Call report_macros now with your best estimate.' });
  }
  return json({ error: "The AI couldn't finish the estimate. Try again or enter it manually." }, 502);
}

// Check the numbers and keep only sources that really came from the search.
function clean(input, seenUrls) {
  if (!input || typeof input !== 'object') return null;
  const n = v => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : null);
  const calories = n(input.calories), protein = n(input.protein), carbs = n(input.carbs), fat = n(input.fat);
  if ([calories, protein, carbs, fat].includes(null)) return null;
  const sources = (Array.isArray(input.sources) ? input.sources : [])
    .filter(s => s && typeof s.url === 'string' && /^https?:\/\//.test(s.url) && seenUrls.has(s.url))
    .slice(0, 5)
    .map(s => ({ title: String(s.title || s.url).slice(0, 160), url: s.url }));
  return {
    name: String(input.name || '').slice(0, 80),
    calories: Math.round(calories),
    protein: Math.round(protein * 10) / 10,
    carbs: Math.round(carbs * 10) / 10,
    fat: Math.round(fat * 10) / 10,
    assumptions: String(input.assumptions || '').slice(0, 400),
    confidence: ['high', 'medium', 'low'].includes(input.confidence) ? input.confidence : 'medium',
    sources,
  };
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, headers),
  });
}
