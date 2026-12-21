-- HAVEN — contas, salas fixas, amigos, convites e histórico.
-- Roda no mesmo projeto Supabase do LOGE (sa-east-1), tabelas haven_*
-- próprias com RLS. Idempotente: pode rodar de novo sem quebrar.

create extension if not exists pgcrypto;

-- ------------------------------------------------------------ perfis
create table if not exists public.haven_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  friend_code text not null unique,
  avatar_style text not null default 'notionists',
  avatar_seed text not null default 'haven',
  color text not null default '#f5a623',
  created_at timestamptz not null default now()
);
create unique index if not exists haven_profiles_username_lower
  on public.haven_profiles (lower(username));

alter table public.haven_profiles enable row level security;
drop policy if exists haven_profiles_select on public.haven_profiles;
create policy haven_profiles_select on public.haven_profiles
  for select to authenticated using (true);
drop policy if exists haven_profiles_insert on public.haven_profiles;
create policy haven_profiles_insert on public.haven_profiles
  for insert to authenticated with check (id = auth.uid());
drop policy if exists haven_profiles_update on public.haven_profiles;
create policy haven_profiles_update on public.haven_profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- ------------------------------------------------------------ salas fixas
-- Código é o convite: leitura pública do código/nome permite ao servidor
-- do HAVEN (sem segredo) reconhecer a sala fixa depois de um restart.
create table if not exists public.haven_rooms (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users(id) on delete cascade,
  code text not null unique,
  name text not null,
  created_at timestamptz not null default now()
);
alter table public.haven_rooms enable row level security;
drop policy if exists haven_rooms_select on public.haven_rooms;
create policy haven_rooms_select on public.haven_rooms
  for select to anon, authenticated using (true);
drop policy if exists haven_rooms_insert on public.haven_rooms;
create policy haven_rooms_insert on public.haven_rooms
  for insert to authenticated with check (owner = auth.uid());
drop policy if exists haven_rooms_update on public.haven_rooms;
create policy haven_rooms_update on public.haven_rooms
  for update to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
drop policy if exists haven_rooms_delete on public.haven_rooms;
create policy haven_rooms_delete on public.haven_rooms
  for delete to authenticated using (owner = auth.uid());

-- ------------------------------------------------------------ amizades
create table if not exists public.haven_friendships (
  requester uuid not null references public.haven_profiles(id) on delete cascade,
  addressee uuid not null references public.haven_profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted')),
  created_at timestamptz not null default now(),
  primary key (requester, addressee),
  check (requester <> addressee)
);
alter table public.haven_friendships enable row level security;
drop policy if exists haven_friendships_select on public.haven_friendships;
create policy haven_friendships_select on public.haven_friendships
  for select to authenticated
  using (requester = auth.uid() or addressee = auth.uid());
drop policy if exists haven_friendships_insert on public.haven_friendships;
create policy haven_friendships_insert on public.haven_friendships
  for insert to authenticated with check (requester = auth.uid());
drop policy if exists haven_friendships_update on public.haven_friendships;
create policy haven_friendships_update on public.haven_friendships
  for update to authenticated
  using (addressee = auth.uid()) with check (addressee = auth.uid());
drop policy if exists haven_friendships_delete on public.haven_friendships;
create policy haven_friendships_delete on public.haven_friendships
  for delete to authenticated
  using (requester = auth.uid() or addressee = auth.uid());

-- ------------------------------------------------------------ convites
create table if not exists public.haven_invites (
  id uuid primary key default gen_random_uuid(),
  from_user uuid not null references public.haven_profiles(id) on delete cascade,
  to_user uuid not null references public.haven_profiles(id) on delete cascade,
  room_code text not null,
  room_name text not null default '',
  status text not null default 'pending' check (status in ('pending','accepted','declined')),
  created_at timestamptz not null default now()
);
create index if not exists haven_invites_to_idx
  on public.haven_invites (to_user, status, created_at desc);
alter table public.haven_invites enable row level security;
drop policy if exists haven_invites_select on public.haven_invites;
create policy haven_invites_select on public.haven_invites
  for select to authenticated
  using (from_user = auth.uid() or to_user = auth.uid());
drop policy if exists haven_invites_insert on public.haven_invites;
create policy haven_invites_insert on public.haven_invites
  for insert to authenticated with check (from_user = auth.uid());
drop policy if exists haven_invites_update on public.haven_invites;
create policy haven_invites_update on public.haven_invites
  for update to authenticated
  using (to_user = auth.uid()) with check (to_user = auth.uid());

-- ------------------------------------------------------------ histórico
create table if not exists public.haven_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  stream_id text not null,
  room_code text not null,
  room_name text not null default '',
  source text not null default '',
  title text not null default '',
  participants text[] not null default '{}',
  started_at timestamptz not null default now(),
  unique (user_id, stream_id)
);
create index if not exists haven_sessions_user_idx
  on public.haven_sessions (user_id, started_at desc);
alter table public.haven_sessions enable row level security;
drop policy if exists haven_sessions_select on public.haven_sessions;
create policy haven_sessions_select on public.haven_sessions
  for select to authenticated using (user_id = auth.uid());
drop policy if exists haven_sessions_insert on public.haven_sessions;
create policy haven_sessions_insert on public.haven_sessions
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists haven_sessions_delete on public.haven_sessions;
create policy haven_sessions_delete on public.haven_sessions
  for delete to authenticated using (user_id = auth.uid());

grant select on public.haven_rooms to anon;
grant select, insert, update, delete
  on public.haven_profiles, public.haven_rooms, public.haven_friendships,
     public.haven_invites, public.haven_sessions
  to authenticated;
