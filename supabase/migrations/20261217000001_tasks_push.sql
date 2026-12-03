-- Tasks with recurrence, snooze and push reminders.

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  title text not null check (length(trim(title)) > 0),
  notes text,
  -- [{ "text": "...", "done": false }]
  checklist jsonb not null default '[]',
  -- null = both of us.
  assignee_id uuid references public.profiles on delete set null,
  -- Take turns: the other adult gets it next time.
  rotate boolean not null default false,
  -- Private tasks are only visible to the one who made them.
  is_private boolean not null default false,
  due_at timestamptz,
  -- 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' (fixed calendar)
  -- | 'after_done' (N days after it was last done)
  recurrence text not null default 'none'
    check (recurrence in ('none', 'daily', 'weekly', 'monthly', 'yearly', 'after_done')),
  recurrence_interval int not null default 1 check (recurrence_interval between 1 and 3650),
  remind boolean not null default true,
  snoozed_until timestamptz,
  notified_at timestamptz,
  completed_at timestamptz,
  source text not null default 'app' check (source in ('app', 'claude')),
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.tasks (household_id, completed_at, due_at);
create trigger tasks_updated_at before update on public.tasks
  for each row execute function public.set_updated_at();

create table public.task_completions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  task_id uuid not null references public.tasks on delete cascade,
  completed_by uuid references public.profiles on delete set null,
  completed_at timestamptz not null default now(),
  was_due_at timestamptz
);
create index on public.task_completions (task_id, completed_at desc);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);

-- Server-only settings and generated secrets (push keys, cron secret). No access from the app's users.
create table public.app_config (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
insert into public.app_config (key, value) values
  ('app_url', 'https://3skift.vercel.app'),
  ('cron_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- Row Level Security --------------------------------------------------------

alter table public.tasks enable row level security;
alter table public.task_completions enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.app_config enable row level security;

create policy "household, private only for creator" on public.tasks for all to authenticated
  using (household_id = public.my_household_id() and (not is_private or created_by = auth.uid()))
  with check (household_id = public.my_household_id() and (not is_private or created_by = auth.uid()));
create policy "household" on public.task_completions for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "own devices" on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and household_id = public.my_household_id());

revoke all on public.tasks, public.task_completions, public.push_subscriptions, public.app_config from anon;
revoke all on public.app_config from authenticated;
grant select, insert, update, delete on public.tasks, public.task_completions, public.push_subscriptions to authenticated;
grant all on public.app_config to service_role;
grant all on public.tasks, public.task_completions, public.push_subscriptions to service_role;

-- Reminders: every minute the database checks for due reminders and, only if there are any,
-- asks the app to send them. Needs the pg_cron and pg_net extensions (both included in Supabase).
create or replace function public.reminders_due()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tasks
    where remind and completed_at is null
      and coalesce(snoozed_until, due_at) <= now()
      and (notified_at is null or notified_at < coalesce(snoozed_until, due_at))
  )
$$;
revoke all on function public.reminders_due() from public, anon, authenticated;

create or replace function public.ping_reminders()
returns void language plpgsql security definer set search_path = '' as $$
declare
  url text;
  secret text;
begin
  if not public.reminders_due() then
    return;
  end if;
  select value into url from public.app_config where key = 'app_url';
  select value into secret from public.app_config where key = 'cron_secret';
  perform net.http_post(
    url := url || '/api/cron/reminders',
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret, 'Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
end;
$$;
revoke all on function public.ping_reminders() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
    create extension if not exists pg_cron;
    perform cron.unschedule(jobid) from cron.job where jobname = 'task-reminders';
    perform cron.schedule('task-reminders', '* * * * *', 'select public.ping_reminders()');
  end if;
end;
$$;
