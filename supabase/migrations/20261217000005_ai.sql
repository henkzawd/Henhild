-- Claude in the app: what each call cost, and a monthly budget per household.

create table public.household_settings (
  household_id uuid primary key default public.my_household_id() references public.households on delete cascade,
  -- The app stops calling Claude when this month's spend reaches the budget.
  ai_budget_nok int not null default 100 check (ai_budget_nok between 0 and 5000),
  updated_at timestamptz not null default now()
);

create table public.ai_usage (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households on delete cascade,
  user_id uuid references public.profiles on delete set null,
  feature text not null,
  model text not null,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cache_read_tokens int not null default 0,
  cache_write_tokens int not null default 0,
  web_searches int not null default 0,
  cost_nok numeric(10, 4) not null default 0,
  created_at timestamptz not null default now()
);
create index on public.ai_usage (household_id, created_at desc);

insert into public.household_settings (household_id)
select id from public.households on conflict do nothing;

alter table public.household_settings enable row level security;
alter table public.ai_usage enable row level security;
create policy "household" on public.household_settings for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household reads" on public.ai_usage for select to authenticated
  using (household_id = public.my_household_id());

revoke all on public.household_settings, public.ai_usage from anon;
grant select, insert, update on public.household_settings to authenticated;
grant select on public.ai_usage to authenticated;
grant all on public.household_settings, public.ai_usage to service_role;
