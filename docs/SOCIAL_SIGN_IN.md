# Adding "Sign in with Google / Apple"

Right now MacroFitness keeps each profile in the browser (`localStorage`). That
means data stays on one device and there is no real login. Social sign-in fixes
both: users log in with an account they already have, and their data is saved
on a server so it follows them to any device.

## Recommended approach: Supabase

[Supabase](https://supabase.com) gives you Google and Apple sign-in plus a
Postgres database in one service, works from a plain static site like this one,
and has a free tier. (Firebase, Auth0 or Clerk work too; the steps are similar.)

### 1. Create the project

1. Sign up at supabase.com and create a project.
2. In **Project Settings → API**, copy the **Project URL** and the **anon public key**.
   The anon key is safe to put in front-end code; access is controlled by the
   row-level security rules in step 3.

### 2. Turn on the providers

**Google**
1. In [Google Cloud Console](https://console.cloud.google.com) create an
   **OAuth client ID** (type: Web application).
2. Add the redirect URL Supabase shows you under
   **Authentication → Providers → Google** to the client's *Authorized redirect URIs*.
3. Paste the Google client ID and secret into Supabase and enable the provider.

**Apple**
1. Needs a paid Apple Developer account ($99/year).
2. In the Apple Developer portal create a **Services ID**, enable
   *Sign in with Apple*, and add the Supabase redirect URL.
3. Create a **Sign in with Apple key**, then enter the Services ID, Team ID,
   Key ID and key in **Authentication → Providers → Apple** in Supabase.

Under **Authentication → URL Configuration**, set the Site URL to where the site
is hosted (for example `https://<you>.github.io/MacroFitness/`).

### 3. Create a table for each user's data

Run this in the Supabase **SQL editor**. It stores each user's data as one JSON
document, matching the shape the app already uses, and makes sure people can
only read and write their own row.

```sql
create table public.user_data (
  user_id uuid primary key references auth.users on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_data enable row level security;

create policy "Users manage their own data"
  on public.user_data for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
```

### 4. Connect the site

Add the Supabase client to `login.html` (and every app page) before `js/core.js`:

```html
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
<script>
  window.supabaseClient = supabase.createClient('YOUR_PROJECT_URL', 'YOUR_ANON_KEY');
</script>
```

Add the buttons to `login.html`:

```html
<button class="btn btn-block" id="google">Continue with Google</button>
<button class="btn btn-block" id="apple">Continue with Apple</button>
<script>
  const redirectTo = new URL('dashboard.html', location.href).href;
  document.getElementById('google').onclick = () =>
    supabaseClient.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } });
  document.getElementById('apple').onclick = () =>
    supabaseClient.auth.signInWithOAuth({ provider: 'apple', options: { redirectTo } });
</script>
```

### 5. Save data to Supabase instead of the browser

All reads and writes go through the `Store` object in `js/core.js`, so this is
the only file that needs to change. The idea:

- On page load, get the signed-in user with `supabaseClient.auth.getSession()`;
  if there is none, send them to `login.html`.
- Load their row once:
  `supabaseClient.from('user_data').select('data').eq('user_id', user.id).maybeSingle()`,
  and keep it in memory (and in `localStorage` as an offline cache).
- In `Store.save()`, write the cache and then
  `supabaseClient.from('user_data').upsert({ user_id: user.id, data, updated_at: new Date().toISOString() })`.
- `Store.signOut()` calls `supabaseClient.auth.signOut()`.
- The user's name and email come from `user.user_metadata.full_name` and `user.email`.

Because Supabase calls are asynchronous, each page's start-up code needs to
wait for the first load (`await Store.ready()`) before rendering. Existing
local profiles can be moved over with **Settings → Export backup** and then
importing the file after signing in.

### Hosting

Social sign-in needs the site on a real `https://` address. The site is all
static files, so GitHub Pages works: in the repository go to
**Settings → Pages**, choose the `main` branch, and save.
