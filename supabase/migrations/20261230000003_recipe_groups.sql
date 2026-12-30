-- Groups for the recipes (breakfast/lunch, dinner, side dish, dessert) and side dishes with a dinner.
-- Only adds; nothing that exists is removed. A recipe can be in several groups.

alter table public.recipes
  add column if not exists meals text[] not null default '{middag}',
  -- What a side dish is: a salad, potatoes, bread …
  add column if not exists side_kinds text[] not null default '{}',
  -- Which of those suit this dinner, best first. Null = not looked at yet; empty = nothing is missing.
  add column if not exists goes_with text[];

alter table public.recipes
  drop constraint if exists recipes_meals_check,
  add constraint recipes_meals_check check (cardinality(meals) > 0 and meals <@ array['frokost', 'middag', 'siderett', 'dessert']),
  drop constraint if exists recipes_side_kinds_check,
  add constraint recipes_side_kinds_check check (side_kinds <@ array['salat', 'råkost', 'grønnsaker', 'potet', 'ris', 'brød']),
  drop constraint if exists recipes_goes_with_check,
  add constraint recipes_goes_with_check check (goes_with <@ array['salat', 'råkost', 'grønnsaker', 'potet', 'ris', 'brød']);

-- Side dishes and desserts with a dinner. They follow the dinner when it moves, and go when it is removed.
-- The key is an id of its own on purpose: with both references as the key, the API would see a second way from
-- dinners to recipes, and "the dinner's recipe" would no longer be clear.
create table if not exists public.meal_plan_sides (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.my_household_id() references public.households on delete cascade,
  entry_id uuid not null references public.meal_plan_entries on delete cascade,
  recipe_id uuid not null references public.recipes on delete cascade,
  created_at timestamptz not null default now(),
  unique (entry_id, recipe_id)
);
create index if not exists meal_plan_sides_recipe_idx on public.meal_plan_sides (recipe_id);
create index if not exists meal_plan_sides_household_idx on public.meal_plan_sides (household_id, created_at);
alter table public.meal_plan_sides enable row level security;
drop policy if exists "household" on public.meal_plan_sides;
create policy "household" on public.meal_plan_sides for all to authenticated
  using (household_id = public.my_household_id()) with check (household_id = public.my_household_id());
revoke all on public.meal_plan_sides from anon;
grant select, insert, update, delete on public.meal_plan_sides to authenticated;
grant all on public.meal_plan_sides to service_role;

-- The recipes there are today, sorted once. New ones are looked at when they are added.
update public.recipes set meals = '{frokost}', goes_with = '{}'
  where title in ('Hjemmelaget granola', 'Proteinrundstykker (Havrerundstykker med cottage cheese)');
