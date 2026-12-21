-- Abuse protection, safer suggestions, faster admin policies and a few admin helpers.
-- Run once on top of 0001–0004 (re-running it is harmless).
-- Deploy the matching site build at the same time: suggestions now go through
-- submit_suggestion() instead of a direct table insert.
begin;

-- ───────────── client network (for per-network rate limits) ─────────────
-- Supabase sits behind Cloudflare, which sets cf-connecting-ip to the real client address and
-- overwrites any value a client sends. Only that header is trusted: x-forwarded-for and
-- x-real-ip can be forged by the client or hold a shared proxy address, so they are ignored.
-- IPv6 clients are grouped by /64, the block a single subscriber usually gets
-- (IPv4-mapped IPv6 addresses are kept whole, or every IPv4 user would share one group).
-- Returns null outside API requests (SQL editor, cron), when the header is missing or malformed:
-- the per-network limits then simply don't apply, so a header problem can never block everyone.
create or replace function public.client_ip() returns text
language plpgsql stable set search_path = public as $$
declare
  h   json;
  raw text;
  ip  inet;
begin
  h := nullif(current_setting('request.headers', true), '')::json;
  raw := nullif(trim(h->>'cf-connecting-ip'), '');
  if raw is null then
    return null;
  end if;
  ip := raw::inet;
  if family(ip) = 6 and not ip << '::ffff:0:0/96'::inet then
    return network(set_masklen(ip, 64))::text;
  end if;
  return host(ip);
exception when others then
  return null;
end;
$$;
revoke all on function public.client_ip() from public, anon, authenticated;

