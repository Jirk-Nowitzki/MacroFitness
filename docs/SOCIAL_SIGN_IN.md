# Sign-in setup (Supabase)

MacroFitness signs people in with Supabase and saves each user's data to the
`public.user_data` table. Email and password sign-in works as soon as the
database is set up. Google and Apple buttons appear on the login page by
themselves once you switch those providers on in Supabase; no code change is
needed.

## 1. Database (required)

In the Supabase dashboard open **SQL Editor**, paste the contents of
[`supabase/schema.sql`](../supabase/schema.sql) and click **Run**. It creates
the table if needed, turns on row-level security so each person can only
read and write their own data, and gives signed-in users access to it.

## 2. Site address (required)

**Authentication → URL Configuration**

- **Site URL**: your live site, e.g. `https://macrofitness.<your-subdomain>.workers.dev`
- **Redirect URLs**: add `https://<your site>/**` so confirmation, password-reset
  and Google/Apple links can return to any page of the site.

## 3. Email sign-in

On by default (**Authentication → Sign In / Providers → Email**). With
**Confirm email** on, new users must click the link in their inbox before
they can sign in. Supabase's built-in email sender is rate-limited and meant
for testing; for real users add your own SMTP server under
**Authentication → Emails → SMTP Settings**.

## 4. Google (optional)

1. In [Google Cloud Console](https://console.cloud.google.com), open
   **APIs & Services → OAuth consent screen** and set it up (app name, support
   email).
2. Go to **APIs & Services → Credentials → Create credentials → OAuth client ID**,
   type **Web application**.
3. Under **Authorized redirect URIs**, add the **Callback URL** shown on
   Supabase's **Authentication → Sign In / Providers → Google** page
   (`https://snxcugutvkmgnjqbsvir.supabase.co/auth/v1/callback`).
4. Copy the **Client ID** and **Client secret** into that Supabase page and
   enable Google.

## 5. Apple (optional)

Needs a paid Apple Developer account.

1. In the Apple Developer portal, create an **App ID** with *Sign in with Apple*
   enabled, then a **Services ID** for the website. In the Services ID's
   *Sign in with Apple* settings, add your site's domain and the Supabase
   callback URL above as the return URL.
2. Create a **Key** with *Sign in with Apple* enabled and download the `.p8` file.
3. In Supabase's **Apple** provider page, enter the Services ID, Team ID,
   Key ID and the key, then enable Apple. Supabase's page explains how it turns
   these into the client secret; Apple requires renewing it every 6 months.
