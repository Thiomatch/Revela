create table if not exists public.revela_live_broadcast (
  id smallint primary key default 1 check (id = 1),
  is_live boolean not null default false,
  title text not null default '',
  description text not null default '',
  started_at timestamptz,
  updated_at timestamptz not null default now()
);

insert into public.revela_live_broadcast (id)
values (1)
on conflict (id) do nothing;

alter table public.revela_live_broadcast enable row level security;

revoke all on table public.revela_live_broadcast from public, anon, authenticated;
grant select on table public.revela_live_broadcast to anon, authenticated;
grant all on table public.revela_live_broadcast to service_role;

drop policy if exists "Anyone can read the live broadcast status"
  on public.revela_live_broadcast;
create policy "Anyone can read the live broadcast status"
  on public.revela_live_broadcast
  for select
  to anon, authenticated
  using (true);
