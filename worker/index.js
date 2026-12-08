// MacroFitness Cloudflare Worker.
//
// Static files (the whole site) are served by Cloudflare's asset handling.
// This script only runs for /api/* (see "run_worker_first" in wrangler.jsonc)
// and passes food lookups through to USDA FoodData Central, the free official
// US nutrition database, so the USDA key never appears in the website's code:
//
//   GET /api/foods/search?q=banana   matching foods
//   GET /api/foods/173944            one food: kcal and macros per 100 g, serving sizes
//
// The page does the maths (amount × values per 100 g).
//
//   POST /api/reminders/test         send a test weigh-in reminder to this device
//
// It also sends weigh-in reminder notifications every 15 minutes (Cron
// Trigger in wrangler.jsonc); see worker/reminders.js.
//
// Configuration (Cloudflare dashboard, never in this file):
//   USDA_API_KEY  secret, free from https://fdc.nal.usda.gov/api-key-signup
//   VAPID_PRIVATE_KEY, SUPABASE_SECRET_KEY  secrets for reminders (docs/REMINDERS.md)
// Only signed-in MacroFitness users (valid Supabase session) can call it.

import { sendDueReminders, sendTest } from './reminders.js';

const SUPABASE_URL = 'https://snxcugutvkmgnjqbsvir.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Y1BbTWuSWiUOvgT1ayY9lA_MLbKCXrE';
const FDC = 'https://api.nal.usda.gov/fdc/v1';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      if (url.pathname === '/api/reminders/test') {
        if (request.method !== 'POST') return json({ error: 'Use POST' }, 405, { Allow: 'POST' });
        const authError = await checkSignedIn(request);
        if (authError) return authError;
        const r = await sendTest(request, env, SUPABASE_URL, SUPABASE_KEY);
        return json(r.body, r.status);
      }
      const search = url.pathname === '/api/foods/search';
      const one = url.pathname.match(/^\/api\/foods\/(\d{1,10})$/);
      if (!search && !one) return json({ error: 'Not found' }, 404);
      if (request.method !== 'GET') return json({ error: 'Use GET' }, 405, { Allow: 'GET' });
      const authError = await checkSignedIn(request);
      if (authError) return authError;
      const usda = usdaClient(env.USDA_API_KEY || 'DEMO_KEY');
      return search ? await searchFoods(usda, url.searchParams.get('q')) : await getFood(usda, Number(one[1]));
    } catch (err) {
      console.error('api request failed', err);
      return json({ error: err.userMessage || 'Something went wrong. Try again.' }, err.status || 500);
    }
  },

  // Cron Trigger (every 15 minutes): weigh-in reminders.
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(sendDueReminders(env, SUPABASE_URL, new Date(controller.scheduledTime || Date.now())).catch(err => console.error('reminders failed', err)));
  },
};

async function checkSignedIn(request) {
  const auth = request.headers.get('Authorization') || '';
  if (!/^Bearer \S+$/.test(auth)) return json({ error: 'Please sign in first.' }, 401);
  const who = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: { apikey: SUPABASE_KEY, Authorization: auth } });
  return who.ok ? null : json({ error: 'Your session has expired. Sign in again.' }, 401);
}

async function searchFoods(usda, q) {
  const query = String(q || '').trim().replace(/\s+/g, ' ');
  if (query.length < 2 || query.length > 100) return json({ error: 'Type at least 2 letters.' }, 400);
  // Generic foods first (USDA lab data and survey foods), then branded/restaurant items.
  const [generic, branded] = await Promise.all([
    usda.get('/foods/search', { query, dataType: 'Foundation,SR Legacy,Survey (FNDDS)', pageSize: '15' }),
    usda.get('/foods/search', { query, dataType: 'Branded', pageSize: '10' }),
  ]);
  const seen = new Set();
  const foods = (generic.foods || []).concat(branded.foods || [])
    .filter(f => f && f.fdcId && !seen.has(f.fdcId) && seen.add(f.fdcId))
    .map(f => {
      const kcal = energyFrom(f.foodNutrients || []);
      return {
        fdcId: f.fdcId,
        name: sentence(f.description || ''),
        brand: f.brandName || f.brandOwner || '',
        type: f.dataType === 'Branded' ? 'Branded' : 'Generic',
        kcalPer100g: kcal == null ? null : Math.round(kcal),
      };
    });
  return json({ foods }, 200, { 'Cache-Control': 'private, max-age=3600' });
}

