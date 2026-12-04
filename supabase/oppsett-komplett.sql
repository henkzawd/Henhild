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


-- ===== 20261217000002_recipe_time.sql =====
-- Kitchen time and difficulty for recipes, so the menu can favour quick or hands-off dishes.

alter table public.recipes
  -- Minutes someone is actually busy; the rest of total_minutes is waiting (oven, simmering, rising).
  add column active_minutes int check (active_minutes >= 0),
  add column difficulty text check (difficulty in ('enkel', 'middels', 'krevende'));

-- The 12 base recipes from the first setup.
update public.recipes set active_minutes = 20, difficulty = 'enkel' where title = 'Mild kyllinggryte med kokosmelk' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 10, difficulty = 'enkel' where title = 'Laks i ovn med poteter og brokkoli' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 20, difficulty = 'enkel' where title = 'Spaghetti bolognese med ekstra grønnsaker' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 20, difficulty = 'enkel' where title = 'Taco-fredag' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 20, difficulty = 'enkel' where title = 'Fiskekaker med råkost og poteter' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 10, difficulty = 'enkel' where title = 'Ovnsbakte kyllinglår med rotgrønnsaker' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 10, difficulty = 'enkel' where title = 'Tomatsuppe med røde linser' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 20, difficulty = 'enkel' where title = 'Pasta med laks og spinat' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 10, difficulty = 'enkel' where title = 'Torsk i form med tomat og squash' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 20, difficulty = 'enkel' where title = 'Kyllingwok med nudler' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 10, difficulty = 'enkel' where title = 'Grønnsaksomelett i ovn' and source_name = '3. skift' and active_minutes is null;
update public.recipes set active_minutes = 25, difficulty = 'middels' where title = 'Kjøttboller i tomatsaus' and source_name = '3. skift' and active_minutes is null;


-- ===== 20261217000003_more_recipes.sql =====
-- Generated by scripts/generate-recipe-seed.mjs from supabase/seed/more-recipes.json.
-- Adds recipes a household does not have yet (safe to run again).
do $$
declare
  h uuid;
  r uuid;
