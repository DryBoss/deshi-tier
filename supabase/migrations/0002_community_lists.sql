-- Community-made tier lists.
-- Creating/playing/sharing a list happens entirely in the browser (the list lives in the URL).
-- Only "Publish to Community" touches the DB: one RPC call that stores the list as 'pending'.

alter table public.packs
  add column src        text not null default 'official' check (src in ('official', 'community')),
  add column status     text not null default 'live'     check (status in ('live', 'pending')),
  add column by         text check (by is null or char_length(by) <= 40),
  add column created_at timestamptz not null default now();
create index packs_status on public.packs (status, sort);

-- Public sees only live packs (and their items). Admin policies from 0001 still grant full access.
drop policy packs_read on public.packs;
create policy packs_read on public.packs for select using (status = 'live');

drop policy items_read on public.items;
create policy items_read on public.items for select
  using (exists (select 1 from public.packs p where p.id = items.pack_id and p.status = 'live'));

-- Votes only count for live packs.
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
  join packs p on p.id = i.pack_id and p.status = 'live'
  where v.value in ('S','A','B','C','D')
  on conflict (item_id) do update set
    s = t.s + excluded.s, a = t.a + excluded.a, b = t.b + excluded.b,
    c = t.c + excluded.c, d = t.d + excluded.d;
end;
$$;

-- p_items = [{"n":"Item name"}, ...]  (5–50 items). Returns the new pack id.
create or replace function public.submit_community_pack(p_n text, p_by text, p_items jsonb)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_id    text;
  v_count int;
begin
  if char_length(trim(coalesce(p_n, ''))) not between 3 and 60 then
    raise exception 'Title must be 3–60 characters';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 50 then
    raise exception 'Items must be an array of at most 50';
  end if;
  select count(*) into v_count
  from jsonb_array_elements(p_items) x
  where char_length(trim(coalesce(x->>'n', ''))) > 0;
  if v_count < 5 then
    raise exception 'A list needs at least 5 items';
  end if;
  -- protect the database from floods: cap the review queue
  if (select count(*) from packs where status = 'pending') >= 500 then
    raise exception 'The review queue is full — please try again later';
  end if;

  v_id := 'c' || substr(md5(random()::text || clock_timestamp()::text), 1, 9);

  insert into packs (id, n, sort, src, status, by)
  values (v_id, left(trim(p_n), 60), 100000,
          'community', 'pending', nullif(left(trim(coalesce(p_by, '')), 40), ''));

  insert into items (id, pack_id, n, sort)
  select v_id || '_' || (row_number() over (order by ord) - 1), v_id,
         left(trim(x->>'n'), 60),
         row_number() over (order by ord) - 1
  from jsonb_array_elements(p_items) with ordinality as t(x, ord)
  where char_length(trim(coalesce(x->>'n', ''))) > 0;

  return v_id;
end;
$$;
revoke all on function public.submit_community_pack(text, text, jsonb) from public;
grant execute on function public.submit_community_pack(text, text, jsonb) to anon, authenticated;
