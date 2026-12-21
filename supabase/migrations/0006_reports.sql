-- Reports and creator deletion. Needs 0005 (rate limits). Re-running it is harmless.
--  • Reports are only counted: one small row per reported list (pack_id, count), nothing about
--    who reported or why. Nothing is hidden or deleted automatically; admins sort their lists
--    by report count, check them and clear the count.
--  • A network can report the same list once a day, and send 30 reports an hour in all.
--  • Whoever published a community list can delete it (publishing now stores the SHA-256 hash of
--    a secret key that stays in the creator's browser, as private groups already do).
begin;

-- ───────────── report counts ─────────────
create table if not exists public.pack_reports (
  pack_id text primary key references public.packs(id) on delete cascade on update cascade,
  n       int not null default 0
);
alter table public.pack_reports enable row level security;
revoke all on public.pack_reports from anon;
drop policy if exists pack_reports_admin on public.pack_reports;
create policy pack_reports_admin on public.pack_reports for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

create or replace function public.submit_report(p_pack text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from packs where id = p_pack and status = 'live') then
    return;
  end if;
  -- the same network reporting the same list again within a day doesn't count
  if not rate_ok('report:' || p_pack, 1, interval '1 day') then
    return;
  end if;
  if not rate_ok('report', 30, interval '1 hour') then
    raise exception using errcode = 'PT429', message = 'Too many reports from your network — please try again later';
  end if;
  insert into pack_reports as r (pack_id, n) values (p_pack, 1)
  on conflict (pack_id) do update set n = r.n + 1;
end;
$$;
revoke all on function public.submit_report(text) from public;
grant execute on function public.submit_report(text) to anon, authenticated;

-- ───────────── publish with a creator key, and let the creator delete ─────────────
-- Same as 0005, plus the optional p_token: the creator's secret key (only its hash is stored).
-- It has a default, so sites still calling with three arguments keep working.
drop function if exists public.submit_community_pack(text, text, jsonb);
create or replace function public.submit_community_pack(p_n text, p_by text, p_items jsonb, p_token text default null)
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

  insert into packs (id, n, sort, src, status, by, owner_hash)
  values (v_id, left(trim(p_n), 60), 100000,
          'community', 'pending', nullif(left(trim(coalesce(p_by, '')), 40), ''),
          case when char_length(coalesce(p_token, '')) between 32 and 128
               then encode(sha256(convert_to(p_token, 'UTF8')), 'hex') end);

  insert into items (id, pack_id, n, sort)
  select v_id || '_' || (row_number() over (order by ord) - 1), v_id,
         left(trim(x->>'n'), 60),
         row_number() over (order by ord) - 1
  from jsonb_array_elements(p_items) with ordinality as t(x, ord)
  where jsonb_typeof(x) = 'object' and char_length(trim(coalesce(x->>'n', ''))) > 0;

  return v_id;
end;
$$;
revoke all on function public.submit_community_pack(text, text, jsonb, text) from public;
grant execute on function public.submit_community_pack(text, text, jsonb, text) to anon, authenticated;

-- The creator deletes their own community list (waiting for review or live).
create or replace function public.delete_community_pack(p_id text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from packs
                 where id = p_id and src = 'community' and status in ('live', 'pending')
                   and owner_hash is not null
                   and owner_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')) then
    raise exception 'Not allowed';
  end if;
  delete from packs where id = p_id;  -- items, votes and the report count cascade
end;
$$;
revoke all on function public.delete_community_pack(text, text) from public;
grant execute on function public.delete_community_pack(text, text) to anon, authenticated;

commit;
