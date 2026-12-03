-- "Faste bestillinger": things that aren't dinner (smoothie, bananpannekaker) whose ingredients go on the
-- shopping list in one go. And a simple household budget built from bank statements.

create table if not exists public.quick_orders (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  name text not null check (length(trim(name)) > 0),
  -- How many portions the ingredient list is for.
  servings numeric not null default 1 check (servings > 0),
  -- One line per ingredient with amount first, e.g. "1 banan", "1 dl havregryn".
  ingredients text[] not null default '{}',
  note text,
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists quick_orders_name on public.quick_orders (household_id, lower(name));
drop trigger if exists quick_orders_updated_at on public.quick_orders;
create trigger quick_orders_updated_at before update on public.quick_orders
  for each row execute function public.set_updated_at();

-- Bank transactions the family uploads for the budget. The hash makes re-uploading overlapping files safe.
create table if not exists public.bank_transactions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  date date not null,
  text text not null,
  amount numeric(12, 2) not null,
  hash text not null,
  created_at timestamptz not null default now(),
  unique (household_id, hash)
);
create index if not exists bank_transactions_date on public.bank_transactions (household_id, date);

-- The family's own choice of category for a shop ("kiwi" → Dagligvarer is built in; this is for the rest).
create table if not exists public.bank_merchant_categories (
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  merchant_key text not null,
  category text not null,
  primary key (household_id, merchant_key)
);

create table if not exists public.budget_settings (
  household_id uuid primary key default public.my_household_id() references public.households on delete cascade,
  -- Roughly what comes in per month after tax, and how much they want left over.
  income_nok numeric(12, 2),
  savings_goal_nok numeric(12, 2),
  -- { "Dagligvarer": 9000, "Spise ute": 1500, ... } per month
  limits jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.quick_orders enable row level security;
alter table public.bank_transactions enable row level security;
alter table public.bank_merchant_categories enable row level security;
alter table public.budget_settings enable row level security;
drop policy if exists "household" on public.quick_orders;
drop policy if exists "household" on public.bank_transactions;
drop policy if exists "household" on public.bank_merchant_categories;
drop policy if exists "household" on public.budget_settings;
create policy "household" on public.quick_orders for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.bank_transactions for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.bank_merchant_categories for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.budget_settings for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());

revoke all on public.quick_orders, public.bank_transactions, public.bank_merchant_categories, public.budget_settings from anon;
grant select, insert, update, delete on public.quick_orders, public.bank_transactions, public.bank_merchant_categories, public.budget_settings to authenticated;
grant all on public.quick_orders, public.bank_transactions, public.bank_merchant_categories, public.budget_settings to service_role;
