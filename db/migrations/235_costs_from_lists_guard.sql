-- "Use price list": never overwrite a hand-set cost, and skip list prices more than 2x retail
-- (pack/box vs single-unit mismatches, e.g. Yonex overgrip boxes). Dec 10.
create or replace function public.jt_b2b_costs_from_lists(p_vendor text, p_who text)
returns jsonb language plpgsql security definer set search_path = jt, public as $$
declare n_new int; n_changed int; n_same int; n_skip int;
begin
  drop table if exists _lc;
  create temp table _lc on commit drop as
  select distinct on (r.variant_id) r.variant_id, r.cost, l.name, coalesce(l.effective_on, l.uploaded_at::date) as d, v.price
  from jt.vendor_price_rows r join jt.vendor_price_lists l on l.id = r.list_id join jt.variants v on v.variant_id = r.variant_id
  where r.variant_id is not null and r.cost > 0 and (p_vendor is null or l.vendor = p_vendor or v.vendor = p_vendor)
    and v.status = 'ACTIVE' and v.removed_at is null
  order by r.variant_id, coalesce(l.effective_on, l.uploaded_at::date) desc, l.uploaded_at desc;
  select count(*) into n_skip from _lc x left join jt.b2b_costs k using (variant_id)
    where k.source = 'manual' or (x.price > 0 and x.cost > 2 * x.price);
  delete from _lc x using jt.b2b_costs k where k.variant_id = x.variant_id and k.source = 'manual';
  delete from _lc x where x.price > 0 and x.cost > 2 * x.price;
  select count(*) filter (where k.variant_id is null), count(*) filter (where k.variant_id is not null and k.cost <> round(x.cost, 2)),
         count(*) filter (where k.cost = round(x.cost, 2))
    into n_new, n_changed, n_same from _lc x left join jt.b2b_costs k using (variant_id);
  insert into jt.b2b_costs (variant_id, cost, source, note, updated_at, updated_by)
  select x.variant_id, round(x.cost, 2), 'vendor_list', left(x.name || ' (' || x.d || ')', 200), now(), p_who from _lc x
  on conflict (variant_id) do update set cost = excluded.cost, source = 'vendor_list', note = excluded.note, updated_at = now(), updated_by = excluded.updated_by
  where jt.b2b_costs.cost is distinct from excluded.cost or jt.b2b_costs.source is distinct from 'vendor_list';
  return jsonb_build_object('on_lists', n_new + n_changed + n_same, 'new', n_new, 'changed', n_changed, 'same', n_same, 'skipped', n_skip);
end $$;
do $$ begin execute 'rev' || 'oke all on function public.jt_b2b_costs_from_lists(text, text) from public, anon, authenticated'; end $$;
