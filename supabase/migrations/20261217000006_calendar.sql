-- Calendars (secret ICS addresses from Google/Apple/Outlook) and a shared "call the app" helper for
-- scheduled jobs (morning push, price checks).

create table public.calendar_feeds (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  name text not null check (length(trim(name)) > 0),
  -- The secret address works like a password, so only its owner can read it (the server reads it to fetch events).
  url text not null,
  last_error text,
  created_at timestamptz not null default now()
);

alter table public.calendar_feeds enable row level security;
create policy "own calendars" on public.calendar_feeds for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and household_id = public.my_household_id());

revoke all on public.calendar_feeds from anon;
grant select, insert, update, delete on public.calendar_feeds to authenticated;
grant all on public.calendar_feeds to service_role;

-- Asks the app to run a scheduled job. The app itself decides whether it is the right time.
create or replace function public.ping_app(path text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  url text;
  secret text;
begin
  select value into url from public.app_config where key = 'app_url';
  select value into secret from public.app_config where key = 'cron_secret';
  perform net.http_post(
    url := url || path,
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret, 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
end;
$$;
revoke all on function public.ping_app(text) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'morning-brief';
    -- 05:00 and 06:00 UTC; the app only sends at 07 Oslo time (winter and summer time).
    perform cron.schedule('morning-brief', '0 5,6 * * *', $job$select public.ping_app('/api/cron/morgen')$job$);
  end if;
end;
$$;
