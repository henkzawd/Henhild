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
