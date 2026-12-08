// Weigh-in reminders: Web Push notifications sent by a Cloudflare Cron Trigger.
//
// Each device that turns reminders on stores its push subscription, a time,
// the weekdays and its timezone in public.push_reminders (Supabase). Every 15
// minutes sendDueReminders() finds the devices whose reminder time has come,
// skips people who already logged today's weight, and sends a push.
//
// Pushes carry no payload, so nothing needs encrypting: the service worker
// (/sw.js) shows a fixed "Time to weigh in" notification. Each request is
// signed with the site's VAPID key (RFC 8292).
//
// Configuration (Cloudflare dashboard, never in this repository):
//   VAPID_PRIVATE_KEY    secret: the private half of VAPID_PUBLIC_KEY below
//   SUPABASE_SECRET_KEY  secret: Supabase secret / service_role key, used only
//                        here to read every user's reminder settings

export const VAPID_PUBLIC_KEY = 'BL48oLvBoBaTwPa1ETsrq3WgZxpwLmM_DLD9bxnrKRhCBAF3lvSyU7TryhAJwiYUEIMSqHUy9jVh_eRZdtFud5M';
const DEFAULT_SUBJECT = 'https://github.com/Jirk-Nowitzki/MacroFitness';
const WINDOW_MINUTES = 60;   // send any time within an hour after the chosen time
const MAX_PUSHES_PER_RUN = 40; // stay under Cloudflare's free-plan subrequest limit

// Only real browser push services, so a stored endpoint can't point the Worker elsewhere.
const PUSH_HOSTS = [/\.googleapis\.com$/, /\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /\.notify\.windows\.com$/];
export function isPushEndpoint(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && PUSH_HOSTS.some(re => re.test(u.hostname));
  } catch { return false; }
}

// ---------------------------------------------------------------- schedule

/** Local date (YYYY-MM-DD), weekday (0 = Sunday) and minutes after midnight in a timezone. */
export function localClock(now, timeZone) {
  const parts = {};
  new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(now).forEach(p => { parts[p.type] = p.value; });
  return {
    date: parts.year + '-' + parts.month + '-' + parts.day,
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** The reminder's local date if it should be sent now, otherwise null. */
export function dueDate(row, now) {
  let clock;
  try { clock = localClock(now, row.timezone || 'UTC'); } catch { return null; } // unknown timezone
  const [h, m] = String(row.remind_at || '').split(':').map(Number);
  if (!(h >= 0 && h < 24 && m >= 0 && m < 60)) return null;
  const at = h * 60 + m;
  if (!Array.isArray(row.days) || !row.days.includes(clock.weekday)) return null;
  if (clock.minutes < at || clock.minutes >= at + WINDOW_MINUTES) return null;
  if (row.last_sent_on === clock.date) return null;
  return clock.date;
}

// ---------------------------------------------------------------- web push

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const textB64url = s => b64url(new TextEncoder().encode(s));

let keyCache = null;
async function signingKey(privateKey) {
  if (keyCache && keyCache.d === privateKey) return keyCache.key;
  const pub = fromB64url(VAPID_PUBLIC_KEY); // 0x04 || x || y
  const key = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', d: privateKey.trim(), x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), ext: true,
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  keyCache = { d: privateKey, key };
  return key;
}

/** VAPID JWT (ES256) for one push service. */
export async function vapidToken(endpoint, privateKey, subject = DEFAULT_SUBJECT, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = textB64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = textB64url(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSeconds + 12 * 3600, sub: subject }));
  const unsigned = header + '.' + claims;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await signingKey(privateKey), new TextEncoder().encode(unsigned));
  return unsigned + '.' + b64url(sig);
}

/**
 * Send an empty push. Resolves to { result, status, detail }, where result is
 * 'sent', 'gone' (subscription expired) or 'failed'.
 */
export async function sendPush(endpoint, env) {
  if (!isPushEndpoint(endpoint)) return { result: 'gone', status: 0, detail: 'not a push service address' };
  const jwt = await vapidToken(endpoint, env.VAPID_PRIVATE_KEY, env.VAPID_SUBJECT || DEFAULT_SUBJECT);
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: 'vapid t=' + jwt + ', k=' + VAPID_PUBLIC_KEY, TTL: '3600', Urgency: 'normal', 'Content-Length': '0' },
  });
  if (res.ok) return { result: 'sent', status: res.status, detail: '' };
  const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200);
  if (res.status === 404 || res.status === 410) return { result: 'gone', status: res.status, detail };
  console.error('push failed', res.status, detail);
  return { result: 'failed', status: res.status, detail };
}

// Push services answer 401/403 when the subscription was made with a different
// VAPID public key than the one signing the push (e.g. after a key change).
export function isKeyMismatch(status, detail) {
  return (status === 401 || status === 403) && /key|credential|sender|vapid|jwt|token|authori/i.test(detail || '');
}

// ---------------------------------------------------------------- supabase (server side)

