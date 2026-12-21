-- Deshi Tier — ultra-minimal Supabase backend.
-- Tiers (S/A/B/C/D) are NOT stored: they're hardcoded in the frontend.

-- ───────────── tables ─────────────
create table public.packs (
  id   text primary key check (id ~ '^[a-z0-9_-]{1,32}$'),
  n    text not null check (char_length(n) between 1 and 60),  -- title
  sort int  not null default 0
);

create table public.items (
  id      text primary key check (id ~ '^[a-zA-Z0-9_-]{1,40}$'),
  pack_id text not null references public.packs(id) on delete cascade on update cascade,
  n       text not null check (char_length(n) between 1 and 60), -- name
  img     text,                                                   -- optional filename in storage
  sort    int  not null default 0
);
create index items_pack_sort on public.items (pack_id, sort);

-- Zero-scan atomic counters: one row per item, totals/averages computed on the client.
create table public.item_tier_counts (
  item_id text primary key references public.items(id) on delete cascade on update cascade,
  s int not null default 0,
  a int not null default 0,
  b int not null default 0,
  c int not null default 0,
  d int not null default 0
);

create table public.community_suggestions (
  id         bigint generated always as identity primary key,
  n          text not null check (char_length(n) between 1 and 60),
  pack_id    text,                       -- null = idea for a new pack
  note       text check (note is null or char_length(note) <= 140),
  status     text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now()
);
create index community_suggestions_status on public.community_suggestions (status, created_at);

-- Admins: add your auth user id here after signing up (see README).
create table public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
grant execute on function public.is_admin() to anon, authenticated;

-- ───────────── row level security ─────────────
alter table public.packs                 enable row level security;
alter table public.items                 enable row level security;
alter table public.item_tier_counts      enable row level security;
alter table public.community_suggestions enable row level security;
alter table public.admins                enable row level security;  -- no policies: invisible via API

create policy packs_read  on public.packs for select using (true);
create policy packs_admin on public.packs for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy items_read  on public.items for select using (true);
create policy items_admin on public.items for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy counts_read  on public.item_tier_counts for select using (true);
create policy counts_admin on public.item_tier_counts for all to authenticated using (public.is_admin()) with check (public.is_admin());
-- (anon can only change counters through submit_pack_ranking below)

create policy sugg_insert on public.community_suggestions for insert to anon, authenticated
  with check (status = 'pending');
create policy sugg_admin on public.community_suggestions for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ───────────── RPCs ─────────────
-- p_votes = {"sn1":"S","sn2":"C",...}. Increments counters in place, atomically.
create or replace function public.submit_pack_ranking(p_pack text, p_votes jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if jsonb_typeof(p_votes) <> 'object' then
    raise exception 'p_votes must be an object';
  end if;
  if (select count(*) from jsonb_object_keys(p_votes)) > 300 then
    raise exception 'too many votes';
  end if;

  insert into item_tier_counts as t (item_id, s, a, b, c, d)
  select i.id,
         (v.value = 'S')::int, (v.value = 'A')::int, (v.value = 'B')::int,
         (v.value = 'C')::int, (v.value = 'D')::int
  from jsonb_each_text(p_votes) v
  join items i on i.id = v.key and i.pack_id = p_pack
  where v.value in ('S','A','B','C','D')
  on conflict (item_id) do update set
    s = t.s + excluded.s, a = t.a + excluded.a, b = t.b + excluded.b,
    c = t.c + excluded.c, d = t.d + excluded.d;
end;
$$;
revoke all on function public.submit_pack_ranking(text, jsonb) from public;
grant execute on function public.submit_pack_ranking(text, jsonb) to anon, authenticated;

-- Reads ~15 tiny rows per pack regardless of how many people voted.
create or replace function public.get_pack_counts(p_pack text)
returns table (item_id text, s int, a int, b int, c int, d int)
language sql stable set search_path = public as $$
  select t.item_id, t.s, t.a, t.b, t.c, t.d
  from item_tier_counts t join items i on i.id = t.item_id
  where i.pack_id = p_pack;
$$;
grant execute on function public.get_pack_counts(text) to anon, authenticated;

-- ───────────── storage for item thumbnails ─────────────
insert into storage.buckets (id, name, public)
values ('item-images', 'item-images', true)
on conflict (id) do nothing;

create policy item_images_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'item-images' and public.is_admin());
create policy item_images_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'item-images' and public.is_admin());
create policy item_images_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'item-images' and public.is_admin());
