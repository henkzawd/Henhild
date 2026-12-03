-- Shopping lists: several lists per household, items in store order, purchase log and templates.

create table public.shopping_lists (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  name text not null,
  position int not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);
create index on public.shopping_lists (household_id, archived, position);

create table public.shopping_items (
  -- The app generates ids itself so offline changes can be replayed safely.
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  list_id uuid not null references public.shopping_lists on delete cascade,
  name text not null check (length(trim(name)) > 0),
  quantity numeric,
  unit text,
  category text not null default 'annet' references public.categories,
  note text,
  -- "Kan droppes": optional extras from recipes.
  optional boolean not null default false,
  -- Free text such as "eller kyllinglår".
  alternatives text,
  source text not null default 'app' check (source in ('app', 'claude', 'menu', 'template', 'recipe')),
  meal_plan_id uuid references public.meal_plans on delete set null,
  checked boolean not null default false,
  checked_at timestamptz,
  checked_by uuid references public.profiles on delete set null,
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.shopping_items (list_id, checked, category);
-- Deleted rows carry all columns in realtime events, so clients know which list they were on.
alter table public.shopping_items replica identity full;
create trigger shopping_items_updated_at before update on public.shopping_items
  for each row execute function public.set_updated_at();

-- Every item ticked off. Feeds autocomplete, "Legg til igjen" and later price/receipt analysis.
create table public.purchase_log (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  item_id uuid references public.shopping_items on delete set null,
  name text not null,
  quantity numeric,
  unit text,
  category text not null default 'annet',
  purchased_at timestamptz not null default now(),
  purchased_by uuid references public.profiles on delete set null
);
create index on public.purchase_log (household_id, purchased_at desc);
create index on public.purchase_log (household_id, lower(name));

create or replace function public.log_purchase()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.checked and not coalesce(old.checked, false) then
    new.checked_at := coalesce(new.checked_at, now());
    new.checked_by := coalesce(new.checked_by, auth.uid());
    insert into public.purchase_log (household_id, item_id, name, quantity, unit, category, purchased_by)
    values (new.household_id, new.id, new.name, new.quantity, new.unit, new.category, new.checked_by);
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
create trigger shopping_items_log_purchase before insert or update of checked on public.shopping_items
  for each row execute function public.log_purchase();

create table public.shopping_templates (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);

create table public.shopping_template_items (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.shopping_templates on delete cascade,
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  position int not null default 0,
  name text not null,
  quantity numeric,
  unit text,
  category text not null default 'annet' references public.categories
);

-- Every household starts with one list.
insert into public.shopping_lists (household_id, name)
select id, 'Handleliste' from public.households h
where not exists (select 1 from public.shopping_lists l where l.household_id = h.id);

-- Row Level Security --------------------------------------------------------

alter table public.shopping_lists enable row level security;
alter table public.shopping_items enable row level security;
alter table public.purchase_log enable row level security;
alter table public.shopping_templates enable row level security;
alter table public.shopping_template_items enable row level security;

create policy "household" on public.shopping_lists for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.shopping_items for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household reads" on public.purchase_log for select to authenticated
  using (household_id = public.my_household_id());
create policy "household" on public.shopping_templates for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.shopping_template_items for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());

revoke all on public.shopping_lists, public.shopping_items, public.purchase_log,
  public.shopping_templates, public.shopping_template_items from anon;
grant select, insert, update, delete on public.shopping_lists, public.shopping_items,
  public.shopping_templates, public.shopping_template_items to authenticated;
grant select on public.purchase_log to authenticated;

-- Realtime: both phones see changes at once.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.shopping_items, public.shopping_lists;
  end if;
end;
$$;
