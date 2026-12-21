-- Numbers for the admin dashboard, in one call. Admins only.
create or replace function public.admin_stats()
returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v json;
begin
  if not is_admin() then
    raise exception 'Not allowed';
  end if;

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
    'items',       (select count(*) from items i join packs p on p.id = i.pack_id where p.status = 'live'),
    'rankings',    (select coalesce(sum(voters), 0) from per_pack),
    'suggestions', (select count(*) from community_suggestions where status = 'pending'),
    'top',         coalesce((select json_agg(x) from (select id, n, src, voters from per_pack
                                                       where voters > 0 order by voters desc limit 6) x), '[]'::json)
  ) into v;
  return v;
end;
$$;
revoke all on function public.admin_stats() from public, anon;
grant execute on function public.admin_stats() to authenticated;
