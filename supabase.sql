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

-- 多層防御: ログインしていない利用者（anon）と PUBLIC からは権限をすべて外し、
-- authenticated にも必要な4つ（SELECT/INSERT/UPDATE/DELETE）だけを残す。
-- TRUNCATE はRLSを通らないため、authenticated からも外す。
REVOKE ALL ON TABLE
  public.dealth_tournaments, public.dealth_tournament_history
  FROM anon, PUBLIC;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE
  public.dealth_tournaments, public.dealth_tournament_history
  FROM authenticated;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.dealth_tournaments, public.dealth_tournament_history
  TO authenticated;

-- 保存量の上限。誰でも登録できるアカウントから巨大なデータや大量の履歴を保存して、
-- データベースの容量を使い切られないようにする（通常の大会データは数KB）。
alter table public.dealth_tournaments
  drop constraint if exists dealth_tournaments_state_size;
alter table public.dealth_tournaments
  add constraint dealth_tournaments_state_size
  check (pg_column_size(state) <= 524288);

alter table public.dealth_tournament_history
  drop constraint if exists dealth_tournament_history_state_size;
alter table public.dealth_tournament_history
  add constraint dealth_tournament_history_state_size
  check (pg_column_size(state) <= 524288);

alter table public.dealth_tournament_history
  drop constraint if exists dealth_tournament_history_text_length;
alter table public.dealth_tournament_history
  add constraint dealth_tournament_history_text_length
  check (
    char_length(name) between 1 and 200
    and char_length(tournament_name) <= 200
    and char_length(structure_name) <= 200
  );

-- 1人あたりの過去の大会は500件まで。同時に追加されても数え間違えないよう、
-- 利用者ごとのトランザクションロックを取ってから数える。
create or replace function public.dealth_limit_history_rows()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('dealth_history:' || new.user_id::text, 0));
  if (select count(*) from public.dealth_tournament_history h
      where h.user_id = new.user_id) >= 500 then
    raise exception 'tournament history limit reached'
      using errcode = 'P0001',
            hint = '過去の大会は1人500件までです。不要な大会を削除してください。';
  end if;
  return new;
end;
$$;
revoke all on function public.dealth_limit_history_rows() from anon, authenticated, PUBLIC;

drop trigger if exists dealth_limit_history_rows on public.dealth_tournament_history;
create trigger dealth_limit_history_rows
before insert on public.dealth_tournament_history
for each row execute function public.dealth_limit_history_rows();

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

drop policy if exists "Anon can receive timer broadcasts" on realtime.messages;
create policy "Anon can receive timer broadcasts"
on realtime.messages
for select
to anon
using (
  realtime.messages.extension = 'broadcast'
  and (select realtime.topic()) ~ '^poker-timer-[A-Za-z0-9_-]{22}-[A-Za-z0-9_-]{22}$'
);

drop policy if exists "Deny anon Realtime publishes" on realtime.messages;
create policy "Deny anon Realtime publishes"
on realtime.messages
as restrictive
for insert
to anon
with check (false);
