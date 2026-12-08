# MacroFitness

A dark mode fitness and nutrition tracker. Plain HTML, CSS and JavaScript with
no build step, hosted on Cloudflare Workers (`wrangler.jsonc`). A small Worker
(`worker/index.js`) passes food searches through to the free USDA FoodData
Central database.

## Pages

| Page | What it does |
|---|---|
| `index.html` | Homepage |
| `login.html` | Sign in or create an account (email and password; Google and Apple buttons appear once enabled in Supabase), password reset |
| `onboarding.html` | First-run wizard: age, sex, height, weight, activity and goal give daily calorie and macro targets (Mifflin-St Jeor), then a short tour of the app |
| `dashboard.html` | Today at a glance: macros left, latest weight, today's workout, quick weigh-in, this week |
| `meals.html` | Log meals and snacks with calories, protein, carbs and fat, typed in or found in the USDA food database (pick a food and an amount); one-tap recent foods; copy the previous day |
| `weight.html` | Log weigh-ins; graph over 1M / 3M / 6M / 1Y / All with goal line; history table |
| `training.html` | Build routines, schedule a weekly split, log weight and reps (pre-filled from last session), history and personal bests |
| `health.html` | Log mild or severe sickness, when it started and how long it lasts |
| `calendar.html` | Monthly view of meals, weigh-ins, workouts and sick days, with day details and a month summary |
| `sw.js`, `manifest.webmanifest` | Service worker that shows weigh-in reminder notifications; app manifest and icons (lets iPhone users add the site to the Home Screen) |
| `settings.html` | Edit details, recalculate or customise targets, weigh-in reminders, export/import a backup, replay the tour, delete your data |

## Accounts and data

Sign-in and storage use [Supabase](https://supabase.com) (project `snxcugutvkmgnjqbsvir`).
Each user's data is one JSON row in `public.user_data`, protected by row-level
security so people can only read and write their own row. The database setup
is in [`supabase/schema.sql`](supabase/schema.sql).

A copy of the signed-in user's data is kept in the browser, so pages load fast
and changes made while offline sync on the next visit. All storage goes
through `Store` in `js/core.js`. The Supabase client library is included in
`js/vendor/supabase.js` (supabase-js 2.120.0, MIT licence).

The key in `js/core.js` is Supabase's *publishable* key, which is meant to be
public. Never put the *secret* (service role) key in this repository.

Turning on Google or Apple sign-in: see [docs/SOCIAL_SIGN_IN.md](docs/SOCIAL_SIGN_IN.md).

Food search and the free USDA key it needs: see [docs/FOOD_SEARCH.md](docs/FOOD_SEARCH.md).

Weigh-in reminder notifications and their setup: see [docs/REMINDERS.md](docs/REMINDERS.md).
