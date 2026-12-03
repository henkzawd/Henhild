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
