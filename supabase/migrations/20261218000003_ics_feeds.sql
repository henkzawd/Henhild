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
