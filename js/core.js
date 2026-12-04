/*
 * MacroFitness core: storage, accounts, units, plan math and shared UI.
 *
 * All data is stored per account in the browser's localStorage under
 * "mf:user:<accountId>". The Store object is the only place that touches
 * storage, so it can later be swapped for a server/database (see
 * docs/SOCIAL_SIGN_IN.md) without changing the pages.
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------- storage
  const KEY_ACCOUNTS = 'mf:accounts';
  const KEY_CURRENT = 'mf:current';
  const KEY_USER = 'mf:user:';

  function read(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }
  function write(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function emptyData() {
    return {
      version: 1,
      profile: null,      // { sex, age, heightCm, weightKg, goalWeightKg, activity, goal, units }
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

  const Store = {
    uid,
    accounts() { return read(KEY_ACCOUNTS, []); },
    currentId() { return localStorage.getItem(KEY_CURRENT); },
    current() {
      const id = this.currentId();
      return this.accounts().find(a => a.id === id) || null;
    },
    createAccount(name, email) {
      const account = { id: uid(), name: name.trim(), email: (email || '').trim(), provider: 'local', createdAt: new Date().toISOString() };
      const list = this.accounts();
      list.push(account);
      write(KEY_ACCOUNTS, list);
      write(KEY_USER + account.id, emptyData());
      localStorage.setItem(KEY_CURRENT, account.id);
      return account;
    },
    updateAccount(changes) {
      const id = this.currentId();
      write(KEY_ACCOUNTS, this.accounts().map(a => (a.id === id ? Object.assign({}, a, changes) : a)));
    },
    signIn(id) { localStorage.setItem(KEY_CURRENT, id); },
    signOut() { localStorage.removeItem(KEY_CURRENT); },
    deleteAccount(id) {
      write(KEY_ACCOUNTS, this.accounts().filter(a => a.id !== id));
      localStorage.removeItem(KEY_USER + id);
      if (this.currentId() === id) this.signOut();
    },
    data() {
      return Object.assign(emptyData(), read(KEY_USER + this.currentId(), {}));
    },
    save(data) { write(KEY_USER + this.currentId(), data); },
    update(fn) {
      const d = this.data();
      fn(d);
      this.save(d);
      return d;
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
   * Guard + layout for app pages. Redirects to sign in / onboarding when
   * needed and returns the signed-in account, or null when redirecting.
   */
  function initPage(active, opts) {
    opts = opts || {};
    const account = Store.current();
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
    $('#signout').addEventListener('click', () => { Store.signOut(); location.href = 'login.html'; });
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
    Store, Dates, Units, ACTIVITY, GOALS, DIETS, calcPlan, kcal, sicknessOn,
    esc, $, $$, num, fmtN, signed, round, toast, initPage, footerHTML, query, macroBar, dayTotals, sortedWeights
  };
})();
