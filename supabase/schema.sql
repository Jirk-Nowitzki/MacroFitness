-- MacroFitness database setup. Run once in the Supabase SQL Editor.
-- Safe to run again: every statement checks before creating.

-- One row per user holding all of their MacroFitness data as JSON.
create table if not exists public.user_data (
  user_id uuid primary key references auth.users on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Row-level security: people can only see and change their own row.
alter table public.user_data enable row level security;

drop policy if exists "Users manage their own data" on public.user_data;
create policy "Users manage their own data"
  on public.user_data for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Signed-in users need table access for the policy above to apply.
-- Signed-out visitors (anon) get nothing.
grant select, insert, update, delete on public.user_data to authenticated;
revoke all on public.user_data from anon;

-- ---------------------------------------------------------------------------
-- Weigh-in reminders (push notifications). One row per device or browser
-- that turned reminders on. The Cloudflare Worker reads these with the
-- Supabase secret key to send reminders; people manage only their own rows.
create table if not exists public.push_reminders (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade default auth.uid(),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  remind_at time not null default '07:00',
  days smallint[] not null default '{0,1,2,3,4,5,6}',  -- 0 = Sunday
  timezone text not null default 'UTC',
  last_sent_on date,
  created_at timestamptz not null default now()
);

create index if not exists push_reminders_user_id_idx on public.push_reminders (user_id);

alter table public.push_reminders enable row level security;

drop policy if exists "Users manage their own reminders" on public.push_reminders;
create policy "Users manage their own reminders"
  on public.push_reminders for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.push_reminders to authenticated;
revoke all on public.push_reminders from anon;
