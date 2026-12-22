create table if not exists public.dealth_tournaments (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.dealth_tournaments enable row level security;

drop policy if exists "Users read their tournament" on public.dealth_tournaments;
create policy "Users read their tournament"
on public.dealth_tournaments for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users insert their tournament" on public.dealth_tournaments;
create policy "Users insert their tournament"
on public.dealth_tournaments for insert
to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users update their tournament" on public.dealth_tournaments;
create policy "Users update their tournament"
on public.dealth_tournaments for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists "Users delete their tournament" on public.dealth_tournaments;
create policy "Users delete their tournament"
on public.dealth_tournaments for delete
to authenticated
using ((select auth.uid()) = user_id);

create table if not exists public.dealth_tournament_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  tournament_name text not null default '',
  structure_name text not null default '',
  state jsonb not null,
  saved_at timestamptz not null default now()
);

create index if not exists dealth_tournament_history_user_saved_idx
on public.dealth_tournament_history (user_id, saved_at desc);

GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.dealth_tournaments, public.dealth_tournament_history
  TO authenticated;

alter table public.dealth_tournament_history enable row level security;

drop policy if exists "Users read their history" on public.dealth_tournament_history;
create policy "Users read their history"
on public.dealth_tournament_history for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users insert their history" on public.dealth_tournament_history;
create policy "Users insert their history"
on public.dealth_tournament_history for insert
to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users update their history" on public.dealth_tournament_history;
create policy "Users update their history"
on public.dealth_tournament_history for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists "Users delete their history" on public.dealth_tournament_history;
create policy "Users delete their history"
on public.dealth_tournament_history for delete
to authenticated
using ((select auth.uid()) = user_id);