-- Fixed-window counters: one row per (action, network), removed once the window is over.
-- Unlogged: no write-ahead log for throwaway counters (they'd only be reset by a crash).
create unlogged table if not exists public.rate_limits (
  k        text primary key,          -- '<action>:<salted hash of the network>'
  n        int  not null default 1,
  reset_at timestamptz not null
);
create index if not exists rate_limits_reset on public.rate_limits (reset_at);

-- Random salt, so the stored hashes can't be turned back into IP addresses.
create table if not exists public.app_secrets (k text primary key, v text not null);
insert into public.app_secrets (k, v)
values ('ip_salt', encode(sha256(convert_to(gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex'))
on conflict (k) do nothing;

-- RLS on with no policies (like public.admins): neither table is reachable through the API.
alter table public.rate_limits enable row level security;
alter table public.app_secrets enable row level security;
revoke all on public.rate_limits, public.app_secrets from anon, authenticated;

-- true = allowed. Counts one hit of p_action for the caller's network.
create or replace function public.rate_ok(p_action text, p_max int, p_window interval)
returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare
  v_ip text := client_ip();
  v_n  int;
begin
  if v_ip is null then
    return true;
  end if;
  -- keep the table small even if the hourly cleanup job isn't scheduled (in small batches,
  -- so an anonymous request never does a big delete)
  if random() < 0.01 then
    delete from rate_limits where k in (select k from rate_limits where reset_at < now() limit 500);
  end if;
  insert into rate_limits as r (k, n, reset_at)
  values (p_action || ':' || left(encode(sha256(convert_to(
            v_ip || coalesce((select v from app_secrets where k = 'ip_salt'), ''), 'UTF8')), 'hex'), 24),
          1, now() + p_window)
  on conflict (k) do update
    set n        = case when r.reset_at <= now() then 1 else r.n + 1 end,
        reset_at = case when r.reset_at <= now() then now() + p_window else r.reset_at end
  returning r.n into v_n;
  return v_n <= p_max;
end;
$$;
revoke all on function public.rate_ok(text, int, interval) from public, anon, authenticated;

-- ───────────── cleanup (the hourly pg_cron job from 0003 calls this) ─────────────
create or replace function public.purge_stale_groups() returns int
language plpgsql security definer set search_path = public as $$
declare
  v int;
begin
  delete from rate_limits where reset_at < now();
  with gone as (
    delete from packs
    where status = 'private' and created_at < now() - group_ttl()
    returning 1
  )
  select count(*)::int into v from gone;
  return v;
end;
$$;
revoke all on function public.purge_stale_groups() from public, anon, authenticated;

-- A small batch of the same, safe to run inside an anonymous request (statement timeouts are short).
create or replace function public.purge_some_stale_groups(p_limit int) returns void
language sql security definer set search_path = public as $$
  delete from packs
  where id in (select id from packs
               where status = 'private' and created_at < now() - group_ttl()
               limit p_limit);
$$;
revoke all on function public.purge_some_stale_groups(int) from public, anon, authenticated;

-- Most group lists alive at once. Bounds storage (a full group is ~10 KB, so ~100 MB at the cap).
create or replace function public.group_cap() returns int
language sql immutable as $$ select 10000 $$;

-- ───────────── voting ─────────────
-- Unchanged rules, plus: one network can rank the same list at most 200 times an hour.
-- Extra votes are ignored quietly. The limit is generous because whole campuses and
-- mobile carriers in Bangladesh share one public address.
create or replace function public.submit_pack_ranking(p_pack text, p_votes jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if jsonb_typeof(p_votes) <> 'object' then
    raise exception 'p_votes must be an object';
  end if;
  if (select count(*) from jsonb_object_keys(p_votes)) > 300 then
    raise exception 'too many votes';
  end if;
  -- only real votes on real, open lists count against the limit (so random pack ids can't grow
  -- the table, and empty or junk calls can't use up a shared network's votes)
  if not exists (select 1 from packs p
                 where p.id = p_pack
                   and (p.status = 'live'
                        or (p.status = 'private' and not p.closed and p.created_at > now() - group_ttl())))
     or not exists (select 1 from jsonb_each_text(p_votes) v
                    join items i on i.id = v.key and i.pack_id = p_pack
                    where v.value in ('S','A','B','C','D')) then
    return;
  end if;
  if not rate_ok('vote:' || p_pack, 200, interval '1 hour') then
    return;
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

-- ───────────── publish to Community ─────────────
-- Same as 0002, plus at most 20 submissions per network per hour.
create or replace function public.submit_community_pack(p_n text, p_by text, p_items jsonb)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_id    text;
  v_count int;
begin
  if not rate_ok('publish', 20, interval '1 hour') then
    raise exception using errcode = 'PT429',
      message = 'Too many lists published from your network — please try again later';
  end if;
  if char_length(trim(coalesce(p_n, ''))) not between 3 and 60 then
    raise exception 'Title must be 3–60 characters';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 50 then
    raise exception 'Items must be an array of at most 50';
  end if;
  select count(*) into v_count
  from jsonb_array_elements(p_items) x
  where jsonb_typeof(x) = 'object' and char_length(trim(coalesce(x->>'n', ''))) > 0;
  if v_count < 5 then
    raise exception 'A list needs at least 5 items';
  end if;
  if (select count(*) from packs where status = 'pending') >= 500 then
    raise exception using errcode = 'PT429', message = 'The review queue is full — please try again later';
  end if;

  v_id := 'c' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 9);

  insert into packs (id, n, sort, src, status, by)
  values (v_id, left(trim(p_n), 60), 100000,
          'community', 'pending', nullif(left(trim(coalesce(p_by, '')), 40), ''));

  insert into items (id, pack_id, n, sort)
  select v_id || '_' || (row_number() over (order by ord) - 1), v_id,
         left(trim(x->>'n'), 60),
         row_number() over (order by ord) - 1
  from jsonb_array_elements(p_items) with ordinality as t(x, ord)
  where jsonb_typeof(x) = 'object' and char_length(trim(coalesce(x->>'n', ''))) > 0;

  return v_id;
end;
$$;
revoke all on function public.submit_community_pack(text, text, jsonb) from public;
grant execute on function public.submit_community_pack(text, text, jsonb) to anon, authenticated;

-- ───────────── private groups ─────────────
-- Same as 0003, plus: at most 60 new groups per network per hour, 1,000 an hour site-wide and
-- group_cap() (10,000) alive at once. Without a cap, a flood of groups (~1.8M item rows over
-- 3 days) could fill a free-tier database. Expired groups are also purged here now and then,
-- in small batches, in case the hourly pg_cron job isn't scheduled.
create or replace function public.create_group_pack(p_n text, p_by text, p_items jsonb)
returns json
language plpgsql security definer set search_path = public as $$
declare
  v_id    text;
  v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_count int;
begin
  if not rate_ok('group', 60, interval '1 hour') then
    raise exception using errcode = 'PT429',
      message = 'Too many new groups from your network — please try again later';
  end if;
  if char_length(trim(coalesce(p_n, ''))) not between 3 and 60 then
    raise exception 'Title must be 3–60 characters';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 50 then
    raise exception 'Items must be an array of at most 50';
  end if;
  select count(*) into v_count
  from jsonb_array_elements(p_items) x
  where jsonb_typeof(x) = 'object' and char_length(trim(coalesce(x->>'n', ''))) > 0;
  if v_count < 5 then
    raise exception 'A list needs at least 5 items';
  end if;

  if random() < 0.05 then
    perform purge_some_stale_groups(50);
  end if;
  if (select count(*) from packs where status = 'private' and created_at > now() - interval '1 hour') >= 1000
     or (select count(*) from packs where status = 'private' and created_at > now() - group_ttl()) >= group_cap() then
    raise exception using errcode = 'PT429', message = 'Too many new groups right now — please try again later';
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
  where jsonb_typeof(x) = 'object' and char_length(trim(coalesce(x->>'n', ''))) > 0;

  return json_build_object('id', v_id, 'token', v_token, 'expires_at', now() + group_ttl());
end;
$$;
revoke all on function public.create_group_pack(text, text, jsonb) from public;
grant execute on function public.create_group_pack(text, text, jsonb) to anon, authenticated;

-- ───────────── suggestions: through an RPC only ─────────────
-- The direct insert policy let anyone add unlimited rows with an unbounded pack_id and a
-- made-up created_at. Now: validated input, 30 per network per hour, at most 2,000 waiting.
create or replace function public.submit_suggestion(p_n text, p_pack text, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_n    text := left(trim(coalesce(p_n, '')), 60);
  v_pack text := nullif(trim(coalesce(p_pack, '')), '');
  v_note text := nullif(left(trim(coalesce(p_note, '')), 140), '');
begin
  if v_n = '' then
    raise exception 'A name is required';
  end if;
  if not rate_ok('suggest', 30, interval '1 hour') then
    raise exception using errcode = 'PT429',
      message = 'Too many suggestions from your network — please try again later';
  end if;
  if (select count(*) from community_suggestions where status = 'pending') >= 2000 then
    raise exception using errcode = 'PT429', message = 'The suggestion box is full — please try again later';
  end if;
  -- keep the list id only if it is a real public list
  if v_pack is not null and not exists (select 1 from packs where id = v_pack and status = 'live') then
    v_pack := null;
  end if;
  insert into community_suggestions (n, pack_id, note) values (v_n, v_pack, v_note);
end;
$$;
revoke all on function public.submit_suggestion(text, text, text) from public;
grant execute on function public.submit_suggestion(text, text, text) to anon, authenticated;

drop policy if exists sugg_insert on public.community_suggestions;
alter table public.community_suggestions drop constraint if exists community_suggestions_pack_id_len;
alter table public.community_suggestions
  add constraint community_suggestions_pack_id_len check (pack_id is null or char_length(pack_id) <= 40) not valid;

-- ───────────── admin policies: check is_admin() once per query, not once per row ─────────────
drop policy if exists packs_admin on public.packs;
create policy packs_admin on public.packs for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists items_admin on public.items;
create policy items_admin on public.items for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists counts_admin on public.item_tier_counts;
create policy counts_admin on public.item_tier_counts for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists sugg_admin on public.community_suggestions;
create policy sugg_admin on public.community_suggestions for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- (The storage.objects policies from 0001 are left as they are: that table belongs to Supabase,
--  and admin uploads are too rare for the per-row check to matter.)

-- Thumbnails are ~5–15 KB WebP; refuse anything that isn't a small image.
-- Never fatal: if this project doesn't allow it, set the limits under Storage → item-images instead.
do $$
begin
  update storage.buckets
     set file_size_limit = 524288,
         allowed_mime_types = array['image/webp', 'image/jpeg', 'image/png']
   where id = 'item-images';
exception when others then
  raise notice 'Could not set the item-images bucket limits (%): set them in the dashboard instead.', sqlerrm;
end
$$;

-- ───────────── admin helpers ─────────────
-- Save a new order in one call (p_ids = ids in their new order) instead of one update per row.
create or replace function public.admin_order_items(p_pack text, p_ids text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then
    raise exception 'Not allowed';
  end if;
  update items i set sort = x.ord - 1
  from unnest(p_ids) with ordinality as x(id, ord)
  where i.id = x.id and i.pack_id = p_pack and i.sort is distinct from x.ord - 1;
end;
$$;
revoke all on function public.admin_order_items(text, text[]) from public, anon;
grant execute on function public.admin_order_items(text, text[]) to authenticated;

create or replace function public.admin_order_packs(p_ids text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then
    raise exception 'Not allowed';
  end if;
  update packs p set sort = x.ord - 1
  from unnest(p_ids) with ordinality as x(id, ord)
  where p.id = x.id and p.status = 'live' and p.sort is distinct from x.ord - 1;
end;
$$;
revoke all on function public.admin_order_packs(text[]) from public, anon;
grant execute on function public.admin_order_packs(text[]) to authenticated;

-- Dashboard numbers, now also: the network address the database sees for this request
-- (so you can check that rate limits work) and whether the hourly cleanup job is scheduled.
create or replace function public.admin_stats()
returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v      json;
  v_cron boolean;
begin
  if not is_admin() then
    raise exception 'Not allowed';
  end if;

  begin
    if to_regclass('cron.job') is not null then
      execute $q$select exists (select 1 from cron.job where jobname = 'purge-stale-groups' and active)$q$ into v_cron;
    else
      v_cron := false;
    end if;
  exception when others then
    v_cron := null;  -- unknown
  end;

  with per_pack as (
    -- "rankings submitted" for a pack ≈ the most votes any single item in it received
    select p.id, p.n, p.src, coalesce(max(t.s + t.a + t.b + t.c + t.d), 0) as voters
    from packs p
    left join items i on i.pack_id = p.id
    left join item_tier_counts t on t.item_id = i.id
    where p.status = 'live'
    group by p.id, p.n, p.src
  )
  select json_build_object(
    'official',    (select count(*) from packs where status = 'live' and src = 'official'),
    'community',   (select count(*) from packs where status = 'live' and src = 'community'),
    'pending',     (select count(*) from packs where status = 'pending'),
    'groups',      (select count(*) from packs where status = 'private' and created_at > now() - group_ttl()),
    'group_cap',   group_cap(),
    'items',       (select count(*) from items i join packs p on p.id = i.pack_id where p.status = 'live'),
    'rankings',    (select coalesce(sum(voters), 0) from per_pack),
    'suggestions', (select count(*) from community_suggestions where status = 'pending'),
    'empty',       (select count(*) from packs p where p.status = 'live'
                      and not exists (select 1 from items i where i.pack_id = p.id)),
    'top',         coalesce((select json_agg(x) from (select id, n, src, voters from per_pack
                                                       where voters > 0 order by voters desc limit 6) x), '[]'::json),
    'ip',          client_ip(),
    'cron',        v_cron
  ) into v;
  return v;
end;
$$;
revoke all on function public.admin_stats() from public, anon;
grant execute on function public.admin_stats() to authenticated;

commit;