async function getFood(usda, fdcId) {
  const item = await usda.get('/food/' + fdcId);
  const per100 = nutrientsPer100g(item);
  if (!per100) throw fail(422, 'USDA has no calorie and macro data for that food. Pick another one.');
  const brand = item.brandName || item.brandOwner || '';
  return json({
    fdcId,
    name: sentence(item.description || 'Food ' + fdcId),
    brand,
    dataType: item.dataType || '',
    per100g: per100,
    servings: servingSizes(item),
    source: 'https://fdc.nal.usda.gov/food-details/' + fdcId + '/nutrients',
  }, 200, { 'Cache-Control': 'private, max-age=86400' });
}

function usdaClient(key) {
  return {
    async get(path, params) {
      const url = new URL(FDC + path);
      Object.entries(params || {}).forEach(([k, v]) => url.searchParams.set(k, v));
      // The key goes in a header (supported by api.data.gov) so it stays out of URLs and logs.
      const res = await fetch(url, { headers: { 'X-Api-Key': key, Accept: 'application/json' } });
      if (res.status === 429) throw fail(503, 'The USDA food database is busy. Try again in a while.');
      if (res.status === 401 || res.status === 403) throw fail(503, 'Food search is not set up correctly (USDA key missing or invalid).');
      if (res.status === 404) throw fail(404, 'That food was not found in the USDA database.');
      if (!res.ok) throw fail(502, 'The USDA food database had a problem. Try again.');
      return res.json();
    },
  };
}

function fail(status, userMessage) {
  const e = new Error(userMessage);
  e.status = status; e.userMessage = userMessage;
  return e;
}

// Reads a nutrient list in any of USDA's shapes: full ({ nutrient: { number }, amount }),
// abridged ({ number, amount }) or search results ({ nutrientNumber, value }).
function nutrientMap(list) {
  const map = {};
  list.forEach(n => {
    const number = String((n.nutrient && n.nutrient.number) || n.number || n.nutrientNumber || '');
    const unitName = String((n.nutrient && n.nutrient.unitName) || n.unitName || '').toLowerCase();
    const amount = n.amount != null ? n.amount : n.value;
    if (number && typeof amount === 'number' && !(number in map)) map[number] = { amount, unitName };
  });
  return map;
}

// Energy in kcal: 208, else the Atwater values 958 / 957 (Foundation foods).
function energyFrom(list, map = nutrientMap(list)) {
  for (const num of ['208', '958', '957']) {
    if (map[num] && map[num].unitName !== 'kj') return map[num].amount;
  }
  return null;
}

// Values in a USDA food record are per 100 g.
function nutrientsPer100g(item) {
  const map = nutrientMap(item.foodNutrients || []);
  const v = num => (map[num] ? map[num].amount : null);
  const protein = v('203'), fat = v('204');
  const carbs = v('205') != null ? v('205') : v('205.2'); // by difference, else by summation
  if (protein == null && fat == null && carbs == null) return null;
  const p = protein || 0, c = carbs || 0, f = fat || 0;
  const kcal = energyFrom([], map);
  return {
    calories: round2(kcal != null ? kcal : p * 4 + c * 4 + f * 9),
    protein: round2(p), carbs: round2(c), fat: round2(f),
  };
}

// Household serving sizes with their weight in grams (one unit each).
function servingSizes(item) {
  const out = [];
  const add = (label, grams) => {
    label = label.replace(/\s+/g, ' ').trim();
    if (label && grams > 0 && !out.some(s => s.label === label)) out.push({ label: label.slice(0, 60), grams: round1(grams) });
  };
  const unitName = String(item.servingSizeUnit || '').toLowerCase();
  if (item.servingSize > 0 && ['g', 'grm', 'ml', 'mlt'].includes(unitName)) {
    add('serving' + (item.householdServingFullText ? ' (' + item.householdServingFullText + ')' : ''), item.servingSize);
  }
  (item.foodPortions || []).forEach(p => {
    if (!(p.gramWeight > 0)) return;
    const amount = p.amount > 0 ? p.amount : 1;
    const unit = p.measureUnit && p.measureUnit.name && p.measureUnit.name !== 'undetermined' ? p.measureUnit.name : '';
    const desc = p.portionDescription && p.portionDescription !== 'Quantity not specified' ? p.portionDescription : '';
    const words = [unit, p.modifier, desc].filter(Boolean).filter((t, i, a) => a.indexOf(t) === i).join(' ').replace(/^1\s+/, '');
    if (words) add(words, p.gramWeight / amount);
  });
  return out.slice(0, 20);
}

function sentence(s) { return s && s === s.toUpperCase() ? s.charAt(0) + s.slice(1).toLowerCase() : s; }
function round1(n) { return Math.round(n * 10) / 10; }
function round2(n) { return Math.round(n * 100) / 100; }

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, headers),
  });
}
