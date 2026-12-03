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
