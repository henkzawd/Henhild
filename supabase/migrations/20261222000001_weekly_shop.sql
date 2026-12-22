-- The weekly shop: remembered prices, a weekly goal, regular items that add themselves, big-batch dinners
-- with planned leftovers, and orders marked "Bestilt". Only adds; nothing that exists is changed or removed.

-- What the week's food should cost, roughly (a goal, never a limit), and what the family does or doesn't eat.
alter table public.household_settings add column if not exists week_goal_nok int not null default 2000 check (week_goal_nok between 0 and 50000);
alter table public.household_settings add column if not exists diet_notes text;

-- "Besøk" or "Spesiell uke": the week may cost more, so the sum is shown in a neutral colour.
create table if not exists public.week_marks (
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  week_start date not null, -- Monday
  kind text not null check (kind in ('besok', 'spesiell')),
  created_at timestamptz not null default now(),
  primary key (household_id, week_start)
);

-- The price of one pack of something on the shopping list. item_key is the item's name in lowercase,
-- unit_base how the list measures it: 'g', 'ml', 'stk', 'boks' … or '' when the list has no amount.
create table if not exists public.item_prices (
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  item_key text not null,
  unit_base text not null default '',
  product text,
  -- Empty when Claude could not price it, so the app doesn't ask again every time.
  pack_price numeric check (pack_price >= 0),
  pack_amount numeric check (pack_amount > 0),
  source text not null default 'anslag' check (source in ('oda', 'anslag')),
  updated_at timestamptz not null default now(),
  primary key (household_id, item_key, unit_base)
);

-- "Snart tomt": a fixed item goes on the list by itself when the week's menu is approved.
alter table public.staples add column if not exists fixed boolean not null default false;
alter table public.staples add column if not exists quantity numeric check (quantity > 0);
alter table public.staples add column if not exists unit text;

-- Orders at Oda. 'kurv' = Claude has filled the cart, 'bestilt' = the family has paid.
create table if not exists public.grocery_orders (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  status text not null default 'kurv' check (status in ('kurv', 'bestilt')),
  week_start date,
  ordered_on date,
  total_nok numeric not null check (total_nok >= 0),
  estimate_nok numeric,
  -- Names on the list Oda didn't have; they stay on the list.
  not_found text[] not null default '{}',
  -- "Kan droppes" lines taken off the list with the order, so "Angre" can put them back.
  dropped_items jsonb not null default '[]',
  -- Menus that went from approved to shopped with this order.
  plan_ids uuid[] not null default '{}',
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists grocery_orders_by_day on public.grocery_orders (household_id, status, ordered_on desc);
drop trigger if exists grocery_orders_updated_at on public.grocery_orders;
create trigger grocery_orders_updated_at before update on public.grocery_orders
  for each row execute function public.set_updated_at();

-- Ordered lines leave the list but are kept. "fixed" marks lines that came from (or were raised by) a fixed item.
alter table public.shopping_items add column if not exists order_id uuid references public.grocery_orders on delete set null;
alter table public.shopping_items add column if not exists fixed boolean not null default false;

-- Big-batch dinners: extra portions made, what they become, and which day eats them.
alter table public.meal_plan_entries add column if not exists extra_portions numeric not null default 0 check (extra_portions >= 0);
alter table public.meal_plan_entries add column if not exists extra_use text check (extra_use in ('middag', 'matpakke', 'fryser'));
alter table public.meal_plan_entries add column if not exists leftover_of uuid references public.meal_plan_entries on delete set null;
-- What to buy for a dinner without a recipe, e.g. {"1 pk fiskegrateng"}.
alter table public.meal_plan_entries add column if not exists items text[] not null default '{}';

alter table public.week_marks enable row level security;
alter table public.item_prices enable row level security;
alter table public.grocery_orders enable row level security;
drop policy if exists "household" on public.week_marks;
drop policy if exists "household reads" on public.item_prices;
drop policy if exists "household reads" on public.grocery_orders;
create policy "household" on public.week_marks for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
-- Prices and orders are written by the server only.
create policy "household reads" on public.item_prices for select to authenticated
  using (household_id = public.my_household_id());
create policy "household reads" on public.grocery_orders for select to authenticated
  using (household_id = public.my_household_id());
revoke all on public.week_marks, public.item_prices, public.grocery_orders from anon;
grant select, insert, update, delete on public.week_marks to authenticated;
grant select on public.item_prices, public.grocery_orders to authenticated;
grant all on public.week_marks, public.item_prices, public.grocery_orders to service_role;
