-- Recipe history and editing from Claude (endre_oppskrift).
-- Ingredients already have quantity/unit/note/optional, and recipes already have steps and source,
-- so this only adds: portions as adults + children, a version history, and one function that saves
-- a change together with the previous version (all or nothing).

-- Portions as given ("2 voksne + 1 barn"). base_servings (adult-equivalents, child = 0.5) stays the
-- number used for scaling; these two just remember how it was described.
alter table public.recipes
  add column if not exists servings_adults int check (servings_adults >= 0),
  add column if not exists servings_children int check (servings_children >= 0);

update public.recipes
set servings_adults = floor(base_servings)::int,
    servings_children = round((base_servings - floor(base_servings)) * 2)::int
where servings_adults is null;

-- A full copy of a recipe (with its ingredients) as it was BEFORE a change,
-- plus the note describing that change. The newest row's note is "what was changed last".
create table if not exists public.recipe_versions (
  id uuid primary key default gen_random_uuid(),
  recipe_id uuid not null references public.recipes on delete cascade,
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  snapshot jsonb not null,
  change_note text,
  author text not null,
  source text not null default 'app' check (source in ('app', 'claude')),
  created_at timestamptz not null default now()
);
create index if not exists recipe_versions_recipe_idx on public.recipe_versions (recipe_id, created_at desc);

alter table public.recipe_versions enable row level security;
drop policy if exists "household" on public.recipe_versions;
create policy "household" on public.recipe_versions for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
revoke all on public.recipe_versions from anon;
grant select, insert on public.recipe_versions to authenticated;

-- Saves the current recipe as a version, then applies the change. Keys in p_changes are column names;
-- only keys that are present are changed. p_ingredients (when not null) replaces all ingredients.
-- Runs with the caller's rights, so the app's own users still only reach their household.
create or replace function public.update_recipe_with_history(
  p_recipe_id uuid,
  p_household_id uuid,
  p_changes jsonb,
  p_ingredients jsonb,
  p_note text,
  p_author text,
  p_source text
) returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_snapshot jsonb;
  v_version uuid;
begin
  select to_jsonb(r) || jsonb_build_object(
           'ingredients',
           coalesce((select jsonb_agg(to_jsonb(i) order by i.position) from public.recipe_ingredients i where i.recipe_id = r.id), '[]'::jsonb)
         )
    into v_snapshot
  from public.recipes r
  where r.id = p_recipe_id and r.household_id = p_household_id
  for update;
  if v_snapshot is null then
    raise exception 'recipe not found' using errcode = 'P0002';
  end if;

  insert into public.recipe_versions (recipe_id, household_id, snapshot, change_note, author, source)
  values (p_recipe_id, p_household_id, v_snapshot, p_note, p_author, p_source)
  returning id into v_version;

  update public.recipes set
    title             = case when p_changes ? 'title' then p_changes->>'title' else title end,
    description       = case when p_changes ? 'description' then p_changes->>'description' else description end,
    total_minutes     = case when p_changes ? 'total_minutes' then (p_changes->>'total_minutes')::int else total_minutes end,
    active_minutes    = case when p_changes ? 'active_minutes' then (p_changes->>'active_minutes')::int else active_minutes end,
    base_servings     = case when p_changes ? 'base_servings' then (p_changes->>'base_servings')::numeric else base_servings end,
    servings_adults   = case when p_changes ? 'servings_adults' then (p_changes->>'servings_adults')::int else servings_adults end,
    servings_children = case when p_changes ? 'servings_children' then (p_changes->>'servings_children')::int else servings_children end,
    steps             = case when p_changes ? 'steps'
                          then array(select jsonb_array_elements_text(coalesce(p_changes->'steps', '[]'::jsonb)))
                          else steps end,
    source_url        = case when p_changes ? 'source_url' then p_changes->>'source_url' else source_url end,
    source_name       = case when p_changes ? 'source_name' then p_changes->>'source_name' else source_name end
  where id = p_recipe_id;

  if p_ingredients is not null and jsonb_typeof(p_ingredients) = 'array' then
    delete from public.recipe_ingredients where recipe_id = p_recipe_id;
    insert into public.recipe_ingredients (recipe_id, household_id, position, name, quantity, unit, category, optional, note, alternatives)
    select p_recipe_id,
           p_household_id,
           (x.ord - 1)::int,
           x.v->>'name',
           (x.v->>'quantity')::numeric,
           x.v->>'unit',
           coalesce(x.v->>'category', 'annet'),
           coalesce((x.v->>'optional')::boolean, false),
           x.v->>'note',
           coalesce(x.v->'alternatives', '[]'::jsonb)
    from jsonb_array_elements(p_ingredients) with ordinality as x(v, ord);
  end if;

  return v_version;
end;
$$;

revoke all on function public.update_recipe_with_history(uuid, uuid, jsonb, jsonb, text, text, text) from public, anon;
grant execute on function public.update_recipe_with_history(uuid, uuid, jsonb, jsonb, text, text, text) to authenticated, service_role;
