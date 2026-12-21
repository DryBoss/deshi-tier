-- Private group tier lists: unlisted, shared by secret link, with the group's own vote results.
--  • Never in the menu, never reviewed; reachable only through get_group_pack(<secret id>).
--  • The creator gets a secret token (only its SHA-256 hash is stored) to close voting or delete.
--  • Every private list is deleted 3 days after it was created, no matter what.
--    It stops working the moment it expires; an hourly job (pg_cron) then removes the rows.

alter table public.packs drop constraint packs_status_check;
alter table public.packs add constraint packs_status_check check (status in ('live', 'pending', 'private'));

alter table public.packs
  add column owner_hash text,
  add column closed     boolean not null default false;

create index packs_private_created on public.packs (created_at) where status = 'private';

-- how long a private group list lives
create or replace function public.group_ttl() returns interval
language sql immutable as $$ select interval '3 days' $$;

-- Note: the public read policies from 0002 only allow status = 'live',
-- so private packs and their items cannot be listed or searched through the REST API.

-- ───────────── create ─────────────
-- p_items = [{"n":"Item name"}, ...] (5–50). Returns {"id", "token", "expires_at"}.
create or replace function public.create_group_pack(p_n text, p_by text, p_items jsonb)
returns json
language plpgsql security definer set search_path = public as $$
declare
  v_id    text;
  v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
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
  -- flood protection for the whole site
  if (select count(*) from packs where status = 'private' and created_at > now() - interval '1 hour') >= 500 then
    raise exception 'Too many new groups right now — please try again later';
  end if;

  -- unguessable id: 'g' + 18 hex chars (72 random bits)
  v_id := 'g' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)
              || substr(md5(gen_random_uuid()::text), 1, 6);

  insert into packs (id, n, sort, src, status, by, owner_hash)
  values (v_id, left(trim(p_n), 60), 0, 'community', 'private',
          nullif(left(trim(coalesce(p_by, '')), 40), ''),
          encode(sha256(convert_to(v_token, 'UTF8')), 'hex'));

  insert into items (id, pack_id, n, sort)
  select v_id || '_' || (row_number() over (order by ord) - 1), v_id,
         left(trim(x->>'n'), 60),
         row_number() over (order by ord) - 1
  from jsonb_array_elements(p_items) with ordinality as t(x, ord)
  where char_length(trim(coalesce(x->>'n', ''))) > 0;

  return json_build_object('id', v_id, 'token', v_token, 'expires_at', now() + group_ttl());
end;
$$;
revoke all on function public.create_group_pack(text, text, jsonb) from public;
grant execute on function public.create_group_pack(text, text, jsonb) to anon, authenticated;

-- ───────────── open (by exact id only) ─────────────
create or replace function public.get_group_pack(p_id text)
returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v json;
begin
  select json_build_object(
           'pack', json_build_object('id', p.id, 'n', p.n, 'by', p.by, 'closed', p.closed,
                                     'expires_at', p.created_at + group_ttl()),
           'items', coalesce((select json_agg(json_build_object('id', i.id, 'n', i.n, 'img', i.img) order by i.sort)
                              from items i where i.pack_id = p.id), '[]'::json))
    into v
  from packs p
  where p.id = p_id and p.status = 'private'
    and p.created_at > now() - group_ttl();   -- expired = gone, even before cleanup runs
  return v;
end;
$$;
grant execute on function public.get_group_pack(text) to anon, authenticated;

-- ───────────── creator controls ─────────────
-- p_action: 'close' (stop voting), 'open' (resume), 'delete'
create or replace function public.group_owner_action(p_id text, p_token text, p_action text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from packs
                 where id = p_id and status = 'private'
                   and created_at > now() - group_ttl()
                   and owner_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')) then
    raise exception 'Not allowed';
  end if;
  if p_action = 'close' then
    update packs set closed = true where id = p_id;
  elsif p_action = 'open' then
    update packs set closed = false where id = p_id;
  elsif p_action = 'delete' then
    delete from packs where id = p_id;   -- items and counters cascade
  else
    raise exception 'Unknown action';
  end if;
end;
$$;
grant execute on function public.group_owner_action(text, text, text) to anon, authenticated;

-- ───────────── voting: live packs + open private groups ─────────────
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
  join packs p on p.id = i.pack_id
             and (p.status = 'live'
                  or (p.status = 'private' and not p.closed and p.created_at > now() - group_ttl()))
  where v.value in ('S','A','B','C','D')
  on conflict (item_id) do update set
    s = t.s + excluded.s, a = t.a + excluded.a, b = t.b + excluded.b,
    c = t.c + excluded.c, d = t.d + excluded.d;
end;
$$;

-- Counts for live packs and private groups (knowing a group's secret id = access).
create or replace function public.get_pack_counts(p_pack text)
returns table (item_id text, s int, a int, b int, c int, d int)
language sql stable security definer set search_path = public as $$
  select t.item_id, t.s, t.a, t.b, t.c, t.d
  from item_tier_counts t
  join items i on i.id = t.item_id
  join packs p on p.id = i.pack_id
             and (p.status = 'live' or (p.status = 'private' and p.created_at > now() - group_ttl()))
  where i.pack_id = p_pack;
$$;
grant execute on function public.get_pack_counts(text) to anon, authenticated;

-- ───────────── cleanup: delete groups older than 3 days ─────────────
create or replace function public.purge_stale_groups() returns int
language sql security definer set search_path = public as $$
  with gone as (
    delete from packs
    where status = 'private' and created_at < now() - group_ttl()
    returning 1
  )
  select count(*)::int from gone;
$$;
revoke all on function public.purge_stale_groups() from public, anon, authenticated;

-- Schedule it every hour. If pg_cron isn't enabled this only prints a notice;
-- enable it under Database → Extensions (pg_cron) and run the select below by hand.
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('purge-stale-groups', '0 * * * *', 'select public.purge_stale_groups()');
exception when others then
  raise notice 'pg_cron not available (%). Enable it, then run: select cron.schedule(''purge-stale-groups'', ''0 * * * *'', ''select public.purge_stale_groups()'');', sqlerrm;
end
$$;
