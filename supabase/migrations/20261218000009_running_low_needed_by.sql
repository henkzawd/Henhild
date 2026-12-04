-- "Snart tomt": things the family buys regularly, learned from the shopping list and from bank files.
-- "Trengs innen": a date a wish must be bought by.

-- Where a purchase came from, so dinner ingredients don't count as regular buys.
alter table public.purchase_log add column if not exists source text;
update public.purchase_log p
set source = s.source
from public.shopping_items s
where p.item_id = s.id and p.source is null;

create or replace function public.log_purchase()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.checked and not coalesce(old.checked, false) then
    new.checked_at := coalesce(new.checked_at, now());
    new.checked_by := coalesce(new.checked_by, auth.uid());
    insert into public.purchase_log (household_id, item_id, name, quantity, unit, category, purchased_by, source)
    values (new.household_id, new.id, new.name, new.quantity, new.unit, new.category, new.checked_by, new.source);
  elsif not new.checked and coalesce(old.checked, false) then
    -- Unticked by mistake: forget the purchase again.
    delete from public.purchase_log
    where item_id = new.id and purchased_at > now() - interval '1 day';
    new.checked_at := null;
    new.checked_by := null;
  end if;
  return new;
end;
$$;

-- What the family has told the app about a regular buy. Items without a row are found automatically.
create table if not exists public.staples (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  name text not null check (length(trim(name)) > 0),
  -- 'liste': goes on the shopping list (and to Oda). 'butikk': bought in a shop of its own, e.g. bread at the bakery.
  buy_where text not null default 'liste' check (buy_where in ('liste', 'butikk')),
  store text,
  -- The shop as it appears in bank files, so visits there count as buying it.
  merchant_key text,
  -- Their own "every N days"; empty means the app works it out.
  interval_days int check (interval_days between 1 and 365),
  snoozed_until date,
  muted boolean not null default false,
  learned_from text not null default 'app' check (learned_from in ('app', 'bank', 'claude')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists staples_name on public.staples (household_id, lower(name));
drop trigger if exists staples_updated_at on public.staples;
create trigger staples_updated_at before update on public.staples
  for each row execute function public.set_updated_at();

-- Shops in the bank files Claude has asked about, and what the family answered.
create table if not exists public.bank_shop_notes (
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  merchant_key text not null,
  label text,
  answer text,
  asked_at timestamptz not null default now(),
  primary key (household_id, merchant_key)
);

alter table public.staples enable row level security;
alter table public.bank_shop_notes enable row level security;
drop policy if exists "household" on public.staples;
drop policy if exists "household" on public.bank_shop_notes;
create policy "household" on public.staples for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.bank_shop_notes for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
revoke all on public.staples, public.bank_shop_notes from anon;
grant select, insert, update, delete on public.staples, public.bank_shop_notes to authenticated;
grant all on public.staples, public.bank_shop_notes to service_role;

-- "Trengs innen": the date a wish must be bought by, and which reminder was last sent ('30', '7' or '0' days before).
alter table public.wishes add column if not exists needed_by date;
alter table public.wishes add column if not exists needed_reminded text;
