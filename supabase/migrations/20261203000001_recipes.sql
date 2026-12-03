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
