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
