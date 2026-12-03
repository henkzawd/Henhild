-- Subscriptions and fixed costs, plus what Claude found in uploaded bank files.
-- The bank file itself is never stored: only the summary (merchants, amounts, how often).

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  name text not null check (length(trim(name)) > 0),
  amount_nok numeric(10, 2) not null check (amount_nok >= 0),
  -- How often it is charged.
  billing text not null default 'month' check (billing in ('week', 'month', 'quarter', 'halfyear', 'year')),
  next_charge date,
  category text,
  notes text,
  -- Remind us a week before a yearly/half-yearly renewal, so there is time to cancel.
  remind_before_renewal boolean not null default true,
  reminder_task_id uuid references public.tasks on delete set null,
  active boolean not null default true,
  source text not null default 'app' check (source in ('app', 'claude', 'bank')),
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.subscriptions (household_id, active);
create trigger subscriptions_updated_at before update on public.subscriptions
  for each row execute function public.set_updated_at();

create table public.bank_imports (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  filename text,
  transactions int not null default 0,
  from_date date,
  to_date date,
  -- { subscriptions: [...], frequent: [...], summary: "..." }
  analysis jsonb not null default '{}',
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now()
);
create index on public.bank_imports (household_id, created_at desc);

alter table public.subscriptions enable row level security;
alter table public.bank_imports enable row level security;
create policy "household" on public.subscriptions for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.bank_imports for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());

revoke all on public.subscriptions, public.bank_imports from anon;
grant select, insert, update, delete on public.subscriptions, public.bank_imports to authenticated;
grant all on public.subscriptions, public.bank_imports to service_role;
