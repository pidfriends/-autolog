-- AutoLog 2.1 - tabella per la sincronizzazione gratuita con Supabase
-- Esegui questo script una sola volta nel pannello Supabase: SQL Editor -> New query -> Run.

create table if not exists public.autolog_backups (
  user_id uuid primary key references auth.users(id) on delete cascade,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.autolog_backups enable row level security;

drop policy if exists "AutoLog select own backup" on public.autolog_backups;
create policy "AutoLog select own backup"
on public.autolog_backups for select
using (auth.uid() = user_id);

drop policy if exists "AutoLog insert own backup" on public.autolog_backups;
create policy "AutoLog insert own backup"
on public.autolog_backups for insert
with check (auth.uid() = user_id);

drop policy if exists "AutoLog update own backup" on public.autolog_backups;
create policy "AutoLog update own backup"
on public.autolog_backups for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

grant select, insert, update on public.autolog_backups to authenticated;