begin
  for h in select id from public.households loop

    if not exists (select 1 from public.recipes where household_id = h and title = 'Marcella Hazans tomatsaus med smør og løk') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Marcella Hazans tomatsaus med smør og løk', 'Kjent fra NYT Cooking: bare tre ingredienser som småkoker seg selv. Mild og rund, barn elsker den.', 50, 10, 'enkel', array['pasta', 'vegetar', 'klassiker', 'barnevennlig']::text[], array['Ha tomatene, smøret og løken (skrelt og delt i to) i en kjele.', 'Kok opp, skru ned og la det småkoke uten lokk i ca. 45 minutter. Mos tomatene med en sleiv innimellom.', 'Kok pastaen mens sausen putrer.', 'Ta ut løken (den kan spises ved siden av), smak til med salt og vend inn pastaen.', 'Server med revet parmesan.']::text[], 'Inspirert av Marcella Hazan (NYT Cooking)')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Hermetiske hele tomater', 2, 'boks', 'torrvarer', false, null, '[{"name":"Hakkede tomater","quantity":2,"unit":"boks"}]'::jsonb),
      (r, h, 1, 'Smør', 75, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 2, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Spaghetti', 400, 'g', 'torrvarer', false, null, '[{"name":"Fullkornspasta","quantity":400,"unit":"g"}]'::jsonb),
      (r, h, 4, 'Parmesan', 50, 'g', 'meieri', true, null, '[]'::jsonb),
      (r, h, 5, 'Salt', null, null, 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Kikertgryte med kokos og gurkemeie') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kikertgryte med kokos og gurkemeie', 'Den kjente «The Stew» fra NYT Cooking: kremet, krydret og vegetar. Godt med brød til.', 50, 20, 'enkel', array['vegetar', 'gryte', 'klassiker']::text[], array['Hakk løk, hvitløk og ingefær. Stek i rikelig olivenolje til det er mykt.', 'Tilsett gurkemeie (og chili) og halvparten av kikertene. Stek til kikertene blir litt sprø, og mos noen av dem med sleiven.', 'Hell i kokosmelk, buljong og resten av kikertene. La småkoke i 30 minutter til gryta tykner.', 'Rør inn spinaten rett før servering og smak til med salt.', 'Server med yoghurt, mynte og godt brød.']::text[], 'Inspirert av Alison Roman (NYT Cooking)')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kikerter', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Kokosmelk', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Hvitløk', 4, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Ingefær', 1, 'stk', 'frukt-gront', false, 'En bit på ca. 3 cm', '[]'::jsonb),
      (r, h, 5, 'Gurkemeie', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Grønnsaksbuljong', 5, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Spinat', 150, 'g', 'frukt-gront', false, null, '[{"name":"Grønnkål","quantity":150,"unit":"g"}]'::jsonb),
      (r, h, 8, 'Chiliflak', 0.5, 'ts', 'torrvarer', true, 'Ikke til de minste', '[]'::jsonb),
      (r, h, 9, 'Gresk yoghurt', 2, 'dl', 'meieri', true, null, '[]'::jsonb),
      (r, h, 10, 'Fersk mynte', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 11, 'Grovt brød', 1, 'stk', 'brod', false, null, '[]'::jsonb),
      (r, h, 12, 'Olivenolje', null, null, 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Ovnsbakt gnocchi med pølser og paprika') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Ovnsbakt gnocchi med pølser og paprika', 'Alt på én langpanne. Gnocchien blir sprø uten å kokes først, slik NYT Cooking gjorde populært.', 30, 10, 'enkel', array['langpanne', 'rask', 'barnevennlig']::text[], array['Sett ovnen på 225 grader.', 'Del pølser, paprika og rødløk i biter. Ha alt på en langpanne med gnocchi og tomater.', 'Vend med olivenolje, salt og pepper og spre det godt utover (ikke for tett, da blir det ikke sprøtt).', 'Bak i 20–25 minutter. Rør én gang underveis. Strø over mozzarella de siste 5 minuttene om du vil.', 'Topp med basilikum.']::text[], 'Inspirert av NYT Cooking (langpanne-gnocchi)')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Gnocchi', 800, 'g', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Grillpølser', 400, 'g', 'kjott-fisk', false, null, '[{"name":"Kyllingpølser","quantity":400,"unit":"g"},{"name":"Vegetarpølser","quantity":400,"unit":"g"}]'::jsonb),
      (r, h, 2, 'Paprika', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Rødløk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Cherrytomater', 250, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Olivenolje', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Revet mozzarella', 100, 'g', 'meieri', true, null, '[]'::jsonb),
      (r, h, 7, 'Fersk basilikum', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Smashburgere') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Smashburgere', 'Tynne, sprø burgere stekt hardt i panne. Raskere og bedre enn de fleste burgere.', 20, 20, 'enkel', array['kjøttdeig', 'fredag', 'rask', 'barnevennlig']::text[], array['Del kjøttdeigen i 8–10 kuler. Ikke elt den.', 'Varm en stekepanne (støpejern er best) til den ryker lett.', 'Legg i noen kuler, press dem helt flate med en stekespade og strø over salt. Stek ca. 2 minutter til kanten er sprø og brun.', 'Snu, legg på ost, stek 1 minutt til. Legg to og to oppå hverandre.', 'Rist brødet raskt i panna og bygg burgerne med salat, tomat, løk og dressing.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kjøttdeig av storfe', 500, 'g', 'kjott-fisk', false, 'Gjerne 14 % fett', '[]'::jsonb),
      (r, h, 1, 'Hamburgerbrød', 5, 'stk', 'brod', false, null, '[]'::jsonb),
      (r, h, 2, 'Cheddar i skiver', 1, 'pk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Isbergsalat', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Tomat', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Sylteagurk', 1, 'glass', 'torrvarer', true, null, '[]'::jsonb),
      (r, h, 7, 'Hamburgerdressing', 1, 'stk', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Pommes frites', 600, 'g', 'frys', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Kylling i kremet saus med soltørkede tomater') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kylling i kremet saus med soltørkede tomater', 'Den virale «Marry me chicken»: kyllingfilet i en fyldig parmesan- og tomatsaus. Server med pasta eller ris.', 30, 25, 'enkel', array['kylling', 'kremet', 'hverdag']::text[], array['Del kyllingfiletene i to på langs så de blir tynne. Krydre med salt og pepper.', 'Stek kyllingen gyllen i litt olje fra tomatglasset, ca. 3 minutter per side. Ta den ut.', 'Fres hakket hvitløk og hakkede soltørkede tomater i samme panne. Hell i fløte og buljong og rør inn revet parmesan.', 'Legg kyllingen tilbake og la det småkoke i 5–8 minutter til kyllingen er gjennomstekt. Vend inn spinat til slutt.', 'Server med pasta eller ris.']::text[], 'Inspirert av «Marry me chicken»')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kyllingfilet', 600, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Soltørkede tomater', 1, 'glass', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Matfløte', 3, 'dl', 'meieri', false, null, '[{"name":"Kokosmelk","quantity":1,"unit":"boks"}]'::jsonb),
      (r, h, 3, 'Kyllingbuljong', 1, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Parmesan', 50, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 5, 'Hvitløk', 3, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Spinat', 100, 'g', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 7, 'Tagliatelle', 400, 'g', 'torrvarer', false, null, '[{"name":"Ris","quantity":3,"unit":"dl"}]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Mild butter chicken') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Mild butter chicken', 'Indisk kyllinggryte i tomat- og smørsaus. Lag den mild og ha chili ved siden av for de voksne.', 45, 25, 'middels', array['kylling', 'gryte', 'indisk']::text[], array['Skjær kyllingen i biter og bland med yoghurt, 1 ts garam masala og litt salt. La stå mens du gjør resten (eller i kjøleskapet fra morgenen).', 'Sett på risen.', 'Smelt smøret og fres hakket løk, hvitløk og ingefær mykt. Tilsett resten av garam masalaen og tomatpuré, og stek ett minutt.', 'Ha i hakkede tomater og kyllingen med marinaden. Småkok i 15 minutter.', 'Rør inn fløten og smak til med salt. Server med ris, naan og koriander.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kyllinglårfilet', 600, 'g', 'kjott-fisk', false, null, '[{"name":"Kyllingfilet","quantity":600,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Yoghurt naturell', 1, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 2, 'Garam masala', 2, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Tomatpuré', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Hakkede tomater', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 5, 'Smør', 50, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 6, 'Matfløte', 2, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 7, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 8, 'Hvitløk', 3, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 9, 'Ingefær', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 10, 'Basmatiris', 3, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 11, 'Naanbrød', 1, 'pk', 'brod', true, null, '[]'::jsonb),
      (r, h, 12, 'Fersk koriander', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Pad thai med kylling') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Pad thai med kylling', 'Nudler med egg, kylling og peanøtter. Mye kutting, men raskt når alt er klart.', 30, 30, 'middels', array['kylling', 'wok', 'nudler']::text[], array['Legg nudlene i varmt vann i 10 minutter, og hell av.', 'Rør sammen fiskesaus, soyasaus, sukker og saften av én lime.', 'Stek kyllingstrimler i en het wok, og skyv dem til siden. Knekk eggene i woken og rør dem til eggerøre.', 'Ha i nudler og saus og vend til nudlene er glansfulle. Ha i bønnespirer og vårløk det siste minuttet.', 'Server med hakkede peanøtter og limebåter.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Risnudler', 250, 'g', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Kyllingfilet', 400, 'g', 'kjott-fisk', false, null, '[{"name":"Reker","quantity":300,"unit":"g"},{"name":"Tofu","quantity":400,"unit":"g"}]'::jsonb),
      (r, h, 2, 'Egg', 3, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Bønnespirer', 200, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Vårløk', 1, 'bunt', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Fiskesaus', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Soyasaus', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Brunt sukker', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Lime', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 9, 'Peanøtter', 60, 'g', 'torrvarer', true, 'Ikke til de minste', '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Fårikål') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Fårikål', 'Nasjonalretten: få ingredienser, lite arbeid, men lang tid i gryta. Perfekt søndagsmiddag.', 150, 20, 'enkel', array['lam', 'tradisjon', 'søndag', 'gryte']::text[], array['Del kålen i store båter.', 'Legg kjøtt og kål lagvis i en stor gryte, med kjøttet nederst. Strø salt og pepper mellom lagene.', 'Hell på ca. 4 dl vann, kok opp, og la det trekke under lokk på svak varme i 2–2,5 timer til kjøttet slipper beinet.', 'Kok potetene den siste halvtimen.', 'Server med poteter, og tyttebær om dere liker det.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Fårikålkjøtt', 1.5, 'kg', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Hodekål', 1.5, 'kg', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Hel sort pepper', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Mandelpoteter', 1, 'kg', 'frukt-gront', false, null, '[{"name":"Poteter","quantity":1,"unit":"kg"}]'::jsonb),
      (r, h, 4, 'Hvetemel', 2, 'ss', 'torrvarer', true, 'Til å jevne kraften litt', '[]'::jsonb),
      (r, h, 5, 'Tyttebærsyltetøy', 1, 'glass', 'torrvarer', true, null, '[]'::jsonb),
      (r, h, 6, 'Salt', null, null, 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Lapskaus') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Lapskaus', 'Tykk og god gryte med kjøtt, poteter og rotgrønnsaker. Enda bedre dagen etter.', 90, 25, 'enkel', array['tradisjon', 'gryte', 'restemat', 'barnevennlig']::text[], array['Skjær kjøttet i terninger og brun det i en stor gryte.', 'Ha i hakket løk, buljong, laurbær og vann så det så vidt dekker. Småkok under lokk i 40 minutter.', 'Skrell og del poteter, gulrot og kålrot i terninger. Ha dem i gryta og kok i 25 minutter til.', 'Rør godt rundt så noen av potetene moses og gryta tykner. Ha i purre de siste 5 minuttene.', 'Smak til med salt og pepper. Server med flatbrød.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Grytekjøtt av storfe', 500, 'g', 'kjott-fisk', false, null, '[{"name":"Svinenakke","quantity":500,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Poteter', 1, 'kg', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Gulrot', 3, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Kålrot', 0.5, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Purre', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Kjøttbuljong', 1, 'terning', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Laurbærblad', 2, 'stk', 'torrvarer', true, null, '[]'::jsonb),
      (r, h, 8, 'Flatbrød', 1, 'pk', 'brod', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Kjøttkaker i brun saus med ertestuing') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kjøttkaker i brun saus med ertestuing', 'Ekte husmannskost. Litt arbeid, men det blir nok til en middag med rester.', 60, 45, 'middels', array['kjøttdeig', 'tradisjon', 'barnevennlig']::text[], array['Bland kjøttdeig, salt, pepper, muskat og potetmel. Spe med melk litt etter litt. Rør inn finhakket løk.', 'Form til kaker med en våt skje og stek dem brune i smør. Sett på potetene.', 'Brun smør og mel i en kjele til det er nøttebrunt. Spe med buljong og visp til en jevn saus.', 'Legg kjøttkakene i sausen og la dem trekke i 15 minutter.', 'Kok ertene, mos dem grovt med litt smør og salt (eller lag stuing med melk og mel). Server med poteter og tyttebær.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kjøttdeig av storfe', 600, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Potetmel', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Melk', 1, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Muskat', 0.5, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 5, 'Smør', 40, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 6, 'Hvetemel', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Kjøttbuljong', 5, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Frosne erter', 400, 'g', 'frys', false, null, '[]'::jsonb),
      (r, h, 9, 'Poteter', 1, 'kg', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 10, 'Tyttebærsyltetøy', 1, 'glass', 'torrvarer', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Fiskegrateng') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Fiskegrateng', 'Myk og mild grateng med makaroni. Barnefavoritt, og fin å lage dobbelt av og fryse.', 60, 25, 'middels', array['fisk', 'ovn', 'barnevennlig', 'tradisjon']::text[], array['Sett ovnen på 200 grader. Kok makaronien, og dryss salt på fisken.', 'Smelt smøret, rør inn melet og spe med melk til en tykk saus. La den koke et par minutter og avkjøles litt. Rør inn eggeplommene, muskat, salt og pepper.', 'Skjær fisken i biter og vend den inn sammen med makaronien. Pisk eggehvitene stive og vend dem forsiktig inn.', 'Ha det i en smurt form, strø over ost og kavring, og stek i ca. 35 minutter til gratengen er hevet og gyllen.', 'Server med revet gulrot.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Sei eller torsk', 500, 'g', 'kjott-fisk', false, null, '[{"name":"Frossen fisk","quantity":500,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Makaroni', 200, 'g', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Smør', 50, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Hvetemel', 0.75, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Melk', 6, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 5, 'Egg', 3, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 6, 'Revet ost', 100, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 7, 'Kavring', 2, 'ss', 'brod', false, 'Eller griljermel', '[]'::jsonb),
      (r, h, 8, 'Gulrot', 4, 'stk', 'frukt-gront', false, 'Til råkost', '[]'::jsonb),
      (r, h, 9, 'Muskat', 0.5, 'ts', 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Pannekaker') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Pannekaker', 'Tynne pannekaker til middag, med bacon og blåbærsyltetøy. Røren kan godt lages om morgenen.', 40, 30, 'enkel', array['egg', 'barnevennlig', 'billig', 'tradisjon']::text[], array['Visp mel og halvparten av melka klumpfritt. Spe med resten av melka, egg og en klype salt.', 'La røren svelle i minst 15 minutter.', 'Stek bacon sprøtt i ovnen på 200 grader mens røren står.', 'Stek tynne pannekaker i smør i en varm panne.', 'Server med bacon og syltetøy.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Hvetemel', 3, 'dl', 'torrvarer', false, null, '[{"name":"Sammalt hvete","quantity":3,"unit":"dl"}]'::jsonb),
      (r, h, 1, 'Melk', 6, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 2, 'Egg', 4, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Smør', 50, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 4, 'Bacon', 2, 'pk', 'kjott-fisk', true, null, '[]'::jsonb),
      (r, h, 5, 'Blåbærsyltetøy', 1, 'glass', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Salt', null, null, 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Bergensk fiskesuppe') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Bergensk fiskesuppe', 'Kremet suppe med fisk og grønnsaker i julienne. Litt surt og søtt, slik den skal være.', 40, 30, 'middels', array['fisk', 'suppe', 'tradisjon']::text[], array['Skjær gulrot, purre og selleri i tynne strimler.', 'Smelt smøret, rør inn melet og spe med fiskekraften litt om gangen. Ha i fløten og kok opp.', 'Ha i grønnsakene og kok i 5 minutter.', 'Legg i fisken i biter (og fiskeboller) og la det trekke i 5 minutter uten å koke.', 'Smak til med eddik, sukker, salt og pepper. Strø over gressløk.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Fiskekraft', 1, 'l', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Torsk', 300, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 2, 'Laks', 200, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 3, 'Gulrot', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Purre', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Sellerirot', 0.25, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Matfløte', 3, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 7, 'Smør', 30, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 8, 'Hvetemel', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 9, 'Eddik', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 10, 'Sukker', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 11, 'Fiskeboller', 1, 'boks', 'torrvarer', true, null, '[]'::jsonb),
      (r, h, 12, 'Gressløk', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Chili sin carne') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Chili sin carne', 'Bønnegryte med mye smak og lite arbeid. Kan lages mild for barna og fryses i porsjoner.', 45, 15, 'enkel', array['vegetar', 'gryte', 'billig']::text[], array['Fres hakket løk, paprika og hvitløk mykt i olje. Tilsett krydderne og stek ett minutt.', 'Ha i tomater, skylte bønner, linser og 2 dl vann. Småkok i 30 minutter. Rør innimellom.', 'Sett på risen.', 'Rør inn maisen og smak til med salt. Sett fram chili til de voksne.', 'Server med ris og rømme.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kidneybønner', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Svarte bønner', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Hakkede tomater', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Røde linser', 1, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Paprika', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Hvitløk', 2, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Spisskummen', 2, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Paprikapulver', 2, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 9, 'Mais', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 10, 'Rømme', 1, 'beger', 'meieri', false, null, '[]'::jsonb),
      (r, h, 11, 'Ris', 3, 'dl', 'torrvarer', false, null, '[{"name":"Tortillachips","quantity":1,"unit":"pose"}]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Lasagne') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Lasagne', 'Klassisk lasagne med kjøttsaus og hvit saus. Lag den i helgen; rester er gull.', 90, 40, 'middels', array['kjøttdeig', 'ovn', 'barnevennlig', 'helg']::text[], array['Brun kjøttdeigen. Ha i hakket løk, revet gulrot og hvitløk og stek videre. Tilsett tomatpuré, tomater, salt og pepper og småkok i 20 minutter.', 'Lag hvit saus: smelt smør, rør inn mel og spe med melk. Kok i noen minutter og smak til med salt og muskat.', 'Sett ovnen på 200 grader. Legg lagvis i en form: kjøttsaus, plater, hvit saus. Avslutt med hvit saus og ost.', 'Stek i 40 minutter til platene er møre og osten gyllen. La den hvile 10 minutter.', 'Server med salat.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kjøttdeig', 500, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Lasagneplater', 1, 'pk', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Hakkede tomater', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Tomatpuré', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Gulrot', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Hvitløk', 2, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Smør', 40, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 8, 'Hvetemel', 0.5, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 9, 'Melk', 6, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 10, 'Revet ost', 150, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 11, 'Salat', 1, 'pose', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Hjemmelaget pizza i langpanne') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Hjemmelaget pizza i langpanne', 'Luftig bunn som hever mens dere gjør andre ting. Barna kan legge på fyllet selv.', 100, 30, 'middels', array['fredag', 'ovn', 'barnevennlig']::text[], array['Bland mel, gjær og 1 ts salt. Tilsett 3,5 dl lunkent vann og olje, og elt til en myk deig.', 'La deigen heve under klede i ca. 1 time.', 'Sett ovnen på 250 grader. Trykk deigen ut på en smurt langpanne.', 'Smør på saus og legg på fyll og ost. Strø over oregano.', 'Stek nederst i ovnen i 12–15 minutter til bunnen er sprø.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Hvetemel', 6, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Tørrgjær', 1, 'pose', 'torrvarer', false, null, '[{"name":"Fersk gjær","quantity":0.5,"unit":"pk"}]'::jsonb),
      (r, h, 2, 'Olivenolje', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Pizzasaus', 1, 'boks', 'torrvarer', false, null, '[{"name":"Hakkede tomater","quantity":1,"unit":"boks"}]'::jsonb),
      (r, h, 4, 'Revet mozzarella', 250, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 5, 'Skinke', 1, 'pk', 'kjott-fisk', false, null, '[{"name":"Pepperoni","quantity":1,"unit":"pk"}]'::jsonb),
      (r, h, 6, 'Sjampinjong', 1, 'boks', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 7, 'Paprika', 1, 'stk', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 8, 'Oregano', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Shakshuka') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Shakshuka', 'Egg som pocheres i krydret tomatsaus. Rask, billig og vegetar. Godt brød er et must.', 30, 15, 'enkel', array['vegetar', 'egg', 'rask', 'billig']::text[], array['Fres hakket løk, paprika og hvitløk mykt i en stor panne.', 'Tilsett krydder og tomater, og småkok i 10 minutter til sausen tykner. Smak til med salt.', 'Lag små groper i sausen og knekk et egg i hver.', 'Legg på lokk og la det trekke i 6–8 minutter til hvitene har stivnet.', 'Smuldre over feta og server rett fra panna med brød.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Egg', 6, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 1, 'Hakkede tomater', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Paprika', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Hvitløk', 2, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Spisskummen', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Paprikapulver', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Fetaost', 100, 'g', 'meieri', true, null, '[]'::jsonb),
      (r, h, 8, 'Grovt brød', 1, 'stk', 'brod', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Teriyakilaks med ris og brokkoli') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Teriyakilaks med ris og brokkoli', 'Blank, søt og salt laks som barn liker. Sausen lager du på to minutter.', 25, 15, 'enkel', array['fisk', 'rask', 'barnevennlig']::text[], array['Sett på risen.', 'Rør sammen soyasaus, honning, revet ingefær og hvitløk.', 'Stek laksebitene i en panne, 3 minutter per side. Hell over sausen og la den koke inn til den blir blank.', 'Kok eller damp brokkolien i 4 minutter.', 'Server med ris og strø over sesamfrø.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Laksefilet', 500, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Soyasaus', 4, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Honning', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Ingefær', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Hvitløk', 1, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Ris', 3, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Brokkoli', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Sesamfrø', 1, 'ss', 'torrvarer', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Kjernemelksmarinert helstekt kylling') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kjernemelksmarinert helstekt kylling', 'Kjent fra Samin Nosrat (NYT Cooking): kyllingen ligger i kjernemelk over natten og blir saftig med sprø skinn. Lite arbeid, men planlegg dagen før.', 80, 15, 'middels', array['kylling', 'ovn', 'helg', 'klassiker', 'planlegg dagen før']::text[], array['Kvelden før: gni kyllingen med salt, legg den i en pose og hell over kulturmelken. Lukk posen og legg den i kjøleskapet.', 'Ta ut kyllingen en halvtime før steking, tørk av det meste av melken og bind beina sammen.', 'Sett ovnen på 210 grader. Legg kyllingen i en form med poteter og gulrot i biter rundt.', 'Stek i ca. 60 minutter. Snu formen etter 20 minutter. Kyllingen er ferdig når kjøttsaften er klar og skinnet er mørkt gyllent.', 'La den hvile 10 minutter før du deler den. Server med grønnsakene, sitronbåter og salat.']::text[], 'Inspirert av Samin Nosrat (NYT Cooking)')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Hel kylling', 1.4, 'kg', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Kulturmelk', 5, 'dl', 'meieri', false, 'Kjernemelk er vanskelig å få tak i; kulturmelk gjør samme nytten', '[]'::jsonb),
      (r, h, 2, 'Salt', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Poteter', 1, 'kg', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Gulrot', 4, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Sitron', 1, 'stk', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 6, 'Salat', 1, 'pose', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Svinefilet med sopp og fløtesaus') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Svinefilet med sopp og fløtesaus', 'Rask hverdagsmiddag med mør svinefilet. Godt med poteter eller pasta.', 30, 25, 'enkel', array['svin', 'kremet', 'hverdag']::text[], array['Sett på potetene. Skjær filet i medaljonger og krydre med salt og pepper.', 'Stek medaljongene raskt på høy varme, 2 minutter per side. Ta dem ut.', 'Stek sopp og hakket løk gyllent i samme panne.', 'Hell i fløte, buljong og sennep og kok sausen litt inn. Legg kjøttet tilbake og la det trekke i 3–4 minutter.', 'Server med poteter og erter.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Svinefilet', 600, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Sjampinjong', 250, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Matfløte', 3, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 4, 'Kyllingbuljong', 1, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 5, 'Sennep', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Mandelpoteter', 800, 'g', 'frukt-gront', false, null, '[{"name":"Tagliatelle","quantity":400,"unit":"g"}]'::jsonb),
      (r, h, 7, 'Frosne erter', 200, 'g', 'frys', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Ovnsbakt søtpotet med kikerter og feta') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Ovnsbakt søtpotet med kikerter og feta', 'Vegetar langpanne med søtpotet, sprø kikerter og yoghurtdressing. Nesten bare ventetid.', 40, 10, 'enkel', array['vegetar', 'langpanne', 'sunn']::text[], array['Sett ovnen på 220 grader.', 'Skjær søtpotet i terninger og rødløk i båter. Vend med skylte kikerter, olje, spisskummen og salt på en langpanne.', 'Stek i 30 minutter til søtpoteten er myk og kikertene sprø.', 'Rør yoghurt med sitronsaft og litt salt.', 'Server på spinat med smuldret feta og dressing.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Søtpotet', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 1, 'Kikerter', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Rødløk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Spisskummen', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Fetaost', 150, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 5, 'Gresk yoghurt', 2, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 6, 'Sitron', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Spinat', 65, 'g', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 8, 'Olivenolje', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Thai rød karri med reker') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Thai rød karri med reker', 'Rask karri med kokosmelk og grønnsaker. Bruk lite karripasta til barna og ha chili ved siden av.', 25, 20, 'enkel', array['skalldyr', 'rask', 'gryte']::text[], array['Sett på risen.', 'Fres karripastaen i litt olje i ett minutt. Hell i kokosmelken og kok opp.', 'Ha i paprikastrimler og sukkererter og kok i 3 minutter.', 'Ha i rekene og la dem trekke til de er varme (kokes de, blir de seige). Smak til med fiskesaus og lime.', 'Server med ris og basilikum.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Reker uten skall', 400, 'g', 'frys', false, null, '[{"name":"Kyllingfilet","quantity":500,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Rød karripasta', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Kokosmelk', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Paprika', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Sukkererter', 150, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Fiskesaus', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Lime', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Jasminris', 3, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Thaibasilikum', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Kremet kyllingsuppe med grønnsaker') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kremet kyllingsuppe med grønnsaker', 'Myk og varmende suppe på en kveld der noen er småforkjølet. Rester blir lunsj.', 45, 15, 'enkel', array['kylling', 'suppe', 'barnevennlig']::text[], array['Kok opp buljongen og legg i hele kyllingfileter. La dem trekke i 15 minutter.', 'Ta ut kyllingen. Ha grønnsaker og poteter i terninger i kraften og kok i 15 minutter.', 'Riv kyllingen i biter med to gafler.', 'Ha kyllingen og fløten tilbake i suppa og varm opp. Smak til med salt og pepper.', 'Server med godt brød.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kyllinglårfilet', 500, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Kyllingbuljong', 1.2, 'l', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Gulrot', 3, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Purre', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Stangselleri', 2, 'stk', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 5, 'Poteter', 400, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Matfløte', 2, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 7, 'Grovt brød', 1, 'stk', 'brod', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Bakt torsk med persillesmør og potetmos') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Bakt torsk med persillesmør og potetmos', 'Enkel og elegant: torsken bakes i ovnen mens moset lages.', 35, 25, 'middels', array['fisk', 'ovn', 'sunn']::text[], array['Kok potetene og gulrøttene. Sett ovnen på 200 grader.', 'Legg torsken i en smurt form, dryss over salt og bak i 12–15 minutter til den så vidt flaker seg.', 'Rør sammen halvparten av smøret med hakket persille, revet sitronskall og litt salt.', 'Mos potetene med varm melk, resten av smøret og salt.', 'Server fisken med en klatt persillesmør på toppen, mos og gulrøtter.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Torskefilet', 600, 'g', 'kjott-fisk', false, null, '[{"name":"Skrei","quantity":600,"unit":"g","note":"I sesong januar–april"}]'::jsonb),
      (r, h, 1, 'Poteter', 1, 'kg', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Melk', 2, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Smør', 100, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 4, 'Fersk persille', 1, 'potte', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Sitron', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Gulrot', 4, 'stk', 'frukt-gront', false, null, '[]'::jsonb);
    end if;
  end loop;
end $$;


-- ===== 20261217000004_api_tokens.sql =====
-- Personal keys for the Claude connector (MCP). Only a hash of each key is stored.

create table public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  name text not null,
  token_hash text not null unique,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.api_tokens enable row level security;
create policy "own keys" on public.api_tokens for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and household_id = public.my_household_id());

revoke all on public.api_tokens from anon;
grant select, insert, update, delete on public.api_tokens to authenticated;
grant all on public.api_tokens to service_role;

-- Let the server-side connector log as "claude" and write on behalf of the household.
grant all on all tables in schema public to service_role;


-- ===== 20261217000005_ai.sql =====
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


-- ===== 20261217000006_calendar.sql =====
-- Calendars (secret ICS addresses from Google/Apple/Outlook) and a shared "call the app" helper for
-- scheduled jobs (morning push, price checks).

create table public.calendar_feeds (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  name text not null check (length(trim(name)) > 0),
  -- The secret address works like a password, so only its owner can read it (the server reads it to fetch events).
  url text not null,
  last_error text,
  created_at timestamptz not null default now()
);

alter table public.calendar_feeds enable row level security;
create policy "own calendars" on public.calendar_feeds for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and household_id = public.my_household_id());

revoke all on public.calendar_feeds from anon;
grant select, insert, update, delete on public.calendar_feeds to authenticated;
grant all on public.calendar_feeds to service_role;

-- Asks the app to run a scheduled job. The app itself decides whether it is the right time.
create or replace function public.ping_app(path text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  url text;
  secret text;
begin
  select value into url from public.app_config where key = 'app_url';
  select value into secret from public.app_config where key = 'cron_secret';
  perform net.http_post(
    url := url || path,
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret, 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
end;
$$;
revoke all on function public.ping_app(text) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'morning-brief';
    -- 05:00 and 06:00 UTC; the app only sends at 07 Oslo time (winter and summer time).
    perform cron.schedule('morning-brief', '0 5,6 * * *', $job$select public.ping_app('/api/cron/morgen')$job$);
  end if;
end;
$$;


-- ===== 20261217000007_subscriptions.sql =====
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


-- ===== 20261217000008_wishlist.sql =====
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
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'price-check';
    perform cron.schedule('price-check', '15 5 * * *', $job$select public.ping_app('/api/cron/priser')$job$);
  end if;
end;
$$;


-- ===== 20261218000001_subscriptions_wishes_more.sql =====
-- Subscriptions: binding period, owner, 14-day reminders and a yearly review.
-- Wishes: priority and Prisjakt price history, so a "good price" is measured against the usual price.

alter table public.subscriptions
  add column if not exists binding_until date,
  add column if not exists owner_id uuid references public.profiles on delete set null,
  add column if not exists binding_task_id uuid references public.tasks on delete set null;

alter table public.household_settings
  add column if not exists review_task_id uuid references public.tasks on delete set null;

alter table public.wishes
  add column if not exists priority int not null default 2 check (priority between 1 and 3),
  -- From Prisjakt's price history (checked weekly): typical price and lowest price over the last 3 months.
  add column if not exists usual_price numeric(10, 2),
  add column if not exists lowest_90d numeric(10, 2),
  add column if not exists history_source text,
  add column if not exists history_checked_at timestamptz,
  add column if not exists deal_note text,
  add column if not exists alerted_at timestamptz;


-- ===== 20261218000002_receipts.sql =====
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


-- ===== 20261218000003_ics_feeds.sql =====
-- Private calendar addresses the family can subscribe to in Google/Apple Calendar: dinners and tasks.
-- Only a hash of each address is stored; the app shows the address once.

create table public.ics_feeds (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  kind text not null check (kind in ('middag', 'oppgaver')),
  token_hash text not null unique,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.ics_feeds enable row level security;
create policy "own feeds" on public.ics_feeds for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and household_id = public.my_household_id());

revoke all on public.ics_feeds from anon;
grant select, insert, update, delete on public.ics_feeds to authenticated;
grant all on public.ics_feeds to service_role;


-- ===== 20261218000004_calendar_host.sql =====
-- Calendar addresses are now stored encrypted by the app, so the host name is kept on its own for display.
alter table public.calendar_feeds add column if not exists host text;
update public.calendar_feeds set host = substring(url from '^https?://([^/:?#]+)') where host is null and url like 'http%';


-- ===== 20261218000005_quick_orders_budget.sql =====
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


-- ===== 20261218000006_hidden_events.sql =====
-- The app only reads the family's calendars, so "fjern julebord fredag" hides the event in the app
-- (I dag, menu planning, Claude) instead of deleting it in Google/Apple.
create table if not exists public.calendar_hidden_events (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  date date not null,
  title text not null,
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists calendar_hidden_events_unique on public.calendar_hidden_events (household_id, date, lower(title));

alter table public.calendar_hidden_events enable row level security;
drop policy if exists "household" on public.calendar_hidden_events;
create policy "household" on public.calendar_hidden_events for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
revoke all on public.calendar_hidden_events from anon;
grant select, insert, update, delete on public.calendar_hidden_events to authenticated;
grant all on public.calendar_hidden_events to service_role;


-- ===== 20261218000007_undo_local_events.sql =====
-- "Angre" after the quick-add box: how things looked just before, kept for a little while.
create table if not exists public.quick_undo (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  user_id uuid references public.profiles on delete cascade,
  snapshot jsonb not null,
  summary text,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists quick_undo_household on public.quick_undo (household_id, created_at desc);
alter table public.quick_undo enable row level security;
-- Only the server reads and writes these.
revoke all on public.quick_undo from anon, authenticated;
grant all on public.quick_undo to service_role;

-- Plans told to the app ("jeg er på julebord fredag"). The family's own calendars are only read, so these live here.
create table if not exists public.calendar_local_events (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  date date not null,
  end_date date,
  time text check (time is null or time ~ '^\d{2}:\d{2}$'),
  title text not null check (length(trim(title)) > 0),
  person_id uuid references public.profiles on delete set null,
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists calendar_local_events_date on public.calendar_local_events (household_id, date);
alter table public.calendar_local_events enable row level security;
drop policy if exists "household" on public.calendar_local_events;
create policy "household" on public.calendar_local_events for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
revoke all on public.calendar_local_events from anon;
grant select, insert, update, delete on public.calendar_local_events to authenticated;
grant all on public.calendar_local_events to service_role;


-- ===== 20261218000008_weekly_summary.sql =====
-- Sunday evening: a summary of the coming week (dinners, tasks, evening plans, money so far this month).
alter table public.profiles add column if not exists weekly_summary_enabled boolean not null default true;
grant update (weekly_summary_enabled) on public.profiles to authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'weekly-summary';
    -- Sundays 17:00 and 18:00 UTC; the app only sends at 19 Oslo time (winter and summer time).
    perform cron.schedule('weekly-summary', '0 17,18 * * 0', $job$select public.ping_app('/api/cron/uke')$job$);
  end if;
end;
$$;


-- ===== 20261218000009_running_low_needed_by.sql =====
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
-- Run once, after the migrations and setup-household.sql.
do $$
declare
  h uuid;
  r uuid;
begin
  for h in select id from public.households loop

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Mild kyllinggryte med kokosmelk', 'Rask og mild gryte som barn også liker. Mye grønnsaker.', 30, 20, 'enkel', array['kylling', 'gryte', 'hverdag']::text[], array['Sett på risen etter anvisningen på pakken.', 'Skjær kyllingen i biter. Hakk løk og hvitløk, del paprika og brokkoli i biter.', 'Brun kyllingen i litt olje i en stor panne. Ta den ut.', 'Fres løk, hvitløk og karri i et par minutter. Tilsett kokosmelk, paprika og brokkoli.', 'Legg kyllingen tilbake og la det småkoke i 8–10 minutter. Smak til med salt.', 'Server med ris, og koriander og nøtter til de voksne.']::text[], '3. skift')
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

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Laks i ovn med poteter og brokkoli', 'Enkel ovnsrett med lite oppvask. God kilde til omega-3.', 35, 10, 'enkel', array['fisk', 'ovn', 'hverdag']::text[], array['Sett ovnen på 200 °C.', 'Del potetene i to, vend dem i olje og salt, og stek dem på et brett i 15 minutter.', 'Legg laks og brokkolibuketter på brettet sammen med potetene. Drypp over litt olje.', 'Stek videre i 12–15 minutter til laksen er akkurat gjennomstekt.', 'Server med sitronbåter, dill og rømme.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Laksefilet', 450, 'g', 'kjott-fisk', false, null, '[{"name":"Ørretfilet","quantity":450,"unit":"g"},{"name":"Torskefilet","quantity":450,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Småpoteter', 700, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Brokkoli', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Olivenolje', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Sitron', 1, 'stk', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 5, 'Fersk dill', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 6, 'Rømme', 1, 'beger', 'meieri', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Spaghetti bolognese med ekstra grønnsaker', 'Klassiker med gulrot og squash gjemt i sausen.', 40, 20, 'enkel', array['kjøttdeig', 'pasta', 'barnevennlig']::text[], array['Hakk løk og hvitløk. Riv gulrot og squash grovt.', 'Brun kjøttdeigen i en kjele. Tilsett løk, hvitløk, gulrot og squash, og fres i noen minutter.', 'Tilsett tomatene og la sausen småkoke under lokk i minst 20 minutter. Smak til med salt og pepper.', 'Kok spaghetti etter anvisningen på pakken.', 'Server med revet parmesan.']::text[], '3. skift')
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

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Taco-fredag', 'Fredagstaco med mye grønt på bordet.', 30, 20, 'enkel', array['kjøttdeig', 'fredag', 'barnevennlig']::text[], array['Brun kjøttdeigen og rør inn tacokrydder og vann etter anvisningen på posen.', 'Kutt salat, tomat og agurk. Mos avokado med litt salt og sitron.', 'Varm lefsene og sett alt på bordet.']::text[], '3. skift')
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

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Fiskekaker med råkost og poteter', 'Rask hverdagsfisk. Råkosten gir farge og knas.', 25, 20, 'enkel', array['fisk', 'rask', 'barnevennlig']::text[], array['Kok potetene møre i lettsaltet vann, ca. 20 minutter.', 'Riv gulrot og eple, og vend med en skvett sitron.', 'Stek fiskekakene gyldne i litt smør eller olje.', 'Server med poteter, råkost og remulade.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Fiskekaker', 600, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Poteter', 700, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Gulrot', 3, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Eple', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Sitron', 0.5, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Remulade', 1, 'tube', 'meieri', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Ovnsbakte kyllinglår med rotgrønnsaker', 'Ett brett i ovnen. Rester blir god lunsj.', 50, 10, 'enkel', array['kylling', 'ovn']::text[], array['Sett ovnen på 220 °C.', 'Skjær poteter, gulrot, søtpotet og rødløk i biter. Vend med olje, salt og paprikapulver.', 'Legg grønnsakene på et brett og kyllinglårene oppå. Krydre med salt og pepper.', 'Stek i 35–40 minutter til kyllingen er gjennomstekt og skinnet sprøtt.']::text[], '3. skift')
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

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Tomatsuppe med røde linser', 'Billig, mettende og vegetarisk. Kan fryses.', 30, 10, 'enkel', array['vegetar', 'suppe', 'billig']::text[], array['Hakk løk, hvitløk og gulrot, og fres det mykt i litt olje.', 'Tilsett linser, tomater, buljong og 7 dl vann.', 'La suppen koke i ca. 15 minutter til linsene er møre. Kjør den jevn med stavmikser.', 'Smak til med salt og pepper. Server med brød og en klatt crème fraîche.']::text[], '3. skift')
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

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Pasta med laks og spinat', 'Kremet pasta som er klar på et kvarter.', 20, 20, 'enkel', array['fisk', 'pasta', 'rask']::text[], array['Kok pastaen etter anvisningen på pakken.', 'Skjær laksen i terninger. Fres hvitløk i litt olje og hell i fløten.', 'La fløten småkoke i et par minutter. Legg i laksen og la den trekke i 4–5 minutter.', 'Rør inn spinat og revet sitronskall, og vend sausen med pastaen.', 'Server med revet parmesan.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Laksefilet', 350, 'g', 'kjott-fisk', false, null, '[{"name":"Kyllingfilet","quantity":350,"unit":"g"},{"name":"Røkt laks","quantity":200,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Pasta', 350, 'g', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Babyspinat', 1, 'pose', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Matfløte', 3, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 4, 'Hvitløk', 1, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Sitron', 0.5, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Parmesan', 40, 'g', 'meieri', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Torsk i form med tomat og squash', 'Mild hvit fisk i saftig tomatsaus.', 35, 10, 'enkel', array['fisk', 'ovn', 'sunn']::text[], array['Sett ovnen på 200 °C og sett på risen.', 'Skjær squash og løk i tynne skiver, og legg dem i en ildfast form med tomatene. Smak til med salt.', 'Legg torsken oppå, og strø over salt, pepper og eventuelt oliven.', 'Stek i ca. 20 minutter til fisken flaker seg.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Torskefilet', 500, 'g', 'kjott-fisk', false, null, '[{"name":"Seifilet","quantity":500,"unit":"g"},{"name":"Hysefilet","quantity":500,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Hakkede tomater', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Squash', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Ris', 3, 'dl', 'torrvarer', false, null, '[{"name":"Poteter","quantity":700,"unit":"g"}]'::jsonb),
      (r, h, 5, 'Oliven', 1, 'glass', 'torrvarer', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kyllingwok med nudler', 'Rask wok som bruker opp grønnsaker.', 20, 20, 'enkel', array['kylling', 'wok', 'rask']::text[], array['Kok nudlene og skyll dem i kaldt vann.', 'Skjær kylling og grønnsaker i strimler.', 'Stek kyllingen på høy varme i en wok eller stor panne. Tilsett hvitløk og grønnsaker, og stek i 3–4 minutter.', 'Vend inn nudler og soyasaus. Server med nøtter og chili ved siden av.']::text[], '3. skift')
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

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Grønnsaksomelett i ovn', 'Bruk det som er igjen i kjøleskapet. Fin kveldsmat også.', 30, 10, 'enkel', array['vegetar', 'egg', 'restemat']::text[], array['Sett ovnen på 200 °C.', 'Visp egg og melk med litt salt og pepper.', 'Legg spinat og paprika i en smurt ildfast form. Hell over eggeblandingen og strø over osten.', 'Stek i ca. 20 minutter til omeletten har stivnet. Server med grovbrød.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Egg', 8, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 1, 'Melk', 1, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 2, 'Babyspinat', 0.5, 'pose', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Paprika', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Revet ost', 100, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 5, 'Grovbrød', 1, 'stk', 'brod', false, null, '[]'::jsonb),
      (r, h, 6, 'Skinkestrimler', 100, 'g', 'kjott-fisk', true, null, '[]'::jsonb);

    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kjøttboller i tomatsaus', 'Små kjøttboller som er lette å spise for små hender.', 40, 25, 'middels', array['kjøttdeig', 'barnevennlig']::text[], array['Bland kjøttdeig, egg, havregryn og litt salt. Form små boller.', 'Brun kjøttbollene i en stekepanne og ta dem ut.', 'Fres løk og hvitløk, tilsett tomatene og la sausen koke i 5 minutter.', 'Legg kjøttbollene i sausen og la dem småkoke i 10–15 minutter.', 'Kok pastaen og server med basilikum.']::text[], '3. skift')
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


-- ===== FLERE OPPSKRIFTER (20261217000003_more_recipes.sql) =====
-- Generated by scripts/generate-recipe-seed.mjs from supabase/seed/more-recipes.json.
-- Adds recipes a household does not have yet (safe to run again).
do $$
declare
  h uuid;
  r uuid;
begin
  for h in select id from public.households loop

    if not exists (select 1 from public.recipes where household_id = h and title = 'Marcella Hazans tomatsaus med smør og løk') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Marcella Hazans tomatsaus med smør og løk', 'Kjent fra NYT Cooking: bare tre ingredienser som småkoker seg selv. Mild og rund, barn elsker den.', 50, 10, 'enkel', array['pasta', 'vegetar', 'klassiker', 'barnevennlig']::text[], array['Ha tomatene, smøret og løken (skrelt og delt i to) i en kjele.', 'Kok opp, skru ned og la det småkoke uten lokk i ca. 45 minutter. Mos tomatene med en sleiv innimellom.', 'Kok pastaen mens sausen putrer.', 'Ta ut løken (den kan spises ved siden av), smak til med salt og vend inn pastaen.', 'Server med revet parmesan.']::text[], 'Inspirert av Marcella Hazan (NYT Cooking)')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Hermetiske hele tomater', 2, 'boks', 'torrvarer', false, null, '[{"name":"Hakkede tomater","quantity":2,"unit":"boks"}]'::jsonb),
      (r, h, 1, 'Smør', 75, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 2, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Spaghetti', 400, 'g', 'torrvarer', false, null, '[{"name":"Fullkornspasta","quantity":400,"unit":"g"}]'::jsonb),
      (r, h, 4, 'Parmesan', 50, 'g', 'meieri', true, null, '[]'::jsonb),
      (r, h, 5, 'Salt', null, null, 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Kikertgryte med kokos og gurkemeie') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kikertgryte med kokos og gurkemeie', 'Den kjente «The Stew» fra NYT Cooking: kremet, krydret og vegetar. Godt med brød til.', 50, 20, 'enkel', array['vegetar', 'gryte', 'klassiker']::text[], array['Hakk løk, hvitløk og ingefær. Stek i rikelig olivenolje til det er mykt.', 'Tilsett gurkemeie (og chili) og halvparten av kikertene. Stek til kikertene blir litt sprø, og mos noen av dem med sleiven.', 'Hell i kokosmelk, buljong og resten av kikertene. La småkoke i 30 minutter til gryta tykner.', 'Rør inn spinaten rett før servering og smak til med salt.', 'Server med yoghurt, mynte og godt brød.']::text[], 'Inspirert av Alison Roman (NYT Cooking)')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kikerter', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Kokosmelk', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Hvitløk', 4, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Ingefær', 1, 'stk', 'frukt-gront', false, 'En bit på ca. 3 cm', '[]'::jsonb),
      (r, h, 5, 'Gurkemeie', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Grønnsaksbuljong', 5, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Spinat', 150, 'g', 'frukt-gront', false, null, '[{"name":"Grønnkål","quantity":150,"unit":"g"}]'::jsonb),
      (r, h, 8, 'Chiliflak', 0.5, 'ts', 'torrvarer', true, 'Ikke til de minste', '[]'::jsonb),
      (r, h, 9, 'Gresk yoghurt', 2, 'dl', 'meieri', true, null, '[]'::jsonb),
      (r, h, 10, 'Fersk mynte', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 11, 'Grovt brød', 1, 'stk', 'brod', false, null, '[]'::jsonb),
      (r, h, 12, 'Olivenolje', null, null, 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Ovnsbakt gnocchi med pølser og paprika') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Ovnsbakt gnocchi med pølser og paprika', 'Alt på én langpanne. Gnocchien blir sprø uten å kokes først, slik NYT Cooking gjorde populært.', 30, 10, 'enkel', array['langpanne', 'rask', 'barnevennlig']::text[], array['Sett ovnen på 225 grader.', 'Del pølser, paprika og rødløk i biter. Ha alt på en langpanne med gnocchi og tomater.', 'Vend med olivenolje, salt og pepper og spre det godt utover (ikke for tett, da blir det ikke sprøtt).', 'Bak i 20–25 minutter. Rør én gang underveis. Strø over mozzarella de siste 5 minuttene om du vil.', 'Topp med basilikum.']::text[], 'Inspirert av NYT Cooking (langpanne-gnocchi)')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Gnocchi', 800, 'g', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Grillpølser', 400, 'g', 'kjott-fisk', false, null, '[{"name":"Kyllingpølser","quantity":400,"unit":"g"},{"name":"Vegetarpølser","quantity":400,"unit":"g"}]'::jsonb),
      (r, h, 2, 'Paprika', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Rødløk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Cherrytomater', 250, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Olivenolje', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Revet mozzarella', 100, 'g', 'meieri', true, null, '[]'::jsonb),
      (r, h, 7, 'Fersk basilikum', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Smashburgere') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Smashburgere', 'Tynne, sprø burgere stekt hardt i panne. Raskere og bedre enn de fleste burgere.', 20, 20, 'enkel', array['kjøttdeig', 'fredag', 'rask', 'barnevennlig']::text[], array['Del kjøttdeigen i 8–10 kuler. Ikke elt den.', 'Varm en stekepanne (støpejern er best) til den ryker lett.', 'Legg i noen kuler, press dem helt flate med en stekespade og strø over salt. Stek ca. 2 minutter til kanten er sprø og brun.', 'Snu, legg på ost, stek 1 minutt til. Legg to og to oppå hverandre.', 'Rist brødet raskt i panna og bygg burgerne med salat, tomat, løk og dressing.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kjøttdeig av storfe', 500, 'g', 'kjott-fisk', false, 'Gjerne 14 % fett', '[]'::jsonb),
      (r, h, 1, 'Hamburgerbrød', 5, 'stk', 'brod', false, null, '[]'::jsonb),
      (r, h, 2, 'Cheddar i skiver', 1, 'pk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Isbergsalat', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Tomat', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Sylteagurk', 1, 'glass', 'torrvarer', true, null, '[]'::jsonb),
      (r, h, 7, 'Hamburgerdressing', 1, 'stk', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Pommes frites', 600, 'g', 'frys', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Kylling i kremet saus med soltørkede tomater') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kylling i kremet saus med soltørkede tomater', 'Den virale «Marry me chicken»: kyllingfilet i en fyldig parmesan- og tomatsaus. Server med pasta eller ris.', 30, 25, 'enkel', array['kylling', 'kremet', 'hverdag']::text[], array['Del kyllingfiletene i to på langs så de blir tynne. Krydre med salt og pepper.', 'Stek kyllingen gyllen i litt olje fra tomatglasset, ca. 3 minutter per side. Ta den ut.', 'Fres hakket hvitløk og hakkede soltørkede tomater i samme panne. Hell i fløte og buljong og rør inn revet parmesan.', 'Legg kyllingen tilbake og la det småkoke i 5–8 minutter til kyllingen er gjennomstekt. Vend inn spinat til slutt.', 'Server med pasta eller ris.']::text[], 'Inspirert av «Marry me chicken»')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kyllingfilet', 600, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Soltørkede tomater', 1, 'glass', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Matfløte', 3, 'dl', 'meieri', false, null, '[{"name":"Kokosmelk","quantity":1,"unit":"boks"}]'::jsonb),
      (r, h, 3, 'Kyllingbuljong', 1, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Parmesan', 50, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 5, 'Hvitløk', 3, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Spinat', 100, 'g', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 7, 'Tagliatelle', 400, 'g', 'torrvarer', false, null, '[{"name":"Ris","quantity":3,"unit":"dl"}]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Mild butter chicken') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Mild butter chicken', 'Indisk kyllinggryte i tomat- og smørsaus. Lag den mild og ha chili ved siden av for de voksne.', 45, 25, 'middels', array['kylling', 'gryte', 'indisk']::text[], array['Skjær kyllingen i biter og bland med yoghurt, 1 ts garam masala og litt salt. La stå mens du gjør resten (eller i kjøleskapet fra morgenen).', 'Sett på risen.', 'Smelt smøret og fres hakket løk, hvitløk og ingefær mykt. Tilsett resten av garam masalaen og tomatpuré, og stek ett minutt.', 'Ha i hakkede tomater og kyllingen med marinaden. Småkok i 15 minutter.', 'Rør inn fløten og smak til med salt. Server med ris, naan og koriander.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kyllinglårfilet', 600, 'g', 'kjott-fisk', false, null, '[{"name":"Kyllingfilet","quantity":600,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Yoghurt naturell', 1, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 2, 'Garam masala', 2, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Tomatpuré', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Hakkede tomater', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 5, 'Smør', 50, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 6, 'Matfløte', 2, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 7, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 8, 'Hvitløk', 3, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 9, 'Ingefær', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 10, 'Basmatiris', 3, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 11, 'Naanbrød', 1, 'pk', 'brod', true, null, '[]'::jsonb),
      (r, h, 12, 'Fersk koriander', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Pad thai med kylling') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Pad thai med kylling', 'Nudler med egg, kylling og peanøtter. Mye kutting, men raskt når alt er klart.', 30, 30, 'middels', array['kylling', 'wok', 'nudler']::text[], array['Legg nudlene i varmt vann i 10 minutter, og hell av.', 'Rør sammen fiskesaus, soyasaus, sukker og saften av én lime.', 'Stek kyllingstrimler i en het wok, og skyv dem til siden. Knekk eggene i woken og rør dem til eggerøre.', 'Ha i nudler og saus og vend til nudlene er glansfulle. Ha i bønnespirer og vårløk det siste minuttet.', 'Server med hakkede peanøtter og limebåter.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Risnudler', 250, 'g', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Kyllingfilet', 400, 'g', 'kjott-fisk', false, null, '[{"name":"Reker","quantity":300,"unit":"g"},{"name":"Tofu","quantity":400,"unit":"g"}]'::jsonb),
      (r, h, 2, 'Egg', 3, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Bønnespirer', 200, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Vårløk', 1, 'bunt', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Fiskesaus', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Soyasaus', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Brunt sukker', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Lime', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 9, 'Peanøtter', 60, 'g', 'torrvarer', true, 'Ikke til de minste', '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Fårikål') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Fårikål', 'Nasjonalretten: få ingredienser, lite arbeid, men lang tid i gryta. Perfekt søndagsmiddag.', 150, 20, 'enkel', array['lam', 'tradisjon', 'søndag', 'gryte']::text[], array['Del kålen i store båter.', 'Legg kjøtt og kål lagvis i en stor gryte, med kjøttet nederst. Strø salt og pepper mellom lagene.', 'Hell på ca. 4 dl vann, kok opp, og la det trekke under lokk på svak varme i 2–2,5 timer til kjøttet slipper beinet.', 'Kok potetene den siste halvtimen.', 'Server med poteter, og tyttebær om dere liker det.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Fårikålkjøtt', 1.5, 'kg', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Hodekål', 1.5, 'kg', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Hel sort pepper', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Mandelpoteter', 1, 'kg', 'frukt-gront', false, null, '[{"name":"Poteter","quantity":1,"unit":"kg"}]'::jsonb),
      (r, h, 4, 'Hvetemel', 2, 'ss', 'torrvarer', true, 'Til å jevne kraften litt', '[]'::jsonb),
      (r, h, 5, 'Tyttebærsyltetøy', 1, 'glass', 'torrvarer', true, null, '[]'::jsonb),
      (r, h, 6, 'Salt', null, null, 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Lapskaus') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Lapskaus', 'Tykk og god gryte med kjøtt, poteter og rotgrønnsaker. Enda bedre dagen etter.', 90, 25, 'enkel', array['tradisjon', 'gryte', 'restemat', 'barnevennlig']::text[], array['Skjær kjøttet i terninger og brun det i en stor gryte.', 'Ha i hakket løk, buljong, laurbær og vann så det så vidt dekker. Småkok under lokk i 40 minutter.', 'Skrell og del poteter, gulrot og kålrot i terninger. Ha dem i gryta og kok i 25 minutter til.', 'Rør godt rundt så noen av potetene moses og gryta tykner. Ha i purre de siste 5 minuttene.', 'Smak til med salt og pepper. Server med flatbrød.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Grytekjøtt av storfe', 500, 'g', 'kjott-fisk', false, null, '[{"name":"Svinenakke","quantity":500,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Poteter', 1, 'kg', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Gulrot', 3, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Kålrot', 0.5, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Purre', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Kjøttbuljong', 1, 'terning', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Laurbærblad', 2, 'stk', 'torrvarer', true, null, '[]'::jsonb),
      (r, h, 8, 'Flatbrød', 1, 'pk', 'brod', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Kjøttkaker i brun saus med ertestuing') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kjøttkaker i brun saus med ertestuing', 'Ekte husmannskost. Litt arbeid, men det blir nok til en middag med rester.', 60, 45, 'middels', array['kjøttdeig', 'tradisjon', 'barnevennlig']::text[], array['Bland kjøttdeig, salt, pepper, muskat og potetmel. Spe med melk litt etter litt. Rør inn finhakket løk.', 'Form til kaker med en våt skje og stek dem brune i smør. Sett på potetene.', 'Brun smør og mel i en kjele til det er nøttebrunt. Spe med buljong og visp til en jevn saus.', 'Legg kjøttkakene i sausen og la dem trekke i 15 minutter.', 'Kok ertene, mos dem grovt med litt smør og salt (eller lag stuing med melk og mel). Server med poteter og tyttebær.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kjøttdeig av storfe', 600, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Potetmel', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Melk', 1, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Muskat', 0.5, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 5, 'Smør', 40, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 6, 'Hvetemel', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Kjøttbuljong', 5, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Frosne erter', 400, 'g', 'frys', false, null, '[]'::jsonb),
      (r, h, 9, 'Poteter', 1, 'kg', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 10, 'Tyttebærsyltetøy', 1, 'glass', 'torrvarer', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Fiskegrateng') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Fiskegrateng', 'Myk og mild grateng med makaroni. Barnefavoritt, og fin å lage dobbelt av og fryse.', 60, 25, 'middels', array['fisk', 'ovn', 'barnevennlig', 'tradisjon']::text[], array['Sett ovnen på 200 grader. Kok makaronien, og dryss salt på fisken.', 'Smelt smøret, rør inn melet og spe med melk til en tykk saus. La den koke et par minutter og avkjøles litt. Rør inn eggeplommene, muskat, salt og pepper.', 'Skjær fisken i biter og vend den inn sammen med makaronien. Pisk eggehvitene stive og vend dem forsiktig inn.', 'Ha det i en smurt form, strø over ost og kavring, og stek i ca. 35 minutter til gratengen er hevet og gyllen.', 'Server med revet gulrot.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Sei eller torsk', 500, 'g', 'kjott-fisk', false, null, '[{"name":"Frossen fisk","quantity":500,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Makaroni', 200, 'g', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Smør', 50, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Hvetemel', 0.75, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Melk', 6, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 5, 'Egg', 3, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 6, 'Revet ost', 100, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 7, 'Kavring', 2, 'ss', 'brod', false, 'Eller griljermel', '[]'::jsonb),
      (r, h, 8, 'Gulrot', 4, 'stk', 'frukt-gront', false, 'Til råkost', '[]'::jsonb),
      (r, h, 9, 'Muskat', 0.5, 'ts', 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Pannekaker') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Pannekaker', 'Tynne pannekaker til middag, med bacon og blåbærsyltetøy. Røren kan godt lages om morgenen.', 40, 30, 'enkel', array['egg', 'barnevennlig', 'billig', 'tradisjon']::text[], array['Visp mel og halvparten av melka klumpfritt. Spe med resten av melka, egg og en klype salt.', 'La røren svelle i minst 15 minutter.', 'Stek bacon sprøtt i ovnen på 200 grader mens røren står.', 'Stek tynne pannekaker i smør i en varm panne.', 'Server med bacon og syltetøy.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Hvetemel', 3, 'dl', 'torrvarer', false, null, '[{"name":"Sammalt hvete","quantity":3,"unit":"dl"}]'::jsonb),
      (r, h, 1, 'Melk', 6, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 2, 'Egg', 4, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Smør', 50, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 4, 'Bacon', 2, 'pk', 'kjott-fisk', true, null, '[]'::jsonb),
      (r, h, 5, 'Blåbærsyltetøy', 1, 'glass', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Salt', null, null, 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Bergensk fiskesuppe') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Bergensk fiskesuppe', 'Kremet suppe med fisk og grønnsaker i julienne. Litt surt og søtt, slik den skal være.', 40, 30, 'middels', array['fisk', 'suppe', 'tradisjon']::text[], array['Skjær gulrot, purre og selleri i tynne strimler.', 'Smelt smøret, rør inn melet og spe med fiskekraften litt om gangen. Ha i fløten og kok opp.', 'Ha i grønnsakene og kok i 5 minutter.', 'Legg i fisken i biter (og fiskeboller) og la det trekke i 5 minutter uten å koke.', 'Smak til med eddik, sukker, salt og pepper. Strø over gressløk.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Fiskekraft', 1, 'l', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Torsk', 300, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 2, 'Laks', 200, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 3, 'Gulrot', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Purre', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Sellerirot', 0.25, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Matfløte', 3, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 7, 'Smør', 30, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 8, 'Hvetemel', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 9, 'Eddik', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 10, 'Sukker', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 11, 'Fiskeboller', 1, 'boks', 'torrvarer', true, null, '[]'::jsonb),
      (r, h, 12, 'Gressløk', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Chili sin carne') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Chili sin carne', 'Bønnegryte med mye smak og lite arbeid. Kan lages mild for barna og fryses i porsjoner.', 45, 15, 'enkel', array['vegetar', 'gryte', 'billig']::text[], array['Fres hakket løk, paprika og hvitløk mykt i olje. Tilsett krydderne og stek ett minutt.', 'Ha i tomater, skylte bønner, linser og 2 dl vann. Småkok i 30 minutter. Rør innimellom.', 'Sett på risen.', 'Rør inn maisen og smak til med salt. Sett fram chili til de voksne.', 'Server med ris og rømme.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kidneybønner', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Svarte bønner', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Hakkede tomater', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Røde linser', 1, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Paprika', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Hvitløk', 2, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Spisskummen', 2, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Paprikapulver', 2, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 9, 'Mais', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 10, 'Rømme', 1, 'beger', 'meieri', false, null, '[]'::jsonb),
      (r, h, 11, 'Ris', 3, 'dl', 'torrvarer', false, null, '[{"name":"Tortillachips","quantity":1,"unit":"pose"}]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Lasagne') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Lasagne', 'Klassisk lasagne med kjøttsaus og hvit saus. Lag den i helgen; rester er gull.', 90, 40, 'middels', array['kjøttdeig', 'ovn', 'barnevennlig', 'helg']::text[], array['Brun kjøttdeigen. Ha i hakket løk, revet gulrot og hvitløk og stek videre. Tilsett tomatpuré, tomater, salt og pepper og småkok i 20 minutter.', 'Lag hvit saus: smelt smør, rør inn mel og spe med melk. Kok i noen minutter og smak til med salt og muskat.', 'Sett ovnen på 200 grader. Legg lagvis i en form: kjøttsaus, plater, hvit saus. Avslutt med hvit saus og ost.', 'Stek i 40 minutter til platene er møre og osten gyllen. La den hvile 10 minutter.', 'Server med salat.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kjøttdeig', 500, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Lasagneplater', 1, 'pk', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Hakkede tomater', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Tomatpuré', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Gulrot', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Hvitløk', 2, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Smør', 40, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 8, 'Hvetemel', 0.5, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 9, 'Melk', 6, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 10, 'Revet ost', 150, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 11, 'Salat', 1, 'pose', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Hjemmelaget pizza i langpanne') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Hjemmelaget pizza i langpanne', 'Luftig bunn som hever mens dere gjør andre ting. Barna kan legge på fyllet selv.', 100, 30, 'middels', array['fredag', 'ovn', 'barnevennlig']::text[], array['Bland mel, gjær og 1 ts salt. Tilsett 3,5 dl lunkent vann og olje, og elt til en myk deig.', 'La deigen heve under klede i ca. 1 time.', 'Sett ovnen på 250 grader. Trykk deigen ut på en smurt langpanne.', 'Smør på saus og legg på fyll og ost. Strø over oregano.', 'Stek nederst i ovnen i 12–15 minutter til bunnen er sprø.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Hvetemel', 6, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 1, 'Tørrgjær', 1, 'pose', 'torrvarer', false, null, '[{"name":"Fersk gjær","quantity":0.5,"unit":"pk"}]'::jsonb),
      (r, h, 2, 'Olivenolje', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Pizzasaus', 1, 'boks', 'torrvarer', false, null, '[{"name":"Hakkede tomater","quantity":1,"unit":"boks"}]'::jsonb),
      (r, h, 4, 'Revet mozzarella', 250, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 5, 'Skinke', 1, 'pk', 'kjott-fisk', false, null, '[{"name":"Pepperoni","quantity":1,"unit":"pk"}]'::jsonb),
      (r, h, 6, 'Sjampinjong', 1, 'boks', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 7, 'Paprika', 1, 'stk', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 8, 'Oregano', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Shakshuka') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Shakshuka', 'Egg som pocheres i krydret tomatsaus. Rask, billig og vegetar. Godt brød er et must.', 30, 15, 'enkel', array['vegetar', 'egg', 'rask', 'billig']::text[], array['Fres hakket løk, paprika og hvitløk mykt i en stor panne.', 'Tilsett krydder og tomater, og småkok i 10 minutter til sausen tykner. Smak til med salt.', 'Lag små groper i sausen og knekk et egg i hver.', 'Legg på lokk og la det trekke i 6–8 minutter til hvitene har stivnet.', 'Smuldre over feta og server rett fra panna med brød.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Egg', 6, 'stk', 'meieri', false, null, '[]'::jsonb),
      (r, h, 1, 'Hakkede tomater', 2, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Paprika', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Hvitløk', 2, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Spisskummen', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Paprikapulver', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 7, 'Fetaost', 100, 'g', 'meieri', true, null, '[]'::jsonb),
      (r, h, 8, 'Grovt brød', 1, 'stk', 'brod', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Teriyakilaks med ris og brokkoli') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Teriyakilaks med ris og brokkoli', 'Blank, søt og salt laks som barn liker. Sausen lager du på to minutter.', 25, 15, 'enkel', array['fisk', 'rask', 'barnevennlig']::text[], array['Sett på risen.', 'Rør sammen soyasaus, honning, revet ingefær og hvitløk.', 'Stek laksebitene i en panne, 3 minutter per side. Hell over sausen og la den koke inn til den blir blank.', 'Kok eller damp brokkolien i 4 minutter.', 'Server med ris og strø over sesamfrø.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Laksefilet', 500, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Soyasaus', 4, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Honning', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Ingefær', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Hvitløk', 1, 'fedd', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Ris', 3, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Brokkoli', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Sesamfrø', 1, 'ss', 'torrvarer', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Kjernemelksmarinert helstekt kylling') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kjernemelksmarinert helstekt kylling', 'Kjent fra Samin Nosrat (NYT Cooking): kyllingen ligger i kjernemelk over natten og blir saftig med sprø skinn. Lite arbeid, men planlegg dagen før.', 80, 15, 'middels', array['kylling', 'ovn', 'helg', 'klassiker', 'planlegg dagen før']::text[], array['Kvelden før: gni kyllingen med salt, legg den i en pose og hell over kulturmelken. Lukk posen og legg den i kjøleskapet.', 'Ta ut kyllingen en halvtime før steking, tørk av det meste av melken og bind beina sammen.', 'Sett ovnen på 210 grader. Legg kyllingen i en form med poteter og gulrot i biter rundt.', 'Stek i ca. 60 minutter. Snu formen etter 20 minutter. Kyllingen er ferdig når kjøttsaften er klar og skinnet er mørkt gyllent.', 'La den hvile 10 minutter før du deler den. Server med grønnsakene, sitronbåter og salat.']::text[], 'Inspirert av Samin Nosrat (NYT Cooking)')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Hel kylling', 1.4, 'kg', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Kulturmelk', 5, 'dl', 'meieri', false, 'Kjernemelk er vanskelig å få tak i; kulturmelk gjør samme nytten', '[]'::jsonb),
      (r, h, 2, 'Salt', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Poteter', 1, 'kg', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Gulrot', 4, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Sitron', 1, 'stk', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 6, 'Salat', 1, 'pose', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Svinefilet med sopp og fløtesaus') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Svinefilet med sopp og fløtesaus', 'Rask hverdagsmiddag med mør svinefilet. Godt med poteter eller pasta.', 30, 25, 'enkel', array['svin', 'kremet', 'hverdag']::text[], array['Sett på potetene. Skjær filet i medaljonger og krydre med salt og pepper.', 'Stek medaljongene raskt på høy varme, 2 minutter per side. Ta dem ut.', 'Stek sopp og hakket løk gyllent i samme panne.', 'Hell i fløte, buljong og sennep og kok sausen litt inn. Legg kjøttet tilbake og la det trekke i 3–4 minutter.', 'Server med poteter og erter.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Svinefilet', 600, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Sjampinjong', 250, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Løk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Matfløte', 3, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 4, 'Kyllingbuljong', 1, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 5, 'Sennep', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Mandelpoteter', 800, 'g', 'frukt-gront', false, null, '[{"name":"Tagliatelle","quantity":400,"unit":"g"}]'::jsonb),
      (r, h, 7, 'Frosne erter', 200, 'g', 'frys', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Ovnsbakt søtpotet med kikerter og feta') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Ovnsbakt søtpotet med kikerter og feta', 'Vegetar langpanne med søtpotet, sprø kikerter og yoghurtdressing. Nesten bare ventetid.', 40, 10, 'enkel', array['vegetar', 'langpanne', 'sunn']::text[], array['Sett ovnen på 220 grader.', 'Skjær søtpotet i terninger og rødløk i båter. Vend med skylte kikerter, olje, spisskummen og salt på en langpanne.', 'Stek i 30 minutter til søtpoteten er myk og kikertene sprø.', 'Rør yoghurt med sitronsaft og litt salt.', 'Server på spinat med smuldret feta og dressing.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Søtpotet', 2, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 1, 'Kikerter', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Rødløk', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Spisskummen', 1, 'ts', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 4, 'Fetaost', 150, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 5, 'Gresk yoghurt', 2, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 6, 'Sitron', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Spinat', 65, 'g', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 8, 'Olivenolje', 3, 'ss', 'torrvarer', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Thai rød karri med reker') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Thai rød karri med reker', 'Rask karri med kokosmelk og grønnsaker. Bruk lite karripasta til barna og ha chili ved siden av.', 25, 20, 'enkel', array['skalldyr', 'rask', 'gryte']::text[], array['Sett på risen.', 'Fres karripastaen i litt olje i ett minutt. Hell i kokosmelken og kok opp.', 'Ha i paprikastrimler og sukkererter og kok i 3 minutter.', 'Ha i rekene og la dem trekke til de er varme (kokes de, blir de seige). Smak til med fiskesaus og lime.', 'Server med ris og basilikum.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Reker uten skall', 400, 'g', 'frys', false, null, '[{"name":"Kyllingfilet","quantity":500,"unit":"g"}]'::jsonb),
      (r, h, 1, 'Rød karripasta', 2, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Kokosmelk', 1, 'boks', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 3, 'Paprika', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Sukkererter', 150, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Fiskesaus', 1, 'ss', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 6, 'Lime', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 7, 'Jasminris', 3, 'dl', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 8, 'Thaibasilikum', 1, 'potte', 'frukt-gront', true, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Kremet kyllingsuppe med grønnsaker') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Kremet kyllingsuppe med grønnsaker', 'Myk og varmende suppe på en kveld der noen er småforkjølet. Rester blir lunsj.', 45, 15, 'enkel', array['kylling', 'suppe', 'barnevennlig']::text[], array['Kok opp buljongen og legg i hele kyllingfileter. La dem trekke i 15 minutter.', 'Ta ut kyllingen. Ha grønnsaker og poteter i terninger i kraften og kok i 15 minutter.', 'Riv kyllingen i biter med to gafler.', 'Ha kyllingen og fløten tilbake i suppa og varm opp. Smak til med salt og pepper.', 'Server med godt brød.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Kyllinglårfilet', 500, 'g', 'kjott-fisk', false, null, '[]'::jsonb),
      (r, h, 1, 'Kyllingbuljong', 1.2, 'l', 'torrvarer', false, null, '[]'::jsonb),
      (r, h, 2, 'Gulrot', 3, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 3, 'Purre', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 4, 'Stangselleri', 2, 'stk', 'frukt-gront', true, null, '[]'::jsonb),
      (r, h, 5, 'Poteter', 400, 'g', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Matfløte', 2, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 7, 'Grovt brød', 1, 'stk', 'brod', false, null, '[]'::jsonb);
    end if;

    if not exists (select 1 from public.recipes where household_id = h and title = 'Bakt torsk med persillesmør og potetmos') then
    insert into public.recipes (household_id, title, description, total_minutes, active_minutes, difficulty, tags, steps, source_name)
    values (h, 'Bakt torsk med persillesmør og potetmos', 'Enkel og elegant: torsken bakes i ovnen mens moset lages.', 35, 25, 'middels', array['fisk', 'ovn', 'sunn']::text[], array['Kok potetene og gulrøttene. Sett ovnen på 200 grader.', 'Legg torsken i en smurt form, dryss over salt og bak i 12–15 minutter til den så vidt flaker seg.', 'Rør sammen halvparten av smøret med hakket persille, revet sitronskall og litt salt.', 'Mos potetene med varm melk, resten av smøret og salt.', 'Server fisken med en klatt persillesmør på toppen, mos og gulrøtter.']::text[], '3. skift')
    returning id into r;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives) values
      (r, h, 0, 'Torskefilet', 600, 'g', 'kjott-fisk', false, null, '[{"name":"Skrei","quantity":600,"unit":"g","note":"I sesong januar–april"}]'::jsonb),
      (r, h, 1, 'Poteter', 1, 'kg', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 2, 'Melk', 2, 'dl', 'meieri', false, null, '[]'::jsonb),
      (r, h, 3, 'Smør', 100, 'g', 'meieri', false, null, '[]'::jsonb),
      (r, h, 4, 'Fersk persille', 1, 'potte', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 5, 'Sitron', 1, 'stk', 'frukt-gront', false, null, '[]'::jsonb),
      (r, h, 6, 'Gulrot', 4, 'stk', 'frukt-gront', false, null, '[]'::jsonb);
    end if;
  end loop;
end $$;