update public.recipes set meals = '{middag,frokost,dessert}' where title = 'Pannekaker';
update public.recipes set meals = '{middag,frokost}' where title in ('Grønnsaksomelett i ovn', 'Shakshuka');
update public.recipes r set goes_with = v.kinds::text[]
from (values
  ('Alt-i-ett panne med kjøttsaus og potetmos', '{salat,råkost}'),
  ('Alt-i-ett pasta med kjøttboller', '{salat,brød}'),
  ('Bakt torsk med persillesmør og potetmos', '{råkost,grønnsaker}'),
  ('Bergensk fiskesuppe', '{brød}'),
  ('Brennende kjærlighet', '{råkost,grønnsaker}'),
  ('Chili sin carne', '{salat,brød}'),
  ('Enchiladas med kjøttdeig', '{salat,ris}'),
  ('Fiskegrateng', '{råkost,potet,grønnsaker}'),
  ('Fiskekaker med råkost og poteter', '{grønnsaker}'),
  ('Grønnsaksomelett i ovn', '{salat,potet}'),
  ('Hjemmelaget pizza i langpanne', '{salat,råkost}'),
  ('Kikertgryte med kokos og gurkemeie', '{ris,salat}'),
  ('Kjernemelksmarinert helstekt kylling', '{potet,salat,grønnsaker}'),
  ('Kjøttboller i tomatsaus', '{salat,brød}'),
  ('Kjøttkaker i brun saus med ertestuing', '{råkost,grønnsaker}'),
  ('Kremet kyllingsuppe med grønnsaker', '{brød,salat}'),
  ('Kylling i kremet saus med soltørkede tomater', '{salat,brød,grønnsaker}'),
  ('Kyllingwok med nudler', '{}'),
  ('Laks i ovn med poteter og brokkoli', '{råkost,salat}'),
  ('Laks med basilikum og kremet brokkolipasta', '{salat,brød}'),
  ('Lapskaus', '{brød,råkost}'),
  ('Lasagne', '{salat,brød}'),
  ('Marcella Hazans tomatsaus med smør og løk', '{salat,brød,grønnsaker}'),
  ('Mild butter chicken', '{grønnsaker,brød,salat}'),
  ('Mild kyllinggryte med kokosmelk', '{salat,brød}'),
  ('One pot-pasta med salsiccia og tortellini', '{salat,brød}'),
  ('Ovnsbakt gnocchi med pølser og paprika', '{salat}'),
  ('Ovnsbakt søtpotet med kikerter og feta', '{salat,brød}'),
  ('Ovnsbakte kyllinglår med rotgrønnsaker', '{salat,råkost}'),
  ('Pad thai med kylling', '{}'),
  ('Pannekaker', '{}'),
  ('Pasta med laks og spinat', '{salat,brød}'),
  ('Pasta med torsk i rød pesto', '{salat,brød}'),
  ('Pastapanne med kylling, bacon og spinat', '{salat,brød}'),
  ('Rask kremet kokoscurry med laks', '{grønnsaker,salat}'),
  ('Rask kremet kyllingpanne med parmesan og pasta', '{salat,brød}'),
  ('Rask kylling stroganoff', '{salat,grønnsaker,ris}'),
  ('Rask pasta med rød pesto og mozzarella', '{salat,brød}'),
  ('Rask wok med svin og risnudler', '{}'),
  ('Sesamkylling med ris og brokkolini', '{råkost}'),
  ('Shakshuka', '{salat}'),
  ('Smashburgere', '{potet,råkost}'),
  ('Spaghetti bolognese med ekstra grønnsaker', '{salat,brød}'),
  ('Svinefilet med sopp og fløtesaus', '{grønnsaker,salat}'),
  ('Taco-fredag', '{ris}'),
  ('Tandoorikylling i pita', '{potet}'),
  ('Teriyakilaks med ris og brokkoli', '{råkost}'),
  ('Thai rød karri med reker', '{}'),
  ('Thaisuppe med torsk', '{}'),
  ('Tomatsuppe med røde linser', '{salat}'),
  ('Torsk i form med tomat og squash', '{salat,brød}'),
  ('Tortelliniform med mozzarella', '{salat,brød}')
) as v(title, kinds)
where r.title = v.title and r.goes_with is null;

-- Same function as before, plus the three new columns.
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
    difficulty        = case when p_changes ? 'difficulty' then p_changes->>'difficulty' else difficulty end,
    meals             = case when p_changes ? 'meals'
                          then array(select jsonb_array_elements_text(coalesce(p_changes->'meals', '[]'::jsonb)))
                          else meals end,
    side_kinds        = case when p_changes ? 'side_kinds'
                          then array(select jsonb_array_elements_text(coalesce(p_changes->'side_kinds', '[]'::jsonb)))
                          else side_kinds end,
    goes_with         = case when p_changes ? 'goes_with'
                          then array(select jsonb_array_elements_text(coalesce(p_changes->'goes_with', '[]'::jsonb)))
                          else goes_with end,
    base_servings     = case when p_changes ? 'base_servings' then (p_changes->>'base_servings')::numeric else base_servings end,
    servings_adults   = case when p_changes ? 'servings_adults' then (p_changes->>'servings_adults')::int else servings_adults end,
    servings_children = case when p_changes ? 'servings_children' then (p_changes->>'servings_children')::int else servings_children end,
    steps             = case when p_changes ? 'steps'
                          then array(select jsonb_array_elements_text(coalesce(p_changes->'steps', '[]'::jsonb)))
                          else steps end,
    tags              = case when p_changes ? 'tags'
                          then array(select jsonb_array_elements_text(coalesce(p_changes->'tags', '[]'::jsonb)))
                          else tags end,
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
