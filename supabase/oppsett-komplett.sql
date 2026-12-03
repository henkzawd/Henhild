-- 3. skift: komplett oppsett for et NYTT Supabase-prosjekt.
-- 1) Bytt ut de to e-postadressene og navnene i seksjonen «HUSSTANDEN» lenger ned.
-- 2) Lim inn hele filen i Supabase → SQL Editor og trykk Run. Kjøres bare én gang.


-- ===== 20261125000001_core.sql =====
-- Core: households, allow-list, profiles, activity log, and the RLS helper.

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

-- Who may sign in. Only readable by the service role (RLS on, no policies).
create table public.allowed_emails (
  email text primary key check (email = lower(email)),
  household_id uuid not null references public.households on delete cascade,
  display_name text
);

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  household_id uuid not null references public.households on delete restrict,
  display_name text not null,
  email text not null,
  avatar_color text,
  morning_brief_enabled boolean not null default true,
  notify_tasks boolean not null default true,
  timezone text not null default 'Europe/Oslo',
  created_at timestamptz not null default now()
);
create index on public.profiles (household_id);

-- The signed-in user's household. SECURITY DEFINER so policies can call it without recursion.
create or replace function public.my_household_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select household_id from public.profiles where id = auth.uid()
$$;

-- Refuse sign-ups that are not on the allow-list; create the profile for those that are.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  allowed public.allowed_emails;
begin
  select * into allowed from public.allowed_emails where email = lower(new.email);
  if not found then
    raise exception 'Email % is not on the allow-list', new.email
      using errcode = 'insufficient_privilege';
  end if;

  insert into public.profiles (id, household_id, display_name, email)
  values (
    new.id,
    allowed.household_id,
    coalesce(allowed.display_name, new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
    lower(new.email)
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Who did what, from where (app, Claude via MCP, or the system).
create table public.activity_log (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households on delete cascade,
  user_id uuid references public.profiles on delete set null,
  source text not null check (source in ('app', 'claude', 'system')),
  action text not null,
  entity text not null,
  entity_id text,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index on public.activity_log (household_id, created_at desc);

-- Row Level Security -------------------------------------------------------

alter table public.households enable row level security;
alter table public.allowed_emails enable row level security;
alter table public.profiles enable row level security;
alter table public.activity_log enable row level security;

revoke all on public.allowed_emails from anon, authenticated;

create policy "members read own household" on public.households
  for select to authenticated using (id = public.my_household_id());

create policy "members read household profiles" on public.profiles
  for select to authenticated using (household_id = public.my_household_id());

create policy "users update own profile" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Users may only change harmless profile columns (never household_id or email).
revoke update on public.profiles from authenticated;
grant update (display_name, avatar_color, morning_brief_enabled, notify_tasks, timezone)
  on public.profiles to authenticated;

create policy "members read activity" on public.activity_log
  for select to authenticated using (household_id = public.my_household_id());

create policy "members write activity" on public.activity_log
  for insert to authenticated
  with check (household_id = public.my_household_id() and user_id = auth.uid());

revoke all on public.households, public.profiles, public.activity_log from anon;

-- Explicit grants, so the app works whether or not the project grants API access to new tables
-- automatically. RLS above still decides which rows are visible.
grant select on public.households to authenticated;
grant select on public.profiles to authenticated;
grant select, insert on public.activity_log to authenticated;


-- ===== 20261203000001_recipes.sql =====
-- Recipes, cooking history (ratings) and weekly menus.
-- household_id defaults to the signed-in user's household, so the app never has to send it.

-- Store sections in walking order. Shared by recipes and (later) the shopping list.
create table public.categories (
  slug text primary key,
  name text not null,
  store_order int not null
);
alter table public.categories enable row level security;
create policy "anyone signed in reads categories" on public.categories
  for select to authenticated using (true);

insert into public.categories (slug, name, store_order) values
  ('frukt-gront', 'Frukt og grønt', 10),
  ('brod', 'Brød og bakevarer', 20),
  ('meieri', 'Meieri og egg', 30),
  ('kjott-fisk', 'Kjøtt, fisk og pålegg', 40),
  ('frys', 'Frysevarer', 50),
  ('torrvarer', 'Tørrvarer og hermetikk', 60),
  ('drikke', 'Drikke', 70),
  ('husholdning', 'Husholdning', 80),
  ('baby', 'Baby', 90),
  ('annet', 'Annet', 100);

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table public.recipes (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  title text not null,
  description text,
  source_url text,
  source_name text,
  image_url text,
  -- Portions in adult-equivalents; a child counts as 0.5. Baseline is 2 adults + 1 child.
  base_servings numeric not null default 2.5 check (base_servings > 0),
  total_minutes int,
  tags text[] not null default '{}',
  steps text[] not null default '{}',
  -- 'next_week' = prefer it in the next menu proposal.
  priority text not null default 'none' check (priority in ('none', 'next_week')),
  archived boolean not null default false,
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.recipes (household_id, archived);
create trigger recipes_updated_at before update on public.recipes
  for each row execute function public.set_updated_at();

create table public.recipe_ingredients (
  id uuid primary key default gen_random_uuid(),
  recipe_id uuid not null references public.recipes on delete cascade,
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  position int not null default 0,
  name text not null,
  quantity numeric,
  unit text,
  category text not null default 'annet' references public.categories,
  optional boolean not null default false,
  note text,
  -- [{ "name": "...", "quantity": 500, "unit": "g", "note": "..." }]
  alternatives jsonb not null default '[]'
);
create index on public.recipe_ingredients (recipe_id, position);

-- Every time a dish is made: when, by whom, and how it went.
create table public.meals (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  recipe_id uuid not null references public.recipes on delete cascade,
  cooked_on date not null default (now() at time zone 'Europe/Oslo')::date,
  rating smallint check (rating between 1 and 5),
  comment text,
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now()
);
create index on public.meals (household_id, recipe_id, cooked_on desc);

-- Per-recipe numbers for sorting ("best rated", "most often", "longest since").
create view public.recipe_stats with (security_invoker = true) as
select
  r.id as recipe_id,
  r.household_id,
  count(m.id)::int as times_cooked,
  round(avg(m.rating)::numeric, 1) as avg_rating,
  max(m.cooked_on) as last_cooked_on
from public.recipes r
left join public.meals m on m.recipe_id = r.id
group by r.id, r.household_id;

create table public.meal_plans (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  week_start date not null, -- Monday
  status text not null default 'draft' check (status in ('draft', 'approved', 'shopped')),
  source text not null default 'app' check (source in ('app', 'claude')),
  notes text,
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, week_start)
);
create trigger meal_plans_updated_at before update on public.meal_plans
  for each row execute function public.set_updated_at();

create table public.meal_plan_entries (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.meal_plans on delete cascade,
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  date date not null,
  recipe_id uuid references public.recipes on delete set null,
  title text, -- free text when there is no recipe ("Rester", "Middag hos besteforeldre")
  adults int not null default 2,
  children int not null default 1,
  -- { "<ingredient id>": <index into alternatives> }
  chosen_alternatives jsonb not null default '{}',
  include_optional boolean not null default false,
  note text,
  check (recipe_id is not null or title is not null)
);
create index on public.meal_plan_entries (plan_id, date);

-- Row Level Security --------------------------------------------------------

alter table public.recipes enable row level security;
alter table public.recipe_ingredients enable row level security;
alter table public.meals enable row level security;
alter table public.meal_plans enable row level security;
alter table public.meal_plan_entries enable row level security;

create policy "household" on public.recipes for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.recipe_ingredients for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.meals for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.meal_plans for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "household" on public.meal_plan_entries for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());

revoke all on public.recipes, public.recipe_ingredients, public.meals, public.meal_plans,
  public.meal_plan_entries, public.categories from anon;

-- Explicit grants (see core migration). RLS policies above limit rows to the household.
grant select on public.categories to authenticated;
grant select, insert, update, delete on public.recipes, public.recipe_ingredients, public.meals,
  public.meal_plans, public.meal_plan_entries to authenticated;
grant select on public.recipe_stats to authenticated;


-- ===== 20261210000001_shopping.sql =====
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


-- ===== 20261217000001_tasks_push.sql =====
-- Tasks with recurrence, snooze and push reminders.

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  title text not null check (length(trim(title)) > 0),
  notes text,
  -- [{ "text": "...", "done": false }]
  checklist jsonb not null default '[]',
  -- null = both of us.
  assignee_id uuid references public.profiles on delete set null,
  -- Take turns: the other adult gets it next time.
  rotate boolean not null default false,
  -- Private tasks are only visible to the one who made them.
  is_private boolean not null default false,
  due_at timestamptz,
  -- 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' (fixed calendar)
  -- | 'after_done' (N days after it was last done)
  recurrence text not null default 'none'
    check (recurrence in ('none', 'daily', 'weekly', 'monthly', 'yearly', 'after_done')),
  recurrence_interval int not null default 1 check (recurrence_interval between 1 and 3650),
  remind boolean not null default true,
  snoozed_until timestamptz,
  notified_at timestamptz,
  completed_at timestamptz,
  source text not null default 'app' check (source in ('app', 'claude')),
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.tasks (household_id, completed_at, due_at);
create trigger tasks_updated_at before update on public.tasks
  for each row execute function public.set_updated_at();

create table public.task_completions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  task_id uuid not null references public.tasks on delete cascade,
  completed_by uuid references public.profiles on delete set null,
  completed_at timestamptz not null default now(),
  was_due_at timestamptz
);
create index on public.task_completions (task_id, completed_at desc);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);

