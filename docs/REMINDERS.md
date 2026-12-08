# Weigh-in reminders (push notifications)

In **Settings → Weigh-in reminders** each person picks a time and the days
they want a reminder. At that time their phone or computer shows a
"Time to weigh in" notification, even when the site is closed. Tapping it
opens the Weight page. No reminder is sent on days they've already logged a
weight.

Reminders are per device: turning them on on a phone and a laptop gives a
reminder on both. Signing out turns them off on that device.

## Which devices work

| Device | What to do |
|---|---|
| Android (Chrome, Edge, Firefox, Samsung Internet) | Works in the browser. |
| Windows, Mac, Linux (Chrome, Edge, Firefox, Safari) | Works in the browser. |
| iPhone / iPad (iOS 16.4 or later) | Open the site in Safari, tap **Share → Add to Home Screen**, open MacroFitness from the Home Screen icon, then turn reminders on there. Apple only allows website notifications for sites added to the Home Screen. |

## How it works

- `sw.js` (service worker) shows the notification when a push arrives.
- The browser's push subscription, the time, days and timezone are saved in
  the Supabase table `public.push_reminders`. Each person can only see and
  change their own rows.
- A Cloudflare **Cron Trigger** runs the Worker every 15 minutes
  (`worker/reminders.js`). It finds reminders that are due, skips people who
  already weighed in today, and sends the pushes, signed with the site's
  VAPID key. A reminder can arrive up to about 15 minutes after the chosen
  time.

## Setup (once)

1. **Database.** In Supabase open **SQL Editor**, paste all of
   [`supabase/schema.sql`](../supabase/schema.sql) and click **Run**. It is
   safe to run again; it adds the `push_reminders` table.
2. **VAPID private key.** The public half is already in the code. Add the
   private half in the Cloudflare dashboard: **Workers & Pages →
   macrofitness → Settings → Variables and Secrets → Add**, type
   **Secret**, name `VAPID_PRIVATE_KEY`.
3. **Supabase secret key.** In Supabase open **Project Settings → API Keys**
   and copy a **secret key** (`sb_secret_…`). The legacy `service_role` key
   also works. Add it in Cloudflare the same way as a **Secret** named
   `SUPABASE_SECRET_KEY`. This key bypasses row-level security, so it must
   only ever be a Cloudflare secret, never in the website or this repository.
4. Deploy, then on your phone go to **Settings → Weigh-in reminders**, turn
   them on and press **Send a test**.

If the VAPID key ever leaks, make a new key pair: put the new public key in
`js/core.js` and `worker/reminders.js` and the private key in Cloudflare.
Everyone then has to turn reminders on again.

## Limits

On Cloudflare's free plan, one Worker run can make about 50 outbound
requests, so each 15-minute run sends at most 40 reminders. Any beyond that
go out on the next run, within the hour after the chosen time. If you have
more users than that, move to the Workers Paid plan (1,000 per run) and raise
`MAX_PUSHES_PER_RUN` in `worker/reminders.js`.
