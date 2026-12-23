create table profiles (
  id uuid primary key references auth.users on delete cascade,
  nickname text not null check (char_length(nickname) between 2 and 16)
);
create unique index on profiles (lower(nickname));

create function add_profile() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles values (new.id, trim(new.raw_user_meta_data->>'nickname'));
  return new;
end $$;
create trigger on_signup after insert on auth.users for each row execute function add_profile();

create function nickname_taken(n text) returns boolean language sql security definer set search_path = public as
$$ select exists(select 1 from profiles where lower(nickname) = lower(trim(n))) $$;

create table friendships (
  id bigint generated always as identity primary key,
  from_id uuid not null default auth.uid() references profiles on delete cascade,
  to_id uuid not null references profiles on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted')),
  check (from_id <> to_id)
);
create unique index on friendships (least(from_id,to_id), greatest(from_id,to_id));

create function is_friend(other uuid) returns boolean language sql security definer set search_path = public as
$$ select exists(select 1 from friendships where status='accepted'
   and ((from_id=auth.uid() and to_id=other) or (to_id=auth.uid() and from_id=other))) $$;

create table messages (
  id bigint generated always as identity primary key,
  from_id uuid not null default auth.uid() references profiles on delete cascade,
  to_id uuid not null references profiles on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create table signals (
  id bigint generated always as identity primary key,
  from_id uuid not null default auth.uid() references profiles on delete cascade,
  to_id uuid not null references profiles on delete cascade,
  type text not null check (type in ('offer','answer','ice','bye')),
  data jsonb not null
);

alter table profiles enable row level security;
alter table friendships enable row level security;
alter table messages enable row level security;
alter table signals enable row level security;

create policy p_read on profiles for select to authenticated using (true);
create policy f_read on friendships for select to authenticated using (auth.uid() in (from_id,to_id));
create policy f_add on friendships for insert to authenticated with check (from_id=auth.uid() and status='pending');
create policy f_accept on friendships for update to authenticated using (to_id=auth.uid()) with check (to_id=auth.uid());
create policy f_del on friendships for delete to authenticated using (auth.uid() in (from_id,to_id));
create policy m_read on messages for select to authenticated using (auth.uid() in (from_id,to_id));
create policy m_add on messages for insert to authenticated with check (from_id=auth.uid() and is_friend(to_id));
create policy m_mark on messages for update to authenticated using (to_id=auth.uid()) with check (to_id=auth.uid());
create policy s_read on signals for select to authenticated using (to_id=auth.uid());
create policy s_add on signals for insert to authenticated with check (from_id=auth.uid() and (is_friend(to_id) or type='bye'));
create policy s_del on signals for delete to authenticated using (to_id=auth.uid());

-- 수락/읽음 표시 외의 값은 수정 불가
revoke update on friendships, messages from anon, authenticated;
grant update (status) on friendships to authenticated;
grant update (read_at) on messages to authenticated;

alter publication supabase_realtime add table friendships, messages, signals;