-- Server-only settings and generated secrets (push keys, cron secret). No access from the app's users.
create table public.app_config (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
insert into public.app_config (key, value) values
  ('app_url', 'https://3skift.vercel.app'),
  ('cron_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- Row Level Security --------------------------------------------------------

alter table public.tasks enable row level security;
alter table public.task_completions enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.app_config enable row level security;

create policy "household, private only for creator" on public.tasks for all to authenticated
  using (household_id = public.my_household_id() and (not is_private or created_by = auth.uid()))
  with check (household_id = public.my_household_id() and (not is_private or created_by = auth.uid()));
create policy "household" on public.task_completions for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
create policy "own devices" on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and household_id = public.my_household_id());

revoke all on public.tasks, public.task_completions, public.push_subscriptions, public.app_config from anon;
revoke all on public.app_config from authenticated;
grant select, insert, update, delete on public.tasks, public.task_completions, public.push_subscriptions to authenticated;
grant all on public.app_config to service_role;
grant all on public.tasks, public.task_completions, public.push_subscriptions to service_role;

-- Reminders: every minute the database checks for due reminders and, only if there are any,
-- asks the app to send them. Needs the pg_cron and pg_net extensions (both included in Supabase).
create or replace function public.reminders_due()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tasks
    where remind and completed_at is null
      and coalesce(snoozed_until, due_at) <= now()
      and (notified_at is null or notified_at < coalesce(snoozed_until, due_at))
  )
