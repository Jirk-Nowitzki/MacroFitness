/*
 * MacroFitness core: accounts, storage, units, plan math and shared UI.
 *
 * Sign-in and storage use Supabase (https://supabase.com). Each user's data
 * is one JSON document in the public.user_data table, protected by
 * row-level security so people can only read and write their own row.
 * A copy is kept in localStorage so pages load instantly and changes made
 * offline (or just before leaving a page) are synced on the next visit.
 * The Store object is the only place that touches storage.
 */
(function () {
  'use strict';

  // --------------------------------------------------------------- supabase
  const SUPABASE_URL = 'https://snxcugutvkmgnjqbsvir.supabase.co';
  // Publishable key: designed to be public. Access is controlled by the
  // row-level security policy on public.user_data, not by this key.
  const SUPABASE_KEY = 'sb_publishable_Y1BbTWuSWiUOvgT1ayY9lA_MLbKCXrE';
  const sb = window.supabase
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
    : null;

  // ---------------------------------------------------------------- storage
  function readLocal(key) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function emptyData() {
    return {
      version: 1,
      profile: null,      // { sex, age, heightCm, weightKg, goalWeightKg, activity, goal, diet, units }
      targets: null,      // { calories, protein, carbs, fat, custom }
      onboarded: false,
      meals: [],          // { id, date, type, name, protein, carbs, fat, calories }
      weights: [],        // { id, date, kg }
      routines: [],       // { id, name, exercises: [{ id, name, sets, reps }] }
      schedule: {},       // { 0..6 (Sun..Sat): routineId }
      sessions: [],       // { id, date, routineId, routineName, exercises: [{ name, sets: [{ kg, reps }] }], notes }
      sickness: []        // { id, start, days, severity: 'mild'|'severe', notes }
    };
  }

  let user = null;   // Supabase auth user
  let cache = null;  // { data, updatedAt, dirty }
  let warned = false;
  const cacheKey = () => 'mf:cache:' + user.id;
  function writeCache() { try { localStorage.setItem(cacheKey(), JSON.stringify(cache)); } catch (e) { /* storage full or blocked */ } }

  function accountFrom(u) {
    const m = u.user_metadata || {};
    return {
      id: u.id,
      email: u.email || '',
      name: m.full_name || m.name || (u.email || '').split('@')[0] || 'Friend',
      provider: (u.app_metadata && u.app_metadata.provider) || 'email'
    };
  }

  async function pushRemote() {
    if (!sb || !user || !cache || !cache.dirty) return true;
    const stamp = cache.updatedAt;
    const { error } = await sb.from('user_data').upsert({ user_id: user.id, data: cache.data, updated_at: stamp });
    if (error) {
      if (!warned) { warned = true; toast('Couldn\'t sync to your account. Changes are kept on this device and will sync later.'); }
      console.error('MacroFitness sync failed', error);
      return false;
    }
    if (cache.updatedAt === stamp) { cache.dirty = false; writeCache(); }
    return true;
  }

  const Store = {
    uid,
    client: sb,

    /** Load the signed-in user and their data. Resolves to the account, or null when signed out. */
    async init() {
      if (!sb) throw new Error('Could not load the sign-in library.');
      const { data: { session } } = await sb.auth.getSession();
      if (!session) return null;
      user = session.user;
      const local = readLocal(cacheKey());
      const { data: row, error } = await sb.from('user_data').select('data, updated_at').eq('user_id', user.id).maybeSingle();
      if (error) {
        // Offline or server problem: carry on with the copy on this device.
        console.error('MacroFitness load failed', error);
        if (!local) throw new Error('Could not load your data. Check your connection and try again.');
        cache = local;
        toast('Offline: showing the data saved on this device.');
      } else if (local && local.dirty && (!row || local.updatedAt > row.updated_at)) {
        cache = local;          // unsynced changes made on this device are newest
        pushRemote();
      } else {
        cache = { data: row ? row.data : emptyData(), updatedAt: row ? row.updated_at : new Date(0).toISOString(), dirty: false };
        writeCache();
      }
      return accountFrom(user);
    },
    current() { return user ? accountFrom(user) : null; },
    data() { return Object.assign(emptyData(), JSON.parse(JSON.stringify(cache.data || {}))); },
    save(data) {
      cache = { data, updatedAt: new Date().toISOString(), dirty: true };
      writeCache();
      pushRemote();
    },
    update(fn) {
      const d = this.data();
      fn(d);
      this.save(d);
      return d;
    },
    flush() { return pushRemote(); },
    async updateAccount(changes) {
      if (!changes.name) return;
      const { data, error } = await sb.auth.updateUser({ data: { full_name: changes.name } });
      if (error) throw error;
      user = data.user;
    },
    async signOut() {
      await Reminders.forgetDevice(); // a shared device shouldn't keep reminding the previous user
      if (user && cache && cache.dirty) await pushRemote();
      if (user && cache && !cache.dirty) localStorage.removeItem(cacheKey());
      await sb.auth.signOut();
      user = null; cache = null;
    },
    /** Delete all of this user's MacroFitness data, then sign out. */
    async deleteData() {
      await Reminders.forgetDevice();
      await sb.from('push_reminders').delete().eq('user_id', user.id);
      const { error } = await sb.from('user_data').delete().eq('user_id', user.id);
      if (error) throw error;
      localStorage.removeItem(cacheKey());
      cache = null;
      await sb.auth.signOut();
      user = null;
    },
    exportJSON() {
      return JSON.stringify({ app: 'MacroFitness', exportedAt: new Date().toISOString(), account: this.current(), data: this.data() }, null, 2);
    },
    importJSON(text) {
      const parsed = JSON.parse(text);
      const data = parsed && parsed.data;
      if (!data || !Array.isArray(data.meals) || !Array.isArray(data.weights)) throw new Error('This file is not a MacroFitness export.');
      this.save(Object.assign(emptyData(), data));
    }
  };

  // Try to sync anything unsaved when the user leaves or hides the page.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') pushRemote(); });

  // -------------------------------------------------------------- reminders
  // Weigh-in reminder push notifications. Each device that turns them on gets a
  // row in public.push_reminders; the Cloudflare Worker sends the pushes
  // (worker/reminders.js) and /sw.js shows them.
  const VAPID_PUBLIC_KEY = 'BL48oLvBoBaTwPa1ETsrq3WgZxpwLmM_DLD9bxnrKRhCBAF3lvSyU7TryhAJwiYUEIMSqHUy9jVh_eRZdtFud5M';

  function b64urlToBytes(s) {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    return Uint8Array.from(bin, c => c.charCodeAt(0));
  }

  // True unless the subscription was made with a different VAPID public key.
  function usesCurrentKey(sub) {
    const k = sub && sub.options && sub.options.applicationServerKey;
    if (!k) return true; // browser doesn't say: assume it matches
    const a = new Uint8Array(k), b = b64urlToBytes(VAPID_PUBLIC_KEY);
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }

  const Reminders = {
    supported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext; },
    isIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); },
    installed() { return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; },
    /** iPhone/iPad only allow web push once the site is added to the Home Screen. */
    iosNeedsInstall() { return this.isIOS() && !this.installed(); },
    permission() { return 'Notification' in window ? Notification.permission : 'unsupported'; },

    async subscription() {
      if (!('serviceWorker' in navigator)) return null;
      const reg = await navigator.serviceWorker.getRegistration('/');
      return reg && reg.pushManager ? reg.pushManager.getSubscription() : null;
    },

    /** This device's reminder: { time: 'HH:MM', days: [0..6] }, or null when off. */
    async get() {
      if (!user) return null;
      const sub = await this.subscription();
      if (!sub) return null;
      const { data, error } = await sb.from('push_reminders').select('remind_at, days').eq('endpoint', sub.endpoint).maybeSingle();
      if (error) throw error;
      const r = data ? { time: String(data.remind_at).slice(0, 5), days: data.days } : null;
      // Subscribed with an old key (the site's key changed): renew it quietly.
      if (r && !usesCurrentKey(sub) && Notification.permission === 'granted') {
        try { await this.save(r); } catch (e) { console.error('MacroFitness reminder key renewal failed', e); }
      }
      return r;
    },

    /** Turn reminders on for this device, or change the time and days. Call from a click. */
    async save(settings) {
      if (!this.supported()) throw new Error('This browser can\'t show notifications from websites.');
      if (this.iosNeedsInstall()) throw new Error('On iPhone and iPad, add MacroFitness to your Home Screen first (Share → Add to Home Screen), then open it from there.');
      // Ask first, while the click still counts as the user's action.
      const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission !== 'granted') {
        throw new Error(permission === 'denied'
          ? 'Notifications are blocked for this site. Allow them in your browser\'s site settings, then try again.'
          : 'Allow notifications to get reminders.');
      }
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const subscribe = () => reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(VAPID_PUBLIC_KEY) });
      const upsert = sub => {
        const j = sub.toJSON();
        return sb.from('push_reminders').upsert({
          user_id: user.id,
          endpoint: j.endpoint,
          p256dh: (j.keys && j.keys.p256dh) || '',
          auth: (j.keys && j.keys.auth) || '',
          remind_at: settings.time,
          days: settings.days,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          last_sent_on: null,
        }, { onConflict: 'endpoint' });
      };
      let sub = await reg.pushManager.getSubscription();
      let staleEndpoint = null;
      if (sub && !usesCurrentKey(sub)) {
        // Made with an old key: the push service would refuse our pushes.
        staleEndpoint = sub.endpoint;
        await sub.unsubscribe();
        sub = null;
      }
      if (!sub) sub = await subscribe();
      let { error } = await upsert(sub);
      if (error && error.code === '42501') {
        // This browser's subscription still belongs to another account: start a fresh one.
        await sub.unsubscribe();
        sub = await subscribe();
        ({ error } = await upsert(sub));
      }
      if (error) {
        console.error('MacroFitness reminder save failed', error);
        throw new Error(/push_reminders/.test(error.message || '')
          ? 'Reminders aren\'t set up on the server yet.'
          : 'Couldn\'t save your reminder. Check your connection and try again.');
      }
      if (staleEndpoint) await sb.from('push_reminders').delete().eq('endpoint', staleEndpoint);
    },

    /** Turn reminders off for this device. */
    async disable() {
      const sub = await this.subscription();
      if (!sub) return;
      const { error } = await sb.from('push_reminders').delete().eq('endpoint', sub.endpoint);
      if (error) throw new Error('Couldn\'t turn reminders off. Check your connection and try again.');
      await sub.unsubscribe();
    },

    /** Like disable(), but never throws (used when signing out). */
    async forgetDevice() {
      try {
        const sub = await this.subscription();
        if (!sub) return;
        if (sb && user) await sb.from('push_reminders').delete().eq('endpoint', sub.endpoint);
        await sub.unsubscribe();
      } catch (e) { console.error('MacroFitness reminder cleanup failed', e); }
    },

    /** Ask the server to send this device a reminder right now. */
    async test() {
      const sub = await this.subscription();
      if (!sub) throw new Error('Turn reminders on first.');
      const { data } = await sb.auth.getSession();
      const token = data && data.session && data.session.access_token;
      let res;
      try {
        res = await fetch('/api/reminders/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
      } catch (_) { throw new Error('Could not reach the server. Check your connection.'); }
      let body = null;
      try { body = await res.json(); } catch (_) { /* not JSON */ }
      if (!res.ok) throw new Error((body && body.error) || 'Couldn\'t send a test notification.');
    },
  };

  // ------------------------------------------------------------------ dates
  const pad = n => String(n).padStart(2, '0');
  const Dates = {
    key(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); },
    today() { return Dates.key(new Date()); },
    parse(key) { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); },
    addDays(key, n) { const d = Dates.parse(key); d.setDate(d.getDate() + n); return Dates.key(d); },
    diffDays(a, b) { return Math.round((Dates.parse(b) - Dates.parse(a)) / 86400000); },
    fmt(key, opts) { return Dates.parse(key).toLocaleDateString(undefined, opts || { weekday: 'short', month: 'short', day: 'numeric' }); },
    fmtLong(key) { return Dates.fmt(key, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); },
    isValid(key) { return /^\d{4}-\d{2}-\d{2}$/.test(key || ''); }
  };

  // ------------------------------------------------------------------ units
  const KG_PER_LB = 0.45359237;
  const Units = {
    isMetric(units) { return units === 'metric'; },
    wLabel(units) { return units === 'metric' ? 'kg' : 'lb'; },
    // kg -> display number
    toDisplay(kg, units) { return units === 'metric' ? kg : kg / KG_PER_LB; },
    // display number -> kg
    toKg(value, units) { return units === 'metric' ? value : value * KG_PER_LB; },
    fmtW(kg, units, digits) {
      if (kg == null || isNaN(kg)) return '–';
      const v = Units.toDisplay(kg, units);
      return round(v, digits == null ? 1 : digits).toLocaleString() + ' ' + Units.wLabel(units);
    },
    // Lifting weights: round to 0.5
    liftDisplay(kg, units) {
      if (kg == null || kg === '') return '';
      return Math.round(Units.toDisplay(kg, units) * 2) / 2;
    },
    cmToFtIn(cm) { const inches = cm / 2.54; let ft = Math.floor(inches / 12); let i = Math.round(inches - ft * 12); if (i === 12) { ft++; i = 0; } return { ft, in: i }; },
    ftInToCm(ft, inch) { return (ft * 12 + inch) * 2.54; },
    fmtH(cm, units) {
      if (units === 'metric') return Math.round(cm) + ' cm';
      const h = Units.cmToFtIn(cm);
      return h.ft + '′ ' + h.in + '″';
    }
  };
  function round(v, digits) { const f = Math.pow(10, digits); return Math.round(v * f) / f; }

  // ------------------------------------------------------------------- plan
  // Activity levels, goals and diet splits follow the calculator.net macro
  // calculator (https://www.calculator.net/macro-calculator.html).
  const ACTIVITY = {
    sedentary: { factor: 1.2, label: 'Sedentary', desc: 'Little or no exercise', emoji: '🪑' },
    light: { factor: 1.375, label: 'Light', desc: 'Exercise 1–3 times a week', emoji: '🚶' },
    moderate: { factor: 1.465, label: 'Moderate', desc: 'Exercise 4–5 times a week', emoji: '🏃' },
    active: { factor: 1.55, label: 'Active', desc: 'Daily exercise, or intense exercise 3–4 times a week', emoji: '🚴' },
    very: { factor: 1.725, label: 'Very active', desc: 'Intense exercise 6–7 times a week', emoji: '🏋️' },
    extra: { factor: 1.9, label: 'Extra active', desc: 'Very intense exercise daily, or a physical job', emoji: '🔥' }
  };
  const GOALS = {
    extremeLose: { adjust: -1000, label: 'Extreme weight loss', desc: '2 lb (1 kg) a week', emoji: '⏬' },
    lose: { adjust: -500, label: 'Weight loss', desc: '1 lb (0.5 kg) a week', emoji: '📉' },
    mildLose: { adjust: -250, label: 'Mild weight loss', desc: '0.5 lb (0.25 kg) a week', emoji: '↘️' },
    maintain: { adjust: 0, label: 'Maintain weight', desc: 'Stay where you are', emoji: '⚖️' },
    mildGain: { adjust: 250, label: 'Mild weight gain', desc: '0.5 lb (0.25 kg) a week', emoji: '↗️' },
    gain: { adjust: 500, label: 'Weight gain', desc: '1 lb (0.5 kg) a week', emoji: '📈' },
    extremeGain: { adjust: 1000, label: 'Extreme weight gain', desc: '2 lb (1 kg) a week', emoji: '⏫' }
  };
  // Share of daily calories from protein / carbs / fat
  const DIETS = {
    balanced: { label: 'Balanced', protein: 0.25, carbs: 0.50, fat: 0.25 },
    lowFat: { label: 'Low fat', protein: 0.275, carbs: 0.525, fat: 0.20 },
    lowCarb: { label: 'Low carb', protein: 0.30, carbs: 0.40, fat: 0.30 },
    highProtein: { label: 'High protein', protein: 0.35, carbs: 0.425, fat: 0.225 }
  };
  // Calories per gram used to turn those shares into grams (same as calculator.net)
  const KCAL_PER_G = { protein: 4.1, carbs: 3.75, fat: 8.8 };
  const MIN_CALORIES = { male: 1500, female: 1200 };

  /**
   * Daily targets: BMR from the Mifflin-St Jeor equation, times the activity
   * factor, plus the goal adjustment. The diet type splits calories into
   * grams of protein, carbs and fat. Returns tooLow when the result is under
   * the safe minimum (calculator.net refuses to give a plan in that case).
   */
  function calcPlan(p) {
    const bmr = 10 * p.weightKg + 6.25 * p.heightCm - 5 * p.age + (p.sex === 'male' ? 5 : -161);
    const activity = ACTIVITY[p.activity] || ACTIVITY.moderate;
    const goal = GOALS[p.goal] || GOALS.maintain;
    const diet = DIETS[p.diet] || DIETS.balanced;
    const tdee = bmr * activity.factor;
    const calories = Math.round(tdee + goal.adjust);
    const minimum = MIN_CALORIES[p.sex] || 1200;
    return {
      bmr: Math.round(bmr),
      tdee: Math.round(tdee),
      calories,
      protein: Math.round((calories * diet.protein) / KCAL_PER_G.protein),
      carbs: Math.round((calories * diet.carbs) / KCAL_PER_G.carbs),
      fat: Math.round((calories * diet.fat) / KCAL_PER_G.fat),
      minimum,
      tooLow: calories < minimum
    };
  }
  const kcal = (p, c, f) => Math.round((+p || 0) * 4 + (+c || 0) * 4 + (+f || 0) * 9);

  // -------------------------------------------------------------- sickness
  function sicknessOn(data, dateKey) {
    return data.sickness.filter(s => {
      const end = Dates.addDays(s.start, Math.max(1, s.days) - 1);
      return dateKey >= s.start && dateKey <= end;
    }).sort((a, b) => (a.severity === 'severe' ? -1 : 1));
  }

  // --------------------------------------------------------------------- UI
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const num = v => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
  const fmtN = (v, d) => round(v, d || 0).toLocaleString();
  // Signed number for changes, e.g. "+1.2", "−0.4", "±0" (rounds before picking the sign)
  const signed = (v, d) => { const r = round(v, d == null ? 1 : d); return (r > 0 ? '+' : r < 0 ? '−' : '±') + Math.abs(r).toLocaleString(); };

  let toastTimer;
  function toast(msg) {
    let el = $('.toast');
    if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  const NAV = [
    ['dashboard', 'Dashboard', 'dashboard.html'],
    ['meals', 'Meals', 'meals.html'],
    ['weight', 'Weight', 'weight.html'],
    ['training', 'Training', 'training.html'],
    ['health', 'Health', 'health.html'],
    ['calendar', 'Calendar', 'calendar.html'],
    ['settings', 'Settings', 'settings.html']
  ];

  function footerHTML() {
    return '<footer class="app-footer"><div class="container">' +
      '<span>&copy; ' + new Date().getFullYear() + ' <span class="footer-name">Jeremy Nichols</span>. All rights reserved.</span>' +
      '<span>Made by <span class="footer-name">Jeremy Nichols</span></span>' +
      '</div></footer>';
  }

  /**
   * Guard + layout for app pages. Loads the signed-in user's data, redirects
   * to sign in / onboarding when needed, and resolves to the account, or to
   * null when redirecting.
   */
  async function initPage(active, opts) {
    opts = opts || {};
    let account;
    try {
      account = await Store.init();
    } catch (e) {
      document.body.insertAdjacentHTML('afterbegin', '<div class="container" style="padding-top:2rem"><div class="banner severe"><span class="icon">⚠️</span><div><strong>Something went wrong.</strong><br><span class="small">' + esc(e.message) + '</span></div></div></div>');
      return null;
    }
    if (!account) { location.replace('login.html'); return null; }
    const data = Store.data();
    if (!opts.allowNotOnboarded && !data.onboarded) { location.replace('onboarding.html'); return null; }

    const header = document.createElement('header');
    header.className = 'app-header';
    const initials = account.name.split(/\s+/).map(s => s[0]).join('').slice(0, 2).toUpperCase();
    header.innerHTML =
      '<div class="container bar">' +
      '<a class="logo" href="dashboard.html">Macro<span>Fitness</span></a>' +
      (opts.hideNav ? '<div class="spacer"></div>' :
        '<nav class="app-nav" aria-label="Main">' + NAV.map(n =>
          '<a href="' + n[2] + '"' + (n[0] === active ? ' class="active" aria-current="page"' : '') + '>' + n[1] + '</a>').join('') + '</nav>') +
      '<div class="user-chip"><span class="name">' + esc(account.name) + '</span><span class="avatar" aria-hidden="true">' + esc(initials) + '</span>' +
      '<button class="btn btn-sm btn-ghost" id="signout">Sign out</button></div>' +
      '</div>';
    document.body.prepend(header);
    document.body.insertAdjacentHTML('beforeend', footerHTML());
    $('#signout').addEventListener('click', async () => { await Store.signOut(); location.href = 'login.html'; });
    return account;
  }

  function query(name) { return new URLSearchParams(location.search).get(name); }

  function macroBar(label, cls, value, target, unit) {
    const pct = target > 0 ? Math.min(100, (value / target) * 100) : 0;
    const over = target > 0 && value > target * 1.05;
    return '<div class="macro"><div class="macro-head"><span><span class="dot ' + cls + '"></span>' + label + '</span>' +
      '<span class="val">' + fmtN(value) + ' / ' + fmtN(target) + ' ' + unit + (over ? ' · over' : '') + '</span></div>' +
      '<div class="track" role="progressbar" aria-label="' + label + '" aria-valuemin="0" aria-valuemax="' + Math.round(target) + '" aria-valuenow="' + Math.round(value) + '">' +
      '<div class="fill ' + (over ? 'over' : cls) + '" style="width:' + pct + '%"></div></div></div>';
  }

  function dayTotals(data, dateKey) {
    return data.meals.filter(m => m.date === dateKey).reduce((t, m) => {
      t.protein += m.protein; t.carbs += m.carbs; t.fat += m.fat; t.calories += m.calories; t.count++;
      return t;
    }, { protein: 0, carbs: 0, fat: 0, calories: 0, count: 0 });
  }

  function sortedWeights(data) {
    return data.weights.slice().sort((a, b) => a.date.localeCompare(b.date));
  }

  window.MF = {
    SUPABASE: { url: SUPABASE_URL, key: SUPABASE_KEY },
    Store, Reminders, Dates, Units, ACTIVITY, GOALS, DIETS, calcPlan, kcal, sicknessOn,
    esc, $, $$, num, fmtN, signed, round, toast, initPage, footerHTML, query, macroBar, dayTotals, sortedWeights
  };
})();
