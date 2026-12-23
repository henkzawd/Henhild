-- Safer and faster changes: a menu and its shopping list are swapped in one step, tasks remember their day of
-- the month and who still lacks a reminder, and calendars and diet checks are remembered between visits.
-- Only adds; nothing that exists is changed or removed.

-- Which week's menu something was bought for, so a changed menu doesn't ask for it again (also after "Tøm kurven").
alter table public.purchase_log add column if not exists meal_plan_id uuid references public.meal_plans on delete set null;
create index if not exists purchase_log_by_menu on public.purchase_log (meal_plan_id) where meal_plan_id is not null;
update public.purchase_log l set meal_plan_id = i.meal_plan_id
  from public.shopping_items i
  where i.id = l.item_id and i.meal_plan_id is not null and l.meal_plan_id is null;

create or replace function public.log_purchase()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.checked and not coalesce(old.checked, false) then
    new.checked_at := coalesce(new.checked_at, now());
    new.checked_by := coalesce(new.checked_by, auth.uid());
    insert into public.purchase_log (household_id, item_id, name, quantity, unit, category, purchased_by, source, meal_plan_id)
    values (new.household_id, new.id, new.name, new.quantity, new.unit, new.category, new.checked_by, new.source, new.meal_plan_id);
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

-- The not-yet-bought lines from a menu become exactly p_items, all or nothing. Lines that are still needed keep
-- their id, so a tick made without network still finds its line.
create or replace function public.replace_menu_items(p_plan_id uuid, p_list_id uuid, p_items jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_household uuid;
  v_kept uuid[] := '{}';
  v_id uuid;
  r record;
begin
  select household_id into v_household from public.meal_plans where id = p_plan_id;
  if v_household is null then
    raise exception 'Fant ikke ukesmenyen';
  end if;
  for r in
    select * from jsonb_to_recordset(p_items) as x(
      name text, quantity numeric, unit text, category text, optional boolean, alternatives text, note text, fixed boolean, source text)
  loop
    select i.id into v_id from public.shopping_items i
      where i.meal_plan_id = p_plan_id and i.list_id = p_list_id and not i.checked
        and lower(i.name) = lower(r.name) and i.unit is not distinct from r.unit
        and i.optional = coalesce(r.optional, false) and i.id <> all (v_kept)
      limit 1 for update;
    if v_id is null then
      insert into public.shopping_items
        (household_id, list_id, meal_plan_id, name, quantity, unit, category, optional, alternatives, note, fixed, source)
      values
        (v_household, p_list_id, p_plan_id, r.name, r.quantity, r.unit, coalesce(r.category, 'annet'), coalesce(r.optional, false),
         r.alternatives, r.note, coalesce(r.fixed, false), coalesce(r.source, 'menu'))
      returning id into v_id;
    else
      update public.shopping_items i
        set quantity = r.quantity, alternatives = r.alternatives, note = r.note,
            fixed = coalesce(r.fixed, false), source = coalesce(r.source, 'menu')
        where i.id = v_id
          and (i.quantity, i.alternatives, i.note, i.fixed, i.source)
            is distinct from (r.quantity, r.alternatives, r.note, coalesce(r.fixed, false), coalesce(r.source, 'menu'));
    end if;
    v_kept := v_kept || v_id;
  end loop;
  delete from public.shopping_items where meal_plan_id = p_plan_id and not checked and id <> all (v_kept);
end;
$$;
revoke all on function public.replace_menu_items(uuid, uuid, jsonb) from public, anon;
grant execute on function public.replace_menu_items(uuid, uuid, jsonb) to authenticated, service_role;

-- A new proposal for some of the days in a week, all or nothing. leftover_from is the day the leftovers come from.
create or replace function public.replace_menu_days(p_plan_id uuid, p_days jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_household uuid;
begin
  select household_id into v_household from public.meal_plans where id = p_plan_id for update;
  if v_household is null then
    raise exception 'Fant ikke ukesmenyen';
  end if;
  delete from public.meal_plan_entries
    where plan_id = p_plan_id and date in (select (d ->> 'date')::date from jsonb_array_elements(p_days) d);
  insert into public.meal_plan_entries
    (plan_id, household_id, date, recipe_id, title, note, adults, children, extra_portions, extra_use, items)
  select p_plan_id, v_household, (d ->> 'date')::date, (d ->> 'recipe_id')::uuid, d ->> 'title', d ->> 'note',
    coalesce((d ->> 'adults')::int, 2), coalesce((d ->> 'children')::int, 1),
    coalesce((d ->> 'extra_portions')::numeric, 0), d ->> 'extra_use',
    array(select jsonb_array_elements_text(coalesce(d -> 'items', '[]'::jsonb)))
  from jsonb_array_elements(p_days) d;
  update public.meal_plan_entries e set leftover_of = s.id
    from jsonb_array_elements(p_days) d, public.meal_plan_entries s
    where e.plan_id = p_plan_id and s.plan_id = p_plan_id and d ->> 'leftover_from' is not null
      and e.date = (d ->> 'date')::date and s.date = (d ->> 'leftover_from')::date;
end;
$$;
revoke all on function public.replace_menu_days(uuid, jsonb) from public, anon;
grant execute on function public.replace_menu_days(uuid, jsonb) to authenticated, service_role;

-- "Den 31. hver måned": the day it was set to, kept through shorter months.
alter table public.tasks add column if not exists month_day smallint check (month_day between 1 and 31);
-- Who still lacks this reminder after a failed push. Empty = nobody has been tried yet.
alter table public.tasks add column if not exists notify_pending uuid[];

create or replace function public.tasks_reset_pending()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.due_at is distinct from old.due_at or new.snoozed_until is distinct from old.snoozed_until
     or (new.notified_at is null and old.notified_at is not null) then
    new.notify_pending := null;
  end if;
  return new;
end;
$$;
drop trigger if exists tasks_reset_pending on public.tasks;
create trigger tasks_reset_pending before update on public.tasks
  for each row execute function public.tasks_reset_pending();

-- Events read from a connected calendar, so pages don't wait for Google or Apple. Only the server reads this.
create table if not exists public.calendar_cache (
  feed_id uuid primary key references public.calendar_feeds on delete cascade,
  household_id uuid not null references public.households on delete cascade,
  from_day date not null,
  to_day date not null,
  events jsonb not null default '[]',
  fetched_at timestamptz not null default now()
);
alter table public.calendar_cache enable row level security;
revoke all on public.calendar_cache from anon, authenticated;
grant all on public.calendar_cache to service_role;

-- Whether a recipe suits what the family has written about their diet. check_hash covers both texts, so a
-- changed recipe or diet is checked again.
create table if not exists public.recipe_diet_checks (
  recipe_id uuid primary key references public.recipes on delete cascade,
  household_id uuid not null references public.households on delete cascade,
  check_hash text not null,
  fits boolean not null,
  checked_at timestamptz not null default now()
);
alter table public.recipe_diet_checks enable row level security;
revoke all on public.recipe_diet_checks from anon, authenticated;
grant all on public.recipe_diet_checks to service_role;