function adminHeaders(env, extra = {}) {
  const key = env.SUPABASE_SECRET_KEY;
  // New-style secret keys go in "apikey" only; legacy service_role JWTs also as a bearer token.
  const h = { apikey: key, 'Content-Type': 'application/json' };
  if (!key.startsWith('sb_secret_')) h.Authorization = 'Bearer ' + key;
  return Object.assign(h, extra);
}

async function rest(env, supabaseUrl, path, init = {}) {
  const res = await fetch(supabaseUrl + '/rest/v1/' + path, Object.assign({}, init, { headers: adminHeaders(env, init.headers) }));
  if (!res.ok) throw new Error('Supabase ' + (init.method || 'GET') + ' ' + path.split('?')[0] + ' failed: ' + res.status + ' ' + (await res.text().catch(() => '')));
  return res.status === 204 || init.method === 'PATCH' || init.method === 'DELETE' ? null : res.json();
}

/** Cron entry point. */
export async function sendDueReminders(env, supabaseUrl, now = new Date()) {
  if (!env.VAPID_PRIVATE_KEY || !env.SUPABASE_SECRET_KEY) {
    console.warn('Weigh-in reminders are off: add the VAPID_PRIVATE_KEY and SUPABASE_SECRET_KEY secrets.');
    return { sent: 0, skipped: 0, removed: 0 };
  }
  const rows = await rest(env, supabaseUrl, 'push_reminders?select=id,user_id,endpoint,remind_at,days,timezone,last_sent_on');
  const due = [];
  for (const row of rows) {
    const date = dueDate(row, now);
    if (date) due.push({ row, date });
  }
  if (!due.length) return { sent: 0, skipped: 0, removed: 0 };

  // Who has already weighed in today (their own local date)?
  const userIds = [...new Set(due.map(d => d.row.user_id))];
  const data = await rest(env, supabaseUrl, 'user_data?select=user_id,weights:data->weights&user_id=in.(' + userIds.join(',') + ')');
  const weighed = new Map(data.map(d => [d.user_id, new Set((Array.isArray(d.weights) ? d.weights : []).map(w => w && w.date))]));

  const done = new Map(); // date -> [ids] to mark as handled
  const gone = [];
  let sent = 0, skipped = 0, pushes = 0;
  const mark = (date, id) => { if (!done.has(date)) done.set(date, []); done.get(date).push(id); };
  for (const { row, date } of due) {
    if (weighed.has(row.user_id) && weighed.get(row.user_id).has(date)) { skipped++; mark(date, row.id); continue; }
    if (pushes >= MAX_PUSHES_PER_RUN) break; // the rest go out on the next run (still inside the window)
    pushes++;
    const { result } = await sendPush(row.endpoint, env);
    if (result === 'sent') { sent++; mark(date, row.id); }
    else if (result === 'gone') gone.push(row.id);
    // 'failed': try again on the next run
  }
  for (const [date, ids] of done) {
    await rest(env, supabaseUrl, 'push_reminders?id=in.(' + ids.join(',') + ')', { method: 'PATCH', body: JSON.stringify({ last_sent_on: date }), headers: { Prefer: 'return=minimal' } });
  }
  if (gone.length) await rest(env, supabaseUrl, 'push_reminders?id=in.(' + gone.join(',') + ')', { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  console.log('weigh-in reminders', { due: due.length, sent, skipped, removed: gone.length });
  return { sent, skipped, removed: gone.length };
}

/**
 * POST /api/reminders/test { endpoint }: push to one of the signed-in user's own
 * devices right away. The row is read with the user's own token, so row-level
 * security guarantees it is theirs.
 */
export async function sendTest(request, env, supabaseUrl, publishableKey) {
  if (!env.VAPID_PRIVATE_KEY) return { status: 503, body: { error: 'Reminders are not set up yet (missing VAPID_PRIVATE_KEY).' } };
  let body;
  try { body = await request.json(); } catch { return { status: 400, body: { error: 'Invalid request' } }; }
  const endpoint = body && typeof body.endpoint === 'string' ? body.endpoint : '';
  if (!isPushEndpoint(endpoint)) return { status: 400, body: { error: 'This browser\'s push address is not supported.' } };
  const res = await fetch(supabaseUrl + '/rest/v1/push_reminders?select=id&endpoint=eq.' + encodeURIComponent(endpoint), {
    headers: { apikey: publishableKey, Authorization: request.headers.get('Authorization') },
  });
  const rows = res.ok ? await res.json() : [];
  if (!rows.length) return { status: 404, body: { error: 'Save your reminder first, then send a test.' } };
  const { result, status, detail } = await sendPush(endpoint, env);
  if (result === 'sent') return { status: 200, body: { ok: true } };
  if (result === 'gone') return { status: 410, body: { error: 'This device\'s subscription has expired. Turn reminders off and on again.' } };
  if (isKeyMismatch(status, detail)) return { status: 409, body: { error: 'This device was set up with an old key. Press Turn off, then Turn on reminders, then send a test again.' } };
  return { status: 502, body: { error: 'The push service didn\'t accept the notification (error ' + status + (detail ? ': ' + detail : '') + ').' } };
}
