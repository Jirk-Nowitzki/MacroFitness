# MacroFitness

A dark mode fitness and nutrition tracker. Plain HTML, CSS and JavaScript: no
build step or install. Open `index.html` in a browser, or host the folder on
any static host such as GitHub Pages.

## Pages

| Page | What it does |
|---|---|
| `index.html` | Homepage |
| `login.html` | Create a profile or continue as an existing one |
| `onboarding.html` | First-run wizard: age, sex, height, weight, activity and goal give daily calorie and macro targets (Mifflin-St Jeor), then a short tour of the app |
| `dashboard.html` | Today at a glance: macros left, latest weight, today's workout, quick weigh-in, this week |
| `meals.html` | Log meals and snacks with protein, carbs and fat; one-tap recent foods; copy the previous day |
| `weight.html` | Log weigh-ins; graph over 1M / 3M / 6M / 1Y / All with goal line; history table |
| `training.html` | Build routines, schedule a weekly split, log weight and reps (pre-filled from last session), history and personal bests |
| `health.html` | Log mild or severe sickness, when it started and how long it lasts |
| `calendar.html` | Monthly view of meals, weigh-ins, workouts and sick days, with day details and a month summary |
| `settings.html` | Edit details, recalculate or customise targets, export/import a backup, replay the tour |

## Data

Each profile's data is saved in the browser's `localStorage`, separately per
profile. All storage goes through `Store` in `js/core.js`. To let users sign in
with Google or Apple and keep their data across devices, see
[docs/SOCIAL_SIGN_IN.md](docs/SOCIAL_SIGN_IN.md).
