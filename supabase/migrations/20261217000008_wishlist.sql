-- Wishlist with price watching. Prices are checked daily or weekly and kept as history.

create table public.wishes (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  title text not null check (length(trim(title)) > 0),
  -- A product page (optional). Without it, Claude searches Norwegian stores for the best price.
  url text,
  notes text,
  -- Tell us when the price is at or below this.
  target_price numeric(10, 2),
  check_frequency text not null default 'weekly' check (check_frequency in ('daily', 'weekly', 'never')),
  last_checked_at timestamptz,
  last_price numeric(10, 2),
  last_store text,
  last_price_url text,
  lowest_price numeric(10, 2),
  last_alerted_price numeric(10, 2),
  check_error text,
  status text not null default 'active' check (status in ('active', 'bought', 'archived')),
  source text not null default 'app' check (source in ('app', 'claude')),
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.wishes (household_id, status);
create trigger wishes_updated_at before update on public.wishes
  for each row execute function public.set_updated_at();

create table public.price_observations (
  id bigint generated always as identity primary key,
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  wish_id uuid not null references public.wishes on delete cascade,
  price numeric(10, 2) not null check (price >= 0),
  store text,
  url text,
  source text not null default 'auto' check (source in ('auto', 'manual', 'claude')),
  observed_at timestamptz not null default now()
);
create index on public.price_observations (wish_id, observed_at);

alter table public.wishes enable row level security;
alter table public.price_observations enable row level security;
create policy "household" on public.wishes for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.price_observations for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());

revoke all on public.wishes, public.price_observations from anon;
grant select, insert, update, delete on public.wishes, public.price_observations to authenticated;
grant all on public.wishes, public.price_observations to service_role;

-- Daily price check at 06:15 Oslo winter time (05:15 UTC). The app decides which wishes are due.
-- Saturday morning menu proposal (06:50 UTC), made by the app itself when Claude is switched on.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'price-check';
    perform cron.schedule('price-check', '15 5 * * *', $job$select public.ping_app('/api/cron/priser')$job$);
    perform cron.unschedule(jobid) from cron.job where jobname = 'weekly-menu';
    perform cron.schedule('weekly-menu', '50 6 * * 6', $job$select public.ping_app('/api/cron/ukesmeny')$job$);
  end if;
end;
$$;
