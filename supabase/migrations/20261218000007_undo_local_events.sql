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
