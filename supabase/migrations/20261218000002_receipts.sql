-- Scanned receipts: what we bought and what it cost, so the app learns our real grocery prices.
-- The photo itself is not stored, only what Claude read from it.

create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  store text,
  purchased_on date,
  total_nok numeric(10, 2),
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now()
);
create index on public.receipts (household_id, purchased_on desc);

create table public.receipt_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  receipt_id uuid not null references public.receipts on delete cascade,
  name text not null,
  quantity numeric,
  unit text,
  price_nok numeric(10, 2) not null,
  category text not null default 'annet',
  discounted boolean not null default false
);
create index on public.receipt_items (household_id, lower(name));

alter table public.receipts enable row level security;
alter table public.receipt_items enable row level security;
create policy "household" on public.receipts for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.receipt_items for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());

revoke all on public.receipts, public.receipt_items from anon;
grant select, insert, update, delete on public.receipts, public.receipt_items to authenticated;
grant all on public.receipts, public.receipt_items to service_role;