$$;
revoke all on function public.reminders_due() from public, anon, authenticated;

create or replace function public.ping_reminders()
returns void language plpgsql security definer set search_path = '' as $$
declare
  url text;
  secret text;
begin
  if not public.reminders_due() then
    return;
  end if;
  select value into url from public.app_config where key = 'app_url';
  select value into secret from public.app_config where key = 'cron_secret';
  perform net.http_post(
    url := url || '/api/cron/reminders',
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret, 'Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
end;
$$;
revoke all on function public.ping_reminders() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
    create extension if not exists pg_cron;
    perform cron.unschedule(jobid) from cron.job where jobname = 'task-reminders';
    perform cron.schedule('task-reminders', '* * * * *', 'select public.ping_reminders()');
  end if;
end;
$$;


-- ===== HUSSTANDEN =====
-- Run ONCE in the Supabase SQL editor, after the migrations.
-- Replace the two e-mail addresses and names below with your own (lowercase e-mail).

with h as (
  insert into public.households (name) values ('Familien') returning id
)
insert into public.allowed_emails (email, household_id, display_name)
select e.email, h.id, e.name
from h, (values
  ('forelder1@gmail.com', 'Henrik'),
  ('forelder2@gmail.com', 'Partner')
) as e(email, name);


-- ===== BASISOPPSKRIFTER =====
-- Generated by scripts/generate-recipe-seed.mjs. Base recipes written for this app.
-- Run once in the Supabase SQL editor, after the migrations and setup-household.sql.
do $$
declare
  h uuid;
  r uuid;
begin
  for h in select id from public.households loop

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Mild kyllinggryte med kokosmelk', 'Rask og mild gryte som barn også liker. Mye grønnsaker.', 30, array['kylling', 'gryte', 'hverdag']::text[], array['Sett på risen etter anvisningen på pakken.', 'Skjær kyllingen i biter. Hakk løk og hvitløk, del paprika og brokkoli i biter.', 'Brun kyllingen i litt olje i en stor panne. Ta den ut.', 'Fres løk, hvitløk og karri i et par minutter. Tilsett kokosmelk, paprika og brokkoli.', 'Legg kyllingen tilbake og la det småkoke i 8–10 minutter. Smak til med salt.', 'Server med ris, og koriander og nøtter til de voksne.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kyllingfilet', 500, 'g', 'kjott-fisk', false, null, '[{"name":"Kyllinglårfilet","quantity":500,"unit":"g"},{"name":"Kalkunfilet","quantity":500,"unit":"g"},{"name":"Svinefilet","quantity":500,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Kokosmelk', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Hvitløk', 2, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Paprika', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Brokkoli', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Mild karri', 2, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Ris', 3, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Fersk koriander', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 9, 'Cashewnøtter', 50, 'g', 'torrvarer', true, 'Ikke til de minste', '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Laks i ovn med poteter og brokkoli', 'Enkel ovnsrett med lite oppvask. God kilde til omega-3.', 35, array['fisk', 'ovn', 'hverdag']::text[], array['Sett ovnen på 200 °C.', 'Del potetene i to, vend dem i olje og salt, og stek dem på et brett i 15 minutter.', 'Legg laks og brokkolibuketter på brettet sammen med potetene. Drypp over litt olje.', 'Stek videre i 12–15 minutter til laksen er akkurat gjennomstekt.', 'Server med sitronbåter, dill og rømme.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Laksefilet', 450, 'g', 'kjott-fisk', false, null, '[{"name":"Ørretfilet","quantity":450,"unit":"g"},{"name":"Torskefilet","quantity":450,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Småpoteter', 700, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Brokkoli', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Olivenolje', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Sitron', 1, 'stk', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 5, 'Fersk dill', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 6, 'Rømme', 1, 'beger', 'meieri', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Spaghetti bolognese med ekstra grønnsaker', 'Klassiker med gulrot og squash gjemt i sausen.', 40, array['kjøttdeig', 'pasta', 'barnevennlig']::text[], array['Hakk løk og hvitløk. Riv gulrot og squash grovt.', 'Brun kjøttdeigen i en kjele. Tilsett løk, hvitløk, gulrot og squash, og fres i noen minutter.', 'Tilsett tomatene og la sausen småkoke under lokk i minst 20 minutter. Smak til med salt og pepper.', 'Kok spaghetti etter anvisningen på pakken.', 'Server med revet parmesan.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kjøttdeig', 400, 'g', 'kjott-fisk', false, null, '[{"name":"Kyllingkjøttdeig","quantity":400,"unit":"g"},{"name":"Kalkunkjøttdeig","quantity":400,"unit":"g"},{"name":"Røde linser","quantity":2,"unit":"dl","note":"Vegetar"}]'::jsonb),
      (r, h, 1, 'Hakkede tomater', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Hvitløk', 2, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Gulrot', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Squash', 0.5, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Spaghetti', 350, 'g', 'torrvarer', false, null, '[{"name":"Fullkornsspaghetti","quantity":350,"unit":"g"}]'::jsonb),
      (r, h, 7, 'Parmesan', 50, 'g', 'meieri', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Taco-fredag', 'Fredagstaco med mye grønt på bordet.', 30, array['kjøttdeig', 'fredag', 'barnevennlig']::text[], array['Brun kjøttdeigen og rør inn tacokrydder og vann etter anvisningen på posen.', 'Kutt salat, tomat og agurk. Mos avokado med litt salt og sitron.', 'Varm lefsene og sett alt på bordet.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kjøttdeig', 400, 'g', 'kjott-fisk', false, null, '[{"name":"Kyllingkjøttdeig","quantity":400,"unit":"g"},{"name":"Kyllingstrimler","quantity":400,"unit":"g"},{"name":"Svarte bønner","quantity":2,"unit":"boks","note":"Vegetar"}]'::jsonb),
      (r, h, 1, 'Tacokrydder', 1, 'pose', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Tortillalefser', 8, 'stk', 'brod', false, null, '[{"name":"Tacoskjell","quantity":1,"unit":"pk"}]'::jsonb),
      (r, h, 3, 'Isbergsalat', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Tomat', 3, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Agurk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Revet ost', 150, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 7, 'Rømme', 1, 'beger', 'meieri', true, null, '[]'::jsonb),
      (r, h, 8, 'Avokado', 2, 'stk', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 9, 'Mais', 1, 'boks', 'torrvarer', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Fiskekaker med råkost og poteter', 'Rask hverdagsfisk. Råkosten gir farge og knas.', 25, array['fisk', 'rask', 'barnevennlig']::text[], array['Kok potetene møre i lettsaltet vann, ca. 20 minutter.', 'Riv gulrot og eple, og vend med en skvett sitron.', 'Stek fiskekakene gyldne i litt smør eller olje.', 'Server med poteter, råkost og remulade.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Fiskekaker', 600, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Poteter', 700, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Gulrot', 3, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Eple', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Sitron', 0.5, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Remulade', 1, 'tube', 'meieri', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Ovnsbakte kyllinglår med rotgrønnsaker', 'Ett brett i ovnen. Rester blir god lunsj.', 50, array['kylling', 'ovn']::text[], array['Sett ovnen på 220 °C.', 'Skjær poteter, gulrot, søtpotet og rødløk i biter. Vend med olje, salt og paprikapulver.', 'Legg grønnsakene på et brett og kyllinglårene oppå. Krydre med salt og pepper.', 'Stek i 35–40 minutter til kyllingen er gjennomstekt og skinnet sprøtt.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kyllinglår med skinn', 6, 'stk', 'kjott-fisk', false, null, '[{"name":"Kyllingfilet","quantity":500,"unit":"g","note":"Kortere steketid"},{"name":"Svinekoteletter","quantity":4,"unit":"stk"}]'::jsonb),
      (r, h, 1, 'Poteter', 600, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Gulrot', 3, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Søtpotet', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Rødløk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Olivenolje', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Paprikapulver', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Fersk rosmarin', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Tomatsuppe med røde linser', 'Billig, mettende og vegetarisk. Kan fryses.', 30, array['vegetar', 'suppe', 'billig']::text[], array['Hakk løk, hvitløk og gulrot, og fres det mykt i litt olje.', 'Tilsett linser, tomater, buljong og 7 dl vann.', 'La suppen koke i ca. 15 minutter til linsene er møre. Kjør den jevn med stavmikser.', 'Smak til med salt og pepper. Server med brød og en klatt crème fraîche.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Røde linser', 2, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Hakkede tomater', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Hvitløk', 2, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Gulrot', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Grønnsaksbuljong', 1, 'terning', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Grovbrød', 1, 'stk', 'brod', false, null, '[]'::jsonb),
      (r, h, 7, 'Crème fraîche', 1, 'beger', 'meieri', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Pasta med laks og spinat', 'Kremet pasta som er klar på et kvarter.', 20, array['fisk', 'pasta', 'rask']::text[], array['Kok pastaen etter anvisningen på pakken.', 'Skjær laksen i terninger. Fres hvitløk i litt olje og hell i fløten.', 'La fløten småkoke i et par minutter. Legg i laksen og la den trekke i 4–5 minutter.', 'Rør inn spinat og revet sitronskall, og vend sausen med pastaen.', 'Server med revet parmesan.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Laksefilet', 350, 'g', 'kjott-fisk', false, null, '[{"name":"Kyllingfilet","quantity":350,"unit":"g"},{"name":"Røkt laks","quantity":200,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Pasta', 350, 'g', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Babyspinat', 1, 'pose', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Matfløte', 3, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 4, 'Hvitløk', 1, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Sitron', 0.5, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Parmesan', 40, 'g', 'meieri', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Torsk i form med tomat og squash', 'Mild hvit fisk i saftig tomatsaus.', 35, array['fisk', 'ovn', 'sunn']::text[], array['Sett ovnen på 200 °C og sett på risen.', 'Skjær squash og løk i tynne skiver, og legg dem i en ildfast form med tomatene. Smak til med salt.', 'Legg torsken oppå, og strø over salt, pepper og eventuelt oliven.', 'Stek i ca. 20 minutter til fisken flaker seg.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Torskefilet', 500, 'g', 'kjott-fisk', false, null, '[{"name":"Seifilet","quantity":500,"unit":"g"},{"name":"Hysefilet","quantity":500,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Hakkede tomater', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Squash', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Ris', 3, 'dl', 'torrvarer', false, null, '[{"name":"Poteter","quantity":700,"unit":"g"}]'::jsonb),
      (r, h, 5, 'Oliven', 1, 'glass', 'torrvarer', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Kyllingwok med nudler', 'Rask wok som bruker opp grønnsaker.', 20, array['kylling', 'wok', 'rask']::text[], array['Kok nudlene og skyll dem i kaldt vann.', 'Skjær kylling og grønnsaker i strimler.', 'Stek kyllingen på høy varme i en wok eller stor panne. Tilsett hvitløk og grønnsaker, og stek i 3–4 minutter.', 'Vend inn nudler og soyasaus. Server med nøtter og chili ved siden av.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kyllingfilet', 400, 'g', 'kjott-fisk', false, null, '[{"name":"Svinestrimler","quantity":400,"unit":"g"},{"name":"Biffstrimler","quantity":400,"unit":"g"},{"name":"Tofu","quantity":400,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Eggnudler', 250, 'g', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Brokkoli', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Paprika', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Gulrot', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Soyasaus', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Hvitløk', 2, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Cashewnøtter', 50, 'g', 'torrvarer', true, null, '[]'::jsonb),
      (r, h, 8, 'Fersk chili', 1, 'stk', 'frukt-gront', true, 'Til de voksne', '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Grønnsaksomelett i ovn', 'Bruk det som er igjen i kjøleskapet. Fin kveldsmat også.', 30, array['vegetar', 'egg', 'restemat']::text[], array['Sett ovnen på 200 °C.', 'Visp egg og melk med litt salt og pepper.', 'Legg spinat og paprika i en smurt ildfast form. Hell over eggeblandingen og strø over osten.', 'Stek i ca. 20 minutter til omeletten har stivnet. Server med grovbrød.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Egg', 8, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 1, 'Melk', 1, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 2, 'Babyspinat', 0.5, 'pose', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Paprika', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Revet ost', 100, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 5, 'Grovbrød', 1, 'stk', 'brod', false, null, '[]'::jsonb),
      (r, h, 6, 'Skinkestrimler', 100, 'g', 'kjott-fisk', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, tags, steps, source_name)
    values (h, 'Kjøttboller i tomatsaus', 'Små kjøttboller som er lette å spise for små hender.', 40, array['kjøttdeig', 'barnevennlig']::text[], array['Bland kjøttdeig, egg, havregryn og litt salt. Form små boller.', 'Brun kjøttbollene i en stekepanne og ta dem ut.', 'Fres løk og hvitløk, tilsett tomatene og la sausen koke i 5 minutter.', 'Legg kjøttbollene i sausen og la dem småkoke i 10–15 minutter.', 'Kok pastaen og server med basilikum.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kjøttdeig', 400, 'g', 'kjott-fisk', false, null, '[{"name":"Kalkunkjøttdeig","quantity":400,"unit":"g"},{"name":"Kyllingkjøttdeig","quantity":400,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Egg', 1, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 2, 'Havregryn', 0.5, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Hakkede tomater', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Hvitløk', 1, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Pasta', 350, 'g', 'torrvarer', false, null, '[{"name":"Ris","quantity":3,"unit":"dl"}]'::jsonb),
      (r, h, 7, 'Fersk basilikum', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb);
  end loop;
end $$;
